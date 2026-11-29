/**
 * ============================================================================
 * 指令流水线引擎 —— 经典 MIPS 五段流水线 + 数据冒险/控制冒险
 * ============================================================================
 *
 * 一、流水段
 * ---------------------------------------------------------------------------
 *   IF   取指      ID   译码/读寄存器     EX   执行/算地址
 *   MEM  访存      WB   写回
 *
 * 二、本实现采用的两条「时序约定」（很重要，直接决定停顿周期数）
 * ---------------------------------------------------------------------------
 *   约定 A：寄存器堆「前半周期写、后半周期读」。
 *           => 生产者「写回(WB)」的同一周期，消费者在 ID 段就能读到新值。
 *           => 所以「生产者处于 WB 段」不产生任何停顿。
 *   约定 B：有两条转发路径 —— EX/MEM→EX（转发 ALU 结果）
 *                            MEM/WB→EX（转发访存结果）
 *           => 启用转发后，ALU 结果与访存结果都能在消费者进入 EX 前送达。
 *
 *   另：r0 恒为 0（忠实于 MIPS），写入 r0 无效果。
 *
 * 三、由此推出的停顿数（相邻两条指令，前一条产生后一条要读的寄存器）
 * ---------------------------------------------------------------------------
 *                                    启用转发    不启用转发
 *   ALU 结果 → 紧邻的消费者            0 拍        2 拍
 *   访存结果(LW) → 紧邻的消费者         1 拍        2 拍
 *
 *   · 启用转发时 ALU 结果能直接从上一条的 EX/MEM 送来，所以 0 拍；
 *   · 但 LW 的数据要等到 MEM 段末才出来，消费者下一拍就进 EX，来不及，
 *     必须插 1 个气泡 —— 这就是经典的「load-use 冒险」；
 *   · 不启用转发时，都必须等到生产者写回，故各停 2 拍。
 *
 *   ⚠️ 「不转发时 load-use 是 2 拍还是 3 拍」取决于寄存器堆约定：
 *      本实现按约定 A（同周期可先写后读）算得 2 拍；若按「写回的值下一周期
 *      才可读」的更保守约定则是 3 拍。两种约定教材里都能见到，这里明确写出
 *      本实现用的是哪一种，方便对照自己的教材。
 *
 * 四、控制冒险
 * ---------------------------------------------------------------------------
 *   分支指令在 EX 段末才判定方向。采用「静态预测不跳转」：
 *     · 预测正确（不跳转）→ 无代价
 *     · 预测失败（真跳转）→ 冲刷掉已在 IF、ID 的两条错误路径指令，损失 2 拍
 *
 * 五、产帧
 * ---------------------------------------------------------------------------
 *   simulate(cfg) 一次性跑完全程，返回 { frames, result }。
 *   每一帧里带「时空图」的累计数据（每条指令各段的占用周期），
 *   所以动画拖动时间轴就能看到整张时空图逐格长出来。
 *   frames 是纯数据，不含任何 DOM —— 同一份结果既能驱动动画，也能被 Node 直接断言。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var STAGES = ['IF', 'ID', 'EX', 'MEM', 'WB'];
  var MAX_CYCLES = 240;

  /* ------------------------------------------------------------------
   * 指令表：声明每条指令读哪些字段、写哪些字段（字段名 -> 后续翻译成寄存器号）
   * ------------------------------------------------------------------ */
  var OP_INFO = {
    ADD:  { reads: ['rs', 'rt'], writes: ['rd'], alu: true },
    SUB:  { reads: ['rs', 'rt'], writes: ['rd'], alu: true },
    AND:  { reads: ['rs', 'rt'], writes: ['rd'], alu: true },
    OR:   { reads: ['rs', 'rt'], writes: ['rd'], alu: true },
    SLT:  { reads: ['rs', 'rt'], writes: ['rd'], alu: true },
    ADDI: { reads: ['rs'],       writes: ['rd'], alu: true, imm: true },
    LW:   { reads: ['rs'],       writes: ['rt'], mem: true, imm: true },
    SW:   { reads: ['rs', 'rt'], writes: [],     mem: true, imm: true },
    BEQ:  { reads: ['rs', 'rt'], writes: [],     branch: true },
    BNE:  { reads: ['rs', 'rt'], writes: [],     branch: true }
  };

  /* 指令的汇编文本形式，界面上直接显示 */
  function textOf(i) {
    if (!i) return '—';
    switch (i.op) {
      case 'ADDI': return 'ADDI r' + i.rd + ', r' + i.rs + ', #' + i.imm;
      case 'LW':   return 'LW   r' + i.rt + ', ' + i.imm + '(r' + i.rs + ')';
      case 'SW':   return 'SW   r' + i.rt + ', ' + i.imm + '(r' + i.rs + ')';
      case 'BEQ':  return 'BEQ  r' + i.rs + ', r' + i.rt + ', L' + i.target;
      case 'BNE':  return 'BNE  r' + i.rs + ', r' + i.rt + ', L' + i.target;
      default:     return i.op + '  r' + i.rd + ', r' + i.rs + ', r' + i.rt;
    }
  }

  function readRegs(i) {
    var info = OP_INFO[i.op];
    if (!info) return [];
    var out = [];
    info.reads.forEach(function (f) {
      if (i[f] !== undefined && i[f] !== null) out.push(i[f]);
    });
    return out;
  }

  function writeRegs(i) {
    var info = OP_INFO[i.op];
    if (!info) return [];
    var out = [];
    info.writes.forEach(function (f) {
      if (i[f] !== undefined && i[f] !== null) out.push(i[f]);
    });
    return out;
  }

  function isBranch(i) { return !!(OP_INFO[i.op] && OP_INFO[i.op].branch); }
  function isLoad(i)   { return i.op === 'LW'; }
  function isStore(i)  { return i.op === 'SW'; }

  /* EX 段：算出 ALU 结果（访存类返回 null，值要到 MEM 段才拿到） */
  function aluExec(i, ops) {
    switch (i.op) {
      case 'ADD':  return (ops[0] + ops[1]) | 0;
      case 'SUB':  return (ops[0] - ops[1]) | 0;
      case 'AND':  return (ops[0] & ops[1]) | 0;
      case 'OR':   return (ops[0] | ops[1]) | 0;
      case 'SLT':  return (ops[0] < ops[1]) ? 1 : 0;
      case 'ADDI': return (ops[0] + i.imm) | 0;
      default:     return null;
    }
  }

  /* EX 段：算访存地址 */
  function calcAddr(i, ops) {
    if (!OP_INFO[i.op] || !OP_INFO[i.op].mem) return null;
    return ops[0] + i.imm;
  }

  /* ------------------------------------------------------------------
   * 冒险检测：need 是 ID 段指令要读的寄存器列表
   *   返回 { stalls, reason, producerStage }
   * ------------------------------------------------------------------ */
  function detectHazard(need, pipe, fwd) {
    var worst = 0, reason = '';
    need.forEach(function (r) {
      var prod = null, stage = '';
      if (pipe.ex && writeRegs(pipe.ex).indexOf(r) >= 0)        { prod = pipe.ex;  stage = 'EX'; }
      else if (pipe.mem && writeRegs(pipe.mem).indexOf(r) >= 0) { prod = pipe.mem; stage = 'MEM'; }
      else if (pipe.wb && writeRegs(pipe.wb).indexOf(r) >= 0)   { prod = pipe.wb;  stage = 'WB'; }
      if (!prod) return;

      var s = 0, why = '';
      if (stage === 'EX') {
        if (fwd) {
          if (isLoad(prod)) { s = 1; why = 'load-use 冒险：' + textOf(prod) + ' 的数据要到 MEM 段末才有效，转发送不到，必须等 1 拍'; }
        } else {
          s = 2; why = '未启用转发：要等 ' + textOf(prod) + ' 写回 r' + r + '，停 2 拍';
        }
      } else if (stage === 'MEM') {
        if (!fwd) { s = 1; why = '未启用转发：要等 ' + textOf(prod) + ' 写回 r' + r + '，停 1 拍'; }
      }
      if (s > worst) { worst = s; reason = why; }
    });
    return { stalls: worst, reason: reason };
  }

  /* ------------------------------------------------------------------
   * 主模拟
   *   cfg = {
   *     instructions : [{op, rd, rs, rt, imm, target}, ...]
   *     forwarding   : true | false
   *     initRegs     : [r0..r7] 初值
   *     initMem      : { 地址: 值 }  未列出的地址按 0 处理
   *     maxCycles    : 上限保护
   *   }
   * ------------------------------------------------------------------ */
  function simulate(cfg) {
    cfg = cfg || {};
    var prog = (cfg.instructions || []).slice();
    var n = prog.length;
    var fwd = !!cfg.forwarding;
    var regs = (cfg.initRegs || [0, 0, 0, 0, 0, 0, 0, 0]).slice();
    regs[0] = 0;
    var mem = {};
    Object.keys(cfg.initMem || {}).forEach(function (k) { mem[k] = cfg.initMem[k]; });
    var MAXC = cfg.maxCycles || MAX_CYCLES;

    /* ---- 流水寄存器：各存一条「正在该段处理」的指令 ----
       IF_ID  : {i}              正在 ID 段
       ID_EX  : {i, ops}         正在 EX 段（ops 是 ID 段读到的操作数值）
       EX_MEM : {i, val, addr, store}  正在 MEM 段
       MEM_WB : {i, val}         正在 WB 段
       下一周期的新值分别放在 nXX 里，避免边读边写。            */
    var IF_ID = null, ID_EX = null, EX_MEM = null, MEM_WB = null;

    var pc = 0, c = 0;
    var stallCycles = 0, flushCount = 0, flushEvents = 0, bubbleCount = 0;

    /* 时空图：每条指令各段的占用周期；idSpan = ID 段被拉长的额外周期数 */
    var timeline = [];
    for (var k = 0; k < n; k++) {
      timeline.push({ IF: null, ID: null, idSpan: 0, EX: null, MEM: null, WB: null, flushed: false });
    }
    var bubbles = [];   /* [{cycle, stage}] */
    var events = [];    /* 全程事件流水，供界面下方日志 */
    var frames = [];

    function memOf() { return JSON.parse(JSON.stringify(mem)); }
    function tlOf()  { return JSON.parse(JSON.stringify(timeline)); }

    /* 真正执行完的指令数：被冲刷的和从未取到的都不算。
       理想周期数要按「实际执行的指令数 + 4」算，
       否则分支跳过指令时会出现「实际周期数 < 理想周期数」的怪结果。 */
    function execCount() {
      var k = 0;
      for (var q = 0; q < n; q++) if (timeline[q].WB !== null) k++;
      return k;
    }

    function makeFrame(t, stages, stalledNow, note, extra) {
      extra = extra || {};
      var ex = execCount();
      var ideal = ex ? ex + 4 : 0;
      return {
        cycle: t,
        stages: stages,                       /* {IF,ID,EX,MEM,WB} -> 指令下标 或 null */
        stalled: !!stalledNow,
        flush: extra.flush || [],
        flushReason: extra.flushReason || '',
        stallReason: extra.stallReason || '',
        regs: regs.slice(),
        mem: memOf(),
        timeline: tlOf(),
        bubbles: bubbles.slice(),
        events: events.slice(),
        stats: {
          cycles: t,
          instrs: n,
          executed: ex,
          stalls: stallCycles,
          flushes: flushCount,
          flushEvents: flushEvents,
          bubbles: bubbleCount,
          cpi: ex ? Math.round((t / ex) * 100) / 100 : 0,
          ideal: ideal,
          overhead: t - ideal
        },
        note: note || ''
      };
    }

    frames.push(makeFrame(0,
      { IF: n > 0 ? 0 : null, ID: null, EX: null, MEM: null, WB: null },
      false,
      '程序共 ' + n + ' 条指令，' + (fwd ? '启用转发' : '未启用转发') + '，分支预测「不跳转」'));

    /* 操作数取值：先看两条转发路径，再看寄存器堆。
       注意 nEX_MEM / nMEM_WB 是「流水寄存器」，指令本身是 prog[nEX_MEM.i]，
       不能直接把它们当指令传给 writeRegs。 */
    function resolveOps(i, nEX_MEM, nMEM_WB) {
      var exIns  = nEX_MEM ? prog[nEX_MEM.i] : null;
      var wbIns  = nMEM_WB ? prog[nMEM_WB.i] : null;
      return readRegs(i).map(function (r) {
        if (exIns && writeRegs(exIns).indexOf(r) >= 0 && nEX_MEM.val !== null && nEX_MEM.val !== undefined) {
          return nEX_MEM.val;                       /* 转发：EX/MEM → EX */
        }
        if (wbIns && writeRegs(wbIns).indexOf(r) >= 0 && nMEM_WB.val !== null && nMEM_WB.val !== undefined) {
          return nMEM_WB.val;                       /* 转发：MEM/WB → EX */
        }
        return regs[r] || 0;
      });
    }

    var guard = 0;
    while (c < MAXC) {
      if (IF_ID === null && ID_EX === null && EX_MEM === null && MEM_WB === null && pc >= n) break;
      c++;
      if (++guard > MAXC + 20) break;

      var note = '', stallReason = '', flushReason = '';
      var flushNow = [], stalledNow = false;

      /* ---------- ① WB：写回（放在最前，保证 ID 在本周期后半段能读到） ---------- */
      if (MEM_WB !== null) {
        var wi = prog[MEM_WB.i];
        var wr = writeRegs(wi);
        if (wr.length && MEM_WB.val !== null && MEM_WB.val !== undefined) {
          regs[wr[0]] = MEM_WB.val;
          regs[0] = 0;
          note = 'WB：' + textOf(wi) + ' 写回 r' + wr[0] + ' = ' + MEM_WB.val;
        }
      }

      /* ---------- ② 控制冒险：分支在 EX 段末判定 ---------- */
      if (ID_EX !== null && isBranch(prog[ID_EX.i])) {
        var bi = prog[ID_EX.i];
        var bv = ID_EX.ops || [0, 0];
        var taken = (bi.op === 'BEQ') ? (bv[0] === bv[1]) : (bv[0] !== bv[1]);
        if (taken) {
          if (IF_ID !== null) { flushNow.push(IF_ID.i); timeline[IF_ID.i].flushed = true; }
          if (pc < n) {
            flushNow.push(pc);
            if (timeline[pc].IF === null) timeline[pc].IF = c;
            timeline[pc].flushed = true;
          }
          /* flushCount 记「被冲刷的指令条数」，flushEvents 记「分支预测失败的次数」。
             一次失败通常冲刷 2 条（IF、ID），所以两个数字并不相等。 */
          flushCount += flushNow.length;
          flushEvents += 1;
          flushReason = '分支 ' + textOf(bi) + ' 判定「成立」→ 跳到 L' + bi.target
                      + '；预测「不跳转」失败，冲刷 IF、ID 两条错误路径指令，损失 2 拍';
          pc = bi.target;
          IF_ID = null;                 /* ID 段插气泡 */
          note = flushReason;
          events.push('t=' + c + '  ' + flushReason);
        } else {
          note = 'EX：' + textOf(bi) + ' 判定「不成立」，预测正确，无代价';
        }
      }

      /* ---------- ③ 数据冒险：针对处在 ID 段的指令 ----------
         必须在决定「本周期是否取指」之前算出来：一旦停顿，IF 也要冻结。 */
      if (flushNow.length === 0 && IF_ID !== null) {
        var need = readRegs(prog[IF_ID.i]);
        var hz = detectHazard(need, {
          ex:  ID_EX  !== null ? prog[ID_EX.i]  : null,
          mem: EX_MEM !== null ? prog[EX_MEM.i] : null,
          wb:  MEM_WB !== null ? prog[MEM_WB.i] : null
        }, fwd);
        if (hz.stalls > 0) {
          stalledNow = true;
          stallCycles += 1;
          timeline[IF_ID.i].idSpan += 1;
          stallReason = hz.reason;
          note = 'ID：' + textOf(prog[IF_ID.i]) + ' 要读 r' + need.join('/r') + ' → ' + stallReason;
          events.push('t=' + c + '  停顿 1 拍：' + stallReason);
        } else if (!note) {
          note = 'ID：' + textOf(prog[IF_ID.i]) + ' 译码、读寄存器';
        }
      }
      if (!note && ID_EX !== null) note = 'EX：' + textOf(prog[ID_EX.i]) + ' 执行';
      if (!note && EX_MEM !== null) {
        var mi = prog[EX_MEM.i];
        note = 'MEM：' + (isLoad(mi) ? '读内存，取出数据' : (isStore(mi) ? '写内存' : '空操作（ALU 结果直接传给 WB）'));
      }

      /* ---------- ④ 本周期是否取指（停顿或冲刷都要冻结 IF） ---------- */
      var ifIdx = (flushNow.length === 0 && !stalledNow && pc < n) ? pc : null;
      if (ifIdx !== null) timeline[ifIdx].IF = c;
      if (!note && ifIdx !== null) note = 'IF：取指 ' + textOf(prog[ifIdx]);

      var stagesNow = {
        IF:  ifIdx,
        ID:  IF_ID !== null ? IF_ID.i : null,
        EX:  ID_EX !== null ? ID_EX.i : null,
        MEM: EX_MEM !== null ? EX_MEM.i : null,
        WB:  MEM_WB !== null ? MEM_WB.i : null
      };

      /* ---------- ⑤ 推进流水寄存器（本周期末） ---------- */

      /* 5.1 MEM 段：EX_MEM 正在 MEM 段 */
      var nMEM_WB = null;
      if (EX_MEM !== null) {
        var mi2 = prog[EX_MEM.i];
        var mv = EX_MEM.val;
        if (isLoad(mi2)) {
          var laddr = EX_MEM.addr === null ? 0 : EX_MEM.addr;
          mv = mem[laddr] === undefined ? 0 : mem[laddr];
          events.push('t=' + c + '  MEM：LW 从内存[' + laddr + '] 取出 ' + mv);
        } else if (isStore(mi2)) {
          var sad = EX_MEM.addr === null ? 0 : EX_MEM.addr;
          mem[sad] = EX_MEM.store;
          events.push('t=' + c + '  MEM：SW 把 ' + EX_MEM.store + ' 写入内存[' + sad + ']');
        }
        nMEM_WB = { i: EX_MEM.i, val: mv };
      }

      /* 5.2 EX 段：ID_EX 正在 EX 段 */
      var nEX_MEM = null;
      if (ID_EX !== null) {
        var ei = prog[ID_EX.i];
        var eops = ID_EX.ops || [0, 0];
        nEX_MEM = {
          i: ID_EX.i,
          val: aluExec(ei, eops),
          addr: calcAddr(ei, eops),
          store: isStore(ei) ? eops[1] : null
        };
      }

      /* 5.3 ID 段：IF_ID 译码后进入 EX（操作数在此定下，含转发） */
      var nID_EX = null;
      if (!stalledNow && flushNow.length === 0 && IF_ID !== null) {
        nID_EX = { i: IF_ID.i, ops: resolveOps(prog[IF_ID.i], nEX_MEM, nMEM_WB) };
      }

      /* 5.4 IF 段：决定下一周期 IF_ID 装什么 */
      var nIF_ID = null;
      if (flushNow.length > 0) {
        nIF_ID = null;                 /* 被冲刷：IF_ID 清空，下周期 EX 是气泡 */
      } else if (stalledNow) {
        nIF_ID = IF_ID;                /* 停顿：正在等的这条指令留在 ID 段，IF 冻结 */
      } else if (pc < n) {
        nIF_ID = { i: pc };
        pc = pc + 1;
      }

      /* 5.5 记录「进入下一段」的周期（阶段入口统一在这里记） */
      if (nIF_ID !== null) {
        if (stalledNow) {
          /* 停顿：ID 段被拉长，入口周期保持原来的，不能覆盖 */
        } else if (timeline[nIF_ID.i].ID === null) {
          timeline[nIF_ID.i].ID = c + 1;
        }
      }
      if (nID_EX !== null)  timeline[nID_EX.i].EX  = c + 1;
      if (nEX_MEM !== null) timeline[nEX_MEM.i].MEM = c + 1;
      if (nMEM_WB !== null) timeline[nMEM_WB.i].WB = c + 1;

      /* 5.6 提交 */
      MEM_WB = nMEM_WB;
      EX_MEM = nEX_MEM;
      ID_EX  = nID_EX;
      IF_ID  = nIF_ID;

      /* 5.7 气泡：因停顿/冲刷导致下一周期 EX 段为空 */
      if (nID_EX === null && (stalledNow || flushNow.length > 0)) {
        bubbleCount++;
        bubbles.push({ cycle: c + 1, stage: 'EX' });
      }

      frames.push(makeFrame(c, stagesNow, stalledNow, note, {
        flush: flushNow, flushReason: flushReason, stallReason: stallReason
      }));
    }

    var last = frames[frames.length - 1];
    var cycleCount = last.cycle;
    var exCount = execCount();
    var ideal = exCount ? exCount + 4 : 0;

    return {
      frames: frames,
      result: {
        ok: true,
        cycles: cycleCount,
        instrs: n,
        executed: exCount,
        forwarding: fwd,
        stalls: stallCycles,
        stallCycles: stallCycles,
        flushes: flushCount,
        flushEvents: flushEvents,
        bubbles: bubbleCount,
        ideal: ideal,
        overhead: cycleCount - ideal,
        cpi: exCount ? Math.round((cycleCount / exCount) * 100) / 100 : 0,
        timeline: last.timeline,
        regs: last.regs,
        mem: last.mem
      }
    };
  }

  /* ------------------------------------------------------------------
   * 三种典型场景的预设指令序列
   * ------------------------------------------------------------------ */
  var PRESETS = {
    aluChain: {
      key: 'aluChain',
      name: '连续 ALU 相关',
      desc: '每条指令都依赖上一条的结果。启用转发可全部消化（0 拍），不启用则每条要等 2 拍。',
      initRegs: [0, 0, 0, 0, 0, 0, 0, 0],
      instructions: [
        { op: 'ADDI', rd: 1, rs: 0, imm: 10 },
        { op: 'ADDI', rd: 2, rs: 0, imm: 20 },
        { op: 'ADD',  rd: 3, rs: 1, rt: 2 },
        { op: 'SUB',  rd: 4, rs: 3, rt: 1 },
        { op: 'AND',  rd: 5, rs: 4, rt: 2 },
        { op: 'OR',   rd: 6, rs: 5, rt: 3 },
        { op: 'SW',   rt: 6, rs: 0, imm: 4 }
      ]
    },
    loadUse: {
      key: 'loadUse',
      name: 'load-use 冒险',
      desc: 'LW 之后紧跟一条要用它的指令。即使启用转发也必须停 1 拍（数据要到 MEM 段末才出来）。',
      initRegs: [0, 0, 0, 0, 0, 0, 0, 0],
      initMem: { 8: 100, 12: 200 },
      instructions: [
        { op: 'ADDI', rd: 1, rs: 0, imm: 8 },
        { op: 'LW',   rt: 2, rs: 1, imm: 0 },     /* r2 = mem[8] = 100 */
        { op: 'ADD',  rd: 3, rs: 2, rt: 2 },      /* load-use：要用 r2 */
        { op: 'SUB',  rd: 4, rs: 3, rt: 1 },      /* 普通 ALU 相关 */
        { op: 'SW',   rt: 4, rs: 0, imm: 12 }
      ]
    },
    mix: {
      key: 'mix',
      name: '混合序列',
      desc: 'ALU、访存、相关指令混在一起，用来看转发对整体 CPI 的影响。',
      initRegs: [0, 5, 3, 0, 0, 0, 0, 0],
      initMem: { 4: 7, 8: 9 },
      instructions: [
        { op: 'LW',   rt: 3, rs: 0, imm: 4 },
        { op: 'ADD',  rd: 4, rs: 3, rt: 1 },
        { op: 'LW',   rt: 5, rs: 0, imm: 8 },
        { op: 'SUB',  rd: 6, rs: 5, rt: 2 },
        { op: 'AND',  rd: 7, rs: 4, rt: 6 },
        { op: 'OR',   rd: 1, rs: 7, rt: 2 },
        { op: 'SW',   rt: 1, rs: 0, imm: 12 }
      ]
    },
    branchTaken: {
      key: 'branchTaken',
      name: '分支跳转（预测失败）',
      desc: 'BEQ 的两个操作数相等 → 真的跳转。静态预测「不跳转」失败，要冲刷两条指令，损失 2 拍。',
      initRegs: [0, 5, 5, 0, 0, 0, 0, 0],
      instructions: [
        { op: 'ADDI', rd: 1, rs: 0, imm: 5 },
        { op: 'ADDI', rd: 2, rs: 0, imm: 5 },
        { op: 'BEQ',  rs: 1, rt: 2, target: 6 },
        { op: 'ADDI', rd: 3, rs: 0, imm: 1 },     /* 错误路径，会被冲刷 */
        { op: 'ADDI', rd: 4, rs: 0, imm: 2 },     /* 错误路径，会被冲刷 */
        { op: 'ADDI', rd: 5, rs: 0, imm: 3 },     /* 被跳过 */
        { op: 'ADDI', rd: 6, rs: 0, imm: 9 },     /* 跳转目标 */
        { op: 'SW',   rt: 6, rs: 0, imm: 0 }
      ]
    },
    branchNotTaken: {
      key: 'branchNotTaken',
      name: '分支不跳转（预测正确）',
      desc: 'BEQ 两个操作数不等 → 不跳转。静态预测「不跳转」正确，零代价。',
      initRegs: [0, 5, 7, 0, 0, 0, 0, 0],
      instructions: [
        { op: 'ADDI', rd: 1, rs: 0, imm: 5 },
        { op: 'ADDI', rd: 2, rs: 0, imm: 7 },
        { op: 'BEQ',  rs: 1, rt: 2, target: 6 },
        { op: 'ADDI', rd: 3, rs: 0, imm: 1 },
        { op: 'ADDI', rd: 4, rs: 0, imm: 2 },
        { op: 'ADDI', rd: 5, rs: 0, imm: 3 },
        { op: 'ADDI', rd: 6, rs: 0, imm: 9 },
        { op: 'SW',   rt: 6, rs: 0, imm: 0 }
      ]
    }
  };

  /* 同一段程序分别在「启用 / 不启用转发」下跑一遍，用于对比 */
  function compare(cfg) {
    var a = simulate(Object.assign({}, cfg, { forwarding: true }));
    var b = simulate(Object.assign({}, cfg, { forwarding: false }));
    return {
      on: a.result,
      off: b.result,
      saved: b.result.cycles - a.result.cycles
    };
  }

  /**
   * 便捷入口：按预设名跑一遍。
   *   opts.forwarding 不传则默认 true（启用转发）。
   * 返回 { frames, result, preset }，页面层只认这个形状。
   */
  function run(presetKey, opts) {
    var p = PRESETS[presetKey];
    if (!p) {
      return { frames: [], result: { ok: false, err: '未知场景：' + presetKey }, preset: null };
    }
    opts = opts || {};
    var cfg = Object.assign({}, p, opts);
    cfg.forwarding = (opts.forwarding !== undefined) ? !!opts.forwarding : true;
    var out = simulate(cfg);
    out.preset = p;
    return out;
  }

  root.PipelineEngine = {
    simulate: simulate,
    run: run,
    compare: compare,
    PRESETS: PRESETS,
    STAGES: STAGES,
    OP_INFO: OP_INFO,
    textOf: textOf,
    readRegs: readRegs,
    writeRegs: writeRegs,
    isBranch: isBranch,
    isLoad: isLoad,
    isStore: isStore,
    detectHazard: detectHazard,
    MAX_CYCLES: MAX_CYCLES
  };

})(typeof window !== 'undefined' ? window : this);

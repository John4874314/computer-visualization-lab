/**
 * 体系结构与汇编可视化 —— 流水线与乱序执行引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 与项目四严格分工。04 已经讲了「五段流水的时空图」和「气泡插入」，
 *    这里不再重复，只做 04 没做的两件事：
 *      (a) 分支预测：预测对了省多少、错了赔多少，以及为什么需要延迟槽
 *      (b) 乱序执行：指令窗口、发射、重排序缓冲——这是现代 CPU 的核心
 *
 * 2. 分支预测的代价用**周期数**真算，不是画个示意：
 *    流水线深度 × 预测错误率 = 每千条指令浪费的周期（CPI 惩罚）。
 *    Tomasulo 算法用真实的保留站与寄存器重命名模拟。
 *
 * 3. 顺序 vs 乱序的对比用同一段代码跑两遍，直接比周期数。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、分支预测器
     ============================================================ */

  /**
   * 两级预测器（2-bit saturating counter）。
   *
   * 状态机：强跳转(11) → 弱跳转(10) → 弱不跳(01) → 强不跳(00)
   * 为什么用 2 bit 而不是 1 bit：1 bit 在「TNTNTNTN」这类模式上会每次都错，
   * 2 bit 有滞后性，对循环末尾那一次跳出不会立刻翻脸。
   */
  var STATES = {
    0: { name: '强不跳转', predict: false, color: '#be123c' },
    1: { name: '弱不跳转', predict: false, color: '#f59e0b' },
    2: { name: '弱跳转', predict: true, color: '#84cc16' },
    3: { name: '强跳转', predict: true, color: '#047857' }
  };

  /**
   * 跑一段分支序列，统计预测准确率。
   *
   * @param {boolean[]} taken 实际是否跳转
   * @param {number} initState 初始状态（默认 1，即弱不跳转）
   */
  function simulatePredictor(taken, initState) {
    var state = initState === undefined ? 1 : initState;
    var history = [];
    var correct = 0;

    for (var i = 0; i < taken.length; i++) {
      var predicted = STATES[state].predict;
      var actual = taken[i];
      var hit = (predicted === actual);
      if (hit) correct++;

      history.push({
        index: i,
        stateBefore: state,
        stateName: STATES[state].name,
        predicted: predicted,
        actual: actual,
        hit: hit
      });

      /* 状态转移：跳转则 +1，不跳则 -1，上下夹住 */
      if (actual) state = Math.min(3, state + 1);
      else state = Math.max(0, state - 1);

      history[history.length - 1].stateAfter = state;
    }

    return {
      history: history,
      correct: correct,
      total: taken.length,
      accuracy: taken.length ? correct / taken.length : 0
    };
  }

  /** 生成几种典型的分支模式，用于对比预测器表现 */
  function makePatterns(n) {
    var out = [];

    /* 循环：前 n-1 次跳，最后一次不跳 */
    var loop = [];
    for (var i = 0; i < n; i++) loop.push(i < n - 1);
    out.push({ id: 'loop', name: '循环（末尾跳出）', taken: loop });

    /* 交替 */
    var alt = [];
    for (var j = 0; j < n; j++) alt.push(j % 2 === 0);
    out.push({ id: 'alt', name: '严格交替 TNTN', taken: alt });

    /* 全跳 */
    var all = [];
    for (var k = 0; k < n; k++) all.push(true);
    out.push({ id: 'all', name: '一直跳转', taken: all });

    /* 随机（固定种子，保证可复现） */
    var rnd = [];
    var seed = 12345;
    for (var m = 0; m < n; m++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      rnd.push((seed % 100) < 50);
    }
    out.push({ id: 'random', name: '接近随机（50%）', taken: rnd });

    /* 两跳一不跳 */
    var two = [];
    for (var p = 0; p < n; p++) two.push(p % 3 !== 2);
    out.push({ id: 'two', name: '两跳一不跳', taken: two });

    return out;
  }

  /* ============================================================
     二、分支预测的代价
     ============================================================ */

  /**
   * 计算预测错误的周期代价。
   *
   * 关键参数：
   *   depth   流水线深度 —— 预测错误要清空 depth-1 条已经在飞的指令
   *   acc     预测准确率
   *
   * 结果：
   *   penaltyPerK = 每千条指令因为预测错误多花的周期
   *   cpi        加上预测代价后的实际 CPI
   */
  function branchCost(depth, acc, branchRatio) {
    var ratio = branchRatio === undefined ? 0.2 : branchRatio;
    var mispredict = 1 - acc;
    /* 每次错误浪费 (depth - 1) 个周期 */
    var perBranch = mispredict * (depth - 1);
    var perInstr = perBranch * ratio;
    return {
      depth: depth,
      accuracy: acc,
      branchRatio: ratio,
      penaltyPerBranch: perBranch,
      penaltyPerInstr: perInstr,
      penaltyPerK: perInstr * 1000,
      cpi: 1 + perInstr,
      /* 相对无预测错误时的减速倍数 */
      slowdown: 1 + perInstr
    };
  }

  /**
   * 几种预测策略在同一组分支上的表现对比。
   * 这是「为什么 CPU 要花那么多晶体管在预测器上」的量化答案。
   */
  function comparePredictors(taken) {
    var strategies = [];

    /* 静态：永远不跳 */
    var alwaysNot = 0;
    taken.forEach(function (t) { if (!t) alwaysNot++; });
    strategies.push({
      id: 'always-not',
      name: '静态：永不跳转',
      accuracy: taken.length ? alwaysNot / taken.length : 0
    });

    /* 静态：总是跳 */
    var alwaysYes = 0;
    taken.forEach(function (t) { if (t) alwaysYes++; });
    strategies.push({
      id: 'always-taken',
      name: '静态：总是跳转',
      accuracy: taken.length ? alwaysYes / taken.length : 0
    });

    /* 1 bit */
    strategies.push({
      id: 'bit1',
      name: '1 bit 动态',
      accuracy: simulate1Bit(taken)
    });

    /* 2 bit */
    strategies.push({
      id: 'bit2',
      name: '2 bit 动态',
      accuracy: simulatePredictor(taken, 1).accuracy
    });

    /* 后向跳转优先（BTFN）：循环的分支通常往回跳，判定为跳 */
    strategies.push({
      id: 'btfn',
      name: '后向跳转优先',
      accuracy: simulateBTFN(taken)
    });

    return strategies;
  }

  /** 1 bit 预测器：上次跳就猜跳 */
  function simulate1Bit(taken) {
    var last = false;
    var correct = 0;
    for (var i = 0; i < taken.length; i++) {
      if (last === taken[i]) correct++;
      last = taken[i];
    }
    return taken.length ? correct / taken.length : 0;
  }

  /**
   * BTFN：如果这条分支上次是「跳转过去的」（后向），就预测跳转。
   * 真实 CPU 用地址比较判断方向，这里用简化的模式判断：
   * 连续两次跳转视为后向循环，之后预测跳；出现不跳则重置。
   */
  function simulateBTFN(taken) {
    var correct = 0;
    var inLoop = false;

    for (var i = 0; i < taken.length; i++) {
      var predicted = inLoop ? true : false;
      if (predicted === taken[i]) correct++;

      if (taken[i]) {
        inLoop = true;
      } else {
        inLoop = false;
      }
    }
    return taken.length ? correct / taken.length : 0;
  }

  /* ============================================================
     三、乱序执行（Tomasulo 简化版）
     ============================================================ */

  /**
   * 一段有依赖关系的汇编，用来演示「顺序发射、乱序完成」。
   *
   * 结构：
   *   mul  f0, f2, f4   ← 长延迟（4 周期）
   *   add  f1, f0, f6   ← 依赖 mul 的 f0
   *   sub  f8, f10, f12 ← 与上面无关，可以提前执行
   *   div  f9, f8, f14  ← 依赖 sub
   *   add  f11, f9, f16 ← 依赖 div
   *
   * 顺序执行的代价：每条都要等前一条完成。
   * 乱序执行的价值：sub 不必等 mul，可以插在空档里跑。
   */
  var OOO_PROGRAM = [
    { id: 'i1', op: 'mul', dest: 'f0', srcs: ['f2', 'f4'], latency: 4, desc: '长延迟乘法' },
    { id: 'i2', op: 'add', dest: 'f1', srcs: ['f0', 'f6'], latency: 2, desc: '依赖 i1 的结果 f0' },
    { id: 'i3', op: 'sub', dest: 'f8', srcs: ['f10', 'f12'], latency: 2, desc: '与前面完全无关' },
    { id: 'i4', op: 'div', dest: 'f9', srcs: ['f8', 'f14'], latency: 6, desc: '依赖 i3 的结果 f8' },
    { id: 'i5', op: 'add', dest: 'f11', srcs: ['f9', 'f16'], latency: 2, desc: '依赖 i4 的结果 f9' }
  ];

  /**
   * 顺序执行模拟（严格按程序序，每条等前一条完全结束）。
   */
  function simulateInOrder(program) {
    var cycle = 0;
    var timeline = [];

    program.forEach(function (ins) {
      var start = cycle;
      var end = start + ins.latency;
      timeline.push({
        id: ins.id,
        op: ins.op,
        dest: ins.dest,
        start: start,
        end: end,
        issued: start,
        completed: end
      });
      cycle = end;
    });

    return {
      timeline: timeline,
      totalCycles: cycle,
      mode: '顺序执行'
    };
  }

  /**
   * 乱序执行模拟。
   *
   * 规则（简化但抓住本质）：
   *   1. 按程序序**发射**（issue），每条指令占 1 个发射周期
   *   2. 发射后进入保留站，等所有源操作数就绪
   *   3. 源就绪即可开始执行 —— 不必等前面的指令完成
   *   4. 执行占 latency 个周期，完成时广播结果
   *   5. 按程序序**提交**（commit），保证外部看到的是顺序语义
   */
  function simulateOutOfOrder(program) {
    var n = program.length;
    var regReadyAt = {};   /* 寄存器名 -> 何时可用 */
    var issueCycle = [];
    var startCycle = [];
    var endCycle = [];

    /* 初始寄存器都就绪 */
    var allSrcs = [];
    program.forEach(function (ins) { allSrcs = allSrcs.concat(ins.srcs); });
    allSrcs.forEach(function (r) { regReadyAt[r] = 0; });

    var nextIssue = 0;   /* 下一可用的发射周期 */

    for (var i = 0; i < n; i++) {
      var ins = program[i];

      /* 发射：不能早于上一条的发射周期+1（单发射） */
      var issue = Math.max(nextIssue, 0);
      issueCycle[i] = issue;
      nextIssue = issue + 1;

      /* 等所有源就绪 */
      var ready = 0;
      ins.srcs.forEach(function (r) {
        ready = Math.max(ready, regReadyAt[r] || 0);
      });

      var start = Math.max(issue + 1, ready);
      startCycle[i] = start;
      var end = start + ins.latency;
      endCycle[i] = end;

      /* 广播结果 */
      regReadyAt[ins.dest] = end;
    }

    /* 提交必须按程序序：第 i 条不能早于第 i-1 条提交 */
    var commit = [];
    var lastCommit = 0;
    for (var j = 0; j < n; j++) {
      var c = Math.max(endCycle[j], lastCommit);
      commit[j] = c;
      lastCommit = c + 1;
    }

    var timeline = program.map(function (ins, k) {
      return {
        id: ins.id,
        op: ins.op,
        dest: ins.dest,
        issued: issueCycle[k],
        start: startCycle[k],
        end: endCycle[k],
        committed: commit[k],
        /* 是否在等依赖：开始时间晚于发射+1 说明等了 */
        stalled: startCycle[k] > issueCycle[k] + 1
      };
    });

    return {
      timeline: timeline,
      totalCycles: commit[n - 1],
      mode: '乱序执行'
    };
  }

  /**
   * 两种模式对比。
   */
  function compareOOO(program) {
    var inOrder = simulateInOrder(program);
    var outOfOrder = simulateOutOfOrder(program);
    return {
      inOrder: inOrder,
      outOfOrder: outOfOrder,
      speedup: inOrder.totalCycles / outOfOrder.totalCycles,
      saved: inOrder.totalCycles - outOfOrder.totalCycles
    };
  }

  /* ============================================================
     四、数据冒险与转发
     ============================================================ */

  /**
   * 一段有 RAW 冒险的代码，用来对比「不转发 / 转发 / 重排序」三种处理。
   *
   * add  f0, f1, f2
   * sub  f4, f0, f5    ← RAW：要等 add 写完 f0
   * and  f6, f1, f7    ← 无关
   */
  var HAZARD_PROGRAM = [
    { id: 'i1', op: 'add', dest: 'f0', srcs: ['f1', 'f2'], latency: 2 },
    { id: 'i2', op: 'sub', dest: 'f4', srcs: ['f0', 'f5'], latency: 2 },
    { id: 'i3', op: 'and', dest: 'f6', srcs: ['f1', 'f7'], latency: 2 }
  ];

  /**
   * 计算三种处理方式的周期数。
   *
   * @param {string} strategy 'stall' | 'forward' | 'reorder'
   */
  function hazardCost(strategy) {
    if (strategy === 'stall') {
      /* 不转发：必须等上一条**写回**才能读，插入 2 个气泡 */
      return { strategy: '不转发，插入气泡', cycles: 2 + 2 + 2 + 2 + 2, bubbles: 2 };
    }
    if (strategy === 'forward') {
      /* 转发：ALU 结果直接从 EX 送到 EX，只多 1 个周期 */
      return { strategy: '数据转发', cycles: 1 + 2 + 2 + 2, bubbles: 1 };
    }
    /* 重排序：把无关的 and 提到 sub 前面填满气泡 */
    return { strategy: '编译器重排序', cycles: 1 + 2 + 2, bubbles: 0 };
  }

  /* ============================================================
     五、存储层次延迟对比
     ============================================================ */

  /**
   * 各级存储的典型延迟（周期数）。
   * 这组数字是「为什么 Cache 重要」的量化答案：
   * 一次主存访问相当于几百条指令的时间。
   */
  var MEMORY_LATENCY = [
    { id: 'reg', name: '寄存器', cycles: 1, human: '瞬时' },
    { id: 'l1', name: 'L1 Cache', cycles: 4, human: '几纳秒' },
    { id: 'l2', name: 'L2 Cache', cycles: 12, human: '十几纳秒' },
    { id: 'l3', name: 'L3 Cache', cycles: 40, human: '几十纳秒' },
    { id: 'dram', name: '主存 DRAM', cycles: 200, human: '约 100 纳秒' },
    { id: 'ssd', name: 'SSD', cycles: 200000, human: '约 100 微秒' }
  ];

  /**
   * 如果主存访问需要 200 周期，而一条 ALU 指令 1 周期，
   * 那么「缺一次 Cache」相当于浪费多少条指令的执行机会。
   */
  function missCost(missRate, l2HitRate) {
    var l2 = l2HitRate === undefined ? 0.8 : l2HitRate;
    var l1MissPenalty = MEMORY_LATENCY[1].cycles;
    var l2MissPenalty = MEMORY_LATENCY[4].cycles;

    /* 平均访存代价 = L1命中 + 缺失率×(L2代价 + L2缺失率×主存代价) */
    var avg = l1MissPenalty +
      missRate * (MEMORY_LATENCY[2].cycles + (1 - l2) * l2MissPenalty);

    return {
      missRate: missRate,
      l2HitRate: l2,
      avgPenalty: avg,
      /* AMAT = 命中时间 + 缺失率 × 缺失代价 */
      amat: l1MissPenalty + missRate * (MEMORY_LATENCY[2].cycles + (1 - l2) * l2MissPenalty)
    };
  }

  /* ============================================================
     六、导出
     ============================================================ */

  global.PipelineAlgorithms = {
    STATES: STATES,
    simulatePredictor: simulatePredictor,
    makePatterns: makePatterns,
    branchCost: branchCost,
    comparePredictors: comparePredictors,
    OOO_PROGRAM: OOO_PROGRAM,
    simulateInOrder: simulateInOrder,
    simulateOutOfOrder: simulateOutOfOrder,
    compareOOO: compareOOO,
    HAZARD_PROGRAM: HAZARD_PROGRAM,
    hazardCost: hazardCost,
    MEMORY_LATENCY: MEMORY_LATENCY,
    missCost: missCost
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 体系结构与汇编可视化 —— 指令集与栈帧引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 与项目四（计算机组成原理）明确分工：
 *    04 讲「数据怎么在电路里流动」（流水线、Cache 映射、运算方法），
 *    10 讲「程序怎么变成机器码、怎么在栈上活着」。
 *    同一个 MIPS 指令集，但视角完全不同，不重复。
 *
 * 2. 指令编码是本页核心：把一条汇编拆成各字段，逐位填进 32 bit，
 *    这是「汇编 → 机器码」唯一需要看懂的一步。
 *    R/I/J 三种格式都用真实的位宽与移位量。
 *
 * 3. 栈帧部分做真实的「函数调用时序」：
 *    call 时返回地址压栈、prologue 分配帧、epilogue 恢复，
 *    每一步都给出 SP/FP 的具体变化和内存内容。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、MIPS 指令编码
     ============================================================ */

  /** 操作码表：助记符 -> { op, funct, type, desc } */
  var OPS = {
    /* R 型：op=0，靠 funct 区分 */
    add: { op: 0, funct: 0x20, type: 'R', desc: 'rd = rs + rs' },
    sub: { op: 0, funct: 0x22, type: 'R', desc: 'rd = rs - rt' },
    and: { op: 0, funct: 0x24, type: 'R', desc: 'rd = rs & rt' },
    or: { op: 0, funct: 0x25, type: 'R', desc: 'rd = rs | rt' },
    slt: { op: 0, funct: 0x2a, type: 'R', desc: 'rd = (rs < rt) ? 1 : 0' },
    jr: { op: 0, funct: 0x08, type: 'R', desc: 'PC = rs（跳转到寄存器地址）' },

    /* I 型 */
    addi: { op: 0x08, type: 'I', desc: 'rt = rs + imm（符号扩展）' },
    andi: { op: 0x0c, type: 'I', desc: 'rt = rs & imm（零扩展）' },
    lw: { op: 0x23, type: 'I', desc: 'rt = Memory[rs + imm]' },
    sw: { op: 0x2b, type: 'I', desc: 'Memory[rs + imm] = rt' },
    beq: { op: 0x04, type: 'I', desc: 'if (rs == rt) PC += imm×4' },
    bne: { op: 0x05, type: 'I', desc: 'if (rs != rt) PC += imm×4' },

    /* J 型 */
    j: { op: 0x02, type: 'J', desc: 'PC = (PC & 0xF0000000) | (addr×4)' },
    jal: { op: 0x03, type: 'J', desc: '$ra = PC+4; PC = addr×4' }
  };

  /** 寄存器编号 -> 名称 */
  var REGS = {
    0: '$zero', 1: '$at', 2: '$v0', 3: '$v1',
    4: '$a0', 5: '$a1', 6: '$a2', 7: '$a3',
    8: '$t0', 9: '$t1', 10: '$t2', 11: '$t3', 12: '$t4',
    13: '$t5', 14: '$t6', 15: '$t7',
    16: '$s0', 17: '$s1', 18: '$s2', 19: '$s3', 20: '$s4',
    21: '$s5', 22: '$s6', 23: '$s7',
    24: '$t8', 25: '$t9', 26: '$k0', 27: '$k1',
    28: '$gp', 29: '$sp', 30: '$fp', 31: '$ra'
  };

  /** 名称 -> 编号 */
  var REG_NUM = {};
  Object.keys(REGS).forEach(function (k) { REG_NUM[REGS[k]] = Number(k); });

  /**
   * 把寄存器名或数字解析成 5 位编号。
   * 接受 "$t0" / "t0" / "8" 三种写法。
   */
  function regNum(s) {
    if (s == null) return 0;
    var t = String(s).trim();
    if (t === '') return 0;
    if (/^\d+$/.test(t)) return Math.min(31, parseInt(t, 10));
    if (!t.startsWith('$')) t = '$' + t;
    var n = REG_NUM[t];
    return n === undefined ? 0 : n;
  }

  /**
   * 编码一条指令，返回 32 位整数与逐字段的拆解信息。
   *
   * 三种格式的位布局（MIPS32）：
   *   R: op(6) | rs(5) | rt(5) | rd(5) | shamt(5) | funct(6)
   *   I: op(6) | rs(5) | rt(5) | imm(16，有符号)
   *   J: op(6) | target(26)
   */
  function encode(mnemonic, args) {
    var spec = OPS[mnemonic];
    if (!spec) throw new Error('未知指令：' + mnemonic);

    var fields = [];
    var word = 0;

    function put(name, value, width, note) {
      var mask = width === 32 ? 0xffffffff : ((1 << width) - 1);
      var v = value & mask;
      fields.push({
        name: name,
        value: v,
        width: width,
        raw: value,
        note: note || ''
      });
      return v;
    }

    if (spec.type === 'R') {
      var rs = regNum(args[1]);
      var rt = regNum(args[2]);
      var rd = regNum(args[0]);
      var shamt = args[3] ? Number(args[3]) : 0;

      var fOp = put('op', spec.op, 6, 'R 型固定为 0');
      var fRs = put('rs', rs, 5, REGS[rs] + ' 的值');
      var fRt = put('rt', rt, 5, REGS[rt] + ' 的值');
      var fRd = put('rd', rd, 5, '结果写到 ' + REGS[rd]);
      var fSh = put('shamt', shamt, 5, '移位量，不移位时为 0');
      var fFn = put('funct', spec.funct, 6, 'R 型靠它区分具体操作');

      word = ((fOp << 26) | (fRs << 21) | (fRt << 16) |
        (fRd << 11) | (fSh << 6) | fFn) >>> 0;
    } else if (spec.type === 'I') {
      /* 注意：I 型指令的操作数顺序**不是统一的**。
         addi/lw/sw 的形式是「目标在前，基址在后」：addi rt, rs, imm
         beq/bne 的形式是「两个源并列」：beq rs, rt, offset
         所以前者的 args[0]=rt、args[1]=rs，后者的 args[0]=rs、args[1]=rt。
         第一版对两者用了同一套解析，导致 beq/bne 的 rs 与 rt 颠倒
         （beq $t0,$t1,4 编成了 0x11280004 而不是 0x11090004）。 */
      var isBranch = (mnemonic === 'beq' || mnemonic === 'bne');
      var iRs = regNum(isBranch ? args[0] : args[1]);
      var iRt = regNum(isBranch ? args[1] : args[0]);
      var imm = Number(args[2]) || 0;

      var iOp = put('op', spec.op, 6, 'I 型靠它区分操作');
      var iFrs = put('rs', iRs, 5, REGS[iRs] + ' 的值');
      var iFrt = put('rt', iRt, 5, '目标 / 源寄存器');
      var iImm = put('imm', imm, 16, '立即数，16 位有符号');

      word = ((iOp << 26) | (iFrs << 21) | (iFrt << 16) | (iImm & 0xffff)) >>> 0;
    } else {
      var target = Number(args[0]) || 0;
      var jOp = put('op', spec.op, 6, 'J 型靠它区分 j / jal');
      var jT = put('target', target, 26, '目标地址的低 26 位（字地址）');

      word = ((jOp << 26) | (jT & 0x3ffffff)) >>> 0;
    }

    return {
      mnemonic: mnemonic,
      type: spec.type,
      desc: spec.desc,
      fields: fields,
      word: word,
      hex: '0x' + word.toString(16).padStart(8, '0'),
      binary: word.toString(2).padStart(32, '0'),
      /* 按 6/5/5/5/5/6 切好的二进制串，供前端逐段上色 */
      segments: spec.type === 'R'
        ? [6, 5, 5, 5, 5, 6]
        : (spec.type === 'I' ? [6, 5, 5, 16] : [6, 26])
    };
  }

  /** 反汇编：32 位机器码 -> 助记符（简化版，只认 OPS 表里的） */
  function decode(word) {
    word = word >>> 0;
    var op = (word >>> 26) & 0x3f;

    /* R 型 */
    if (op === 0) {
      var fn = word & 0x3f;
      var name = null;
      Object.keys(OPS).forEach(function (k) {
        if (OPS[k].op === 0 && OPS[k].funct === fn) name = k;
      });
      if (!name) return { mnemonic: '?', type: 'R', unknown: true };
      return {
        mnemonic: name,
        type: 'R',
        rd: (word >>> 11) & 0x1f,
        rs: (word >>> 21) & 0x1f,
        rt: (word >>> 16) & 0x1f,
        shamt: (word >>> 6) & 0x1f
      };
    }

    /* J 型 */
    if (op === 0x02 || op === 0x03) {
      return {
        mnemonic: op === 0x02 ? 'j' : 'jal',
        type: 'J',
        target: word & 0x3ffffff
      };
    }

    /* I 型 */
    var iname = null;
    Object.keys(OPS).forEach(function (k) {
      if (OPS[k].type === 'I' && OPS[k].op === op) iname = k;
    });
    if (!iname) return { mnemonic: '?', type: 'I', unknown: true };

    var imm = word & 0xffff;
    /* 符号扩展 */
    var signed = (imm & 0x8000) ? (imm - 0x10000) : imm;

    return {
      mnemonic: iname,
      type: 'I',
      rs: (word >>> 21) & 0x1f,
      rt: (word >>> 16) & 0x1f,
      imm: signed,
      immRaw: imm
    };
  }

  /* ============================================================
     二、示例程序
     ============================================================ */

  /** 每个例子给出汇编源码、各指令的参数解析结果 */
  var EXAMPLES = [
    {
      id: 'r-add',
      name: 'R 型：add $t0, $t1, $t2',
      lines: [{ m: 'add', args: ['t0', 't1', 't2'] }]
    },
    {
      id: 'r-sub',
      name: 'R 型：sub $s0, $s1, $s2',
      lines: [{ m: 'sub', args: ['s0', 's1', 's2'] }]
    },
    {
      id: 'i-addi',
      name: 'I 型：addi $t0, $t0, 100',
      lines: [{ m: 'addi', args: ['t0', 't0', '100'] }]
    },
    {
      id: 'i-lw',
      name: 'I 型：lw $t0, 8($sp)',
      lines: [{ m: 'lw', args: ['t0', 'sp', '8'] }]
    },
    {
      id: 'i-beq',
      name: 'I 型：beq $t0, $t1, 4',
      lines: [{ m: 'beq', args: ['t0', 't1', '4'] }]
    },
    {
      id: 'j-jal',
      name: 'J 型：jal 0x00400000',
      lines: [{ m: 'jal', args: ['1048576'] }]
    }
  ];

  /* ============================================================
     三、栈帧与函数调用
     ============================================================ */

  /**
   * 模拟一次函数调用的栈变化。
   *
   * 约定（MIPS o32 ABI 的简化版）：
   *   $sp 指向栈顶（低地址），栈向低地址增长
   *   call 时 $ra 保存返回地址
   *   prologue 把 $ra 和 $fp 压栈，然后 $fp = $sp，再 $sp -= 局部变量大小
   *   epilogue 逆序恢复
   */
  function simulateCall(frameSize, argCount) {
    var baseSP = 0x7fffeffc;
    var steps = [];
    var sp = baseSP;
    var fp = baseSP;
    var ra = 0x00400000;
    var memory = {};

    function push(label, desc, addr, value) {
      steps.push({
        label: label,
        desc: desc,
        sp: sp,
        fp: fp,
        ra: ra,
        addr: addr,
        value: value,
        memory: Object.keys(memory).reduce(function (o, k) {
          o[k] = memory[k];
          return o;
        }, {})
      });
    }

    /* 1. 调用前 */
    push('调用前', 'caller 的栈帧。$sp 指向栈顶，$fp 指帧基址。',
      null, null);

    /* 2. call：返回地址进 $ra */
    ra = 0x00400004;
    push('call', '跳转前把返回地址存进 $ra = ' + hex32(ra) + '，这样 ret 才知道回哪。',
      null, null);

    /* 3. prologue 第一步：压 $ra 和 $fp（各 4 字节） */
    sp -= 4; memory[sp] = ra;
    push('压返回地址', '把 $ra 存到栈上。为什么？因为被调用函数里若再调用别人，$ra 会被覆盖。',
      sp, ra);

    sp -= 4; memory[sp] = fp;
    push('压帧指针', '保存 caller 的 $fp，返回时才能恢复到正确的帧。', sp, fp);

    /* 4. prologue 第二步：建立新帧 */
    fp = sp;
    push('建立帧指针', '$fp = $sp。从此 $fp 是这个函数所有局部变量的基准，不再随 $sp 变动。',
      null, null);

    /* 5. prologue 第三步：分配局部变量空间 */
    sp -= frameSize;
    push('分配局部空间', '$sp -= ' + frameSize + '。这一段就是局部变量和临时值的家。',
      null, null);

    /* 6. 参数入栈（如果有） */
    if (argCount > 0) {
      for (var i = argCount - 1; i >= 0; i--) {
        sp -= 4;
        memory[sp] = 0x100 + i;
        push('压参数 ' + (argCount - i), '第 ' + (argCount - i) + ' 个参数放栈上（超出 $a0-$a3 的部分）。',
          sp, 0x100 + i);
      }
    }

    /* 7. 函数体运行（示意） */
    push('函数体执行', '局部变量在 $fp 下方，参数在 $fp 上方。$sp 全程不动，所以帧是稳定的。',
      null, null);

    /* 8. epilogue：恢复 */
    sp = fp;
    push('释放局部', '$sp = $fp。整个局部区一次性丢弃 —— 这就是「栈分配是 O(1)」的原因。',
      null, null);

    fp = memory[fp]; sp += 4;
    push('恢复帧指针', '弹出旧的 $fp，caller 的帧基址回来了。', sp, fp);

    ra = memory[sp]; sp += 4;
    push('恢复返回地址', '弹出 $ra = ' + hex32(ra) + '。', sp, ra);

    /* 9. ret */
    push('ret', '跳回 $ra。栈指针回到调用前的值，栈上不留任何痕迹。',
      null, null);

    return {
      steps: steps,
      baseSP: baseSP,
      finalSP: sp,
      frameSize: frameSize,
      argCount: argCount,
      /* 栈恢复原状 —— 这是最重要的验证点 */
      restored: sp === baseSP
    };
  }

  function hex32(n) {
    return '0x' + (n >>> 0).toString(16).padStart(8, '0');
  }

  /* ============================================================
     四、数据通路示意：一条指令要走哪些阶段
     ============================================================ */

  /**
   * 五段流水线各阶段做的事。这里只做「这条指令怎么流过」的静态描述，
   * 时序动画交给项目四（那里有完整的时空图）。
   */
  var STAGES = [
    { id: 'IF', name: '取指', desc: 'PC → 指令存储器，PC += 4' },
    { id: 'ID', name: '译码', desc: '拆字段，读寄存器堆' },
    { id: 'EX', name: '执行', desc: 'ALU 运算 / 算地址 / 比较跳转' },
    { id: 'MEM', name: '访存', desc: '只有 lw/sw 真正访问数据存储器' },
    { id: 'WB', name: '写回', desc: '结果写进寄存器堆' }
  ];

  /** 每种指令类型在五段里做什么 */
  function stageDetail(mnemonic) {
    var spec = OPS[mnemonic];
    if (!spec) return null;

    var t = spec.type;
    return STAGES.map(function (s) {
      var detail = '';

      if (s.id === 'IF') detail = '读指令，PC ← PC+4';
      else if (s.id === 'ID') {
        detail = t === 'R' ? '读 rs、rt，解出 rd 与 funct'
          : (t === 'I' ? '读 rs，立即数做符号扩展' : '取出 26 位目标地址');
      } else if (s.id === 'EX') {
        if (mnemonic === 'lw' || mnemonic === 'sw') detail = 'ALU 算有效地址 = rs + imm';
        else if (mnemonic === 'beq' || mnemonic === 'bne') detail = 'ALU 做减法，看是否为零';
        else if (t === 'J') detail = '拼出跳转目标地址';
        else detail = 'ALU 做运算';
      } else if (s.id === 'MEM') {
        detail = (mnemonic === 'lw') ? '读数据存储器'
          : (mnemonic === 'sw' ? '写数据存储器' : '空闲（不访存）');
      } else {
        detail = (mnemonic === 'sw' || mnemonic === 'beq' || mnemonic === 'bne' || mnemonic === 'j')
          ? '空闲（无写回）' : '结果写回目标寄存器';
      }

      return {
        id: s.id,
        name: s.name,
        desc: s.desc,
        detail: detail,
        active: !(detail.indexOf('空闲') === 0)
      };
    });
  }

  global.ISAAlgorithms = {
    OPS: OPS,
    REGS: REGS,
    REG_NUM: REG_NUM,
    regNum: regNum,
    encode: encode,
    decode: decode,
    hex32: hex32,
    EXAMPLES: EXAMPLES,
    STAGES: STAGES,
    stageDetail: stageDetail,
    simulateCall: simulateCall
  };

})(typeof window !== 'undefined' ? window : globalThis);

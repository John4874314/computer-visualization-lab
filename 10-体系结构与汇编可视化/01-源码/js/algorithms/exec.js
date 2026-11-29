/**
 * 体系结构与汇编可视化 —— 程序执行模拟引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 一个最小但完整的 MIPS 解释器：寄存器堆、数据存储器、PC，
 *    逐条执行并产出「执行轨迹」。
 *
 * 2. 三段经典程序，覆盖三种控制流形态：
 *    循环（数组求和）、分支（找最大值）、递归（阶乘）
 *    每一段都给出真实的寄存器值与内存变化，不是示意。
 *
 * 3. 循环部分额外做「循环展开」对比：
 *    同一段代码展开 4 次后指令数减少多少、分支数减少多少 ——
 *    这是编译器优化的第一个真实例子。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、机器状态
     ============================================================ */

  function createMachine() {
    var regs = {};
    for (var i = 0; i < 32; i++) regs[i] = 0;
    regs[29] = 0x7fffeffc;  /* $sp */
    regs[30] = 0x7fffeffc;  /* $fp */

    return {
      regs: regs,
      mem: {},
      /* PC 用**程序下标**而不是字节地址。
         第一版直接用 0x00400000 当下标，数组越界取到 undefined，
         程序第一步就被判定 halt —— 三条示例程序全部跑不出结果。
         用下标的好处是跳转目标可以直接写成行号，不必换算字节地址。 */
      pc: 0,
      halted: false,
      cycles: 0
    };
  }

  /* ============================================================
     二、指令执行（最小指令集）
     ============================================================ */

  /**
   * 执行一条指令。
   * 指令用对象描述，避免在这里再做字符串解析 —— 解析由 isa.js 的 encode 负责。
   */
  function step(m) {
    if (m.halted) return { halted: true };

    var ins = m.program[m.pc];
    if (!ins) {
      m.halted = true;
      return { halted: true };
    }

    var r = m.regs;
    var before = {
      pc: m.pc,
      regs: snapshotRegs(r, ins),
      mem: Object.assign({}, m.mem)
    };

    var note = '';

    switch (ins.op) {
      case 'li':
        r[ins.rt] = ins.imm;
        note = '立即数装入 ' + regName(ins.rt) + ' = ' + ins.imm;
        break;

      case 'addi':
        r[ins.rt] = (r[ins.rs] + ins.imm) | 0;
        note = regName(ins.rt) + ' = ' + r[ins.rs] + ' + ' + ins.imm + ' = ' + r[ins.rt];
        break;

      case 'add':
        r[ins.rd] = (r[ins.rs] + r[ins.rt]) | 0;
        note = regName(ins.rd) + ' = ' + r[ins.rs] + ' + ' + r[ins.rt] + ' = ' + r[ins.rd];
        break;

      case 'sub':
        r[ins.rd] = (r[ins.rs] - r[ins.rt]) | 0;
        note = regName(ins.rd) + ' = ' + r[ins.rs] + ' - ' + r[ins.rt] + ' = ' + r[ins.rd];
        break;

      case 'mul':
        r[ins.rd] = (r[ins.rs] * r[ins.rt]) | 0;
        note = regName(ins.rd) + ' = ' + r[ins.rs] + ' × ' + r[ins.rt] + ' = ' + r[ins.rd];
        break;

      case 'slt':
        r[ins.rd] = r[ins.rs] < r[ins.rt] ? 1 : 0;
        note = regName(ins.rd) + ' = (' + r[ins.rs] + ' < ' + r[ins.rt] + ') ? 1 : 0 = ' + r[ins.rd];
        break;

      case 'lw': {
        var addr = (r[ins.rs] + ins.imm) | 0;
        r[ins.rt] = m.mem[addr] === undefined ? 0 : m.mem[addr];
        note = regName(ins.rt) + ' = Memory[' + addr + '] = ' + r[ins.rt];
        break;
      }

      case 'sw': {
        var saddr = (r[ins.rs] + ins.imm) | 0;
        m.mem[saddr] = r[ins.rt];
        note = 'Memory[' + saddr + '] = ' + regName(ins.rt) + ' = ' + r[ins.rt];
        break;
      }

      case 'beq':
        if (r[ins.rs] === r[ins.rt]) {
          m.pc = ins.target;
          note = regName(ins.rs) + ' == ' + regName(ins.rt) +
            '(' + r[ins.rs] + ')，跳转到 ' + ins.target;
          m.cycles++;
          return finish(m, ins, before, note, true);
        }
        note = regName(ins.rs) + ' ≠ ' + regName(ins.rt) +
          '(' + r[ins.rs] + ' vs ' + r[ins.rt] + ')，不跳转';
        break;

      case 'bne':
        if (r[ins.rs] !== r[ins.rt]) {
          m.pc = ins.target;
          note = regName(ins.rs) + ' ≠ ' + regName(ins.rt) + '，跳转到 ' + ins.target;
          m.cycles++;
          return finish(m, ins, before, note, true);
        }
        note = regName(ins.rs) + ' == ' + regName(ins.rt) + '，不跳转';
        break;

      case 'bge':
        if (r[ins.rs] >= r[ins.rt]) {
          m.pc = ins.target;
          note = regName(ins.rs) + ' ≥ ' + regName(ins.rt) + '，跳转到 ' + ins.target;
          m.cycles++;
          return finish(m, ins, before, note, true);
        }
        note = regName(ins.rs) + ' < ' + regName(ins.rt) + '，不跳转';
        break;

      case 'j':
        m.pc = ins.target;
        note = '无条件跳转到 ' + ins.target;
        m.cycles++;
        return finish(m, ins, before, note, true);

      case 'jal':
        r[31] = m.pc + 1;
        m.pc = ins.target;
        note = '$ra = ' + r[31] + '，跳转到 ' + ins.target;
        m.cycles++;
        return finish(m, ins, before, note, true);

      case 'jr':
        m.pc = r[ins.rs];
        note = '跳回 $ra = ' + m.pc;
        m.cycles++;
        return finish(m, ins, before, note, true);

      case 'syscall':
        m.halted = true;
        note = '程序结束';
        m.cycles++;
        return finish(m, ins, before, note, false);

      default:
        note = '未知指令 ' + ins.op;
    }

    m.pc++;
    m.cycles++;
    return finish(m, ins, before, note, false);
  }

  function finish(m, ins, before, note, jumped) {
    return {
      halted: m.halted,
      pc: before.pc,
      nextPc: m.pc,
      ins: ins,
      note: note,
      jumped: jumped,
      regsBefore: before.regs,
      regsAfter: snapshotRegs(m.regs, ins),
      memBefore: before.mem,
      memAfter: Object.assign({}, m.mem),
      cycles: m.cycles
    };
  }

  /** 只抓这条指令会读写的寄存器，避免快照整个 32 个 */
  function snapshotRegs(r, ins) {
    var out = {};
    ['rs', 'rt', 'rd'].forEach(function (k) {
      if (ins[k] !== undefined && ins[k] !== null) out[ins[k]] = r[ins[k]];
    });
    if (ins.op === 'jal') out[31] = r[31];
    return out;
  }

  function regName(n) {
    var names = ['$zero', '$at', '$v0', '$v1', '$a0', '$a1', '$a2', '$a3',
      '$t0', '$t1', '$t2', '$t3', '$t4', '$t5', '$t6', '$t7',
      '$s0', '$s1', '$s2', '$s3', '$s4', '$s5', '$s6', '$s7',
      '$t8', '$t9', '$k0', '$k1', '$gp', '$sp', '$fp', '$ra'];
    return names[n] === undefined ? 'r' + n : names[n];
  }

  /* ============================================================
     三、三段示例程序
     ============================================================ */

  /**
   * 程序一：数组求和（循环）
   *
   *   sum = 0
   *   for (i = 0; i < n; i++) sum += a[i]
   *
   * 用 $t0=sum, $t1=i, $t2=n, $t3=base
   */
  function programSum(n) {
    var prog = [
      { op: 'li', rt: 8, imm: 0, asm: 'li   $t0, 0        # sum = 0' },
      { op: 'li', rt: 9, imm: 0, asm: 'li   $t1, 0        # i = 0' },
      { op: 'li', rt: 10, imm: n, asm: 'li   $t2, ' + n + '        # n = ' + n },
      { op: 'li', rt: 11, imm: 0x1000, asm: 'li   $t3, 0x1000   # a 的基址' },

      /* 循环条件 */
      { op: 'bge', rs: 9, rt: 10, target: 10, asm: 'L:  bge  $t1, $t2, END' },

      /* 循环体：sum += a[i] */
      { op: 'lw', rt: 12, rs: 11, imm: 0, asm: '    lw   $t4, 0($t3)  # t4 = a[i]（先算偏移）' },
      { op: 'add', rd: 8, rs: 8, rt: 12, asm: '    add  $t0, $t0, $t4' },
      { op: 'addi', rt: 11, rs: 11, imm: 4, asm: '    addi $t3, $t3, 4   # 指针前移' },
      { op: 'addi', rt: 9, rs: 9, imm: 1, asm: '    addi $t1, $t1, 1   # i++' },
      { op: 'j', target: 4, asm: '    j    L' },

      { op: 'syscall', asm: 'END: syscall' }
    ];

    var m = createMachine();
    m.program = prog;
    /* 初始化数组内容 */
    for (var i = 0; i < n; i++) {
      m.mem[0x1000 + i * 4] = (i + 1) * 3;
    }
    return { machine: m, program: prog, kind: 'loop', n: n };
  }

  /**
   * 程序二：找最大值（分支）
   */
  function programMax(n) {
    /* 注意 END 的行号：数一遍就发现 syscall 在索引 12，不是 10。
       第一版 bge 写 target:10，跳到了 addi $t1 上，绕开了 syscall，
       于是程序永远在循环里 —— 跑满 2000 步上限才被截断。 */
    var prog = [
      { op: 'li', rt: 8, imm: 0, asm: 'li   $t0, 0        # max = 0' },
      { op: 'li', rt: 9, imm: 0, asm: 'li   $t1, 0        # i = 0' },
      { op: 'li', rt: 10, imm: n, asm: 'li   $t2, ' + n },
      { op: 'li', rt: 11, imm: 0x2000, asm: 'li   $t3, 0x2000' },

      { op: 'bge', rs: 9, rt: 10, target: 12, asm: 'L:  bge  $t1, $t2, END' },
      { op: 'lw', rt: 12, rs: 11, imm: 0, asm: '    lw   $t4, 0($t3)' },

      /* if (a[i] <= max) goto SKIP */
      { op: 'slt', rd: 13, rs: 8, rt: 12, asm: '    slt  $t5, $t0, $t4  # t5 = max < a[i]?' },
      { op: 'beq', rs: 13, rt: 0, target: 9, asm: '    beq  $t5, $zero, SKIP' },
      { op: 'add', rd: 8, rs: 12, rt: 0, asm: '    add  $t0, $t4, $zero # max = a[i]' },

      { op: 'addi', rt: 11, rs: 11, imm: 4, asm: 'SKIP:addi $t3, $t3, 4' },
      { op: 'addi', rt: 9, rs: 9, imm: 1, asm: '    addi $t1, $t1, 1' },
      { op: 'j', target: 4, asm: '    j    L' },
      { op: 'syscall', asm: 'END: syscall' }
    ];

    var m = createMachine();
    m.program = prog;
    var vals = [17, 4, 92, 23, 61, 8];
    for (var i = 0; i < Math.min(n, vals.length); i++) {
      m.mem[0x2000 + i * 4] = vals[i];
    }
    return { machine: m, program: prog, kind: 'branch', n: n };
  }

  /**
   * 程序三：递归阶乘（函数调用 + 栈）
   *
   *   fact(n) = n == 0 ? 1 : n * fact(n-1)
   *
   * 这里用「栈帧对象」模拟，因为真正的 MIPS 递归要写很多条指令，
   * 会淹没「递归怎么用栈」这个要点。栈帧的变化是真实的。
   */
  function programFactorial(n) {
    var frames = [];
    var sp = 0x7fffeffc;
    var steps = [];

    function recurse(k, depth) {
      var ra = 0x00400000 + depth * 4;
      var fpBefore = sp;

      /* prologue */
      sp -= 4;
      var raAddr = sp;
      frames.push({ addr: sp, value: ra, label: '返回地址 $ra' });
      steps.push({
        phase: 'call',
        depth: depth,
        n: k,
        sp: sp,
        note: '调用 fact(' + k + ')，$ra = ' + hex32(ra) + ' 压栈'
      });

      sp -= 4;
      var nAddr = sp;
      frames.push({ addr: sp, value: k, label: '参数 n' });
      steps.push({
        phase: 'save-n',
        depth: depth,
        n: k,
        sp: sp,
        note: '把 n = ' + k + ' 保存到栈上'
      });

      var result;
      if (k === 0) {
        result = 1;
        steps.push({
          phase: 'base',
          depth: depth,
          n: k,
          sp: sp,
          note: '基准情形：fact(0) = 1，不再递归'
        });
      } else {
        var sub = recurse(k - 1, depth + 1);
        result = k * sub;
        steps.push({
          phase: 'multiply',
          depth: depth,
          n: k,
          sp: sp,
          note: '取回 fact(' + (k - 1) + ') = ' + sub + '，乘上 n=' + k + ' 得 ' + result
        });
      }

      /* epilogue */
      frames.pop();
      sp += 4;
      frames.pop();
      sp += 4;

      steps.push({
        phase: 'return',
        depth: depth,
        n: k,
        sp: sp,
        note: '返回 fact(' + k + ') = ' + result + '，栈帧释放，$sp 回到 ' + hex32(sp)
      });

      return result;
    }

    var result = recurse(n, 0);

    return {
      kind: 'recursion',
      n: n,
      result: result,
      steps: steps,
      finalSp: sp,
      baseSP: 0x7fffeffc,
      restored: sp === 0x7fffeffc
    };
  }

  function hex32(n) {
    return '0x' + (n >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * 把一段程序跑到结束，收集全部轨迹。
   * maxSteps 防止死循环把页面挂死。
   */
  function runToEnd(m, maxSteps) {
    var limit = maxSteps || 2000;
    var trace = [];
    var guard = 0;

    while (!m.halted && guard < limit) {
      var t = step(m);
      trace.push(t);
      guard++;
      if (t.halted) break;
    }

    return {
      trace: trace,
      steps: trace.length,
      halted: m.halted,
      truncated: guard >= limit,
      finalRegs: Object.assign({}, m.regs),
      finalMem: Object.assign({}, m.mem)
    };
  }

  /* ============================================================
     四、循环展开的收益分析
     ============================================================ */

  /**
   * 同一段循环，不展开 vs 展开 k 次，比较指令数与分支数。
   *
   * 每次迭代的原始指令数：条件 1 + 加载 1 + 加法 1 + 指针 1 + 计数 1 + 跳回 1 = 6
   * 展开 k 次后：条件 1 + 循环体 4k + 指针/计数合并 2 + 跳回 1 = 4k + 4
   */
  function unrollCompare(iterations, k) {
    var perIter = 6;
    var original = iterations * perIter + 1;   /* +1 是最后那次退出判断 */

    var fullGroups = Math.floor(iterations / k);
    var remainder = iterations % k;

    /* 每组 4k + 4 条（条件 + 4k 条循环体 + 2 条更新 + 1 条跳回） */
    var unrolled = fullGroups * (4 * k + 4) + (4 * k + 4);
    /* 剩余不足一组的部分仍按原始方式 */
    unrolled += remainder * perIter;

    /* 分支数：原始每次迭代 2 条（条件 + 跳回），展开后每组 2 条 */
    var origBranches = iterations * 2 + 1;
    var unrolledBranches = (fullGroups + 1) * 2 + remainder * 2;

    return {
      iterations: iterations,
      k: k,
      originalInstrs: original,
      unrolledInstrs: unrolled,
      savedInstrs: original - unrolled,
      instrRatio: unrolled / original,
      originalBranches: origBranches,
      unrolledBranches: unrolledBranches,
      savedBranches: origBranches - unrolledBranches,
      branchRatio: unrolledBranches / origBranches
    };
  }

  /* ============================================================
     五、导出
     ============================================================ */

  global.ExecAlgorithms = {
    createMachine: createMachine,
    step: step,
    runToEnd: runToEnd,
    regName: regName,
    hex32: hex32,
    programSum: programSum,
    programMax: programMax,
    programFactorial: programFactorial,
    unrollCompare: unrollCompare
  };

})(typeof window !== 'undefined' ? window : globalThis);

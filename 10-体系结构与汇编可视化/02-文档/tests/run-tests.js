/**
 * 体系结构与汇编可视化 —— 算法层测试套件
 * ============================================================
 * 用 Node + vm 直接加载算法文件（不依赖浏览器），验证：
 *   一、指令编码：12 条标准编码向量、位宽分段、反汇编回环、符号扩展
 *   二、栈帧：调用时序、SP 完全恢复、递归深度
 *   三、分支预测：2 bit 状态机、交替模式失效、代价线性
 *   四、乱序执行：提速倍数、提交顺序、数据冒险
 *   五、程序执行：求和 45、最大值 92、阶乘、循环展开
 *
 * 关键定量结论：
 *   add $t0,$t1,$t2       = 0x012a4020
 *   addi $t0,$t0,100      = 0x21080064
 *   lw $t0,8($sp)         = 0x8fa80008
 *   beq $t0,$t1,4         = 0x11090004
 *   jal 0x00400000        = 0x0c100000
 *   数组 [3,6,9,12,15] 求和 = 45
 *   数组 [17,4,92,23,61,8] 最大 = 92
 *   fact(5) = 120
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ALGO_DIR = path.resolve(__dirname, '../../01-源码/js/algorithms');

/* ---------- 测试框架 ---------- */
let pass = 0, fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name + (detail ? '  →  ' + detail : ''));
    console.log('  ✗ ' + name + (detail ? '  →  ' + detail : ''));
  }
}
function approx(a, b, eps) { return Math.abs(a - b) < (eps || 1e-9); }
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}

/* ---------- 加载算法文件 ---------- */
function loadModule(file) {
  const sb = {
    window: {}, console, Math, JSON, Array, Object, String, Number,
    isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ALGO_DIR, file), 'utf8'), sb, { filename: file });
  return sb.window;
}

const I = loadModule('isa.js').ISAAlgorithms;
const P = loadModule('pipeline.js').PipelineAlgorithms;
const E = loadModule('exec.js').ExecAlgorithms;

/* ============================================================
   一、指令编码
   ============================================================ */
section('一、指令编码');

(function () {
  /* 12 条标准编码向量 —— 这是本项目最重要的一组对账 */
  const cases = [
    ['add', ['t0', 't1', 't2'], '0x012a4020'],
    ['sub', ['s0', 's1', 's2'], '0x02328022'],
    ['and', ['t0', 't1', 't2'], '0x012a4024'],
    ['or', ['t0', 't1', 't2'], '0x012a4025'],
    ['slt', ['t0', 't1', 't2'], '0x012a402a'],
    ['addi', ['t0', 't0', '100'], '0x21080064'],
    ['lw', ['t0', 'sp', '8'], '0x8fa80008'],
    ['sw', ['t0', 'sp', '8'], '0xafa80008'],
    ['beq', ['t0', 't1', '4'], '0x11090004'],
    ['bne', ['t0', 't1', '4'], '0x15090004'],
    ['j', ['1048576'], '0x08100000'],
    ['jal', ['1048576'], '0x0c100000']
  ];

  let allMatch = true;
  cases.forEach(function (c) {
    const r = I.encode(c[0], c[1]);
    if (r.hex !== c[2]) allMatch = false;
  });
  check('12 条标准编码向量全部一致', allMatch);

  /* 逐条也各报一次，便于定位 */
  cases.forEach(function (c) {
    const r = I.encode(c[0], c[1]);
    check(c[0] + ' ' + c[1].join(',') + ' = ' + c[2], r.hex === c[2], '得到 ' + r.hex);
  });
})();

/* ---------- 位宽与分段 ---------- */
(function () {
  const R = I.encode('add', ['t0', 't1', 't2']);
  check('R 型二进制 32 位', R.binary.length === 32);
  check('R 型分段 [6,5,5,5,5,6]',
    R.segments.join(',') === '6,5,5,5,5,6', R.segments.join(','));
  check('R 型分段和为 32',
    R.segments.reduce(function (a, b) { return a + b; }, 0) === 32);
  check('R 型有 6 个字段', R.fields.length === 6, String(R.fields.length));
  check('R 型字段名顺序正确',
    R.fields.map(function (f) { return f.name; }).join(',') === 'op,rs,rt,rd,shamt,funct');

  const Iv = I.encode('addi', ['t0', 't0', '100']);
  check('I 型分段 [6,5,5,16]', Iv.segments.join(',') === '6,5,5,16');
  check('I 型有 4 个字段', Iv.fields.length === 4);

  const J = I.encode('jal', ['1048576']);
  check('J 型分段 [6,26]', J.segments.join(',') === '6,26');
  check('J 型有 2 个字段', J.fields.length === 2);
})();

/* ---------- 符号扩展 ---------- */
(function () {
  const neg = I.encode('addi', ['t0', 't0', '-1']);
  check('addi 立即数 -1 的字段全为 1',
    (neg.word & 0xffff) === 0xffff, '0x' + (neg.word & 0xffff).toString(16));

  const dneg = I.decode(neg.word);
  check('反汇编把 -1 解回来', dneg.imm === -1, String(dneg.imm));

  const neg100 = I.encode('addi', ['t0', 't0', '-100']);
  const dneg100 = I.decode(neg100.word);
  check('反汇编把 -100 解回来', dneg100.imm === -100, String(dneg100.imm));
})();

/* ---------- 反汇编回环 ---------- */
(function () {
  const cases = ['add', 'sub', 'and', 'or', 'slt', 'addi', 'lw', 'sw', 'beq', 'bne', 'j', 'jal'];
  const argsOf = {
    add: ['t0', 't1', 't2'], sub: ['s0', 's1', 's2'],
    and: ['t0', 't1', 't2'], or: ['t0', 't1', 't2'], slt: ['t0', 't1', 't2'],
    addi: ['t0', 't0', '100'], lw: ['t0', 'sp', '8'], sw: ['t0', 'sp', '8'],
    beq: ['t0', 't1', '4'], bne: ['t0', 't1', '4'],
    j: ['1048576'], jal: ['1048576']
  };

  let ok = true;
  cases.forEach(function (m) {
    const r = I.encode(m, argsOf[m]);
    const d = I.decode(r.word);
    if (d.mnemonic !== m) ok = false;
  });
  check('12 条指令全部能反汇编回自身', ok);
})();

/* ---------- 寄存器解析 ---------- */
(function () {
  check('t0 = 8', I.regNum('t0') === 8);
  check('$t0 = 8', I.regNum('$t0') === 8);
  check('sp = 29', I.regNum('sp') === 29);
  check('$sp = 29', I.regNum('$sp') === 29);
  check('ra = 31', I.regNum('ra') === 31);
  check('zero = 0', I.regNum('zero') === 0);
  check('数字 8 解析为 8', I.regNum('8') === 8);
  check('未知寄存器兜底为 0', I.regNum('bogus') === 0);
  check('寄存器表 32 个', Object.keys(I.REGS).length === 32);
})();

/* ---------- 五段描述 ---------- */
(function () {
  check('五段定义完整', I.STAGES.length === 5);
  check('段名为 IF/ID/EX/MEM/WB',
    I.STAGES.map(function (s) { return s.id; }).join(',') === 'IF,ID,EX,MEM,WB');

  const lw = I.stageDetail('lw');
  check('lw 每段都活跃（含 MEM）',
    lw.every(function (s) { return s.active; }),
    lw.map(function (s) { return s.id + ':' + s.active; }).join(' '));

  const add = I.stageDetail('add');
  check('add 的 MEM 段空闲', add[3].active === false);
  check('add 的 WB 段活跃', add[4].active === true);

  const sw = I.stageDetail('sw');
  check('sw 的 WB 段空闲', sw[4].active === false);
  check('sw 的 MEM 段活跃', sw[3].active === true);

  const beq = I.stageDetail('beq');
  check('beq 的 WB 段空闲', beq[4].active === false);
})();

/* ============================================================
   二、栈帧
   ============================================================ */
section('二、栈帧与调用');

(function () {
  const sim = I.simulateCall(32, 2);

  check('步骤数 >= 10', sim.steps.length >= 10, String(sim.steps.length));
  check('$sp 完全恢复到调用前', sim.restored === true,
    '$sp=' + sim.finalSP + ' base=' + sim.baseSP);
  check('finalSP 等于 baseSP', sim.finalSP === sim.baseSP);
  check('末步是 ret',
    sim.steps[sim.steps.length - 1].label === 'ret');

  /* 逐步骤检查 SP 单调下降然后上升 */
  const sps = sim.steps.map(function (s) { return s.sp; });
  const minSp = Math.min.apply(null, sps);
  check('SP 下探到最低后再回来', minSp < sim.baseSP);
  check('最低点 = base - (8 + frameSize + args*4)',
    minSp === sim.baseSP - 8 - 32 - 2 * 4,
    'min=' + minSp + ' 期望=' + (sim.baseSP - 8 - 32 - 8));

  /* 不同参数 */
  const sim2 = I.simulateCall(16, 0);
  check('frameSize=16 且无参数时也能恢复', sim2.restored === true);
  check('frameSize 影响最低点',
    Math.min.apply(null, sim2.steps.map(function (s) { return s.sp; })) >
    minSp);

  const sim3 = I.simulateCall(64, 4);
  check('frameSize=64 且 4 参数也能恢复', sim3.restored === true);
})();

/* ---------- 递归阶乘 ---------- */
(function () {
  const expects = [[0, 1], [1, 1], [3, 6], [5, 120], [7, 5040]];
  let ok = true;
  expects.forEach(function (pair) {
    const f = E.programFactorial(pair[0]);
    if (f.result !== pair[1] || !f.restored) ok = false;
  });
  check('阶乘 0/1/3/5/7 全部正确且栈恢复', ok);

  const f5 = E.programFactorial(5);
  check('fact(5) 有基准情形', f5.steps.some(function (s) { return s.phase === 'base'; }));
  check('fact(5) 有 5 次相乘',
    f5.steps.filter(function (s) { return s.phase === 'multiply'; }).length === 5);
  check('fact(5) 有 6 次返回',
    f5.steps.filter(function (s) { return s.phase === 'return'; }).length === 6);
  check('fact(0) 无相乘步骤',
    E.programFactorial(0).steps.filter(function (s) { return s.phase === 'multiply'; }).length === 0);
})();

/* ============================================================
   三、分支预测
   ============================================================ */
section('三、分支预测');

(function () {
  /* 2 bit 状态机迁移 */
  const r = P.simulatePredictor([true, true, true], 1);
  check('连续跳转最后到强跳（state 3）',
    r.history[2].stateAfter === 3, String(r.history[2].stateAfter));
  check('初态弱不跳时第一条预测错',
    r.history[0].hit === false);

  const r2 = P.simulatePredictor([false, false, false], 1);
  check('一直不跳三条全对', r2.correct === 3);

  /* 交替模式：2 bit 的弱点是滞后性 */
  const patterns = P.makePatterns(20);
  const alt = patterns.filter(function (p) { return p.id === 'alt'; })[0];
  const altRes = P.simulatePredictor(alt.taken, 1);
  check('严格交替模式下准确率极低（<15%）',
    altRes.accuracy < 0.15, (altRes.accuracy * 100).toFixed(1) + '%');

  const cmp = P.comparePredictors(alt.taken);
  const oneBit = cmp.filter(function (s) { return s.id === 'bit1'; })[0];
  check('交替模式下 1 bit 准确率为 0', oneBit.accuracy === 0,
    String(oneBit.accuracy));

  /* 循环模式应当很高 */
  const loop = patterns.filter(function (p) { return p.id === 'loop'; })[0];
  const loopRes = P.simulatePredictor(loop.taken, 1);
  check('循环模式下准确率 > 80%',
    loopRes.accuracy > 0.8, (loopRes.accuracy * 100).toFixed(1) + '%');

  /* 策略对比 */
  check('五种策略都有结果', cmp.length === 5);
  const alwaysNot = cmp.filter(function (s) { return s.id === 'always-not'; })[0];
  check('交替模式下静态永不跳 = 50%',
    approx(alwaysNot.accuracy, 0.5), String(alwaysNot.accuracy));
})();

/* ---------- 代价计算 ---------- */
(function () {
  const c = P.branchCost(20, 0.95, 0.2);
  /* 手算：0.05 × 19 × 0.2 × 1000 = 190 */
  check('深度 20 / 95% / 20% → 每千条 190 周期',
    approx(c.penaltyPerK, 190, 0.5), c.penaltyPerK.toFixed(2));
  check('CPI = 1.19', approx(c.cpi, 1.19, 0.005), c.cpi.toFixed(3));
  /* penaltyPerBranch 是「按错误率加权后每条分支的期望浪费」，
     所以 = 0.05 × 19 = 0.95。真正的 19 是 depth-1 本身。 */
  check('每条分支的期望浪费 = 0.05 × 19 = 0.95 周期',
    approx(c.penaltyPerBranch, 0.95, 1e-6), c.penaltyPerBranch.toFixed(4));
  check('单次预测错误的实际代价 = depth-1 = 19 周期',
    c.depth - 1 === 19, String(c.depth - 1));

  /* 单调性 */
  check('准确率越高代价越低',
    P.branchCost(20, 0.99, 0.2).penaltyPerK < P.branchCost(20, 0.9, 0.2).penaltyPerK);
  check('流水线越深代价越高',
    P.branchCost(40, 0.95, 0.2).penaltyPerK > P.branchCost(10, 0.95, 0.2).penaltyPerK);
  check('分支占比越高代价越高',
    P.branchCost(20, 0.95, 0.4).penaltyPerK > P.branchCost(20, 0.95, 0.1).penaltyPerK);

  /* 边界 */
  check('准确率 100% 时代价为 0',
    approx(P.branchCost(20, 1.0, 0.2).penaltyPerK, 0));
})();

/* ============================================================
   四、乱序执行
   ============================================================ */
section('四、乱序执行');

(function () {
  const d = P.compareOOO(P.OOO_PROGRAM);

  check('顺序执行 = 各延迟之和 16',
    d.inOrder.totalCycles === 16, String(d.inOrder.totalCycles));
  check('乱序执行 13 周期', d.outOfOrder.totalCycles === 13,
    String(d.outOfOrder.totalCycles));
  check('节省 3 个周期', d.saved === 3, String(d.saved));
  check('加速比约 1.23', approx(d.speedup, 16 / 13, 1e-9), d.speedup.toFixed(3));

  /* 顺序执行的特性：每条都紧接上一条 */
  let sequential = true;
  for (let i = 1; i < d.inOrder.timeline.length; i++) {
    if (d.inOrder.timeline[i].start !== d.inOrder.timeline[i - 1].end) {
      sequential = false;
    }
  }
  check('顺序执行每条紧接上一条', sequential);

  /* 乱序：i3(sub) 不该等 i1(mul) */
  const tl = d.outOfOrder.timeline;
  check('i3(sub) 在 i1(mul) 完成前就开始', tl[2].start < tl[0].end,
    'i3.start=' + tl[2].start + ' i1.end=' + tl[0].end);
  check('i3(sub) 被标记为未停顿或停顿较少',
    tl[2].start <= tl[1].end, 'i3.start=' + tl[2].start + ' i2.end=' + tl[1].end);

  /* 提交必须严格按程序序 */
  let commitOk = true;
  for (let i = 1; i < tl.length; i++) {
    if (tl[i].committed <= tl[i - 1].committed) commitOk = false;
  }
  check('提交严格按程序序（前一条早于后一条）', commitOk);

  /* 末条提交时间 = 总周期 */
  check('总周期 = 最后一条的提交时间',
    d.outOfOrder.totalCycles === tl[tl.length - 1].committed);
})();

/* ---------- 数据冒险 ---------- */
(function () {
  const stall = P.hazardCost('stall');
  const forward = P.hazardCost('forward');
  const reorder = P.hazardCost('reorder');

  check('不转发 = 10 周期', stall.cycles === 10);
  check('转发 = 7 周期', forward.cycles === 7);
  check('重排序 = 5 周期', reorder.cycles === 5);
  check('转发快于不转发', forward.cycles < stall.cycles);
  check('重排序快于转发', reorder.cycles < forward.cycles);
  check('重排序无气泡', reorder.bubbles === 0);
  check('不转发有 2 个气泡', stall.bubbles === 2);
})();

/* ---------- 存储层次 ---------- */
(function () {
  check('存储层次 6 级', P.MEMORY_LATENCY.length === 6);
  check('寄存器 1 周期', P.MEMORY_LATENCY[0].cycles === 1);
  check('L1 = 4 周期', P.MEMORY_LATENCY[1].cycles === 4);
  check('主存 = 200 周期', P.MEMORY_LATENCY[4].cycles === 200);
  check('延迟严格递增',
    P.MEMORY_LATENCY.every(function (m, i, arr) {
      return i === 0 || m.cycles > arr[i - 1].cycles;
    }));

  const mc = P.missCost(0.05, 0.8);
  check('AMAT > L1 命中时间', mc.amat > 4, mc.amat.toFixed(2));
  check('缺失率越高 AMAT 越大',
    P.missCost(0.1, 0.8).amat > P.missCost(0.02, 0.8).amat);
  check('L2 命中率越高 AMAT 越小',
    P.missCost(0.05, 0.95).amat < P.missCost(0.05, 0.5).amat);
})();

/* ============================================================
   五、程序执行
   ============================================================ */
section('五、程序执行');

(function () {
  /* 数组求和 */
  const sumRes = E.runToEnd(E.programSum(5).machine);
  check('求和程序正常结束', sumRes.halted === true);
  check('sum = 45（3+6+9+12+15）', sumRes.finalRegs[8] === 45,
    String(sumRes.finalRegs[8]));
  check('循环计数 i = 5', sumRes.finalRegs[9] === 5);
  check('指针前移 20 字节', sumRes.finalRegs[11] === 0x1000 + 20);

  /* 找最大值 */
  const maxRes = E.runToEnd(E.programMax(6).machine);
  check('找最大值程序正常结束', maxRes.halted === true);
  check('max = 92', maxRes.finalRegs[8] === 92, String(maxRes.finalRegs[8]));

  /* 单步一致性 */
  const m1 = E.programSum(3).machine;
  const step1 = E.step(m1);
  check('单步返回正确的 pc 与 nextPc',
    step1.pc === 0 && step1.nextPc === 1,
    'pc=' + step1.pc + ' next=' + step1.nextPc);
  check('单步带寄存器快照',
    step1.regsBefore !== undefined && step1.regsAfter !== undefined);

  const m2 = E.programSum(3).machine;
  const batch = E.runToEnd(m2);
  const stepwise = E.programSum(3).machine;
  while (!stepwise.halted) E.step(stepwise);
  check('分批单步与一次跑完结果一致',
    batch.finalRegs[8] === stepwise.regs[8]);
})();

/* ---------- 循环展开 ---------- */
(function () {
  const u1 = E.unrollCompare(100, 1);
  const u2 = E.unrollCompare(100, 2);
  const u4 = E.unrollCompare(100, 4);
  const u8 = E.unrollCompare(100, 8);

  check('展开 4 次减少指令数', u4.unrolledInstrs < u1.unrolledInstrs,
    u1.unrolledInstrs + ' → ' + u4.unrolledInstrs);
  check('展开 4 次大幅减少分支数', u4.unrolledBranches < u1.unrolledBranches / 3,
    u1.unrolledBranches + ' → ' + u4.unrolledBranches);
  check('展开 8 次分支比展开 4 次更少',
    u8.unrolledBranches < u4.unrolledBranches);

  /* 分支减少比例远大于指令减少比例 —— 这是核心结论 */
  const instrReduce = 1 - u4.unrolledInstrs / u1.unrolledInstrs;
  const branchReduce = 1 - u4.unrolledBranches / u1.unrolledBranches;
  check('分支减少比例远大于指令减少比例',
    branchReduce > instrReduce * 2,
    '指令减 ' + (instrReduce * 100).toFixed(1) + '%，分支减 ' +
    (branchReduce * 100).toFixed(1) + '%');
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(60));
console.log('测试结果：' + pass + ' 通过，' + fail + ' 失败');
console.log('='.repeat(60));

if (fail > 0) {
  console.log('\n失败项：');
  failures.forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });
  process.exit(1);
} else {
  console.log('\n全部通过 ✓');
  process.exit(0);
}

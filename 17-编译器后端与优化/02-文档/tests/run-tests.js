/**
 * 编译器后端与优化 —— 测试套件
 * ============================================================
 * 验证：
 *   一、CFG 与支配：idom、支配集合、支配边界
 *   二、SSA：phi 插入位置
 *   三、依赖图与调度：RAW/WAR/WAW、列表调度、关键路径
 *   四、优化遍：常量折叠、死代码消除、循环不变量外提
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ALGO_DIR = path.resolve(__dirname, '../../01-源码/js/algorithms');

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
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}
function q(cond, a, b) {
  return a === b;
}

const sb = {
  window: {}, console, Math, JSON, Array, Object, String, Number,
  isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp
};
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(
  fs.readFileSync(path.join(ALGO_DIR, 'compiler.js'), 'utf8'),
  sb, { filename: 'compiler.js' }
);
const C = sb.window.CompilerAlgorithms;

/* 每次都要新的 CFG —— buildSSA 会给指令加标记，重复用会污染 */
function freshDiamond() {
  return C.createCFG(JSON.parse(JSON.stringify(C.CFG_DIAMOND)));
}
function freshLoop() {
  return C.createCFG(JSON.parse(JSON.stringify(C.CFG_LOOP)));
}

/* ============================================================
   一、CFG 与支配
   ============================================================ */
section('一、CFG 与支配');

(function () {
  const cfg = freshDiamond();
  check('4 个块', cfg.blocks.length === 4, String(cfg.blocks.length));
  check('入口是 entry', cfg.entry === 'entry', cfg.entry);

  const d = C.computeDominators(cfg);

  check('入口的 idom 是自己', d.idom.entry === 'entry', d.idom.entry);

  /* 菱形结构：then/else 只被 entry 支配，join 被所有人支配 */
  check('then 的 idom 是 entry', d.idom.then === 'entry', d.idom.then);
  check('else 的 idom 是 entry', d.idom.else === 'entry', d.idom.else);
  check('join 的 idom 是 entry', d.idom.join === 'entry', d.idom.join);

  /* 支配集合 */
  check('entry 只支配自己', Object.keys(d.dom.entry).length === 1,
    Object.keys(d.dom.entry).join(','));
  /* join 只被 entry 和它自己支配 —— then 不支配 join（还能走 else） */
  check('join 被 2 个块支配（entry + 自己）',
    Object.keys(d.dom.join).length === 2,
    Object.keys(d.dom.join).join(','));

  /* 前驱 */
  check('join 有 2 个前驱', d.preds.join.length === 2,
    d.preds.join.join(','));
  check('then 的前驱是 entry', d.preds.then.join(',') === 'entry',
    d.preds.then.join(','));
})();

(function () {
  const cfg = freshLoop();
  const d = C.computeDominators(cfg);

  /* 循环结构：loop 支配 body 和 exit */
  check('loop 的 idom 是 entry', d.idom.loop === 'entry', d.idom.loop);
  check('body 的 idom 是 loop', d.idom.body === 'loop', d.idom.body);
  check('exit 的 idom 是 loop', d.idom.exit === 'loop', d.idom.exit);

  /* loop 被 loop 支配（回边造成的） */
  check('loop 在 body 的支配集合里',
    d.dom.body.loop === true, JSON.stringify(d.dom.body));

  /* body 的前驱有两个：loop 和它自己（回边） */
  check('body 的前驱包含 loop', d.preds.body.indexOf('loop') >= 0,
    d.preds.body.join(','));
})();

(function () {
  /* 支配边界 */
  const cfg = freshDiamond();
  const d = C.computeDominators(cfg);
  const df = C.dominanceFrontier(cfg, d);

  console.log('  菱形 CFG 的支配边界：');
  Object.keys(df).forEach(function (k) {
    console.log('    DF(' + k + ') = [' + df[k].join(', ') + ']');
  });

  /* then 的 DF 应当包含 join */
  check('DF(then) 含 join', df.then.indexOf('join') >= 0, df.then.join(','));
  check('DF(else) 含 join', df.else.indexOf('join') >= 0, df.else.join(','));
  /* 入口的 DF 为空（没有前驱汇合） */
  check('DF(entry) 为空', df.entry.length === 0, df.entry.join(','));
})();

(function () {
  /* 循环的支配边界：loop 出现在 body 的 DF 里 */
  const cfg = freshLoop();
  const d = C.computeDominators(cfg);
  const df = C.dominanceFrontier(cfg, d);

  console.log('  循环 CFG 的支配边界：');
  Object.keys(df).forEach(function (k) {
    console.log('    DF(' + k + ') = [' + df[k].join(', ') + ']');
  });

  check('DF(body) 含 loop（回边）',
    df.body.indexOf('loop') >= 0, df.body.join(','));
})();

/* ============================================================
   二、SSA 与 phi
   ============================================================ */
section('二、SSA 与 phi');

(function () {
  const cfg = freshDiamond();
  const ssa = C.buildSSA(cfg);

  console.log('  phi 位置：' + JSON.stringify(ssa.phiAt));

  /* x 在 entry/then/else 都有定义，join 需要 phi */
  check('join 处有 phi', !!ssa.phiAt.join, JSON.stringify(ssa.phiAt));
  check('join 的 phi 针对变量 x',
    ssa.phiAt.join && ssa.phiAt.join.indexOf('x') >= 0,
    JSON.stringify(ssa.phiAt.join));

  /* entry 处不需要 phi */
  check('entry 处没有 phi', !ssa.phiAt.entry,
    JSON.stringify(ssa.phiAt.entry || null));

  /* 恰好 1 个 phi */
  check('总共 1 个 phi', ssa.phiCount === 1, String(ssa.phiCount));
})();

(function () {
  const cfg = freshLoop();
  const ssa = C.buildSSA(cfg);

  console.log('  循环 phi 位置：' + JSON.stringify(ssa.phiAt));

  /* i 在 entry 和 body 定义，loop 是汇合点 */
  check('loop 处有 phi', !!ssa.phiAt.loop, JSON.stringify(ssa.phiAt));
  check('loop 的 phi 针对 i',
    ssa.phiAt.loop && ssa.phiAt.loop.indexOf('i') >= 0,
    JSON.stringify(ssa.phiAt.loop));

  /* 循环的 phi 数量应当 >= 1 */
  check('循环至少 1 个 phi', ssa.phiCount >= 1, String(ssa.phiCount));
})();

(function () {
  /* 没有分支的直线代码：不需要 phi */
  const cfg = C.createCFG([
    { id: 'a', succ: ['b'], instrs: [{ op: 'const', dst: 'v', value: 1 }] },
    { id: 'b', succ: [], instrs: [{ op: 'ret', src: ['v'] }] }
  ]);
  const ssa = C.buildSSA(cfg);

  check('直线代码没有 phi', ssa.phiCount === 0, String(ssa.phiCount));
})();

(function () {
  /* 多个变量都要 phi 时，join 处应有两个 */
  const cfg = C.createCFG([
    { id: 'entry', succ: ['t', 'e'], instrs: [
      { op: 'const', dst: 'p', value: 1 },
      { op: 'const', dst: 'q', value: 2 }
    ] },
    { id: 't', succ: ['j'], instrs: [
      { op: 'add', dst: 'p', src: ['p', 'one'] },
      { op: 'add', dst: 'q', src: ['q', 'one'] }
    ] },
    { id: 'e', succ: ['j'], instrs: [
      { op: 'mul', dst: 'p', src: ['p', 'two'] },
      { op: 'mul', dst: 'q', src: ['q', 'two'] }
    ] },
    { id: 'j', succ: [], instrs: [{ op: 'ret', src: ['p', 'q'] }] }
  ]);
  const ssa = C.buildSSA(cfg);

  console.log('  双变量 phi：' + JSON.stringify(ssa.phiAt));

  check('j 处有 2 个 phi',
    ssa.phiAt.j && ssa.phiAt.j.length === 2,
    JSON.stringify(ssa.phiAt.j));
  check('phi 变量是 p 和 q',
    ssa.phiAt.j && ssa.phiAt.j.join(',') === 'p,q',
    (ssa.phiAt.j || []).join(','));
})();

/* ============================================================
   三、依赖图与调度
   ============================================================ */
section('三、依赖图与调度');

(function () {
  /* 简单 RAW：a = 1; b = a + 1 */
  const instrs = [
    { op: 'const', dst: 'a', value: 1 },
    { op: 'add', dst: 'b', src: ['a'] }
  ];
  const edges = C.buildDependencyGraph(instrs);

  check('有 1 条依赖边', edges.length === 1, String(edges.length));
  check('类型是 RAW', edges[0].type === 'RAW', edges[0].type);
  check('从 0 到 1', edges[0].from === 0 && edges[0].to === 1,
    edges[0].from + '→' + edges[0].to);
})();

(function () {
  /* WAR：a = 1; b = a; a = 2 */
  const instrs = [
    { op: 'const', dst: 'a', value: 1 },
    { op: 'add', dst: 'b', src: ['a'] },
    { op: 'const', dst: 'a', value: 2 }
  ];
  const edges = C.buildDependencyGraph(instrs);

  const wars = edges.filter(e => e.type === 'WAR');
  check('有 WAR 依赖', wars.length >= 1, String(wars.length));
  /* 读 a 的那条（idx1）必须在写 a 的（idx2）之前 */
  check('WAR 从读方指向写方',
    wars.some(e => e.from === 1 && e.to === 2),
    wars.map(e => e.from + '→' + e.to).join(','));
})();

(function () {
  /* WAW：a = 1; a = 2 */
  const instrs = [
    { op: 'const', dst: 'a', value: 1 },
    { op: 'const', dst: 'a', value: 2 }
  ];
  const edges = C.buildDependencyGraph(instrs);

  const waws = edges.filter(e => e.type === 'WAW');
  check('有 WAW 依赖', waws.length === 1, String(waws.length));
})();

(function () {
  /* 独立指令没有依赖 */
  const instrs = [
    { op: 'const', dst: 'a', value: 1 },
    { op: 'const', dst: 'b', value: 2 }
  ];
  const edges = C.buildDependencyGraph(instrs);
  check('独立指令无依赖', edges.length === 0, String(edges.length));
})();

(function () {
  /* 列表调度：两条独立指令，宽度 2 → 1 个周期完成 */
  const instrs = [
    { op: 'const', dst: 'a', value: 1 },
    { op: 'const', dst: 'b', value: 2 }
  ];
  const r = C.listSchedule(instrs, { width: 2 });

  check('宽度 2 时 2 条独立指令并行',
    r.totalCycles === 1 || r.totalCycles === 0,
    String(r.totalCycles));
  check('两条都在周期 0 开始',
    r.startCycle[0] === 0 && r.startCycle[1] === 0,
    r.startCycle.join(','));
})();

(function () {
  /* 宽度 1：必须串行 */
  const instrs = [
    { op: 'add', dst: 'a', src: ['x', 'y'] },
    { op: 'add', dst: 'b', src: ['p', 'q'] }
  ];
  const r = C.listSchedule(instrs, { width: 1 });

  check('宽度 1 时不能并行',
    r.startCycle[0] !== r.startCycle[1] || r.totalCycles >= 2,
    r.startCycle.join(',') + ' / 共 ' + r.totalCycles);
})();

(function () {
  /* 依赖链：每条都要等前一条真正算完（乘法延迟 3） */
  const instrs = [
    { op: 'const', dst: 'v0', value: 1 },
    { op: 'mul', dst: 'v1', src: ['v0', 'x'] },
    { op: 'mul', dst: 'v2', src: ['v1', 'x'] },
    { op: 'mul', dst: 'v3', src: ['v2', 'x'] }
  ];
  const r = C.listSchedule(instrs, { width: 4 });

  console.log('  1 条 const + 3 条乘法链：总周期 ' + r.totalCycles +
    '，关键路径 ' + r.criticalPath + '，宽度 4');

  /* const 1 + 3 次乘法各 3 = 10 */
  check('依赖链总周期 = 10', r.totalCycles === 10, String(r.totalCycles));

  /* 关键路径应当等于总周期 —— 单链时宽度帮不上忙 */
  check('关键路径等于总周期（单链）',
    r.criticalPath === r.totalCycles,
    r.criticalPath + ' vs ' + r.totalCycles);

  /* 关键：即使宽度 4，也不能比串行更快 —— 因为完全是串行依赖 */
  check('宽度 4 对纯依赖链毫无帮助',
    r.totalCycles === r.serialCycles,
    r.totalCycles + ' vs 串行 ' + r.serialCycles);
})();

(function () {
  /* 核心演示：同样 4 条乘法，依赖关系不同 */
  const p = C.dependencyDemos();

  console.log('  链式（t1→t2→t3→t4）：' + p.chain.totalCycles +
    ' 周期，关键路径 ' + p.chain.criticalPath);
  console.log('  独立（t1..t4 互相无关）：' + p.parallel.totalCycles +
    ' 周期，关键路径 ' + p.parallel.criticalPath);

  /* 链式：4 条乘法 × 3 周期 = 12 */
  check('链式共 12 周期', p.chain.totalCycles === 12,
    String(p.chain.totalCycles));

  /* 独立：宽度 4 时一个周期全发出去，3 周期完成 */
  check('独立只需 3 周期', p.parallel.totalCycles === 3,
    String(p.parallel.totalCycles));

  /* 指令数完全相同 —— 差别纯粹来自依赖 */
  check('两者指令数相同',
    p.chain.instrs.length === p.parallel.instrs.length,
    p.chain.instrs.length + ' vs ' + p.parallel.instrs.length);

  /* 加速比正好 4 倍 */
  check('4 倍加速比', p.chain.totalCycles / p.parallel.totalCycles === 4,
    (p.chain.totalCycles / p.parallel.totalCycles).toFixed(2));

  /* 链式没有任何空转（一直在算），也没有并行的余地 */
  check('链式串行周期 = 调度周期',
    p.chain.totalCycles === p.chain.serialCycles,
    p.chain.totalCycles + ' vs ' + p.chain.serialCycles);

  /* 独立链的串行周期是 12，调度后 3 */
  check('独立链从 12 降到 3',
    p.parallel.serialCycles === 12 && p.parallel.totalCycles === 3,
    p.parallel.serialCycles + ' → ' + p.parallel.totalCycles);
})();

/* ============================================================
   四、优化遍
   ============================================================ */
section('四、优化遍');

(function () {
  /* 常量折叠 */
  const instrs = [
    { op: 'const', dst: 'a', value: 2 },
    { op: 'const', dst: 'b', value: 3 },
    { op: 'add', dst: 'c', src: ['a', 'b'] },
    { op: 'mul', dst: 'd', src: ['c', 'b'] }
  ];
  const r = C.constantFold(instrs);

  console.log('  折叠后：' + r.instrs.map(i =>
    i.op === 'const' ? i.dst + '=' + i.value : i.op).join(' → '));

  check('折叠了 2 条', r.count === 2, String(r.count));
  check('c 折叠成 5',
    r.instrs.some(i => i.dst === 'c' && i.value === 5),
    JSON.stringify(r.instrs.find(i => i.dst === 'c')));
  check('d 折叠成 15',
    r.instrs.some(i => i.dst === 'd' && i.value === 15),
    JSON.stringify(r.instrs.find(i => i.dst === 'd')));
})();

(function () {
  /* 非全常量不折叠 */
  const instrs = [
    { op: 'const', dst: 'a', value: 2 },
    { op: 'add', dst: 'c', src: ['a', 'x'] }   /* x 不是常量 */
  ];
  const r = C.constantFold(instrs);
  check('有非常量时不折叠', r.count === 0, String(r.count));
})();

(function () {
  /* 死代码消除 */
  const instrs = [
    { op: 'const', dst: 'a', value: 1 },
    { op: 'const', dst: 'dead', value: 99 },   /* 没人用 */
    { op: 'add', dst: 'b', src: ['a'] },
    { op: 'ret', src: ['b'] }
  ];
  const r = C.deadCodeEliminate(instrs, ['b']);

  console.log('  删除 ' + r.count + ' 条：' +
    r.removed.map(i => i.dst).join(',') + '；保留 ' +
    r.instrs.length + ' 条');

  check('删掉 1 条', r.count === 1, String(r.count));
  check('删的是 dead',
    r.removed[0] && r.removed[0].dst === 'dead',
    JSON.stringify(r.removed));
  check('ret 被保留', r.instrs.some(i => i.op === 'ret'));

  /* a 的定义因为 b 用到而被连带保留 */
  check('a 的定义被保留',
    r.instrs.some(i => i.dst === 'a'), JSON.stringify(r.instrs));
})();

(function () {
  /* 链式死代码：a 定义→b 定义→没人用，两条都要删 */
  const instrs = [
    { op: 'const', dst: 'a', value: 1 },
    { op: 'add', dst: 'b', src: ['a'] },
    { op: 'ret', src: ['other'] }
  ];
  const r = C.deadCodeEliminate(instrs, ['other']);

  check('链式死代码全部删除', r.count === 2, String(r.count));
  check('只剩 ret', r.instrs.length === 1, String(r.instrs.length));
})();

(function () {
  /* 循环不变量外提。
     关键：循环体必须包含「定义 i 的那条」，否则 i 会被当成循环外变量，
     依赖 i 的指令也会被误判成不变量 —— 第一版就是这么写错用例的。 */
  const instrs = [
    { op: 'const', dst: 'c1', value: 10 },        /* 循环外 */
    { op: 'const', dst: 'c2', value: 20 },        /* 循环外 */
    { op: 'mul', dst: 'inv', src: ['c1', 'c2'] }, /* 循环内，但不变量 ← 可提 */
    { op: 'mul', dst: 't1', src: ['inv', 'i'] },  /* 循环内，依赖 i ← 不可提 */
    { op: 'add', dst: 'i', src: ['i', 'one'] }    /* 循环内，定义 i */
  ];
  /* 循环体是索引 2、3、4 */
  const r = C.loopInvariantHoist(instrs, [2, 3, 4], ['inv']);

  console.log('  外提 ' + r.count + ' 条：' +
    r.hoisted.map(i => i.dst).join(',') + '（循环体 3 条）');

  check('外提了 1 条', r.count === 1, String(r.count));
  check('外提的是 inv',
    r.hoisted[0] && r.hoisted[0].dst === 'inv',
    JSON.stringify(r.hoisted.map(i => i.dst)));
  check('外提后排在最前',
    r.instrs[0].dst === 'inv', r.instrs[0].dst);

  /* 依赖 i 的那条没被提 —— 这才是 LICM 的正确性关键 */
  check('依赖循环变量的没被提',
    !r.hoisted.some(i => i.dst === 't1'),
    JSON.stringify(r.hoisted.map(i => i.dst)));

  /* 循环变量自己的更新当然也不能提 */
  check('循环变量更新没被提',
    !r.hoisted.some(i => i.dst === 'i'),
    JSON.stringify(r.hoisted.map(i => i.dst)));
})();

(function () {
  /* 没有不变量时一条都不提 */
  const instrs = [
    { op: 'mul', dst: 't1', src: ['i', 'x'] },
    { op: 'add', dst: 'i', src: ['i', 'one'] }
  ];
  const r = C.loopInvariantHoist(instrs, [0, 1], ['t1']);
  check('无不变量时不提', r.count === 0, String(r.count));
})();

(function () {
  /* 连锁外提：提了 a 之后，只依赖 a 的 b 也变成不变量 */
  const instrs = [
    { op: 'const', dst: 'k', value: 2 },       /* 循环外 */
    { op: 'mul', dst: 'a', src: ['k', 'k'] },  /* 可提 */
    { op: 'mul', dst: 'b', src: ['a', 'k'] },  /* a 提走后，b 也可提 */
    { op: 'mul', dst: 'c', src: ['b', 'i'] },  /* 依赖 i，不可提 */
    { op: 'add', dst: 'i', src: ['i', 'one'] }
  ];
  const r = C.loopInvariantHoist(instrs, [1, 2, 3, 4], ['c']);

  console.log('  连锁外提 ' + r.count + ' 条：' +
    r.hoisted.map(i => i.dst).join(','));

  check('连锁外提 2 条（a 和 b）', r.count === 2, String(r.count));
  check('a 和 b 都被提',
    r.hoisted.map(i => i.dst).join(',') === 'a,b',
    r.hoisted.map(i => i.dst).join(','));
  check('c 没被提', !r.hoisted.some(i => i.dst === 'c'));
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

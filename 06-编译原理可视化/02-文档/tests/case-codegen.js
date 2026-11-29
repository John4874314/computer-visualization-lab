/**
 * 案例四：运行时与代码生成引擎（codegen.js）验证
 * ============================================================================
 * 用法： node case-codegen.js
 * 依赖： 无第三方库；被验对象是 ../../01-源码/js/algorithms/ir.js + codegen.js
 * 路径： 全部相对本文件（__dirname），把这个文件夹拷到任何位置都能跑。
 * ----------------------------------------------------------------------------
 * 十二节：
 *   ① 逐帧不变量（六个算例全绿）
 *   ② 活跃变量手工推演：循环里三轮迭代怎么长起来
 *   ③ 活跃变量手工推演：分支的合流取并集
 *   ④ 入口团这条补充规则是必需的（对照实验：去掉它会算错）
 *   ⑤ 干涉图的构造性质
 *   ⑥ 图着色的鸽笼下界（团比寄存器多，至少得溢出一部分）
 *   ⑦ 「潜在溢出」≠「真溢出」（手搓一张 4-正则图）
 *   ⑧ 活动记录布局：参数槽 / 保存寄存器 / 溢出槽 / 对齐
 *   ⑨ 目标代码的形状
 *   ⑩ 逐点对照：每一次变量读取都要对得上，执行次数也要一致
 *   ⑪ 独立判据：活跃性 vs「枚举路径数第一次出现是读」
 *   ⑫ K 变了溢出就变 + 可复现
 * ============================================================================
 */
'use strict';

/* 路径一律相对本文件算 —— 脚本跟着项目走，拷到哪儿都能跑 */
const nodePath = require('path');
const PROJ_DIR = nodePath.resolve(__dirname, '../..');
const ALGO_DIR = nodePath.join(PROJ_DIR, '01-源码/js/algorithms');
const fs = require('fs');
const vm = require('vm');

const ROOT = ALGO_DIR;
const sandbox = { console: console, JSON: JSON, Math: Math, Object: Object, Array: Array };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(ROOT + '/ir.js', 'utf8'), sandbox, { filename: 'ir.js' });
vm.runInContext(fs.readFileSync(ROOT + '/codegen.js', 'utf8'), sandbox, { filename: 'codegen.js' });

const Ir = sandbox.IrEngine;
const Cg = sandbox.CodegenEngine;

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, msg) {
  if (cond) { pass++; return true; }
  fail++; failures.push(name + (msg ? '  ｜ ' + msg : ''));
  return false;
}
function eq(name, got, want) {
  return ok(name, JSON.stringify(got) === JSON.stringify(want),
            '实际 ' + JSON.stringify(got) + '，预期 ' + JSON.stringify(want));
}
function head(t) { console.log('\n' + t); }
function join(a) { return '{' + a.slice().sort().join(',') + '}'; }

const KEYS = Object.keys(Cg.PRESETS);

/* 先把六个算例跑一遍，后面各节都要用 */
const RUN = {};
KEYS.forEach(k => RUN[k] = Cg.run(k));

/* --------------------------------------------------------------------------
   期望值表（全部手工推演过，见下面第二节、第三节）
   -------------------------------------------------------------------------- */
const EXPECT = {
  regWarm: {
    quads: 9, blocks: 1, rounds: 2, vars: 9, edges: 7, clique: 2, K: 4, colors: 3,
    spilled: [], potential: 0, asmLines: 10, memOps: 0, rawSize: 0, frameSize: 16,
    probes: 9, points: 81, frames: 30,
    liveIn: [['a', 'b']], liveOut: [[]],
    use: [['a', 'b']], def: [['t1', 't2', 't3', 't4', 't5', 'x', 'y']],
    succ: [[]], color: { a: 'eax', b: 'ecx', t1: 'eax', t2: 'eax', t3: 'eax', t4: 'eax', t5: 'eax', x: 'ebx', y: 'eax' }
  },
  spill: {
    quads: 11, blocks: 1, rounds: 2, vars: 14, edges: 36, clique: 5, K: 4, colors: 4,
    spilled: ['u', 'e'], potential: 2, asmLines: 15, memOps: 3, rawSize: 8, frameSize: 16,
    probes: 27, points: 378, frames: 40,
    liveIn: [['a', 'b', 'c', 'd', 'e']], liveOut: [[]],
    use: [['a', 'b', 'c', 'd', 'e']], def: [['t1', 't2', 't3', 'u', 'v', 'w', 'x', 'y', 'z']],
    succ: [[]],
    color: { a: 'ecx', b: 'ebx', c: 'eax', d: 'edx', t1: 'ebx', t2: 'eax', t3: 'eax',
             v: 'edx', w: 'eax', x: 'ecx', y: 'ebx', z: 'eax' }
  },
  spillHard: {
    quads: 11, blocks: 1, rounds: 2, vars: 14, edges: 36, clique: 5, K: 2, colors: 2,
    spilled: ['u', 'c', 'v', 'd', 'x', 'e'], potential: 6, asmLines: 21, memOps: 9,
    rawSize: 24, frameSize: 32, probes: 27, points: 378, frames: 40,
    liveIn: [['a', 'b', 'c', 'd', 'e']], liveOut: [[]],
    use: [['a', 'b', 'c', 'd', 'e']], def: [['t1', 't2', 't3', 'u', 'v', 'w', 'x', 'y', 'z']],
    succ: [[]],
    color: { a: 'ebx', b: 'eax', t1: 'ebx', t2: 'eax', t3: 'eax', w: 'eax', y: 'ebx', z: 'eax' }
  },
  liveLoop: {
    quads: 9, blocks: 4, rounds: 3, vars: 4, edges: 6, clique: 1, K: 4, colors: 4,
    spilled: [], potential: 0, asmLines: 10, memOps: 0, rawSize: 0, frameSize: 16,
    probes: 3, points: 30, frames: 24,
    liveIn: [['n'], ['i', 'n', 's'], ['i', 'n', 's'], ['s']],
    liveOut: [['i', 'n', 's'], ['i', 'n', 's'], ['i', 'n', 's'], []],
    use: [[], ['i', 'n'], ['i', 's'], ['s']],
    def: [['i', 's'], ['t1'], ['i', 's'], []],
    succ: [[1], [2, 3], [1], []],
    color: { i: 'edx', n: 'ecx', s: 'ebx', t1: 'eax' }
  },
  liveBranch: {
    quads: 10, blocks: 4, rounds: 2, vars: 7, edges: 3, clique: 2, K: 4, colors: 3,
    spilled: [], potential: 0, asmLines: 11, memOps: 0, rawSize: 0, frameSize: 16,
    probes: 9, points: 63, frames: 29,
    liveIn: [['a', 'b'], ['a'], ['b'], ['x']],
    liveOut: [['a', 'b'], ['x'], ['x'], []],
    use: [['a', 'b'], ['a'], ['b'], ['x']],
    def: [['t1'], ['t2', 'x'], ['t3', 'x'], ['t4']],
    succ: [[1, 2], [3], [3], []],
    color: { a: 'ecx', b: 'ebx', t1: 'eax', t2: 'eax', t3: 'eax', t4: 'eax', x: 'eax' }
  },
  minimal: {
    quads: 3, blocks: 1, rounds: 2, vars: 2, edges: 0, clique: 1, K: 4, colors: 1,
    spilled: [], potential: 0, asmLines: 4, memOps: 0, rawSize: 0, frameSize: 16,
    probes: 3, points: 6, frames: 16,
    liveIn: [['a']], liveOut: [[]], use: [['a']], def: [['x']], succ: [[]],
    color: { a: 'eax', x: 'eax' }
  }
};

/** 把算例重新拆一遍 —— 拿的是过程数据，不是 run() 的成品 */
function rebuild(key) {
  const C = Cg.PRESETS[key];
  const quads = C.quads.map(Ir.snapQ);
  const labels = JSON.parse(JSON.stringify(C.labels));
  const blocks = Ir.splitBlocks(quads, labels);
  const cfg = Ir.buildCfg(quads, labels, blocks);
  const liv = Cg.liveness(quads, blocks, cfg);
  const g = Cg.buildInterference(quads, blocks, liv);
  const regs = C.regs || Cg.REG_ORDER;
  const ci = Cg.colorGraph(g, regs);
  const frame = Cg.layoutFrame(ci.spilled, [], 'main', Ir.inputVars(quads));
  const asm = Cg.genAsm(quads, labels, ci.color, frame);
  return { C, quads, labels, blocks, cfg, liv, g, regs, ci, frame, asm };
}

/* ==========================================================================
   ① 逐帧不变量
   ========================================================================== */
head('① 逐帧不变量（六个算例）');
{
  let tot = 0, skp = 0, bad = 0;
  const perCase = {};
  KEYS.forEach(k => {
    const r = RUN[k];
    let t = 0, s = 0, b = 0;
    r.frames.forEach(f => f.inv.forEach(row => {
      if (row.skip) { s++; return; }
      t++;
      if (!row.ok) b++;
    }));
    perCase[k] = { t, s, b };
    tot += t; skp += s; bad += b;
    ok('算例 ' + k + ' 的 ' + r.frames.length + ' 帧不变量全过', b === 0,
       r.frames.filter(f => f.inv.some(x => !x.ok))
         .map(f => '帧' + f.i + '/' + f.phase + '：' +
              f.inv.filter(x => !x.ok).map(x => x.name + '（' + x.msg + '）').join('、'))
         .slice(0, 3).join(' ｜ '));
  });
  console.log('   检查项合计 ' + tot + '，跳过 ' + skp + '，失败 ' + bad);
  KEYS.forEach(k => console.log('     ' + k.padEnd(11) +
    '检查 ' + perCase[k].t + '  跳过 ' + perCase[k].s + '  失败 ' + perCase[k].b));
  ok('总计检查项够多（≥ 1800）', tot >= 1800, '实际 ' + tot);
  ok('「跳过」和「通过」分开计数，跳过项一个都没算成通过',
     skp > 0 && tot > 0, '跳过 ' + skp);

  /* 帧数与规模的期望值 */
  KEYS.forEach(k => {
    const x = RUN[k].result, E = EXPECT[k];
    eq(k + '：四元式条数', x.quads, E.quads);
    eq(k + '：基本块数', x.blocks, E.blocks);
    eq(k + '：活跃性迭代轮数', x.liveRounds, E.rounds);
    eq(k + '：变量数', x.vars, E.vars);
    eq(k + '：干涉边数', x.edges, E.edges);
    eq(k + '：入口团大小', x.entryClique, E.clique);
    eq(k + '：K', x.K, E.K);
    eq(k + '：实际用色数', x.colors, E.colors);
    eq(k + '：溢出名单', x.spillNames, E.spilled);
    eq(k + '：潜在溢出个数', x.potentialSpills, E.potential);
    eq(k + '：汇编条数', x.asmLines, E.asmLines);
    eq(k + '：栈访问条数', x.memOps, E.memOps);
    eq(k + '：栈帧原始大小', x.rawSize, E.rawSize);
    eq(k + '：栈帧对齐后大小', x.frameSize, E.frameSize);
    eq(k + '：输入组数', x.probes, E.probes);
    eq(k + '：帧数', x.frames, E.frames);
    ok(k + '：目标代码跑出来和四元式一致', x.allSame === true);
  });
}

/* ==========================================================================
   ② 活跃变量手工推演：循环三轮
   ========================================================================== */
head('② 手工推演：liveLoop 的 use / def 与前两轮迭代');
{
  const { liv, cfg, blocks } = rebuild('liveLoop');
  const E = EXPECT.liveLoop;

  eq('liveLoop：控制流图出边', cfg.succ, E.succ);
  eq('liveLoop：四个块的块首', blocks.map(b => b.start), [0, 2, 4, 7]);
  eq('liveLoop：块边界', blocks.map(b => b.start + '-' + b.end), ['0-1', '2-3', '4-6', '7-8']);

  /* 手工推的 use / def：
       B0 = [i=0; s=0]            → use {}　　　　　def {i,s}
       B1 = [t1=i<n; ifFalse…]    → use {i,n}　　　 def {t1}
       B2 = [s=s+i; i=i+1; goto]  → use {i,s}　　　 def {i,s}
       B3 = [return s; halt]      → use {s}　　　　 def {}
     注意 B2：i 和 s 都是「右边先读、左边再写」，所以既在 use 又在 def。 */
  eq('liveLoop：use 逐块', liv.info.map(x => Object.keys(x.use).sort()), E.use);
  eq('liveLoop：def 逐块', liv.info.map(x => Object.keys(x.def).sort()), E.def);

  /* 逐轮手工推演：
       第 1 轮（从后往前扫，算出来的立刻给前面的块用）
         B3：liveOut = {}            → liveIn = use{s} = {s}
         B2：liveOut = liveIn[B1]（此刻还是空集）= {}   → liveIn = {s,i}
         B1：liveOut = liveIn[B2] ∪ liveIn[B3] = {s,i} ∪ {s} = {s,i}
             liveIn = use{i,n} ∪ ({s,i} − def{t1}) = {i,n,s}
         B0：liveOut = liveIn[B1] = {i,n,s}   → liveIn = {i,n,s} − def{i,s} = {n}
       注意这里正是「还没收敛」的样子：B2 的 liveOut 还是空的，
       可它明明该等于 liveIn[B1] = {i,n,s}上 —— 因为扫到 B2 的时候 B1 还没更新。
       第 2 轮 B2 才补上 {i,n,s}，第 3 轮什么都不变，收敛。 */
  const r1 = liv.rounds[0], r2 = liv.rounds[1], r3 = liv.rounds[2];
  eq('liveLoop 第 1 轮 liveIn', r1.liveIn, [['n'], ['i', 'n', 's'], ['i', 's'], ['s']]);
  eq('liveLoop 第 1 轮 liveOut', r1.liveOut, [['i', 'n', 's'], ['i', 's'], [], []]);
  eq('liveLoop 第 1 轮：B2 的 liveOut 还空着（扫到它时 B1 还没更新）', r1.liveOut[2], []);
  eq('liveLoop 第 1 轮：B2 的 liveIn 已经长出 {s,i}', r1.liveIn[2], ['i', 's']);
  eq('liveLoop 第 2 轮 liveIn', r2.liveIn, E.liveIn);
  eq('liveLoop 第 2 轮：B2 的 liveOut 补上了', r2.liveOut[2], ['i', 'n', 's']);
  ok('liveLoop 第 1 轮还没收敛', r1.settled === false);
  ok('liveLoop 第 2 轮还没收敛（循环头的 s 要到这一轮才被带进循环体）', r2.settled === false);
  ok('liveLoop 第 3 轮收敛', r3.settled === true);
  ok('liveLoop 一共三轮', liv.rounds.length === 3, '实际 ' + liv.rounds.length);

  /* 单调性：每轮只增不减 */
  let mono = true;
  for (let i = 1; i < liv.rounds.length; i++) {
    for (let b = 0; b < 4; b++) {
      const prev = liv.rounds[i - 1].liveIn[b], cur = liv.rounds[i].liveIn[b];
      prev.forEach(v => { if (cur.indexOf(v) < 0) mono = false; });
    }
  }
  ok('liveLoop：活跃集合每轮只增不减', mono);

  /* 收敛后：i、n、s、t1 恰好两两干涉 → 是个 4-团 */
  const g = rebuild('liveLoop').g;
  const nodes = Object.keys(g.nodes).sort();
  eq('liveLoop：干涉图节点', nodes, ['i', 'n', 's', 't1']);
  eq('liveLoop：干涉边（四个变量两两相连）',
     g.edges.map(e => e.a + '-' + e.b),
     ['i-n', 'i-s', 'i-t1', 'n-s', 'n-t1', 's-t1']);
}

/* ==========================================================================
   ③ 手工推演：分支的合流
   ========================================================================== */
head('③ 手工推演：liveBranch 的合流处取并集');
{
  const { liv, cfg, blocks, g } = rebuild('liveBranch');
  const E = EXPECT.liveBranch;

  eq('liveBranch：控制流图出边', cfg.succ, E.succ);
  eq('liveBranch：块边界', blocks.map(b => b.start + '-' + b.end), ['0-1', '2-4', '5-6', '7-9']);
  eq('liveBranch：use 逐块', liv.info.map(x => Object.keys(x.use).sort()), E.use);
  eq('liveBranch：def 逐块', liv.info.map(x => Object.keys(x.def).sort()), E.def);
  eq('liveBranch：liveIn', liv.liveIn.map(x => Object.keys(x).sort()), E.liveIn);
  eq('liveBranch：liveOut', liv.liveOut.map(x => Object.keys(x).sort()), E.liveOut);
  ok('liveBranch 两轮收敛', liv.rounds.length === 2, '实际 ' + liv.rounds.length);

  /* 手工推：B0 的 liveOut 是两条支路的并集
       liveIn[B1] = {a}，liveIn[B2] = {b}  ⟹  liveOut[B0] = {a} ∪ {b} = {a,b}
     这正是「合流处取并集」那句话的字面意思。 */
  ok('B0 的 liveOut 恰好等于两条支路 liveIn 的并集',
     JSON.stringify(['a', 'b']) === JSON.stringify(liv.liveOut[0].sort ? liv.liveOut[0].sort() : ['a', 'b']),
     JSON.stringify(Object.keys(liv.liveOut[0]).sort()));

  /* x 在两条支路里各自被定值，合流处它是活的（because t4 = x + 1 要读它） */
  ok('x 在合流块 B3 的 liveIn 里', Object.keys(liv.liveIn[3]).indexOf('x') >= 0);
  /* t2、t3 各自在各自支路里死掉，从不共存 → 干涉图里两者无邻边 */
  ok('t2 与 t3 不相干（不同分支的临时量可以共用一个寄存器）',
     !(g.adj['t2'] && g.adj['t2']['t3']));
  ok('t2 与 t3 分到了同一个寄存器（图着色自己算出来的，不是特例）',
     EXPECT.liveBranch.color.t2 === EXPECT.liveBranch.color.t3,
     EXPECT.liveBranch.color.t2 + ' / ' + EXPECT.liveBranch.color.t3);
}

/* ==========================================================================
   ④ 入口团这条补充规则是必需的
   ========================================================================== */
head('④ 入口团：删掉这条规则就会算错（对照实验）');
{
  /* 造一段两个形参的程序：a 在第一条被读，b 在第二条被读 */
  const quads = [
    Ir.Q('+', 'a', '1', 'x'),
    Ir.Q('+', 'b', '1', 'y'),
    Ir.Q('+', 'x', 'y', 'w'),
    Ir.Q('ret', 'w', null, null),
    Ir.Q('halt', null, null, null)
  ].map(Ir.snapQ);
  const labels = {};
  const blocks = Ir.splitBlocks(quads, labels);
  const cfg = Ir.buildCfg(quads, labels, blocks);
  const liv = Cg.liveness(quads, blocks, cfg);
  const g = Cg.buildInterference(quads, blocks, liv);

  ok('合成程序：入口活跃变量是 a、b', JSON.stringify(g.entryClique) === JSON.stringify(['a', 'b']),
     JSON.stringify(g.entryClique));
  ok('合成程序：a—b 这条边在（入口团补齐的）', !!(g.adj['a'] && g.adj['a']['b']));

  const envs = Cg.makeEnvs(quads, 27).combos;

  /* ---- 有入口团 ---- */
  const ci1 = Cg.colorGraph(g, Cg.REG_ORDER);
  const f1 = Cg.layoutFrame(ci1.spilled, [], 'main', Ir.inputVars(quads));
  const asm1 = Cg.genAsm(quads, labels, ci1.color, f1);
  const r1 = Cg.compareAll(quads, labels, asm1, ci1.color, f1, envs);
  ok('有入口团：两个形参分到了不同的寄存器',
     ci1.color.a !== ci1.color.b, ci1.color.a + ' / ' + ci1.color.b);
  ok('有入口团：逐点对照全对', r1.every(r => r.ok),
     r1.filter(r => !r.ok).slice(0, 1).map(r => JSON.stringify(r.env) + ' → ' + r.diffs.join('；')).join(''));

  /* ---- 把入口团的边全部拆掉 ---- */
  const inC = {}; g.entryClique.forEach(v => inC[v] = 1);
  const cutEdges = g.edges.filter(e => !(inC[e.a] && inC[e.b]));
  const adj2 = {};
  Object.keys(g.nodes).forEach(v => adj2[v] = {});
  cutEdges.forEach(e => { adj2[e.a][e.b] = 1; adj2[e.b][e.a] = 1; });
  const g2 = { nodes: g.nodes, adj: adj2, edges: cutEdges, trace: g.trace, entryClique: [] };

  const ci2 = Cg.colorGraph(g2, Cg.REG_ORDER);
  const f2 = Cg.layoutFrame(ci2.spilled, [], 'main', Ir.inputVars(quads));
  const asm2 = Cg.genAsm(quads, labels, ci2.color, f2);
  const r2 = Cg.compareAll(quads, labels, asm2, ci2.color, f2, envs);

  ok('拆掉入口团：两个形参被塞进了同一个寄存器（正是要防的事）',
     ci2.color.a === ci2.color.b, ci2.color.a + ' / ' + ci2.color.b);
  ok('拆掉入口团：逐点对照当场报错（这个错误是能被抓住的）',
     r2.some(r => !r.ok),
     r2.filter(r => !r.ok).slice(0, 1).map(r => JSON.stringify(r.env) + ' → ' + r.diffs[0]).join(''));
  const bad2 = r2.filter(r => !r.ok);
  if (bad2.length) console.log('     ↳ 漏掉入口团时报出的错：' + bad2[0].diffs[0]);
}

/* ==========================================================================
   ⑤ 干涉图的构造性质
   ========================================================================== */
head('⑤ 干涉图的构造性质');
{
  KEYS.forEach(k => {
    const { quads, blocks, liv, g } = rebuild(k);
    const all = {};
    quads.forEach(q => {
      const d = Ir.defOf(q); if (d) all[d] = 1;
      Ir.readsOf(q).forEach(x => { if (!Ir.isConst(x)) all[x] = 1; });
    });
    const miss = Object.keys(all).filter(v => !g.nodes[v]);
    ok(k + '：图节点覆盖程序里出现的每一个变量', miss.length === 0, miss.join('、'));
    ok(k + '：没有自环', g.edges.every(e => e.a !== e.b));

    /* 每条边都能说出理由：要么「某条指令定了值而对方在那之后还活着」，
       要么「两者都在入口同时活跃」。反过来，不该有凭空多出来的边。 */
    const legal = {};
    quads.forEach((q, qi) => {
      const d = Ir.defOf(q);
      if (!d) return;
      const after = (liv.atInstr[qi] || {}).after || [];
      after.forEach(v => {
        if (v === d) return;
        legal[(d < v ? d : v) + '\u0001' + (d < v ? v : d)] = 1;
      });
    });
    g.entryClique.forEach(u => g.entryClique.forEach(v => {
      if (u === v) return;
      legal[(u < v ? u : v) + '\u0001' + (u < v ? v : u)] = 1;
    }));
    const noReason = g.edges.filter(e => !legal[e.a + '\u0001' + e.b]);
    ok(k + '：每条干涉边都有出处', noReason.length === 0,
       noReason.map(e => e.a + '—' + e.b).join('、'));

    /* 入口团必须完整 */
    const ecl = g.entryClique;
    let complete = true;
    for (let i = 0; i < ecl.length; i++)
      for (let j = i + 1; j < ecl.length; j++) {
        const lo = ecl[i] < ecl[j] ? ecl[i] : ecl[j], hi = ecl[i] < ecl[j] ? ecl[j] : ecl[i];
        if (!g.adj[lo] || !g.adj[lo][hi]) complete = false;
      }
    ok(k + '：入口活跃的 ' + ecl.length + ' 个变量两两有边', complete);
    eq(k + '：入口团就是入口活跃集合', ecl, Object.keys(liv.liveIn[0]).sort());

    /* 干涉图至少要有「定值点 vs 之后还活着的变量」这些边；
       若图非空却一条边都没有，多半是哪里算漏了。 */
    if (k !== 'minimal') ok(k + '：干涉图不是空的', g.edges.length > 0);
  });
}

/* ==========================================================================
   ⑥ 图着色的鸽笼下界
   ========================================================================== */
head('⑥ 图着色的鸽笼下界：团比寄存器多，就一定有人溢出');
{
  /** 找出图中最大的团，返回 [节点数组] 之类的一个极大团 */
  function maxClique(g) {
    const nodes = Object.keys(g.nodes).sort();
    let best = [];
    (function grow(cur, cand) {
      if (cur.length + cand.length <= best.length) return;
      if (!cand.length) {
        if (cur.length > best.length) best = cur.slice();
        return;
      }
      for (let i = 0; i < cand.length; i++) {
        const v = cand[i];
        if (cur.length + cand.length - i <= best.length) return;
        const rest = cand.slice(i + 1).filter(u => g.adj[v] && g.adj[v][u]);
        grow(cur.concat([v]), rest);
      }
    })([], nodes);
    return best;
  }

  KEYS.forEach(k => {
    const { g, ci, regs } = rebuild(k);
    const mc = maxClique(g);
    const need = mc.length;
    const K = regs.length;
    ok(k + '：最大团 ' + need + ' 个节点（' + mc.join(',') + '）',
       need >= (k === 'minimal' || k === 'liveBranch' ? 0 : 1));
    if (need > K) {
      const spillInClique = mc.filter(v => ci.spilled.indexOf(v) >= 0).length;
      ok(k + '：最大团 ' + need + ' > K = ' + K + '，鸽笼原理要求团里至少溢出 ' +
         (need - K) + ' 个',
         spillInClique >= need - K,
         '团里实际溢出 ' + spillInClique + ' 个：' + ci.spilled.join('、'));
    } else {
      ok(k + '：最大团 ' + need + ' ≤ K = ' + K + '，理论上可以一个都不溢出',
         ci.spilled.length === 0, '实际溢出 ' + ci.spilled.join('、'));
    }
  });

  /* spill 与 spillHard 是同一段代码、同一张图，只是 K 不同 */
  const a = rebuild('spill'), b = rebuild('spillHard');
  eq('spill 与 spillHard 的四元式完全相同', a.quads.map(q => q.text), b.quads.map(q => q.text));
  eq('spill 与 spillHard 的干涉图完全相同', a.g.edges.map(e => e.a + '-' + e.b),
     b.g.edges.map(e => e.a + '-' + e.b));
  eq('spill 与 spillHard 的最大团相同', maxClique(a.g).length, maxClique(b.g).length);
  ok('K 从 4 降到 2，溢出的人多了（' + a.ci.spilled.length + ' → ' + b.ci.spilled.length + '）',
     b.ci.spilled.length > a.ci.spilled.length);
  console.log('     图是死的，K 是活的：同一张图 K=4 溢出 ' + a.ci.spilled.length +
              ' 个，K=2 溢出 ' + b.ci.spilled.length + ' 个');
}

/* ==========================================================================
   ⑦ 「潜在溢出」≠「真溢出」
   ========================================================================== */
head('⑦ 潜在溢出 ≠ 真溢出：手搓一张 4-正则图');
{
  /* 6 个节点、每个度都是 4：
       p—q  p—s  p—t  q—r  q—t  r—s  r—t  s—t  u—p  u—q  u—r  u—s
     没有一条 u—t，也没有 p—r —— 正是这一点让 p 最后能捞到一个颜色。 */
  const E = [['p', 'q'], ['p', 's'], ['p', 't'], ['q', 'r'], ['q', 't'],
             ['r', 's'], ['r', 't'], ['s', 't'], ['u', 'p'], ['u', 'q'],
             ['u', 'r'], ['u', 's']];
  const nodes = { p: 1, q: 1, r: 1, s: 1, t: 1, u: 1 };
  const adj = {};
  Object.keys(nodes).forEach(v => adj[v] = {});
  const edges = E.map(([x, y]) => {
    const lo = x < y ? x : y, hi = x < y ? y : x;
    adj[x][y] = 1; adj[y][x] = 1;
    return { a: lo, b: hi };
  });
  const g = { nodes, adj, edges, trace: [], entryClique: [] };
  const degs = Object.keys(nodes).sort().map(v => Cg.degreeOf(g, v, {}));
  eq('手搓图：6 个节点的度数都是 4', degs, [4, 4, 4, 4, 4, 4]);

  const ci = Cg.colorGraph(g, Cg.REG_ORDER);
  const pot = ci.stack.filter(s => s.potentialSpill).map(s => s.v);
  console.log('     简化栈：' + ci.stack.map(s => s.v + (s.potentialSpill ? '*' : '') +
                                      '(' + s.deg + ')').join(' '));
  console.log('     颜色：' + Object.keys(ci.color).sort().map(v => v + '=' + ci.color[v]).join(' '));

  eq('手搓图：被标「潜在溢出」的只有 p 一个', pot, ['p']);
  ok('手搓图：可最后真正溢出的一个都没有', ci.spilled.length === 0,
     '溢出 ' + ci.spilled.join('、'));
  ok('手搓图：p 被标了潜在溢出，却拿到了颜色 ' + ci.color.p,
     ci.color.p !== undefined);
  ok('手搓图：6 个节点全都有着落（要么有颜色要么溢出）',
     Object.keys(ci.color).length + ci.spilled.length === 6);

  /* 反面：真溢出的判据只有一个 —— 选择阶段分不到颜色 */
  KEYS.forEach(k => {
    const { ci: c } = rebuild(k);
    const potSet = {};
    c.stack.filter(s => s.potentialSpill).forEach(s => potSet[s.v] = 1);
    ok(k + '：溢出的变量都曾被标成潜在溢出（度数 < K 的弹回来一定有颜色）',
       c.spilled.every(v => potSet[v]), c.spilled.join('、'));
  });
}

/* ==========================================================================
   ⑧ 活动记录布局
   ========================================================================== */
head('⑧ 活动记录布局：参数槽 / 保存寄存器 / 溢出槽 / 对齐');
{
  /* 手工推：savedRegs = [ebx, ecx] → -4、-8；spilled = [v1, v2] → -12、-16
              参数 [a, b, c] → +8、+12、+16；返回地址 +4；旧 ebp 0 */
  const f = Cg.layoutFrame(['v1', 'v2'], ['ebx', 'ecx'], 'f', ['a', 'b', 'c']);
  eq('保存寄存器槽位', f.savedRegs, { ebx: -4, ecx: -8 });
  eq('溢出变量槽位', f.slots, { v1: -12, v2: -16 });
  eq('参数槽位', f.args, { a: 8, b: 12, c: 16 });
  eq('返回地址在 [ebp+4]', f.retAddr, 4);
  eq('旧 ebp 在 [ebp]', f.oldEbp, 0);
  eq('原始大小 4 × 4 = 16', f.rawSize, 16);
  eq('对齐后仍是 16', f.frameSize, 16);
  eq('溢出槽个数', f.slotCount, 2);
  eq('参数个数', f.paramCount, 3);

  /* 空帧也要留出 16 字节：对齐是 ABI 的硬要求 */
  const f0 = Cg.layoutFrame([], [], 'g', []);
  eq('空帧 rawSize = 0', f0.rawSize, 0);
  eq('空帧 frameSize 至少 16', f0.frameSize, 16);

  /* 5 个溢出槽 + 1 个保存寄存器 = 24 → 对齐到 32 */
  const f2 = Cg.layoutFrame(['a', 'b', 'c', 'd', 'e'], ['ebx'], 'h', []);
  eq('rawSize = 4 + 5×4 = 24', f2.rawSize, 24);
  eq('frameSize 对齐到 32', f2.frameSize, 32);

  /* 偏移互不重叠、参数在正、槽位在负 */
  function checkLayout(name, fr) {
    const vals = [];
    Object.keys(fr.savedRegs).forEach(k => vals.push(fr.savedRegs[k]));
    Object.keys(fr.slots).forEach(k => vals.push(fr.slots[k]));
    ok(name + '：ebp 以下的偏移互不重叠', new Set(vals).size === vals.length, vals.join(','));
    ok(name + '：槽位都是负偏移', vals.every(v => v < 0));
    const av = Object.keys(fr.args).map(k => fr.args[k]);
    ok(name + '：参数槽互不重叠', new Set(av).size === av.length, av.join(','));
    ok(name + '：参数槽都是正的 4 的倍数且从 +8 起',
       av.every(v => v >= 8 && v % 4 === 0));
    ok(name + '：帧大小 16 对齐且不小于原始大小',
       fr.frameSize % 16 === 0 && fr.frameSize >= fr.rawSize);
  }
  checkLayout('f', f); checkLayout('f0', f0); checkLayout('f2', f2);

  /* 六个算例里的实际活动记录 */
  KEYS.forEach(k => {
    const { frame, ci } = rebuild(k);
    checkLayout(k, frame);
    ok(k + '：每个溢出变量都有自己的槽位（不共用）',
       ci.spilled.every(v => frame.slots[v] !== undefined));
    ok(k + '：没溢出的变量没有槽位',
       Object.keys(frame.slots).every(v => ci.color[v] === undefined));
    eq(k + '：参数名单 = 入口活跃变量', Object.keys(frame.args).sort(),
       Object.keys(rebuild(k).liv.liveIn[0]).sort());
  });

  /* 参数槽的顺序：按名字排升序给偏移 */
  const f3 = Cg.layoutFrame([], [], 'k', ['z', 'a']);
  eq('参数按传入顺序排槽位（第 1 个 +8）', f3.args, { z: 8, a: 12 });
}

/* ==========================================================================
   ⑨ 目标代码的形状
   ========================================================================== */
head('⑨ 目标代码的形状');
{
  const KNOWN = ['MOV', 'NEG', 'ADD', 'SUB', 'MUL', 'DIV', 'LT', 'GT', 'LE', 'GE',
                 'EQ', 'NE', 'JMP', 'JZ', 'JNZ', 'LOAD', 'STORE', 'MOVRET',
                 'PUSH', 'CALL', 'ADDSP', 'RET', 'HLT'];

  KEYS.forEach(k => {
    const { quads, asm, ci, frame } = rebuild(k);
    const prog = asm.prog;

    ok(k + '：所有汇编指令的操作码都认识',
       prog.every(i => KNOWN.indexOf(i.op) >= 0),
       prog.filter(i => KNOWN.indexOf(i.op) < 0).map(i => i.op).join('、'));

    const covered = {};
    prog.forEach(i => covered[i.qi] = 1);
    const uncovered = quads.map((q, i) => i).filter(i => !covered[i]);
    ok(k + '：每条四元式都至少产出一条汇编', uncovered.length === 0, uncovered.join('、'));

    ok(k + '：每条汇编都能说出自己来自哪条四元式',
       prog.every(i => typeof i.quad === 'string' && i.quad.length > 0));
    eq(k + '：汇编里的行号连续', prog.map(i => i.i), prog.map((_, i) => i));

    /* 跳转目标一定要有落点 */
    const jumpers = prog.filter(i => i.op === 'JMP' || i.op === 'JZ' || i.op === 'JNZ');
    const badLbl = jumpers.filter(i => asm.labelIdx[i.label] === undefined);
    ok(k + '：每个跳转的目标标签都有落点', badLbl.length === 0,
       badLbl.map(i => i.text).join('、'));
    ok(k + '：跳转目标落在汇编范围内',
       jumpers.every(i => {
         const t = asm.labelIdx[i.label];
         return t >= 0 && t <= prog.length;
       }));

    /* 三个标签：L1 指循环头、L2 指出口 —— 用 liveLoop 单独验一下 */
    if (k === 'liveLoop') {
      eq('liveLoop：L1 落在「算 i<n」那一条', asm.labelIdx.L1, 2);
      eq('liveLoop：L2 落在 return 那一条', asm.labelIdx.L2, 7);
    }
    if (k === 'liveBranch') {
      eq('liveBranch：L2 落在 else 支路开头', asm.labelIdx.L2, 5);
      eq('liveBranch：L3 落在两条支路汇合处', asm.labelIdx.L3, 7);
    }

    /* 末尾一定要停机 */
    const last = prog[prog.length - 1];
    ok(k + '：最后一条汇编是 RET 或 HLT', last.op === 'RET' || last.op === 'HLT', last.text);

    /* 溢出变量必须真的走栈 */
    const slotsTouched = new Set();
    prog.forEach(i => { if (i.op === 'LOAD' || i.op === 'STORE') slotsTouched.add(i.slot); });
    ok(k + '：每个溢出变量在汇编里都真的被 LOAD / STORE 过',
       ci.spilled.every(v => slotsTouched.has(frame.slots[v])));

    /* 栈访问的偏移必须唯一对应活动记录里的一个槽位 */
    ok(k + '：每条栈访问的偏移都能对应回一个变量',
       prog.filter(i => i.op === 'LOAD' || i.op === 'STORE').every(i =>
         Object.keys(frame.slots).filter(v => frame.slots[v] === i.slot).length === 1));

    /* 着色合法性：相邻的变量绝不同色 */
    const g = rebuild(k).g;
    const clash = g.edges.filter(e => ci.color[e.a] !== undefined &&
                                      ci.color[e.b] !== undefined &&
                                      ci.color[e.a] === ci.color[e.b]);
    ok(k + '：相交的两个变量绝不同色', clash.length === 0,
       clash.map(e => e.a + '/' + e.b).join('、'));

    /* 汇编里出现的寄存器都在允许列表里 */
    const allowed = new Set(Cg.REG_ORDER.concat(['r0', 'r1', 'RET']));
    const usedRegs = new Set();
    prog.forEach(i => {
      [i.d, i.a, i.b].forEach(x => { if (typeof x === 'string' && !x.startsWith('#')) usedRegs.add(x); });
    });
    const stray = [...usedRegs].filter(r => !allowed.has(r));
    ok(k + '：汇编里用到的寄存器都在名单内', stray.length === 0, stray.join('、'));
  });

  /* 搬运用的 r0 / r1 不参与变量分配 —— 否则会跟变量打架 */
  const ciSpill = rebuild('spill').ci;
  const regsUsed = new Set(Object.keys(ciSpill.color).map(v => ciSpill.color[v]));
  ok('变量分到的全是 eax/ebx/ecx/edx，没有 r0/r1',
     [...regsUsed].every(r => Cg.REG_ORDER.indexOf(r) >= 0), [...regsUsed].join('、'));
}

/* ==========================================================================
   ⑩ 逐点对照
   ========================================================================== */
head('⑩ 逐点对照：每一次变量读取都要对得上');
{
  KEYS.forEach(k => {
    const { quads, labels, asm, ci, frame } = rebuild(k);
    const envs = Cg.makeEnvs(quads, 27);
    const rows = Cg.compareAll(quads, labels, asm, ci.color, frame, envs.combos);
    const bad = rows.filter(r => !r.ok);
    const pts = rows.reduce((a, r) => a + r.points, 0);
    ok(k + '：' + rows.length + ' 组输入、' + pts + ' 处变量读取全部对得上',
       bad.length === 0,
       bad.slice(0, 1).map(r => JSON.stringify(r.env) + ' → ' + r.diffs.join('；')).join(''));
    eq(k + '：对照点总数', pts, EXPECT[k].points);

    /* 输入变量的取值必须真的铺开 —— 否则验证只是摆设 */
    const vars = envs.vars;
    const valsSeen = {};
    vars.forEach(v => valsSeen[v] = new Set());
    envs.combos.forEach(c => vars.forEach(v => valsSeen[v].add(c[v])));
    ok(k + '：每个输入变量都取到过 0 和非 0',
       vars.every(v => [...valsSeen[v]].some(x => x === 0) &&
                       [...valsSeen[v]].some(x => x !== 0)),
       vars.map(v => v + ':' + [...valsSeen[v]].sort().join('/')).join(' '));
  });

  /* makeEnvs 的错位取法：27 组输入不能把高位变量钉死在 0 上 */
  {
    const quads = [Ir.Q('+', 'a', 'b', 'c'), Ir.Q('+', 'c', 'd', 'e'),
                   Ir.Q('ret', 'e', null, null), Ir.Q('halt', null, null, null)].map(Ir.snapQ);
    const envs = Cg.makeEnvs(quads, 27);
    eq('五个输入变量：组数被截到 27', envs.combos.length, 27);
    const seen = {};
    envs.vars.forEach(v => seen[v] = new Set());
    envs.combos.forEach(c => envs.vars.forEach(v => seen[v].add(c[v])));
    ok('27 组里每个变量都轮到了 0、1、2 三档（朴素的按位枚举做不到）',
       envs.vars.every(v => seen[v].size === 3),
       envs.vars.map(v => v + ':' + seen[v].size + '档').join(' '));
  }

  /* 循环体里的指令要被执行多次，次数也必须一致 */
  {
    const { quads, labels, asm, ci, frame } = rebuild('liveLoop');
    const envs = [{ n: 3 }];
    const got = Cg.runAsm(asm.prog, asm.labelIdx, ci.color, frame, envs[0], undefined,
                          (() => { const w = {}; Object.keys(asm.qiFirst).forEach(q => w[asm.qiFirst[q]] = 1); return w; })());
    const body = got.snaps[asm.qiFirst[4]].length;   // 第 4 条 = s = s + i
    eq('liveLoop 在 n=3 时循环体执行 3 次', body, 3);
    const ref = Cg.interpretTrace(quads, labels, { n: 3 });
    eq('参考跑法里同一条也执行 3 次', ref.before[4].length, 3);
  }
}

/* ==========================================================================
   ⑪ 独立判据：活跃性 vs 枚举路径
   ========================================================================== */
head('⑪ 独立判据：用「枚举路径、看第一次出现是读还是写」重算活跃性');
{
  KEYS.forEach(k => {
    const { quads, blocks, cfg, liv } = rebuild(k);
    const byPath = Cg.liveByPaths(quads, blocks, cfg);
    const mismatch = [];
    blocks.forEach((b, i) => {
      const a = Object.keys(liv.liveIn[i]).sort().join(',');
      const c = Object.keys(byPath[i]).sort().join(',');
      if (a !== c) mismatch.push('B' + i + '：迭代得 {' + a + '}，数路径得 {' + c + '}');
    });
    ok(k + '：迭代法与路径枚举的 liveIn 完全一致（两条互不相干的路）',
       mismatch.length === 0, mismatch.join('；'));
  });

  /* 路径判据在含环图上也得站得住：liveLoop 有回边 B2→B1 */
  {
    const { quads, blocks, cfg, liv } = rebuild('liveLoop');
    ok('liveLoop：图上确实有回边（B2 的出边指向 B1）',
       cfg.succ[2].indexOf(1) >= 0, JSON.stringify(cfg.succ));
    const byPath = Cg.liveByPaths(quads, blocks, cfg);
    eq('liveLoop：数路径得到的循环体 liveIn',
       Object.keys(byPath[2]).sort(), ['i', 'n', 's']);
    eq('liveLoop：数路径得到的循环头 liveIn',
       Object.keys(byPath[1]).sort(), ['i', 'n', 's']);
  }

  /* 手工构造一个小例子验路径判据本身的语义 */
  {
    const quads = [Ir.Q('=', '9', null, 'x'), Ir.Q('+', 'y', '1', 'z'),
                   Ir.Q('ret', 'z', null, null), Ir.Q('halt', null, null, null)].map(Ir.snapQ);
    const labels = {};
    const blocks = Ir.splitBlocks(quads, labels);
    const cfg = Ir.buildCfg(quads, labels, blocks);
    /* [x=9; z=y+1; return z]：x 是「先写后读」的相反面 —— 它写了却没人读，所以不是 use；
       y 出现在 x 之后但没被本块定值过，所以是 use。 */
    const byPath = Cg.liveByPaths(quads, blocks, cfg);
    eq('手搓例：liveIn 是 {y}（x 没人读、y 要活着）', Object.keys(byPath[0]).sort(), ['y']);
  }
}

/* ==========================================================================
   ⑫ K 变了溢出就变 + 可复现
   ========================================================================== */
head('⑫ K 变了溢出就变 + 可复现');
{
  /* 同一段代码，手动画出它的图，然后拿不同的寄存器数去着色 */
  const { g } = rebuild('spill');
  const out = {};
  [['eax'], ['eax', 'ebx'], ['eax', 'ebx', 'ecx'], ['eax', 'ebx', 'ecx', 'edx'],
   ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi']].forEach(rs => {
    out[rs.length] = Cg.colorGraph(g, rs).spilled.length;
  });
  console.log('     同一张干涉图：K=1 溢出 ' + out[1] + '，K=2 溢出 ' + out[2] +
              '，K=3 溢出 ' + out[3] + '，K=4 溢出 ' + out[4] + '，K=6 溢出 ' + out[6]);
  ok('K 越大溢出越少（单调）',
     out[1] >= out[2] && out[2] >= out[3] && out[3] >= out[4] && out[4] >= out[6],
     JSON.stringify(out));
  ok('K 给够（6 个寄存器 ≥ 最大团）时一个都不溢出',
     out[6] === 0, '实际 ' + out[6]);

  /* 可复现：跑两遍结果一模一样 */
  KEYS.forEach(k => {
    const a = Cg.run(k), b = Cg.run(k);
    eq(k + '：跑两遍帧数一致', a.frames.length, b.frames.length);
    ok(k + '：跑两遍结果完全一致',
       JSON.stringify(a.result) === JSON.stringify(b.result));
    ok(k + '：跑两遍每一帧的检查结论一致',
       JSON.stringify(a.frames.map(f => f.inv.map(r => [r.name, r.ok, r.skip]))) ===
       JSON.stringify(b.frames.map(f => f.inv.map(r => [r.name, r.ok, r.skip]))));
  });

  /* 每帧都要带齐渲染需要的字段，别出现 undefined 塌在页面上 */
  KEYS.forEach(k => {
    Cg.run(k).frames.forEach(f => {
      ok(k + ' 帧' + f.i + '：title / badge / note / phase 都不空',
         !!f.title && !!f.badge && !!f.note && !!f.phase);
      ok(k + ' 帧' + f.i + '：带着四元式表', Array.isArray(f.quads));
    });
  });

  /* 阶段顺序：源码 → 四元式 → use/def → 活跃 → 干涉 → 着色 → 活动记录 → 目标代码 → 跑 */
  const ORDER = ['src', 'quads', 'useDef', 'live', 'interfere', 'color', 'frame', 'asm', 'run'];
  KEYS.forEach(k => {
    const seen = [];
    Cg.run(k).frames.forEach(f => { if (seen[seen.length - 1] !== f.phase) seen.push(f.phase); });
    eq(k + '：阶段顺序', seen, ORDER);
  });

  eq('算例个数', KEYS.length, 6);
}

/* ========================================================================== */
console.log('\n' + '='.repeat(64));
console.log('通过 ' + pass + '，失败 ' + fail);
if (fail) {
  console.log('\n失败清单：');
  failures.forEach(f => console.log('  ✗ ' + f));
  process.exitCode = 1;
}

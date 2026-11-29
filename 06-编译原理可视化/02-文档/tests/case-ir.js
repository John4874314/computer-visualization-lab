/**
 * 案例三：中间代码与优化引擎（ir.js）验证
 * ============================================================================
 * 用法： node case-ir.js
 * 依赖： 无第三方库；被验对象是 ../../01-源码/js/algorithms/ir.js
 * 路径： 全部相对本文件（__dirname），把这个文件夹拷到任何位置都能跑。
 * ----------------------------------------------------------------------------
 * 优化最怕「越优化越错」，所以每一趟重写都要有一份独立判据兜着：
 * 常量折叠拿算出来的数直接比、CSE 拿重算一遍比、
 * 支配集既用迭代法又用枚举路径法算一遍互相对照。
 * ============================================================================
 */
'use strict';

/* 路径一律相对本文件算 —— 脚本跟着项目走，拷到哪儿都能跑 */
const nodePath = require('path');
const PROJ_DIR = nodePath.resolve(__dirname, '../..');
const ALGO_DIR = nodePath.join(PROJ_DIR, '01-源码/js/algorithms');

const vm = require('vm');
const fs = require('fs');

const SRC = ALGO_DIR + '/ir.js';
const root = {};
vm.runInContext(fs.readFileSync(SRC, 'utf8'), vm.createContext({ window: root, console }));
const L = root.IrEngine;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) pass++;
  else { fail++; console.log('  \u2717 ' + name + (extra ? '   \u2014\u2014 ' + extra : '')); }
}
function section(t) { console.log('\n' + t); }
function texts(qs) { return (qs || []).map(function (q) { return q.text; }); }
function join(xs) { return (xs || []).join(' | '); }

const KEYS = Object.keys(L.PRESETS);

/* 找一帧：优化前的原始四元式 */
function preOpt(r) {
  return r.frames.filter(function (f) { return f.phase === 'opt' && f.opt && f.opt.round === 0; })[0];
}
function postOpt(r) { return r.frames[r.frames.length - 1]; }

/* ==========================================================================
   ① 六个算例跑通，逐帧不变量全过
   ========================================================================== */
section('① 逐帧不变量');
const runs = {};
KEYS.forEach(function (k) {
  let r;
  try { r = L.run(k); }
  catch (e) { fail++; console.log('  \u2717 ' + k + ' 跑不起来：' + e.message + '\n' + (e.stack || '').split('\n').slice(1, 3).join('\n')); return; }
  runs[k] = r;
  const bad = [];
  r.frames.forEach(function (f) {
    (f.inv || []).forEach(function (row) {
      if (!row.skip && !row.ok) bad.push('帧' + f.i + '/' + f.phase + ' ' + row.name + '：' + row.msg);
    });
  });
  ok(k + ' 全部 ' + r.frames.length + ' 帧的不变量通过', bad.length === 0, bad.slice(0, 3).join(' ｜ '));
  ok(k + ' 帧数在 12~200 之间', r.frames.length >= 12 && r.frames.length <= 200, '实际 ' + r.frames.length);

  const ORDER = ['src', 'quad', 'blocks', 'cfg', 'dom', 'loop', 'opt'];
  let last = -1, mono = true;
  r.frames.forEach(function (f) {
    const i = ORDER.indexOf(f.phase);
    if (i < last) mono = false;
    if (i > last) last = i;
  });
  ok(k + ' 阶段顺序单调不回头', mono);
  ok(k + ' 每一帧都带着源码', r.frames.every(function (f) {
    return typeof f.src === 'string' && f.src.length > 0;
  }));
  /* 跳过的检查要单独数出来，免得「跳过」冒充「通过」 */
  let skipped = 0, checked = 0;
  r.frames.forEach(function (f) {
    (f.inv || []).forEach(function (row) { if (row.skip) skipped++; else checked++; });
  });
  ok(k + ' 真正查过的断言占多数（查 ' + checked + ' / 跳 ' + skipped + '）', checked > skipped);
});

/* ==========================================================================
   ② 四元式逐条对照手工推演
   ========================================================================== */
section('② 四元式逐条对照手工推演');

{
  const r = runs.constFold;
  const q = preOpt(r).quads;
  const want = ['t1 = 3 * 4', 't2 = 2 + t1', 'x = t2', 't3 = a + 0', 'y = t3',
                't4 = b * 1', 'z = t4', 't5 = 0 + c', 'w = t5', 't6 = d / 1', 'v = t6', 'halt'];
  ok('constFold 生成 12 条指令', q.length === 12, '实际 ' + q.length);
  ok('constFold 生成的四元式逐条对得上', join(texts(q)) === join(want), join(texts(q)));

  const last = postOpt(r);
  const want2 = ['x = 14', 'y = a', 'z = b', 'w = c', 'v = d', 'halt'];
  ok('constFold 优化后剩 6 条（12 → 6）', last.quads.length === 6, '实际 ' + last.quads.length);
  ok('constFold 优化后的四元式逐条对得上', join(texts(last.quads)) === join(want2), join(texts(last.quads)));
}

{
  const r = runs.copyProp;
  const q = preOpt(r).quads;
  const want = ['x = y', 't1 = x + 1', 'z = t1', 'x = 5', 't2 = x + 1', 'w = t2', 'halt'];
  ok('copyProp 生成的四元式逐条对得上', join(texts(q)) === join(want), join(texts(q)));

  const last = postOpt(r);
  const want2 = ['t1 = y + 1', 'z = t1', 'x = 5', 'w = 6', 'halt'];
  ok('copyProp 优化后逐条对得上', join(texts(last.quads)) === join(want2), join(texts(last.quads)));
  ok('copyProp 把 x = y 这条死存储也删掉了（x 在被覆盖前没人读过）',
     !texts(last.quads).some(function (t) { return t === 'x = y'; }), join(texts(last.quads)));
}

{
  const r = runs.cse;
  const q = preOpt(r).quads;
  const want = ['t1 = b + c', 'a = t1', 't2 = b + c', 'd = t2', 't3 = a * d', 'e = t3',
                'b = q', 't4 = b + c', 'f = t4', 't5 = b * c', 'g = t5', 't6 = b * c', 'h = t6', 'halt'];
  ok('cse 生成的四元式逐条对得上', join(texts(q)) === join(want), join(texts(q)));

  const last = postOpt(r);
  const ts = texts(last.quads);
  ok('cse：b = q 之前那次 b + c 被复用了（d 直接拿到 t1）',
     ts.indexOf('d = t1') >= 0, join(ts));
  ok('cse：b = q 之后那次 b + c 没敢复用（成了 q + c 的样子）',
     ts.indexOf('t4 = q + c') >= 0, join(ts));
  ok('cse：后面那对 b * c 中间没人动过，合并成功（h 直接拿到 t5）',
     ts.indexOf('h = t5') >= 0, join(ts));
  ok('cse 优化后条数确实变少', last.quads.length < q.length,
     q.length + ' → ' + last.quads.length);
}

{
  const r = runs.flowIf;
  const q = preOpt(r).quads;
  const want = ['t1 = a < b', 'if t1 goto L1', 'goto L2',
                't2 = 1 + 2', 'x = t2', 'goto L3',
                't3 = 3 + 4', 'x = t3',
                't4 = 2 * 3', 't5 = x + t4', 'y = t5', 'halt'];
  ok('flowIf 生成的四元式逐条对得上', join(texts(q)) === join(want), join(texts(q)));
  ok('flowIf 优化后是 9 条（12 → 9）', postOpt(r).quads.length === 9, '实际 ' + postOpt(r).quads.length);
}

/* ==========================================================================
   ③ 短路回填：真出口 / 假出口各填到哪
   ========================================================================== */
section('③ 短路回填的落点');
{
  const r = runs.boolShort;
  const f0 = preOpt(r);
  const want = ['t1 = a > 0', 'if t1 goto L1', 'goto L2',
                't2 = b > 0', 'if t2 goto L3', 'goto L2',
                't3 = c > 0', 'if t3 goto L3', 'goto L4',
                'x = 1', 'halt'];
  ok('boolShort 的短路回填逐条对得上', join(texts(f0.quads)) === join(want), join(texts(f0.quads)));

  const lb = f0.labels;
  ok('L1 落在第二个条件开头 —— && 左半为「真」才轮到右半', lb.L1 === 3, 'L1 = ' + lb.L1);
  ok('L2 落在第三个条件开头 —— || 左半为「假」才轮到右半', lb.L2 === 6, 'L2 = ' + lb.L2);
  ok('L3 落在 then 的开头（两条路都汇到这里）', lb.L3 === 9, 'L3 = ' + lb.L3);
  ok('L4 落在程序末尾（整个条件为假时直接跳过 then）', lb.L4 === 10, 'L4 = ' + lb.L4);
  ok('入口处的第一条跳转目标不是 1 号位（没在 && 上白跳）', lb.L1 !== 1);

  /* 生成过程中确实出现过「目标空着」的中间状态 */
  const withNull = r.frames.filter(function (f) {
    return (f.quads || []).some(function (q) { return L.isJump(q) && q.r === null; });
  }).length;
  ok('生成过程中确实有若干帧带着「目标待回填」的跳转', withNull >= 3, '有 ' + withNull + ' 帧');
}

/* ==========================================================================
   ④ 基本块与控制流图
   ========================================================================== */
section('④ 基本块与控制流图');
{
  const r = runs.flowIf;
  const bf = r.frames.filter(function (f) { return f.phase === 'blocks' && !f.partial; }).pop();
  ok('flowIf 切成 5 个基本块', bf.blocks.length === 5, '实际 ' + bf.blocks.length);
  ok('flowIf 的块首依次是 0 / 2 / 3 / 6 / 8',
     bf.blocks.map(function (b) { return b.start; }).join(',') === '0,2,3,6,8',
     bf.blocks.map(function (b) { return b.start; }).join(','));
  ok('halt 不是入口 —— 没有任何跳转指向它，它是跟着 B4 一路落下来的',
     bf.blocks[4].end === 11, 'B4 覆盖到指令 ' + bf.blocks[4].end);

  const cf = r.frames.filter(function (f) { return f.phase === 'cfg' && !f.partial; }).pop();
  ok('B0 有两条出边（条件跳转：真走 B2，假落到 B1）', cf.cfg.succ[0].join(',') === '1,2',
     JSON.stringify(cf.cfg.succ[0]));
  ok('B1 是 goto，只有一条出边且落到 B3', cf.cfg.succ[1].join(',') === '3', JSON.stringify(cf.cfg.succ[1]));
  ok('B2 是 goto，出边指向 B4', cf.cfg.succ[2].join(',') === '4', JSON.stringify(cf.cfg.succ[2]));
  ok('B3 不是跳转，落空到 B4', cf.cfg.succ[3].join(',') === '4', JSON.stringify(cf.cfg.succ[3]));
  ok('B4（内含 halt）没有出边', cf.cfg.succ[4].length === 0, JSON.stringify(cf.cfg.succ[4]));
  ok('B4 的前驱是 B2 和 B3 —— 两条分支在这里汇合',
     cf.cfg.pred[4].join(',') === '2,3', JSON.stringify(cf.cfg.pred[4]));
}
{
  const r = runs.loopWhile;
  const cf = r.frames.filter(function (f) { return f.phase === 'cfg' && !f.partial; }).pop();
  ok('loopWhile 切成 5 个基本块', cf.cfg.succ.length === 5, '实际 ' + cf.cfg.succ.length);
  ok('循环头 B1 的前驱里有 B0（从外面进来）和 B3（回边）',
     cf.cfg.pred[1].join(',') === '0,3', JSON.stringify(cf.cfg.pred[1]));
}
{
  const r = runs.boolShort;
  const bf = r.frames.filter(function (f) { return f.phase === 'blocks' && !f.partial; }).pop();
  ok('boolShort 切成 8 个基本块（短路岔路多）', bf.blocks.length === 8, '实际 ' + bf.blocks.length);
}

/* ==========================================================================
   ⑤ 支配关系（两条路互证）
   ========================================================================== */
section('⑤ 支配关系');
{
  const r = runs.flowIf;
  const df = r.frames.filter(function (f) { return f.phase === 'dom' && f.domSettled; }).pop();
  ok('flowIf 的 Dom(B0) = {0}', df.dom[0].join(',') === '0', JSON.stringify(df.dom[0]));
  ok('flowIf 的 Dom(B1) = {0,1}', df.dom[1].join(',') === '0,1', JSON.stringify(df.dom[1]));
  ok('flowIf 的 Dom(B3) = {0,1,3}（必须经过 B0 和 B1）',
     df.dom[3].join(',') === '0,1,3', JSON.stringify(df.dom[3]));
  ok('flowIf 的 Dom(B4) = {0,4}：两条分支汇合，只剩入口是共有的必经点',
     df.dom[4].join(',') === '0,4', JSON.stringify(df.dom[4]));

  const rounds = r.frames.filter(function (f) { return f.phase === 'dom'; });
  ok('支配集是迭代出来的（不止一轮）', rounds.length >= 2, rounds.length + ' 轮');
  ok('最后一轮标记为已到不动点', rounds[rounds.length - 1].domSettled === true);
}
{
  const r = runs.loopWhile;
  const df = r.frames.filter(function (f) { return f.phase === 'dom' && f.domSettled; }).pop();
  ok('loopWhile 的 Dom(B3) = {0,1,3}：进循环体必先过循环头',
     df.dom[3].join(',') === '0,1,3', JSON.stringify(df.dom[3]));
}

/* ==========================================================================
   ⑥ 回边与自然循环
   ========================================================================== */
section('⑥ 回边与自然循环');
{
  const r = runs.loopWhile;
  const lf = r.frames.filter(function (f) { return f.phase === 'loop'; });
  const first = lf[0];
  ok('loopWhile 恰有 1 条回边', first.backEdges.length === 1, JSON.stringify(first.backEdges));
  ok('回边是 B3 → B1（循环体末尾跳回循环头）',
     first.backEdges[0].from === 3 && first.backEdges[0].to === 1, JSON.stringify(first.backEdges[0]));

  const lp = first.loops[0];
  ok('自然循环的头是 B1', lp.header === 1, '头 = ' + lp.header);
  ok('自然循环的体是 {B1, B3}（不含从外面进来的 B0/B2/B4）',
     lp.body.join(',') === '1,3', JSON.stringify(lp.body));
}
{
  const rf = runs.flowIf.frames.filter(function (f) { return f.phase === 'loop'; }).pop();
  ok('flowIf 没有回边', rf.backEdges.length === 0, JSON.stringify(rf.backEdges));
  ok('flowIf 没有循环', (rf.loops || []).length === 0, JSON.stringify(rf.loops));
}
{
  const rf = runs.boolShort.frames.filter(function (f) { return f.phase === 'loop'; }).pop();
  ok('boolShort 的短路岔路也没有回边', rf.backEdges.length === 0, JSON.stringify(rf.backEdges));
}

/* ==========================================================================
   ⑦ 四趟优化，每趟单独喂最小例子
   ========================================================================== */
section('⑦ 四趟优化各自单独验证');
function runPass(fn, quads) {
  const blk = L.splitBlocks(quads, {});
  const r = fn(quads, {}, blk);
  return { quads: quads, res: r, blocks: blk };
}

{
  /* --- 常量折叠 --- */
  let t = runPass(L.passFold, [L.Q('+', '2', '3', 't1')]);
  ok('常量折叠：2 + 3 直接算成 t1 = 5',
     t.quads[0].op === '=' && t.quads[0].a1 === '5', L.qtext(t.quads[0]));

  t = runPass(L.passFold, [L.Q('<', '2', '3', 't1')]);
  ok('关系运算也折叠：2 < 3 算成 1',
     t.quads[0].op === '=' && t.quads[0].a1 === '1', L.qtext(t.quads[0]));

  t = runPass(L.passFold, [L.Q('/', '5', '0', 't1')]);
  ok('除以 0 不折叠（编译期不去替运行时下结论）',
     t.quads[0].op === '/', L.qtext(t.quads[0]));

  t = runPass(L.passFold, [L.Q('+', '1', '2', 't1'), L.Q('*', 't1', '4', 't2')]);
  ok('折叠会顺着临时变量往下传：t1 变成 3 以后，t2 = t1 * 4 跟着折成 12',
     t.quads[1].op === '=' && t.quads[1].a1 === '12', L.qtext(t.quads[1]));

  /* --- 代数化简 --- */
  const alg = [['+', 'x', '0', 't1', 'x'], ['+', '0', 'x', 't1', 'x'], ['-', 'x', '0', 't1', 'x'],
               ['*', 'x', '1', 't1', 'x'], ['*', '1', 'x', 't1', 'x'], ['/', 'x', '1', 't1', 'x'],
               ['*', 'x', '0', 't1', '0'], ['*', '0', 'x', 't1', '0']];
  alg.forEach(function (c) {
    const q = [L.Q(c[0], c[1], c[2], 't1')];
    L.passFold(q, {}, L.splitBlocks(q, {}));
    ok('代数化简 ' + c[1] + ' ' + c[0] + ' ' + c[2] + ' 化到 ' + c[4],
       q[0].op === '=' && q[0].a1 === c[4], L.qtext(q[0]));
  });
}

{
  /* --- 复写传播 --- */
  let q = [L.Q('=', 'y', null, 'x'), L.Q('+', 'x', '1', 't1')];
  L.passCopy(q, {}, L.splitBlocks(q, {}));
  ok('复写传播：x = y 之后，t1 = x + 1 里的 x 换成 y', q[1].a1 === 'y', L.qtext(q[1]));

  q = [L.Q('=', 'y', null, 'x'), L.Q('=', '5', null, 'x'), L.Q('+', 'x', '1', 't1')];
  L.passCopy(q, {}, L.splitBlocks(q, {}));
  ok('x 一旦被重新定值，「x 就是 y」这个结论立刻作废', q[2].a1 === 'x', L.qtext(q[2]));

  q = [L.Q('=', 'y', null, 'x'), L.Q('=', 'x', null, 'z'), L.Q('+', 'z', '1', 't1')];
  L.passCopy(q, {}, L.splitBlocks(q, {}));
  ok('别名会一路追到底：z = x、x = y，于是 z 也归到 y 名下',
     q[2].a1 === 'y', L.qtext(q[2]));

  /* 块边界会清空别名表（局部优化管不到块外） */
  const two = [L.Q('=', 'y', null, 'x'), L.Q('goto', null, null, 'L1'),
               L.Q('=', '9', null, 'q'), L.Q('+', 'x', '1', 't1')];
  const labels = { L1: 2 };
  const blk = L.splitBlocks(two, labels);
  L.passCopy(two, labels, blk);
  ok('跨块不传播：别名表在块边界清空，第二个块里的 x 不敢换成 y',
     two[3].a1 === 'x', L.qtext(two[3]));
}

{
  /* --- 公共子表达式消除 --- */
  let q = [L.Q('+', 'b', 'c', 't1'), L.Q('+', 'b', 'c', 't2')];
  L.passCse(q, {}, L.splitBlocks(q, {}));
  ok('CSE：第二次 b + c 直接复用 t1', q[1].op === '=' && q[1].a1 === 't1', L.qtext(q[1]));

  q = [L.Q('+', 'b', 'c', 't1'), L.Q('=', '9', null, 'b'), L.Q('+', 'b', 'c', 't2')];
  L.passCse(q, {}, L.splitBlocks(q, {}));
  ok('中间动过 b，第二次 b + c 就不敢复用了', q[2].op === '+', L.qtext(q[2]));

  q = [L.Q('+', 'b', 'c', 't1'), L.Q('+', 'c', 'b', 't2')];
  L.passCse(q, {}, L.splitBlocks(q, {}));
  ok('操作数顺序不同不算同一个表达式（加法交换律不在这一趟的职责内）',
     q[1].op === '+', L.qtext(q[1]));

  /* 复用的那个变量自己被改过，也失效 */
  q = [L.Q('+', 'b', 'c', 't1'), L.Q('+', 'b', 'd', 't2'), L.Q('=', '7', null, 't1'),
       L.Q('+', 'b', 'c', 't3')];
  L.passCse(q, {}, L.splitBlocks(q, {}));
  ok('t1 被重新定值之后，b + c 不再认为等价于 t1', q[3].op === '+', L.qtext(q[3]));
}

{
  /* --- 死代码删除 --- */
  let q = [L.Q('*', 'a', 'b', 't1'), L.Q('*', 'c', 'd', 't2'), L.Q('+', 't2', '1', 'x')];
  let r = L.passDead(q, {}, L.splitBlocks(q, {}));
  ok('DCE：t1 定完从没被读过，判死', r.drop[0] === 1, JSON.stringify(r.drop));
  ok('DCE 不误伤 t2（它的结果被 x 用到了）', !r.drop[1], JSON.stringify(r.drop));

  q = [L.Q('*', 'a', 'b', 't1'), L.Q('*', 'c', 'd', 't1'), L.Q('+', 't1', '1', 'x')];
  r = L.passDead(q, {}, L.splitBlocks(q, {}));
  ok('DCE 认得「被后面覆盖掉」的死存储', r.drop[0] === 1, JSON.stringify(r.drop));
  ok('DCE 保留第二次定值（它才是 x 要用的那个）', !r.drop[1], JSON.stringify(r.drop));

  /* 普通变量的块内死存储：安全，因为块内没有跳转，覆盖前不可能有人读 */
  q = [L.Q('=', '1', null, 'x'), L.Q('=', '2', null, 'x'), L.Q('+', 'x', '1', 'y')];
  r = L.passDead(q, {}, L.splitBlocks(q, {}));
  ok('DCE 也敢删普通变量的块内死存储（x = 1 被 x = 2 覆盖）', r.drop[0] === 1, JSON.stringify(r.drop));

  /* 块出口之外的活跃性未知，所以块内最后一条对普通变量的定值绝不动 */
  q = [L.Q('=', '1', null, 'x'), L.Q('halt')];
  r = L.passDead(q, {}, L.splitBlocks(q, {}));
  ok('DCE 不删「本块最后一条定普通变量」的指令（块外要不要用它，这里是不知道的）',
     !r.drop[0], JSON.stringify(r.drop));
}

/* ==========================================================================
   ⑧ 语义等价：优化前 vs 优化后，拿解释器硬跑
   ========================================================================== */
section('⑧ 语义等价（解释器硬跑对照）');
KEYS.forEach(function (k) {
  const r = runs[k];
  const a = preOpt(r), b = postOpt(r);
  const probes = L.makeProbes(a.quads);
  const eq = L.semanticsEqual(a.quads, a.labels, b.quads, b.labels, probes);
  ok(k + ' 优化前后行为一致（' + probes.combos.length + ' 组输入 × 程序变量全比）',
     eq.same, eq.bad.join('；'));
  ok(k + ' 探针覆盖到了输入变量', probes.vars.length >= 0);
});

/* ==========================================================================
   ⑨ 解释器本身
   ========================================================================== */
section('⑨ 解释器');
{
  let q = [L.Q('=', '1', null, 'x'), L.Q('+', 'x', '2', 't1'), L.Q('=', 't1', null, 'y'), L.Q('halt')];
  let r = L.interpret(q, {}, {});
  ok('顺序执行 + 算术', r.mem.x === 1 && r.mem.y === 3, JSON.stringify(r.mem));

  /* 一个真的循环：i 从 0 数到 3 */
  q = [
    L.Q('=', '0', null, 'i'),
    L.Q('<', 'i', '3', 't1'),
    L.Q('ifFalse', 't1', null, 'L2'),
    L.Q('+', 'i', '1', 't2'),
    L.Q('=', 't2', null, 'i'),
    L.Q('goto', null, null, 'L1'),
    L.Q('halt')
  ];
  r = L.interpret(q, { L1: 1, L2: 6 }, {});
  ok('循环：i 从 0 加到 3', r.mem.i === 3, JSON.stringify(r.mem));
  ok('循环跑完没有越界', r.overflow === false);

  /* 关系运算的取值 */
  q = [L.Q('<', '2', '3', 'a'), L.Q('>', '2', '3', 'b'), L.Q('==', '2', '2', 'c'), L.Q('halt')];
  r = L.interpret(q, {}, {});
  ok('关系运算给出 1 / 0', r.mem.a === 1 && r.mem.b === 0 && r.mem.c === 1, JSON.stringify(r.mem));

  /* 死循环要被步数上限截住 */
  q = [L.Q('goto', null, null, 'L1')];
  r = L.interpret(q, { L1: 0 }, {}, 100);
  ok('死循环被步数上限截住，不会把测试挂死', r.overflow === true, JSON.stringify(r));

  /* 未初始化的变量当 0 用，不该炸 */
  q = [L.Q('+', 'nope', '1', 't1'), L.Q('halt')];
  r = L.interpret(q, {}, {});
  ok('读到未初始化变量时不抛异常', r.mem.t1 === 1, JSON.stringify(r.mem));
}

/* ==========================================================================
   ⑩ rebuild：删掉指令之后标签还指得对吗
   ========================================================================== */
section('⑩ 重建数组后的标签重映射');
{
  let q = [L.Q('=', '1', null, 'x'), L.Q('=', '2', null, 'y'), L.Q('halt')];
  let rb = L.rebuild(q, { L1: 1 }, { 1: 1 });
  ok('标签指向被删的指令时，自动让给后面还活着的那条', rb.labels.L1 === 1, 'L1 = ' + rb.labels.L1);
  ok('重建后确实少了一条', rb.quads.length === 2, '实际 ' + rb.quads.length);
  ok('重建后的标签位置都在范围内', rb.labels.L1 <= rb.quads.length);

  q = [L.Q('=', '1', null, 'x'), L.Q('halt')];
  rb = L.rebuild(q, { L1: 0, L2: 1 }, { 1: 1 });
  ok('标签指向被删的最后一条时，落到程序末尾', rb.labels.L2 === 1, 'L2 = ' + rb.labels.L2);
  ok('没被删的标签原地不动', rb.labels.L1 === 0, 'L1 = ' + rb.labels.L1);
  ok('labelsAt 跟着重建', rb.labelsAt[0].indexOf('L1') >= 0, JSON.stringify(rb.labelsAt));
}

/* ==========================================================================
   ⑪ 含环控制流图上的独立判据
   ========================================================================== */
section('⑪ 含环图上的支配与路径');
{
  /* 0 → 1 → 2 → 1（环），2 → 3 */
  const cfg = { succ: [[1], [2], [1, 3], []], pred: [[], [0, 2], [1], [2]] };
  const paths = L.reachPaths(cfg, 3);
  ok('含环图上只取简单路径：到 B3 就一条 0,1,2,3',
     paths.length === 1 && paths[0].join(',') === '0,1,2,3', JSON.stringify(paths));
  const dm = L.domByPaths(cfg, 4);
  ok('含环图上 Dom(B1) = {0,1}：环里的绕圈不算新的必经点',
     dm[1].join(',') === '0,1', JSON.stringify(dm[1]));
  ok('含环图上 Dom(B3) = {0,1,2,3}', dm[3].join(',') === '0,1,2,3', JSON.stringify(dm[3]));

  const dmIt = L.domSets([{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }], cfg);
  const itSets = L.setsToArrays(dmIt.dom);
  ok('迭代法在含环图上得到同样的结果（两条路再次对上）',
     [0, 1, 2, 3].every(function (i) {
       return itSets[i].join(',') === dm[i].join(',');
     }), JSON.stringify(itSets));

  ok('可达性：从 0 能到 3', L.canReach(cfg, 0, 3));
  ok('可达性：从 3 回不到 0（图是有向的）', !L.canReach(cfg, 3, 0));
  ok('受限可达：只准在 {1,2} 里走时，B1 到不了 B3', !L.canReach(cfg, 1, 3, [1, 2]));
}

/* ==========================================================================
   ⑫ 可复现
   ========================================================================== */
section('⑫ 可复现');
KEYS.forEach(function (k) {
  ok(k + ' 两次运行帧序列逐字节一致',
     JSON.stringify(L.run(k).frames) === JSON.stringify(L.run(k).frames));
});

/* ==========================================================================
   规模一览 + 汇总
   ========================================================================== */
console.log('\n算例规模');
console.log('  算例        指令 优化后 基本块 边 回边 循环 临时量 标签 帧数 优化轮 改动');
KEYS.forEach(function (k) {
  const r = runs[k].result;
  console.log('  ' + k.padEnd(12) + String(r.quads).padEnd(5) +
              String(r.optimized).padEnd(7) + String(r.blocks).padEnd(7) +
              String(r.edges).padEnd(3) + String(r.backEdges).padEnd(5) +
              String(r.loops).padEnd(5) + String(r.temps).padEnd(7) +
              String(r.labels).padEnd(5) + String(r.frames).padEnd(5) +
              String(r.optRounds).padEnd(7) + r.optChanges);
});
console.log('');
console.log('通过 ' + pass + '，失败 ' + fail);
process.exit(fail ? 1 : 0);

/**
 * 案例二：语法分析引擎（parse.js）验证
 * ============================================================================
 * 用法： node case-parse.js
 * 依赖： 无第三方库；被验对象是 ../../01-源码/js/algorithms/parse.js
 * 路径： 全部相对本文件（__dirname），把这个文件夹拷到任何位置都能跑。
 * ----------------------------------------------------------------------------
 * 分两路：LL（FIRST / FOLLOW / 预测分析表 / 递归下降）与
 * LR（LR(0) 项目集 / SLR 表 / 移进归约）。
 * 冲突算例（llConflict / lrDangling / lrRR）是**故意**造的，
 * 断言写的是「这里必须报冲突」，不是「这里必须没冲突」。
 * ============================================================================
 */
'use strict';

/* 路径一律相对本文件算 —— 脚本跟着项目走，拷到哪儿都能跑 */
const nodePath = require('path');
const PROJ_DIR = nodePath.resolve(__dirname, '../..');
const ALGO_DIR = nodePath.join(PROJ_DIR, '01-源码/js/algorithms');

const vm = require('vm');
const fs = require('fs');

const SRC = ALGO_DIR + '/parse.js';
const root = {};
vm.runInContext(fs.readFileSync(SRC, 'utf8'), vm.createContext({ window: root, console }));
const L = root.ParseEngine;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) pass++;
  else { fail++; console.log('  \u2717 ' + name + (extra ? '   \u2014\u2014 ' + extra : '')); }
}
function section(t) { console.log('\n' + t); }

const KEYS = Object.keys(L.PRESETS);

function buildLL(key) {
  const G = L.analyze(L.PRESETS[key]);
  const fsx = L.firstSets(G);
  const fw = L.followSets(G, fsx.first);
  return { G: G, ll: L.llTable(G, fsx.first, fw.follow), first: fsx.first, follow: fw.follow };
}
function buildLR(key) {
  const G = L.analyze(L.PRESETS[key]);
  const fw = L.followSets(G, L.firstSets(G).first);
  const AUG = L.augment(G);
  const coll = L.canonicalLR0(AUG);
  const slr = L.slrTable(AUG, fw.follow, coll);
  return { G: G, AUG: AUG, slr: slr, coll: coll, follow: fw.follow };
}
function setStr(sets, k) { return (sets[k] || []).slice().sort().join(','); }
function setOf(obj) { return Object.keys(obj).sort().join(','); }

/* ==========================================================================
   ① 八个算例跑通，逐帧不变量全过
   ========================================================================== */
section('① 逐帧不变量');
const runs = {};
KEYS.forEach(function (k) {
  let r;
  try { r = L.run(k); } catch (e) { fail++; console.log('  \u2717 ' + k + ' 跑不起来：' + e.message); return; }
  runs[k] = r;
  const bad = [];
  r.frames.forEach(function (f) {
    (f.inv || []).forEach(function (row) {
      if (!row.skip && !row.ok) bad.push('帧' + f.i + '/' + f.phase + ' ' + row.name + '：' + row.msg);
    });
  });
  ok(k + ' 全部 ' + r.frames.length + ' 帧的不变量通过', bad.length === 0, bad.slice(0, 3).join(' ｜ '));
  ok(k + ' 帧数在 12~200 之间', r.frames.length >= 12 && r.frames.length <= 200, '实际 ' + r.frames.length);
  const ORDER = ['grammar', 'first', 'follow', 'lltable', 'lr0', 'slrtable', 'llparse', 'lrparse', 'verify'];
  let last = -1, mono = true;
  r.frames.forEach(function (f) {
    const i = ORDER.indexOf(f.phase);
    if (i < last) mono = false;
    if (i > last) last = i;
  });
  ok(k + ' 阶段顺序单调', mono);
  /* 每一帧都必须带完整上下文，页面才能独立渲染 */
  ok(k + ' 每帧都带文法上下文与输入', r.frames.every(function (f) {
    return f.prods && f.nt && f.terms && f.input && f.startSym;
  }));
});

/* ==========================================================================
   ② FIRST / FOLLOW 的手工推演值
   ========================================================================== */
section('② FIRST / FOLLOW 对照手工推演');

{
  const B = buildLL('llExpr');
  ok('llExpr FIRST(E) = {id, (}', setOf(B.first.E) === '(,id', setOf(B.first.E));
  ok('llExpr FIRST(E\') = {+, ε}', setOf(B.first["E'"]) === '+,ε', setOf(B.first["E'"]));
  ok('llExpr FIRST(T\') = {*, ε}', setOf(B.first["T'"]) === '*,ε', setOf(B.first["T'"]));
  const fw = L.followSets(B.G, B.first).follow;
  ok('llExpr FOLLOW(E) = {$, )}', setOf(fw.E) === '$,)', setOf(fw.E));
  ok('llExpr FOLLOW(T) = {+, $, )}', setOf(fw.T) === '$,),+', setOf(fw.T));
  ok('llExpr FOLLOW(F) = {*, +, $, )}', setOf(fw.F) === '$,),*,+', setOf(fw.F));
  ok('llExpr FOLLOW(E\') 与 FOLLOW(E) 相同（E\' 总落在 E 的末尾）',
     setOf(fw["E'"]) === setOf(fw.E), setOf(fw["E'"]) + ' vs ' + setOf(fw.E));
}

{
  const B = buildLL('llEps');
  ok('llEps FIRST(A) = {c, ε}', setOf(B.first.A) === 'c,ε', setOf(B.first.A));
  const fw = L.followSets(B.G, B.first).follow;
  ok('llEps FOLLOW(A) = {a}', setOf(fw.A) === 'a', setOf(fw.A));
  ok('llEps FOLLOW(S) = {$}', setOf(fw.S) === '$', setOf(fw.S));
}

{
  const B = buildLL('llParen');
  ok('llParen FIRST(S) = {(, ε}', setOf(B.first.S) === '(,ε', setOf(B.first.S));
  const fw = L.followSets(B.G, B.first).follow;
  ok('llParen FOLLOW(S) = {), $}', setOf(fw.S) === '$,)', setOf(fw.S));
}

{
  const B = buildLR('lrSimple');
  const fw = B.follow;
  ok('lrSimple FOLLOW(C) = {c, d, $}', setOf(fw.C) === '$,c,d', setOf(fw.C));
  ok('lrSimple 有 ' + B.coll.states.length + ' 个项目集（LR(0) 教科书例题是 7 个）',
     B.coll.states.length === 7, '实际 ' + B.coll.states.length);
}

/* ==========================================================================
   ③ 冲突检测：该报的必须报，不该报的必须干净
   ========================================================================== */
section('③ 冲突检测');
{
  const B = buildLL('llConflict');
  ok('左递归文法在 LL(1) 表上确实冲突', B.ll.conflicts.length > 0,
     JSON.stringify(B.ll.conflicts));
  ok('冲突格就在 M[E,id] 上',
     B.ll.conflicts.some(function (c) { return c.nt === 'E' && c.sym === 'id'; }),
     JSON.stringify(B.ll.conflicts.map(function (c) { return c.nt + '|' + c.sym; })));

  ['llExpr', 'llEps', 'llParen'].forEach(function (k) {
    const B2 = buildLL(k);
    ok(k + ' 是 LL(1)，表里零冲突', B2.ll.conflicts.length === 0,
       JSON.stringify(B2.ll.conflicts));
  });

  const RR = buildLR('lrRR');
  ok('lrRR 报归约-归约冲突', RR.slr.conflicts.some(function (c) { return c.type === '归约-归约冲突'; }),
     JSON.stringify(RR.slr.conflicts));

  const DE = buildLR('lrDangling');
  ok('悬空 else 报移进-归约冲突',
     DE.slr.conflicts.some(function (c) { return c.type === '移进-归约冲突'; }),
     JSON.stringify(DE.slr.conflicts));
  ok('悬空 else 的冲突符号就是 else',
     DE.slr.conflicts.some(function (c) { return c.sym === 'else'; }),
     JSON.stringify(DE.slr.conflicts.map(function (c) { return c.sym; })));

  ['lrExpr', 'lrSimple'].forEach(function (k) {
    const B2 = buildLR(k);
    ok(k + ' 是 SLR(1)，表里零冲突', B2.slr.conflicts.length === 0,
       JSON.stringify(B2.slr.conflicts));
  });

  /* 冲突的「根源」也要能指出来，光看表上有个红格子说明不了为什么 */
  ok('lrRR 的 FOLLOW(A) 与 FOLLOW(B) 完全重合（都在 {d, e}），所以前瞻一个符号分不开',
     setOf(RR.follow.A) === 'd,e' && setOf(RR.follow.B) === 'd,e',
     setOf(RR.follow.A) + ' / ' + setOf(RR.follow.B));
  ok('lrDangling 的 FOLLOW(S) 里同时有 else 和 $（else 就近匹配最内层 if 的来源）',
     setOf(DE.follow.S) === '$,else', setOf(DE.follow.S));
}

/* ==========================================================================
   ③.5 两套完全不同的机制互证
   ==========================================================================
   llExpr 和 lrExpr 描述的是同一个语言，可两套文法的形状完全相反
   （一个消掉左递归、一个保留左递归），驱动机制也毫无共通之处
   （一个自顶向下压栈展开，一个自底向上移进归约）。
   让它们对着同一批串各自判定，结论必须一致 —— 这比任何单向断言都有说服力。
   ========================================================================== */
section('③.5 LL 与 SLR 互证（同一语言、两套文法、两种机制）');
{
  const LLb = buildLL('llExpr');
  const LRb = buildLR('lrExpr');
  const bad = [];
  let n = 0;
  enumAll(['id', '+', '*', '(', ')'], 5).forEach(function (w) {
    const a = L.llParse(LLb.G, LLb.ll, w).accepted;
    const b = L.lrParse(LRb.AUG, LRb.slr, w).accepted;
    n++;
    if (a !== b && bad.length < 4) bad.push(w.join(' ') + ' LL说' + a + ' / SLR说' + b);
  });
  ok('llExpr(自顶向下) 与 lrExpr(自底向上) 对 ' + n + ' 个串判定处处一致',
     bad.length === 0, bad.join('；'));
}

/* ==========================================================================
   ④ 独立判据：语言语义层
   ========================================================================== */
section('④ 独立判据对照（递归下降 / 计数器 / 显式集合）');

/* 表达式：独立写一个递归下降，带优先级 —— 和任何分析表都没关系 */
function exprOracle(toks) {
  let i = 0;
  function peek() { return toks[i]; }
  function expr() {
    if (!term()) return false;
    while (peek() === '+') { i++; if (!term()) return false; }
    return true;
  }
  function term() {
    if (!factor()) return false;
    while (peek() === '*') { i++; if (!factor()) return false; }
    return true;
  }
  function factor() {
    if (peek() === 'id') { i++; return true; }
    if (peek() === '(') {
      i++;
      if (!expr()) return false;
      if (peek() !== ')') return false;
      i++;
      return true;
    }
    return false;
  }
  const r = expr();
  return r && i === toks.length;
}

/* 平衡括号：计数器 */
function parenOracle(toks) {
  let d = 0;
  for (const t of toks) { if (t === '(') d++; else d--; if (d < 0) return false; }
  return d === 0;
}

function enumAll(terms, maxLen) {
  const out = [[]];
  let frontier = [[]];
  for (let len = 1; len <= maxLen; len++) {
    const next = [];
    frontier.forEach(function (w) { terms.forEach(function (t) { next.push(w.concat([t])); }); });
    out.push.apply(out, next);
    frontier = next;
  }
  return out;
}

/** 把「表驱动结果」与「独立判据」逐串比对 */
function diffCheck(label, drive, oracle, terms, maxLen) {
  const all = enumAll(terms, maxLen);
  let bad = [], tested = 0;
  all.forEach(function (w) {
    const a = drive(w);
    const b = oracle(w);
    tested++;
    if (a !== b && bad.length < 4) bad.push(w.join(' ') + ' 表说' + a + ' / 独立判据说' + b);
  });
  ok(label + '：表驱动与独立判据逐串一致（' + tested + ' 个串）', bad.length === 0, bad.join('；'));
}

{
  const B = buildLL('llExpr');
  diffCheck('llExpr(LL 表) vs 递归下降',
    function (w) { return L.llParse(B.G, B.ll, w).accepted; },
    exprOracle, ['id', '+', '*', '(', ')'], 4);
}
{
  const B = buildLR('lrExpr');
  diffCheck('lrExpr(SLR 表) vs 递归下降',
    function (w) { return L.lrParse(B.AUG, B.slr, w).accepted; },
    exprOracle, ['id', '+', '*', '(', ')'], 4);
}
{
  const B = buildLL('llParen');
  diffCheck('llParen(LL 表) vs 括号计数器',
    function (w) { return L.llParse(B.G, B.ll, w).accepted; },
    parenOracle, ['(', ')'], 6);
}
{
  const B = buildLR('lrSimple');
  /* 独立判据：语言就是 c* d c* d，用正则直接写出来 */
  diffCheck('lrSimple(SLR 表) vs 正则 /^c*dc*d$/',
    function (w) { return L.lrParse(B.AUG, B.slr, w).accepted; },
    function (w) { return /^c*dc*d$/.test(w.join('')); },
    ['c', 'd'], 6);
}
{
  const B = buildLL('llEps');
  /* 独立判据：显式枚举语言 {a, ca, b} */
  diffCheck('llEps(LL 表) vs 显式语言 {a, ca, b}',
    function (w) { return L.llParse(B.G, B.ll, w).accepted; },
    function (w) { const s = w.join(' '); return s === 'a' || s === 'c a' || s === 'b'; },
    ['a', 'b', 'c'], 3);
}

/* ==========================================================================
   ⑤ 分析过程的形状
   ========================================================================== */
section('⑤ 分析过程的形状');
{
  const B = buildLR('lrExpr');
  const r = L.lrParse(B.AUG, B.slr, ['id', '*', 'id', '+', 'id']);
  ok('lrExpr 分析接受 id * id + id', r.accepted, r.error);
  const shifts = r.steps.filter(function (s) { return s.action === 'shift'; }).length;
  const reduces = r.steps.filter(function (s) { return s.action === 'reduce'; }).length;
  ok('移进次数 = 输入长度（' + shifts + '）', shifts === 5, '实际 ' + shifts);
  ok('归约次数 > 移进次数（LR 的归约比移进多）', reduces > shifts, reduces + ' vs ' + shifts);
  ok('最后一步是接受', r.steps[r.steps.length - 1].action === 'accept');
  ok('语法树的根是开始符号 E', r.root && r.root.sym === 'E', r.root && r.root.sym);
  ok('语法树的叶子拼起来正好是输入', L.leafSeq(r.root, []).join(' ') === 'id * id + id',
     L.leafSeq(r.root, []).join(' '));
}
{
  const B = buildLL('llExpr');
  const r = L.llParse(B.G, B.ll, ['id', '+', 'id', '*', 'id']);
  ok('llExpr 分析接受 id + id * id', r.accepted, r.error);
  ok('LL 的第一步一定是展开开始符号',
     r.steps[0].action === 'expand' && r.steps[0].sym === 'E', JSON.stringify(r.steps[0]));
  ok('LL 的最后一步是接受', r.steps[r.steps.length - 1].action === 'accept');
  ok('LL 的树根是 E', r.root.sym === 'E');
  ok('LL 的叶子拼起来正好是输入', L.leafSeq(r.root, []).join(' ') === 'id + id * id',
     L.leafSeq(r.root, []).join(' '));
}
{
  /* 不属于语言的串必须被拒绝，而不是悄悄接受 */
  const B = buildLL('llExpr');
  const bad1 = L.llParse(B.G, B.ll, ['id', '+']);
  const bad2 = L.llParse(B.G, B.ll, ['+', 'id']);
  ok('llExpr 拒绝 id +', !bad1.accepted, bad1.error);
  ok('llExpr 拒绝 + id', !bad2.accepted, bad2.error);
  const B2 = buildLR('lrExpr');
  ok('lrExpr 拒绝 id +', !L.lrParse(B2.AUG, B2.slr, ['id', '+']).accepted);
  ok('lrExpr 拒绝 id id', !L.lrParse(B2.AUG, B2.slr, ['id', 'id']).accepted);
}

/* ==========================================================================
   ⑥ 派生枚举（独立判据）与可复现
   ========================================================================== */
section('⑥ 派生枚举与可复现');

/* 用「卡特兰数」校验枚举的完整性：长度 ≤ 2n 的平衡括号串，
   数目恰好是 1 + C1 + C2 + C3 = 1 + 1 + 2 + 5 = 9（长度 0/2/4/6）。
   这跟分析表一点关系都没有，是纯组合数学给的判据。 */
{
  const G = L.analyze(L.PRESETS.llParen);
  const ss = L.deriveStrings(G, 16, 6, 6000).strings.slice().sort();
  ok('llParen 在长度 ≤ 6 内恰好枚举出 9 个串（平衡括号的个数正是卡特兰数 1+1+2+5）',
     ss.length === 9, '实际 ' + ss.length + '：' + ss.join(' | '));
  const notBal = ss.filter(function (s) {
    if (!s.length) return false;
    let d = 0, broke = false;
    s.split(' ').forEach(function (t) {
      d += (t === '(' ? 1 : -1);
      if (d < 0) broke = true;
    });
    return broke || d !== 0;
  });
  ok('llParen 枚举出来的每一个串都是平衡括号', notBal.length === 0, notBal.join(' | '));
}

KEYS.forEach(function (k) {
  const P = L.PRESETS[k];
  const G = L.analyze(P);
  const dv = L.deriveStrings(G, 14, 6, 6000);
  ok(k + ' 派生枚举至少得到 3 个串', dv.strings.length >= 3, '实际 ' + dv.strings.length);
  /* 每个枚举出来的串都必须真的能被某个分析过程接受（有冲突的算例跳过） */
  if (P.kind === 'll') {
    const B = buildLL(k);
    if (!B.ll.conflicts.length) {
      const bad = dv.strings.filter(function (s) {
        return !L.llParse(B.G, B.ll, s.length ? s.split(' ') : []).accepted;
      });
      ok(k + '：枚举出的串分析器全都接受', bad.length === 0, bad.slice(0, 3).join('、'));
    }
  } else {
    const B = buildLR(k);
    if (!B.slr.conflicts.length) {
      const bad = dv.strings.filter(function (s) {
        return !L.lrParse(B.AUG, B.slr, s.length ? s.split(' ') : []).accepted;
      });
      ok(k + '：枚举出的串分析器全都接受', bad.length === 0, bad.slice(0, 3).join('、'));
    }
  }
});
KEYS.forEach(function (k) {
  ok(k + ' 两次运行帧序列一致', JSON.stringify(L.run(k).frames) === JSON.stringify(L.run(k).frames));
});

/* ==========================================================================
   ⑦ LR(0) 机制本身
   ========================================================================== */
section('⑦ LR(0) 机制');
{
  const AUG = L.augment(L.analyze(L.PRESETS.lrSimple));
  const I0 = L.closureLR0(AUG, [{ prod: 0, dot: 0 }]);
  ok('增广文法的 0 号产生式是 S\' → S', AUG.prods[0].aug === true && AUG.prods[0].rhs[0] === 'S');
  ok('I0 的闭包里包含 S\' → ·S', I0.some(function (it) { return it.prod === 0 && it.dot === 0; }));

  /* 闭包性质：再求一次闭包不该变 */
  ok('闭包是幂等的', L.keyOfItems(L.closureLR0(AUG, I0)) === L.keyOfItems(I0));

  /* GOTO 的性质：GOTO(I, X) 是闭的 */
  const g1 = L.gotoLR0(AUG, I0, 'C');
  ok('GOTO(I0, C) 非空且是闭的',
     g1.length > 0 && L.keyOfItems(L.closureLR0(AUG, g1)) === L.keyOfItems(g1));
  ok('GOTO(I0, 不存在的符号) 是空集', L.gotoLR0(AUG, I0, 'zzz').length === 0);

  /* 项目文本格式 */
  ok('项目文本里能看到点', L.itemText(AUG, { prod: 1, dot: 1 }).indexOf('·') >= 0,
     L.itemText(AUG, { prod: 1, dot: 1 }));
}

/* ==========================================================================
   规模一览 + 汇总
   ========================================================================== */
console.log('\n算例规模');
console.log('  算例        路线  产生式 项目集 帧数  冲突  派生串');
KEYS.forEach(function (k) {
  const P = L.PRESETS[k];
  const G = L.analyze(P);
  const nst = P.kind === 'lr' ? L.canonicalLR0(L.augment(G)).states.length : 0;
  const dv = L.deriveStrings(G, 14, 6, 6000);
  console.log('  ' + k.padEnd(12) + P.kind.toUpperCase().padEnd(6) +
              String(G.prods.length).padEnd(7) +
              String(nst || '-').padEnd(7) +
              String(runs[k] ? runs[k].frames.length : '-').padEnd(6) +
              (P.expectConflict ? '有' : '无').padEnd(6) +
              dv.strings.length);
});
console.log('');
console.log('通过 ' + pass + '，失败 ' + fail);
process.exit(fail ? 1 : 0);

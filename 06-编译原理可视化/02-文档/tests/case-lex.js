/**
 * 案例一：词法分析引擎（lex.js）验证
 * ============================================================================
 * 用法： node case-lex.js
 * 依赖： 无第三方库；被验对象是 ../../01-源码/js/algorithms/lex.js
 * 路径： 全部相对本文件（__dirname），把这个文件夹拷到任何位置都能跑。
 * ----------------------------------------------------------------------------
 * 重点在「独立判据」：DFA 接受哪些串，不拿 DFA 自己的结果去验证，
 * 而是另写一条完全不同的判据（endsWith / 正则 / 直接枚举）来对照。
 * 同一套逻辑自己验自己，只能证明它没崩，证明不了它是对的。
 * ============================================================================
 */
'use strict';

/* 路径一律相对本文件算 —— 脚本跟着项目走，拷到哪儿都能跑 */
const nodePath = require('path');
const PROJ_DIR = nodePath.resolve(__dirname, '../..');
const ALGO_DIR = nodePath.join(PROJ_DIR, '01-源码/js/algorithms');

const vm = require('vm');
const fs = require('fs');

const SRC = ALGO_DIR + '/lex.js';
const root = {};
const ctx = vm.createContext({ window: root, console: console });
vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
const L = root.LexEngine;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) pass++;
  else { fail++; console.log('  \u2717 ' + name + (extra ? '   \u2014\u2014 ' + extra : '')); }
}
function section(t) { console.log('\n' + t); }

const KEYS = Object.keys(L.PRESETS);

/* ==========================================================================
   ① 每个算例跑通，且每一帧的不变量都过
   ========================================================================== */
section('① 逐帧不变量（跳过的不算，只算真正检查过的）');
const runs = {};
KEYS.forEach(function (k) {
  let r;
  try { r = L.run(k); } catch (e) {
    fail++; console.log('  \u2717 ' + k + ' 跑不起来：' + e.message); return;
  }
  runs[k] = r;

  const bad = [];
  r.frames.forEach(function (f) {
    (f.inv || []).forEach(function (row) {
      if (!row.skip && !row.ok) bad.push('帧' + f.i + '/' + f.phase + ' ' + row.name + '：' + row.msg);
    });
  });
  ok(k + ' 全部 ' + r.frames.length + ' 帧的不变量通过', bad.length === 0, bad.slice(0, 3).join(' ｜ '));

  ok(k + ' 每帧都带自检结果', r.frames.every(function (f) { return f.inv && f.inv.length >= 1; }));

  const ORDER = ['regex', 'nfa', 'subset', 'minimize', 'scan', 'verify'];
  let last = -1, mono = true;
  r.frames.forEach(function (f) {
    const i = ORDER.indexOf(f.phase);
    if (i < last) mono = false;
    if (i > last) last = i;
  });
  ok(k + ' 阶段顺序单调、不回退', mono);

  ok(k + ' 帧数在 15~120 之间', r.frames.length >= 15 && r.frames.length <= 120, '实际 ' + r.frames.length);
});

/* ==========================================================================
   ② 独立判据：DFA 的接受性与另一条完全不同的判据逐串对照
   ========================================================================== */
section('② 独立判据对照（不拿 DFA 的结果验 DFA）');

function oracle(key, pred, maxLen) {
  const P = L.PRESETS[key];
  const alpha = L.makeAlphabet(P.alpha);
  const ast = L.parseRegex(P.re, alpha);
  const nfa = L.buildNfa(ast, alpha);
  const sc = L.subsetConstruct(nfa, alpha);
  const mm = L.minimizeDfa(sc.dfa, alpha);
  const raw = L.completeDfa(sc.dfa, alpha);
  const min = L.completeDfa(mm.minDfa, alpha);

  let tested = 0, badRaw = 0, badMin = 0;
  const rep = alpha.map(function (a) { return a.chars[0]; });
  const buf = [];
  (function rec() {
    const w = buf.map(function (i) { return rep[i]; }).join('');
    const want = pred(w);
    const gotRaw = raw.acc[L.runOn(raw, buf)] !== '\u2205';
    const gotMin = min.acc[L.runOn(min, buf)] !== '\u2205';
    tested++;
    if (gotRaw !== want) badRaw++;
    if (gotMin !== want) badMin++;
    if (buf.length >= maxLen) return;
    for (let i = 0; i < alpha.length; i++) { buf.push(i); rec(); buf.pop(); }
  })();

  ok(key + ' 子集构造后的 DFA 与独立判据一致（' + tested + ' 个串）', badRaw === 0, badRaw + ' 个不一致');
  ok(key + ' 最小化后的 DFA 与独立判据一致', badMin === 0, badMin + ' 个不一致');
}

oracle('reBasic', function (w) { return w.length >= 3 && w.slice(-3) === 'abb'; }, 6);
oracle('reNum', function (w) { return /^[0-9]+(\.[0-9]+)?$/.test(w); }, 5);
oracle('reId', function (w) { return /^[A-Za-z_][A-Za-z_0-9]*$/.test(w); }, 5);
oracle('reEps', function (w) { return /^a*b*$/.test(w); }, 6);
oracle('reAlt', function (w) { return w === 'ab' || w === 'ba'; }, 5);

/* ==========================================================================
   ③ Thompson 状态数公式
   ========================================================================== */
section('③ Thompson 构造的状态数符合公式 2(n-c) - p（n 节点数，c 连接个数，p 正闭包个数）');
KEYS.forEach(function (k) {
  const P = L.PRESETS[k];
  if (P.kind !== 'dfa') return;
  const alpha = L.makeAlphabet(P.alpha);
  const ast = L.parseRegex(P.re, alpha);
  const n = L.countNodes(ast), c = L.countCat(ast), p = L.countPlus(ast);
  const want = 2 * (n - c) - p;
  const nfa = L.buildNfa(ast, alpha);
  ok(k + ' 状态数 = 2×(' + n + '-' + c + ') - ' + p + ' = ' + want, nfa.states.length === want,
     '实际 ' + nfa.states.length);
});

/* ==========================================================================
   ④ 分词结果（手工推演出来的期望值，不是照抄运行结果）
   ========================================================================== */
section('④ 分词结果对照手工推演');

function toks(key) {
  const r = runs[key];
  return r.result.tokens.map(function (t) { return t.type + ':' + JSON.stringify(t.text); });
}

const expOps = [
  '标识符:"a"', '空白:" "', '判等 ==:"=="', '空白:" "',
  '标识符:"b"', '空白:" "', '不等 !=:"!="', '空白:" "', '标识符:"c"'
];
ok('lexOps 切出 9 个 token 且顺序正确', JSON.stringify(toks('lexOps')) === JSON.stringify(expOps),
   JSON.stringify(toks('lexOps')));

const expKw = ['关键字 if:"if"', '空白:" "', '标识符:"ifx"', '空白:" "', '标识符:"i"'];
ok('lexKw：if 判成关键字、ifx 判成标识符', JSON.stringify(toks('lexKw')) === JSON.stringify(expKw),
   JSON.stringify(toks('lexKw')));

const expFull = [
  '关键字 if:"if"', '空白:" "', '标识符:"x"', '空白:" "', '赋值 =:"="', '空白:" "',
  '整数:"12"', '空白:" "', '关键字 then:"then"', '空白:" "', '标识符:"y"', '空白:" "',
  '赋值 =:"="', '空白:" "', '标识符:"y"', '空白:" "', '加号 +:"+"', '空白:" "',
  '标识符:"x"', '空白:" "', '乘号 *:"*"', '空白:" "', '整数:"2"', '空白:" "', '分号 ;:";"'
];
ok('lexFull 切出 25 个 token 且逐个正确', JSON.stringify(toks('lexFull')) === JSON.stringify(expFull),
   '实际 ' + JSON.stringify(toks('lexFull')));

/* 覆盖性：token 拼起来正好是源码 */
KEYS.forEach(function (k) {
  const r = runs[k];
  if (r.result.kind !== 'lexer') return;
  const s = (r.result.tokens || []).map(function (t) { return t.text; }).join('');
  ok(k + ' token 拼接后与源码逐字符相同', s === L.PRESETS[k].sample,
     JSON.stringify(s) + ' vs ' + JSON.stringify(L.PRESETS[k].sample));
});

/* ==========================================================================
   ⑤ 最长匹配与优先级：两条最容易写错的规则
   ========================================================================== */
section('⑤ 最长匹配 / 优先级');

(function () {
  const P = L.PRESETS.lexOps;
  const alpha = L.makeAlphabet(P.alpha);
  const nfa = L.buildMultiNfa(P.patterns, alpha);
  const sc = L.subsetConstruct(nfa, alpha);
  const mm = L.minimizeDfa(sc.dfa, alpha);

  const t = L.tokenize(mm.minDfa, alpha, '==');
  ok('== 是一个 token、不是两个 =', t.tokens.length === 1 && t.tokens[0].type === '判等 ==',
     JSON.stringify(t.tokens));
  ok('切 == 时确实「先走到底再回退」（切到第 2 个字符）', t.tokens[0].to === 2,
     '实际切到 ' + t.tokens[0].to);

  const t2 = L.tokenize(mm.minDfa, alpha, '=');
  ok('单个 = 仍然是赋值', t2.tokens.length === 1 && t2.tokens[0].type === '赋值 =');

  const t3 = L.tokenize(mm.minDfa, alpha, '!=');
  ok('!= 是一个 token', t3.tokens.length === 1 && t3.tokens[0].type === '不等 !=');

  const t4 = L.tokenize(mm.minDfa, alpha, '!');
  ok('单个 ! 是取非', t4.tokens.length === 1 && t4.tokens[0].type === '取非 !');
})();

(function () {
  /* 优先级只在「同一个串同时被多个模式接受」时才起作用。
     lexOps 里的 = 与 == 长度不同，撞不上；真正会撞车的是关键字与标识符。 */
  ['lexKw', 'lexFull'].forEach(function (key) {
    const P = L.PRESETS[key];
    const alpha = L.makeAlphabet(P.alpha);
    const sc = L.subsetConstruct(L.buildMultiNfa(P.patterns, alpha), alpha);
    const multi = sc.dfa.states.filter(function (s) { return s.accepts.length > 1; });
    ok(key + ' 存在同时被多个模式接受的状态（优先级才有用武之地）', multi.length > 0,
       '这类状态有 ' + multi.length + ' 个');
    ok(key + ' 这类状态里优先级高的排在最前',
       multi.every(function (s) {
         return s.accepts[0].prio <= s.accepts[s.accepts.length - 1].prio;
       }),
       JSON.stringify(multi.slice(0, 3).map(function (s) {
         return s.accepts.map(function (a) { return a.token + '(' + a.prio + ')'; });
       })));
  });

  /* 关键字确实压过了标识符 */
  const P = L.PRESETS.lexKw;
  const alpha = L.makeAlphabet(P.alpha);
  const sc = L.subsetConstruct(L.buildMultiNfa(P.patterns, alpha), alpha);
  const mm = L.minimizeDfa(sc.dfa, alpha);
  const r = L.tokenize(mm.minDfa, alpha, 'if ifx i');
  ok('关键字优先级生效：if 判成关键字、ifx 判成标识符',
     r.tokens.length === 5 &&
     r.tokens[0].type === '关键字 if' && r.tokens[0].text === 'if' &&
     r.tokens[2].type === '标识符' && r.tokens[2].text === 'ifx',
     JSON.stringify(r.tokens.map(function (t) { return t.type + ':' + t.text; })));
})();

/* ==========================================================================
   ⑥ ε 闭包的性质
   ========================================================================== */
section('⑥ ε 闭包的性质');
(function () {
  const P = L.PRESETS.reEps;
  const alpha = L.makeAlphabet(P.alpha);
  const nfa = L.buildNfa(L.parseRegex(P.re, alpha), alpha);

  /* 自反性：每个状态都在自己的闭包里 */
  let refl = true;
  nfa.states.forEach(function (s) {
    const c = L.epsClosure(nfa.states, [s.id]);
    if (c.indexOf(s.id) < 0) refl = false;
  });
  ok('ε 闭包是自反的（每个状态都在自己的闭包里）', refl);

  /* 幂等性：取两次等于取一次 */
  let idem = true;
  nfa.states.forEach(function (s) {
    const once = L.epsClosure(nfa.states, [s.id]);
    const twice = L.epsClosure(nfa.states, once);
    if (JSON.stringify(once) !== JSON.stringify(twice)) idem = false;
  });
  ok('ε 闭包是幂等的', idem);

  /* a*b* 的初态闭包里就含接受状态 —— 所以 ε 被接受 */
  const startSet = L.epsClosure(nfa.states, [nfa.start]);
  ok('a*b* 的初态闭包含接受状态（ε 属于该语言）',
     startSet.indexOf(nfa.accepts[0].state) >= 0, JSON.stringify(startSet));
})();

/* ==========================================================================
   ⑦ 最小化：状态数确实变少，且「最小性」有独立证据
   ========================================================================== */
section('⑦ 最小化');
KEYS.forEach(function (k) {
  const r = runs[k].result;
  ok(k + ' 最小化后状态数 ≤ 原 DFA', r.minStates <= r.dfaStates,
     r.dfaStates + ' → ' + r.minStates);
  ok(k + ' 验证帧双绿（语言等价 + 无可合并状态对）',
     r.verify.bad === 0 && r.verify.pairsLeft === 0,
     'bad=' + r.verify.bad + ' pairsLeft=' + r.verify.pairsLeft);
});

{
  /* 有算例必须真的“变小”，否则最小化这段代码等于没跑 */
  const shrunk = KEYS.filter(function (k) { return runs[k].result.minStates < runs[k].result.dfaStates; });
  ok('至少有一半算例的体积真的变小了', shrunk.length >= Math.ceil(KEYS.length / 2),
     '变小的：' + shrunk.join('、'));
}

/* ==========================================================================
   ⑧ 可复现：同样的输入跑两遍，帧序列必须逐字节相同
   ========================================================================== */
section('⑧ 可复现性');
KEYS.forEach(function (k) {
  const a = JSON.stringify(L.run(k).frames);
  const b = JSON.stringify(L.run(k).frames);
  ok(k + ' 两次运行帧序列完全一致', a === b);
});

/* ==========================================================================
   ⑨ 语法树
   ========================================================================== */
section('⑨ 正则解析');
(function () {
  const alpha = L.makeAlphabet([{ id: 'a', label: 'a', chars: 'a' }, { id: 'b', label: 'b', chars: 'b' }]);
  /* 优先级：ab|a 必须是 (ab)|a */
  const ast = L.parseRegex('ab|a', alpha);
  ok('| 的优先级低于连接：ab|a 解析成 (ab)|a', ast.t === 'alt' && ast.a.t === 'cat',
     JSON.stringify(ast.t) + '/' + ast.a.t);

  /* 括号能改变结合方式 */
  const ast2 = L.parseRegex('a(b|a)', alpha);
  ok('括号生效：a(b|a) 解析成 a 与 (b|a) 的连接', ast2.t === 'cat' && ast2.b.t === 'alt');

  /* 闭包作用于紧邻的原子 */
  const ast3 = L.parseRegex('ab*', alpha);
  ok('闭包只作用于紧邻原子：ab* = a(b*)', ast3.t === 'cat' && ast3.b.t === 'star');

  /* 非法输入必须报错，而不是悄悄给个空结果 */
  let threw = false;
  try { L.parseRegex('(a', alpha); } catch (e) { threw = true; }
  ok('括号不配对会明确报错', threw);

  threw = false;
  try { L.parseRegex('a*', alpha); threw = false; } catch (e) { threw = true; }
  ok('合法表达式不会误报错', !threw);

  /* 字母表没有的字符要报错 */
  threw = false;
  try { L.parseRegex('z', alpha); } catch (e) { threw = true; }
  ok('用到字母表外的字符会报错', threw);
})();

/* ==========================================================================
   汇总
   ========================================================================== */
console.log('');
console.log('通过 ' + pass + '，失败 ' + fail);
process.exit(fail ? 1 : 0);

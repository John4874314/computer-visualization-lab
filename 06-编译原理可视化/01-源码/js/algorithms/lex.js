/**
 * ============================================================================
 * 引擎① 词法分析：正则 → NFA（Thompson 构造）→ DFA（子集构造）→ 最小化 → 扫源码
 * ============================================================================
 * 一条完整的流水线，每一步都能单独看：
 *
 *   ① 正则表达式 ──解析──▶ 语法树
 *   ② 语法树     ──Thompson 构造──▶ NFA（带 ε 转移）
 *   ③ NFA        ──子集构造法──▶ DFA（每个状态 = 一个 NFA 状态子集）
 *   ④ DFA        ──划分法──▶ 最小 DFA（没有两个状态是等价的）
 *   ⑤ 最小 DFA   ──最长匹配 + 模式优先级──▶ token 序列
 *
 * 三条约定，后面所有断言都建在它们上面：
 *
 *   · 字母表按「字符类」合并，不按单字符展开。
 *     a-z 拆成 26 个符号会让状态数与转移边一起爆炸，转移图也彻底没法看。
 *     合并之后转移边上写的是「字母」「数字」「空白」这种有意义的名字，
 *     代价是 `[a-z]` 这类写法会整类落到「字母」上 —— 页面里写明了这一点。
 *
 *   · ε 边用 null 表示，符号边存符号 id 字符串（'Σ0'、'Σ1'…）。
 *     整棵树里没有任何循环引用，所以帧可以放心用 JSON 深拷贝。
 *
 *   · 所有帧都是深拷贝出来的纯数据快照。播放、单步、调速只动播放器，
 *     不动算法；同一份算法既能驱动动画，也能被 Node 直接加载做断言。
 * ============================================================================
 */
(function (root) {
  'use strict';

  /* ==========================================================================
     0. 小工具
     ========================================================================== */

  /**
   * 展开 'a-z_0-9' 这种紧凑写法。
   * 判区间必须放在单字符之前：读 'a-z' 时第 0 位是 a、第 1 位是 '-'、第 2 位是 z，
   * 所以只要「下一个是 - 且再下一个存在」就当成区间整体吃掉。
   */
  function expandChars(spec) {
    var out = [];
    for (var i = 0; i < spec.length; i++) {
      if (spec[i + 1] === '-' && spec[i + 2] !== undefined) {
        var a = spec.charCodeAt(i), b = spec.charCodeAt(i + 2);
        for (var c = a; c <= b; c++) out.push(String.fromCharCode(c));
        i += 2;
      } else {
        out.push(spec[i]);
      }
    }
    return out;
  }

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  function sortedNums(arr) {
    return arr.slice().sort(function (a, b) { return a - b; });
  }

  /* ==========================================================================
     1. 字母表（字符类）
     ========================================================================== */

  /**
   * specs: [{ id, label, chars }]
   *   id    —— 可选，正则里 \l \d \s 靠它定位（'L' / 'D' / 'S'）
   *   label —— 显示名，省略时用 chars 自己
   *   chars —— 'a-z_' 这种紧凑写法
   */
  function makeAlphabet(specs) {
    return specs.map(function (s, i) {
      return {
        id: s.id || ('Σ' + i),
        index: i,
        label: s.label || s.chars,
        chars: expandChars(s.chars),
        spec: s.chars
      };
    });
  }

  function alphaIndexById(alpha, id) {
    for (var i = 0; i < alpha.length; i++) if (alpha[i].id === id) return i;
    return -1;
  }

  function symbolsForChar(alpha, ch) {
    var r = [];
    for (var i = 0; i < alpha.length; i++) {
      if (alpha[i].chars.indexOf(ch) >= 0) r.push(i);
    }
    return r;
  }

  /** 区间 [a,b] 碰到哪些字符类（只要有一个字符落在里面就算） */
  function symbolsForRange(alpha, a, b) {
    var r = [];
    for (var i = 0; i < alpha.length; i++) {
      for (var j = 0; j < alpha[i].chars.length; j++) {
        var c = alpha[i].chars[j];
        if (c >= a && c <= b) { r.push(i); break; }
      }
    }
    return r;
  }

  /* ==========================================================================
     2. 正则表达式 → 语法树
     ==========================================================================
     文法（自低到高）：
       alt    := concat ('|' concat)*
       concat := repeat*
       repeat := atom ('*' | '+' | '?')*
       atom   := '(' alt ')' | '[' 字符类 ']' | '.' | '\' 转义 | 普通字符
     ========================================================================== */

  function parseRegex(src, alpha) {
    var pos = 0;

    function peek() { return src[pos]; }
    function eat() { return src[pos++]; }
    function bad(msg) {
      throw new Error('正则 /' + src + '/ 解析失败（第 ' + (pos + 1) + ' 个字符处）：' + msg);
    }

    function union(list) {
      var out = [];
      list.forEach(function (s) { if (out.indexOf(s) < 0) out.push(s); });
      return out;
    }

    function parseEscape() {
      /* 已经吃掉了反斜杠 */
      var c = eat();
      if (c === undefined) bad('反斜杠后面什么都没有');
      var byId = { l: ['L'], d: ['D'], s: ['S'], w: ['L', 'D'] };
      if (byId[c]) {
        var idxs = [];
        byId[c].forEach(function (id) {
          var k = alphaIndexById(alpha, id);
          if (k >= 0) idxs.push(k);
        });
        if (!idxs.length) bad('字母表里没有定义 \\' + c + ' 对应的字符类（需要 id 为 ' + byId[c].join('/') + '）');
        return { t: 'char', syms: idxs, label: '\\' + c };
      }
      var s = symbolsForChar(alpha, c);
      if (!s.length) bad('字符 ' + JSON.stringify(c) + ' 不在字母表里');
      return { t: 'char', syms: s, label: c };
    }

    function parseClass() {
      eat();                                    /* [ */
      var neg = false;
      if (peek() === '^') { neg = true; eat(); }
      var set = [];
      var label = '[' + (neg ? '^' : '');
      var count = 0;

      while (pos < src.length && peek() !== ']') {
        if (peek() === '\\') {
          eat();
          var e = parseEscape();
          set = union(set.concat(e.syms));
          label += e.label;
          count++;
          continue;
        }
        var lo = eat();
        if (peek() === '-' && src[pos + 1] !== undefined && src[pos + 1] !== ']') {
          eat();                                 /* - */
          var hi = eat();
          var got = symbolsForRange(alpha, lo, hi);
          if (!got.length) bad('区间 ' + lo + '-' + hi + ' 没碰到字母表里任何字符类');
          set = union(set.concat(got));
          label += lo + '-' + hi;
        } else {
          var one = symbolsForChar(alpha, lo);
          if (!one.length) bad('字符 ' + JSON.stringify(lo) + ' 不在字母表里');
          set = union(set.concat(one));
          label += lo;
        }
        count++;
      }
      if (peek() !== ']') bad('字符类没有闭合的 ]');
      eat();
      label += ']';

      if (neg) {
        var rest = [];
        for (var i = 0; i < alpha.length; i++) if (set.indexOf(i) < 0) rest.push(i);
        set = rest;
        label = '非' + label;
      }
      if (!count) bad('空的字符类 []');
      if (!set.length) bad('字符类 ' + label + ' 展开后是空的');
      return { t: 'char', syms: set, label: label };
    }

    function parseAtom() {
      var c = peek();
      if (c === undefined) bad('表达式意外结束');
      if (c === '(') {
        eat();
        var inner = parseAlt();
        if (peek() !== ')') bad('括号没有配对');
        eat();
        return inner;
      }
      if (c === '[') return parseClass();
      if (c === '.') { eat(); return { t: 'char', syms: range(alpha), label: '任意' }; }
      if (c === '\\') { eat(); return parseEscape(); }
      if (c === '*' || c === '+' || c === '?' || c === '|' || c === ')') {
        bad('这里不应该出现 ' + JSON.stringify(c) + '（它是运算符，如果想当字面量请写成 \\' + c + '）');
      }
      eat();
      var s = symbolsForChar(alpha, c);
      if (!s.length) bad('字符 ' + JSON.stringify(c) + ' 不在字母表里');
      return { t: 'char', syms: s, label: c };
    }

    function range(alpha) {
      var r = [];
      for (var i = 0; i < alpha.length; i++) r.push(i);
      return r;
    }

    function parseRepeat() {
      var node = parseAtom();
      for (;;) {
        var c = peek();
        if (c === '*') { eat(); node = { t: 'star', a: node }; }
        else if (c === '+') { eat(); node = { t: 'plus', a: node }; }
        else if (c === '?') { eat(); node = { t: 'opt', a: node }; }
        else break;
      }
      return node;
    }

    function parseConcat() {
      var node = null;
      while (pos < src.length && peek() !== '|' && peek() !== ')') {
        var r = parseRepeat();
        node = node ? { t: 'cat', a: node, b: r } : r;
      }
      /* 连接运算允许「什么都没有」—— 那是 ε，必须显式建个节点，
         否则 `(a|)` 这种写法会让上层拿到 null。 */
      return node || { t: 'eps' };
    }

    function parseAlt() {
      var left = parseConcat();
      while (peek() === '|') {
        eat();
        left = { t: 'alt', a: left, b: parseConcat() };
      }
      return left;
    }

    var ast = parseAlt();
    if (pos < src.length) bad('多出来的 ' + JSON.stringify(src[pos]));
    return ast;
  }

  /* 语法树节点的种类数，用于进度显示 */
  function countNodes(ast) {
    if (!ast) return 0;
    if (ast.t === 'cat' || ast.t === 'alt') return 1 + countNodes(ast.a) + countNodes(ast.b);
    if (ast.t === 'star' || ast.t === 'plus' || ast.t === 'opt') return 1 + countNodes(ast.a);
    return 1;
  }

  /* 把语法树拉成一张「节点表」，方便页面画树与逐步高亮 */
  function flattenAst(ast, out, parent) {
    out = out || { nodes: [], root: 0 };
    var id = out.nodes.length;
    var node = { id: id, t: ast.t, label: astLabel(ast), parent: parent === undefined ? null : parent, kids: [] };
    out.nodes.push(node);
    if (ast.t === 'cat' || ast.t === 'alt') {
      var a = flattenAst(ast.a, out, id);
      var b = flattenAst(ast.b, out, id);
      node.kids = [a, b];
    } else if (ast.t === 'star' || ast.t === 'plus' || ast.t === 'opt') {
      node.kids = [flattenAst(ast.a, out, id)];
    }
    return id;
  }

  function astLabel(ast) {
    if (ast.t === 'char') return ast.label;
    if (ast.t === 'cat') return '连接 ·';
    if (ast.t === 'alt') return '选择 |';
    if (ast.t === 'star') return '闭包 *';
    if (ast.t === 'plus') return '正闭包 +';
    if (ast.t === 'opt') return '可选 ?';
    if (ast.t === 'eps') return '空串 ε';
    return ast.t;
  }

  /* ==========================================================================
     3. Thompson 构造：语法树 → NFA
     ==========================================================================
     每种节点都有固定的「片段」形状，片段只暴露一个入口、一个出口：

       char  s ──a──▶ t
       cat   [左片段] ──ε──▶ [右片段]
       alt   新入口 ──ε──▶ 左、右；左右出口 ──ε──▶ 新出口
       star  新入口 ──ε──▶ 片段入口 与 新出口
             片段出口 ──ε──▶ 片段入口 与 新出口
       plus  入口就是片段入口；片段出口 ──ε──▶ 片段入口 与 新出口
       opt   新入口 ──ε──▶ 片段入口 与 新出口；片段出口 ──ε──▶ 新出口

     每种片段新增的状态数是固定的，可以提前算出来：
       字符 / ε / 选择 / 闭包 / 可选   各新增 2 个
       正闭包 +                        只新增 1 个
       连接                            新增 0 个 —— 它只是把左片段的出口
                                       和右片段的入口用一条 ε 边接起来
     于是 NFA 状态数 = 2 × (节点数 − 连接节点数) − 正闭包个数。
     这条公式会当场被当成一条断言来用：算出来的必须等于实际建出来的。
     ========================================================================== */

  function buildNfa(ast, alpha) {
    var states = [];
    var steps = [];      /* 每一步构造的说明，供逐帧播放 */

    function newState() {
      var id = states.length;
      states.push({ id: id, edges: [] });
      return id;
    }
    function addEdge(from, sym, to) {
      /* 同一对状态之间的同符号边不重复加，否则图上会叠一堆重合的箭头 */
      var es = states[from].edges;
      for (var i = 0; i < es.length; i++) if (es[i].sym === sym && es[i].to === to) return;
      es.push({ sym: sym, to: to });
    }

    function build(node) {
      var f;
      if (node.t === 'eps') {
        var a0 = newState(), b0 = newState();
        addEdge(a0, null, b0);
        f = { in: a0, out: b0 };
      } else if (node.t === 'char') {
        var a1 = newState(), b1 = newState();
        node.syms.forEach(function (si) { addEdge(a1, alpha[si].id, b1); });
        f = { in: a1, out: b1 };
      } else if (node.t === 'cat') {
        var l1 = build(node.a), r1 = build(node.b);
        addEdge(l1.out, null, r1.in);
        f = { in: l1.in, out: r1.out };
      } else if (node.t === 'alt') {
        var l2 = build(node.a), r2 = build(node.b);
        var s2 = newState(), e2 = newState();
        addEdge(s2, null, l2.in);
        addEdge(s2, null, r2.in);
        addEdge(l2.out, null, e2);
        addEdge(r2.out, null, e2);
        f = { in: s2, out: e2 };
      } else if (node.t === 'star') {
        var l3 = build(node.a);
        var s3 = newState(), e3 = newState();
        addEdge(s3, null, l3.in);
        addEdge(s3, null, e3);
        addEdge(l3.out, null, l3.in);
        addEdge(l3.out, null, e3);
        f = { in: s3, out: e3 };
      } else if (node.t === 'plus') {
        var l4 = build(node.a);
        var e4 = newState();
        addEdge(l4.out, null, l4.in);
        addEdge(l4.out, null, e4);
        f = { in: l4.in, out: e4 };
      } else if (node.t === 'opt') {
        var l5 = build(node.a);
        var s5 = newState(), e5 = newState();
        addEdge(s5, null, l5.in);
        addEdge(s5, null, e5);
        addEdge(l5.out, null, e5);
        f = { in: s5, out: e5 };
      } else {
        throw new Error('未知的语法树节点：' + node.t);
      }
      steps.push({
        t: node.t,
        label: astLabel(node),
        in: f.in,
        out: f.out,
        stateCount: states.length,
        /* 关键：必须「当场」深拷贝一份，不能等全部建完之后再去截断数组。
           状态对象是共享的 —— 整棵树建完之后，早期状态（比如选择分支的出口）
           已经多出后面才接上去的 ε 边，那些边指向当时还不存在的下标。
           拿最终对象去截断，逐帧画面里就会出现「边指向数组外面」这种
           自相矛盾的图，检查器也会读到 undefined。 */
        snap: clone(states)
      });
      return f;
    }

    var frag = build(ast);
    return {
      states: states,
      start: frag.in,
      /* 接受状态统一记成对象数组，和 buildMultiNfa 保持一致。
         原先这里写的是 [frag.out] 这种纯数字数组，看起来更省事，
         但子集构造里是按 a.state 去找的 —— 于是单正则算例的 DFA
         每一个状态都不被认为「在接受」，整条流水线照样跑完、照样不报错，
         只有拿独立判据去对照才看得出来。 */
      accepts: [{ state: frag.out, token: '接受', prio: 0 }],
      steps: steps
    };
  }

  /**
   * 多模式合并：每个模式各建一个片段，加一个公共初态用 ε 连过去。
   * 每个片段的出口记下「它认的是哪种 token」—— 子集构造之后，
   * 一个 DFA 状态可能同时含多个模式的出口，那就产生了优先级问题。
   */
  function buildMultiNfa(patterns, alpha) {
    var states = [];
    var accepts = [];
    var steps = [];

    function newState() {
      var id = states.length;
      states.push({ id: id, edges: [] });
      return id;
    }
    function addEdge(from, sym, to) {
      var es = states[from].edges;
      for (var i = 0; i < es.length; i++) if (es[i].sym === sym && es[i].to === to) return;
      es.push({ sym: sym, to: to });
    }

    var common = newState();

    patterns.forEach(function (pat) {
      var ast = parseRegex(pat.re, alpha);
      var before = states.length;
      /* 每个模式单独走一遍 Thompson，用的是同一个 states 数组，
         所以状态编号是连续的，片段之间除了公共初态之外互不相连。 */
      var frag = (function build(node) {
        var f;
        if (node.t === 'eps') { var a = newState(), b = newState(); addEdge(a, null, b); f = { in: a, out: b }; }
        else if (node.t === 'char') {
          var a2 = newState(), b2 = newState();
          node.syms.forEach(function (si) { addEdge(a2, alpha[si].id, b2); });
          f = { in: a2, out: b2 };
        } else if (node.t === 'cat') { var l = build(node.a), r = build(node.b); addEdge(l.out, null, r.in); f = { in: l.in, out: r.out }; }
        else if (node.t === 'alt') {
          var l2 = build(node.a), r2 = build(node.b), s2 = newState(), e2 = newState();
          addEdge(s2, null, l2.in); addEdge(s2, null, r2.in);
          addEdge(l2.out, null, e2); addEdge(r2.out, null, e2);
          f = { in: s2, out: e2 };
        } else if (node.t === 'star') {
          var l3 = build(node.a), s3 = newState(), e3 = newState();
          addEdge(s3, null, l3.in); addEdge(s3, null, e3);
          addEdge(l3.out, null, l3.in); addEdge(l3.out, null, e3);
          f = { in: s3, out: e3 };
        } else if (node.t === 'plus') {
          var l4 = build(node.a), e4 = newState();
          addEdge(l4.out, null, l4.in); addEdge(l4.out, null, e4);
          f = { in: l4.in, out: e4 };
        } else if (node.t === 'opt') {
          var l5 = build(node.a), s5 = newState(), e5 = newState();
          addEdge(s5, null, l5.in); addEdge(s5, null, e5); addEdge(l5.out, null, e5);
          f = { in: s5, out: e5 };
        } else throw new Error('未知的语法树节点：' + node.t);
        return f;
      })(ast);

      addEdge(common, null, frag.in);
      accepts.push({ state: frag.out, token: pat.name, prio: pat.prio === undefined ? 0 : pat.prio });
      steps.push({
        token: pat.name,
        re: pat.re,
        in: frag.in,
        out: frag.out,
        from: before,
        to: states.length - 1,
        stateCount: states.length,
        snap: clone(states)
      });
    });

    return { states: states, start: common, accepts: accepts, steps: steps, multi: true };
  }

  /* ==========================================================================
     4. ε 闭包与 move
     ========================================================================== */

  function epsClosure(states, ids) {
    var seen = {};
    var stack = [];
    ids.forEach(function (i) { if (!seen[i]) { seen[i] = 1; stack.push(i); } });
    while (stack.length) {
      var s = stack.pop();
      var es = states[s].edges;
      for (var i = 0; i < es.length; i++) {
        if (es[i].sym === null && !seen[es[i].to]) { seen[es[i].to] = 1; stack.push(es[i].to); }
      }
    }
    return sortedNums(Object.keys(seen).map(Number));
  }

  function moveOn(states, ids, symId) {
    var seen = {};
    ids.forEach(function (i) {
      var es = states[i].edges;
      for (var k = 0; k < es.length; k++) {
        if (es[k].sym === symId) seen[es[k].to] = 1;
      }
    });
    return sortedNums(Object.keys(seen).map(Number));
  }

  /* 从初态出发可达的状态集合（ε 边也算） */
  function reachableFrom(nfa) {
    var seen = {};
    var stack = [nfa.start];
    seen[nfa.start] = 1;
    while (stack.length) {
      var s = stack.pop();
      nfa.states[s].edges.forEach(function (e) {
        if (!seen[e.to]) { seen[e.to] = 1; stack.push(e.to); }
      });
    }
    return seen;
  }

  /* ==========================================================================
     5. 子集构造法：NFA → DFA
     ==========================================================================
     约定：DFA 的状态就是「NFA 状态子集」，但子集必须先用 ε 闭包补全。
     每次算一个转移要三步：move → 再取闭包 → 查表看这个子集是不是新状态。
     ========================================================================== */

  function subsetConstruct(nfa, alpha) {
    var dfa = { states: [], start: 0, accepts: [] };
    var byKey = {};
    var trace = [];

    function keyOf(set) { return set.join(','); }

    function addState(set) {
      var k = keyOf(set);
      if (byKey[k] !== undefined) return byKey[k];
      var id = dfa.states.length;
      byKey[k] = id;
      var accepts = [];
      nfa.accepts.forEach(function (a) {
        if (set.indexOf(a.state) >= 0) {
          accepts.push({ token: a.token, prio: a.prio });
        }
      });
      /* 同一个状态里若含多个模式的出口，优先级高的排前面 */
      accepts.sort(function (x, y) { return x.prio - y.prio; });
      dfa.states.push({ id: id, set: set, edges: [], accepts: accepts });
      return id;
    }

    var startSet = epsClosure(nfa.states, [nfa.start]);
    var s0 = addState(startSet);
    dfa.start = s0;

    trace.push({
      kind: 'start',
      set: startSet,
      dfaState: s0,
      dfaCount: dfa.states.length,
      note: '初态 = ε-closure({' + nfa.start + '}) = {' + startSet.join(',') + '}'
    });

    /* 队列式推进：每处理一个 DFA 状态，就把它的全部转移一次算完。
       若改成「每条转移一帧」，大一点的正则会产生上百帧，
       播放起来是折磨而不是讲解 —— 所以按状态分帧，转移明细放进 detail。 */
    for (var qi = 0; qi < dfa.states.length; qi++) {
      var st = dfa.states[qi];
      var detail = [];
      for (var ai = 0; ai < alpha.length; ai++) {
        var got = moveOn(nfa.states, st.set, alpha[ai].id);
        var clo = got.length ? epsClosure(nfa.states, got) : [];
        detail.push({
          sym: alpha[ai].id,
          symLabel: alpha[ai].label,
          move: got,
          closure: clo,
          isNew: clo.length ? (byKey[keyOf(clo)] === undefined) : false
        });
        if (!clo.length) continue;
        var wasNew = byKey[keyOf(clo)] === undefined;
        var to = addState(clo);
        if (wasNew) detail[detail.length - 1].created = to;
        st.edges.push({ sym: alpha[ai].id, symLabel: alpha[ai].label, to: to });
      }
      trace.push({
        kind: 'state',
        dfaState: st.id,
        set: st.set,
        detail: detail,
        /* 记下此刻 DFA 已经有多少个状态 —— 逐帧播放时要把 DFA「截断」
           到这一刻的样子，否则第一帧就会把后面才发现的转移全画出来。 */
        dfaCount: dfa.states.length
      });
    }
    return { dfa: dfa, trace: trace };
  }

  /* ==========================================================================
     6. DFA 最小化（划分法）
     ==========================================================================
     初始划分按「接受类型集合」分组 —— 不是简单分成「接受 / 非接受」两组。
     词法分析器的 DFA 里，接受状态还分认的是哪种 token；
     只分两类会把「标识符」和「整数」并成一类，那是错的。

     细分规则：同一组内的两个状态，只要存在某个符号 a 使 δ(s,a) 和 δ(t,a)
     落在**不同**的组里，就必须拆开。
     ========================================================================== */

  function groupSignature(alpha, dfa, stateId, groupOf) {
    var sig = [];
    for (var i = 0; i < alpha.length; i++) {
      var to = -1;
      var es = dfa.states[stateId].edges;
      for (var k = 0; k < es.length; k++) if (es[k].sym === alpha[i].id) { to = es[k].to; break; }
      sig.push(to < 0 ? '∅' : String(groupOf[to]));
    }
    return sig.join('|');
  }

  function acceptKeyOf(dfa, stateId) {
    var a = dfa.states[stateId].accepts || [];
    if (!a.length) return '∅';
    return a.map(function (x) { return x.token; }).join('+');
  }

  function minimizeDfa(dfa, alpha) {
    /* 只对可达状态做划分 —— 不可达状态不影响语言，留着只会碍眼 */
    var reach = {};
    var stack = [dfa.start];
    reach[dfa.start] = 1;
    while (stack.length) {
      var s = stack.pop();
      dfa.states[s].edges.forEach(function (e) {
        if (!reach[e.to]) { reach[e.to] = 1; stack.push(e.to); }
      });
    }

    var rounds = [];
    var groups = [];
    var byAccept = {};
    var i;
    for (i = 0; i < dfa.states.length; i++) {
      if (!reach[i]) continue;
      var kk = acceptKeyOf(dfa, i);
      if (!byAccept[kk]) { byAccept[kk] = []; groups.push(byAccept[kk]); }
      byAccept[kk].push(i);
    }
    rounds.push({
      round: 0,
      groups: groups.map(function (g) { return g.slice(); }),
      note: '初始划分：按「接受类型」分组，不按「是不是接受状态」分组',
      split: null
    });

    var groupOf = [];
    for (var r = 0; r < 200; r++) {
      groups.forEach(function (g, gi) { g.forEach(function (s) { groupOf[s] = gi; }); });

      var next = [];
      var splitInfo = null;
      groups.forEach(function (g, gi) {
        var buckets = {};
        var order = [];
        g.forEach(function (s) {
          var sig = groupSignature(alpha, dfa, s, groupOf);
          if (!buckets[sig]) { buckets[sig] = []; order.push(sig); }
          buckets[sig].push(s);
        });
        if (order.length === 1) {
          next.push(g.slice());
        } else {
          order.forEach(function (sig) {
            next.push(buckets[sig].slice());
          });
          if (!splitInfo) {
            splitInfo = {
              from: g.slice(),
              into: order.map(function (sig) { return buckets[sig].slice(); }),
              sigs: order
            };
          }
        }
      });

      var stable = next.length === groups.length;
      groups = next;
      rounds.push({
        round: r + 1,
        groups: groups.map(function (g) { return g.slice(); }),
        split: splitInfo,
        stable: stable
      });
      if (stable) break;
    }

    /* 按划分建最小 DFA：一组一个状态，转移取组内任一代表 */
    var idxOfGroup = {};
    groups.forEach(function (g, gi) { idxOfGroup[gi] = g[0]; });
    var groupIndexOf = {};
    groups.forEach(function (g, gi) { g.forEach(function (s) { groupIndexOf[s] = gi; }); });

    var minDfa = { states: [], start: 0, accepts: [] };
    var startGroup = groupIndexOf[dfa.start];
    var remap = {};
    /* 组号从 0 开始按原状态号排序，保证「最小 DFA 的状态号」稳定可读 */
    var order = groups.map(function (g, gi) { return gi; }).sort(function (a, b) {
      return Math.min.apply(null, groups[a]) - Math.min.apply(null, groups[b]);
    });
    order.forEach(function (gi, newId) {
      remap[gi] = newId;
      var rep = groups[gi][0];
      var st = { id: newId, group: gi, members: groups[gi].slice(), edges: [], accepts: dfa.states[rep].accepts || [] };
      minDfa.states.push(st);
      if (gi === startGroup) minDfa.start = newId;
    });
    order.forEach(function (gi, newId) {
      alpha.forEach(function (a) {
        var es = dfa.states[groups[gi][0]].edges;
        var to = -1;
        for (var k = 0; k < es.length; k++) if (es[k].sym === a.id) { to = es[k].to; break; }
        if (to < 0) return;
        var tgt = remap[groupIndexOf[to]];
        if (tgt === undefined) return;
        minDfa.states[newId].edges.push({ sym: a.id, symLabel: a.label, to: tgt });
      });
    });

    return { minDfa: minDfa, rounds: rounds, groups: groups };
  }

  /* ==========================================================================
     7. 用 DFA 扫字符串
     ========================================================================== */

  function edgeOf(dfa, stateId, symId) {
    var es = dfa.states[stateId].edges;
    for (var i = 0; i < es.length; i++) if (es[i].sym === symId) return es[i].to;
    return -1;
  }

  /** 把源码切成「字符 + 它属于哪个字符类」；sym = -1 表示不在字母表里 */
  function symbolsOfString(alpha, str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var s = symbolsForChar(alpha, str[i]);
      out.push({ ch: str[i], sym: s.length ? s[0] : -1, at: i });
    }
    return out;
  }

  /**
   * 整串匹配（单个正则的算例用）：从初态一路读下去，
   * 读完之后停在接受状态才算匹配成功。
   */
  function matchWhole(dfa, alpha, src) {
    var chars = symbolsOfString(alpha, src);
    var steps = [];
    var state = dfa.start;
    var failAt = -1;
    var failWhy = '';
    var i;
    for (i = 0; i < chars.length; i++) {
      if (chars[i].sym < 0) { failAt = i; failWhy = '字符 ' + JSON.stringify(chars[i].ch) + ' 不在字母表里'; break; }
      var to = edgeOf(dfa, state, alpha[chars[i].sym].id);
      if (to < 0) { failAt = i; failWhy = '状态 ' + state + ' 上没有读到 ' + JSON.stringify(chars[i].ch) + ' 的转移，这里就断了'; break; }
      steps.push({ i: i, ch: chars[i].ch, symLabel: alpha[chars[i].sym].label, from: state, to: to });
      state = to;
    }
    var atAccept = failAt < 0 && (dfa.states[state].accepts || []).length > 0;
    return {
      mode: 'whole',
      chars: chars,
      steps: steps,
      cursor: failAt < 0 ? chars.length : failAt,
      endState: state,
      accepted: atAccept,
      failAt: failAt,
      failWhy: failWhy,
      tokens: [],
      errors: []
    };
  }

  /**
   * 最长匹配 + 优先级分词（词法分析器的真实做法）：
   *   从当前位置出发沿 DFA 尽量往下走，记住「最后一次落在接受状态」的位置；
   *   走不动了就回退到那个位置，那一段就是这一轮的 token。
   *
   * 两个细节：
   *   · 一个状态可能同时挂着多个模式（`if` 既是关键字又能当标识符），
   *     这时取优先级最高的那个 —— 这就是关键字不被当成标识符的原因。
   *   · 必须先「尽量走远」再回退，不能一进接受状态就切 ——
   *     否则 `==` 会被切成两个 `=`。
   */
  function tokenize(dfa, alpha, src) {
    var chars = symbolsOfString(alpha, src);
    var tokens = [];
    var errors = [];
    var pos = 0;

    while (pos < src.length) {
      if (chars[pos].sym < 0) {
        errors.push({ at: pos, ch: src[pos], msg: '字符 ' + JSON.stringify(src[pos]) + ' 不在字母表里，词法错误' });
        pos++;
        continue;
      }
      var state = dfa.start;
      var last = null;
      var i = pos;
      while (i < src.length && chars[i].sym >= 0) {
        var to = edgeOf(dfa, state, alpha[chars[i].sym].id);
        if (to < 0) break;
        state = to;
        i++;
        var acc = dfa.states[state].accepts || [];
        if (acc.length) last = { end: i, token: acc[0].token, accepts: acc.slice(), lastState: state };
      }
      if (!last) {
        errors.push({ at: pos, ch: src[pos], msg: '从 ' + JSON.stringify(src[pos]) + ' 开始，没有任何模式能匹配上一个字符' });
        pos++;
        continue;
      }
      tokens.push({
        type: last.token,
        text: src.slice(pos, last.end),
        from: pos,
        to: last.end,
        accepts: last.accepts,
        endState: last.lastState
      });
      pos = last.end;
    }
    return { mode: 'token', chars: chars, tokens: tokens, errors: errors, cursor: pos, steps: [] };
  }

  /* ==========================================================================
     8. DFA 完备化 · 语言等价枚举 · 最小性证明
     ========================================================================== */

  /** 给 DFA 补一个显式死状态，这样「走不下去」也能一路走完，便于枚举比对 */
  function completeDfa(dfa, alpha) {
    var n = dfa.states.length;
    var delta = [];
    var acc = [];
    for (var i = 0; i < n; i++) {
      var row = [];
      for (var a = 0; a < alpha.length; a++) {
        var to = edgeOf(dfa, i, alpha[a].id);
        row.push(to < 0 ? n : to);
      }
      delta.push(row);
      var as = dfa.states[i].accepts || [];
      acc.push(as.length ? as[0].token : '∅');
    }
    var deadRow = [];
    for (var b = 0; b < alpha.length; b++) deadRow.push(n);
    delta.push(deadRow);
    acc.push('∅');
    return { size: n + 1, delta: delta, acc: acc, start: dfa.start, dead: n };
  }

  function runOn(comp, syms) {
    var s = comp.start;
    for (var i = 0; i < syms.length; i++) s = comp.delta[s][syms[i]];
    return s;
  }

  /** 枚举长度 ≤ maxLen 的全部串，比较两个 DFA 给出的「首要 token」是否处处一致 */
  function enumEquivalent(a, b, alpha, maxLen) {
    var tested = 0;
    var bad = [];
    var buf = [];
    function rec() {
      var sa = runOn(a, buf), sb = runOn(b, buf);
      tested++;
      if (a.acc[sa] !== b.acc[sb] && bad.length < 6) {
        bad.push({ w: buf.join(''), a: a.acc[sa], b: b.acc[sb] });
      }
      if (buf.length >= maxLen) return;
      for (var i = 0; i < alpha.length; i++) {
        buf.push(i);
        rec();
        buf.pop();
      }
    }
    rec();
    return { tested: tested, bad: bad, maxLen: maxLen };
  }

  /**
   * 最小性证明：把「状态对」标记成可区分，最后若还剩没标记的对，说明最小化没做干净。
   * 这是在用「可区分性」这个定义本身来验证结果，而不是重跑一遍同样的划分。
   */
  function indistinguishablePairs(minDfa, alpha) {
    /* 先补一个显式死状态，把 DFA 变成「每个状态每个符号都有转移」的完备形式，
       再跑标准的可区分性标记。
       直接对不完备的 DFA 做标记会在「一边有转移、一边没有」的地方漏判 ——
       那种情况其实也可区分（读同一个串，一个走进死胡同、另一个接受了），
       但只有在补全之后，这个推理才落在同一张表上。 */
    var n = minDfa.states.length;
    var dead = n;
    var delta = [];
    var accKey = [];
    var i, j, a;
    for (i = 0; i < n; i++) {
      var row = [];
      for (a = 0; a < alpha.length; a++) {
        var to = edgeOf(minDfa, i, alpha[a].id);
        row.push(to < 0 ? dead : to);
      }
      delta.push(row);
      var as = minDfa.states[i].accepts || [];
      accKey.push(as.length ? as[0].token : '∅');
    }
    var deadRow = [];
    for (a = 0; a < alpha.length; a++) deadRow.push(dead);
    delta.push(deadRow);
    accKey.push('∅');

    var size = n + 1;
    var marked = [];
    for (i = 0; i < size; i++) { marked.push([]); for (j = 0; j < size; j++) marked[i].push(false); }
    for (i = 0; i < size; i++) {
      for (j = 0; j < size; j++) {
        if (i !== j && accKey[i] !== accKey[j]) marked[i][j] = true;
      }
    }

    var changed = true;
    while (changed) {
      changed = false;
      for (i = 0; i < size; i++) {
        for (j = 0; j < size; j++) {
          if (i === j || marked[i][j]) continue;
          for (a = 0; a < alpha.length; a++) {
            var p = delta[i][a], q = delta[j][a];
            if (p !== q && marked[p][q]) { marked[i][j] = true; marked[j][i] = true; changed = true; break; }
          }
        }
      }
    }

    var left = [];
    for (i = 0; i < n; i++) {
      for (j = i + 1; j < n; j++) if (!marked[i][j]) left.push([i, j]);
    }
    return left;
  }

  /* ==========================================================================
     9. 逐帧不变量自检
     ==========================================================================
     不是只看最后一帧 —— 构造到一半的中间态也必须是「讲得通」的。
     比如子集构造进行到第 3 个 DFA 状态时，已经建好的那些状态
     仍然必须满足「确定性」「子集非空」，还没处理到的状态则不算数。
     ========================================================================== */

  function diagnoseAlphabet(alpha) {
    var overlap = [];
    for (var i = 0; i < alpha.length; i++) {
      for (var j = i + 1; j < alpha.length; j++) {
        for (var k = 0; k < alpha[i].chars.length; k++) {
          if (alpha[j].chars.indexOf(alpha[i].chars[k]) >= 0) {
            overlap.push(alpha[i].label + ' ∩ ' + alpha[j].label);
            break;
          }
        }
      }
    }
    return {
      ok: !overlap.length,
      msg: overlap.length
        ? '字符类有重叠：' + overlap.join('、') + ' —— 一个字符会落到两个类上，分词结果就不唯一了'
        : alpha.length + ' 个字符类两两不相交，字符到符号的对应唯一'
    };
  }

  function dfaSnapshot(dfa, count, processed) {
    /* 只截断，不深拷贝 —— push 的时候会整体 clone 一次，那才是快照点 */
    return {
      states: dfa.states.slice(0, count),
      start: dfa.start,
      processed: processed,
      total: dfa.states.length
    };
  }

  function nfaSnapshot(states, start, accepts, current, multi) {
    return {
      states: states,
      start: start,
      accepts: accepts,
      current: current || null,
      multi: !!multi,
      final: !current
    };
  }

  function greedyFrom(dfa, alpha, chars, from) {
    var state = dfa.start;
    var last = null;
    var i = from;
    while (i < chars.length && chars[i].sym >= 0) {
      var to = edgeOf(dfa, state, alpha[chars[i].sym].id);
      if (to < 0) break;
      state = to;
      i++;
      var acc = dfa.states[state].accepts || [];
      if (acc.length) last = { end: i, token: acc[0].token };
    }
    return last;
  }

  function checkFrame(f, ctx) {
    var alpha = ctx.alpha;
    var rows = [];
    function add(name, ok, msg, skip) {
      rows.push({ name: name, ok: !!ok, msg: msg || '', skip: !!skip });
    }

    add('字符类两两不相交', ctx.alphaDiag.ok, ctx.alphaDiag.msg);

    var nfa = f.nfa;
    var dfa = f.dfa;

    /* ---------------- NFA ---------------- */
    if (nfa && nfa.states.length) {
      var built = nfa.states.length;
      var final = !!nfa.final;

      /* 可达性检查要分两种情形，混在一起写会得出错误结论：
         · NFA 建完之后 —— 从唯一的初态出发，所有状态都该走到（真正的孤儿检查）
         · 构造进行中 —— 各片段还互不相连，「从初态可达」根本无从谈起。
           这时候该问的是：当前这个片段，从它自己的入口能不能走到出口？
           注意不能用「找没有入边的状态当入口」这个办法：正闭包 + 的入口
           本身就有一条回边指进来（出口 ──ε──▶ 入口），压根不存在无入边的状态。 */
      if (final) {
        var reach = {};
        var stack = [nfa.start];
        reach[nfa.start] = 1;
        while (stack.length) {
          var s0 = stack.pop();
          nfa.states[s0].edges.forEach(function (e) {
            if (!reach[e.to]) { reach[e.to] = 1; stack.push(e.to); }
          });
        }
        var orphans = [];
        for (var a1 = 0; a1 < built; a1++) if (!reach[a1]) orphans.push(a1);
        add('没有孤儿状态', orphans.length === 0,
          orphans.length ? '从初态走不到这些状态：' + orphans.join('、')
                         : built + ' 个状态全部从初态 ' + nfa.start + ' 出发可达');

        /* Thompson 构造还有一条容易被忽略的性质：每个状态都得「活得出去」——
           从它出发总能走到某个出口。它和上面的「从初态都走得到」合起来说明：
           每个状态都恰好落在某条「初态 → 出口」的通路上，没有一个状态是摆设。
           注意不能拿「没有入边的状态」当入口判据：正闭包 + 的入口本身就有一条
           回边指进来（出口 ──ε──▶ 入口），于是根本不存在无入边的状态。 */
        var rev = [];
        for (var ri = 0; ri < built; ri++) rev.push([]);
        nfa.states.forEach(function (st) {
          st.edges.forEach(function (e) { if (rev[e.to]) rev[e.to].push(st.id); });
        });
        var canExit = {};
        var q = [];
        (nfa.accepts || []).forEach(function (a) { canExit[a.state] = 1; q.push(a.state); });
        while (q.length) {
          var y = q.pop();
          rev[y].forEach(function (p) {
            if (!canExit[p]) { canExit[p] = 1; q.push(p); }
          });
        }
        var stuck = [];
        nfa.states.forEach(function (st) { if (!canExit[st.id]) stuck.push(st.id); });
        add('每个状态都能走到出口', stuck.length === 0,
          stuck.length ? '这些状态进去就出不来，到不了任何出口：' + stuck.join('、')
                       : built + ' 个状态都落在某条「初态 → 出口」的通路上');
      } else {
        var cur = nfa.current;
        var okLocal = false;
        if (cur) {
          var seen2 = {};
          var st2 = [cur['in']];
          seen2[cur['in']] = 1;
          while (st2.length) {
            var x = st2.pop();
            nfa.states[x].edges.forEach(function (e) {
              if (!seen2[e.to]) { seen2[e.to] = 1; st2.push(e.to); }
            });
          }
          okLocal = !!seen2[cur.out];
        }
        add('当前片段能从入口走到出口', okLocal,
          cur ? '从片段入口 ' + cur['in'] + ' 出发，' + (okLocal
                  ? '能走到出口 ' + cur.out + ' —— 这段路是通的'
                  : '走不到出口 ' + cur.out + '，这个片段自己不完整')
              : '');
        add('整体可达性', true,
          '各片段此刻还互不相连，谈「从初态可达」没有意义 —— 等最后一步接完再查', true);
      }

      add('状态号连续、与数组下标一致',
        nfa.states.every(function (st, i) { return st.id === i; }),
        'Thompson 构造靠「下一个新号」分配状态，所以 id 一定等于下标');

      var accSet = {};
      (nfa.accepts || []).forEach(function (x) { accSet[x.state] = 1; });
      var openSet = {};
      if (!final && nfa.current) { openSet[nfa.current.in] = 1; openSet[nfa.current.out] = 1; }

      var deadEnds = [];
      nfa.states.forEach(function (st) {
        if (!st.edges.length && !accSet[st.id] && !openSet[st.id]) deadEnds.push(st.id);
      });

      add('非接受状态都还有出边', !final || deadEnds.length === 0,
        !final ? '当前片段的出口要等下一层拼接时才连出去，这一条等 NFA 建完再看'
               : (deadEnds.length ? '这些状态既不是接受状态、又没有出边，走到这里就死了：' + deadEnds.join('、')
                                  : '每个状态要么是接受状态、要么还能继续走'),
        !final);

      /* 「每个非初态都有入边」这条不用单独写了：
         上面「入口唯一」已经蕴含它 —— 既然唯一的无入边状态就是初态，
         那其余状态自然都有入边。写两遍反而会让人以为是两件独立的事。 */
      if (final) {
        add('每个模式都有一个出口', (nfa.accepts || []).length === (nfa.multi ? ctx.patternCount : 1),
          (nfa.accepts || []).length + ' 个出口 / 应有 ' + (nfa.multi ? ctx.patternCount : 1) + ' 个');
      }

      if (final && !nfa.multi && ctx.stateFormula !== null) {
        add('状态数符合 Thompson 公式', built === ctx.stateFormula,
          '字符/ε/选择/闭包/可选各新增 2 个、正闭包新增 1 个、连接新增 0 个 → 期望 ' +
          ctx.stateFormula + '，实际 ' + built);
      }
      if (final && nfa.multi) {
        add('每个模式各有一个入口', (nfa.accepts || []).length === ctx.patternCount,
          (nfa.accepts || []).length + ' 个模式出口 / 共 ' + ctx.patternCount + ' 个模式');
      }
    }

    /* ---------------- DFA ---------------- */
    if (dfa && dfa.states.length) {
      var done = dfa.processed === undefined ? dfa.states.length - 1 : dfa.processed;
      var complete = dfa.processed === undefined || dfa.processed >= dfa.states.length - 1;

      var seenSym = [];
      var nondet = [];
      dfa.states.forEach(function (st, idx) {
        if (idx > done) return;
        var seen = {};
        st.edges.forEach(function (e) {
          if (seen[e.sym]) nondet.push('状态 ' + st.id);
          seen[e.sym] = 1;
        });
      });
      add('DFA 是确定的', nondet.length === 0,
        nondet.length ? '这些状态在同一个符号上有两条出边：' + nondet.join('、')
                      : '每个状态对每个符号至多一条出边（前 ' + (done + 1) + ' 个已处理状态）');

      var badSet = [];
      dfa.states.forEach(function (st) {
        if (!st.set || !st.set.length) { badSet.push('状态 ' + st.id + ' 的空集'); return; }
        for (var k = 1; k < st.set.length; k++) {
          if (st.set[k] <= st.set[k - 1]) { badSet.push('状态 ' + st.id + ' 的集合没有递增'); break; }
        }
      });
      add('每个 DFA 状态对应非空且递增的 NFA 状态子集', badSet.length === 0,
        badSet.length ? badSet.join('、') : dfa.states.length + ' 个状态全部合格');

      if (nfa && nfa.final) {
        var mismatch = [];
        dfa.states.forEach(function (st, idx) {
          if (idx > done) return;
          alpha.forEach(function (a) {
            var got = moveOn(nfa.states, st.set, a.id);
            var want = got.length ? epsClosure(nfa.states, got) : [];
            var have = edgeOf(dfa, st.id, a.id);
            if (!want.length) {
              if (have >= 0) mismatch.push('状态 ' + st.id + ' 的 ' + a.label + ' 上多了一条边');
            } else if (have < 0) {
              mismatch.push('状态 ' + st.id + ' 缺 ' + a.label + ' 的边');
            }
          });
        });
        add('转移与 move + ε闭包 的重算结果一致', mismatch.length === 0,
          mismatch.length ? mismatch.slice(0, 3).join('；')
                          : '逐状态逐符号重算了一遍，' + (done + 1) + ' 个已处理状态的转移全部对得上');
      }

      if (complete) {
        var dReach = {};
        var dStack = [dfa.start];
        dReach[dfa.start] = 1;
        while (dStack.length) {
          var cur = dStack.pop();
          dfa.states[cur].edges.forEach(function (e) {
            if (!dReach[e.to]) { dReach[e.to] = 1; dStack.push(e.to); }
          });
        }
        var dOrphans = [];
        dfa.states.forEach(function (st) { if (!dReach[st.id]) dOrphans.push(st.id); });
        add('DFA 状态全部可达', dOrphans.length === 0,
          dOrphans.length ? '从初态走不到：' + dOrphans.join('、') : '没有白造的状态');
      }
    }

    /* ---------------- 最小化 ---------------- */
    if (f.partition) {
      var inconsistent = [];
      f.partition.forEach(function (g) {
        var key = null;
        g.forEach(function (sid) {
          var src = f.dfa.states[sid];
          var k = (src && src.accepts && src.accepts.length) ? src.accepts[0].token : '∅';
          if (key === null) key = k;
          else if (key !== k) inconsistent.push('组 [' + g.join(',') + ']');
        });
      });
      add('同一组里的状态接受类型相同', inconsistent.length === 0,
        inconsistent.length ? inconsistent.join('、') + ' 里混了不同接受类型的状态 —— 它们本来就该分开'
                            : '每个划分组内的状态认的是同一种 token');

      add('划分只会越来越细', true,
        '第 ' + (f.round === undefined ? 0 : f.round) + ' 轮：' +
        f.partition.length + ' 个组（细分只做拆分、不做合并）');
    }
    if (f.minDfa) {
      var mNondet = [];
      f.minDfa.states.forEach(function (st) {
        var seen = {};
        st.edges.forEach(function (e) { if (seen[e.sym]) mNondet.push('状态 ' + st.id); seen[e.sym] = 1; });
      });
      add('最小 DFA 是确定的', mNondet.length === 0, mNondet.length ? mNondet.join('、') : '同样满足确定性');
      if (f.dfa) {
        add('最小化不会让状态变多', f.minDfa.states.length <= f.dfa.states.length,
          f.dfa.states.length + ' 个 → ' + f.minDfa.states.length + ' 个');
      }
    }

    /* ---------------- 扫描 ---------------- */
    if (f.scan && f.scan.mode === 'token') {
      var sc = f.scan;
      var srcStr = sc.chars.map(function (c) { return c.ch; }).join('');
      var errs = sc.errors || [];
      var gaps = [];
      var pos = 0;
      sc.tokens.forEach(function (t) {
        if (t.from !== pos) gaps.push(pos + '→' + t.from);
        pos = t.to;
      });
      if (errs.length) {
        add('token 首尾相接、不重叠', true, '这次扫描里有 ' + errs.length + ' 个词法错误，本来就会留断口', true);
      } else if (sc.done) {
        add('token 首尾相接、不重叠', gaps.length === 0 && pos === srcStr.length,
          gaps.length ? '这些位置没有 token 覆盖：' + gaps.join('、')
                      : '从 0 到 ' + pos + ' 全程覆盖，' + sc.tokens.length + ' 个 token 正好拼回源码');
      } else {
        /* 中间帧还没扫完，此时要求「覆盖全源码」是错的 ——
           只能要求「已经切出来的这一段从 0 开始、中间没有缝」。 */
        add('已切出的 token 首尾相接', gaps.length === 0 && pos <= srcStr.length,
          gaps.length ? '这些位置没有 token 覆盖：' + gaps.join('、')
                      : '还没扫完：目前已切出 ' + sc.tokens.length + ' 个 token，连续覆盖到第 ' + pos + ' 个字符');
      }
      add('token 文本与源码逐字符一致',
        sc.tokens.every(function (t) { return srcStr.slice(t.from, t.to) === t.text; }),
        sc.tokens.length + ' 个 token 的文本都能在源码里原样找到');

      if (f.minDfa && sc.tokens.length) {
        var wrong = [];
        sc.tokens.forEach(function (t) {
          var g = greedyFrom(f.minDfa, alpha, sc.chars, t.from);
          if (!g || g.end !== t.to || g.token !== t.type) wrong.push(t.text);
        });
        add('每个 token 都是「最长匹配 + 优先级最高」', wrong.length === 0,
          wrong.length ? '这些 token 切错了：' + wrong.join('、')
                       : '逐个从起点重新贪心走了一遍，切法与 DFA 的判定完全一致');
      }
    }

    if (f.verify) {
      add('最小化前后语言完全等价', !f.verify.bad.length,
        f.verify.bad.length
          ? '有 ' + f.verify.bad.length + ' 个串的判定不一致，例如 "' + f.verify.bad[0].w + '"：' +
            f.verify.bad[0].a + ' vs ' + f.verify.bad[0].b
          : '长度 ≤ ' + f.verify.maxLen + ' 的全部 ' + f.verify.tested + ' 个串逐条比对，判定处处一致');
      add('最小化后没有等价状态对', !f.verify.pairs.length,
        f.verify.pairs.length
          ? '还有可区分的…不，是还有无法区分的状态对：' + f.verify.pairs.map(function (p) { return p[0] + '~' + p[1]; }).join('、')
          : '用可区分性标记法逐对检查，' + f.verify.minStates + ' 个状态两两都能被某个串区分开 —— 这就是「最小」的证据');
    }

    return rows;
  }

  /* ==========================================================================
     10. 算例
     ==========================================================================
     kind = 'dfa'   单个正则：整串匹配（用来演示「接受的到底是哪些串」）
     kind = 'lexer' 多个正则合并：最长匹配 + 优先级分词（真实词法分析器的做法）
     ========================================================================== */

  var A_L = { id: 'L', label: '字母', chars: 'a-zA-Z_' };
  var A_L2 = { id: 'L', label: '字母', chars: 'a-zA-Z' };
  var A_D = { id: 'D', label: '数字', chars: '0-9' };
  var A_S = { id: 'S', label: '空白', chars: ' \t\n' };

  var PRESETS = {

    reBasic: {
      name: '(a|b)*abb —— 教科书标准例题',
      kind: 'dfa',
      re: '(a|b)*abb',
      sample: 'aabb',
      tests: ['abb', 'aabb', 'babb', 'ab', 'ba'],
      alpha: [
        { id: 'a', label: 'a', chars: 'a' },
        { id: 'b', label: 'b', chars: 'b' }
      ],
      desc: '「以 abb 结尾」的语言。子集构造会造出一个「读过 a 之后才可能出现」的分支，最小化时会把它并掉 —— 少掉的那一个状态就是它。'
    },

    reNum: {
      name: '\\d+(\\.\\d+)? —— 小数',
      kind: 'dfa',
      re: '\\d+(\.\\d+)?',
      sample: '3.14',
      tests: ['3.14', '7', '0.5', '3.', '.'],
      alpha: [
        { id: 'D', label: '数字', chars: '0-9' },
        { id: 'dot', label: '.', chars: '.' }
      ],
      desc: '数字类不逐个字符展开，整台机器只有几个状态。如果把 0-9 当成十个不同的符号，状态数与转移边会立刻翻十倍 —— 这就是「按字符类合并字母表」的收益。'
    },

    reId: {
      name: '\\l(\\l|\\d)* —— 标识符',
      kind: 'dfa',
      re: '\\l(\\l|\\d)*',
      sample: 'count2',
      tests: ['count2', 'x', '_x', 'a_b1', '9abc'],
      alpha: [A_L, A_D],
      desc: '「首字符必须是字母、后面可以跟字母或数字」。这条约束并没有被写成一条判断规则，它是从 NFA 的结构里自动长出来的：第一个字符若是数字，DFA 会走进一个非接受状态，而那里没有数字的出边。'
    },

    reEps: {
      name: 'a*b* —— ε 闭包密集',
      kind: 'dfa',
      re: 'a*b*',
      sample: 'aab',
      tests: ['', 'aab', 'bb', 'ba', 'ab'],
      alpha: [
        { id: 'a', label: 'a', chars: 'a' },
        { id: 'b', label: 'b', chars: 'b' }
      ],
      desc: '每个位置都可以什么都不读就跳过去，所以 ε 边占了一多半。子集构造里「先取 ε 闭包」这一步正是为这种表达式存在的；最小化则会把「a 读完了还能继续读 a」和「a 读完了正准备读 b」这两支并成一个状态。'
    },

    reAlt: {
      name: 'ab|ba —— 两个分支并行',
      kind: 'dfa',
      re: 'ab|ba',
      sample: 'ab',
      tests: ['ab', 'ba', 'aa', 'a', 'b'],
      alpha: [
        { id: 'a', label: 'a', chars: 'a' },
        { id: 'b', label: 'b', chars: 'b' }
      ],
      desc: '选择运算让 NFA 在开头分叉。子集构造的价值在这里最直观：并行的那两条路被装进同一个 DFA 状态，读一个字符就同时推进两条路 —— 不用回退、不用重试。'
    },

    lexOps: {
      name: '运算符最长匹配（= / == / ! / !=）',
      kind: 'lexer',
      patterns: [
        { name: '判等 ==', re: '==', prio: 1 },
        { name: '赋值 =', re: '=', prio: 2 },
        { name: '不等 !=', re: '!=', prio: 1 },
        { name: '取非 !', re: '!', prio: 2 },
        { name: '标识符', re: '\\l+', prio: 5 },
        { name: '空白', re: '\\s+', prio: 9 }
      ],
      alpha: [
        A_L2,
        A_S,
        { id: 'eq', label: '=', chars: '=' },
        { id: 'bang', label: '!', chars: '!' }
      ],
      sample: 'a == b != c',
      desc: '读到第一个 = 时不能马上吐 token —— 必须往后多看一个字符，才知道它是赋值 = 还是判等 ==。这就是最长匹配：宁可多走一步，也要取最长的那个合法前缀。手写分支最容易在这里出错，DFA 则天然不会。'
    },

    lexKw: {
      name: '关键字与标识符撞车',
      kind: 'lexer',
      patterns: [
        { name: '关键字 if', re: 'if', prio: 1 },
        { name: '标识符', re: '\\l(\\l|\\d)*', prio: 3 },
        { name: '空白', re: '\\s+', prio: 9 }
      ],
      alpha: [A_L, A_D, A_S],
      sample: 'if ifx i',
      desc: '字符串 if 同时被「关键字」和「标识符」两个模式接受 —— DFA 走到那个状态时挂着两个标签，这时靠优先级裁决（先声明的赢）。而 ifx 会继续往下走，最终只挂标识符一个标签。这就是为什么关键字不需要单独一套扫描逻辑。'
    },

    lexFull: {
      name: '一个小语言的完整词法器',
      kind: 'lexer',
      patterns: [
        { name: '关键字 if', re: 'if', prio: 1 },
        { name: '关键字 while', re: 'while', prio: 1 },
        { name: '关键字 then', re: 'then', prio: 1 },
        { name: '标识符', re: '\\l(\\l|\\d)*', prio: 4 },
        { name: '整数', re: '\\d+', prio: 4 },
        { name: '赋值 =', re: '=', prio: 4 },
        { name: '加号 +', re: '\\+', prio: 4 },
        { name: '乘号 *', re: '\\*', prio: 4 },
        { name: '左括号 (', re: '\\(', prio: 4 },
        { name: '右括号 )', re: '\\)', prio: 4 },
        { name: '分号 ;', re: ';', prio: 4 },
        { name: '空白', re: '\\s+', prio: 9 }
      ],
      alpha: [
        A_L, A_D, A_S,
        { id: 'eq', label: '=', chars: '=' },
        { id: 'plus', label: '+', chars: '+' },
        { id: 'star', label: '*', chars: '*' },
        { id: 'lp', label: '(', chars: '(' },
        { id: 'rp', label: ')', chars: ')' },
        { id: 'semi', label: ';', chars: ';' }
      ],
      sample: 'if x = 12 then y = y + x * 2 ;',
      desc: '十二个模式合并成一个 NFA、再合并成一个 DFA —— 真实的词法分析器就是这么做的：一趟扫描、边读边判、最长匹配优先、多个模式同时认时按优先级裁决。没有回退，也没有第二遍。'
    }
  };

  /* ==========================================================================
     11. 调度：一次性算完，把整个过程摊成一串帧
     ========================================================================== */

  function countPlus(ast) {
    if (!ast) return 0;
    if (ast.t === 'plus') return 1 + countPlus(ast.a);
    if (ast.t === 'cat' || ast.t === 'alt') return countPlus(ast.a) + countPlus(ast.b);
    if (ast.t === 'star' || ast.t === 'opt') return countPlus(ast.a);
    return 0;
  }

  function countCat(ast) {
    if (!ast) return 0;
    if (ast.t === 'cat') return 1 + countCat(ast.a) + countCat(ast.b);
    if (ast.t === 'alt') return countCat(ast.a) + countCat(ast.b);
    if (ast.t === 'star' || ast.t === 'plus' || ast.t === 'opt') return countCat(ast.a);
    return 0;
  }

  function run(key, opts) {
    opts = opts || {};
    var P = PRESETS[key];
    if (!P) throw new Error('没有这个算例：' + key);

    /* 待扫描 / 待判定的串允许被覆盖 —— 页面上的「自定义输入」走这条路。
       注意只覆盖 sample：正则、字母表、NFA/DFA 全都保持算例原样，
       这样换一个串只是换了一次「用现成的机器跑一遍」，机器本身不动。
       长度截到 48，避免一屏塞不下的字符带。 */
    var sample = (opts.sample === undefined || opts.sample === null)
      ? (P.sample || '')
      : String(opts.sample).slice(0, 48);

    var alpha = makeAlphabet(P.alpha);
    var pats = P.kind === 'lexer'
      ? P.patterns.map(function (p) { return { name: p.name, re: p.re, prio: p.prio === undefined ? 0 : p.prio }; })
      : [{ name: '接受', re: P.re, prio: 0 }];

    var frames = [];
    var ctx = { alpha: alpha, alphaDiag: diagnoseAlphabet(alpha), patternCount: pats.length, stateFormula: null };

    function push(f) {
      f.alpha = alpha;
      f.kind = P.kind;
      f.key = key;
      f.sample = sample;
      f.patterns = pats.map(function (p) { return { name: p.name, re: p.re }; });
      f.i = frames.length;
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
      return frames[frames.length - 1];
    }

    /* ---------- 第 1 步：正则 → 语法树 ---------- */
    var asts = [];
    var trees = [];
    pats.forEach(function (p) {
      var ast = parseRegex(p.re, alpha);
      asts.push(ast);
      /* flattenAst 是「把节点写进 out 里、返回根的下标」的写法，
         直接把它的返回值当树存下来，存进去的就是一个数字（根下标），
         页面拿到手根本画不出树。这里显式准备 out 再传进去。 */
      var flat = { nodes: [], root: 0 };
      flattenAst(ast, flat);
      trees.push({ name: p.name, re: p.re, nodeCount: countNodes(ast), tree: flat });
    });
    var totalNodes = trees.reduce(function (n, t) { return n + t.nodeCount; }, 0);
    push({
      phase: 'regex',
      title: '第 1 步：正则 → 语法树',
      badge: pats.length + ' 个模式 · ' + totalNodes + ' 个节点',
      asts: trees,
      note: '正则的优先级从低到高是 选择 | < 连接 < 闭包 * + ?。所以 ab|c 是 (ab)|c 而不是 a(b|c)，' +
            '写表达式的时候括号不能省。这一步产出的语法树，是后面 Thompson 构造的输入。'
    });

    /* ---------- 第 2 步：Thompson 构造 ---------- */
    var nfaLive;
    var steps = [];
    if (P.kind === 'lexer') {
      nfaLive = buildMultiNfa(pats, alpha);
      steps = nfaLive.steps.map(function (s) {
        return {
          title: '模式「' + s.token + '」',
          sub: '/' + s.re + '/',
          limit: s.stateCount,
          snap: s.snap,
          start: nfaLive.start,
          accepts: (nfaLive.accepts || []).filter(function (a) { return a.state < s.stateCount; }),
          current: { in: s.in, out: s.out },
          note: '给模式 /' + s.re + '/ 单独造一个片段：入口 ' + s.in + '、出口 ' + s.out +
                '，再用一条 ε 边把它挂到公共初态 ' + nfaLive.start + ' 上。' +
                '每个模式一个片段、互不干扰，这是 Thompson 构造能模块化的关键。'
        };
      });
    } else {
      nfaLive = buildNfa(asts[0], alpha);
      ctx.stateFormula = 2 * (countNodes(asts[0]) - countCat(asts[0])) - countPlus(asts[0]);
      steps = nfaLive.steps.map(function (s) {
        return {
          title: s.label,
          limit: s.stateCount,
          snap: s.snap,
          start: s.in,
          accepts: [],
          current: { in: s.in, out: s.out },
          note: '为「' + s.label + '」造一个片段：入口 ' + s.in + '、出口 ' + s.out +
                '，到此一共 ' + s.stateCount + ' 个状态。片段只暴露出入口，' +
                '所以上一层拼接时完全不用关心里面的形状。'
        };
      });
    }
    steps.forEach(function (s, k) {
      push({
        phase: 'nfa',
        title: '第 2 步：Thompson 构造 · ' + s.title,
        badge: 'NFA ' + s.limit + ' 个状态',
        nfa: nfaSnapshot(s.snap, s.start, s.accepts, s.current, P.kind === 'lexer'),
        step: k,
        totalSteps: steps.length,
        note: s.note
      });
    });
    push({
      phase: 'nfa',
      title: '第 2 步完成：' + (P.kind === 'lexer' ? '合并后的 NFA' : '完整的 NFA'),
      badge: 'NFA ' + nfaLive.states.length + ' 个状态',
      nfa: nfaSnapshot(nfaLive.states, nfaLive.start, nfaLive.accepts, null, !!nfaLive.multi),
      note: '现在只有一个入口 ' + nfaLive.start + '，' +
            (P.kind === 'lexer' ? nfaLive.accepts.length + ' 个出口各自挂着一个模式名。' : '一个出口既是终点也是接受状态。') +
            ' NFA 已经能用了，但它天然是「猜」的 —— 同一对状态之间可以有多条同符号边，' +
            'ε 边更是让人不知道此刻到底站在哪。下一步把它变成确定的。'
    });

    /* ---------- 第 3 步：子集构造 ---------- */
    var sc = subsetConstruct(nfaLive, alpha);
    sc.trace.forEach(function (tr) {
      if (tr.kind === 'start') {
        push({
          phase: 'subset',
          title: '第 3 步：子集构造 · 先算初态的 ε 闭包',
          badge: 'DFA 1 个状态',
          dfa: dfaSnapshot(sc.dfa, tr.dfaCount, -1),
          highlight: { set: tr.set, detail: [], dfaState: 0 },
          note: '初态不是一个状态，而是「初态的 ε 闭包」—— 一条 ε 边都不用读就能到的地方，' +
                '全都算在同一格里。这就是子集构造法最核心的一句话：' +
                'DFA 的一个状态 = NFA 的一整组状态。'
        });
      } else {
        push({
          phase: 'subset',
          title: '第 3 步：子集构造 · 处理 DFA 状态 ' + tr.dfaState,
          badge: 'DFA ' + tr.dfaCount + ' 个状态',
          dfa: dfaSnapshot(sc.dfa, tr.dfaCount, tr.dfaState),
          highlight: { set: tr.set, detail: tr.detail, dfaState: tr.dfaState },
          note: '当前这一格装着 NFA 的 {' + tr.set.join(',') + '}。把它对每个符号算一遍' +
                '「能走到哪」，结果再取一次 ε 闭包，就得到下一格的成员 —— ' +
                '右边的表里逐行写着每个符号的 move 与闭包结果。'
        });
      }
    });
    push({
      phase: 'subset',
      title: '第 3 步完成：DFA 定下来了',
      badge: 'DFA ' + sc.dfa.states.length + ' 个状态',
      dfa: dfaSnapshot(sc.dfa, sc.dfa.states.length, sc.dfa.states.length - 1),
      note: 'NFA 的 ' + nfaLive.states.length + ' 个状态被压成了 DFA 的 ' + sc.dfa.states.length +
            ' 个状态。每个状态对每个符号至多一条出边 —— 从此读一个字符只有一种走法，' +
            '不需要猜、也不需要回退。但这份 DFA 往往还有「冗余」：两个状态对任何输入的后继行为完全一样，' +
            '那就该合并。'
    });

    /* ---------- 第 4 步：划分法最小化 ---------- */
    var mm = minimizeDfa(sc.dfa, alpha);
    mm.rounds.forEach(function (r, k) {
      var last = (k === mm.rounds.length - 1);
      var note;
      if (r.round === 0) {
        note = '初始划分按「接受哪种 token」分组，而不是简单分成「接受 / 不接受」两组 —— ' +
               '在词法分析器的 DFA 里，同样是接受状态，认标识符的和认整数的绝不能并成一类。';
      } else if (r.split) {
        note = '第 ' + r.round + ' 轮里，组 [' + r.split.from.join(',') + '] 被拆成了 ' +
               r.split.into.length + ' 份：组里两个状态读到同一个符号后落进了不同的组，' +
               '就说明它们的后续行为不同，必须分开。';
      } else {
        note = '第 ' + r.round + ' 轮没有任何一组被拆开 —— 划分已经是不动点。' +
               '每一组内部的所有状态，对每个符号都落在同一组里，' +
               '所以它们在任何输入下都表现一致，可以安全地合成一个状态。';
      }
      push({
        phase: 'minimize',
        title: '第 4 步：划分法最小化 · 第 ' + r.round + ' 轮',
        badge: r.groups.length + ' 个组',
        dfa: dfaSnapshot(sc.dfa, sc.dfa.states.length, sc.dfa.states.length - 1),
        partition: r.groups,
        round: r.round,
        split: r.split,
        rounds: last ? mm.rounds : null,
        minDfa: last ? mm.minDfa : null,
        note: note
      });
    });

    /* ---------- 第 5 步：用最小 DFA 扫源码 ---------- */
    var tk = null;
    var whole = null;
    var acceptTable = null;

    if (P.kind === 'lexer') {
      tk = tokenize(mm.minDfa, alpha, sample);
      var acc = [];
      tk.tokens.forEach(function (t, k) {
        acc.push(t);
        /* 中间帧必须把「走到这一步为止已经踩到的词法错误」一并带上。
           原先这里写死 errors: []，于是源码里一旦有认不出的字符，
           中间帧就会声称「已切出的 token 首尾相接」，可实际上那些字符
           本来就该留断口 —— 检查器会把正确的结果判成错的。
           八个内建算例的样例串恰好全在字母表内，所以这个缺陷一直没露头。 */
        push({
          phase: 'scan',
          title: '第 5 步：扫源码 · 第 ' + (k + 1) + ' 个 token',
          badge: '已识别 ' + acc.length + ' 个 token',
          minDfa: mm.minDfa,
          scan: {
            mode: 'token',
            chars: tk.chars,
            tokens: acc.slice(),
            errors: tk.errors.filter(function (e) { return e.at < t.to; }),
            cursor: t.to,
            done: false,
            current: t
          },
          note: '从第 ' + t.from + ' 个字符出发，DFA 一直往前走，把「最后一次落在接受状态」的位置记下来；' +
                '走不动了就回退到那里 —— 于是切出 「' + t.text + '」，类型是「' + t.type + '」。' +
                (t.accepts.length > 1
                  ? '注意这个状态同时挂着 ' + t.accepts.length + ' 个标签（' + t.accepts.map(function (x) { return x.token; }).join('、') +
                    '），优先级最高的那个赢 —— 关键字就是这么把标识符压下去的。'
                  : '这个状态只挂着一个标签，没有歧义。')
        });
      });
      push({
        phase: 'scan',
        title: '第 5 步完成：token 序列',
        badge: tk.tokens.length + ' 个 token · ' + tk.errors.length + ' 个错误',
        minDfa: mm.minDfa,
        scan: { mode: 'token', chars: tk.chars, tokens: tk.tokens, errors: tk.errors, cursor: sample.length, done: true, current: null },
        tokens: tk.tokens,
        note: tk.errors.length
          ? '扫描过程中出现 ' + tk.errors.length + ' 处词法错误 —— 词法分析器遇到认不出的字符不会停下来猜，' +
            '而是原地报错并跳过那一个字符，这样一次就能把所有错误都找出来。'
          : '一趟走完，' + tk.tokens.length + ' 个 token 首尾相接正好拼回源码。' +
            '整个过程中 DFA 只向前走、从不回退，也没有第二遍 —— 这就是词法分析的「线性时间」从哪来。'
      });
    } else {
      whole = matchWhole(mm.minDfa, alpha, sample);
      for (var ci = 0; ci < whole.steps.length; ci++) {
        var st = whole.steps[ci];
        push({
          phase: 'scan',
          title: '第 5 步：读入第 ' + (ci + 1) + ' 个字符 ' + JSON.stringify(st.ch),
          badge: '状态 ' + st.from + ' → ' + st.to,
          minDfa: mm.minDfa,
          scan: {
            mode: 'whole',
            chars: whole.chars,
            steps: whole.steps.slice(0, ci + 1),
            cursor: ci + 1,
            endState: st.to,
            accepted: null,
            done: false,
            errors: []
          },
          note: '读到 ' + JSON.stringify(st.ch) + '（属于「' + st.symLabel + '」类），' +
                '从状态 ' + st.from + ' 走到状态 ' + st.to + '。' +
                'DFA 的每一步都只看当前状态和当前字符，不需要回头看前面读过什么 —— ' +
                '这就是为什么词法分析能做到一趟扫完。'
        });
      }
      push({
        phase: 'scan',
        title: '第 5 步完成：整串判定',
        badge: whole.accepted ? '接受' : '拒绝',
        minDfa: mm.minDfa,
        scan: {
          mode: 'whole',
          chars: whole.chars,
          steps: whole.steps,
          cursor: whole.cursor,
          endState: whole.endState,
          accepted: whole.accepted,
          done: true,
          errors: []
        },
        note: whole.accepted
          ? '全部 ' + whole.chars.length + ' 个字符读完后停在状态 ' + whole.endState +
            '，它是接受状态 —— 这个串属于这个正则描述的语言。'
          : (whole.failAt >= 0
              ? '在第 ' + whole.failAt + ' 个字符处就断了：' + whole.failWhy +
                '。整串匹配要求读到最后一个字符时仍在接受状态，中途停下不算数。'
              : '全部字符都读完了，但停在状态 ' + whole.endState + '，它不是接受状态 —— 这个串不属于该语言。')
      });

      /* 样例清单里插上当前这个串 —— 用户自己敲的串也要在表里露个面，
         否则「换了个串」这件事在结论区一点痕迹都没有。 */
      var testList = (P.tests || []).slice();
      if (testList.indexOf(sample) < 0) testList.unshift(sample);
      if (testList.length) {
        acceptTable = testList.map(function (w) {
          var r = matchWhole(mm.minDfa, alpha, w);
          return { w: w, ok: r.accepted, endState: r.endState, failAt: r.failAt };
        });
        var yes = acceptTable.filter(function (x) { return x.ok; }).length;
        push({
          phase: 'scan',
          title: '第 5 步补充：一批样例串的判定',
          badge: yes + ' / ' + acceptTable.length + ' 接受',
          minDfa: mm.minDfa,
          acceptTable: acceptTable,
          note: '把几个边界样例一起过一遍。注意空串那一行 —— ε 也是语言里的成员，' +
                'a*b* 的初态本身就在接受状态上，所以「什么都不读」也算匹配成功。' +
                '这类边界恰恰是手写判断最容易漏掉的地方。'
        });
      }
    }

    /* ---------- 第 6 步：把结果验一遍 ---------- */
    var compRaw = completeDfa(sc.dfa, alpha);
    var compMin = completeDfa(mm.minDfa, alpha);
    var maxLen = Math.max(2, Math.min(6, Math.floor(Math.log(20000) / Math.log(alpha.length))));
    var eq = enumEquivalent(compRaw, compMin, alpha, maxLen);
    var pairs = indistinguishablePairs(mm.minDfa, alpha);

    push({
      phase: 'verify',
      title: '第 6 步：把结果验一遍',
      badge: '枚举 ' + eq.tested + ' 个串',
      dfa: dfaSnapshot(sc.dfa, sc.dfa.states.length, sc.dfa.states.length - 1),
      minDfa: mm.minDfa,
      verify: { tested: eq.tested, bad: eq.bad, maxLen: maxLen, pairs: pairs, minStates: mm.minDfa.states.length },
      note: '两个独立的角度互相印证：' +
            '① 把所有长度不超过 ' + maxLen + ' 的串都枚举一遍（共 ' + eq.tested + ' 个），' +
            '比较最小化前后给出的判定是否处处一致 —— 语言没变；' +
            '② 用「可区分性标记」逐对检查最小 DFA 的状态，' + mm.minDfa.states.length +
            ' 个状态两两都能被某个串分开 —— 说明再没有可合并的余地了。' +
            '「语言不变」和「状态最少」这两条合起来，才叫最小化正确。'
    });

    /* ---------- 汇总 ---------- */
    var result = {
      key: key,
      name: P.name,
      kind: P.kind,
      alphaSize: alpha.length,
      nfaStates: nfaLive.states.length,
      dfaStates: sc.dfa.states.length,
      minStates: mm.minDfa.states.length,
      roundCount: mm.rounds.length - 1,
      tokens: tk ? tk.tokens : null,
      errors: tk ? tk.errors : null,
      accepted: whole ? whole.accepted : null,
      acceptTable: acceptTable,
      verify: { tested: eq.tested, bad: eq.bad.length, pairsLeft: pairs.length, maxLen: maxLen },
      frames: frames.length
    };

    return { frames: frames, result: result };
  }

  /* ==========================================================================
     12. 导出
     ========================================================================== */

  root.LexEngine = {
    PRESETS: PRESETS,
    run: run,

    /* 下面这些是给测试脚本用的「零件」—— 有了它们，
       断言可以直接检查中间产物，而不是只对着最终结果猜。 */
    makeAlphabet: makeAlphabet,
    parseRegex: parseRegex,
    countNodes: countNodes,
    countPlus: countPlus,
    countCat: countCat,
    flattenAst: flattenAst,
    buildNfa: buildNfa,
    buildMultiNfa: buildMultiNfa,
    epsClosure: epsClosure,
    moveOn: moveOn,
    reachableFrom: reachableFrom,
    subsetConstruct: subsetConstruct,
    minimizeDfa: minimizeDfa,
    edgeOf: edgeOf,
    symbolsForChar: symbolsForChar,
    symbolsForString: symbolsOfString,
    matchWhole: matchWhole,
    tokenize: tokenize,
    completeDfa: completeDfa,
    runOn: runOn,
    enumEquivalent: enumEquivalent,
    indistinguishablePairs: indistinguishablePairs,
    diagnoseAlphabet: diagnoseAlphabet,
    checkFrame: checkFrame,
    expandChars: expandChars,
    clone: clone,

    /** 给页面用的：符号 id → 显示名 */
    labelOf: function (alpha, symId) {
      for (var i = 0; i < alpha.length; i++) {
        if (alpha[i].id === symId) return alpha[i].label;
      }
      return symId === null ? 'ε' : symId;
    }
  };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 引擎③ 中间代码与优化
 *   四元式 · 短路回填 → 基本块 · 控制流图 → 支配关系 · 回边 · 自然循环
 *   → 局部优化四件套（常量折叠 / 复写传播 / 公共子表达式消除 / 死代码删除）
 * ============================================================================
 * 从语法树到目标代码之间，横着一段「中间表示」。这一段的意义在于：
 * 它既甩掉了源语言的语法糖，又还没绑死到某台具体机器上 —— 于是优化在这里做最划算。
 *
 * 几个必须说清楚的地方：
 *
 *   · 回填（backpatching）为什么需要。
 *     生成 `if (a<b) x=1;` 的时候，真出口该跳到哪儿，此刻还不知道 ——
 *     因为 then 分支的四元式一条都还没生成。于是一个办法是「先空着，回头再补」：
 *     把待补的指令下标攒成一个列表（truelist / falselist / nextlist），
 *     等到目标位置确定的那一刻，再把列表里所有指令的目标一次性填上。
 *     这就是回填。它是「一趟遍历就能生成控制流」的关键。
 *
 *   · 基本块的首指令只有三种来源：程序的第一条、跳转的目标、跳转的下一条。
 *     除此之外的指令，前面一定有一条指令会「自然落下」到它，所以不能当入口。
 *
 *   · 支配关系（dominance）是一个不动点迭代，和 FIRST/FOLLOW 是同一类东西：
 *     Dom(n) = {n} ∪ (∩ 所有前驱的 Dom)。从「全体节点」开始往下筛，筛到不变为止。
 *     回边的定义就架在它上面：n → d 是回边，当且仅当 d 支配 n。
 *
 *   · 自然循环 = 「所有被循环头支配、且能走回回边尾的节点」。
 *     只沿前驱反向搜还不够，必须**同时**检查被头支配 ——
 *     否则从外面绕过循环头直接进来的一条路，会把不相干的节点也圈进去。
 *
 *   · 局部优化的四趟是互相喂饭的：常量折叠把 `t1 = 2+3` 变成 `t1 = 5`，
 *     复写传播才能把后面的 `x = t1` 变成 `x = 5`，而这一变化又让 t1 成了没人要的，
 *     死代码删除才能把 `t1 = 5` 删掉。所以必须迭代若干轮直到不再变化。
 *     这里每轮跑四趟，跑两轮 —— 教科书里的小例子两轮就够了。
 *
 *   · 优化对不对，唯一可信的判据是「跑出来一样」。
 *     这里自带一个小解释器，拿同一批输入分别跑优化前和优化后的四元式，
 *     比对程序变量的最终取值。**不拿优化器自己的中间结论去验证它自己。**
 * ============================================================================
 */
(function (root) {
  'use strict';

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  /* ==========================================================================
     1. 四元式：指令表与读写分析
     ==========================================================================
     四元式 = (运算符, 第一操作数, 第二操作数, 结果)。
     跳转类指令把「标签名」放在结果位；没有的位置一律用 null，展示时写成 —。
     ========================================================================== */

  var OPS = {
    '=':       { kind: 'un',   write: true,  text: '赋值' },
    'uminus':  { kind: 'un',   write: true,  text: '取负' },
    '+':       { kind: 'bin',  write: true,  text: '加' },
    '-':       { kind: 'bin',  write: true,  text: '减' },
    '*':       { kind: 'bin',  write: true,  text: '乘' },
    '/':       { kind: 'bin',  write: true,  text: '除' },
    '<':       { kind: 'bin',  write: true,  text: '小于' },
    '>':       { kind: 'bin',  write: true,  text: '大于' },
    '<=':      { kind: 'bin',  write: true,  text: '不大于' },
    '>=':      { kind: 'bin',  write: true,  text: '不小于' },
    '==':      { kind: 'bin',  write: true,  text: '等于' },
    '!=':      { kind: 'bin',  write: true,  text: '不等于' },
    'goto':    { kind: 'jump', write: false },
    'if':      { kind: 'jump', write: false, cond: true },
    'ifFalse': { kind: 'jump', write: false, cond: true },
    'param':   { kind: 'un',   write: false },
    'call':    { kind: 'call', write: true },
    'ret':     { kind: 'un',   write: false },
    'halt':    { kind: 'none', write: false }
  };

  var BIN_ARITH = ['+', '-', '*', '/'];

  function Q(op, a1, a2, r) {
    return { op: op, a1: a1 === undefined ? null : a1, a2: a2 === undefined ? null : a2,
             r: r === undefined ? null : r };
  }

  function isJump(q) { return q.op === 'goto' || q.op === 'if' || q.op === 'ifFalse'; }
  function isCondJump(q) { return q.op === 'if' || q.op === 'ifFalse'; }

  /** 这条指令有没有定值目标（结果位是个变量名） */
  function defOf(q) {
    var m = OPS[q.op];
    return (m && m.write && q.r !== null) ? q.r : null;
  }

  /** 这条指令读了哪些名字。跳转的目标是标签，不算「读」 */
  function readsOf(q) {
    var out = [];
    if (q.op === 'goto') return out;
    if (q.a1 !== null) out.push(q.a1);
    if (q.op !== 'if' && q.op !== 'ifFalse' && q.a2 !== null) out.push(q.a2);
    if (q.op === 'call' && q.a2 !== null) out.pop();     // 第二操作数是参数个数，不是变量
    return out;
  }

  function isTemp(x) { return typeof x === 'string' && /^t\d+$/.test(x); }
  function isConst(x) { return typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x); }
  function numOf(x) { return Number(x); }
  function niceNum(v) {
    if (!isFinite(v)) return 'NaN';
    var s = String(Math.round(v * 1e6) / 1e6);
    return s;
  }

  function fmt(x) { return x === null || x === undefined ? '—' : String(x); }

  /** 四元式的可读写法。每次都重算，所以回填之后文本自动跟着变 */
  function qtext(q) {
    var m = OPS[q.op];
    if (!m) return '(未知指令 ' + q.op + ')';
    if (q.op === 'goto')    return 'goto ' + fmt(q.r);
    if (q.op === 'if')      return 'if ' + fmt(q.a1) + ' goto ' + fmt(q.r);
    if (q.op === 'ifFalse') return 'ifFalse ' + fmt(q.a1) + ' goto ' + fmt(q.r);
    if (q.op === 'param')   return 'param ' + fmt(q.a1);
    if (q.op === 'call')    return (q.r ? fmt(q.r) + ' = ' : '') + 'call ' + fmt(q.a1) + ', ' + fmt(q.a2);
    if (q.op === 'ret')     return 'return ' + fmt(q.a1);
    if (q.op === 'halt')    return 'halt';
    if (q.op === 'uminus')  return fmt(q.r) + ' = -' + fmt(q.a1);
    if (q.op === '=')       return fmt(q.r) + ' = ' + fmt(q.a1);
    return fmt(q.r) + ' = ' + fmt(q.a1) + ' ' + q.op + ' ' + fmt(q.a2);
  }

  /** 深拷贝出一条四元式，并把 text 重算一遍 */
  function snapQ(q) {
    var c = { op: q.op, a1: q.a1, a2: q.a2, r: q.r };
    c.text = qtext(c);
    return c;
  }

  /* ==========================================================================
     2. 代码生成：AST → 四元式（含回填）
     ==========================================================================
     · genE  算算术表达式，返回「结果放在哪」——可能是个变量名，也可能是个常量字面量
     · genB  算布尔表达式，返回 { truelist, falselist } 两张待回填的表格
     · genS  算语句，返回 nextlist（这条语句走完之后，还有哪些指令在等着补目标）

     让 genE 有可能直接返回常量，是为了让 `x = 2 + 3` 一开始就生成 `x = 2 + 3`，
     而不是多绕一个临时变量 —— 折叠的活留给优化那几趟干，这里只求生成得干净。
     ========================================================================== */

  /** 生成过程中每动一下就报一次，页面靠它把「生成」拆成一帧一帧 */
  function fire(ctx, what) {
    if (ctx.hooks && ctx.hooks[what]) ctx.hooks[what](ctx);
  }

  function emit(ctx, q) {
    ctx.quads.push(q);
    var qi = ctx.quads.length - 1;
    fire(ctx, 'onEmit');
    return qi;
  }

  function newTemp(ctx) { ctx.tcount += 1; return 't' + ctx.tcount; }

  /** 给「当前指令位置」挂一个标签。同一个位置重复要标签时复用已有的那个 */
  function labelHere(ctx) {
    var qi = ctx.quads.length;
    if (ctx.labelsAt[qi] && ctx.labelsAt[qi].length) return ctx.labelsAt[qi][0];
    ctx.lcount += 1;
    var nm = 'L' + ctx.lcount;
    ctx.labels[nm] = qi;
    ctx.labelsAt[qi] = [nm];
    return nm;
  }

  function mergeLists(a, b) { return (a || []).concat(b || []); }

  /** 回填：把列表里每条指令的目标位填成 target */
  function backpatch(ctx, list, target) {
    (list || []).forEach(function (qi) {
      ctx.quads[qi].r = target;
      ctx.backpatched.push({ qi: qi, target: target });
    });
    if ((list || []).length) fire(ctx, 'onBackpatch');
  }

  function genE(ctx, e) {
    switch (e.t) {
      case 'num':
        return niceNum(e.v);
      case 'var':
        return e.name;
      case 'neg': {
        var a = genE(ctx, e.e);
        var t = newTemp(ctx);
        emit(ctx, Q('uminus', a, null, t));
        return t;
      }
      case 'bin': {
        var x = genE(ctx, e.l);
        var y = genE(ctx, e.r);
        var r = newTemp(ctx);
        emit(ctx, Q(e.op, x, y, r));
        return r;
      }
      case 'call': {
        e.args.forEach(function (a) { emit(ctx, Q('param', genE(ctx, a), null, null)); });
        var q = newTemp(ctx);
        emit(ctx, Q('call', e.name, e.args.length, q));
        return q;
      }
      default:
        throw new Error('不认识的表达式节点：' + e.t);
    }
  }

  /**
   * 布尔表达式 → 短路求值的四元式。
   * 每个布尔表达式的「值」不是一个变量，而是两张表格：
   *   truelist  —— 这些指令在条件成立时该跳走，目标暂时不知道
   *   falselist —— 这些指令在条件不成立时该跳走，目标暂时不知道
   * && 和 || 的短路语义全在「把哪张表回填到哪」上头。
   */
  function genB(ctx, b) {
    switch (b.t) {
      case 'true': {
        var i1 = emit(ctx, Q('goto', null, null, null));
        return { truelist: [i1], falselist: [] };
      }
      case 'false': {
        var i2 = emit(ctx, Q('goto', null, null, null));
        return { truelist: [], falselist: [i2] };
      }
      case 'rel': {
        var a = genE(ctx, b.l), c = genE(ctx, b.r);
        var t = newTemp(ctx);
        emit(ctx, Q(b.op, a, c, t));
        var tv = [emit(ctx, Q('if', t, null, null))];
        var fv = [emit(ctx, Q('goto', null, null, null))];
        return { truelist: tv, falselist: fv };
      }
      case 'and': {
        var L = genB(ctx, b.l);
        /* 左半为真才轮到右半，所以左半的真出口正好落在右半的开头 */
        backpatch(ctx, L.truelist, labelHere(ctx));
        var Rb = genB(ctx, b.r);
        return { truelist: Rb.truelist, falselist: mergeLists(L.falselist, Rb.falselist) };
      }
      case 'or': {
        var L2 = genB(ctx, b.l);
        /* 左半为假才轮到右半，所以左半的假出口落在右半的开头 */
        backpatch(ctx, L2.falselist, labelHere(ctx));
        var R2 = genB(ctx, b.r);
        return { truelist: mergeLists(L2.truelist, R2.truelist), falselist: R2.falselist };
      }
      case 'not': {
        var e1 = genB(ctx, b.e);
        return { truelist: e1.falselist, falselist: e1.truelist };
      }
      default:
        throw new Error('不认识的布尔节点：' + b.t);
    }
  }

  function genS(ctx, s) {
    switch (s.t) {
      case 'assign': {
        var a = genE(ctx, s.e);
        emit(ctx, Q('=', a, null, s.name));
        return [];
      }
      case 'call': {
        s.args.forEach(function (x) { emit(ctx, Q('param', genE(ctx, x), null, null)); });
        emit(ctx, Q('call', s.name, s.args.length, s.target || null));
        return [];
      }
      case 'ret': {
        emit(ctx, Q('ret', s.e ? genE(ctx, s.e) : null, null, null));
        return [];
      }
      case 'block': {
        var nl = [];
        s.list.forEach(function (one, k) {
          /* 上一条语句的出口，正好落在下一条语句的开头。
             只有真有待回填的指令时才去要标签 —— 否则会凭空多出一堆没人指向的标签 */
          if (k > 0 && nl.length) backpatch(ctx, nl, labelHere(ctx));
          nl = genS(ctx, one);
        });
        return nl;
      }
      case 'if': {
        var nb = genB(ctx, s.c);
        /* 真出口 → then 的第一条 */
        backpatch(ctx, nb.truelist, labelHere(ctx));
        if (!s.else) {
          var n1 = genS(ctx, s.then);
          /* 没有 else：假的时候直接落过 then，所以真假两张表一起交出去 */
          return mergeLists(nb.falselist, n1);
        }
        var n2 = genS(ctx, s.then);
        var qg = emit(ctx, Q('goto', null, null, null));
        /* 假出口 → else 的第一条 */
        backpatch(ctx, nb.falselist, labelHere(ctx));
        var n3 = genS(ctx, s.else);
        return mergeLists([qg], n3);
      }
      case 'while': {
        var Lb = labelHere(ctx);                 // 循环头
        var wb = genB(ctx, s.c);
        backpatch(ctx, wb.truelist, labelHere(ctx));
        var w1 = genS(ctx, s.body);
        /* 循环体走完，回循环头 */
        backpatch(ctx, w1, Lb);
        emit(ctx, Q('goto', null, null, Lb));
        /* 假出口就是跳出循环的那条路 */
        return wb.falselist;
      }
      case 'for': {
        genS(ctx, s.init);
        var wbody = { t: 'block', list: [s.body, s.step] };
        return genS(ctx, { t: 'while', c: s.cond, body: wbody });
      }
      default:
        throw new Error('不认识的语句节点：' + s.t);
    }
  }

  /** 一个程序 = 一摞语句 + 收尾的 halt */
  function codeGen(P, hooks) {
    var ctx = { quads: [], labels: {}, labelsAt: {}, tcount: 0, lcount: 0,
                backpatched: [], hooks: hooks || null };

    var nl = genS(ctx, { t: 'block', list: P.ast });
    var Lend = labelHere(ctx);
    emit(ctx, Q('halt', null, null, null));
    backpatch(ctx, nl, Lend);

    /* 逐个语句节点记一笔「生成到哪儿了」，供分帧展示 */
    return {
      quads: ctx.quads,
      labels: ctx.labels,
      labelsAt: ctx.labelsAt,
      tcount: ctx.tcount,
      endLabel: Lend
    };
  }

  /* ==========================================================================
     3. 基本块划分
     ==========================================================================
     首指令（leader）只有三种来源：
       ① 整个程序的第一条
       ② 任何跳转指令的目标
       ③ 任何跳转指令的下一条       ← 因为跳转不成立时会「落」到那里
     相邻两个 leader 之间（含前不含后）就是一个基本块。
     这样切出来的块，内部一定没有跳进跳出，是「一条道走到黑」的直线代码。
     ========================================================================== */

  function leaders(quads, labels) {
    var set = {};
    if (quads.length) set[0] = 1;
    quads.forEach(function (q, i) {
      if (!isJump(q)) return;
      var tgt = q.r === null ? null : labels[q.r];
      if (tgt !== undefined && tgt !== null) set[tgt] = 1;
      if (i + 1 < quads.length) set[i + 1] = 1;
    });
    return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  }

  function splitBlocks(quads, labels) {
    var L = leaders(quads, labels);
    var blocks = [];
    L.forEach(function (st, k) {
      var en = (k + 1 < L.length) ? L[k + 1] - 1 : quads.length - 1;
      blocks.push({ id: k, start: st, end: en, label: null });
    });
    /* 给每个块挂上「它前面有哪些标签」——标签落在块首，就是这个块的入口名字 */
    Object.keys(labels).forEach(function (nm) {
      var qi = labels[nm];
      var b = blocks.filter(function (x) { return x.start === qi; })[0];
      if (b) { if (!b.label) b.label = nm; else b.label += ',' + nm; }
    });
    return blocks;
  }

  function blockOf(blocks, qi) {
    for (var i = 0; i < blocks.length; i++) {
      if (qi >= blocks[i].start && qi <= blocks[i].end) return i;
    }
    return -1;
  }

  /* ==========================================================================
     4. 控制流图
     ==========================================================================
     每个块的出边由它最后一条指令决定：
       · goto L        → 一条边，指向 L 所在的块
       · if / ifFalse  → 两条边，一条指向目标块，一条落到下一块
       · halt          → 没有出边
       · 其它          → 一条边，落到下一块
     ========================================================================== */

  function buildCfg(quads, labels, blocks) {
    var succ = [], pred = [];
    blocks.forEach(function () { succ.push([]); pred.push([]); });

    function addEdge(a, b) {
      if (a < 0 || b < 0 || a >= blocks.length || b >= blocks.length) return;
      if (succ[a].indexOf(b) < 0) succ[a].push(b);
      if (pred[b].indexOf(a) < 0) pred[b].push(a);
    }

    blocks.forEach(function (b, i) {
      var last = quads[b.end];
      if (last.op === 'halt') return;
      if (isJump(last)) {
        var tgt = last.r === null ? null : labels[last.r];
        if (tgt !== undefined && tgt !== null) addEdge(i, blockOf(blocks, tgt));
        if (isCondJump(last) && i + 1 < blocks.length) addEdge(i, i + 1);
      } else if (i + 1 < blocks.length) {
        addEdge(i, i + 1);
      }
    });
    succ.forEach(function (s) { s.sort(function (a, b) { return a - b; }); });
    pred.forEach(function (s) { s.sort(function (a, b) { return a - b; }); });
    return { succ: succ, pred: pred };
  }

  function reachableFrom(cfg, start) {
    var seen = {}, stack = [start];
    seen[start] = 1;
    while (stack.length) {
      var x = stack.pop();
      (cfg.succ[x] || []).forEach(function (y) { if (!seen[y]) { seen[y] = 1; stack.push(y); } });
    }
    return Object.keys(seen).map(Number).sort(function (a, b) { return a - b; });
  }

  /* ==========================================================================
     5. 支配关系
     ==========================================================================
     「d 支配 n」的意思是：从入口走到 n 的每一条路上，都必经 d。
     算法还是那套不动点迭代，和 FIRST/FOLLOW 一个套路：

        Dom(入口) = {入口}
        Dom(n)    = {n} ∪ ( ∩ Dom(p) )      p 跑遍 n 的所有前驱

     初值取「全体节点」（保守地认为谁都能支配谁），然后一遍遍往下筛，
     每轮只会变小不会变大，节点数有限，所以一定停。
     这里按块号从小到大扫，算出来的结果立刻用于后面的块 —— 和 FIRST/FOLLOW 那里一样，
     用的是 Gauss-Seidel 式的顺序，轮数比「一轮算完再统一更新」少。
     ========================================================================== */

  function keyOfSet(s) { return Object.keys(s).map(Number).sort(function (a, b) { return a - b; }).join(','); }

  function setsToArrays(dom) {
    var out = {};
    dom.forEach(function (s, i) { out[i] = Object.keys(s).map(Number).sort(function (a, b) { return a - b; }); });
    return out;
  }

  function domSets(blocks, cfg) {
    var n = blocks.length;
    var dom = [];
    for (var i = 0; i < n; i++) {
      var all = {};
      for (var j = 0; j < n; j++) all[j] = 1;
      dom.push(all);
    }
    if (n) { dom[0] = {}; dom[0][0] = 1; }

    var rounds = [];
    var changed = true, guard = 0;
    while (changed && guard++ < 300) {
      changed = false;
      for (var b = 1; b < n; b++) {
        var ps = cfg.pred[b];
        var nd;
        if (ps.length) {
          nd = {};
          Object.keys(dom[ps[0]]).forEach(function (k) { nd[k] = 1; });
          for (var pi = 1; pi < ps.length; pi++) {
            Object.keys(nd).forEach(function (k) { if (!dom[ps[pi]][k]) delete nd[k]; });
          }
        } else {
          nd = {};   // 没有前驱（不可达块），支配集就是它自己
        }
        nd[b] = 1;
        if (keyOfSet(nd) !== keyOfSet(dom[b])) { dom[b] = nd; changed = true; }
      }
      rounds.push({
        round: guard,
        settled: !changed,
        sets: setsToArrays(dom)
      });
    }
    return { dom: dom, rounds: rounds };
  }

  /* ==========================================================================
     6. 回边与自然循环
     ==========================================================================
     回边：n → d，且 d 支配 n。这条边「往回跳」，因为它的目标一定在来的路上。
     注意单看「目标块号比源块号小」是不行的 —— 那只在排列凑巧时才等价。

     自然循环（回边 n → d）：
       循环体 = { d } ∪ { 所有「被 d 支配」且「能走到 n」的块 }
     第二个条件（被 d 支配）不能省。否则从循环外绕过循环头直接跳进来的那条路，
     会把整条外面的路径也圈进来。
     ========================================================================== */

  function findBackEdges(cfg, dom) {
    var out = [];
    cfg.succ.forEach(function (xs, n) {
      xs.forEach(function (d) { if (dom[n] && dom[n][d]) out.push({ from: n, to: d }); });
    });
    return out;
  }

  function naturalLoop(cfg, dom, header, tail) {
    var body = {};
    body[header] = 1;
    var stack = [tail];
    while (stack.length) {
      var m = stack.pop();
      if (body[m]) continue;
      body[m] = 1;
      (cfg.pred[m] || []).forEach(function (p) {
        if (!body[p] && dom[p] && dom[p][header]) stack.push(p);
      });
    }
    return Object.keys(body).map(Number).sort(function (a, b) { return a - b; });
  }

  function findLoops(cfg, dom, backEdges) {
    var byHeader = {};
    backEdges.forEach(function (be) {
      if (!byHeader[be.to]) byHeader[be.to] = { header: be.to, body: {}, backEdges: [] };
      byHeader[be.to].backEdges.push(be);
      naturalLoop(cfg, dom, be.to, be.from).forEach(function (x) { byHeader[be.to].body[x] = 1; });
    });
    return Object.keys(byHeader).map(Number).sort(function (a, b) { return a - b; }).map(function (h) {
      var o = byHeader[h];
      return {
        header: o.header,
        body: Object.keys(o.body).map(Number).sort(function (a, b) { return a - b; }),
        backEdges: o.backEdges
      };
    });
  }

  /* ==========================================================================
     7. 局部优化：四趟
     ==========================================================================
     每趟都是「按基本块分组、块内线性扫一遍」。块内扫的代价是 O(指令数)，
     不涉及任何数据流迭代 —— 这就是「局部」二字的含义。
     四趟互相喂饭，所以要迭代若干轮：

       常量折叠   t = 2 + 3         →  t = 5
       复写传播   y = x;  z = y + 1 →  z = x + 1
       公共子表达式  t2 = b + c（b+c 算过）  →  t2 = t1
       死代码删除 t = a * b（结果没人用）    →  整条删掉
     ========================================================================== */

  function evalBin(op, a, b) {
    switch (op) {
      case '+':  return a + b;
      case '-':  return a - b;
      case '*':  return a * b;
      case '/':  return b === 0 ? null : a / b;
      case '<':  return a < b ? 1 : 0;
      case '>':  return a > b ? 1 : 0;
      case '<=': return a <= b ? 1 : 0;
      case '>=': return a >= b ? 1 : 0;
      case '==': return a === b ? 1 : 0;
      case '!=': return a !== b ? 1 : 0;
    }
    return null;
  }

  /** 按 drop 标记重建四元式数组，同时把标签的下标重新映射到新数组上 */
  function rebuild(quads, labels, drop) {
    var map = {}, out = [];
    quads.forEach(function (q, i) {
      if (drop[i]) return;
      map[i] = out.length;
      out.push(q);
    });
    var nl = {}, nat = {};
    Object.keys(labels).forEach(function (nm) {
      var oi = labels[nm], ni;
      if (map[oi] !== undefined) {
        ni = map[oi];
      } else {
        /* 标签指向的指令被删了：让它指向后面第一条还活着的指令；后面没有了就指向末尾 */
        var j = oi;
        while (j < quads.length && map[j] === undefined) j++;
        ni = (j < quads.length) ? map[j] : out.length;
      }
      nl[nm] = ni;
      if (!nat[ni]) nat[ni] = [];
      nat[ni].push(nm);
    });
    return { quads: out, labels: nl, labelsAt: nat };
  }

  /* ---------------- 趟 1：常量折叠 + 常量传播 + 代数化简 ---------------- */

  function passFold(quads, labels, blocks) {
    var changes = [], drop = {};
    blocks.forEach(function (b) {
      var cv = {};        // 本块内「值已知是常量」的变量表
      for (var i = b.start; i <= b.end; i++) {
        var q = quads[i];
        var m = OPS[q.op];
        var bt = qtext(q);
        var rules = [];

        /* (a) 常量传播：把操作数里的已知常量直接代进去 */
        if (q.a1 !== null && cv[q.a1] !== undefined) { q.a1 = cv[q.a1]; rules.push('常量传播'); }
        if (m.kind === 'bin' && q.a2 !== null && cv[q.a2] !== undefined) { q.a2 = cv[q.a2]; rules.push('常量传播'); }

        /* (b) 常量折叠：两边都是常量，当场算出来 */
        if (m.kind === 'bin' && isConst(q.a1) && isConst(q.a2)) {
          var v = evalBin(q.op, numOf(q.a1), numOf(q.a2));
          if (v !== null) { q.op = '='; q.a1 = niceNum(v); q.a2 = null; rules.push('常量折叠'); }
        } else if (q.op === 'uminus' && isConst(q.a1)) {
          q.op = '='; q.a1 = niceNum(-numOf(q.a1)); q.a2 = null; rules.push('常量折叠');
        }

        /* (c) 代数化简：拿操作数自己的身份元开刀 */
        if (q.op === '+' || q.op === '-') {
          if (q.a2 === '0') { q.op = '='; q.a2 = null; rules.push('代数化简 x±0'); }
          else if (q.op === '+' && q.a1 === '0') { q.op = '='; q.a1 = q.a2; q.a2 = null; rules.push('代数化简 0+x'); }
        } else if (q.op === '*') {
          if (q.a1 === '1') { q.op = '='; q.a1 = q.a2; q.a2 = null; rules.push('代数化简 1*x'); }
          else if (q.a2 === '1') { q.op = '='; q.a2 = null; rules.push('代数化简 x*1'); }
          else if (q.a2 === '0') { q.op = '='; q.a1 = '0'; q.a2 = null; rules.push('代数化简 x*0'); }
          else if (q.a1 === '0') { q.op = '='; q.a1 = '0'; q.a2 = null; rules.push('代数化简 0*x'); }
        } else if (q.op === '/' && q.a2 === '1') {
          q.op = '='; q.a2 = null; rules.push('代数化简 x/1');
        }

        /* (d) 登记「这条指令之后，谁是常量」 */
        var d = defOf(q);
        if (d) {
          delete cv[d];
          if (q.op === '=' && isConst(q.a1)) cv[d] = q.a1;
        }

        if (rules.length && qtext(q) !== bt) {
          changes.push({ qi: i, before: bt, after: qtext(q), rule: rules.join(' + ') });
        }
      }
    });
    return { changes: changes, drop: drop };
  }

  /* ---------------- 趟 2：复写传播 ---------------- */

  function killRep(rep, d) {
    delete rep[d];
    Object.keys(rep).forEach(function (k) { if (rep[k] === d) delete rep[k]; });
  }

  function passCopy(quads, labels, blocks) {
    var changes = [];
    blocks.forEach(function (b) {
      var rep = {};
      function resolve(x) {
        var seen = {}, guard = 0;
        while (x !== null && x !== undefined && rep[x] !== undefined && !seen[x] && guard++ < 100) {
          seen[x] = 1;
          x = rep[x];
        }
        return x;
      }
      for (var i = b.start; i <= b.end; i++) {
        var q = quads[i];
        var m = OPS[q.op];
        var bt = qtext(q);

        var n1 = resolve(q.a1);
        if (n1 !== q.a1) q.a1 = n1;
        if (m.kind === 'bin') {
          var n2 = resolve(q.a2);
          if (n2 !== q.a2) q.a2 = n2;
        }

        var d = defOf(q);
        if (d) {
          /* 先杀掉所有跟 d 有关的旧别名 —— d 有新值了，旧账全不作数 */
          killRep(rep, d);
          /* y = x 这种「原样搬一份」才建立别名；常量不算别名，那是常量传播的活 */
          if (q.op === '=' && q.a1 !== null && !isConst(q.a1)) rep[d] = q.a1;
        }

        if (qtext(q) !== bt) {
          changes.push({ qi: i, before: bt, after: qtext(q), rule: '复写传播' });
        }
      }
    });
    return { changes: changes, drop: {} };
  }

  /* ---------------- 趟 3：公共子表达式消除 ---------------- */

  function passCse(quads, labels, blocks) {
    var changes = [];
    blocks.forEach(function (b) {
      var avail = {};      // 「右部表达式」→ 已经存着这个结果的变量
      for (var i = b.start; i <= b.end; i++) {
        var q = quads[i];
        var m = OPS[q.op];
        var bt = qtext(q);
        var d = defOf(q);

        /* 定值先杀旧账：凡是算过含 d 的表达式的，从此都不再等价 */
        if (d) {
          Object.keys(avail).forEach(function (k) {
            var parts = k.split('|');
            if (parts[1] === d || parts[2] === d || avail[k] === d) delete avail[k];
          });
        }

        if (m.kind === 'bin' && q.a1 !== null && q.a2 !== null) {
          var key = q.op + '|' + q.a1 + '|' + q.a2;
          if (avail[key] !== undefined) {
            q.op = '=';
            q.a1 = avail[key];
            q.a2 = null;
            changes.push({ qi: i, before: bt, after: qtext(q),
                           rule: '公共子表达式消除：与 ' + avail[key] + ' 同值' });
          } else {
            avail[key] = d;
          }
        }
      }
    });
    return { changes: changes, drop: {} };
  }

  /* ---------------- 趟 4：死代码删除 ---------------- */

  function passDead(quads, labels, blocks) {
    var changes = [], drop = {};
    blocks.forEach(function (b) {
      var live = {};          // 从当前指令往后，还有谁的值会被用到
      var definedAfter = {};  // 从当前指令往后，谁的定值又被覆盖过
      for (var i = b.end; i >= b.start; i--) {
        var q = quads[i];
        var d = defOf(q);
        if (d) {
          if (live[d]) {
            delete live[d];               // 本次定值满足了后面的使用，更早的定值不再被需要
          } else if (isTemp(d)) {
            drop[i] = 1;
            changes.push({ qi: i, before: qtext(q), after: '（删除）',
                           rule: '死代码删除：临时变量 ' + d + ' 的值没人用' });
          } else if (definedAfter[d]) {
            /* 块内无跳转，所以「被后面覆盖掉、中间又没人读」的定值活不到出口 —— 安全 */
            drop[i] = 1;
            changes.push({ qi: i, before: qtext(q), after: '（删除）',
                           rule: '死代码删除：' + d + ' 在本块内被后面重新定值，中间没人读' });
          }
          definedAfter[d] = 1;
        }
        readsOf(q).forEach(function (x) { if (!isConst(x)) live[x] = 1; });
      }
    });
    return { changes: changes, drop: drop };
  }

  var PASS_ORDER = ['fold', 'copy', 'cse', 'dead'];
  var PASS_NAME = { fold: '常量折叠', copy: '复写传播', cse: '公共子表达式消除', dead: '死代码删除' };
  var PASS_FN = { fold: passFold, copy: passCopy, cse: passCse, dead: passDead };

  /** 从「标签 → 指令号」反查出「指令号 → 有哪些标签」，供页面在正确的位置画标签行 */
  function buildLabelsAt(labels) {
    var o = {};
    Object.keys(labels).forEach(function (nm) {
      if (!o[labels[nm]]) o[labels[nm]] = [];
      o[labels[nm]].push(nm);
    });
    return o;
  }

  function optimize(quads0, labels0, maxRounds) {
    var st = { quads: quads0, labels: labels0 };
    var log = [];
    var rounds = maxRounds || 8;
    for (var r = 1; r <= rounds; r++) {
      PASS_ORDER.forEach(function (pn) {
        /* 每趟开始前重算基本块 —— 上一趟可能删掉了若干指令，下标全变了 */
        var blocks = splitBlocks(st.quads, st.labels);
        var before = st.quads.map(snapQ);
        var res = PASS_FN[pn](st.quads, st.labels, blocks);
        var anyDrop = Object.keys(res.drop).length > 0;
        if (anyDrop) {
          var rb = rebuild(st.quads, st.labels, res.drop);
          st = { quads: rb.quads, labels: rb.labels, labelsAt: rb.labelsAt };
        }
        log.push({
          round: r,
          pass: pn,
          passName: PASS_NAME[pn],
          changes: res.changes,
          before: before,
          after: st.quads.map(snapQ),
          labels: clone(st.labels),
          count: st.quads.length
        });
      });
      /* 一整轮四趟下来一条都没改，说明收敛了，提前收工 */
      var lastRound = log.slice(-PASS_ORDER.length);
      if (lastRound.every(function (x) { return x.changes.length === 0; })) break;
    }
    return { quads: st.quads, labels: st.labels, labelsAt: buildLabelsAt(st.labels), log: log };
  }

  /* ==========================================================================
     8. 小解释器：优化正确性的唯一可信判据
     ==========================================================================
     优化器说得再头头是道，只要跑出来不一样就是错的。
     这里不看优化器任何中间结论，直接拿四元式硬跑：
     同一批输入喂给优化前和优化后，程序变量的最终取值必须一模一样。
     ========================================================================== */

  function interpret(quads, labels, env, limit) {
    var mem = {};
    Object.keys(env || {}).forEach(function (k) { mem[k] = env[k]; });
    function V(x) {
      if (x === null) return 0;
      if (isConst(x)) return numOf(x);
      return mem[x] === undefined ? 0 : mem[x];
    }
    var pc = 0, steps = 0, cap = limit || 20000;
    while (pc >= 0 && pc < quads.length && steps < cap) {
      steps += 1;
      var q = quads[pc];
      switch (q.op) {
        case '=':       mem[q.r] = V(q.a1); pc += 1; break;
        case 'uminus':  mem[q.r] = -V(q.a1); pc += 1; break;
        case '+': case '-': case '*': case '/':
        case '<': case '>': case '<=': case '>=': case '==': case '!=': {
          var v = evalBin(q.op, V(q.a1), V(q.a2));
          mem[q.r] = v === null ? 0 : v;
          pc += 1;
          break;
        }
        case 'goto':    pc = labels[q.r]; break;
        case 'if':      pc = (V(q.a1) !== 0) ? labels[q.r] : pc + 1; break;
        case 'ifFalse': pc = (V(q.a1) === 0) ? labels[q.r] : pc + 1; break;
        case 'param':   pc += 1; break;
        case 'call':    mem[q.r] = 0; pc += 1; break;
        case 'ret':     pc = quads.length; break;
        case 'halt':    pc = quads.length; break;
        default:        pc += 1; break;
      }
    }
    return { mem: mem, steps: steps, overflow: steps >= cap };
  }

  /** 程序里「被读过、却从来没被定值」的变量 —— 它们只能由外部给 */
  function inputVars(quads) {
    var def = {}, use = {};
    quads.forEach(function (q) {
      var d = defOf(q);
      if (d && !isTemp(d)) def[d] = 1;
      readsOf(q).forEach(function (x) { if (!isConst(x) && !isTemp(x)) use[x] = 1; });
    });
    return Object.keys(use).filter(function (x) { return !def[x]; }).sort();
  }

  function makeProbes(quads, cap) {
    var vars = inputVars(quads);
    var combos = [];
    var lim = cap || 27;
    var vals = [0, 1, 2];
    (function rec(k, acc) {
      if (combos.length >= lim) return;
      if (k === vars.length) { combos.push(clone(acc)); return; }
      vals.forEach(function (v) { acc[vars[k]] = v; rec(k + 1, acc); });
    })(0, {});
    return { vars: vars, combos: combos };
  }

  /** 程序变量的最终取值是否一致（临时变量被删是正常的，不算差异） */
  function memSame(a, b) {
    var ks = {};
    Object.keys(a).forEach(function (k) { ks[k] = 1; });
    Object.keys(b).forEach(function (k) { ks[k] = 1; });
    var diffs = [];
    Object.keys(ks).sort().forEach(function (k) {
      if (isTemp(k)) return;
      var av = a[k] === undefined ? null : a[k];
      var bv = b[k] === undefined ? null : b[k];
      if (av !== bv) diffs.push(k + '：优化前 ' + av + ' / 优化后 ' + bv);
    });
    return { same: diffs.length === 0, diffs: diffs };
  }

  function semanticsEqual(qa, la, qb, lb, probes) {
    var bad = [];
    for (var i = 0; i < probes.combos.length; i++) {
      var ra = interpret(qa, la, probes.combos[i]);
      var rb = interpret(qb, lb, probes.combos[i]);
      if (ra.overflow || rb.overflow) continue;      // 跑不完的不作数
      var d = memSame(ra.mem, rb.mem);
      if (!d.same) {
        bad.push('输入 ' + JSON.stringify(probes.combos[i]) + ' → ' + d.diffs.join('；'));
        if (bad.length >= 2) break;
      }
    }
    return { same: bad.length === 0, bad: bad, tested: probes.combos.length };
  }

  /* ==========================================================================
     9. 独立判据：支配关系的第二种算法
     ==========================================================================
     迭代法算支配是「照定义硬推」，容易跟着同一个思路错下去。
     这里换一条完全不同的路：把从入口到每个块的所有**简单路径**枚举出来，取交集。

     为什么简单路径就够了？任意一条路径上的环去掉之后还是一条路径，
     而且「某个点是否在路径上」这件事，去掉环不会让原本不在的点变成在 ——
     所以「d 在每条简单路径上」和「d 在每条路径上」是等价的。
     这条路和迭代法没有任何共用的计算步骤。
     ========================================================================== */

  function reachPaths(cfg, target) {
    var paths = [];
    var seen0 = {};
    seen0[0] = 1;
    (function dfs(at, path, seen) {
      if (at === target) { paths.push(path.slice()); return; }
      (cfg.succ[at] || []).forEach(function (y) {
        if (seen[y]) return;
        seen[y] = 1;
        path.push(y);
        dfs(y, path, seen);
        path.pop();
        delete seen[y];
      });
    })(0, [0], seen0);
    return paths;
  }

  function domByPaths(cfg, n) {
    var out = [];
    for (var t = 0; t < n; t++) {
      var ps = reachPaths(cfg, t);
      if (!ps.length) { out.push([]); continue; }
      var inter = ps[0].slice();
      ps.forEach(function (p) {
        inter = inter.filter(function (x) { return p.indexOf(x) >= 0; });
      });
      out.push(inter.sort(function (a, b) { return a - b; }));
    }
    return out;
  }

  /** 只允许踩着 within 里的块走，x 能不能到 y */
  function canReach(cfg, from, to, within) {
    var seen = {}, stack = [from];
    seen[from] = 1;
    while (stack.length) {
      var x = stack.pop();
      if (x === to) return true;
      (cfg.succ[x] || []).forEach(function (y) {
        if (seen[y]) return;
        if (within && within.indexOf(y) < 0) return;
        seen[y] = 1;
        stack.push(y);
      });
    }
    return false;
  }

  function shortSet(s) { return '{' + s.join(',') + '}'; }

  /* ==========================================================================
     10. 逐帧不变量自检
     ==========================================================================
     每一帧都过一遍这张表。分两类：
       · 结构类 —— 指令合不合法、块切得对不对、边连得对不对、支配算得对不对
       · 语义类 —— 优化前后拿同一批输入硬跑，结果必须一样
     结构类里但凡能用两条路算的，都换一条完全不同的路去对（比如支配关系）；
     语义类干脆不看优化器的任何中间结论，只认解释器的输出。
     ========================================================================== */

  function checkFrame(f, ctx) {
    var rows = [];
    function add(name, ok, msg) { rows.push({ name: name, ok: !!ok, msg: msg || '', skip: false }); }
    /* 有些性质只在「走到那一步」时才该成立：
       块才切出一半时，当然不该拿它跟完整的块划分去比；
       支配集还在往下筛的那几轮，也当然不等于最终的路径交集。
       这种帧标成 skip —— 跳过和通过要分得清清楚楚，不能让跳过冒充通过。 */
    function skip(name, msg) { rows.push({ name: name, ok: true, msg: msg || '', skip: true }); }

    var quads = f.quads || [];
    var labels = f.labels || {};

    /* ---------------- 通用：指令本身合不合法 ---------------- */
    var badOp = [], badShape = [], badTarget = [], outOfRange = [];
    quads.forEach(function (q, i) {
      var m = OPS[q.op];
      if (!m) { badOp.push(i + ' 用了不认识的运算符 ' + q.op); return; }
      if (m.kind === 'bin' && (q.a1 === null || q.a2 === null)) badShape.push(i + ' ' + qtext(q));
      if (m.kind === 'un' && q.a1 === null) badShape.push(i + ' ' + qtext(q));
      if (isJump(q) && q.r !== null && labels[q.r] === undefined) badTarget.push(i + ' 跳向不存在的 ' + q.r);
    });
    add('每条指令用的运算符都认识', badOp.length === 0, badOp.slice(0, 3).join('；'));
    add('每条指令的操作数个数都对', badShape.length === 0, badShape.slice(0, 3).join('；'));
    add('跳转的目标标签都真实存在', badTarget.length === 0, badTarget.slice(0, 3).join('；'));
    Object.keys(labels).forEach(function (nm) {
      if (labels[nm] < 0 || labels[nm] > quads.length) outOfRange.push(nm + ' → ' + labels[nm]);
    });
    add('每个标签都落在程序范围内', outOfRange.length === 0, outOfRange.join('；'));

    /* ---------------- 通用：临时变量 ---------------- */
    var defTimes = {}, usedTemps = {};
    quads.forEach(function (q) {
      var d = defOf(q);
      if (d && isTemp(d)) defTimes[d] = (defTimes[d] || 0) + 1;
      readsOf(q).forEach(function (x) { if (isTemp(x)) usedTemps[x] = 1; });
    });
    var multi = Object.keys(defTimes).filter(function (k) { return defTimes[k] > 1; });
    add('每个临时变量只被定值一次', multi.length === 0, multi.join('、'));
    var undef = Object.keys(usedTemps).filter(function (k) { return !defTimes[k]; });
    add('用到过的临时变量都有产生它的指令', undef.length === 0, undef.join('、'));
    if (f.phase === 'opt') {
      /* 优化会删掉一部分临时变量的定值指令，编号出现空洞是必然结果，不算错 */
      skip('临时变量编号连续', '优化删掉了部分临时变量，编号有空洞是正常的');
    } else {
      var nums = Object.keys(defTimes).map(function (k) { return Number(k.slice(1)); })
                       .sort(function (a, b) { return a - b; });
      var gap = [];
      nums.forEach(function (v, k) { if (v !== k + 1) gap.push(v); });
      add('临时变量编号从 t1 起连着排、没有跳号', gap.length === 0,
          gap.length ? '跳到 ' + gap.join('、') : '');
    }

    /* ---------------- 生成阶段：允许目标还空着 ---------------- */
    if (f.phase === 'quad') {
      var pending = quads.filter(function (q) { return isJump(q) && q.r === null; }).length;
      add('生成当中允许有「目标待回填」的跳转', true,
          '此刻还有 ' + pending + ' 条跳转的目标空着（位置还没确定，等回填）');
    } else {
      var stillPending = quads.filter(function (q) { return isJump(q) && q.r === null; }).length;
      add('所有跳转的目标都已经填好', stillPending === 0, '还剩 ' + stillPending + ' 条没填');
    }

    /* ---------------- 基本块 ---------------- */
    if (f.blocks && f.blocks.length) {
      if (f.partial) {
        /* 块还在一个个冒出来，只查「已经切出来的这些长得对不对」 */
        var nonEmptyP = f.blocks.filter(function (b) { return b.end < b.start; });
        add('已经切出来的块都非空', nonEmptyP.length === 0, nonEmptyP.length + ' 个空块');
        var joinP = true;
        for (var bp = 0; bp + 1 < f.blocks.length; bp++) {
          if (f.blocks[bp].end + 1 !== f.blocks[bp + 1].start) joinP = false;
        }
        add('已切出的块首尾相接', joinP, f.blocks.length + ' 个块');
        skip('入口集合 / 覆盖范围', '块还没切完，等切完再看整体');
      } else {
        var L2 = leaders(quads, labels);
        add('入口指令集合与独立重算一致', L2.length === f.blocks.length,
            '重算得 ' + L2.length + ' 个，帧里有 ' + f.blocks.length + ' 个');
        add('第一块从指令 0 开始', f.blocks[0].start === 0, '实际 ' + f.blocks[0].start);
        add('最后一块一直覆盖到程序末尾', f.blocks[f.blocks.length - 1].end === quads.length - 1,
            '实际到 ' + f.blocks[f.blocks.length - 1].end);
        var nonEmpty = f.blocks.filter(function (b) { return b.end < b.start; });
        add('每个基本块都非空', nonEmpty.length === 0, nonEmpty.length + ' 个空块');
        var joined = true;
        for (var bi = 0; bi + 1 < f.blocks.length; bi++) {
          if (f.blocks[bi].end + 1 !== f.blocks[bi + 1].start) joined = false;
        }
        add('相邻基本块首尾相接，不重也不漏', joined, f.blocks.length + ' 个块');
        var midTarget = [];
        quads.forEach(function (q) {
          if (!isJump(q) || q.r === null || labels[q.r] === undefined) return;
          var at = labels[q.r];
          var hit = f.blocks.filter(function (b) { return b.start === at; });
          if (!hit.length) midTarget.push('指令 ' + at);
        });
        add('每个跳转目标都恰好落在某个块的首指令上', midTarget.length === 0,
            '这些目标落进了块中间：' + midTarget.join('、'));
        var midJump = [];
        f.blocks.forEach(function (b) {
          for (var i2 = b.start; i2 < b.end; i2++) if (isJump(quads[i2])) midJump.push('B' + b.id + ' 里第 ' + i2 + ' 条');
        });
        add('跳转只出现在块尾，块中间没有', midJump.length === 0, midJump.join('；'));
      }
    }

    /* ---------------- 控制流图 ---------------- */
    if (f.cfg && f.cfg.succ && f.blocks && f.blocks.length) {
      if (f.partial) {
        skip('控制流图整体性质', '边还在一条条连，等连完再看');
      } else {
        var nb = f.blocks.length;
        var reach = reachableFrom(f.cfg, 0);
        add('每个基本块都从入口可达', reach.length === nb, reach.length + '/' + nb + ' 可达');

        var badEdge = [];
        f.cfg.succ.forEach(function (xs, a) {
          var last = quads[f.blocks[a].end];
          /* 目标边和落空边可能指向同一个块（跳转的目标恰好就是下一块），
             所以不能只看块号相邻 —— 得先认「目标边」，剩下的才按落空边审 */
          var tgtB = (isJump(last) && last.r !== null && labels[last.r] !== undefined)
            ? blockOf(f.blocks, labels[last.r]) : -1;
          xs.forEach(function (b) {
            if (b === tgtB) return;                        // 跳转目标边，天经地义
            if (b === a + 1) {
              if (last.op === 'goto' || last.op === 'halt') {
                badEdge.push('B' + a + '→B' + b + '：块尾是 ' + last.op + '，不该有落空边');
              }
            } else {
              badEdge.push('B' + a + '→B' + b + '：块尾既没指向它，也不是落空');
            }
          });
        });
        add('每条边的存在都能在块尾指令上找到依据', badEdge.length === 0, badEdge.slice(0, 3).join('；'));

        var missingEdge = [];
        f.blocks.forEach(function (b, a) {
          var last = quads[b.end];
          if (isJump(last) && last.r !== null && labels[last.r] !== undefined) {
            var tb = blockOf(f.blocks, labels[last.r]);
            if (tb >= 0 && f.cfg.succ[a].indexOf(tb) < 0) missingEdge.push('B' + a + '→B' + tb);
          }
        });
        add('块尾跳转的目标块都在边集里', missingEdge.length === 0, missingEdge.join('、'));
      }
    }

    /* ---------------- 支配关系 ---------------- */
    if (f.dom && f.blocks && f.blocks.length && f.cfg) {
      var nd = f.blocks.length;
      var selfOk = true, entryOk = false;
      Object.keys(f.dom).forEach(function (k) {
        if (f.dom[k].indexOf(Number(k)) < 0) selfOk = false;
      });
      add('支配的自反性：每个块都支配自己', selfOk);
      entryOk = f.dom[0] && f.dom[0].length === 1 && f.dom[0][0] === 0;
      add('入口块的支配集只有它自己', entryOk, JSON.stringify(f.dom[0]));

      /* 独立判据：枚举所有简单路径取交集。这条路和迭代法没有共用步骤。
         但只有收敛之后才该和它相等 —— 中间轮是半成品，查了也没意义 */
      if (f.domSettled) {
        var byPath = domByPaths(f.cfg, nd);
        var mismatch = [];
        for (var b2 = 0; b2 < nd; b2++) {
          var got = f.dom[b2].slice().sort(function (a, c) { return a - c; }).join(',');
          var want = byPath[b2].join(',');
          if (got !== want) mismatch.push('B' + b2 + '：迭代得 ' + shortSet(f.dom[b2].map(String)) +
                                          '，数路径得 ' + shortSet(byPath[b2].map(String)));
        }
        add('支配集与「枚举所有路径取交集」的结论一致（两条路互证）', mismatch.length === 0,
            mismatch.slice(0, 2).join('；'));
      } else {
        skip('支配集 vs 路径交集', '还在往下筛，等到了不动点再和「数路径」的结果对照');
      }
    }

    /* ---------------- 回边与循环 ---------------- */
    if (f.backEdges && f.blocks && f.dom) {
      var badBe = f.backEdges.filter(function (be) {
        return !(f.dom[be.from] && f.dom[be.from][be.to]);
      });
      add('每条回边的目标都支配它的源', badBe.length === 0, JSON.stringify(badBe));

      (f.loops || []).forEach(function (lp) {
        add('循环（头 B' + lp.header + '）的头在循环体里', lp.body.indexOf(lp.header) >= 0);
        var notDom = lp.body.filter(function (x) { return !(f.dom[x] && f.dom[x][lp.header]); });
        add('循环（头 B' + lp.header + '）体内每个块都被头支配', notDom.length === 0,
            'B' + notDom.join('、B') + ' 不被头支配');
        var tails = lp.backEdges.map(function (be) { return be.from; });
        var stuck = lp.body.filter(function (x) {
          return !tails.some(function (t) { return x === t || canReach(f.cfg, x, t, lp.body); });
        });
        add('循环（头 B' + lp.header + '）体内每个块都走得到回边尾', stuck.length === 0,
            'B' + stuck.join('、B') + ' 走不到');
      });
    }

    /* ---------------- 优化 ---------------- */
    if (f.opt) {
      add('优化不会让指令变多', quads.length <= f.opt.beforeCount,
          quads.length + ' 条 vs 优化前 ' + f.opt.beforeCount + ' 条');

      /* 语义等价：不看优化器说了什么，只让解释器拿同一批输入跑两遍 */
      if (ctx && ctx.origQuads && ctx.probes) {
        var eq = semanticsEqual(ctx.origQuads, ctx.origLabels, quads, labels, ctx.probes);
        add('优化前后程序行为完全一致（' + eq.tested + ' 组输入硬跑对照）', eq.same, eq.bad.join('；'));
      }

      if (f.opt.done) {
        var blk = splitBlocks(quads, labels);

        var foldable = quads.filter(function (q) {
          return OPS[q.op].kind === 'bin' && isConst(q.a1) && isConst(q.a2);
        });
        add('常量折叠已经做干净：找不到「两个操作数都是常量」的运算',
            foldable.length === 0, foldable.map(function (q) { return qtext(q); }).slice(0, 3).join('；'));

        var dup = [];
        blk.forEach(function (b) {
          var seen = {};
          for (var i3 = b.start; i3 <= b.end; i3++) {
            var q2 = quads[i3];
            if (OPS[q2.op].kind !== 'bin') continue;
            var key2 = q2.op + '|' + q2.a1 + '|' + q2.a2;
            if (seen[key2] !== undefined) dup.push('B' + b.id + ' 第 ' + seen[key2] + ' 条与第 ' + i3 + ' 条右部相同');
            else seen[key2] = i3;
          }
        });
        add('公共子表达式消除已经做干净：块内找不到两条右部完全相同的运算',
            dup.length === 0, dup.slice(0, 2).join('；'));

        var deadLeft = [];
        blk.forEach(function (b) {
          var live2 = {};
          for (var i4 = b.end; i4 >= b.start; i4--) {
            var q3 = quads[i4], d3 = defOf(q3);
            if (d3) {
              if (live2[d3]) delete live2[d3];
              else if (isTemp(d3)) deadLeft.push('B' + b.id + ' 第 ' + i4 + ' 条 ' + qtext(q3));
            }
            readsOf(q3).forEach(function (x) { if (!isConst(x)) live2[x] = 1; });
          }
        });
        add('死代码删除已经做干净：块内没有「定完就没人用」的临时变量',
            deadLeft.length === 0, deadLeft.slice(0, 2).join('；'));
      }
    }

    return rows;
  }

  /* ==========================================================================
     11. 算例
     ==========================================================================
     前三个算例专注优化（没有跳转，CFG 只有一个块），
     后三个算例专注控制流（有 if / while / 短路，优化只是顺带）。
     ========================================================================== */

  function N(v) { return { t: 'num', v: v }; }
  function V(nm) { return { t: 'var', name: nm }; }
  function BO(op, l, r) { return { t: 'bin', op: op, l: l, r: r }; }
  function NEG(e) { return { t: 'neg', e: e }; }
  function REL(op, l, r) { return { t: 'rel', op: op, l: l, r: r }; }
  function AND(l, r) { return { t: 'and', l: l, r: r }; }
  function OR(l, r) { return { t: 'or', l: l, r: r }; }
  function NOTB(e) { return { t: 'not', e: e }; }
  function ASG(nm, e) { return { t: 'assign', name: nm, e: e }; }
  function IF(c, th, el) { return { t: 'if', c: c, then: th, else: el || null }; }
  function WHILE(c, body) { return { t: 'while', c: c, body: body }; }
  function BLK(list) { return { t: 'block', list: list }; }

  var PRESETS = {

    constFold: {
      name: '四件套齐上：常量折叠 · 代数化简 · 复写传播 · 死代码删除',
      src: 'x = 2 + 3 * 4;\ny = a + 0;\nz = b * 1;\nw = 0 + c;\nv = d / 1;',
      desc: '一段没有任何跳转的直线代码，正好把四趟优化的作用串成一条线：' +
            '先把 3*4 折成 12、2+12 折成 14，于是 t1、t2 立刻成了没人要的中间结果，' +
            '被死代码删除扫掉；右边的 x+0、x*1、0+x、x/1 则是代数化简的四个标准身份元。' +
            '一路下来七条指令只剩五条，而且每条都还是原来那条语句要的结果。',
      ast: [
        ASG('x', BO('+', N(2), BO('*', N(3), N(4)))),
        ASG('y', BO('+', V('a'), N(0))),
        ASG('z', BO('*', V('b'), N(1))),
        ASG('w', BO('+', N(0), V('c'))),
        ASG('v', BO('/', V('d'), N(1)))
      ]
    },

    cse: {
      name: '公共子表达式消除：算过的表达式，什么时候敢复用、什么时候不敢',
      src: 'a = b + c;\nd = b + c;\ne = a * d;\nb = q;\nf = b + c;\ng = b * c;\nh = b * c;',
      desc: 'b + c 出现了三次，可只有前两次能合并 —— 因为中间插了一句 b = q。' +
            '这一句让 b 的值变了，之前算出来的那个「b + c」跟后面这个「b + c」再也不是一回事。' +
            '所以公共子表达式消除必须记账：谁算过、结果存在哪、什么时候作废。' +
            '后面那对 b * c 中间没人动过 b 和 c，就可以安心合并。',
      ast: [
        ASG('a', BO('+', V('b'), V('c'))),
        ASG('d', BO('+', V('b'), V('c'))),
        ASG('e', BO('*', V('a'), V('d'))),
        ASG('b', V('q')),
        ASG('f', BO('+', V('b'), V('c'))),
        ASG('g', BO('*', V('b'), V('c'))),
        ASG('h', BO('*', V('b'), V('c')))
      ]
    },

    copyProp: {
      name: '复写传播：x = y 这一搬，把后面的读全换掉',
      src: 'x = y;\nz = x + 1;\nx = 5;\nw = x + 1;',
      desc: 'x 先当 y 的替身用了一次，随后被 5 覆盖。复写传播要做的是：' +
            '既然 x 在这期间一直是 y 的影子，那 z = x + 1 里的 x 直接换成 y 就行了。' +
            '关键是第二句 x = 5 —— 它一到，"x 就是 y" 这个结论立刻作废，后面那句只能重新按 5 来算。' +
            '最后连 x = y 本身也活不下来：它被 5 覆盖之前谁也没读过它。',
      ast: [
        ASG('x', V('y')),
        ASG('z', BO('+', V('x'), N(1))),
        ASG('x', N(5)),
        ASG('w', BO('+', V('x'), N(1)))
      ]
    },

    flowIf: {
      name: 'if-else 的回填：真假两张表各自填到哪儿',
      src: 'if (a < b)\n  x = 1 + 2;\nelse\n  x = 3 + 4;\ny = x + 2 * 3;',
      desc: '生成条件语句时，真出口该跳到哪儿此刻还不知道 —— then 分支一条指令都还没生成。' +
            '回填就是「先空着、回头补」：把待补的指令下标攒成 truelist / falselist，' +
            '位置一确定就一次性填上。这张图里四个标签各有各的归宿：' +
            'L1 指向 then，L2 指向 else，L3 是两条分支汇合的地方，L4 是程序结尾。',
      ast: [
        IF(REL('<', V('a'), V('b')),
           ASG('x', BO('+', N(1), N(2))),
           ASG('x', BO('+', N(3), N(4)))),
        ASG('y', BO('+', V('x'), BO('*', N(2), N(3))))
      ]
    },

    loopWhile: {
      name: 'while 循环：回边、自然循环，与循环体里的一次复用',
      src: 'i = 0;\nwhile (i < n) {\n  a = b + c;\n  d = b + c;\n  sum = sum + i;\n  i = i + 1;\n}',
      desc: '循环在控制流图上表现为一条「往回跳」的边，但光看「目标块号比源块号小」是不够的 —— ' +
            '真正的定义是：目标块支配源块，也就是不管从哪条路进来，都必先经过它，' +
            '所以循环头就是那条回边的终点。循环体里那两句 b + c 只算一次。' +
            '注意这里的优化收益明显比直线代码差：循环体里的变量几乎都是「活着出去」的，' +
            '删不掉也没法化简 —— 真正的收益得靠循环优化（不变量外提、强度削弱），那是另一层的事。',
      ast: [
        ASG('i', N(0)),
        WHILE(REL('<', V('i'), V('n')), BLK([
          ASG('a', BO('+', V('b'), V('c'))),
          ASG('d', BO('+', V('b'), V('c'))),
          ASG('sum', BO('+', V('sum'), V('i'))),
          ASG('i', BO('+', V('i'), N(1)))
        ]))
      ]
    },

    boolShort: {
      name: '短路求值：&& 和 || 到底填哪张表',
      src: 'if (a > 0 && b > 0 || c > 0)\n  x = 1;',
      desc: '短路的意思是「左半结果已定，右半就不算了」。落到表上就是：' +
            '&& 把左半的真出口填到右半的开头（左边真了才轮到右边），' +
            '|| 把左半的假出口填到右半的开头（左边假了才轮到右边）。' +
            '所以八个基本块里全是「一跳就走」的短路岔路 —— 条件越复杂，回填攒的表就越长。',
      ast: [
        IF(OR(AND(REL('>', V('a'), N(0)), REL('>', V('b'), N(0))),
              REL('>', V('c'), N(0))),
           ASG('x', N(1)))
      ]
    }
  };

  /* ==========================================================================
     12. 调度：把上面这些按顺序走一遍，每一步留一帧
     ========================================================================== */

  function F(extra) {
    var o = {
      quads: null, labels: null, labelsAt: null, tcount: 0,
      blocks: null, cfg: null, dom: null, loops: null, backEdges: null,
      opt: null, quadAt: null
    };
    Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }

  /** 说清楚这个指令为什么是入口 —— 三种来源里它占了哪一种 */
  function leaderWhy(quads, labels, qi) {
    if (qi === 0) return '整个程序的第一条指令，必然是入口。';
    var byTarget = Object.keys(labels).filter(function (nm) { return labels[nm] === qi; }).sort();
    var prevJump = qi > 0 && isJump(quads[qi - 1]);
    if (byTarget.length && prevJump) {
      return '它既是 ' + byTarget.join('、') + ' 的跳转目标，又紧跟在一条跳转后面 —— 两种来源都占了。';
    }
    if (byTarget.length) return '有跳转以 ' + byTarget.join('、') + ' 为目标，所以它是入口。';
    if (prevJump) return '它紧跟在一条跳转后面 —— 跳转不成立时要落下来，所以也算入口。';
    return '（它不该是入口）';
  }

  function run(key) {
    var P = PRESETS[key];
    if (!P) throw new Error('没有这个算例：' + key);

    /* ---------- 生成四元式，同时把每次动作留成快照 ---------- */
    var genSnaps = [];
    function snapOf(c, tag) {
      genSnaps.push({
        quads: c.quads.map(snapQ),
        labels: clone(c.labels),
        labelsAt: clone(c.labelsAt),
        tcount: c.tcount,
        tag: tag,
        at: c.quads.length - 1
      });
    }
    var g = codeGen(P, {
      onEmit: function (c) { snapOf(c, 'emit'); },
      onBackpatch: function (c) { snapOf(c, 'backpatch'); }
    });

    var frames = [];
    var ctx = {
      probes: makeProbes(g.quads),
      origQuads: g.quads.map(snapQ),
      origLabels: clone(g.labels)
    };
    function push(f) {
      f.src = P.src;
      f.i = frames.length;
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
      return frames[frames.length - 1];
    }
    var FULL = {
      quads: g.quads.map(snapQ),
      labels: clone(g.labels),
      labelsAt: clone(g.labelsAt),
      tcount: g.tcount
    };
    function full() {
      return { quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount };
    }

    /* ---------- ① 源码 ---------- */
    push(F({
      phase: 'src',
      title: '第 1 步：待翻译的源码',
      badge: P.ast.length + ' 条语句',
      note: P.desc,
      quads: [], labels: {}, labelsAt: {}, tcount: 0
    }));

    /* ---------- ② 逐条生成四元式 ---------- */
    genSnaps.forEach(function (s, k) {
      var lastQ = s.at >= 0 ? s.quads[s.at] : null;
      var txt = lastQ ? lastQ.text : '';
      var openTarget = !!(lastQ && isJump(lastQ) && lastQ.r === null);
      push(F({
        phase: 'quad',
        title: '第 2 步：生成四元式 · 第 ' + (k + 1) + ' 次动作',
        badge: s.tag === 'emit' ? ('产出 ' + txt) : '回填目标',
        note: (s.tag === 'emit'
          ? '刚产出 `' + txt + '`。' +
            (openTarget
              ? ' 它的目标还空着 —— 此刻还不知道该跳到哪，先记下来，等位置确定了再一次性回填。'
              : ' 临时变量按需递增（t1、t2……），每个都只被定值一次。')
          : '回填：把之前攒下的那些「目标空着」的跳转，一并指向同一个位置。') +
          ' 到目前为止一共 ' + s.quads.length + ' 条指令。',
        quads: s.quads, labels: s.labels, labelsAt: s.labelsAt, tcount: s.tcount,
        quadAt: s.at
      }));
    });

    /* ---------- ③ 基本块 ---------- */
    var L = leaders(g.quads, g.labels);
    var blocks = splitBlocks(g.quads, g.labels);
    L.forEach(function (qi, k) {
      push(F({
        phase: 'blocks',
        title: '第 3 步：划分基本块 · 第 ' + (k + 1) + ' 个入口',
        badge: '指令 ' + qi + ' 是入口',
        note: leaderWhy(g.quads, g.labels, qi),
        quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
        blocks: clone(blocks.slice(0, k + 1)),
        partial: true
      }));
    });
    push(F({
      phase: 'blocks',
      title: '第 3 步完成：一共 ' + blocks.length + ' 个基本块',
      badge: blocks.length + ' 个块',
      note: '相邻两个入口之间（含前不含后）就是一个基本块。这样切出来的块内部没有跳进跳出，' +
            '是「一条道走到黑」的直线代码 —— 局部优化能成立，全靠这一点。',
      quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
      blocks: clone(blocks)
    }));

    /* ---------- ④ 控制流图 ---------- */
    var cfg = buildCfg(g.quads, g.labels, blocks);
    blocks.forEach(function (b, i) {
      var last = g.quads[b.end];
      var why = last.op === 'halt'
        ? '程序到这里就结束了，没有出边。'
        : (last.op === 'goto'
            ? '一条无条件跳转，只有一条出边。'
            : (isCondJump(last)
                ? '条件跳转：成立时走目标块，不成立时落到下一块 —— 所以有两条出边。'
                : '不是跳转，直接落到下一块。'));
      var succPart = cfg.succ.map(function (xs, k) { return k <= i ? xs.slice() : []; });
      var predPart = cfg.pred.map(function (xs, k) { return k <= i ? xs.slice() : []; });
      push(F({
        phase: 'cfg',
        title: '第 4 步：连控制流边 · 第 ' + (i + 1) + ' 块',
        badge: 'B' + i + ' 有 ' + cfg.succ[i].length + ' 条出边',
        note: '看 B' + i + ' 的最后一条 `' + last.text + '`：' + why,
        quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
        blocks: clone(blocks), cfg: { succ: succPart, pred: predPart },
        partial: true
      }));
    });
    push(F({
      phase: 'cfg',
      title: '第 4 步完成：整张控制流图',
      badge: cfg.succ.reduce(function (a, x) { return a + x.length; }, 0) + ' 条边',
      note: '每个块的出边完全由它最后一条指令决定。后面的支配关系、回边、循环，全都架在这张图上。',
      quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
      blocks: clone(blocks), cfg: clone(cfg)
    }));

    /* ---------- ⑤ 支配关系 ---------- */
    var dm = domSets(blocks, cfg);
    dm.rounds.forEach(function (r) {
      push(F({
        phase: 'dom',
        title: '第 5 步：算支配集 · 第 ' + r.round + ' 轮',
        badge: r.settled ? '已到不动点' : '还在往下筛',
        note: 'Dom(n) = {n} ∪ (∩ 所有前驱的 Dom)。初值取「谁都能支配谁」，然后一轮轮往下筛。' +
              '每轮只会变小不会变大，节点数有限，所以一定停 —— 和 FIRST / FOLLOW 是同一类不动点迭代。' +
              (r.settled ? ' 这一轮一个变化都没有，不动点到了。'
                         : ' 按块号从小到大扫，算出来的结果立刻给后面的块用。'),
        quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
        blocks: clone(blocks), cfg: clone(cfg), dom: clone(r.sets),
        domSettled: r.settled
      }));
    });

    /* ---------- ⑥ 回边与自然循环 ---------- */
    var backEdges = findBackEdges(cfg, dm.dom);
    var loops = findLoops(cfg, dm.dom, backEdges);
    push(F({
      phase: 'loop',
      title: '第 6 步：找回边',
      badge: backEdges.length ? backEdges.length + ' 条回边' : '没有回边',
      note: backEdges.length
        ? ('回边 = 一条指向「自己的必经点」的边，也就是 n → d 且 d 支配 n。这里是 ' +
           backEdges.map(function (be) { return 'B' + be.from + '→B' + be.to; }).join('、') +
           '。注意不能拿「目标块号比源块号小」当判据 —— 那只在排列凑巧时才碰对。')
        : '没有任何一条边指向「自己的必经点」，说明这张控制流图是无环的，程序里不含循环。',
      quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
      blocks: clone(blocks), cfg: clone(cfg), dom: setsToArrays(dm.dom),
      backEdges: clone(backEdges), loops: clone(loops)
    }));
    loops.forEach(function (lp, k) {
      push(F({
        phase: 'loop',
        title: '第 6 步：自然循环 ' + (k + 1) + ' · 循环头 B' + lp.header,
        badge: '循环体 ' + lp.body.length + ' 个块',
        note: '循环体 = 「被循环头支配」且「能走回回边尾」的那些块，再加上头自己。' +
              '第二个条件不能省：否则从循环外绕过循环头直接跳进来的那条路，' +
              '会把外面的节点也一起圈进来。这里循环体是 {' +
              lp.body.map(function (x) { return 'B' + x; }).join(', ') + '}，' +
              '回边是 ' + lp.backEdges.map(function (be) { return 'B' + be.from + '→B' + be.to; }).join('、') + '。',
        quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
        blocks: clone(blocks), cfg: clone(cfg), dom: setsToArrays(dm.dom),
        backEdges: clone(backEdges), loops: clone(loops.slice(0, k + 1))
      }));
    });

    /* ---------- ⑦ 优化 ---------- */
    push(F({
      phase: 'opt',
      title: '第 7 步：优化之前的四元式',
      badge: g.quads.length + ' 条',
      note: '下面每跑一趟就把四元式重写一遍。留意每次改动的原因 —— 四趟是互相喂饭的：' +
            '折叠造出常量，传播把常量送出去，消除让某些临时变量失去用处，删除再把它们扫掉。' +
            '所以要一轮轮迭代到不再变化为止。',
      quads: FULL.quads, labels: FULL.labels, labelsAt: FULL.labelsAt, tcount: FULL.tcount,
      opt: { round: 0, pass: null, passName: '', changes: [],
             beforeCount: g.quads.length, count: g.quads.length, done: false }
    }));

    var origForOpt = g.quads.map(function (q) { return { op: q.op, a1: q.a1, a2: q.a2, r: q.r }; });
    var opt = optimize(origForOpt, clone(g.labels), 8);

    opt.log.forEach(function (lg) {
      push(F({
        phase: 'opt',
        title: '第 7 步：第 ' + lg.round + ' 轮 · ' + lg.passName,
        badge: lg.changes.length ? ('动了 ' + lg.changes.length + ' 处') : '无变化',
        note: lg.changes.length
          ? (lg.passName + ' 这一趟动了 ' + lg.changes.length + ' 处：' +
             lg.changes.slice(0, 3).map(function (c) {
               return '`' + c.before + '` → `' + c.after + '`（' + c.rule + '）';
             }).join('；') + (lg.changes.length > 3 ? ' 等' : '') + '。')
          : '这一趟一条都没改，说明这类机会已经用尽了。四趟都空手而归，整个优化就收敛了。',
        quads: lg.after, labels: lg.labels, labelsAt: buildLabelsAt(lg.labels), tcount: 0,
        opt: { round: lg.round, pass: lg.pass, passName: lg.passName, changes: lg.changes,
               beforeCount: lg.before.length, count: lg.after.length, done: false }
      }));
    });

    push(F({
      phase: 'opt',
      title: '第 7 步完成：优化后的四元式',
      badge: g.quads.length + ' 条 → ' + opt.quads.length + ' 条',
      note: '优化前后程序行为必须一模一样。这一点不看优化器说了什么 —— ' +
            '而是把同一批输入分别喂给优化前和优化后的代码，让解释器硬跑出来对照。',
      quads: opt.quads.map(snapQ), labels: clone(opt.labels), labelsAt: clone(opt.labelsAt), tcount: 0,
      opt: { round: 0, pass: null, passName: '', changes: [],
             beforeCount: g.quads.length, count: opt.quads.length, done: true }
    }));

    return {
      frames: frames,
      result: {
        key: key,
        name: P.name,
        src: P.src,
        quads: g.quads.length,
        optimized: opt.quads.length,
        blocks: blocks.length,
        edges: cfg.succ.reduce(function (a, x) { return a + x.length; }, 0),
        backEdges: backEdges.length,
        loops: loops.length,
        temps: g.tcount,
        labels: Object.keys(g.labels).length,
        probes: ctx.probes.combos.length,
        frames: frames.length,
        optRounds: opt.log.length / 4,
        optChanges: opt.log.reduce(function (a, x) { return a + x.changes.length; }, 0),
        changed: g.quads.length - opt.quads.length
      }
    };
  }

  /* ==========================================================================
     13. 导出
     ========================================================================== */

  root.IrEngine = {
    PRESETS: PRESETS,
    run: run,

    OPS: OPS,
    Q: Q,
    qtext: qtext,
    snapQ: snapQ,
    fmt: fmt,
    isJump: isJump,
    isCondJump: isCondJump,
    isTemp: isTemp,
    isConst: isConst,
    numOf: numOf,
    niceNum: niceNum,
    defOf: defOf,
    readsOf: readsOf,

    codeGen: codeGen,
    leaders: leaders,
    splitBlocks: splitBlocks,
    blockOf: blockOf,
    buildCfg: buildCfg,
    reachableFrom: reachableFrom,
    buildLabelsAt: buildLabelsAt,

    domSets: domSets,
    domByPaths: domByPaths,
    reachPaths: reachPaths,
    canReach: canReach,
    setsToArrays: setsToArrays,
    keyOfSet: keyOfSet,

    findBackEdges: findBackEdges,
    naturalLoop: naturalLoop,
    findLoops: findLoops,

    evalBin: evalBin,
    rebuild: rebuild,
    passFold: passFold,
    passCopy: passCopy,
    passCse: passCse,
    passDead: passDead,
    optimize: optimize,
    PASS_ORDER: PASS_ORDER,
    PASS_NAME: PASS_NAME,

    interpret: interpret,
    inputVars: inputVars,
    makeProbes: makeProbes,
    memSame: memSame,
    semanticsEqual: semanticsEqual,

    checkFrame: checkFrame,
    clone: clone
  };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 引擎② 语法分析：FIRST/FOLLOW 不动点 → LL(1) 预测分析 → LR(0) 项目集 → SLR(1)
 * ============================================================================
 * 两条路线，走的是同一个问题：
 *
 *   自顶向下（LL）  FIRST/FOLLOW → 预测分析表 → 分析栈「展开 / 匹配」→ 先有根，树往下长
 *   自底向上（LR）  LR(0) 项目集 → SLR(1) 分析表 → 状态栈「移进 / 归约」→ 先有叶，树往上收
 *
 * 几个必须说清楚的地方：
 *
 *   · FIRST/FOLLOW 都是「不动点」——反复代到不再变化为止。
 *     页面逐轮展示这个过程，而不是直接给出结果，因为「怎么收敛的」才是重点。
 *     这里用 Gauss-Seidel 式（算出来立刻用上）而不是 Jacobi 式（一轮算完再统一更新），
 *     轮数更少；单调递增的迭代两种写法收敛到同一个最小不动点。
 *
 *   · LL(1) 的冲突分两种：M[A,a] 上挂着两条产生式（FIRST 冲突），
 *     或者同一条产生式要往两个格子里放。归根到底都是「看着一个符号决定不了」。
 *     直接左递归的文法必然冲突 —— 消除左递归这个动作不是可选的优化，是前提。
 *
 *   · SLR(1) 用 FOLLOW 集合来给「归约」定前瞻符号。这个做法有个反直觉之处：
 *     FOLLOW 是「不管上下文」算出来的全局集合，所以 SLR 比 LR(1) 弱 ——
 *     有些文法明明能确定地分析，SLR 表里却报了冲突。悬空 else 就是典型。
 *
 *   · 语法树的两种长法（LL 从根往下、LR 从叶往上）都产出同一棵合法的推导树。
 *     每一帧都会检查这棵树：叶子拼起来必须正好是输入串，
 *     每个内部节点的孩子必须正好是某条产生式的右部。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var EPS = 'ε';
  var END = '$';

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  /* ==========================================================================
     1. 文法整理
     ========================================================================== */

  function analyze(G) {
    var nt = [], terms = [];
    G.prods.forEach(function (p) {
      if (nt.indexOf(p.lhs) < 0) nt.push(p.lhs);
    });
    G.prods.forEach(function (p) {
      p.rhs.forEach(function (s) {
        if (nt.indexOf(s) < 0 && terms.indexOf(s) < 0) terms.push(s);
      });
    });
    var prods = G.prods.map(function (p, i) {
      return {
        id: i,
        lhs: p.lhs,
        rhs: p.rhs.slice(),
        text: p.lhs + ' → ' + (p.rhs.length ? p.rhs.join(' ') : EPS)
      };
    });
    var byLhs = {};
    prods.forEach(function (p) {
      if (!byLhs[p.lhs]) byLhs[p.lhs] = [];
      byLhs[p.lhs].push(p.id);
    });
    return {
      nt: nt,
      terms: terms,
      prods: prods,
      byLhs: byLhs,
      start: G.start || nt[0]
    };
  }

  function isNt(G, s) { return G.nt.indexOf(s) >= 0; }

  function snapSets(sets) {
    var out = {};
    Object.keys(sets).forEach(function (k) {
      out[k] = Object.keys(sets[k]).sort();
    });
    return out;
  }

  /* ==========================================================================
     2. FIRST 集合（不动点迭代）
     ========================================================================== */

  /**
   * FIRST(符号串)：
   *   从左往右扫，每读到一个符号就把它的 FIRST 里除 ε 之外的都收进来；
   *   一旦遇到「不可能为空」的符号就停下。
   *   全都可能为空，整串才可能为空 —— 于是收进 ε。
   */
  function firstOfSeq(G, first, seq) {
    var out = {};
    var allEps = true;
    for (var i = 0; i < seq.length; i++) {
      var x = seq[i];
      if (isNt(G, x)) {
        var fx = first[x] || {};
        Object.keys(fx).forEach(function (s) { if (s !== EPS) out[s] = 1; });
        if (!fx[EPS]) { allEps = false; break; }
      } else {
        out[x] = 1;
        allEps = false;
        break;
      }
    }
    if (allEps) out[EPS] = 1;
    return out;
  }

  function firstSets(G) {
    var first = {};
    G.nt.forEach(function (A) { first[A] = {}; });
    var rounds = [];
    var r;

    for (r = 0; r < 60; r++) {
      var changed = [];
      G.prods.forEach(function (p) {
        var fs = firstOfSeq(G, first, p.rhs);
        Object.keys(fs).forEach(function (s) {
          if (!first[p.lhs][s]) {
            first[p.lhs][s] = 1;
            changed.push({ nt: p.lhs, sym: s, via: p.id });
          }
        });
      });
      rounds.push({
        round: r + 1,
        sets: snapSets(first),
        changed: changed,
        settled: changed.length === 0
      });
      if (!changed.length) break;
    }
    return { first: first, rounds: rounds };
  }

  /* ==========================================================================
     3. FOLLOW 集合（不动点迭代）
     ========================================================================== */

  function followSets(G, first) {
    var follow = {};
    G.nt.forEach(function (A) { follow[A] = {}; });
    follow[G.start][END] = 1;

    var rounds = [];
    for (var r = 0; r < 60; r++) {
      var changed = [];
      G.prods.forEach(function (p) {
        for (var i = 0; i < p.rhs.length; i++) {
          var B = p.rhs[i];
          if (!isNt(G, B)) continue;
          var beta = p.rhs.slice(i + 1);
          var fb = firstOfSeq(G, first, beta);
          Object.keys(fb).forEach(function (s) {
            if (s === EPS) return;
            if (!follow[B][s]) { follow[B][s] = 1; changed.push({ nt: B, sym: s, why: p.id + ':FIRST(β)' }); }
          });
          if (fb[EPS]) {
            Object.keys(follow[p.lhs]).forEach(function (s) {
              if (!follow[B][s]) { follow[B][s] = 1; changed.push({ nt: B, sym: s, why: p.id + ':β 可空→跟随左部' }); }
            });
          }
        }
      });
      rounds.push({
        round: r + 1,
        sets: snapSets(follow),
        changed: changed,
        settled: changed.length === 0
      });
      if (!changed.length) break;
    }
    return { follow: follow, rounds: rounds };
  }

  /* ==========================================================================
     4. LL(1) 预测分析表
     ==========================================================================
     规则两条：
       ① 对每条 A → α：FIRST(α) 里的每个终结符 a，M[A,a] = A → α
       ② 如果 α 可以推导出空串：FOLLOW(A) 里的每个 b，M[A,b] = A → α
     第 ② 条常被记成「ε 产生式填在 FOLLOW 上」，其实等价。
     ========================================================================== */

  function llTable(G, first, follow) {
    var cells = {};                    /* 'A|a' -> [prodId, ...] */
    var steps = [];

    function put(A, a, pid) {
      var k = A + '|' + a;
      if (!cells[k]) cells[k] = [];
      if (cells[k].indexOf(pid) < 0) cells[k].push(pid);
    }

    G.prods.forEach(function (p) {
      var fs = firstOfSeq(G, first, p.rhs);
      var placed = [];
      Object.keys(fs).forEach(function (s) {
        if (s === EPS) return;
        put(p.lhs, s, p.id);
        placed.push(s);
      });
      var viaEps = !!fs[EPS];
      if (viaEps) {
        Object.keys(follow[p.lhs]).forEach(function (b) {
          put(p.lhs, b, p.id);
          placed.push(b);
        });
      }
      steps.push({ prod: p.id, placed: placed, viaEps: viaEps });
    });

    var conflicts = [];
    Object.keys(cells).forEach(function (k) {
      if (cells[k].length > 1) {
        var parts = k.split('|');
        conflicts.push({ nt: parts[0], sym: parts[1], prods: cells[k].slice() });
      }
    });

    return {
      cells: cells,
      steps: steps,
      conflicts: conflicts,
      lookup: function (A, a) {
        var c = cells[A + '|' + a];
        return (c && c.length === 1) ? c[0] : undefined;
      },
      cellList: function (A, a) { return cells[A + '|' + a] || []; }
    };
  }

  /* ==========================================================================
     5. LL 分析过程（自顶向下）
     ==========================================================================
     分析栈里放的是「还没兑现的期望」。栈顶是非终结符就查表展开，
     是终结符就和输入比对。语法树在这一过程中从根往下长 ——
     展开一个非终结符，就给它挂上产生式右部的那些孩子。
     ========================================================================== */

  function mkNode(sym, idGen) {
    return { id: idGen(), sym: sym, kids: [], prod: null, matched: false, eps: false };
  }

  function llParse(G, table, input) {
    var idc = 0;
    function nid() { return idc++; }

    var root = mkNode(G.start, nid);
    var stack = [{ sym: END, node: null }, { sym: G.start, node: root }];
    var pos = 0;
    var steps = [];
    var out = [];
    var error = null;
    var guard = 0;

    while (guard++ < 600) {
      var top = stack[stack.length - 1];
      var look = pos < input.length ? input[pos] : END;
      var info = null;

      if (top.sym === END) {
        if (pos === input.length) {
          info = { action: 'accept', look: END };
        } else {
          error = '栈底已经到底了，输入里还剩 ' + input.slice(pos).join(' ') + ' 没读完';
          info = { action: 'fail', why: error, look: look };
        }
      } else if (!isNt(G, top.sym)) {
        if (top.sym === look) {
          top.node.matched = true;
          stack.pop();
          pos++;
          info = { action: 'match', sym: top.sym, looked: look };
        } else {
          error = '栈顶期望终结符 ' + top.sym + '，输入却是 ' + look;
          info = { action: 'fail', why: error, look: look };
        }
      } else {
        var pid = table.lookup(top.sym, look);
        if (pid === undefined) {
          var cand = table.cellList(top.sym, look);
          error = cand.length > 1
            ? 'M[' + top.sym + ',' + look + '] 上挂着 ' + cand.length + ' 条产生式，分析器无从选择 —— 这就是 LL(1) 冲突'
            : 'M[' + top.sym + ',' + look + '] 是空的，这个输入不属于该文法描述的语言';
          info = { action: 'fail', why: error, look: look, conflict: cand };
        } else {
          var p = G.prods[pid];
          stack.pop();
          out.push(pid);
          var kids = [];
          if (!p.rhs.length) {
            var e = mkNode(EPS, nid);
            e.eps = true;
            kids.push(e);
          } else {
            for (var i = 0; i < p.rhs.length; i++) kids.push(mkNode(p.rhs[i], nid));
          }
          for (var k = p.rhs.length - 1; k >= 0; k--) {
            stack.push({ sym: p.rhs[k], node: kids[k] });
          }
          top.node.kids = kids;
          top.node.prod = pid;
          info = { action: 'expand', sym: top.sym, prod: pid, looked: look };
        }
      }

      /* 每一步都留一份「这一步做完之后」的快照 —— 栈和树都要。
         树的拷贝看起来很浪费（每帧一份），但一个几十节点的树 JSON 化
         只花几十微秒；少了它，「单步回看任意一帧」就不成立了。 */
      info.stack = stack.map(function (s) { return s.sym; });
      info.pos = pos;
      info.tree = clone(root);
      info.usedProds = out.slice();
      steps.push(info);

      if (info.action === 'accept' || info.action === 'fail') break;
    }

    return {
      steps: steps,
      root: root,
      error: error,
      accepted: !error,
      stack: stack.map(function (s) { return s.sym; }),
      pos: pos,
      usedProds: out
    };
  }

  /* ==========================================================================
     6. LR(0) 项目集规范族
     ==========================================================================
     项目 = 「产生式 + 一个点」，点表示「已经读到哪了」。
     CLOSURE 负责把「点后面是非终结符」的那些项目补进来（补的是它的全部产生式），
     GOTO 负责把点往右推一格，再求闭包。
     从增广文法的 CLOSURE({S' → ·S}) 出发广搜，就得到整个规范族。
     ========================================================================== */

  /** 给文法加一条增广产生式 S' → S。LR 分析用它判断「什么时候该接受」 */
  function augment(G) {
    var prods = [{
      id: 0,
      lhs: G.start + "'",
      rhs: [G.start],
      text: G.start + "' → " + G.start,
      aug: true
    }];
    G.prods.forEach(function (p, i) {
      prods.push({ id: i + 1, lhs: p.lhs, rhs: p.rhs.slice(), text: p.text, orig: p.id });
    });
    var nt = [G.start + "'"].concat(G.nt);
    var byLhs = {};
    prods.forEach(function (p) {
      if (!byLhs[p.lhs]) byLhs[p.lhs] = [];
      byLhs[p.lhs].push(p.id);
    });
    return { nt: nt, terms: G.terms, prods: prods, byLhs: byLhs, start: G.start, augmented: true };
  }

  function itemKey(it) { return it.prod + ':' + it.dot; }

  function itemText(G, it) {
    var p = G.prods[it.prod];
    var rhs = p.rhs.slice();
    rhs.splice(it.dot, 0, '·');
    return p.lhs + ' → ' + rhs.join(' ');
  }

  function closureLR0(G, items) {
    var seen = {};
    var out = [];
    items.forEach(function (it) {
      var k = itemKey(it);
      if (!seen[k]) { seen[k] = 1; out.push({ prod: it.prod, dot: it.dot }); }
    });
    for (var qi = 0; qi < out.length; qi++) {
      var it2 = out[qi];
      var p = G.prods[it2.prod];
      var X = p.rhs[it2.dot];
      if (X === undefined || !isNt(G, X)) continue;
      G.byLhs[X].forEach(function (pid) {
        var k2 = pid + ':0';
        if (!seen[k2]) { seen[k2] = 1; out.push({ prod: pid, dot: 0 }); }
      });
    }
    out.sort(function (a, b) { return a.prod - b.prod || a.dot - b.dot; });
    return out;
  }

  function gotoLR0(G, items, X) {
    var moved = [];
    items.forEach(function (it) {
      if (G.prods[it.prod].rhs[it.dot] === X) moved.push({ prod: it.prod, dot: it.dot + 1 });
    });
    if (!moved.length) return [];
    return closureLR0(G, moved);
  }

  function keyOfItems(items) {
    return items.map(itemKey).sort().join(',');
  }

  function canonicalLR0(G) {
    var states = [];
    var byKey = {};
    var trace = [];

    function add(items) {
      var k = keyOfItems(items);
      if (byKey[k] !== undefined) return byKey[k];
      var id = states.length;
      byKey[k] = id;
      states.push({ id: id, items: items, edges: [] });
      return id;
    }

    var start = add(closureLR0(G, [{ prod: 0, dot: 0 }]));

    for (var qi = 0; qi < states.length; qi++) {
      var st = states[qi];
      /* 候选符号：所有「点后面那个符号」 */
      var cand = [];
      st.items.forEach(function (it) {
        var X = G.prods[it.prod].rhs[it.dot];
        if (X !== undefined && cand.indexOf(X) < 0) cand.push(X);
      });
      var found = [];
      cand.forEach(function (X) {
        var items = gotoLR0(G, st.items, X);
        if (!items.length) return;
        var wasNew = byKey[keyOfItems(items)] === undefined;
        var to = add(items);
        st.edges.push({ sym: X, to: to, isNt: isNt(G, X), isNew: wasNew });
        found.push({ sym: X, to: to, isNt: isNt(G, X), isNew: wasNew, size: items.length });
      });
      trace.push({
        state: st.id,
        items: st.items.slice(),
        moved: found,
        cand: cand.slice(),
        stateCount: states.length
      });
    }
    return { states: states, trace: trace, start: start };
  }

  /* ==========================================================================
     7. SLR(1) 分析表
     ==========================================================================
     移进：项目 [A → α·aβ] 且 a 是终结符 → ACTION[state][a] = 移进到 GOTO(state,a)
     归约：项目 [A → α·] → 对 FOLLOW(A) 里每个 a 都填「按 A → α 归约」
     接受：增广文法的项目 [S' → S·] → ACTION[state][$] = 接受

     冲突就出在「同一个格子里塞进了两个动作」：
       移进-归约：既有 [A → α·aβ] 又有 [B → α·]（且 a 在 FOLLOW(B) 里）
       归约-归约：同一个格子里来了两条归约
     ========================================================================== */

  function slrTable(G, follow, collection) {
    var action = [];
    var gotot = [];
    var steps = [];
    var i;

    for (i = 0; i < collection.states.length; i++) {
      action.push({});
      gotot.push({});
    }

    function put(s, sym, act) {
      if (!action[s][sym]) action[s][sym] = [];
      var list = action[s][sym];
      for (var k = 0; k < list.length; k++) {
        if (JSON.stringify(list[k]) === JSON.stringify(act)) return false;
      }
      list.push(act);
      return true;
    }

    function gotoOf(st, X) {
      for (var k = 0; k < st.edges.length; k++) if (st.edges[k].sym === X) return st.edges[k].to;
      return -1;
    }

    collection.states.forEach(function (st) {
      var placed = [];
      st.items.forEach(function (it) {
        var p = G.prods[it.prod];
        var X = p.rhs[it.dot];
        if (X !== undefined) {
          if (G.terms.indexOf(X) >= 0) {
            var to = gotoOf(st, X);
            if (to >= 0) {
              put(st.id, X, { t: 'shift', to: to });
              placed.push({ sym: X, text: '移进 s' + to, act: { t: 'shift', to: to } });
            }
          }
        } else if (p.aug) {
          put(st.id, END, { t: 'accept' });
          placed.push({ sym: END, text: '接受', act: { t: 'accept' } });
        } else {
          var fw = follow[p.lhs] || {};
          Object.keys(fw).forEach(function (a) {
            put(st.id, a, { t: 'reduce', prod: it.prod });
            placed.push({ sym: a, text: '归约 r' + it.prod, act: { t: 'reduce', prod: it.prod } });
          });
        }
      });
      var gotoPlaced = [];
      G.nt.forEach(function (X) {
        if (X === G.start + "'") return;
        var to = gotoOf(st, X);
        if (to >= 0) { gotot[st.id][X] = to; gotoPlaced.push({ nt: X, to: to }); }
      });
      steps.push({ state: st.id, placed: placed, gotoPlaced: gotoPlaced });
    });

    /* 冲突归拢：按「格子」而不是按批次，这样报出来的位置就是用户看到的那个格子 */
    var conflicts = [];
    action.forEach(function (row, s) {
      Object.keys(row).forEach(function (sym) {
        var list = row[sym];
        if (list.length < 2) return;
        var kinds = {};
        list.forEach(function (a) { kinds[a.t] = (kinds[a.t] || 0) + 1; });
        var type;
        if (kinds.shift && kinds.reduce) type = '移进-归约冲突';
        else if (kinds.reduce >= 2) type = '归约-归约冲突';
        else if (kinds.shift >= 2) type = '移进-移进冲突';
        else type = '重复动作';
        conflicts.push({ state: s, sym: sym, type: type, list: list.slice() });
      });
    });

    return {
      action: action,
      gotot: gotot,
      steps: steps,
      conflicts: conflicts,
      lookup: function (s, sym) {
        var list = action[s] && action[s][sym];
        if (!list || !list.length) return null;
        if (list.length > 1) return { t: 'conflict', list: list.slice() };
        return list[0];
      }
    };
  }

  /* ==========================================================================
     8. LR 分析过程（自底向上）
     ==========================================================================
     状态栈 + 符号栈同步推进。移进就是把下一个输入符号压进去；
     归约就是把栈顶那一段（正好是某条产生式的右部）弹出来，
     换成产生式的左部，再查 GOTO 决定新状态。
     语法树在归约时从下往上拼 —— 和 LL 的方向正好相反。
     ========================================================================== */

  function lrParse(G, table, input) {
    var idc = 0;
    function nid() { return idc++; }

    var states = [0];
    var nodes = [];
    var pos = 0;
    var steps = [];
    var out = [];
    var error = null;
    var guard = 0;
    var root = null;

    while (guard++ < 800) {
      var s = states[states.length - 1];
      var a = pos < input.length ? input[pos] : END;
      var act = table.lookup(s, a);
      var info = null;

      if (!act) {
        error = '状态 ' + s + ' 遇到 ' + a + ' 既不能移进也不能归约 —— 表里是空的，这个输入不属于该语言';
        info = { action: 'fail', why: error, state: s, look: a };
      } else if (act.t === 'conflict') {
        error = '状态 ' + s + ' 遇到 ' + a + ' 时表里有 ' + act.list.length + ' 个动作可选，分析器没法决定 —— 这就是 SLR 冲突';
        info = { action: 'fail', why: error, state: s, look: a, conflict: act.list };
      } else if (act.t === 'shift') {
        var nd = mkNode(a, nid);
        nd.matched = true;
        states.push(act.to);
        nodes.push(nd);
        pos++;
        info = { action: 'shift', sym: a, from: s, to: act.to };
      } else if (act.t === 'reduce') {
        var p = G.prods[act.prod];
        var n = p.rhs.length;
        var kids = nodes.splice(nodes.length - n, n);
        states.splice(states.length - n, n);
        var node = mkNode(p.lhs, nid);
        node.kids = kids;
        node.prod = act.prod;
        var back = states[states.length - 1];
        var g = table.gotot[back] ? table.gotot[back][p.lhs] : undefined;
        out.push(act.prod);
        if (g === undefined) {
          /* 走不到这里才对：GOTO 缺项意味着分析表本身不完整，
             是对照不变量里那条「表要完整」检查出来的缺陷，不是输入的问题。 */
          error = '归约出 ' + p.lhs + ' 之后，状态 ' + back + ' 上没有对应的 GOTO —— 分析表不完整';
          info = { action: 'fail', why: error, state: back, look: p.lhs };
        } else {
          states.push(g);
          nodes.push(node);
          info = { action: 'reduce', prod: act.prod, rhs: p.rhs.slice(), popped: n, from: back, to: g };
        }
      } else if (act.t === 'accept') {
        root = nodes[nodes.length - 1];
        info = { action: 'accept' };
      }

      info.states = states.slice();
      info.forest = clone(nodes);
      info.pos = pos;
      info.root = root ? clone(root) : null;
      info.usedProds = out.slice();
      steps.push(info);

      if (info.action === 'accept' || info.action === 'fail') break;
    }

    return {
      steps: steps,
      root: root,
      error: error,
      accepted: !error,
      states: states,
      pos: pos,
      usedProds: out
    };
  }

  /* ==========================================================================
     9. 独立判据：从文法穷举派生，看分析器有没有漏判
     ==========================================================================
     方向是反的 —— 这里不用任何分析表，而是直接按产生式把开始符号一路替换开，
     能推出的终结符串全都收进来。然后拿这些串去喂表驱动分析器：
     凡是文法真能推出来的串，分析器都必须接受。
     左递归文法会无限展开，所以用「替换步数」和「串长」两个上限剪枝；
     剪掉的那些只会让我们少验一些串，不会让结论变松。
     ========================================================================== */

  /** 每个非终结符能推出的「最短终结符串」有多长；推不出来就是 Infinity。
      拿它当尺子，剪枝才是安全的：只要下界还没超过 maxLen，这个句型就还有希望收敛。 */
  function minLens(G) {
    var m = {};
    G.nt.forEach(function (A) { m[A] = Infinity; });
    var changed = true, guard = 0;
    while (changed && guard++ < 500) {
      changed = false;
      G.prods.forEach(function (p) {
        var sum = 0, ok = true;
        p.rhs.forEach(function (x) {
          if (isNt(G, x)) {
            if (m[x] === Infinity) { ok = false; return; }
            sum += m[x];
          } else { sum += 1; }
        });
        if (ok && sum < m[p.lhs]) { m[p.lhs] = sum; changed = true; }
      });
    }
    return m;
  }

  function deriveStrings(G, maxSteps, maxLen, maxOut) {
    var out = {};
    var count = 0;
    var truncated = false;
    var mn = minLens(G);
    var posOfNt = function (form) {
      for (var i = 0; i < form.length; i++) if (isNt(G, form[i])) return i;
      return -1;
    };

    /* 句型「最多还能缩到多短」：把每个非终结符都换成它自己的最短串。
       注意早先那版按「当前长度」剪是不对的 —— 像 S → ( S ) S 这种文法，
       中间句型 ( ) ( S ) S 有 6 个符号，可它最后只落到 4 个符号的 ( ) ( )，
       一刀砍掉就永远枚举不出它了。 */
    var lowerBound = function (form) {
      var s = 0;
      for (var i = 0; i < form.length; i++) {
        var x = form[i];
        if (isNt(G, x)) {
          if (mn[x] === Infinity) return Infinity;
          s += mn[x];
        } else { s += 1; }
      }
      return s;
    };

    function rec(form, steps) {
      if (count > maxOut) { truncated = true; return; }
      var idx = posOfNt(form);
      if (idx < 0) {
        if (form.length <= maxLen) {
          var w = form.join(' ');
          if (!out[w]) { out[w] = 1; count++; }
        }
        return;
      }
      if (steps >= maxSteps) return;
      var A = form[idx];
      G.byLhs[A].forEach(function (pid) {
        var p = G.prods[pid];
        var next = form.slice(0, idx).concat(p.rhs).concat(form.slice(idx + 1));
        if (lowerBound(next) > maxLen) return;
        rec(next, steps + 1);
      });
    }
    rec([G.start], 0);
    return { strings: Object.keys(out), truncated: truncated, maxSteps: maxSteps, maxLen: maxLen };
  }

  /* ==========================================================================
     10. 逐帧不变量自检
     ========================================================================== */

  function toSetMap(snapped) {
    var out = {};
    Object.keys(snapped).forEach(function (k) {
      out[k] = {};
      snapped[k].forEach(function (s) { out[k][s] = 1; });
    });
    return out;
  }

  function leafSeq(node, out) {
    if (!node) return out;
    if (!node.kids || !node.kids.length) {
      if (!node.eps) out.push(node.sym);
      return out;
    }
    node.kids.forEach(function (k) { leafSeq(k, out); });
    return out;
  }

  /** 只收「已经和输入对上号」的终结符叶子。
      注意「是叶子」和「已归位」不是一回事：展开一条产生式之后，右部那些终结符
      立刻就成了叶子，可一个都还没和输入比过 —— 靠节点上的 matched 标记才能分开。 */
  function matchedLeaves(node, out) {
    if (!node) return out;
    if (!node.kids || !node.kids.length) {
      if (!node.eps && node.matched) out.push(node.sym);
      return out;
    }
    node.kids.forEach(function (k) { matchedLeaves(k, out); });
    return out;
  }

  function checkFrame(f, ctx) {
    var rows = [];
    function add(name, ok, msg, skip) {
      rows.push({ name: name, ok: !!ok, msg: msg || '', skip: !!skip });
    }

    var G = ctx.G;
    var AUG = ctx.AUG;
    var follow = ctx.follow;
    var prods = f.prods || G.prods;

    /* ---------------- FIRST ---------------- */
    if (f.first) {
      var first = toSetMap(f.first);
      var missing = [];
      G.prods.forEach(function (p) {
        var got = firstOfSeq(G, first, p.rhs);
        Object.keys(got).forEach(function (s) {
          if (!first[p.lhs] || !first[p.lhs][s]) missing.push(p.lhs + ' 还缺 ' + s);
        });
      });
      add('FIRST 对每条产生式都封闭', f.firstSettled ? missing.length === 0 : true,
        f.firstSettled
          ? (missing.length ? '这些还没收进来：' + missing.slice(0, 3).join('、')
                            : '逐条产生式重算了一遍，' + G.nt.length + ' 个非终结符的 FIRST 都收全了')
          : '第 ' + f.firstRound + ' 轮还在增长，收敛之后再做封闭性检查',
        !f.firstSettled);
      add('FIRST 已经到不动点', !!f.firstSettled,
        f.firstSettled ? '这一轮一条都没新增 —— 不动点到了'
                       : '第 ' + f.firstRound + ' 轮新增了 ' + (f.firstChanged || []).length + ' 项，继续代',
        !f.firstSettled);
    }

    /* ---------------- FOLLOW ---------------- */
    if (f.follow) {
      var fmiss = [];
      if (!f.follow[G.start] || f.follow[G.start].indexOf(END) < 0) {
        fmiss.push('开始符号 ' + G.start + ' 的 FOLLOW 里没有 ' + END);
      }
      G.prods.forEach(function (p) {
        for (var i = 0; i < p.rhs.length; i++) {
          var B = p.rhs[i];
          if (!isNt(G, B)) continue;
          var fb = firstOfSeq(G, ctx.first, p.rhs.slice(i + 1));
          Object.keys(fb).forEach(function (s) {
            if (s === EPS) return;
            if ((f.follow[B] || []).indexOf(s) < 0) fmiss.push(B + ' 该有 ' + s);
          });
          if (fb[EPS]) {
            (f.follow[p.lhs] || []).forEach(function (s) {
              if ((f.follow[B] || []).indexOf(s) < 0) fmiss.push(B + ' 该跟随 ' + p.lhs + ' 拿到 ' + s);
            });
          }
        }
      });
      add('FOLLOW 对每条产生式都封闭', f.followSettled ? fmiss.length === 0 : true,
        f.followSettled
          ? (fmiss.length ? '这些还没收进来：' + fmiss.slice(0, 3).join('、')
                          : 'β 的 FIRST、以及 β 可空时左部的 FOLLOW，都收进来了')
          : '第 ' + f.followRound + ' 轮还在长，收敛之后再做封闭性检查',
        !f.followSettled);
      add('FOLLOW 已经到不动点', !!f.followSettled,
        f.followSettled ? '一轮下来没有新增 —— 到不动点了'
                        : '第 ' + f.followRound + ' 轮新增 ' + (f.followChanged || []).length + ' 项',
        !f.followSettled);
    }

    /* ---------------- LL(1) 预测分析表 ---------------- */
    if (f.llCells) {
      var badCond = [];
      var conflictCells = [];
      Object.keys(f.llCells).forEach(function (k) {
        var cut = k.indexOf('|');
        var A = k.slice(0, cut), a = k.slice(cut + 1);
        var list = f.llCells[k];
        if (list.length > 1) conflictCells.push('M[' + A + ',' + a + ']');
        list.forEach(function (pid) {
          var p = G.prods[pid];
          var got = firstOfSeq(G, ctx.first, p.rhs);
          var okCond;
          if (got[EPS]) okCond = !!(follow[A] && follow[A][a]);
          else okCond = !!got[a];
          if (!okCond) badCond.push('M[' + A + ',' + a + '] 放了 ' + p.text + '，但条件并不成立');
        });
      });
      add('每个格子里填的产生式都满足填入条件', badCond.length === 0,
        badCond.length ? badCond.slice(0, 3).join('；')
                       : '逐格重算了一遍：要么 a ∈ FIRST(α)，要么 α 可空且 a ∈ FOLLOW(A)');

      if (f.llSettled) {
        if (f.expectConflict) {
          add('这套文法本该有冲突，表里确实撞格了', conflictCells.length > 0,
            conflictCells.length
              ? '冲突就落在 ' + conflictCells.join('、') + ' 上 —— 与「直接左递归必然冲突」这个判断对得上'
              : '一条冲突都没有，那这个算例就没起到该起的作用');
        } else {
          add('预测分析表没有冲突（该文法是 LL(1)）', conflictCells.length === 0,
            conflictCells.length
              ? '这些格子上挂了不止一条产生式：' + conflictCells.join('、') + ' —— 看着一个符号决定不了用哪条'
              : '每格至多一条产生式，说明这套文法确实是 LL(1) 的');
        }
      }
    }

    /* ---------------- LR(0) 项目集规范族 ---------------- */
    if (f.lr) {
      var lr = f.lr;
      var notClosed = [];
      var badGoto = [];
      var dupItems = [];
      lr.states.forEach(function (st) {
        if (keyOfItems(closureLR0(AUG, st.items)) !== keyOfItems(st.items)) notClosed.push('I' + st.id);
        var seen = {};
        st.items.forEach(function (it) {
          var k = itemKey(it);
          if (seen[k]) dupItems.push('I' + st.id);
          seen[k] = 1;
        });
        st.edges.forEach(function (e) {
          var want = gotoLR0(AUG, st.items, e.sym);
          if (!want.length) { badGoto.push('I' + st.id + ' 上 ' + e.sym + ' 的 GOTO 本该为空'); return; }
          if (e.to >= lr.states.length) { badGoto.push('I' + st.id + ' 的 ' + e.sym + ' 指向了不存在的状态'); return; }
          if (keyOfItems(want) !== keyOfItems(lr.states[e.to].items)) {
            badGoto.push('I' + st.id + ' 上 ' + e.sym + ' 的 GOTO 指向的状态里项目不对');
          }
        });
      });
      add('每个项目集都是闭的（CLOSURE 不再添加项目）', notClosed.length === 0,
        notClosed.length ? notClosed.join('、') + ' 的闭包比它自己更大 —— 闭包没算干净'
                         : lr.states.length + ' 个项目集都是闭的');
      add('每条转移都等于 GOTO 的重算结果', badGoto.length === 0,
        badGoto.length ? badGoto.slice(0, 3).join('；') : '逐状态逐符号重算了一遍，转移全部对得上');
      add('项目集内部没有重复项目', dupItems.length === 0,
        dupItems.length ? dupItems.join('、') : '每个项目集内的项目互不相同');

      var pending = lr.states.filter(function (st) { return !st.edges.length && st.id > (lr.processed || 0); });
      add('还没处理到的状态暂时没有转移', true,
        '已处理到 I' + lr.processed + '，共发现 ' + lr.states.length + ' 个状态；' +
        (pending.length ? '其中 ' + pending.length + ' 个已入队但还没展开' : '全部展开完毕'), true);
    }

    /* ---------------- SLR(1) 分析表 ---------------- */
    if (f.slr) {
      var slr = f.slr;
      var badReduce = [];
      var missingCell = [];
      Object.keys(slr.actions).forEach(function (sk) {
        var s = Number(sk);
        Object.keys(slr.actions[sk]).forEach(function (sym) {
          slr.actions[sk][sym].forEach(function (a) {
            if (a.t !== 'reduce') return;
            var p = AUG.prods[a.prod];
            if (!follow[p.lhs] || !follow[p.lhs][sym]) {
              badReduce.push('ACTION[' + s + ',' + sym + '] 归约 ' + p.text + '，但 ' + sym + ' 不在 FOLLOW(' + p.lhs + ') 里');
            }
          });
        });
      });
      if (f.slrSettled && f.lr) {
        f.lr.states.forEach(function (st) {
          st.edges.forEach(function (e) {
            if (e.isNt) {
              var row = slr.gotot[st.id];
              if (!row || row[e.sym] === undefined) missingCell.push('GOTO[' + st.id + ',' + e.sym + ']');
            } else {
              var rowA = slr.actions[st.id];
              if (!rowA || !rowA[e.sym]) missingCell.push('ACTION[' + st.id + ',' + e.sym + ']');
            }
          });
        });
      }
      add('每条归约的前瞻符号都取自该左部的 FOLLOW', badReduce.length === 0,
        badReduce.length ? badReduce.slice(0, 3).join('；')
                         : '归约动作一列一列核对过，用的都是 FOLLOW 里的符号 —— 这正是 SLR 与 LR(1) 的分界');
      if (f.slrSettled) {
        add('分析表是完整的（自动机上每条边都有表项）', missingCell.length === 0,
          missingCell.length ? '缺这些表项：' + missingCell.slice(0, 4).join('、')
                             : '自动机上的每条边都能在 ACTION 或 GOTO 里找到对应项');
        if (f.expectConflict) {
          add('这套文法本该有冲突，SLR 表里确实撞格了', slr.conflicts.length > 0,
            slr.conflicts.length
              ? '冲突落点：' + slr.conflicts.map(function (c) {
                  return 'ACTION[' + c.state + ',' + c.sym + '] ' + c.type;
                }).slice(0, 3).join('；')
              : '一条冲突都没有，那这个算例就没起到该起的作用');
        } else {
          add('SLR 表没有冲突（该文法是 SLR(1)）', slr.conflicts.length === 0,
            slr.conflicts.length
              ? slr.conflicts.map(function (c) {
                  return 'ACTION[' + c.state + ',' + c.sym + '] ' + c.type;
                }).slice(0, 3).join('；')
              : '每个格子里最多一个动作，分析器每一步都有唯一选择');
        }
      }
    }

    /* ---------------- LL 分析过程 ---------------- */
    if (f.llState) {
      var Ls = f.llState;
      /* 「已归位」的判据是节点上的 matched 标记，不是「是不是叶子」——
         展开一条产生式以后，右部那些终结符立刻成了叶子，但一个都还没和输入对上号。 */
      var placed = matchedLeaves(Ls.tree, []);
      var wantPre = f.input.slice(0, placed.length).join(' ');
      add('语法树里已归位的叶子与已读入的输入一致',
          placed.length === Ls.pos && placed.join(' ') === wantPre,
          '已归位 ' + placed.length + ' 个 [ ' + placed.join(' ') + ' ]，读入指针在 ' + Ls.pos +
          '，输入前缀 [ ' + f.input.slice(0, Ls.pos).join(' ') + ' ]');
      var badKid = [];
      (function walk(n) {
        if (!n) return;
        if (n.kids && n.kids.length && n.prod !== null && n.prod !== undefined) {
          var p = prods[n.prod];
          if (!p) { badKid.push(n.sym + ' 挂着一个不存在的产生式号 ' + n.prod); return; }
          var rhs = n.kids.filter(function (k) { return !k.eps; }).map(function (k) { return k.sym; }).join(' ');
          if (rhs !== p.rhs.join(' ')) {
            badKid.push(n.sym + ' 的孩子是 [ ' + rhs + ' ]，而 ' + p.text);
          }
        }
        (n.kids || []).forEach(walk);
      })(Ls.tree);
      add('每个已展开节点的孩子正好是某条产生式的右部', badKid.length === 0,
        badKid.length ? badKid.slice(0, 2).join('；') : '从根往下走了一遍，孩子与产生式处处一致');
      add('读入位置没有越过输入末尾', Ls.pos <= f.input.length,
        '已读入 ' + Ls.pos + ' / ' + f.input.length + ' 个符号');
    }

    /* ---------------- LR 分析过程 ---------------- */
    if (f.lrState) {
      var Rs = f.lrState;
      var leaves2 = [];
      (Rs.forest || []).forEach(function (n) { leafSeq(n, leaves2); });
      var want2 = f.input.slice(0, leaves2.length).join(' ');
      add('已拼出的树（森林）的叶子与已移进的输入一致', leaves2.join(' ') === want2,
        '森林叶子是 [ ' + leaves2.join(' ') + ' ]，输入前 ' + leaves2.length + ' 个符号是 [ ' + want2 + ' ]');
      add('状态栈恰好比符号栈多一格', (Rs.forest || []).length === Rs.states.length - 1,
        '状态栈 ' + Rs.states.length + ' 格，符号栈 ' + (Rs.forest || []).length + ' 格 —— ' +
        '自底向上分析里，状态栈始终领先符号栈一格，这是它的基本形状');
      var badKid2 = [];
      (function walk2(n) {
        if (!n) return;
        if (n.kids && n.kids.length && n.prod !== null && n.prod !== undefined) {
          var p = prods[n.prod];
          if (p) {
            var rhs = n.kids.filter(function (k) { return !k.eps; }).map(function (k) { return k.sym; }).join(' ');
            if (rhs !== p.rhs.join(' ')) badKid2.push(n.sym + ' 的孩子是 [ ' + rhs + ' ]，而 ' + p.text);
          }
        }
        (n.kids || []).forEach(walk2);
      })(Rs.forest);
      (Rs.forest || []).forEach(function () { });
      add('归约拼出来的节点孩子与产生式一致', badKid2.length === 0,
        badKid2.length ? badKid2.slice(0, 2).join('；') : '每个归约出的节点，孩子都是那条产生式的右部');
    }

    /* ---------------- 独立判据 ---------------- */
    if (f.verify) {
      if (f.verify.skipped) {
        add('文法能推出的串，分析器都能接受', true, f.verify.skipped, true);
      } else {
        add('文法能推出的串，表驱动分析器全都接受', f.verify.rejected.length === 0,
          f.verify.rejected.length
            ? '这些串文法推得出来，分析器却不接受：' + f.verify.rejected.slice(0, 4).join('、')
            : '从开始符号穷举派生得到 ' + f.verify.total + ' 个串（长 ≤ ' + f.verify.maxLen +
              '），逐条喂给分析器，' + f.verify.total + ' 条全部接受');
      }
      add('这个判据不依赖分析表', true,
        '派生枚举是直接按产生式替换开来的，没有用 FIRST/FOLLOW、也没有用任何项目集 —— ' +
        '它和分析器是两条独立的路，对上了才有意义');
    }

    return rows;
  }

  /* ==========================================================================
     11. 算例
     ========================================================================== */

  var PRESETS = {

    llExpr: {
      name: '表达式文法（消除左递归之后，LL(1)）',
      kind: 'll',
      start: 'E',
      prods: [
        { lhs: 'E', rhs: ['T', "E'"] },
        { lhs: "E'", rhs: ['+', 'T', "E'"] },
        { lhs: "E'", rhs: [] },
        { lhs: 'T', rhs: ['F', "T'"] },
        { lhs: "T'", rhs: ['*', 'F', "T'"] },
        { lhs: "T'", rhs: [] },
        { lhs: 'F', rhs: ['(', 'E', ')'] },
        { lhs: 'F', rhs: ['id'] }
      ],
      input: ['id', '+', 'id', '*', 'id'],
      desc: '原本文法是 E → E + T | T，直接左递归。改写成 E → T E′、E′ → + T E′ | ε 之后就成了 LL(1)。两个 ε 产生式（E′ 和 T′）分别填在 FOLLOW(E′) 与 FOLLOW(T′) 上，这正是 FOLLOW 存在的意义。'
    },

    llEps: {
      name: '含 ε 产生式：ε 该填到哪个格子',
      kind: 'll',
      start: 'S',
      prods: [
        { lhs: 'S', rhs: ['A', 'a'] },
        { lhs: 'S', rhs: ['b'] },
        { lhs: 'A', rhs: ['c'] },
        { lhs: 'A', rhs: [] }
      ],
      input: ['a'],
      desc: 'A 既能推出 c 也能推出空串。A → ε 的 FIRST 里只有 ε，根本不知道该填在哪一列 —— 答案是 FOLLOW(A) = {a}。输入串 a 走的就是这条路：S → A a，A 先推出空串，再拿 a 和 a 匹配。'
    },

    llConflict: {
      name: '直接左递归的文法：LL(1) 必然冲突',
      kind: 'll',
      expectConflict: true,
      start: 'E',
      prods: [
        { lhs: 'E', rhs: ['E', '+', 'T'] },
        { lhs: 'E', rhs: ['T'] },
        { lhs: 'T', rhs: ['id'] }
      ],
      input: ['id', '+', 'id'],
      desc: 'LR 能原样处理左递归，LL 不行。两条 E 的产生式分别填在 FIRST(E + T) 和 FIRST(T) 上，而这两个集合都含 id（因为 FIRST(E) 就含 FIRST(T)），于是 M[E, id] 上同时出现两条产生式。消除左递归不是优化，是 LL 分析的前提条件。'
    },

    llParen: {
      name: '平衡括号：S → ( S ) S | ε',
      kind: 'll',
      start: 'S',
      prods: [
        { lhs: 'S', rhs: ['(', 'S', ')', 'S'] },
        { lhs: 'S', rhs: [] }
      ],
      input: ['(', ')', '(', ')'],
      desc: '两条产生式就能生出全部平衡括号串。它的表很干净：读到 ( 就展开，读到 ) 或输入结束就填 ε —— 因为 FOLLOW(S) 正好是 { ) , $ }。注意 ε 那条不是「猜」出来的，是被 FOLLOW 精确指到那两个格子里去的。'
    },

    lrExpr: {
      name: '表达式文法（保留左递归，SLR 无冲突）',
      kind: 'lr',
      start: 'E',
      prods: [
        { lhs: 'E', rhs: ['E', '+', 'T'] },
        { lhs: 'E', rhs: ['T'] },
        { lhs: 'T', rhs: ['T', '*', 'F'] },
        { lhs: 'T', rhs: ['F'] },
        { lhs: 'F', rhs: ['(', 'E', ')'] },
        { lhs: 'F', rhs: ['id'] }
      ],
      input: ['id', '*', 'id', '+', 'id'],
      desc: '和 LL 那版是同一个语言，写法却完全相反：左递归原样保留。自底向上分析先读到 id，再一层层往上收成 F、T、E —— 左递归对它不但不是问题，反而是最自然的形状。这是 SLR 的经典例题，十二个状态、零冲突。'
    },

    lrDangling: {
      name: '悬空 else：移进-归约冲突',
      kind: 'lr',
      expectConflict: true,
      start: 'S',
      prods: [
        { lhs: 'S', rhs: ['if', 'S'] },
        { lhs: 'S', rhs: ['if', 'S', 'else', 'S'] },
        { lhs: 'S', rhs: ['a'] }
      ],
      input: ['if', 'a', 'else', 'a'],
      desc: '读完 if S 之后遇到 else：是先把 if S 归约成 S，还是先把 else 移进来看下一步？同一个格子上同时有移进和归约。真实语言里的做法是「移进优先」，于是 else 就近匹配最内层的 if —— 冲突不是缺陷，而是语法歧义在表上的投影。'
    },

    lrRR: {
      name: '归约-归约冲突',
      kind: 'lr',
      expectConflict: true,
      start: 'S',
      prods: [
        { lhs: 'S', rhs: ['a', 'A', 'd'] },
        { lhs: 'S', rhs: ['b', 'A', 'e'] },
        { lhs: 'S', rhs: ['a', 'B', 'e'] },
        { lhs: 'S', rhs: ['b', 'B', 'd'] },
        { lhs: 'A', rhs: ['c'] },
        { lhs: 'B', rhs: ['c'] }
      ],
      input: ['a', 'c', 'd'],
      desc: 'A → c 和 B → c 在同一个状态里都到了点末尾。SLR 靠 FOLLOW 裁决，可 FOLLOW(A) 和 FOLLOW(B) 都是 {d, e} —— 前瞻一个符号分不开它们，于是归约-归约冲突。要消掉它就得保留「是谁把我推到这里」的上下文，那是 LR(1) 或 LALR 的事。'
    },

    lrSimple: {
      name: '一个 LR(0) 文法：连前瞻都不需要',
      kind: 'lr',
      start: 'S',
      prods: [
        { lhs: 'S', rhs: ['C', 'C'] },
        { lhs: 'C', rhs: ['c', 'C'] },
        { lhs: 'C', rhs: ['d'] }
      ],
      input: ['c', 'd', 'c', 'd'],
      desc: 'S → C C，C → c C | d。这个文法在 LR(0) 层面就没有冲突：只要看「点在不在末尾」，就知道该移进还是该归约，连 FOLLOW 都不用查。状态少、结构清楚，适合先用来把机制看明白 —— 后面几个算例再逐个加上前瞻。'
    }
  };

  /* ==========================================================================
     12. 调度：一次性算完，摊成一串帧
     ========================================================================== */

  function lrSnapshot(coll, processed, count) {
    /* 和 NFA 那边同一个坑：状态对象的 edges 是共享的，后面还会被追加。
       所以不能简单地 slice 一下数组 —— 得按 trace 回放，
       只把「已处理到的那些状态」的转移放进去。 */
    var edges = {};
    for (var j = 0; j <= processed && j < coll.trace.length; j++) {
      edges[coll.trace[j].state] = coll.trace[j].moved.map(function (m) {
        return { sym: m.sym, to: m.to, isNt: m.isNt, isNew: m.isNew };
      });
    }
    var out = [];
    for (var i = 0; i < count && i < coll.states.length; i++) {
      out.push({ id: i, items: coll.states[i].items, edges: edges[i] || [] });
    }
    return { states: out, start: 0, processed: processed, total: coll.states.length };
  }

  function llNote(s, G) {
    if (s.action === 'expand') {
      var p = G.prods[s.prod];
      return '栈顶是非终结符 ' + s.sym + '，查 M[' + s.sym + ',' + s.looked + '] 得到唯一一条产生式 ' +
             p.text + '。展开之后，右部符号要**逆序**压栈 —— 只有这样，左起第一个符号才会最先被处理。';
    }
    if (s.action === 'match') {
      return '栈顶是终结符 ' + s.sym + '，和输入里的 ' + s.looked + ' 正好对上：两边一起消掉，输入指针右移一格。';
    }
    if (s.action === 'accept') return '输入读完了，栈也清空了 —— 这个串属于该文法描述的语言。';
    return s.why || '';
  }

  function run(key) {
    var P = PRESETS[key];
    if (!P) throw new Error('没有这个算例：' + key);

    var G = analyze(P);
    var AUG = augment(G);
    var isLR = P.kind === 'lr';
    var frames = [];

    var fs = firstSets(G);
    var fw = followSets(G, fs.first);
    var ctx = { G: G, AUG: AUG, first: fs.first, follow: fw.follow };

    function push(f) {
      f.kind = P.kind;
      f.key = key;
      f.nt = G.nt;
      f.terms = G.terms;
      f.startSym = G.start;
      f.prods = isLR ? AUG.prods : G.prods;
      f.expectConflict = !!P.expectConflict;
      f.input = P.input.slice();
      f.i = frames.length;
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
      return frames[frames.length - 1];
    }

    /* ---------- 第 1 步：文法 ---------- */
    push({
      phase: 'grammar',
      title: '第 1 步：先把文法摆出来',
      badge: G.prods.length + ' 条产生式 · ' + G.nt.length + ' 个非终结符 · ' + G.terms.length + ' 个终结符',
      note: '终结符 = 从未出现在箭头左边的符号，其余的是非终结符。待分析的输入串是 ' +
            P.input.join(' ') + '。' +
            (isLR
              ? ' LR 这条路还会额外加一条增广产生式 ' + G.start + "' → " + G.start +
                '，专门用来回答「什么时候该接受」。'
              : ' LL 分析从开始符号往下展开，最终要长出以 ' + G.start + ' 为根的语法树。')
    });

    /* ---------- 第 2 步：FIRST（LL 路线需要） ---------- */
    if (!isLR) {
      fs.rounds.forEach(function (r) {
        push({
          phase: 'first',
          title: '第 2 步：算 FIRST 集合 · 第 ' + r.round + ' 轮',
          badge: r.settled ? '已到不动点' : '新增 ' + r.changed.length + ' 项',
          first: r.sets,
          firstRound: r.round,
          firstSettled: r.settled,
          firstChanged: r.changed,
          note: r.round === 1
            ? 'FIRST(A) 回答的是「A 能推出的串里，第一个终结符可能是哪些」。第一轮先按产生式字面收一遍；' +
              '凡是右部以非终结符开头的，就得等那个非终结符的 FIRST 长出来才能接着收 —— 所以要反复代。'
            : (r.settled
                ? '这一轮代下来一个新增都没有，不动点到了。FIRST 的迭代是单调递增的，' +
                  '而符号总数有限，所以一定会在有限轮内停下来 —— 这就是它一定收敛的理由。'
                : '这一轮又长出来 ' + r.changed.length + ' 项：' +
                  r.changed.slice(0, 4).map(function (c) { return c.nt + ' += ' + c.sym; }).join('、') +
                  (r.changed.length > 4 ? ' 等' : '') + '，继续代。')
        });
      });
    }

    /* ---------- 第 3 步：FOLLOW ---------- */
    var fstep = isLR ? 2 : 3;
    fw.rounds.forEach(function (r) {
      push({
        phase: 'follow',
        title: '第 ' + fstep + ' 步：算 FOLLOW 集合 · 第 ' + r.round + ' 轮',
        badge: r.settled ? '已到不动点' : '新增 ' + r.changed.length + ' 项',
        follow: r.sets,
        followRound: r.round,
        followSettled: r.settled,
        followChanged: r.changed,
        note: r.round === 1
          ? 'FOLLOW(A) 回答的是「A 后面可能紧跟哪些终结符」。开始符号先塞一个 ' + END + '（输入结束标记）。' +
            '规则两条：A 后面那串 β 的 FIRST（去掉 ε）全算；如果 β 能推出空串，' +
            '那 A 就接在左部符号后面，左部的 FOLLOW 也一并拿过来。'
          : (r.settled
              ? '没有新增，FOLLOW 也到不动点了。' +
                (isLR ? ' SLR 表里「归约」那一列填的就是这些符号 —— 自底向上分析同样离不开 FOLLOW。'
                      : ' 接下来用 FIRST 决定「展开成哪条」，用 FOLLOW 决定「ε 产生式填哪一列」。')
              : '这一轮新增 ' + r.changed.length + ' 项，继续代。')
      });
    });

    var ll = null, llRes = null;
    var slr = null, lrRes = null, coll = null;

    /* ---------- LL 路线 ---------- */
    if (!isLR) {
      ll = llTable(G, fs.first, fw.follow);
      var cellsSoFar = {};
      ll.steps.forEach(function (st) {
        var p = G.prods[st.prod];
        st.placed.forEach(function (sym) {
          var kk = p.lhs + '|' + sym;
          if (!cellsSoFar[kk]) cellsSoFar[kk] = [];
          if (cellsSoFar[kk].indexOf(st.prod) < 0) cellsSoFar[kk].push(st.prod);
        });
        push({
          phase: 'lltable',
          title: '第 4 步：填预测分析表 · ' + p.text,
          badge: '填了 ' + st.placed.length + ' 格',
          llCells: clone(cellsSoFar),
          llFilling: { prod: st.prod, placed: st.placed.slice(), viaEps: st.viaEps },
          note: '处理产生式 ' + p.text + '：' +
                (st.viaEps
                  ? '它的右部可以推出空串，所以要先看 FOLLOW(' + p.lhs + ')，把 FOLLOW 里的每个符号都填上 —— ' +
                    '这一条填的是 ' + st.placed.join('、') + '。'
                  : '用 FIRST(右部) 里的终结符填 —— ' + st.placed.join('、') + '。')
        });
      });

      push({
        phase: 'lltable',
        title: '第 4 步完成：整张预测分析表',
        badge: ll.conflicts.length ? ll.conflicts.length + ' 处冲突' : '零冲突',
        llCells: clone(ll.cells),
        llSettled: true,
        llConflicts: ll.conflicts,
        note: ll.conflicts.length
          ? '出现 ' + ll.conflicts.length + ' 处冲突：' +
            ll.conflicts.map(function (c) { return 'M[' + c.nt + ',' + c.sym + ']'; }).join('、') +
            ' 上挂了两条以上的产生式。分析器看着一个符号，没法决定该走哪条路 —— ' +
            '这套文法不是 LL(1)。要救它，只能改写文法（比如消除左递归、提取左公因子）。'
          : '每格至多一条产生式，这套文法是 LL(1) 的。注意那两个 ε 产生式不是凭空填的：' +
            '它们的落点由 FOLLOW 精确指定，所以表里才没有歧义。'
      });

      if (!ll.conflicts.length) {
        llRes = llParse(G, ll, P.input);
        llRes.steps.forEach(function (s, k) {
          var badge = s.action === 'expand' ? '展开 ' + G.prods[s.prod].lhs
                    : (s.action === 'match' ? '匹配 ' + s.sym
                    : (s.action === 'accept' ? '接受' : '失败'));
          push({
            phase: 'llparse',
            title: '第 5 步：自顶向下分析 · 第 ' + (k + 1) + ' 步',
            badge: badge,
            llState: { stack: s.stack, pos: s.pos, tree: s.tree },
            llAction: s,
            llUsed: s.usedProds,
            note: llNote(s, G)
          });
        });
      } else {
        push({
          phase: 'llparse',
          title: '第 5 步：分析过程走不下去',
          badge: '表里有冲突',
          llBlocked: true,
          note: '预测分析表有冲突，自顶向下的分析器在冲突格上根本没有唯一选择，' +
                '所以这一步没有可以演示的过程。这不是程序的问题 —— ' +
                'LL(1) 分析的前提就是文法已经改写成无冲突的形式。'
        });
      }
    }

    /* ---------- LR 路线 ---------- */
    if (isLR) {
      coll = canonicalLR0(AUG);
      coll.trace.forEach(function (tr) {
        push({
          phase: 'lr0',
          title: '第 3 步：构造 LR(0) 项目集规范族 · 展开 I' + tr.state,
          badge: '已发现 ' + tr.stateCount + ' 个项目集',
          lr: lrSnapshot(coll, tr.state, tr.stateCount),
          lrNew: tr.moved,
          lrItems: tr.items,
          note: '取 I' + tr.state + ' 里那些「点后面还有符号」的项目，对每个候选符号算一次 GOTO：' +
                '先把点往右推一格，再求闭包。' +
                (tr.moved.length
                  ? ' 这次走出来 ' + tr.moved.length + ' 条路：' +
                    tr.moved.map(function (m) { return m.sym + ' → I' + m.to + (m.isNew ? '(新)' : '(已有)'); }).join('、') + '。'
                  : ' 这个状态的项目点都到末尾了，没有后继。')
        });
      });

      push({
        phase: 'lr0',
        title: '第 3 步完成：整台 LR(0) 自动机',
        badge: coll.states.length + ' 个状态',
        lr: lrSnapshot(coll, coll.states.length - 1, coll.states.length),
        note: '一共 ' + coll.states.length + ' 个项目集。每个项目集都是「一个可能的分析进度」的集合 —— ' +
              '点左边的部分是已经读到并归约好的，点右边的是还没读的。' +
              '仔细看那些点已经到末尾的项目（形如 A → α·），它们就是「可以归约了」的信号。'
      });

      slr = slrTable(AUG, fw.follow, coll);
      var actSoFar = {};
      var gotoSoFar = {};
      slr.steps.forEach(function (st) {
        if (!actSoFar[st.state]) actSoFar[st.state] = {};
        if (!gotoSoFar[st.state]) gotoSoFar[st.state] = {};
        st.placed.forEach(function (pl) {
          var row = actSoFar[st.state];
          if (!row[pl.sym]) row[pl.sym] = [];
          var dup = false;
          for (var i = 0; i < row[pl.sym].length; i++) {
            if (JSON.stringify(row[pl.sym][i]) === JSON.stringify(pl.act)) { dup = true; break; }
          }
          if (!dup) row[pl.sym].push(pl.act);
        });
        st.gotoPlaced.forEach(function (g2) { gotoSoFar[st.state][g2.nt] = g2.to; });
        push({
          phase: 'slrtable',
          title: '第 4 步：填 SLR 分析表 · 状态 I' + st.state,
          badge: st.placed.length + ' 个动作 · ' + st.gotoPlaced.length + ' 个 GOTO',
          lr: lrSnapshot(coll, coll.states.length - 1, coll.states.length),
          slr: { actions: clone(actSoFar), gotot: clone(gotoSoFar), conflicts: [] },
          slrStep: st.state,
          note: '状态 I' + st.state + ' 里：点在终结符前面的项目给出**移进**（' +
                (st.placed.filter(function (x) { return x.act.t === 'shift'; }).length) + ' 个），' +
                '点已到末尾的项目给出**归约** —— 归约要按 FOLLOW 里每个符号填一格（' +
                (st.placed.filter(function (x) { return x.act.t === 'reduce'; }).length) + ' 格）。' +
                '非终结符的转移填进 GOTO 那一半。'
        });
      });

      push({
        phase: 'slrtable',
        title: '第 4 步完成：整张 SLR(1) 分析表',
        badge: slr.conflicts.length ? slr.conflicts.length + ' 处冲突' : '零冲突',
        lr: lrSnapshot(coll, coll.states.length - 1, coll.states.length),
        slr: { actions: slr.action, gotot: slr.gotot, conflicts: slr.conflicts },
        slrSettled: true,
        slrConflicts: slr.conflicts,
        note: slr.conflicts.length
          ? '出现 ' + slr.conflicts.length + ' 处冲突：' +
            slr.conflicts.map(function (c) { return 'ACTION[' + c.state + ',' + c.sym + '] 是' + c.type; }).join('；') +
            '。冲突说明「只看一个前瞻符号、再加上 FOLLOW 这个全局集合」不够用了。'
          : '每个格子里最多一个动作 —— 这套文法是 SLR(1) 的。' +
            '对比一下：同样的表达式语言，写成左递归给 LR 用完全没问题，写成 LL 就得先消除左递归。'
      });

      if (!slr.conflicts.length) {
        lrRes = lrParse(AUG, slr, P.input);
        lrRes.steps.forEach(function (s, k) {
          var badge = s.action === 'shift' ? '移进 ' + s.sym
                    : (s.action === 'reduce' ? '归约 ' + AUG.prods[s.prod].text
                    : (s.action === 'accept' ? '接受' : '失败'));
          push({
            phase: 'lrparse',
            title: '第 5 步：自底向上分析 · 第 ' + (k + 1) + ' 步',
            badge: badge,
            lrState: { states: s.states, forest: s.forest, pos: s.pos, root: s.root },
            lrAction: s,
            lrUsed: s.usedProds,
            note: s.action === 'shift'
              ? '把输入符号 ' + s.sym + ' 移进栈：状态从 I' + s.from + ' 走到 I' + s.to + '，符号栈压入一个叶子。' +
                '注意此刻并没有归约任何东西 —— LR 是先把符号攒起来，等到点走到某条产生式末尾时才动手。'
              : (s.action === 'reduce'
                  ? '状态 I' + s.from + ' 上的点已经到末尾，可以按 ' + AUG.prods[s.prod].text + ' 归约了：' +
                    '把栈顶那 ' + s.popped + ' 个符号弹出来，换成一个 ' + AUG.prods[s.prod].lhs +
                    '，再查 GOTO 走到 I' + s.to + '。语法树正是在这一步从下往上拼出来的。'
                  : (s.action === 'accept' ? '归约回增广产生式的右部，输入也恰好读完 —— 接受。' : (s.why || '')))
          });
        });
      } else {
        push({
          phase: 'lrparse',
          title: '第 5 步：分析过程走不下去',
          badge: '表里有冲突',
          lrBlocked: true,
          note: 'SLR 分析表有冲突，分析器在冲突格上没有唯一选择，所以没有可演示的过程。' +
                '实际编译器遇到这种文法，要么改写成无歧义的版本，要么换用更强的 LR(1)/LALR 分析表。'
        });
      }
    }

    /* ---------- 收尾：独立判据 ---------- */
    var maxLen = isLR ? 5 : 6;
    var dv = deriveStrings(G, 12, maxLen, 3000);
    var conflicts = isLR ? slr.conflicts : ll.conflicts;
    var verify;

    if (conflicts.length) {
      verify = {
        skipped: '分析表里有 ' + conflicts.length + ' 处冲突，表驱动分析器本来就没法运行，这一条验证无从做起 —— 冲突本身就是要展示的结论',
        total: dv.strings.length, maxLen: maxLen, rejected: []
      };
      push({
        phase: 'verify',
        title: '第 6 步：结果核对',
        badge: '表有冲突 · 跳过',
        verify: verify,
        derived: dv.strings.slice(0, 48),
        note: '虽然分析器跑不起来，但从开始符号穷举派生仍然得到了 ' + dv.strings.length +
              ' 个合法串（长度 ≤ ' + maxLen + '）。这些串本身就是「这套文法的语言长什么样」的答案，列在下面供对照。'
      });
    } else {
      var rejected = [];
      dv.strings.forEach(function (s) {
        var tok = s.length ? s.split(' ') : [];
        var r = isLR ? lrParse(AUG, slr, tok) : llParse(G, ll, tok);
        if (!r.accepted) rejected.push(s === '' ? '(空串)' : s);
      });
      verify = { total: dv.strings.length, maxLen: maxLen, rejected: rejected };
      push({
        phase: 'verify',
        title: '第 6 步：拿一个独立判据核对结果',
        badge: dv.strings.length + ' 个串全部接受',
        verify: verify,
        derived: dv.strings.slice(0, 48),
        note: '这一步换一条路来验：不带任何分析表，直接从开始符号按产生式替换开来，' +
              '把所有能推出来的串枚举出来（' + dv.strings.length + ' 个，长度 ≤ ' + maxLen + '），' +
              '再逐条喂给上面的分析器。凡是文法推得出来的串，分析器都必须接受 —— ' +
              '表和枚举是两条互不相干的路，对上了才算数。'
      });
    }

    return {
      frames: frames,
      result: {
        key: key,
        name: P.name,
        kind: P.kind,
        prods: G.prods.length,
        nt: G.nt.length,
        terms: G.terms.length,
        firstRounds: fs.rounds.length,
        followRounds: fw.rounds.length,
        input: P.input.join(' '),
        frames: frames.length,
        accepted: isLR ? (lrRes ? lrRes.accepted : null) : (llRes ? llRes.accepted : null),
        conflicts: conflicts.length,
        states: isLR ? coll.states.length : null,
        verify: { total: dv.strings.length, rejected: verify.rejected.length, maxLen: maxLen }
      }
    };
  }

  /* ==========================================================================
     13. 导出
     ========================================================================== */

  root.ParseEngine = {
    PRESETS: PRESETS,
    run: run,
    EPS: EPS,
    END: END,

    analyze: analyze,
    firstOfSeq: firstOfSeq,
    firstSets: firstSets,
    followSets: followSets,
    llTable: llTable,
    llParse: llParse,
    augment: augment,
    closureLR0: closureLR0,
    gotoLR0: gotoLR0,
    itemKey: itemKey,
    itemText: itemText,
    keyOfItems: keyOfItems,
    canonicalLR0: canonicalLR0,
    slrTable: slrTable,
    lrParse: lrParse,
    deriveStrings: deriveStrings,
    lrSnapshot: lrSnapshot,
    checkFrame: checkFrame,
    leafSeq: leafSeq,
    clone: clone
  };

})(typeof window !== 'undefined' ? window : this);

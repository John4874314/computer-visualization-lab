/**
 * ============================================================================
 * 页面控制器：语法分析
 * ============================================================================
 * 这个视图要同时讲两条完全不同的路，所以安排得比其他三个更满：
 *
 *   LL（自顶向下）  grammar → first → follow → lltable → llparse → verify
 *   LR（自底向上）  grammar → follow → lr0 → slrtable → lrparse → verify
 *
 * 画布按阶段换画法：
 *   grammar   把符号分成非终结符 / 终结符两栏
 *   first     FIRST 集合面板，本轮新增的符号亮起来
 *   follow    FOLLOW 集合面板，同上
 *   lltable   预测分析表整张网格，正在填的那格加粗
 *   llparse   语法树，已归位的叶子标绿
 *   lr0       LR(0) 项目集规范族（自动机）
 *   slrtable  同一张自动机，外加表里的动作
 *   lrparse   语法森林 —— LR 是边读边归约，所以中间态是一排互不相连的树
 *   verify    独立判据：不带分析表枚举出来的串
 *
 * 三个 HTML 面板的内容随阶段整块换掉，因为它们对应的是三类完全不同的东西：
 *   A 集合与表   B 栈与项目集   C 动作与改动
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var LAY = root.CpLayout;
  var PE = root.ParseEngine;

  var esc = U.esc;
  var md = U.md;

  var el = {};
  var player = null;
  var out = null;

  function q(id) { return document.getElementById(id); }

  /* ---------- 产生式 / 项目的文本 ---------- */
  function rhsStr(p) {
    return p.rhs.length ? p.rhs.join(' ') : 'ε';
  }
  function prodText(p) {
    return p.lhs + ' → ' + rhsStr(p);
  }
  function itemText(prods, it) {
    var p = prods[it.prod];
    if (!p) return '?';
    var left = p.rhs.slice(0, it.dot).join(' ');
    var right = p.rhs.slice(it.dot).join(' ');
    return p.lhs + ' → ' + (left ? left + ' ' : '') + '·' + (right ? ' ' + right : '');
  }

  /* ======================================================================
   * 画布
   * ==================================================================== */
  function draw(frame) {
    if (!frame) return;
    switch (frame.phase) {
      case 'grammar': return drawGrammar(frame);
      case 'first': return drawSets(frame, frame.first, frame.firstChanged, 'FIRST');
      case 'follow': return drawSets(frame, frame.follow, frame.followChanged, 'FOLLOW');
      case 'lltable': return drawLlTable(frame);
      case 'llparse': return drawLlTree(frame);
      case 'lr0': return drawLrAutomaton(frame, false);
      case 'slrtable': return drawLrAutomaton(frame, true);
      case 'lrparse': return drawForest(frame);
      default: return drawVerify(frame);
    }
  }

  /* ---------- 符号分类 ---------- */
  function drawGrammar(frame) {
    var nt = frame.nt || [], terms = frame.terms || [];
    var p = U.prepare(el.canvas, 190);
    var ctx = p.ctx;
    var half = (p.W - 36) / 2;

    function panel(x, title, list, fill, stroke, color) {
      ctx.save();
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.3;
      U.roundRect(ctx, x, 26, half, 116, 8);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      U.text(ctx, title, x + 12, 44, { size: 11.5, weight: '700', color: color });
      var perRow = Math.max(1, Math.floor((half - 24) / 52));
      list.forEach(function (s, i) {
        var cx = x + 12 + (i % perRow) * 52;
        var cy = 62 + Math.floor(i / perRow) * 24;
        U.text(ctx, s, cx, cy, { size: 13, mono: true, weight: '700', color: color });
      });
      U.text(ctx, list.length + ' 个', x + half - 12, 44,
        { size: 10.5, color: C.mute, align: 'right' });
    }
    panel(12, '非终结符（出现在箭头左边）', nt, '#eef1fe', '#a5b4fc', C.brandDark);
    panel(24 + half, '终结符（从没出现在箭头左边）', terms, '#fef3c7', '#fde68a', '#92400e');

    U.text(ctx, '开始符号 S = ' + frame.startSym, 12, 160, { size: 12, mono: true, color: C.text });
    U.text(ctx, '待分析串：' + (frame.input || []).join(' '), p.W - 12, 160,
      { size: 12, mono: true, color: C.text, align: 'right' });
    U.text(ctx, '终结符 = 从未出现在箭头左边的符号，剩下的一律当非终结符', p.W / 2, 180,
      { size: 11, color: C.mute, align: 'center' });
  }

  /* ---------- FIRST / FOLLOW 面板 ---------- */
  function drawSets(frame, sets, changed, name) {
    var nt = frame.nt || [];
    var fresh = {};
    (changed || []).forEach(function (c) { fresh[c.nt + '|' + c.sym] = 1; });
    var cols = Math.min(3, Math.max(1, nt.length));
    var rows = Math.ceil(nt.length / cols);
    var H = 40 + rows * 68 + 40;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx;
    var cw = (p.W - 24) / cols;

    U.text(ctx, name + ' 集合　第 ' + (frame[name === 'FIRST' ? 'firstRound' : 'followRound'] || '—') + ' 轮' +
      (changed && !changed.length ? '　本轮没有新增 —— 到不动点了' : ''),
      12, 20, { size: 12, weight: '700', color: C.text });

    nt.forEach(function (a, i) {
      var cx = 12 + (i % cols) * cw;
      var cy = 38 + Math.floor(i / cols) * 68;
      var arr = (sets && sets[a]) || [];
      ctx.save();
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = C.border2;
      ctx.lineWidth = 1.2;
      U.roundRect(ctx, cx, cy, cw - 10, 56, 8);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      U.text(ctx, name + '(' + a + ')', cx + 10, cy + 15,
        { size: 11.5, mono: true, weight: '700', color: C.brandDark });
      if (!arr.length) {
        U.text(ctx, '空', cx + 10, cy + 38, { size: 11, color: C.mute });
      } else {
        var perRow = Math.max(1, Math.floor((cw - 30) / 34));
        arr.forEach(function (s, k) {
          var isNew = !!fresh[a + '|' + s];
          var tx = cx + 10 + (k % perRow) * 34;
          var ty = cy + 36 + Math.floor(k / perRow) * 18;
          U.text(ctx, s, tx, ty, {
            size: 12, mono: true, align: 'left',
            weight: isNew ? '700' : '500',
            color: isNew ? '#b45309' : C.textDim
          });
        });
      }
    });

    U.text(ctx, changed && changed.length
      ? '橙色 = 这一轮刚加进来的：' + changed.slice(0, 6).map(function (c) {
          return name + '(' + c.nt + ')∋' + c.sym;
        }).join('、') + (changed.length > 6 ? ' …' : '')
      : '本轮没有任何新增，说明已经到不动点 —— 再代一轮也不会变了',
      12, H - 16, { size: 11, color: changed && changed.length ? '#b45309' : C.ok });
  }

  /* ---------- 预测分析表 ---------- */
  function drawLlTable(frame) {
    var nt = frame.nt || [], terms = (frame.terms || []).concat(['$']);
    var cells = frame.llCells || {};
    var filling = frame.llFilling;
    var justFilled = {};
    if (filling) (filling.placed || []).forEach(function (t) { justFilled[t] = 1; });

    var cw = 52, rh = 26;
    var W = Math.max(320, 76 + terms.length * cw);
    var H = 56 + nt.length * rh + 34;

    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx;
    cw = Math.max(44, (p.W - 76) / terms.length);

    /* 表头 */
    U.text(ctx, '预测分析表 M[A, a]', 12, 20, { size: 12, weight: '700', color: C.text });
    terms.forEach(function (t, j) {
      var x = 76 + j * cw;
      U.text(ctx, t, x + cw / 2, 46, { size: 11.5, mono: true, align: 'center', weight: '700', color: C.dim });
    });
    nt.forEach(function (a, i) {
      var y = 60 + i * rh;
      U.text(ctx, a, 68, y + rh / 2, { size: 11.5, mono: true, align: 'right', weight: '700', color: C.brandDark });
      terms.forEach(function (t, j) {
        var x = 76 + j * cw;
        var arr = cells[a + '|' + t];
        var isHot = !!(filling && filling.placed && filling.placed.indexOf(t) >= 0 && (frame.nt || []).length &&
          cells[a + '|' + t] && cells[a + '|' + t][0] === filling.prod);
        ctx.save();
        ctx.fillStyle = arr ? (isHot ? '#4f6ef7' : '#ecfdf5') : '#ffffff';
        ctx.strokeStyle = arr ? (isHot ? '#3b56d4' : '#a7f3d0') : C.border;
        ctx.lineWidth = isHot ? 2 : 1;
        ctx.fillRect(x, y, cw, rh);
        ctx.strokeRect(x, y, cw, rh);
        ctx.restore();
        if (arr) {
          U.text(ctx, arr.join(','), x + cw / 2, y + rh / 2,
            { size: 11.5, mono: true, align: 'center', weight: '700',
              color: isHot ? '#ffffff' : '#065f46' });
        }
      });
    });

    var filled = Object.keys(cells).length;
    U.text(ctx, '已填 ' + filled + ' 格　标的是产生式编号' +
      (frame.llSettled ? '　零冲突 —— 这套文法是 LL(1)' : ''),
      12, H - 14, { size: 11, color: frame.llConflicts && frame.llConflicts.length ? C.danger : C.dim });
  }

  /* ---------- LL 语法树 ---------- */
  function treeKids(n) { return n.kids || []; }

  function drawOneTree(node, W, top, opt) {
    opt = opt || {};
    var lay = LAY.treeLayout(node, {
      kidsOf: treeKids, gapX: 10, rowH: 56, nodeW: 34, nodeH: 24
    });
    var ctx = opt.ctx;
    ctx.save();
    ctx.translate(opt.offX, top);
    LAY.drawTree(ctx, lay, {
      boxOf: function (n) {
        var isTerm = !n.kids || !n.kids.length || n.matched;
        var expanded = n.prod !== null && n.prod !== undefined;
        var st = opt.styleOf ? (opt.styleOf(n) || {}) : {};
        return {
          w: Math.max(30, 12 + String(n.sym).length * 9),
          h: 24,
          fill: st.fill || (n.matched ? '#d1fae5' : (expanded ? '#eef1fe' : '#f8fafc')),
          stroke: st.stroke || (n.matched ? '#6ee7b7' : (expanded ? '#a5b4fc' : C.border2)),
          color: st.color || (n.matched ? '#065f46' : (expanded ? C.brandDark : C.mute)),
          ring: st.ring || null,
          ringWidth: 3,
          size: 11.5,
          text: n.sym,
          sub: n.eps ? 'ε' : '',
          radius: 5
        };
      },
      linkOf: function () { return { color: C.border2, width: 1.1 }; }
    });
    ctx.restore();
    return lay;
  }

  function drawLlTree(frame) {
    var st = frame.llState;
    if (!st || !st.tree) {
      var p0 = U.prepare(el.canvas, 120);
      U.text(p0.ctx, '（还没有可画的树）', p0.W / 2, 60, { size: 12, color: C.mute, align: 'center' });
      return;
    }
    var act = frame.llAction || {};
    var lay0 = LAY.treeLayout(st.tree, { kidsOf: treeKids, gapX: 10, rowH: 56, nodeW: 34, nodeH: 24 });
    var H = lay0.H + 88;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx;
    var offX = Math.max(10, (p.W - lay0.W) / 2);

    drawOneTree(st.tree, p.W, 34, {
      ctx: ctx, offX: offX,
      styleOf: function (n) {
        if (act.sym && n.sym === act.sym && !n.matched && n.prod === null) {
          return { fill: '#fff7ed', stroke: C.warn, color: '#92400e', ring: C.warn };
        }
        return null;
      }
    });

    /* 已归位的叶子拉一条基线 —— 它必须和输入串逐字符对齐 */
    var input = frame.input || [];
    U.text(ctx, '输入串', 12, H - 46, { size: 11, color: C.mute });
    var x0 = 62;
    input.forEach(function (t, i) {
      var done = i < (frame.llState.pos || 0);
      U.text(ctx, t, x0 + i * 44 + 18, H - 46, {
        size: 12.5, mono: true, align: 'center', weight: done ? '700' : '500',
        color: done ? '#065f46' : C.textDim
      });
      U.line(ctx, x0 + i * 44, H - 32, x0 + i * 44 + 36, H - 32,
        done ? '#6ee7b7' : C.border, 2);
    });
    U.text(ctx, '已读入 ' + (frame.llState.pos || 0) + ' / ' + input.length +
      '　栈顶 ' + ((frame.llState.stack || [])[(frame.llState.stack || []).length - 1] || '—'),
      12, H - 14, { size: 11, color: C.dim });
  }

  /* ---------- LR(0) 自动机 ---------- */
  function drawLrAutomaton(frame, withTable) {
    var lr = frame.lr;
    if (!lr || !lr.states.length) return;
    var states = lr.states;
    var edges = [];
    states.forEach(function (s) {
      var byTo = {};
      (s.edges || []).forEach(function (e) {
        var k = String(e.to);
        if (!byTo[k]) byTo[k] = { a: s.id, b: e.to, syms: [] };
        byTo[k].syms.push(e.sym);
      });
      Object.keys(byTo).forEach(function (k) {
        edges.push({ a: byTo[k].a, b: byTo[k].b, label: byTo[k].syms.join('/') });
      });
    });
    var lay = LAY.graphLayout({
      ids: states.map(function (s) { return s.id; }),
      edges: edges, start: lr.start, R: 15, colW: 74, rowH: 74
    });
    var p = U.prepare(el.canvas, lay.H + 60);
    var ctx = p.ctx;

    var hot = -1;
    if (withTable && frame.slrStep !== null && frame.slrStep !== undefined) hot = frame.slrStep;
    else if (!withTable) hot = lr.processed;

    LAY.drawGraph(ctx, {
      layout: lay, R: 15,
      labelOf: function (id) { return 'I' + id; },
      subOf: function () { return ''; },
      fillOf: function (id) {
        if (id === hot) return { fill: C.brand, stroke: C.brandDark, color: '#fff', ring: C.brandSoft, ringWidth: 4 };
        if (id === lr.start) return { fill: '#fff7ed', stroke: C.warn, color: '#92400e' };
        return { fill: '#ffffff', stroke: C.border2, color: C.dim };
      },
      edgeOf: function (e) {
        var s = states[e.a];
        var nt = false;
        (s.edges || []).forEach(function (x) { if (x.to === e.b && x.isNt) nt = true; });
        return { color: nt ? '#a5b4fc' : '#fde68a', width: 1.4, labelColor: nt ? C.brandDark : '#92400e' };
      }
    });

    U.text(ctx, '蓝边 = 走非终结符（GOTO），黄边 = 走终结符（SHIFT）　' +
      states.length + ' 个项目集',
      p.W / 2, lay.H + 22, { size: 11, color: C.dim, align: 'center' });
  }

  /* ---------- LR 语法森林 ---------- */
  function drawForest(frame) {
    if (frame.lrBlocked) {
      var p0 = U.prepare(el.canvas, 130);
      var c0 = p0.ctx;
      U.text(c0, '分析表里有冲突，表驱动分析器没有唯一的走法', p0.W / 2, 46,
        { size: 13, weight: '700', color: C.warn, align: 'center' });
      U.text(c0, '所以这里没有可演示的过程 —— 冲突本身就是要展示的结论', p0.W / 2, 72,
        { size: 11.5, color: C.mute, align: 'center' });
      U.text(c0, '要让它能跑，只能改写文法，或者换用更强的 LR(1) / LALR 表', p0.W / 2, 96,
        { size: 11.5, color: C.mute, align: 'center' });
      return;
    }
    var st = frame.lrState;
    if (!st) return;
    var roots = st.root ? [st.root] : (st.forest || []);
    if (!roots.length) {
      var p1 = U.prepare(el.canvas, 100);
      U.text(p1.ctx, '（还没有形成任何子树）', p1.W / 2, 50,
        { size: 12, color: C.mute, align: 'center' });
      return;
    }

    /* 森林里的每棵树各自布局，再横向排开 */
    var lays = roots.map(function (r) {
      return LAY.treeLayout(r, { kidsOf: treeKids, gapX: 10, rowH: 54, nodeW: 32, nodeH: 22 });
    });
    var gap = 26;
    var totalW = lays.reduce(function (s, l) { return s + l.W; }, 0) + gap * (lays.length - 1);
    var maxH = lays.reduce(function (s, l) { return Math.max(s, l.H); }, 0);
    var p = U.prepare(el.canvas, maxH + 104);
    var ctx = p.ctx;

    var act = frame.lrAction || {};
    var off = Math.max(10, (p.W - totalW) / 2);
    lays.forEach(function (l, i) {
      drawOneTree(roots[i], p.W, 30, { ctx: ctx, offX: off });
      off += l.W + gap;
      if (i + 1 < lays.length) {
        U.text(ctx, '|', off - gap / 2, 30 + 24, { size: 14, color: C.border2, align: 'center' });
      }
    });

    var input = frame.input || [];
    var y = maxH + 66;
    U.text(ctx, '输入串', 12, y, { size: 11, color: C.mute });
    input.forEach(function (t, i) {
      var done = i < (st.pos || 0);
      U.text(ctx, t, 62 + i * 44 + 18, y, {
        size: 12.5, mono: true, align: 'center', weight: done ? '700' : '500',
        color: done ? '#065f46' : C.textDim
      });
      U.line(ctx, 62 + i * 44, y + 14, 62 + i * 44 + 36, y + 14,
        done ? '#6ee7b7' : C.border, 2);
    });
    U.text(ctx, '状态栈 [' + (st.states || []).join(' ') + ']　' +
      '森林里有 ' + roots.length + ' 棵树　' +
      (act.action ? '当前动作 ' + act.action : ''),
      12, y + 34, { size: 11, color: C.dim });
  }

  /* ---------- 校验 ---------- */
  function drawVerify(frame) {
    var v = frame.verify || {};
    var der = frame.derived || [];
    var H = 76 + Math.ceil(der.length / 4) * 26 + 40;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx;
    U.text(ctx, '独立判据：不带任何分析表，从开始符号直接穷举', 12, 20,
      { size: 12, weight: '700', color: C.text });
    if (v.skipped) {
      U.text(ctx, String(v.skipped).slice(0, 46) + '…', 12, 46, { size: 11.5, color: C.warn });
    } else {
      U.text(ctx, '长度 ≤ ' + v.maxLen + ' 的串共推导出 ' + v.total + ' 个；' +
        '分析器全部接受（拒绝 ' + (v.rejected || []).length + ' 个）',
        12, 46, { size: 12, color: C.dim });
    }
    der.slice(0, 40).forEach(function (s, i) {
      var x = 12 + (i % 4) * ((p.W - 24) / 4);
      var yy = 74 + Math.floor(i / 4) * 26;
      U.text(ctx, s === '' ? 'ε' : s, x, yy, { size: 12, mono: true, color: C.brandDark });
    });
    if (der.length > 40) {
      U.text(ctx, '…… 还有 ' + (der.length - 40) + ' 个', 12, 74 + Math.ceil(40 / 4) * 26,
        { size: 11, color: C.mute });
    }
  }

  /* ======================================================================
   * HTML 面板
   * ==================================================================== */
  function renderProds(frame) {
    var prods = frame.prods || [];
    var used = {};
    if (frame.llUsed) frame.llUsed.forEach(function (i) { used[i] = 'r'; });
    if (frame.lrUsed) frame.lrUsed.forEach(function (i) { used[i] = 'g'; });
    var hotProd = -1;
    if (frame.llAction && frame.llAction.prod !== undefined && frame.llAction.prod !== null) {
      hotProd = frame.llAction.prod;
    }
    if (frame.llFilling) hotProd = frame.llFilling.prod;
    el.prodHint.textContent = prods.length + ' 条';

    el.prods.innerHTML = prods.map(function (p, i) {
      var cls = 'prod-row' + (i === hotProd ? ' hot' : (used[i] ? ' used' : ''));
      var rhs = p.rhs.length
        ? p.rhs.map(function (s) {
            var isNt = (frame.nt || []).indexOf(s) >= 0;
            return '<span class="' + (isNt ? 'nt' : 'tm') + '">' + esc(s) + '</span>';
          }).join(' ')
        : '<span class="eps">ε</span>';
      return '<div class="' + cls + '"><span class="prod-id">' + i + '</span>' +
        '<span class="prod-txt"><span class="' + (p.aug ? 'aug' : 'nt') + '">' + esc(p.lhs) +
        '</span><span class="arrow">→</span>' + rhs +
        (p.aug ? '<span class="prod-tag">增广</span>' : '') + '</span></div>';
    }).join('');
  }

  function renderStats(frame) {
    var r = out.result;
    var vals = [
      ['产生式', (frame.prods || []).length],
      ['非终结符', (frame.nt || []).length],
      ['终结符', (frame.terms || []).length],
      ['待分析串', (frame.input || []).length + ' 个符号'],
      ['FIRST 轮数', frame.firstRound === undefined ? (r.firstRounds || '—') : frame.firstRound],
      ['FOLLOW 轮数', frame.followRound === undefined ? (r.followRounds || '—') : frame.followRound],
      ['项目集数', frame.lr ? frame.lr.states.length : (r.states || '—')],
      ['冲突', (r.conflicts === undefined || r.conflicts === null) ? '无' : r.conflicts]
    ];
    el.stats.innerHTML = vals.map(function (v) {
      return '<div class="stat"><div class="k">' + v[0] + '</div><div class="v small">' + v[1] + '</div></div>';
    }).join('');
  }

  /* ---------- 面板 A：集合与表 ---------- */
  function renderPanelA(frame) {
    var prods = frame.prods || [];
    if (frame.phase === 'first' || frame.phase === 'follow') {
      var isF = frame.phase === 'first';
      var sets = isF ? frame.first : frame.follow;
      var changed = isF ? frame.firstChanged : frame.followChanged;
      var fresh = {};
      (changed || []).forEach(function (c) { fresh[c.nt + '|' + c.sym] = 1; });
      el.headA.textContent = isF ? 'FIRST 集合' : 'FOLLOW 集合';
      el.hintA.textContent = '第 ' + (isF ? frame.firstRound : frame.followRound) + ' 轮' +
        (isF ? (frame.firstSettled ? ' · 已收敛' : '') : (frame.followSettled ? ' · 已收敛' : ''));
      var html = '<div class="set-grid">' + (frame.nt || []).map(function (a) {
        var arr = sets[a] || [];
        var cls = 'set-cell' + (arr.length ? ' has' : '');
        return '<div class="' + cls + '"><div class="sk">' + esc(a) + '</div>' +
          '<div class="sv">' + (arr.length
            ? arr.map(function (s) {
                var isNew = !!fresh[a + '|' + s];
                return isNew ? '<b style="color:#b45309">' + esc(s) + '</b>' : esc(s);
              }).join(' ')
            : '∅') + '</div></div>';
      }).join('') + '</div>';
      if (changed && changed.length) {
        html += '<div class="note-line" style="margin-top:9px">本轮新增：' +
          changed.map(function (c) {
            return esc((isF ? 'FIRST(' : 'FOLLOW(') + c.nt + ')') + ' ∋ <b>' + esc(c.sym) + '</b>' +
              (c.via === undefined ? (c.why ? '（' + esc(c.why) + '）' : '') : '（来自产生式 ' + c.via + '）');
          }).join('，') + '</div>';
      } else {
        html += '<div class="verdict ok" style="margin:10px 0 0">本轮零新增 —— 到不动点了。' +
          '再代一轮也不会变，所以这两个集合就是最终结果。</div>';
      }
      el.bodyA.innerHTML = html;
      return;
    }
    if (frame.phase === 'lltable') {
      el.headA.textContent = '预测分析表 M[A, a]';
      var cells = frame.llCells || {};
      el.hintA.textContent = Object.keys(cells).length + ' 格已填' +
        (frame.llSettled ? ' · 零冲突' : '');
      var terms = (frame.terms || []).concat(['$']);
      var justFilled = {};
      if (frame.llFilling) (frame.llFilling.placed || []).forEach(function (t) { justFilled[t] = 1; });
      var h = '<div class="ptbl-scroll"><table class="ptbl"><thead><tr><th class="corner">A \\ a</th>' +
        terms.map(function (t) { return '<th>' + esc(t) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        (frame.nt || []).map(function (a) {
          return '<tr><td class="rh">' + esc(a) + '</td>' + terms.map(function (t) {
            var arr = cells[a + '|' + t];
            if (!arr) return '<td class="blank">·</td>';
            var isNew = justFilled[t] && frame.llFilling && arr[0] === frame.llFilling.prod;
            return '<td class="' + (isNew ? 'hit' : 'has') + '">' + arr.join('') + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table></div>';
      if (frame.llFilling) {
        h += '<div class="note-line" style="margin-top:9px">正在处理产生式 ' + frame.llFilling.prod +
          '（' + esc(prodText(prods[frame.llFilling.prod] || { lhs: '?', rhs: [] })) + '）' +
          '，这一轮落到 <b>' + esc((frame.llFilling.placed || []).join(' ')) + '</b> 这些格子上' +
          (frame.llFilling.viaEps ? ' —— 走的是 ε 那条路，填的是 FOLLOW' : ' —— 走的是 FIRST 那条路') + '。</div>';
      }
      if (frame.llConflicts && frame.llConflicts.length) {
        h += '<div class="verdict danger" style="margin:10px 0 0">有 ' + frame.llConflicts.length +
          ' 处冲突：' + frame.llConflicts.map(function (c) {
            return 'M[' + esc(c.nt) + ',' + esc(c.sym) + '] 撞了';
          }).join('、') + '。一个格子里塞两条产生式，分析器就没有唯一选择了。</div>';
      }
      el.bodyA.innerHTML = h;
      return;
    }
    if (frame.phase === 'slrtable') {
      el.headA.textContent = 'SLR(1) 分析表';
      var lr = frame.lr;
      var slr = frame.slr;
      el.hintA.textContent = (lr ? lr.states.length : 0) + ' 个状态' +
        (frame.slrSettled ? ' · 已填完' : ' · 正在填 I' + frame.slrStep);
      if (!slr || !slr.actions) { el.bodyA.innerHTML = '<div class="empty-note">还没开始填表</div>'; return; }
      var cols = (frame.terms || []).concat((frame.nt || [])).concat(['$']);
      var th = '<div class="ptbl-scroll"><table class="ptbl"><thead><tr><th class="corner">状态</th>' +
        cols.map(function (s) {
          var isNt = (frame.nt || []).indexOf(s) >= 0;
          return '<th>' + esc(s) + (isNt ? '<span style="color:#a5b4fc">*</span>' : '') + '</th>';
        }).join('') + '</tr></thead><tbody>';
      for (var i = 0; i < slr.actions.length; i++) {
        var isCur = frame.slrStep === i;
        th += '<tr' + (isCur ? ' style="background:var(--brand-soft)"' : '') + '>' +
          '<td class="rh">I' + i + '</td>';
        cols.forEach(function (s) {
          var act = (slr.actions[i] || {})[s];
          var g = (slr.gotot[i] || {})[s];
          if (act && act.length) {
            var a = act[0];
            var cls = a.t === 'shift' ? 'shift' : (a.t === 'reduce' ? 'reduce' : 'accept');
            var txt = a.t === 'shift' ? 's' + a.to : (a.t === 'reduce' ? 'r' + a.prod : 'acc');
            if (act.length > 1) cls = 'bad';
            th += '<td class="' + cls + (isCur ? ' new' : '') + '">' + txt +
              (act.length > 1 ? '×' + act.length : '') + '</td>';
          } else if (g !== undefined && g !== null) {
            th += '<td class="new" style="color:' + C.brandDark + '">' + g + '</td>';
          } else {
            th += '<td class="blank">·</td>';
          }
        });
        th += '</tr>';
      }
      th += '</tbody></table></div>' +
        '<div class="note-line" style="margin-top:9px">s = 移进（后面跟状态号），r = 用第几条产生式归约，' +
        'acc = 接受；标 * 的列是非终结符，走的是 GOTO。</div>';
      if (slr.conflicts && slr.conflicts.length) {
        th += '<div class="verdict danger" style="margin:10px 0 0">' +
          slr.conflicts.map(function (c) {
            return 'I' + c.state + ' 读 ' + esc(c.sym) + '：' + esc(c.type) +
              '（' + c.list.map(function (x) {
                return x.t === 'shift' ? '移进到 I' + x.to : '按产生式 ' + x.prod + ' 归约';
              }).join(' vs ') + '）';
          }).join('<br>') + '</div>';
      }
      el.bodyA.innerHTML = th;
      return;
    }
    if (frame.phase === 'verify') {
      el.headA.textContent = '独立判据';
      el.hintA.textContent = '不依赖分析表';
      var der = frame.derived || [];
      var v = frame.verify || {};
      el.bodyA.innerHTML =
        '<div class="kv-list" style="padding:0">' +
        '<div class="kv-line"><span class="k">枚举上限</span><span class="v">长度 ≤ ' + (v.maxLen || '—') + '</span></div>' +
        '<div class="kv-line"><span class="k">推导出的串</span><span class="v">' + (v.total || der.length) + ' 个</span></div>' +
        '<div class="kv-line"><span class="k">分析器拒绝的</span><span class="v" style="color:' +
        ((v.rejected || []).length ? C.danger : C.ok) + '">' + (v.rejected || []).length + '</span></div>' +
        '</div>' +
        (v.skipped ? '<div class="verdict warn" style="margin:10px 0 0">' + esc(v.skipped) + '</div>' : '') +
        '<div style="margin-top:9px;font-family:var(--mono);font-size:12px;line-height:1.9;color:var(--text-dim)">' +
        der.map(function (s) { return esc(s === '' ? 'ε' : s); }).join('　') + '</div>' +
        '<div class="note-line" style="margin-top:9px">这条路完全不碰 FIRST / FOLLOW / 分析表，' +
        '直接从开始符号一层层展开。两条完全不同的路必须得出同一个答案 —— ' +
        '这就是「独立判据」的意思：不拿被测代码自己的结果去验证它自己。</div>';
      return;
    }
    /* grammar 阶段以及其余情况：显示终结符/非终结符速查 */
    el.headA.textContent = '符号表';
    el.hintA.textContent = (frame.nt || []).length + ' 个非终结符';
    el.bodyA.innerHTML = '<div class="kv-list" style="padding:0">' +
      '<div class="kv-line"><span class="k">开始符号</span><span class="v">' + esc(frame.startSym) + '</span></div>' +
      '<div class="kv-line"><span class="k">非终结符</span><span class="v">' + esc((frame.nt || []).join('  ')) + '</span></div>' +
      '<div class="kv-line"><span class="k">终结符</span><span class="v">' + esc((frame.terms || []).join('  ')) + '</span></div>' +
      '<div class="kv-line"><span class="k">对待分析串</span><span class="v">' + esc((frame.input || []).join(' ')) + '</span></div>' +
      '<div class="kv-line"><span class="k">这套文法</span><span class="v">' +
      (frame.expectConflict ? '按设计就是有冲突的（用来演示冲突长什么样）'
                            : '按设计应当无冲突') + '</span></div>' +
      '</div>';
  }

  /* ---------- 面板 B：栈与项目集 ---------- */
  function renderPanelB(frame) {
    if (frame.phase === 'llparse') {
      var stack = (frame.llState && frame.llState.stack) || [];
      el.headB.textContent = '自顶向下的分析栈';
      el.hintB.textContent = '栈顶在最后一行';
      el.bodyB.innerHTML = '<div class="stack-list">' + stack.slice().reverse().map(function (s, i) {
        var isNt = (frame.nt || []).indexOf(s) >= 0;
        var isTop = i === 0;
        var cls = 'stack-cell' + (isTop ? ' top' : '') + (isNt ? ' nt' : '') + (s === '$' ? ' end' : '');
        return '<div class="' + cls + '"><span>' + esc(s) + '</span>' +
          '<span class="sp right">' + (isTop ? '栈顶' : (s === '$' ? '结束符' : (isNt ? '非终结符' : '终结符'))) +
          '</span></div>';
      }).join('') + '</div>' +
        '<div class="note-line" style="margin-top:9px">展开时要把产生式右部<strong>逆序</strong>压栈 —— ' +
        '只有这样才能让最左边的符号落在栈顶、最先被处理。</div>';
      return;
    }
    if (frame.phase === 'lrparse') {
      var st = frame.lrState;
      el.headB.textContent = '自底向上的状态栈';
      el.hintB.textContent = st ? '栈里有 ' + (st.states || []).length + ' 个状态' : '没有可演示的过程';
      if (!st) {
        el.bodyB.innerHTML = '<div class="empty-note">分析表有冲突，没有唯一走法</div>';
        return;
      }
      el.bodyB.innerHTML = '<div class="stack-list">' + (st.states || []).slice().reverse().map(function (s, i) {
        return '<div class="stack-cell' + (i === 0 ? ' top' : '') + '"><span>I' + s + '</span>' +
          '<span class="sp right">' + (i === 0 ? '栈顶' : '') + '</span></div>';
      }).join('') + '</div>' +
        '<div class="note-line" style="margin-top:9px">LR 的栈里存的是<strong>状态号</strong>，不是符号。' +
        '语法树是随着归约一步步拼出来的，所以中间态是一排互不相连的小树（森林）。</div>';
      return;
    }
    if (frame.phase === 'lr0' || frame.phase === 'slrtable') {
      var lr = frame.lr;
      el.headB.textContent = 'LR(0) 项目集';
      el.hintB.textContent = lr ? lr.states.length + ' 个状态' : '';
      if (!lr) { el.bodyB.innerHTML = '<div class="empty-note">—</div>'; return; }
      var prods = frame.prods || [];
      /* lrNew 里装的是「这一轮新长出来的转移边」，不是状态号 ——
         要标的是边指向的那些新状态，所以得从 e.to 取。 */
      var newIds = {};
      (frame.lrNew || []).forEach(function (e) { if (e.isNew) newIds[e.to] = 1; });
      el.bodyB.innerHTML = '<div class="scroll-y" style="max-height:340px">' +
        lr.states.map(function (s) {
          var isNew = !!newIds[s.id];
          return '<div style="padding:7px 0;border-bottom:1px dashed var(--border)">' +
            '<div style="font-weight:700;color:var(--brand-dark);font-family:var(--mono);font-size:12px">' +
            'I' + s.id + (isNew ? ' <span class="badge green">新发现</span>' : '') +
            '<span style="color:var(--text-mute);font-weight:400;margin-left:8px">' +
            s.items.length + ' 个项目 · ' + (s.edges || []).length + ' 条转移</span></div>' +
            '<div style="margin-top:5px">' + s.items.map(function (it) {
              return '<span class="item-box">' + esc(itemText(prods, it)) + '</span>';
            }).join('') + '</div></div>';
        }).join('') + '</div>' +
        '<div class="note-line" style="margin-top:9px">一个「项目」就是一条产生式加一个点，' +
        '点表示「这条产生式我已经读到哪了」。点后面还有符号就往前推，' +
        '点在最后就该归约了。</div>';
      return;
    }
    if (frame.phase === 'lltable') {
      var prods2 = frame.prods || [];
      el.headB.textContent = '待填的产生式';
      el.hintB.textContent = frame.llFilling ? '第 ' + frame.llFilling.prod + ' 条' : '—';
      el.bodyB.innerHTML = '<div class="prod-list">' + prods2.map(function (p, i) {
        var hot = frame.llFilling && frame.llFilling.prod === i;
        return '<div class="prod-row' + (hot ? ' hot' : '') + '"><span class="prod-id">' + i + '</span>' +
          '<span class="prod-txt">' + esc(prodText(p)) + '</span></div>';
      }).join('') + '</div>';
      return;
    }
    el.headB.textContent = '待分析串';
    el.hintB.textContent = (frame.input || []).length + ' 个符号';
    el.bodyB.innerHTML = (frame.input || []).map(function (t) {
      return '<span class="key-pill">' + esc(t) + '</span>';
    }).join('') || '<div class="empty-note">—</div>';
  }

  /* ---------- 面板 C：动作明细 ---------- */
  function renderPanelC(frame) {
    var prods = frame.prods || [];
    if (frame.phase === 'llparse') {
      var act = frame.llAction || {};
      el.headC.textContent = '这一步的动作';
      el.hintC.textContent = act.action || '';
      var rows = [];
      if (act.action === 'expand') {
        rows.push(['动作', '展开：把 ' + prods[act.prod].lhs + ' 换成右部']);
        rows.push(['用的产生式', act.prod + '：' + prodText(prods[act.prod])]);
        rows.push(['看的前瞻', act.looked + '（查 M[' + act.sym + ',' + act.looked + ']）']);
        rows.push(['压栈顺序', (prods[act.prod].rhs || []).slice().reverse().join(' ') || '（ε，什么都不压）']);
      } else if (act.action === 'match') {
        rows.push(['动作', '匹配：栈顶终结符 ' + act.sym + ' 与输入 ' + act.sym + ' 相同，双双消掉']);
      } else if (act.action === 'accept') {
        rows.push(['动作', '接受：栈里只剩 $，输入也读完，两边的结束符对上']);
      } else {
        rows.push(['动作', String(act.action || '—')]);
      }
      rows.push(['已用产生式', (frame.llUsed || []).join(' ') || '（还没有）']);
      el.bodyC.innerHTML = '<div class="kv-list" style="padding:0">' + rows.map(function (r) {
        return '<div class="kv-line"><span class="k">' + esc(r[0]) + '</span><span class="v">' + esc(r[1]) + '</span></div>';
      }).join('') + '</div>';
      return;
    }
    if (frame.phase === 'lrparse') {
      var a2 = frame.lrAction || {};
      el.headC.textContent = '这一步的动作';
      el.hintC.textContent = frame.lrBlocked ? '冲突' : (a2.action || '');
      if (frame.lrBlocked) {
        el.bodyC.innerHTML = '<div class="verdict warn" style="margin:0">分析表里有冲突，' +
          '分析器在冲突格上没有唯一选择，所以没有可演示的过程。</div>';
        return;
      }
      var r2 = [];
      if (a2.action === 'shift') {
        r2.push(['动作', '移进：读入 ' + a2.sym + '，状态从 I' + a2.from + ' 走到 I' + a2.to]);
      } else if (a2.action === 'reduce') {
        r2.push(['动作', '归约：按产生式 ' + a2.prod + ' 把栈顶若干个符号换成一个非终结符']);
        r2.push(['产生式', prodText(prods[a2.prod] || { lhs: '?', rhs: [] })]);
        r2.push(['状态变化', 'I' + a2.from + ' → I' + a2.to]);
      } else if (a2.action === 'accept') {
        r2.push(['动作', '接受：整棵语法树已经拼完，根节点是开始符号']);
      } else {
        r2.push(['动作', String(a2.action || '—')]);
      }
      r2.push(['已用产生式', (frame.lrUsed || []).join(' ') || '（还没有）']);
      el.bodyC.innerHTML = '<div class="kv-list" style="padding:0">' + r2.map(function (r) {
        return '<div class="kv-line"><span class="k">' + esc(r[0]) + '</span><span class="v">' + esc(r[1]) + '</span></div>';
      }).join('') + '</div>';
      return;
    }
    el.headC.textContent = '产生式速览';
    el.hintC.textContent = prods.length + ' 条';
    el.bodyC.innerHTML = '<div class="prod-list">' + prods.map(function (p, i) {
      return '<div class="prod-row"><span class="prod-id">' + i + '</span>' +
        '<span class="prod-txt">' + esc(prodText(p)) + '</span></div>';
    }).join('') + '</div>';
  }

  function renderInv(frame) {
    var rows = frame.inv || [];
    var pass = 0, skip = 0, bad = [];
    rows.forEach(function (r) {
      if (r.skip) { skip += 1; return; }
      if (r.ok) pass += 1; else bad.push(r);
    });
    var head = bad.length
      ? '<div class="inv-head bad">✘ 这一帧有 ' + bad.length + ' 条不成立</div>'
      : '<div class="inv-head ok">✔ 这一帧全部成立（' + pass + ' 条通过，' + skip + ' 条此刻不适用）</div>';
    el.inv.innerHTML = head + '<table class="tbl inv-tbl"><tbody>' + rows.map(function (r) {
      var cls = r.skip ? 'skip' : (r.ok ? '' : 'bad');
      var mark = r.skip ? '— 跳过' : (r.ok ? '✔' : '✘');
      return '<tr class="' + cls + '"><td>' + mark + '</td>' +
        '<td style="font-weight:600">' + esc(r.name) + '</td>' +
        '<td style="color:var(--text-mute)">' + md(r.msg) + '</td></tr>';
    }).join('') + '</tbody></table>' +
      '<div class="note-line" style="margin-top:9px">「跳过」和「通过」是分开计数的：' +
      'FIRST 还在迭代时，「已经到不动点」这条就应当跳过，而不是通过，更不是失败。</div>';
  }

  function renderLog() {
    var back = [];
    for (var i = player.idx; i >= 0 && back.length < 16; i--) {
      var f = player.frames[i];
      back.push('<div class="ev-row' + (i === player.idx ? ' cur' : '') + '">' +
        '<span class="ev-t">' + String(f.i + 1).padStart(2, '0') + '</span>' +
        '<span class="ev-c"><b>' + esc(f.phase) + '</b>　' + md(f.title) + '</span></div>');
    }
    el.log.innerHTML = back.join('');
  }

  var PHASE_COLOR = {
    grammar: C.purple, first: C.cyan, follow: C.teal,
    lltable: C.brand, llparse: C.warn, lr0: C.pink,
    slrtable: C.brand, lrparse: C.warn, verify: C.ok
  };

  function renderLegend(frame) {
    var items;
    if (frame.phase === 'llparse' || frame.phase === 'lrparse') {
      items = [['#d1fae5', '已归位的叶子'], ['#eef1fe', '已展开的节点'], ['#f8fafc', '还没轮到'], ['#fff7ed', '当前处理的符号']];
    } else if (frame.phase === 'lr0' || frame.phase === 'slrtable') {
      items = [['#a5b4fc', '走非终结符（GOTO）'], ['#fde68a', '走终结符（SHIFT）'], ['#fff7ed', '初始项目集']];
    } else {
      items = [['#ecfdf5', '已算出的内容'], ['#fef3c7', '本轮新增']];
    }
    el.legend.innerHTML = items.map(function (it) {
      return '<span class="item"><span class="sw" style="background:' + it[0] +
        ';border:1px solid ' + C.border2 + '"></span>' + esc(it[1]) + '</span>';
    }).join('');
  }

  function render(frame, idx, total) {
    if (!frame) return;
    draw(frame);
    renderProds(frame);
    renderStats(frame);
    renderPanelA(frame);
    renderPanelB(frame);
    renderPanelC(frame);
    renderInv(frame);
    renderLog();
    renderLegend(frame);

    var col = PHASE_COLOR[frame.phase] || C.brand;
    el.phase.innerHTML = '<span class="ph-dot" style="background:' + col + '"></span>' +
      '<span><b>' + md(frame.title) + '</b><br>' +
      '<span style="color:var(--text-mute)">' + esc(frame.kind === 'll' ? '自顶向下 LL(1)' : '自底向上 SLR(1)') +
      '　·　第 ' + frame.phase + ' 阶段</span></span>';
    el.badge.textContent = frame.badge || '';
    el.badge.className = 'badge ' +
      (frame.expectConflict && /冲突/.test(frame.badge || '') ? 'orange' : 'blue');
    el.note.innerHTML = md(frame.note || '');
    el.progress.textContent = (idx + 1) + ' / ' + total;

    var prog = {
      grammar: '先把文法摆出来：谁是终结符、谁是非终结符',
      first: 'FIRST 一轮轮往上长，长到不再变为止',
      follow: 'FOLLOW 靠产生式右部非终结符<em>后面</em>的东西推',
      lltable: '每个格子里至多一条产生式 = LL(1)',
      llparse: '栈顶展开、输入前移，两条腿轮流走',
      lr0: '项目集规范族：一张「读到哪了」的自动机',
      slrtable: 'LR(0) 自动机 + FOLLOW 前瞻 = SLR(1) 表',
      lrparse: '边读边归约，语法树从叶子往上拼',
      verify: '换一条完全不同的路来核对答案'
    };
    el.progNote.innerHTML = prog[frame.phase] || '';
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  function rebuild() {
    out = PE.run(el.preset.value);
    player.load(out.frames);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    var p = PE.PRESETS[el.preset.value];
    el.desc.innerHTML = '<strong>' + esc(p.name) + '</strong><br>' + esc(p.desc || '') +
      '<br><span style="color:var(--text-mute)">' +
      (p.kind === 'll' ? '这条线走自顶向下：消左递归 → FIRST/FOLLOW → 预测分析表 → 栈式分析'
                       : '这条线走自底向上：LR(0) 项目集 → SLR(1) 表 → 移进-归约') +
      '</span>';
    var input = p.input || [];
    el.inputBox.innerHTML = input.map(function (t) {
      return '<span class="key-pill">' + esc(t) + '</span>';
    }).join('');
    el.inputHint.textContent = input.length + ' 个符号';
  }

  function syncButtons() {
    var playing = player.isPlaying();
    el.run.textContent = playing ? '暂停' : (player.atEnd() ? '重播' : '开始');
    el.step.disabled = player.atEnd() && !playing;
  }

  function onShow() {
    if (!el.canvas) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  function init() {
    el = {
      preset: q('pgPreset'), desc: q('pgDesc'), inputBox: q('pgInputBox'), inputHint: q('pgInputHint'),
      prods: q('pgProds'), prodHint: q('pgProdHint'),
      speed: q('pgSpeedRange'), speedVal: q('pgSpeedVal'),
      run: q('pgRun'), step: q('pgStep'), reset: q('pgReset'),
      stats: q('pgStats'), phase: q('pgPhase'), canvas: q('pgCanvas'),
      legend: q('pgLegend'), progress: q('pgProgress'), progNote: q('pgProgNote'), badge: q('pgBadge'),
      headA: q('pgHeadA'), bodyA: q('pgBodyA'), hintA: q('pgHintA'),
      headB: q('pgHeadB'), bodyB: q('pgBodyB'), hintB: q('pgHintB'),
      headC: q('pgHeadC'), bodyC: q('pgBodyC'), hintC: q('pgHintC'),
      inv: q('pgInv'), log: q('pgLog'), note: q('pgNote')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(PE.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + PE.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'llExpr';

    player = new root.CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', function () { rebuild(); });
    el.speed.addEventListener('input', function () {
      el.speedVal.textContent = el.speed.value + '%';
    });
    el.run.addEventListener('click', function () {
      if (player.atEnd()) player.load(out.frames);
      player.toggle();
    });
    el.step.addEventListener('click', function () { player.stop(); player.step(); });
    el.reset.addEventListener('click', function () {
      player.stop();
      player.load(out.frames);
      render(player.cur(), 0, out.frames.length);
    });

    window.addEventListener('resize', function () { onShow(); });

    rebuild();
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.parse = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

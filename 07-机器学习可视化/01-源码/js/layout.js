/**
 * ============================================================================
 * 共用图形布局与绘制
 * ============================================================================
 * 四个模块都要把「一堆节点 + 一堆边」画到 Canvas 上：
 *   词法    正则语法树 · NFA · 最小化前后的 DFA
 *   语法    语法树（LL）· 语法森林（LR）· LR(0) 项目集自动机
 *   中间码  控制流图
 *   目标码  干涉图
 * 与其让每个页面各写一份，不如把「算坐标」和「画出来」彻底拆开：
 *   layout*  只算坐标，一下都不碰 Canvas —— 纯函数，可以单独验；
 *   draw*    只照着坐标画，完全不关心这些节点在业务上是什么。
 * 具体页面通过 labelOf / fillOf / edgeOf 这几个回调去定制外观，
 * 将来再想加一张图，只需要提供数据，不用再写绘制代码。
 *
 * 两处容易画错的地方，这里一次性处理掉：
 *   ① 自环（a → a）。DFA 里到处都是「读到 b 还留在自己这儿」，用直线画
 *      会缩成一个点，必须单独画成一个小圈挑在节点上方。
 *   ② 双向边（a → b 和 b → a 同时存在）。两条直线会完全重合，谁读谁
 *      都看不清，必须一条往上鼓、一条往下鼓。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;

  /* ==========================================================================
     1. 树布局
     ==========================================================================
     经典的两遍法：
       第一遍自下而上，算「这棵子树至少要占多宽」（叶子按 nodeW 计，
               内部节点取 max(自己的宽度, 所有孩子宽度之和 + 间隙)）；
       第二遍自上而下，把父节点居中于「第一个孩子」和「最后一个孩子」的
               中点，再把结果夹回孩子区间内。
     最后这一步夹紧不能省：只有一个孩子的节点，居中之后会正好压在孩子
     上方，看起来还行；但若再加一点偏移量，它就跑到孩子区间外面去了，
     连线会出现「折回去」的怪样子。
     ========================================================================== */
  function treeLayout(rootNode, opts) {
    opts = opts || {};
    var kidsOf = opts.kidsOf || function (n) { return n.kids || []; };
    var gapX = opts.gapX === undefined ? 14 : opts.gapX;
    var rowH = opts.rowH === undefined ? 62 : opts.rowH;
    var nodeW = opts.nodeW === undefined ? 40 : opts.nodeW;
    var nodeH = opts.nodeH === undefined ? 26 : opts.nodeH;

    function T(n, d) {
      this.n = n; this.d = d; this.kids = []; this.span = 0; this.x = 0; this.y = 0;
    }
    function build(n, d) {
      var t = new T(n, d);
      (kidsOf(n) || []).forEach(function (k) { t.kids.push(build(k, d + 1)); });
      return t;
    }
    var tree = build(rootNode, 0);

    function measure(t) {
      if (!t.kids.length) { t.span = nodeW; return t.span; }
      var sum = 0;
      t.kids.forEach(function (k, i) { sum += measure(k) + (i ? gapX : 0); });
      t.span = Math.max(nodeW, sum);
      return t.span;
    }
    measure(tree);

    var maxDepth = 0;
    var list = [];
    function place(t, left) {
      if (!t.kids.length) {
        t.x = left + t.span / 2;
      } else {
        var total = 0;
        t.kids.forEach(function (k, i) { total += k.span + (i ? gapX : 0); });
        var cur = left + (t.span - total) / 2;
        var first = 0, last = 0;
        t.kids.forEach(function (k, i) {
          place(k, cur);
          if (i === 0) first = k.x;
          last = k.x;
          cur += k.span + gapX;
        });
        t.x = (first + last) / 2;
        if (t.x < first) t.x = first;
        if (t.x > last) t.x = last;
      }
      if (t.d > maxDepth) maxDepth = t.d;
      list.push(t);
    }
    place(tree, 0);

    list.forEach(function (t) { t.y = t.d * rowH + nodeH / 2; });

    return {
      tree: tree, list: list, maxDepth: maxDepth,
      nodeW: nodeW, nodeH: nodeH, gapX: gapX, rowH: rowH,
      W: tree.span, H: (maxDepth + 1) * rowH
    };
  }

  /* ==========================================================================
     2. 有向图分层布局
     ==========================================================================
     层号取「从起点出发的最短边数」（BFS）。这套规则对付带环的图正好：
       回边（指向自己或更早的层）不会把层号推大，循环因此能画成一条向上的
       弧线 —— 控制流图里的 while、DFA 里的自环，都是这么显出来的。
     分不到层的节点（跟起点不连通）不丢掉，单独垫在最后一行，
     并且由调用方决定要不要标出来 —— 悄悄吞掉节点是最难查的一类 bug。
     ========================================================================== */
  function graphLayout(opts) {
    opts = opts || {};
    var ids = opts.ids || [];
    var edges = opts.edges || [];
    var R = opts.R === undefined ? 19 : opts.R;
    var colW = opts.colW === undefined ? 96 : opts.colW;
    var rowH = opts.rowH === undefined ? 88 : opts.rowH;
    var start = opts.start;

    var adj = {};
    ids.forEach(function (id) { adj[id] = []; });
    edges.forEach(function (e) {
      if (e.a === e.b) return;
      if (!adj[e.a] || !adj[e.b]) return;
      if (adj[e.a].indexOf(e.b) < 0) adj[e.a].push(e.b);
      if (adj[e.b].indexOf(e.a) < 0) adj[e.b].push(e.a);
    });

    var layer = {}, seen = {};
    ids.forEach(function (id) { layer[id] = -1; });
    var root0 = (start !== undefined && start !== null && layer[start] !== undefined && layer[start] === -1)
      ? start : ids[0];

    if (root0 !== undefined && root0 !== null) {
      layer[root0] = 0;
      var que = [root0];
      seen[root0] = 1;
      while (que.length) {
        var cur = que.shift();
        adj[cur].forEach(function (nb) {
          if (layer[nb] < 0) { layer[nb] = layer[cur] + 1; que.push(nb); }
        });
      }
    }

    var orphans = [];
    ids.forEach(function (id) { if (layer[id] < 0) orphans.push(id); });
    var maxLayer = 0;
    ids.forEach(function (id) { if (layer[id] > maxLayer) maxLayer = layer[id]; });
    if (orphans.length) {
      maxLayer += 1;
      orphans.forEach(function (id) { layer[id] = maxLayer; });
    }

    var byLayer = {};
    ids.forEach(function (id) {
      var L0 = layer[id];
      if (!byLayer[L0]) byLayer[L0] = [];
      byLayer[L0].push(id);
    });

    var widest = 1;
    Object.keys(byLayer).forEach(function (k) {
      if (byLayer[k].length > widest) widest = byLayer[k].length;
    });

    var W = Math.max(widest * colW, 300);
    var H = (maxLayer + 1) * rowH;
    var pos = {};
    Object.keys(byLayer).forEach(function (k) {
      var li = Number(k);
      var arr = byLayer[k];
      var totalW = (arr.length - 1) * colW;
      arr.forEach(function (id, i) {
        pos[id] = { x: W / 2 - totalW / 2 + i * colW, y: rowH / 2 + li * rowH, layer: li };
      });
    });

    return {
      pos: pos, ids: ids, W: W, H: H, maxLayer: maxLayer, layers: byLayer,
      orphans: orphans, R: R, colW: colW, rowH: rowH
    };
  }

  /* ==========================================================================
     3. 基本画法
     ========================================================================== */

  function arrowHead(ctx, x, y, ang, color, size) {
    var s = size || 6;
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - s * Math.cos(ang - 0.42), y - s * Math.sin(ang - 0.42));
    ctx.lineTo(x - s * Math.cos(ang + 0.42), y - s * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /**
   * 带弧度的有向连线。bow = 0 就是直线。
   * 返回弧线中点 —— 边上那个符号标签要摆在那儿。
   */
  function curveArrow(ctx, x1, y1, x2, y2, bow, color, width, dash) {
    var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    var dx = x2 - x1, dy = y2 - y1;
    var len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    var nx = -dy / len, ny = dx / len;
    var cx = mx + nx * bow, cy = my + ny * bow;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width || 1.2;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    if (bow) ctx.quadraticCurveTo(cx, cy, x2, y2);
    else ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();

    arrowHead(ctx, x2, y2, Math.atan2(y2 - cy, x2 - cx), color, 6);
    /* 二次贝塞尔在 t=0.5 处的点，正好是标签该待的地方 */
    return { x: (x1 + 2 * cx + x2) / 4, y: (y1 + 2 * cy + y2) / 4 };
  }

  /** 把线段从圆周上切掉，别让箭头扎进节点里 */
  function trimToCircle(x1, y1, x2, y2, R) {
    var dx = x2 - x1, dy = y2 - y1;
    var len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    return {
      x1: x1 + dx / len * R, y1: y1 + dy / len * R,
      x2: x2 - dx / len * (R + 3), y2: y2 - dy / len * (R + 3)
    };
  }

  function circleNode(ctx, x, y, R, o) {
    o = o || {};
    ctx.save();
    if (o.ring) {
      ctx.strokeStyle = o.ring;
      ctx.lineWidth = o.ringWidth || 3;
      ctx.beginPath();
      ctx.arc(x, y, R + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = o.fill || '#ffffff';
    ctx.strokeStyle = o.stroke || C.border2;
    ctx.lineWidth = o.width || 1.3;
    ctx.beginPath();
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /* ==========================================================================
     4. 画一棵树
     ==========================================================================
     boxOf(node) 返回 { w, h, fill, stroke, width, color, text, sub, ring }
     其中 text 是框里的主字，sub 是框下方的小字（比如「已归位」）。
     ========================================================================== */
  function drawTree(ctx, lay, opt) {
    opt = opt || {};
    var boxOf = opt.boxOf || function () { return {}; };
    var linkOf = opt.linkOf || function () { return {}; };
    var padX = opt.padX === undefined ? 8 : opt.padX;
    var padY = opt.padY === undefined ? 8 : opt.padY;

    function boxRect(t) {
      var b = boxOf(t.n) || {};
      var w = b.w === undefined ? lay.nodeW : b.w;
      var h = b.h === undefined ? lay.nodeH : b.h;
      return {
        b: b, w: w, h: h,
        cx: t.x + padX, cy: t.y + padY,
        x: t.x + padX - w / 2, y: t.y + padY - h / 2
      };
    }

    /* 先连线，后画框，框才能盖住线的端头 */
    lay.list.forEach(function (t) {
      if (!t.kids.length) return;
      var pr = boxRect(t);
      t.kids.forEach(function (k, i) {
        var kr = boxRect(k);
        var st = linkOf(t.n, k.n, i) || {};
        var color = st.color || C.border2;
        var width = st.width || 1.2;
        var yMid = (pr.y + pr.h / 2 + kr.y - kr.h / 2) / 2;
        U.line(ctx, pr.cx, pr.y + pr.h / 2, pr.cx, yMid, color, width);
        U.line(ctx, pr.cx, yMid, kr.cx, yMid, color, width);
        U.line(ctx, kr.cx, yMid, kr.cx, kr.y - kr.h / 2, color, width);
        if (st.label) {
          U.text(ctx, st.label, (pr.cx + kr.cx) / 2, yMid - 7,
            { size: 9.5, mono: true, color: st.labelColor || color, align: 'center' });
        }
      });
    });

    var maxBottom = 0;
    lay.list.forEach(function (t) {
      var r = boxRect(t);
      ctx.save();
      ctx.fillStyle = r.b.fill || '#ffffff';
      ctx.strokeStyle = r.b.stroke || C.border2;
      ctx.lineWidth = r.b.width || 1.3;
      U.roundRect(ctx, r.x, r.y, r.w, r.h, r.b.radius === undefined ? 6 : r.b.radius);
      ctx.fill();
      ctx.stroke();
      if (r.b.ring) {
        ctx.strokeStyle = r.b.ring;
        ctx.lineWidth = r.b.ringWidth || 2.6;
        U.roundRect(ctx, r.x - 2.5, r.y - 2.5, r.w + 5, r.h + 5, 8);
        ctx.stroke();
      }
      ctx.restore();

      if (r.b.text !== undefined && r.b.text !== null && r.b.text !== '') {
        U.text(ctx, r.b.text, r.cx, r.cy,
          { size: r.b.size || 11.5, mono: true, align: 'center',
            weight: r.b.weight || '600', color: r.b.color || C.text });
      }
      if (r.b.sub) {
        U.text(ctx, r.b.sub, r.cx, r.y + r.h + 9,
          { size: 9, color: r.b.subColor || C.mute, align: 'center' });
      }
      var bot = r.y + r.h + (r.b.sub ? 18 : 4);
      if (bot > maxBottom) maxBottom = bot;
    });

    return { W: lay.W + padX * 2, H: Math.max(maxBottom, lay.H + padY) };
  }

  /* ==========================================================================
     5. 画一张有向图
     ========================================================================== */
  function drawGraph(ctx, opt) {
    var lay = opt.layout;
    var edges = opt.edges || [];
    var R = opt.R || lay.R;
    var labelOf = opt.labelOf || function (id) { return String(id); };
    var subOf = opt.subOf || function () { return ''; };
    var fillOf = opt.fillOf || function () { return {}; };
    var edgeOf = opt.edgeOf || function () { return {}; };
    var labelColor = opt.labelColor || C.dim;
    var padX = opt.padX === undefined ? 30 : opt.padX;
    var padY = opt.padY === undefined ? 22 : opt.padY;

    function P(id) {
      var p = lay.pos[id];
      return { x: p.x + padX, y: p.y + padY };
    }

    /* 同一对节点之间的多条边要分开画，否则两条线完全重合、
       上面的符号谁也读不出来。按「无序对」统计条数后交错鼓起来。 */
    var pairCount = {}, pairIdx = {};
    edges.forEach(function (e) {
      if (e.a === e.b) return;
      var k = e.a < e.b ? e.a + '|' + e.b : e.b + '|' + e.a;
      pairCount[k] = (pairCount[k] || 0) + 1;
    });

    var loops = [];
    edges.forEach(function (e) {
      var p1 = lay.pos[e.a], p2 = lay.pos[e.b];
      if (!p1 || !p2) return;
      var st = edgeOf(e) || {};
      if (e.a === e.b) { loops.push({ e: e, p: p1, st: st }); return; }

      var k = e.a < e.b ? e.a + '|' + e.b : e.b + '|' + e.a;
      var idx = pairIdx[k] || 0;
      pairIdx[k] = idx + 1;
      var bow = pairCount[k] > 1
        ? (idx % 2 === 0 ? 1 : -1) * (13 + 9 * Math.floor(idx / 2))
        : 0;

      var A = P(e.a), B = P(e.b);
      var t = trimToCircle(A.x, A.y, B.x, B.y, R);
      var mid = curveArrow(ctx, t.x1, t.y1, t.x2, t.y2, bow,
        st.color || C.border2, st.width || 1.3, st.dash);
      if (e.label) {
        U.text(ctx, e.label, mid.x, mid.y - 1,
          { size: 10, mono: true, align: 'center', color: st.labelColor || labelColor,
            weight: st.labelWeight || '600' });
      }
    });

    /* 自环：挑在节点正上方的一个小圈 */
    loops.forEach(function (o) {
      var x = o.p.x + padX, y = o.p.y + padY;
      var st = o.st;
      var r = 11;
      ctx.save();
      ctx.strokeStyle = st.color || C.border2;
      ctx.lineWidth = st.width || 1.3;
      if (st.dash) ctx.setLineDash(st.dash);
      ctx.beginPath();
      ctx.arc(x, y - R - r + 3, r, Math.PI * 0.28, Math.PI * 0.72, true);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      /* 圈右端的小箭头，方向朝下、指回节点 */
      arrowHead(ctx, x + r * 0.68, y - R - r * 0.72 + 3, Math.PI * 0.72, st.color || C.border2, 5.5);
      if (o.e.label) {
        U.text(ctx, o.e.label, x, y - R - 2 * r - 1,
          { size: 10, mono: true, align: 'center', color: st.labelColor || labelColor, weight: '600' });
      }
    });

    (lay.ids || Object.keys(lay.pos)).forEach(function (id) {
      var p = lay.pos[id];
      if (!p) return;
      var x = p.x + padX, y = p.y + padY;
      var o = fillOf(id) || {};
      circleNode(ctx, x, y, R, o);
      U.text(ctx, labelOf(id), x, y, {
        size: o.size || 12, mono: true, align: 'center',
        weight: o.weight || '700', color: o.color || C.text
      });
      var sub = subOf(id);
      if (sub) {
        U.text(ctx, sub, x, y + R + 10,
          { size: 9, color: o.subColor || C.mute, align: 'center' });
      }
    });

    return { W: lay.W + padX * 2, H: lay.H + padY * 2 };
  }

  root.CpLayout = {
    treeLayout: treeLayout,
    graphLayout: graphLayout,
    drawTree: drawTree,
    drawGraph: drawGraph,
    curveArrow: curveArrow,
    arrowHead: arrowHead,
    trimToCircle: trimToCircle,
    circleNode: circleNode
  };

})(typeof window !== 'undefined' ? window : this);

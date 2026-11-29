/**
 * ============================================================================
 * 页面控制器：运行时与代码生成
 * ============================================================================
 * 画布按阶段换画法：
 *   src / quads   → 四元式清单（右侧顺手标出每条读了谁、写了谁）
 *   useDef        → 每个基本块的 use / def
 *   live          → 每个块的活跃集合（liveIn / liveOut）
 *   interfere     → 干涉图（节点按度数上色，入口团套一圈紫环）
 *   color         → 干涉图 + 摘点栈 / 上色结果
 *   frame         → 活动记录示意（带 [ebp±n] 偏移标尺）
 *   asm           → 四元式 → 汇编 的展开对照
 *   run           → 逐点对照的柱状图
 *
 * 干涉图的位置**不随帧变**。节点顺序固定成「按度数从大到小」绕成一个圆 ——
 * 同一张图在任何一帧里每个点都待在原地。否则动画一跑节点满屏乱跳，
 * 什么也看不出来；而且度数大的点会聚在一起，团就变成一段短弦，一眼能认出。
 *
 * 这个圆布局是自己算的，没走 layout.js 里那个分层布局：
 * 干涉图是无向图，没有「从哪个节点出发」这回事，分层排出来的结果
 * 除了又高又窄之外不带任何含义（14 个节点能排成 1200 像素高的一条）。
 * 排好的坐标照旧交给布局模块的 drawGraph 去画 ——
 * 那边处理「同一对节点多条边要错开」「箭头别插进圆里」这些细节。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var CP = root.CpLayout;
  var Ir = root.IrEngine;
  var CG = root.CodegenEngine;

  var esc = U.esc;
  var md = U.md;

  var el = {};
  var player = null;
  var out = null;

  /* 这一栏只改「机器有几个寄存器」，四元式一个字不动。
     滑块一旦被碰过，就由它说了算；换算例时复位，
     否则 spillHard 那个「故意只有 2 个寄存器」的算例会被滑块悄悄改成 4 个。 */
  var kOverride = false;

  function q(id) { return document.getElementById(id); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* ======================================================================
   * 配色
   * ==================================================================== */

  /* 寄存器 → 颜色。填充色和 CSS 里 .reg-chip.eax 那几条一一对应：
     同一份数据在画布上和在面板里必须是同一个颜色，否则对照着看会串。
     描边一律用同一档的深色（也就是字色）—— 浅色描边压在白底上只有 1.2~1.6 的
     对比度，节点轮廓基本糊掉；描边和填充之间也得拉得开，不然圆就散架了。 */
  var REG_STYLE = {
    eax: { fill: '#e0e7ff', stroke: '#3730a3', text: '#3730a3' },
    ebx: { fill: '#d1fae5', stroke: '#065f46', text: '#065f46' },
    ecx: { fill: '#fef3c7', stroke: '#92400e', text: '#92400e' },
    edx: { fill: '#fce7f3', stroke: '#9d174d', text: '#9d174d' }
  };
  var SPILL_STYLE = { fill: '#fee2e2', stroke: '#991b1b', text: '#991b1b' };
  var GHOST_STYLE = { fill: '#f8fafc', stroke: '#e3e8ef', text: '#cbd5e1' };

  /* 没着色时按度数分档上色：越"热"说明它挡的人越多 */
  var DEG_STYLE = [
    { fill: '#f1f5f9', stroke: '#5b6675', text: '#5b6675' },
    { fill: '#eef1fe', stroke: '#3b56d4', text: '#3b56d4' },
    { fill: '#e0e7ff', stroke: '#3730a3', text: '#3730a3' },
    { fill: '#ddd6fe', stroke: '#5b21b6', text: '#5b21b6' },
    { fill: '#f3e8ff', stroke: '#6b21a8', text: '#6b21a8' }
  ];

  /* 画布上写字的颜色。
     绿色 #10b981 / 红色 #ef4444 是给色块用的，拿来写字压在白底上
     只有 2.5 和 3.8 的对比度，小字根本读不出来 —— 写字要用深一档的。 */
  var TEXT_OK = '#047857';
  var TEXT_BAD = '#b91c1c';
  var CELL_OK = '#059669';
  var CELL_BAD = '#dc2626';

  /* 干涉图的连线颜色。
     原来用 --border-2（#d5dbe4）压在白底上只有 1.4 的对比度，36 条线叠在一起
     基本就是一片灰雾。这里换成深一档的板岩灰，白底上 3.1。 */
  var EDGE_CLR = '#8493a6';
  var CLIQUE_CLR = '#8b5cf6';        /* 入口团那个团：紫环 + 紫边 */
  var HOT_RING = '#4f6ef7';          /* 当前这一步动到的节点 */
  var ZEBRA = '#e9eef6';             /* 清单的隔行底色，白底上 1.17，看得出是两种色 */


  function degStyle(d, maxD) {
    var k = maxD <= 0 ? 0 : Math.round((d / maxD) * (DEG_STYLE.length - 1));
    return DEG_STYLE[clamp(k, 0, DEG_STYLE.length - 1)];
  }

  /* ======================================================================
   * 画布小工具
   * ==================================================================== */

  function head(ctx, W, main, sub) {
    U.text(ctx, fit(ctx, main, W - 28, { size: 13, weight: '700' }), 14, 20,
      { size: 13, weight: '700', color: C.text });
    if (sub) {
      U.text(ctx, fit(ctx, sub, W - 28, { size: 11.5 }), 14, 38,
        { size: 11.5, color: C.mute });
    }
  }

  /* 长字符串截到指定宽度，超出补省略号。直接画上去会糊出画布 */
  function fit(ctx, s, w, o) {
    o = o || {};
    ctx.save();
    ctx.font = (o.weight || '') + ' ' + (o.size || 12) + 'px ' + (o.mono ? U.MONO : U.FONT);
    s = String(s);
    if (ctx.measureText(s).width <= w) { ctx.restore(); return s; }
    var i = s.length;
    while (i > 1 && ctx.measureText(s.slice(0, i) + '…').width > w) i--;
    ctx.restore();
    return s.slice(0, i) + '…';
  }

  function blankNote(msg, h) {
    h = h || 150;
    var p = U.prepare(el.canvas, h);
    U.text(p.ctx, msg, p.W / 2, h / 2, { size: 12.5, color: C.mute, align: 'center' });
  }

  function setText(s) {
    if (s === null || s === undefined || s === '') return '∅';
    return '{' + s.join(', ') + '}';
  }

  /* ======================================================================
   * ① 四元式清单（src / quads）
   * ====================================================================== */
  function drawQuads(frame) {
    var quads = frame.quads || [];
    var rowH = 21;
    var y0 = 82;
    var H = y0 + quads.length * rowH + 22;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    head(ctx, W, '四元式表：' + quads.length + ' 行，一行都不改',
      '每行形如「结果 = 第一操作数 运算符 第二操作数」，跳转类把标签名写在结果位');

    var xq = 42, xt = 74, xw = W - 108;
    U.text(ctx, '#', xq, 58, { size: 10.5, color: C.mute, align: 'right', mono: true });
    U.text(ctx, '四元式', xt, 58, { size: 10.5, color: C.mute });
    U.text(ctx, '读 / 写', W - 16, 58, { size: 10.5, color: C.mute, align: 'right' });

    var y = y0;
    quads.forEach(function (qd, i) {
      if (i % 2 === 0) {
        ctx.save();
        ctx.fillStyle = ZEBRA;
        U.roundRect(ctx, 8, y - rowH / 2, W - 16, rowH, 4);
        ctx.fill();
        ctx.restore();
      }
      U.text(ctx, String(i), xq, y, { size: 10.5, color: C.mute, align: 'right', mono: true });
      U.text(ctx, fit(ctx, qd.text, xw - xt, { size: 12.5, mono: true }), xt, y,
        { size: 12.5, mono: true, color: C.text });

      var reads = [];
      try { reads = Ir.readsOf(qd).filter(function (x) { return !Ir.isConst(x); }); } catch (e) { reads = []; }
      var d = null;
      try { d = Ir.defOf(qd); } catch (e2) { d = null; }
      var anno = (reads.length ? '读 ' + reads.join(' ') : '') +
                 (d ? (reads.length ? '　' : '') + '写 ' + d : '');
      U.text(ctx, fit(ctx, anno, 130, { size: 10.5, mono: true }), W - 16, y,
        { size: 10.5, mono: true, color: C.mute, align: 'right' });
      y += rowH;
    });
  }

  /* ======================================================================
   * ② use / def（每块一份）
   * ====================================================================== */
  function drawUseDef(frame) {
    var blocks = frame.blocks || [];
    var quads = frame.quads || [];
    var ud = frame.useDef || [];
    var rowH = 24;
    var y0 = 82;
    var H = y0 + blocks.length * rowH + 22;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    head(ctx, W, 'use / def：' + blocks.length + ' 个基本块',
      'use = 块内在被本块定值之前先读到的；def = 块内被定值过的');

    var xb = 14, xr = 78, xu = 196, xd = Math.max(300, W * 0.62);
    var y = y0;
    U.text(ctx, '块', xb, 58, { size: 10.5, color: C.mute });
    U.text(ctx, '指令范围', xr, 58, { size: 10.5, color: C.mute });
    U.text(ctx, 'use', xu, 58, { size: 10.5, color: C.mute });
    U.text(ctx, 'def', xd, 58, { size: 10.5, color: C.mute });

    blocks.forEach(function (b, i) {
      var r = ud[i] || { use: [], def: [] };
      if (i % 2 === 1) {
        ctx.save();
        ctx.fillStyle = ZEBRA;
        U.roundRect(ctx, 8, y - rowH / 2, W - 16, rowH, 4);
        ctx.fill();
        ctx.restore();
      }
      U.text(ctx, 'B' + b.id, xb, y, { size: 12, mono: true, weight: '700', color: C.warn });
      U.text(ctx, '第 ' + b.start + '–' + b.end + ' 条', xr, y, { size: 11, mono: true, color: C.dim });
      U.text(ctx, fit(ctx, setText(r.use), xd - xu - 12, { size: 11.5, mono: true }), xu, y,
        { size: 11.5, mono: true, color: r.use.length ? '#075985' : C.mute });
      U.text(ctx, fit(ctx, setText(r.def), W - xd - 14, { size: 11.5, mono: true }), xd, y,
        { size: 11.5, mono: true, color: r.def.length ? '#065f46' : C.mute });
      y += rowH;
    });
  }

  /* ======================================================================
   * ③ 活跃集合
   * ====================================================================== */
  function drawLive(frame) {
    var blocks = frame.blocks || [];
    var liv = frame.live;
    if (!liv || !blocks.length) { blankNote('还没到算活跃变量这一步'); return; }

    var rowH = 26;
    var y0 = 84;
    var H = y0 + blocks.length * rowH + 22;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    head(ctx, W, '活跃变量：' + (frame.liveSettled ? '已到不动点' : '还在往外长'),
      'liveIn[B] = use[B] ∪ (liveOut[B] − def[B])　·　liveOut[B] = ∪ liveIn[后继块]（逆向，从出口倒着推）');

    var xb = 14, xi = 96, xo = Math.max(300, W * 0.55);
    var y = y0;
    U.text(ctx, '块', xb, 58, { size: 10.5, color: C.mute });
    U.text(ctx, 'liveIn（进块时活着的）', xi, 58, { size: 10.5, color: C.mute });
    U.text(ctx, 'liveOut（出块时还活着的）', xo, 58, { size: 10.5, color: C.mute });

    var accent = frame.liveSettled ? '#065f46' : '#92400e';
    blocks.forEach(function (b, i) {
      var inn = (liv.liveIn || [])[i] || [];
      var out = (liv.liveOut || [])[i] || [];
      if (i % 2 === 1) {
        ctx.save();
        ctx.fillStyle = ZEBRA;
        U.roundRect(ctx, 8, y - rowH / 2, W - 16, rowH, 4);
        ctx.fill();
        ctx.restore();
      }
      U.text(ctx, 'B' + b.id, xb, y, { size: 12, mono: true, weight: '700', color: accent });
      U.text(ctx, fit(ctx, setText(inn), xo - xi - 16, { size: 11.5, mono: true }), xi, y,
        { size: 11.5, mono: true, color: inn.length ? C.text : C.mute });
      U.text(ctx, fit(ctx, setText(out), W - xo - 14, { size: 11.5, mono: true }), xo, y,
        { size: 11.5, mono: true, color: out.length ? C.dim : C.mute });
      y += rowH;
    });
  }

  /* ======================================================================
   * ④ 干涉图
   * ======================================================================
   * 节点绕圈排，顺序 = 度数从大到小（度数相同的按名字），
   * 而且**只跟图的结构有关**，跟当前哪一帧无关 ——
   * 所以整段动画里每个点都在原地不动，变的是颜色和环。
   * ==================================================================== */

  function nodeOrder(g) {
    function deg(v) { return Object.keys(g.adj[v] || {}).length; }
    return Object.keys(g.nodes).sort(function (a, b) {
      var da = deg(a), db = deg(b);
      if (db !== da) return db - da;
      return a < b ? -1 : (a > b ? 1 : 0);
    });
  }

  /**
   * 椭圆上按「弧长」均分点位 —— 不是按参数角均分。
   * 按角度均分的话，长短轴差得越大，两端就越挤、上下就越空，
   * 节点会明显挤成两坨。所以先把周长切成 1440 段积出累积弧长表，
   * 再按等弧长反查角度。绕行方向从正上方开始、顺时针 ——
   * 度数最大的节点因此落在 12 点方向，不会被挤到边角上。
   */
  function ellipsePoints(a, b, n) {
    var N = 1440;
    var cum = [0];
    var prevX = a * Math.cos(-Math.PI / 2), prevY = b * Math.sin(-Math.PI / 2);
    var tot = 0, i;
    for (i = 1; i <= N; i++) {
      var th = -Math.PI / 2 + (i / N) * Math.PI * 2;
      var x = a * Math.cos(th), y = b * Math.sin(th);
      tot += Math.sqrt((x - prevX) * (x - prevX) + (y - prevY) * (y - prevY));
      cum[i] = tot;
      prevX = x; prevY = y;
    }
    var out = [];
    for (i = 0; i < n; i++) {
      var want = (i / n) * tot;
      var lo = 0;
      while (lo < N && cum[lo + 1] < want) lo++;
      var seg = cum[lo + 1] - cum[lo];
      var f = seg > 1e-9 ? (want - cum[lo]) / seg : 0;
      var th2 = -Math.PI / 2 + ((lo + f) / N) * Math.PI * 2;
      out.push({ x: a * Math.cos(th2), y: b * Math.sin(th2) });
    }
    return out;
  }

  /**
   * 节点绕椭圆排。fx 是横向拉伸倍数（fx = 1 就是正圆）。
   * 拉伸不损失信息：干涉图是无向图，横竖比例本来就没含义；
   * 不拉的话，14 个点的正圆只有 490 像素宽，右边要空掉一大半。
   */
  function circleLayout(ids, o) {
    o = o || {};
    var R = o.R || 21;
    var fx = o.fx || 1;
    var n = Math.max(1, ids.length);
    var per = o.per || 84;                                   /* 绕一圈每个点占的弧长 */
    var ry = Math.max(84, (n * per) / (2 * Math.PI));
    var rx = ry * fx;
    var W = Math.round(2 * rx + 2 * R + 40);
    var H = Math.round(2 * ry + 2 * R + 40);
    var pts = ellipsePoints(rx, ry, n);
    var pos = {};
    ids.forEach(function (id, i) {
      pos[id] = { x: W / 2 + pts[i].x, y: H / 2 + pts[i].y, layer: i };
    });
    return { pos: pos, ids: ids, R: R, W: W, H: H, maxLayer: 1,
             layers: { 0: ids }, orphans: [], colW: 0, rowH: 0 };
  }

  /**
   * 画干涉图。
   * o = { colorMap, spilled, removed, hot, entry, side }
   *   colorMap / spilled / removed / entry 都是「名字 → 1」的集合
   *   hot    当前这一步动到的那个节点（套蓝环）
   *   side   右侧那一列 { title, items:[{t,s,cls}], hotIdx }
   */
  function drawInterference(frame, o) {
    o = o || {};
    var g = frame.graph;
    if (!g || !Object.keys(g.nodes).length) { blankNote('还没到建干涉图这一步'); return; }

    var ids = nodeOrder(g);
    var padX = 22, padY = 22, R = 21;

    /* 要先把「画布有多宽」问出来，才知道椭圆该拉多长 ——
       而宽度只有 prepare 过一次之后才知道（它按父容器的 clientWidth 算）。
       所以先按一个估高 prepare 一次取宽度，定完布局再按真实高度 prepare 一次。
       多这一次 resize 的代价可以忽略。 */
    var sideW = o.side ? 134 : 0;
    var probe = U.prepare(el.canvas, 300);
    var availW = Math.max(240, probe.W - sideW - 10);

    var per = 84;
    var ry = Math.max(84, (ids.length * per) / (2 * Math.PI));
    var fx = clamp((availW - 2 * R - 40 - 2 * padX) / (2 * ry), 1, 2.0);
    var lay = circleLayout(ids, { R: R, per: per, fx: fx });
    var fullW = lay.W + padX * 2;
    var fullH = lay.H + padY * 2;

    /* 点少的图（比如只有 7 个变量）本来就小，再老实摆上去会缩在中间一小坨。
       所以允许等比放大一点去填宽度 —— 但限高 520 像素，别让卡片无限拉长。 */
    var MAX_H = 520;
    var wantS = Math.min(clamp(availW / fullW, 1, 1.25), MAX_H / fullH);
    var sideH = o.side ? 60 + o.side.items.length * 22 : 0;
    var H = Math.max(Math.round(fullH * wantS), sideH);
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;
    if (Math.abs(W - probe.W) > 1) { availW = Math.max(240, W - sideW - 10); }

    var s = Math.min(wantS, availW / fullW, (H - 4) / fullH);

    var maxDeg = 0;
    ids.forEach(function (v) { maxDeg = Math.max(maxDeg, Object.keys(g.adj[v] || {}).length); });
    var entrySet = {};
    (g.entryClique || []).forEach(function (v) { entrySet[v] = 1; });

    ctx.save();
    ctx.translate((availW - fullW * s) / 2, (H - fullH * s) / 2);
    ctx.scale(s, s);
    CP.drawGraph(ctx, {
      layout: lay,
      edges: (g.edges || []).map(function (e) { return { a: e.a, b: e.b }; }),
      R: lay.R,
      padX: padX, padY: padY,
      labelOf: function (id) { return id; },
      subOf: function (id) {
        if (o.removed && o.removed[id]) return o.ghostLabel || '摘掉了';
        if (o.colorMap && o.colorMap[id]) return o.colorMap[id];
        if (o.spilled && o.spilled[id]) return '溢出';
        if (o.colorMap || o.spilled) return '待分色';
        return '度数 ' + Object.keys(g.adj[id] || {}).length;
      },
      fillOf: function (id) {
        var ring = null, rw = 3;
        if (o.hot === id) ring = HOT_RING;
        else if (o.entry && entrySet[id]) ring = CLIQUE_CLR;

        if (o.removed && o.removed[id]) {
          return { fill: GHOST_STYLE.fill, stroke: GHOST_STYLE.stroke,
                   color: GHOST_STYLE.text, ring: ring, ringWidth: rw };
        }
        if (o.colorMap && o.colorMap[id]) {
          var st = REG_STYLE[o.colorMap[id]] || DEG_STYLE[0];
          return { fill: st.fill, stroke: st.stroke, color: st.text, ring: ring, ringWidth: rw };
        }
        if (o.spilled && o.spilled[id]) {
          return { fill: SPILL_STYLE.fill, stroke: SPILL_STYLE.stroke,
                   color: SPILL_STYLE.text, ring: ring, ringWidth: rw };
        }
        if (o.colored) {                       /* 已进入分色阶段但这个名字还没轮到 */
          return { fill: GHOST_STYLE.fill, stroke: GHOST_STYLE.stroke,
                   color: GHOST_STYLE.text, ring: ring, ringWidth: rw };
        }
        var st2 = degStyle(Object.keys(g.adj[id] || {}).length, maxDeg);
        return { fill: st2.fill, stroke: st2.stroke, color: st2.text, ring: ring, ringWidth: rw };
      },
      edgeOf: function (e) {
        /* 入口团那些边单独上色：它们不是从「某条指令定了值」推出来的，
           是补上去的，画成另一种颜色才看得出这层区别。 */
        if (o.entry && entrySet[e.a] && entrySet[e.b]) {
          return { color: CLIQUE_CLR, width: 1.8 };
        }
        return { color: EDGE_CLR, width: 1.1 };
      },
      labelColor: C.dim
    });
    ctx.restore();

    /* 标题跟着这一阶段画的是什么走。
       「紫环」只在建图那一阶段存在（那时节点按度数上色、入口团套紫环）；
       到了分色阶段节点是按寄存器上色的，再写「紫环」就是错的。 */
    U.text(ctx, o.entry
      ? ('入口团：' + ((g.entryClique || []).join('、') || '（无）') +
         '　' + (g.entryClique || []).length + ' 个变量两两连边（紫环）')
      : ('干涉图：' + ids.length + ' 个节点 · ' + (g.edges || []).length + ' 条边'),
      14, 18, { size: 11.5, color: C.mute });

    if (o.side) drawSide(ctx, W - sideW, 0, sideW, H, o.side);
  }

  /* 右侧那一列：摘点栈 / 弹栈顺序 */
  function drawSide(ctx, x, y0, w, h, side) {
    U.line(ctx, x + 1, y0 + 10, x + 1, y0 + h - 10, C.border, 1);
    U.text(ctx, side.title, x + 12, y0 + 20, { size: 10.5, color: C.mute });
    var y = y0 + 42;
    var items = side.items || [];
    items.slice(-24).forEach(function (it, i) {
      var real = items.length - Math.min(items.length, 24) + i;
      var hot = real === side.hotIdx;
      if (hot) {
        ctx.save();
        ctx.fillStyle = C.brandSoft;
        U.roundRect(ctx, x + 8, y - 9, w - 18, 19, 4);
        ctx.fill();
        ctx.restore();
      }
      U.text(ctx, fit(ctx, it.t, w - 62, { size: 11.5, mono: true, weight: '700' }),
        x + 14, y, { size: 11.5, mono: true, weight: '700',
                     color: hot ? C.brandDark : (it.cls === 'spill' ? '#991b1b' : C.text) });
      if (it.s) {
        U.text(ctx, fit(ctx, it.s, 46, { size: 10 }), x + w - 14, y,
          { size: 10, color: it.cls === 'spill' ? '#991b1b' : C.mute, align: 'right' });
      }
      y += 22;
    });
    if (items.length > 24) {
      U.text(ctx, '…还有 ' + (items.length - 24) + ' 条', x + 12, y,
        { size: 10.5, color: C.mute });
    }
  }

  function drawInterfere(frame) {
    drawInterference(frame, {
      entry: true,
      side: {
        title: '摘点顺序还没开始',
        items: []
      }
    });
  }

  function drawColor(frame) {
    var cs = frame.colorSteps;
    var ci = frame.colorInfo;

    if (cs && cs.at === 'simplify') {
      /* 这里 colored 必须传 false：「灰」的含义是「已经不在图上了」。
         简化阶段只有被摘掉的那些变灰，还留在图上的要按度数正常上色；
         传 true 会把整张图全刷灰，等于什么都没画。
         选择阶段才反过来 —— 那时灰的是「还在栈里、没轮到」的。 */
      var removed = {};
      (cs.removed || []).forEach(function (v) { removed[v] = 1; });
      var items = (cs.simplifySteps || []).map(function (s) {
        return { t: s.v, s: (s.potentialSpill ? '潜溢 ' : '') + '度 ' + s.deg,
                 cls: s.potentialSpill ? 'spill' : '' };
      });
      return drawInterference(frame, {
        removed: removed, colored: false, hot: (cs.removed || [])[cs.removed.length - 1],
        side: { title: '摘点栈（底 → 顶）', items: items, hotIdx: items.length - 1 }
      });
    }

    if (cs && cs.at === 'select') {
      var done = {};
      (cs.selectSteps || []).forEach(function (s) { done[s.v] = 1; });
      var ghost = {};
      (frame.graph ? Object.keys(frame.graph.nodes) : []).forEach(function (v) {
        if (!done[v]) ghost[v] = 1;
      });
      var spilled = {};
      (cs.spilled || []).forEach(function (v) { spilled[v] = 1; });
      var items2 = (cs.selectSteps || []).map(function (s) {
        return { t: s.v, s: s.color ? s.color : '溢出', cls: s.color ? '' : 'spill' };
      });
      return drawInterference(frame, {
        removed: ghost, ghostLabel: '还在栈里',
        colored: true, colorMap: cs.color || {}, spilled: spilled,
        hot: (cs.selectSteps || []).length
             ? cs.selectSteps[cs.selectSteps.length - 1].v : null,
        side: { title: '弹栈顺序（先弹的在上）', items: items2, hotIdx: items2.length - 1 }
      });
    }

    if (ci) {
      var sp = {};
      (ci.spilled || []).forEach(function (v) { sp[v] = 1; });
      var items3 = ci.regs.map(function (r) {
        var mem = Object.keys(ci.color).filter(function (v) { return ci.color[v] === r; });
        return { t: r, s: mem.length ? mem.length + ' 个' : '空', cls: '' };
      });
      return drawInterference(frame, {
        colored: true, colorMap: ci.color, spilled: sp, entry: false,
        side: { title: 'K = ' + ci.K + ' 个寄存器', items: items3, hotIdx: -1 }
      });
    }

    drawInterference(frame, { entry: true, side: { title: '还没开始分色', items: [] } });
  }

  /* ======================================================================
   * ⑤ 活动记录
   * ====================================================================== */
  var ROW_STYLE = {
    arg:   { fill: '#e0f2fe', stroke: '#075985', text: '#075985' },
    ret:   { fill: '#fef3c7', stroke: '#92400e', text: '#92400e' },
    ebp:   { fill: '#ede9fe', stroke: '#5b21b6', text: '#5b21b6' },
    saved: { fill: '#d1fae5', stroke: '#065f46', text: '#065f46' },
    spill: { fill: '#fee2e2', stroke: '#991b1b', text: '#991b1b' },
    free:  { fill: '#f1f5f9', stroke: '#5b6675', text: '#5b6675' }
  };

  function drawFrameBox(frame) {
    var rows = frameRowsOf(frame) || [];
    var fi = frame.frameInfo;
    if (!fi) { blankNote('还没到排活动记录这一步'); return; }

    var rowH = 25;
    var H = 62 + rows.length * rowH + 44;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    head(ctx, W, '活动记录布局：栈帧共 ' + fi.rawSize + ' 字节 → 按 16 对齐后 ' + fi.frameSize + ' 字节',
      '高地址在上：ebp 以上是调用者留下的，以下是本层的自留地');

    /* 栈帧本身不宽，画布却很宽 —— 把它摆在中间，别孤零零挂在左边 */
    var boxW = clamp(W - 300, 160, 520);
    var boxX = Math.max(126, Math.round((W - boxW) / 2) - 70);
    var y = 62;

    rows.forEach(function (r) {
      var st = ROW_STYLE[r.kind] || ROW_STYLE.free;
      ctx.save();
      ctx.fillStyle = st.fill;
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1;
      U.roundRect(ctx, boxX, y - rowH / 2 + 2, boxW, rowH - 4, 5);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      U.text(ctx, (r.off >= 0 ? '[ebp+' + r.off + ']' : '[ebp−' + (-r.off) + ']'),
         boxX - 12, y, { size: 11, mono: true, align: 'right', color: st.text });
      U.text(ctx, fit(ctx, r.name, boxW - 20, { size: 12, mono: true, weight: '700' }),
        boxX + boxW / 2, y, { size: 12, mono: true, weight: '700',
                              color: st.text, align: 'center' });
      y += rowH;

      /* ebp 本身那一条下面画一道虚线：跨过它就是「换了一层」 */
      if (r.kind === 'ebp') {
        U.line(ctx, boxX - 16, y - rowH / 2 + 1, boxX + boxW + 10, y - rowH / 2 + 1, '#a78bfa', 1.4, [5, 4]);
        U.text(ctx, '↑ 调用者 / 本层 ↓', boxX + boxW + 16, y - rowH / 2,
          { size: 10, color: '#7c3aed' });
      }
    });

    U.text(ctx, fi.slotCount
      ? '溢出变量 ' + fi.slotCount + ' 个，各占一个 4 字节槽位，互不重叠'
      : '这一段没有溢出变量，ebp 以下一个槽位都不用占',
      14, y + 16, { size: 11, color: C.mute });
  }

  /* ======================================================================
   * ⑥ 四元式 → 汇编 的展开
   * ====================================================================== */
  function drawAsmMap(frame) {
    var a = frame.asm;
    var quads = frame.quads || [];
    if (!a) { blankNote('还没到生成目标代码这一步'); return; }

    var upTo = frame.asmUpTo === undefined ? a.lines.length - 1 : frame.asmUpTo;
    var groups = [];
    quads.forEach(function (qd, qi) {
      var ls = a.lines.filter(function (l) { return l.qi === qi; });
      if (ls.length) groups.push({ qi: qi, text: qd.text, lines: ls });
    });

    var rowH = 18;
    var nLines = groups.reduce(function (s, g2) { return s + g2.lines.length; }, 0);
    var H = 58 + nLines * rowH + groups.length * 8 + 34;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    head(ctx, W, '四元式 → 汇编：' + a.lines.length + ' 条汇编，已生成 ' + (upTo + 1) + ' 条',
      '每条四元式摊成 1~2 条三操作数指令；抢到寄存器的直接用名字，没抢到的 LOAD / STORE');

    var leftX = 14, leftW = Math.min(280, Math.max(120, W * 0.40));
    var arrowX = leftX + leftW + 12;
    var rightX = arrowX + 20;

    var y = 66;
    groups.forEach(function (g2) {
      var firstY = y;
      U.text(ctx, String(g2.qi), leftX, y, { size: 10.5, color: C.mute, mono: true });
      U.text(ctx, fit(ctx, g2.text, leftW - 24, { size: 11.5, mono: true }), leftX + 22, y,
        { size: 11.5, mono: true, color: g2.lines[0].i <= upTo ? C.text : C.mute });

      g2.lines.forEach(function (l) {
        var cur = l.i === upTo;
        var done = l.i < upTo;
        if (cur) {
          ctx.save();
          ctx.fillStyle = C.brandSoft;
          U.roundRect(ctx, rightX - 8, y - 9, W - rightX + 2, 18, 4);
          ctx.fill();
          ctx.restore();
        }
        U.text(ctx, fit(ctx, l.text, W - rightX - 12, { size: 11.5, mono: true }),
          rightX, y, { size: 11.5, mono: true,
                       color: cur ? C.brandDark : (done ? C.dim : C.mute) });
        y += rowH;
      });

      /* 从四元式拉一条细线指到它展开的第一条指令 */
      U.line(ctx, arrowX - 8, firstY, arrowX + 12, firstY, C.border2, 1);
      y += 8;
    });

    U.text(ctx, '最后一条是 ' + (a.prog[a.prog.length - 1] || {}).text +
      '，跑到它程序就停了', 14, y + 16, { size: 11, color: C.mute });
  }

  /* ======================================================================
   * ⑦ 逐点对照
   * ====================================================================== */
  function envText(env, vars) {
    return vars.map(function (v) { return v + '=' + env[v]; }).join('  ');
  }

  function drawRunChart(frame) {
    var info = frame.runInfo;
    if (!info) { blankNote('还没到跑对照这一步'); return; }

    var rows = info.rows || [];
    var shown = Math.min(rows.length, 22);
    var rowH = 20;
    var H = 88 + shown * rowH + 44;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    var bad = rows.filter(function (r) { return !r.ok; }).length;
    head(ctx, W, bad ? ('逐点对照：' + bad + ' / ' + rows.length + ' 组对不上')
                     : ('逐点对照：' + rows.length + ' 组输入全部一致'),
      '比的是「每条四元式读到的每个变量，在被读到的那一刻值对不对」—— 不是比跑完之后的最终内存');

    /* 一格 = 一处对照点 = 「某条四元式在执行到那一次时读了某个变量」。
       不用柱状图：同一段程序里每组的对照点数是固定的，柱长全一样，等于没画；
       而且 spill 这种直线代码连步数都不随输入变。方格图把每一处摊开，
       哪一处没对上就直接红在那一格上，位置本身就是信息。 */
    var maxPts = 1;
    rows.forEach(function (r) { if (!r.skipped) maxPts = Math.max(maxPts, r.points || 0); });

    var xLab = 14;
    var xCell = Math.min(240, Math.max(140, Math.round(W * 0.20)));
    var cellArea = Math.max(60, W - xCell - 132);
    var cellW = clamp(cellArea / maxPts - 3, 5, 48);
    var cellH = 13;
    var y0 = 90;

    U.text(ctx, '输入（按顺序）', xLab, 60, { size: 10.5, color: C.mute });
    U.text(ctx, '每一格 = 一处变量读取的对照（' + '共 ' + rows.reduce(function (a, r) {
      return a + (r.points || 0);
    }, 0) + ' 处）', xCell, 60, { size: 10.5, color: C.mute });
    U.text(ctx, '结论', W - 16, 60, { size: 10.5, color: C.mute, align: 'right' });

    var y = y0;
    rows.slice(0, shown).forEach(function (r) {
      U.text(ctx, fit(ctx, envText(r.env, info.vars), xCell - xLab - 16, { size: 11, mono: true }),
        xLab, y, { size: 11, mono: true, color: C.dim });

      var col = r.skipped ? '#cbd5e1' : (r.ok ? CELL_OK : CELL_BAD);
      ctx.save();
      ctx.fillStyle = col;
      for (var k = 0; k < (r.points || 0); k++) {
        U.roundRect(ctx, xCell + k * (cellW + 3), y - cellH / 2, cellW, cellH, 2);
        ctx.fill();
      }
      ctx.restore();

      U.text(ctx, r.skipped ? '跳过大步数' : ((r.points || 0) + ' 处 ' + (r.ok ? '✔' : '✘')),
        W - 16, y, { size: 11, mono: true, align: 'right',
                     color: r.skipped ? C.mute : (r.ok ? TEXT_OK : TEXT_BAD) });
      y += rowH;
      if (y > H - 32) return;
    });

    var note1 = rows.length > shown
      ? ('方格图只画了前 ' + shown + ' 组，全表在右边「跑一遍，逐点对照」那一栏里')
      : '每一格都是一次「读变量」的对照，位置本身就是信息';
    U.text(ctx, fit(ctx, note1 + '。' +
      (bad ? '红色的那几格就是对不上的地方。'
           : '左边这一整片全绿 —— 寄存器分配、溢出、指令选择这一整条链都没出错。'),
      W - 28, { size: 11 }), 14, y + 18,
      { size: 11, color: bad ? TEXT_BAD : C.mute });
  }

  /* ======================================================================
   * 分派
   * ==================================================================== */
  function draw(frame) {
    if (!frame || !el.canvas) return;
    var ph = frame.phase;
    if (ph === 'src' || ph === 'quads') return drawQuads(frame);
    if (ph === 'useDef') return drawUseDef(frame);
    if (ph === 'live') return drawLive(frame);
    if (ph === 'interfere') return drawInterfere(frame);
    if (ph === 'color') return drawColor(frame);
    if (ph === 'frame') return drawFrameBox(frame);
    if (ph === 'asm') return drawAsmMap(frame);
    if (ph === 'run') return drawRunChart(frame);
    blankNote('这一阶段没有画布内容');
  }
  /* ======================================================================
   * 面板：汇编行的语法着色
   * ==================================================================== */
  var REGLIKE = /^(eax|ebx|ecx|edx|r0|r1|RET|sp)$/;

  function asmHtml(t) {
    var m = /^([A-Z]+)\s*/.exec(t);
    if (!m) return esc(t);
    var mn = m[1];
    var rest = t.slice(m[0].length);
    var jump = /^(JMP|JZ|JNZ|CALL)$/.test(mn);
    var args = rest.split(/\s*,\s*/).filter(function (x) { return x !== ''; });
    var html = args.map(function (p, i) {
      if (REGLIKE.test(p)) return '<span class="rg">' + esc(p) + '</span>';
      if (/^\[/.test(p)) return '<span class="memo">' + esc(p) + '</span>';
      if (/^#/.test(p)) return '<span class="memo">' + esc(p) + '</span>';
      if (jump && i === args.length - 1 && /^[A-Za-z_]/.test(p)) {
        return '<span class="cm">' + esc(p) + '</span>';
      }
      return esc(p);
    }).join(', ');
    return '<span class="mn">' + esc(mn) + '</span>' + (html ? ' ' + html : '');
  }

  /* ======================================================================
   * 面板：寄存器 → 变量
   * ==================================================================== */
  function hotNode(frame) {
    var cs = frame.colorSteps;
    if (cs && cs.at === 'simplify') {
      var r = cs.removed || [];
      return r.length ? r[r.length - 1] : null;
    }
    if (cs && cs.at === 'select') {
      var s = cs.selectSteps || [];
      return s.length ? s[s.length - 1].v : null;
    }
    return null;
  }

  function renderColors(frame) {
    var cs = frame.colorSteps, ci = frame.colorInfo;
    var regs = (ci && ci.regs) || (cs && cs.regs) ||
               CG.REG_ORDER.slice(0, clamp(Number(el.k.value) || 4, 1, CG.REG_ORDER.length));
    var map = (ci && ci.color) || (cs && cs.color) || {};
    var spilled = (ci && ci.spilled) || (cs && cs.spilled) || null;
    var hot = hotNode(frame);

    var used = {};
    Object.keys(map).forEach(function (v) { used[map[v]] = 1; });
    var known = Object.keys(map).length > 0;

    var chips = regs.map(function (r) {
      var mem = Object.keys(map).filter(function (v) { return map[v] === r; });
      var cls = 'reg-chip ' + r + (used[r] ? '' : ' none') +
                (hot && mem.indexOf(hot) >= 0 ? ' hot' : '');
      var txt = !known ? '待分配' : (mem.length ? mem.join(' ') : '空');
      return '<span class="' + cls + '"><span class="rv">' + esc(r) + '</span>' +
             '<span>' + esc(txt) + '</span></span>';
    });

    if (spilled) {
      chips.push('<span class="reg-chip spill' +
        (hot && spilled.indexOf(hot) >= 0 ? ' hot' : '') + '">' +
        '<span class="rv">栈槽</span><span>' +
        escapedList(spilled) + '</span></span>');
    }
    el.colors.innerHTML = chips.join('');

    var hint = [];
    hint.push('K = ' + regs.length);
    if (ci) {
      hint.push('用掉 ' + Object.keys(used).length + ' 个');
      hint.push('溢出 ' + ci.spilled.length + ' 个');
    } else if (cs) {
      hint.push(cs.at === 'simplify' ? '简化中' : '选择中');
      hint.push('已处理 ' + (cs.at === 'simplify' ? (cs.removed || []).length
                                                  : (cs.selectSteps || []).length) + ' 个');
    } else {
      hint.push('还没开始分色');
    }
    el.colorHint.textContent = hint.join(' · ');

    /* 逐条列出这一阶段都动了谁 */
    var steps = [];
    if (cs && cs.at === 'simplify') {
      (cs.simplifySteps || []).forEach(function (s) {
        steps.push(['摘掉 ' + s.v,
          '度数 ' + s.deg + (s.potentialSpill ? '（≥ K，标成潜在溢出）' : '（< K，颜色稳够）') +
          '　摘完还剩 ' + s.leftAfter + ' 个']);
      });
    } else if (cs && cs.at === 'select') {
      (cs.selectSteps || []).forEach(function (s) {
        steps.push([s.v + (s.color ? ' → ' + s.color : ' → 溢出'),
          s.color ? ('避开邻居的 {' + (s.used || []).join(', ') + '}')
                  : '邻居把颜色全占了，退回内存：用之前 LOAD、定完 STORE']);
      });
    } else if (ci) {
      steps.push(['着色完成',
        '简化摘点 ' + (ci.simplifySteps || []).length + ' 次，' +
        '选择上色 ' + (ci.selectSteps || []).length + ' 次；' +
        '真溢出只认选择阶段的结果 —— ' + (ci.spilled.length ? ci.spilled.join('、') : '一个都没有')]);
    }
    el.colorSteps.innerHTML = steps.length
      ? steps.map(function (s) {
          return '<div class="kv-line"><span class="k">' + esc(s[0]) + '</span>' +
                 '<span class="v">' + md(s[1]) + '</span></div>';
        }).join('')
      : '<div class="empty-note">还没走到图着色</div>';
  }

  function escapedList(arr) {
    return arr.length ? arr.map(function (x) { return String(x); }).join(' ') : '（空）';
  }

  /* ======================================================================
   * 面板：use / def 与活跃集合
   * ==================================================================== */
  function liveHead(c1, c2, c3) {
    return '<div class="live-head"><span>' + c1 + '</span><span>' + c2 +
      '</span><span class="lh3">' + c3 + '</span></div>';
  }

  function renderLive(frame) {
    var blocks = frame.blocks || [];
    if (!blocks.length) {
      el.live.innerHTML = '<div class="empty-note">还没切出基本块</div>';
      el.liveHint.textContent = '';
      return;
    }
    var liv = frame.live;
    var ud = frame.useDef || [];
    var use = (liv && liv.use) ? liv.use : ud.map(function (r) { return r.use; });
    var def = (liv && liv.def) ? liv.def : ud.map(function (r) { return r.def; });

    var html = '<div style="font-size:11.5px;color:var(--text-mute);padding:0 0 6px">' +
      'use = 块内在被本块定值之前先读到的；def = 块内被定值过的</div>' +
      liveHead('块', 'use', 'def');
    html += blocks.map(function (b, i) {
      return '<div class="live-row"><span class="lb">B' + b.id + '</span>' +
        '<span class="lv">' + esc(setText(use[i] || [])) + '</span>' +
        '<span class="lv">' + esc(setText(def[i] || [])) + '</span></div>';
    }).join('');

    if (liv && liv.liveIn) {
      var settled = !!frame.liveSettled;
      html += '<div style="height:14px"></div>' +
        '<div style="font-size:11.5px;color:var(--text-mute);padding:0 0 6px">' +
        (settled ? '已经到不动点了（再代一轮一个都不变）'
                 : '还在迭代 —— 逆向扫、从后往前代，每轮只会变多') + '</div>' +
        liveHead('块', 'liveIn（进块时活着）', 'liveOut（出块时还活着）');
      html += blocks.map(function (b, i) {
        return '<div class="live-row' + (settled ? ' settled' : '') + '">' +
          '<span class="lb">B' + b.id + '</span>' +
          '<span class="lv">' + esc(setText((liv.liveIn || [])[i] || [])) + '</span>' +
          '<span class="lv">' + esc(setText((liv.liveOut || [])[i] || [])) + '</span></div>';
      }).join('');
    }

    var at = (liv && liv.atInstr) ? liv.atInstr.filter(function (x) {
      return x && x.after && x.after.length;
    }).length : 0;
    el.live.innerHTML = html;
    el.liveHint.textContent = blocks.length + ' 个块' +
      (frame.live && frame.liveSettled ? ' · 已收敛' : '') +
      (at ? ' · ' + at + ' 条指令后面还有活的变量' : '');
  }

  /* ======================================================================
   * 面板：目标代码
   * ==================================================================== */
  function renderAsm(frame) {
    var a = frame.asm;
    if (!a) {
      el.asm.innerHTML = '<div class="empty-note">还没生成目标代码</div>';
      el.asmHint.textContent = '';
      return;
    }
    var upTo = frame.asmUpTo === undefined ? a.lines.length - 1 : frame.asmUpTo;
    var mem = a.lines.filter(function (l) {
      return l.text.indexOf('LOAD') === 0 || l.text.indexOf('STORE') === 0;
    }).length;

    el.asmHint.textContent = '已生成 ' + (upTo + 1) + ' / ' + a.lines.length + ' 条' +
      ' · 栈访问 ' + mem + ' 条';
    el.asm.innerHTML = a.lines.map(function (l) {
      var cur = l.i === upTo && upTo < a.lines.length;
      var done = l.i < upTo;
      var spill = l.text.indexOf('LOAD') === 0 || l.text.indexOf('STORE') === 0;
      return '<div class="asm-row' + (cur ? ' cur' : (done ? ' done' : '')) +
        (spill ? ' spill' : '') + '">' +
        '<span class="ai">' + l.i + '</span>' +
        '<span class="at">' + asmHtml(l.text) + '</span>' +
        '<span class="aq">← ' + l.qi + '</span></div>';
    }).join('');
  }

  /* ======================================================================
   * 面板：活动记录
   * ==================================================================== */
  var ROW_LABEL = { arg: '实参', ret: '返回地址', ebp: '旧的 ebp',
                    saved: '保存的寄存器', spill: '溢出变量', free: '空闲' };

  function offText(off) {
    return off >= 0 ? '[ebp+' + off + ']' : '[ebp−' + (-off) + ']';
  }

  /**
   * 活动记录那一栏的行。
   * 引擎只在「活动记录布局」那一帧带 frameRows，往后（生成目标代码、跑对照）
   * 就只剩 frameInfo 了 —— 要是照抄 frameRows，人一旦走过那一帧，
   * 这一栏就整块变空，回头想再看一眼栈帧布局都没得看。
   * 所以 frameRows 缺了就照 frameInfo 现搭一份（顺序和引擎那边保持一致）。
   */
  function frameRowsOf(frame) {
    var fi = frame.frameInfo;
    if (!fi) return null;
    if (frame.frameRows) return frame.frameRows;
    var rows = [];
    Object.keys(fi.args).sort(function (a, b) { return fi.args[a] - fi.args[b]; })
      .forEach(function (v) { rows.push({ kind: 'arg', name: v, off: fi.args[v] }); });
    rows.push({ kind: 'ret', name: '返回地址', off: fi.retAddr });
    rows.push({ kind: 'ebp', name: '旧的 ebp', off: fi.oldEbp });
    Object.keys(fi.savedRegs).sort().forEach(function (r) {
      rows.push({ kind: 'saved', name: '保存的 ' + r, off: fi.savedRegs[r] });
    });
    Object.keys(fi.slots).sort().forEach(function (v) {
      rows.push({ kind: 'spill', name: v, off: fi.slots[v] });
    });
    return rows;
  }

  function renderFrameRows(frame) {
    var fi = frame.frameInfo;
    var rows = frameRowsOf(frame);
    if (!fi || !rows) {
      el.frame.innerHTML = '<div class="empty-note">还没排活动记录（要先有溢出名单）</div>';
      el.frameHint.textContent = '';
      return;
    }
    el.frameHint.textContent = 'rawSize ' + fi.rawSize + ' → 按 16 对齐 ' + fi.frameSize + ' 字节';
    el.frame.innerHTML = '<div class="frame-box">' + rows.map(function (r) {
      var desc = ROW_LABEL[r.kind] || '';
      if (r.kind === 'arg') desc = '第 ' + ((r.off - 8) / 4 + 1) + ' 个实参';
      return '<div class="frame-row ' + r.kind + '">' +
        '<span class="fl">' + esc(desc) + '</span>' +
        '<span class="fn">' + esc(r.name) + '</span>' +
        '<span class="fx">' + esc(offText(r.off)) + '</span></div>';
    }).join('') + '</div>';
  }

  /* ======================================================================
   * 面板：逐点对照
   * ==================================================================== */
  function renderRunBox(frame) {
    var info = frame.runInfo;
    if (!info) {
      el.runBox.innerHTML = '<div class="empty-note">还没跑到这一步。' +
        '前面那些「看起来对」的东西都不算数 —— 这一栏才是硬碰硬的对照。</div>';
      return;
    }
    var rows = info.rows || [];
    var bad = rows.filter(function (r) { return !r.ok; });
    var pts = rows.reduce(function (a, r) { return a + (r.points || 0); }, 0);

    var html = '<table class="tbl run-tbl"><thead><tr>' +
      '<th>输入</th><th>对照点</th><th>汇编步数</th><th>结论</th></tr></thead><tbody>';
    html += rows.map(function (r) {
      var env = info.vars.map(function (v) { return v + '=' + r.env[v]; }).join(' ');
      return '<tr><td class="dim" style="font-family:var(--mono)">' + esc(env) + '</td>' +
        '<td>' + (r.skipped ? '—' : r.points) + '</td>' +
        '<td class="dim">' + r.steps + '</td>' +
        '<td class="' + (r.skipped ? 'dim' : (r.ok ? 'ok' : 'bad')) + '">' +
        (r.skipped ? '跳过大步数' : (r.ok ? '✔ 一致' : '✘ 对不上')) + '</td></tr>';
    }).join('');
    html += '</tbody></table>';

    html += '<div class="verdict ' + (bad.length ? 'danger' : 'ok') +
      '" style="margin:12px 0 0">' +
      (bad.length
        ? ('<strong>' + bad.length + ' / ' + rows.length + ' 组对不上。</strong>例如 ' +
           esc(info.vars.map(function (v) { return v + '=' + bad[0].env[v]; }).join(' ')) +
           '：' + md(bad[0].diffs.join('；')))
        : ('<strong>' + rows.length + ' 组输入、共 ' + pts + ' 处变量读取，全部一致。</strong>' +
           '这是独立的第二套判据 —— 它不认识「活跃变量」「干涉图」「图着色」这些东西，' +
           '只是照着生成的汇编老老实实跑一遍，再和四元式解释器一寸一寸地对。' +
           '两条完全不同的路走到同一个结果上，才敢说寄存器分配没出错。')) +
      '</div>';

    el.runBox.innerHTML = html;
  }

  /* ======================================================================
   * 面板：统计 / 自检 / 日志 / 图例
   * ==================================================================== */
  function renderStats(frame) {
    var r = out.result;
    var regs = (frame.colorInfo && frame.colorInfo.regs) ||
               (frame.colorSteps && frame.colorSteps.regs) ||
               CG.REG_ORDER.slice(0, clamp(Number(el.k.value) || 4, 1, CG.REG_ORDER.length));
    var K = (frame.colorInfo && frame.colorInfo.K) ||
            (frame.colorSteps && frame.colorSteps.K) || regs.length;

    var usedCols = '—';
    var cmap = (frame.colorInfo && frame.colorInfo.color) || (frame.colorSteps && frame.colorSteps.color);
    if (cmap) {
      var u = {};
      Object.keys(cmap).forEach(function (v) { u[cmap[v]] = 1; });
      usedCols = Object.keys(u).length;
    }
    var spN = '—';
    if (frame.colorInfo) spN = frame.colorInfo.spilled.length;
    else if (frame.colorSteps && frame.colorSteps.spilled) spN = frame.colorSteps.spilled.length;

    var runPts = '—';
    if (frame.runInfo) {
      runPts = (frame.runInfo.rows || []).reduce(function (a, x) { return a + (x.points || 0); }, 0);
    }

    var vals = [
      ['四元式', frame.quads ? frame.quads.length : r.quads],
      ['基本块', frame.blocks ? frame.blocks.length : r.blocks],
      ['变量', frame.graph ? Object.keys(frame.graph.nodes).length : r.vars],
      ['干涉边', frame.graph ? frame.graph.edges.length : r.edges],
      ['入口团', frame.graph ? frame.graph.entryClique.length : r.entryClique],
      ['寄存器 K', K],
      ['用到的颜色', usedCols],
      ['溢出变量', spN],
      ['汇编行数', frame.asm ? frame.asm.lines.length : r.asmLines],
      ['栈访问', r.memOps],
      ['帧大小', (frame.frameInfo ? frame.frameInfo.frameSize : r.frameSize) + ' B'],
      ['对照点', runPts]
    ];
    el.stats.innerHTML = vals.map(function (v) {
      return '<div class="stat"><div class="k">' + v[0] + '</div>' +
             '<div class="v small">' + v[1] + '</div></div>';
    }).join('');
  }

  function renderInv(frame) {
    var rows = frame.inv || [];
    var pass = 0, skip = 0, badn = 0;
    rows.forEach(function (r) {
      if (r.skip) { skip += 1; return; }
      if (r.ok) pass += 1; else badn += 1;
    });
    var headCls = badn ? 'bad' : 'ok';
    var headTxt = badn
      ? ('✘ 这一帧有 ' + badn + ' 条不成立')
      : ('✔ 这一帧全部成立（' + pass + ' 条通过，' + skip + ' 条此刻不适用）');
    el.inv.innerHTML = '<div class="inv-head ' + headCls + '">' + headTxt + '</div>' +
      '<table class="tbl inv-tbl"><tbody>' + rows.map(function (r) {
        var cls = r.skip ? 'skip' : (r.ok ? '' : 'bad');
        var mark = r.skip ? '— 跳过' : (r.ok ? '✔' : '✘');
        return '<tr class="' + cls + '"><td>' + mark + '</td>' +
          '<td style="font-weight:600">' + esc(r.name) + '</td>' +
          '<td style="color:var(--text-mute)">' + md(r.msg) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function renderLog() {
    var back = [];
    for (var i = player.idx; i >= 0 && back.length < 16; i--) {
      var f = player.frames[i];
      if (!f) continue;
      back.push('<div class="ev-row' + (i === player.idx ? ' cur' : '') + '">' +
        '<span class="ev-t">' + String(f.i + 1).padStart(2, '0') + '</span>' +
        '<span class="ev-c"><b>' + esc(f.phase) + '</b>　' + md(f.title) + '</span></div>');
    }
    el.log.innerHTML = back.join('') || '<div class="empty-note">还没有步骤</div>';
  }

  /* ======================================================================
   * 图例与阶段说明
   * ==================================================================== */
  var PHASE_COLOR = {
    src: C.purple, quads: C.cyan, useDef: C.teal, live: C.brand,
    interfere: C.pink, color: C.ok, frame: C.warn, asm: C.brand, run: C.purple
  };
  var PHASE_NAME = {
    src: '待处理的中间代码', quads: '四元式表', useDef: '块级 use / def',
    live: '活跃变量分析（逆向迭代）', interfere: '建干涉图', color: '图着色：简化 / 选择',
    frame: '活动记录布局', asm: '生成目标代码', run: '把目标代码跑起来对照'
  };
  var PHASE_BADGE = {
    src: 'blue', quads: 'blue', useDef: 'blue', live: 'orange',
    interfere: 'purple', color: 'purple', frame: 'orange', asm: 'green', run: 'green'
  };
  var PROG_NOTE = {
    src: '代码生成接在优化后面，管的是「这些值往哪儿放」',
    quads: '四元式一个字都不改，后面所有分析都在它上面做',
    useDef: '那个「定值之前」是关键：块内先写后读的不算 use',
    live: '逆向迭代：从出口倒着往前推，初值全取空集',
    interfere: 'd 跟「这条指令之后还活着的其他变量」连边，d 自己和操作数都不连',
    color: '先摘点（度数 < K），再弹回来分色；分不到颜色才是真溢出',
    frame: 'ebp 以上是调用者的，以下是本层的；溢出变量各占一个槽位',
    asm: '抢到寄存器的直接用名字，没抢到的 LOAD / STORE',
    run: '不看任何中间结论，照汇编跑一遍，和四元式解释器逐点对'
  };

  function legendItems(frame) {
    var ph = frame.phase;
    if (ph === 'src' || ph === 'quads' || ph === 'useDef' || ph === 'live') {
      return [['#f8fafc', '隔行底色'], ['#075985', 'use / liveIn'], ['#065f46', 'def / 已收敛']];
    }
    if (ph === 'interfere') {
      return [['#ddd6fe', '度数高（挡的人多）'], ['#f1f5f9', '度数低'],
              ['#c4b5fd', '入口团的边'], ['#a78bfa', '紫环 = 入口团成员']];
    }
    if (ph === 'color') {
      return [['#e0e7ff', 'eax'], ['#d1fae5', 'ebx'], ['#fef3c7', 'ecx'], ['#fce7f3', 'edx'],
              ['#fee2e2', '溢出（退回内存）'], ['#f8fafc', '还没轮到 / 已摘掉']];
    }
    if (ph === 'frame') {
      return [['#e0f2fe', '实参'], ['#fef3c7', '返回地址'], ['#ede9fe', '旧的 ebp'],
              ['#fee2e2', '溢出变量']];
    }
    if (ph === 'asm') {
      return [['#eef1fe', '正在生成的这条'], ['#fff7ed', '栈访问（LOAD / STORE）'],
              ['#6b7280', '已生成']];
    }
    if (ph === 'run') {
      return [['#10b981', '一致'], ['#ef4444', '对不上'], ['#cbd5e1', '跳过大步数']];
    }
    return [];
  }

  function renderLegend(frame) {
    el.legend.innerHTML = legendItems(frame).map(function (it) {
      return '<span class="item"><span class="sw" style="background:' + it[0] +
        ';border:1px solid ' + C.border2 + '"></span>' + esc(it[1]) + '</span>';
    }).join('');
  }

  /* ======================================================================
   * 总渲染
   * ==================================================================== */
  function render(frame, idx, total) {
    if (!frame) return;
    draw(frame);
    renderColors(frame);
    renderLive(frame);
    renderAsm(frame);
    renderFrameRows(frame);
    renderRunBox(frame);
    renderStats(frame);
    renderInv(frame);
    renderLog();
    renderLegend(frame);

    var col = PHASE_COLOR[frame.phase] || C.brand;
    el.phase.innerHTML = '<span class="ph-dot" style="background:' + col + '"></span>' +
      '<span><b>' + md(frame.title || '') + '</b><br>' +
      '<span style="color:var(--text-mute)">' + esc(PHASE_NAME[frame.phase] || frame.phase) +
      '</span></span>';

    var cls = PHASE_BADGE[frame.phase] || 'blue';
    if (frame.phase === 'run' && frame.runInfo && !frame.runInfo.allSame) cls = 'red';
    el.badge.textContent = frame.badge || '';
    el.badge.className = 'badge ' + cls;

    el.note.innerHTML = md(frame.note || '');
    el.progress.textContent = (idx + 1) + ' / ' + total;
    el.progNote.textContent = PROG_NOTE[frame.phase] || '';
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  /* 重建之后停在「同一个阶段」，而不是打回第 1 帧。
     这个页面的主要玩法是把 K 滑块拖来拖去 —— 人正盯着干涉图看颜色怎么变，
     一拖滑块却被弹回「四元式表」从头再来，那就没法对照了。
     帧号本身没法沿用（K 一变帧的条数就变了），但阶段是稳的。 */
  function seekPhase(ph) {
    if (!ph) return;
    for (var i = 0; i < out.frames.length; i++) {
      if (out.frames[i].phase === ph) {
        player.idx = i;
        render(out.frames[i], i, out.frames.length);
        return;
      }
    }
  }

  function rebuild() {
    var keep = (player && player.frames.length && player.cur()) ? player.cur().phase : null;
    var opts = {};
    if (kOverride) {
      opts.regs = CG.REG_ORDER.slice(0, clamp(Number(el.k.value) || 4, 1, CG.REG_ORDER.length));
    }
    out = CG.run(el.preset.value, opts);
    player.load(out.frames);
    seekPhase(keep);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    var P = CG.PRESETS[el.preset.value];
    el.desc.innerHTML = '<strong>' + esc(P.name) + '</strong><br>' + md(P.desc || '');
    var lines = (P.src || '').split('\n');
    var qs = out.frames[0].quads || [];
    el.srcHint.textContent = lines.length + ' 行源码 · ' + qs.length + ' 条四元式';
    el.src.textContent = (P.src || '') + '\n' + '─'.repeat(30) + '\n' +
      qs.map(function (qq, i) {
        return (i < 10 ? ' ' : '') + i + '   ' + qq.text;
      }).join('\n');
  }

  function syncK() {
    var P = CG.PRESETS[el.preset.value];
    var K = (P.regs && P.regs.length) || CG.REG_ORDER.length;
    el.k.value = K;
    el.kVal.textContent = K;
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
      preset: q('cgPreset'), desc: q('cgDesc'), src: q('cgSrc'), srcHint: q('cgSrcHint'),
      k: q('cgK'), kVal: q('cgKVal'),
      speed: q('cgSpeedRange'), speedVal: q('cgSpeedVal'),
      run: q('cgRun'), step: q('cgStep'), reset: q('cgReset'),
      stats: q('cgStats'), phase: q('cgPhase'), canvas: q('cgCanvas'),
      legend: q('cgLegend'), progress: q('cgProgress'), progNote: q('cgProgNote'),
      badge: q('cgBadge'),
      colors: q('cgColors'), colorHint: q('cgColorHint'), colorSteps: q('cgColorSteps'),
      live: q('cgLive'), liveHint: q('cgLiveHint'),
      asm: q('cgAsm'), asmHint: q('cgAsmHint'),
      frame: q('cgFrame'), frameHint: q('cgFrameHint'),
      runBox: q('cgRunBox'),
      inv: q('cgInv'), log: q('cgLog'), note: q('cgNote')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(CG.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + CG.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'spill';          /* 这个算例把图、团、溢出、LOAD/STORE 全用上了 */

    player = new root.CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', function () {
      kOverride = false;               /* 换算例就把滑块复位，尊重算例自己的寄存器数 */
      syncK();
      rebuild();
    });
    el.k.addEventListener('input', function () {
      kOverride = true;
      el.kVal.textContent = el.k.value;
      rebuild();
    });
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

    syncK();
    rebuild();
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.codegen = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

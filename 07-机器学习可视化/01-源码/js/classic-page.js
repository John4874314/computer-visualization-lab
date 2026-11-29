/**
 * ============================================================================
 * 经典算法页：把 K-means / 决策树 / KNN / 逻辑回归 四种过程画出来
 * ============================================================================
 * 四种算法的「帧」结构完全不一样，所以这里没有强行抽象成一个通用渲染器，
 * 而是四个各写各的 —— 硬凑成一套反而会让每一处都得写 if 分支。
 *
 * 共用的只有三件事：
 *   · 数据坐标 → 画布坐标的映射（makeMap），带等比例缩放，免得圆被拉成椭圆；
 *   · 坐标框与刻度（drawAxes）；
 *   · 明细面板与自检面板的渲染（纯 HTML，和画布无关）。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil, L = root.CpLayout, E = root.CpClassicEngine;
  if (!U || !E) return;

  function el(id) { return document.getElementById(id); }
  function esc(s) { return U.esc(s); }

  /* 类别配色。最多用到 3 类，多出来的循环取 */
  var PALETTE = [
    U.COLOR.brand, U.COLOR.ok, U.COLOR.warn,
    U.COLOR.purple, U.COLOR.cyan, U.COLOR.pink
  ];

  /** #rrggbb + alpha → rgba(...)，用来画淡色底纹和细连线 */
  function withAlpha(hex, a) {
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function fmt(v, d) {
    if (v === null || v === undefined) return '—';
    if (typeof v !== 'number') return String(v);
    if (isNaN(v)) return 'NaN';
    if (!isFinite(v)) return v > 0 ? '+∞' : '−∞';
    var a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-4)) return v.toExponential(2);
    return String(Number(v.toFixed(d === undefined ? 4 : d)));
  }

  /* ==========================================================================
     1. 数据坐标 → 画布坐标
     ========================================================================== */
  function dataBBox(pts, frac) {
    var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    pts.forEach(function (p) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    });
    frac = frac === undefined ? 0.09 : frac;
    var px = (x1 - x0) * frac || 1, py = (y1 - y0) * frac || 1;
    return { x0: x0 - px, x1: x1 + px, y0: y0 - py, y1: y1 + py };
  }

  /**
   * 等比例映射：短的那一边居中留白。
   * 不用等比例的话，KNN 的决策面网格会被拉成长方形，看起来像失真 ——
   * 而「K=1 的边界是中垂线」这件事，一旦不是等比例就不成立了。
   */
  function makeMap(bbox, W, H, pad) {
    pad = pad || {};
    var pl = pad.l === undefined ? 46 : pad.l;
    var pr = pad.r === undefined ? 18 : pad.r;
    var pt = pad.t === undefined ? 16 : pad.t;
    var pb = pad.b === undefined ? 32 : pad.b;
    var iw = W - pl - pr, ih = H - pt - pb;
    var bw = bbox.x1 - bbox.x0 || 1, bh = bbox.y1 - bbox.y0 || 1;
    var s = Math.min(iw / bw, ih / bh);
    var ox = pl + (iw - bw * s) / 2;
    var oy = pt + (ih - bh * s) / 2;
    return {
      s: s, bbox: bbox, iw: iw, ih: ih, ox: ox, oy: oy,
      x: function (v) { return ox + (v - bbox.x0) * s; },
      y: function (v) { return oy + (bbox.y1 - v) * s; }
    };
  }

  /** 坐标框 + 四边刻度。刻度值取「好看的整数」，不直接照搬数据端点 */
  function drawAxes(ctx, W, H, map, opt) {
    opt = opt || {};
    var b = map.bbox;
    U.line(ctx, map.x(b.x0), map.y(b.y0), map.x(b.x1), map.y(b.y0), U.COLOR.border2, 1.2);
    U.line(ctx, map.x(b.x0), map.y(b.y0), map.x(b.x0), map.y(b.y1), U.COLOR.border2, 1.2);

    function ticks(lo, hi) {
      var span = hi - lo;
      var step = Math.pow(10, Math.floor(Math.log(span / 4) / Math.LN10));
      var norm = span / 4 / step;
      if (norm >= 5) step *= 5; else if (norm >= 2) step *= 2;
      var out = [], v = Math.ceil(lo / step) * step;
      for (var guard = 0; v <= hi + 1e-9 && guard < 40; guard++, v += step) out.push(v);
      return out;
    }

    ticks(b.x0, b.x1).forEach(function (v) {
      var px = map.x(v);
      if (px < map.x(b.x0) - 1 || px > map.x(b.x1) + 1) return;
      U.line(ctx, px, map.y(b.y0), px, map.y(b.y0) + 4, U.COLOR.border2, 1);
      U.text(ctx, fmt(v, 1), px, map.y(b.y0) + 13,
        { size: 9.5, color: U.COLOR.mute, align: 'center' });
    });
    ticks(b.y0, b.y1).forEach(function (v) {
      var py = map.y(v);
      if (py < map.y(b.y1) - 1 || py > map.y(b.y0) + 1) return;
      U.line(ctx, map.x(b.x0) - 4, py, map.x(b.x0), py, U.COLOR.border2, 1);
      U.text(ctx, fmt(v, 1), map.x(b.x0) - 7, py,
        { size: 9.5, color: U.COLOR.mute, align: 'right' });
    });

    /* 轴名 */
    if (opt.xLabel) {
      U.text(ctx, opt.xLabel, map.x(b.x1), map.y(b.y0) + 22,
        { size: 10, color: U.COLOR.dim, align: 'right' });
    }
    if (opt.yLabel) {
      U.text(ctx, opt.yLabel, map.x(b.x0), map.y(b.y1) - 10,
        { size: 10, color: U.COLOR.dim, align: 'left' });
    }
  }

  /** 画一个点：实心圆 + 白描边，白描边让密集区也能数清个数 */
  function dot(ctx, x, y, r, color, ring) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    if (ring !== false) {
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ==========================================================================
     2. K-means 的绘制
     ==========================================================================
     两个关键选择：
       · 点的颜色按**归属簇**上色，不按真实标签 —— 要看的正是「它被分到哪一堆」；
       · update 帧上画一根从旧簇心到新簇心的箭头 —— 「先分配、再移动」的
         那个「移动」由此看得见，否则只看到簇心突然换了位置。
     ========================================================================== */
  function drawKmeans(ctx, W, H, f, opt) {
    var map = opt.map;
    drawAxes(ctx, W, H, map, { xLabel: 'x₁', yLabel: 'x₂' });
    var K = f.cents.length;

    /* ---- 到簇心的连线（起始帧没有归属，不画） ---- */
    if (f.assign) {
      f.pts.forEach(function (p, i) {
        var c = f.assign[i].c;
        if (c < 0) return;
        var col = PALETTE[c % PALETTE.length];
        U.line(ctx, map.x(p[0]), map.y(p[1]),
               map.x(f.cents[c][0]), map.y(f.cents[c][1]),
               withAlpha(col, f.phase === 'assign' ? 0.30 : 0.16), 1);
      });
    }

    /* ---- 数据点 ---- */
    f.pts.forEach(function (p, i) {
      var c;
      if (f.assign) c = f.assign[i].c;
      else c = ((f.labels[i] % K) + K) % K;
      var col = PALETTE[c % PALETTE.length];

      /* 这里**不**标「归属和真实标签不一致」——
         簇的编号本来就是任意的：图上 C1 完全可能落在数据集里第 3 个簇的位置。
         拿编号去比标签，只会制造一堆假的「分错了」。要看分得准不准，
         得比对「簇心集合」和「真实中心集合」，那是终点帧的事。 */
      dot(ctx, map.x(p[0]), map.y(p[1]), 4.4, col);
    });

    /* ---- 簇心移动的箭头（只在更新帧） ---- */
    if (f.phase === 'update' && f.centsPrev) {
      f.cents.forEach(function (c, k) {
        var x1 = map.x(f.centsPrev[k][0]), y1 = map.y(f.centsPrev[k][1]);
        var x2 = map.x(c[0]), y2 = map.y(c[1]);
        if (Math.hypot(x2 - x1, y2 - y1) < 1.5) return;
        L.curveArrow(ctx, x1, y1, x2, y2, 0, withAlpha(PALETTE[k % PALETTE.length], 0.85), 2.2);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = withAlpha(U.COLOR.mute, 0.55);
        ctx.lineWidth = 1;
        ctx.arc(x1, y1, 11, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      });
    }

    /* ---- 簇心 ---- */
    f.cents.forEach(function (c, k) {
      var px = map.x(c[0]), py = map.y(c[1]);
      var col = PALETTE[k % PALETTE.length];
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      U.cross(ctx, px, py, 3.6, col);
      ctx.restore();
      U.text(ctx, 'C' + (k + 1), px, py - 14,
        { size: 10, weight: '700', color: col, align: 'center' });
    });

    /* ---- 右下角的目标函数读数 ---- */
    if (f.inertia !== null && f.inertia !== undefined) {
      U.text(ctx, '目标函数 J = ' + fmt(f.inertia, 4), W - 16, H - 14,
        { size: 11, mono: true, color: U.COLOR.text, align: 'right' });
    }
  }

  /* ===== 段一结束，续段二（决策树绘制） ===== */
  /* ==========================================================================
     3. 决策树的绘制
     ==========================================================================
     有意思的地方在于帧是「渐进揭示」的：第 k 帧只展开了前 k 个内部节点。
     所以这里先把扁平的 tree 数组还原成可递归的结构，**只挂上已经展开的子节点**，
     其余留着不画 —— 树就一截一截长出来了。
     未展开的节点画成灰色虚线框，和已确定的实线框区分开。
     ========================================================================== */
  function buildTreeForDraw(f) {
    var byPath = {};
    f.tree.forEach(function (n) { byPath[n.path] = n; });
    var opened = {};
    (f.opened || []).forEach(function (p) { opened[p] = 1; });

    function build(path) {
      var rec = byPath[path];
      if (!rec) return null;
      var open = !!opened[path];
      return {
        path: path, rec: rec, open: open,
        kids: open ? rec.kids.map(build).filter(Boolean) : []
      };
    }
    return { node: build('root'), byPath: byPath };
  }

  function drawTreeView(ctx, W, H, f, opt) {
    var built = buildTreeForDraw(f);
    if (!built.node) return;

    /* 标签 → 颜色。按标签在表里首次出现的顺序分配，保证同一张表里稳定 */
    var labelColor = {}, li = 0;
    f.rows.forEach(function (r) {
      if (labelColor[r.y] === undefined) labelColor[r.y] = PALETTE[li++ % PALETTE.length];
    });

    var lay = L.treeLayout(built.node, {
      kidsOf: function (n) { return n.kids; },
      nodeW: 66, nodeH: 30, gapX: 14, rowH: 68
    });

    /* 树比画布宽时整体缩放 —— 硬挤会把标签叠在一起 */
    var avail = W - 28;
    var scale = Math.min(1, avail / Math.max(1, lay.W));
    var drawH = lay.H + 34;

    ctx.save();
    ctx.translate((W - lay.W * scale) / 2, Math.max(24, (H - drawH) / 2));
    ctx.scale(scale, scale);

    L.drawTree(ctx, lay, {
      boxOf: function (n) {
        var rec = n.rec;

        /* 还没轮到的节点：只留一个灰框，不透露它是什么 */
        if (!n.open && n.path !== 'root') {
          return {
            w: 52, h: 24, fill: U.COLOR.panel2,
            stroke: U.COLOR.border2, width: 1.1, radius: 6,
            text: '?', size: 12, color: U.COLOR.mute
          };
        }

        if (rec.leaf) {
          var c = labelColor[rec.label] || U.COLOR.dim;
          return {
            w: 62, h: 30, fill: withAlpha(c, 0.13),
            stroke: c, width: 1.8, radius: 7,
            text: String(rec.label), size: 13, weight: '700', color: c,
            sub: 'n=' + rec.n + (rec.impurity < 1e-12 ? ' 纯' : ' 未纯'),
            subColor: U.COLOR.mute
          };
        }

        var isFocus = f.focus === n.path;
        return {
          w: 66, h: 30,
          fill: isFocus ? withAlpha(U.COLOR.brand, 0.14) : '#ffffff',
          stroke: isFocus ? U.COLOR.brand : U.COLOR.border2,
          width: isFocus ? 2.4 : 1.4,
          radius: 7,
          ring: isFocus ? withAlpha(U.COLOR.brand, 0.30) : null,
          ringWidth: 2.6,
          text: rec.splitFeat || '?', size: 12.5, weight: '700',
          color: isFocus ? U.COLOR.brandDark : U.COLOR.text,
          sub: 'n=' + rec.n + '  ' + (f.metric === 'gini' ? 'G' : 'H') +
               '=' + fmt(rec.impurity, 3),
          subColor: U.COLOR.mute
        };
      },
      linkOf: function (parent, child, i) {
        var cr = child.rec;
        var c = labelColor[cr.label] || U.COLOR.border2;
        return {
          color: child.open ? withAlpha(c, 0.75) : U.COLOR.border2,
          width: child.open ? 1.6 : 1.1,
          label: child.onValue === undefined ? '' : String(child.onValue),
          labelColor: U.COLOR.dim
        };
      }
    });

    ctx.restore();

    /* 顶部提示：展开进度。只数**内部节点** ——
       f.opened 里混着叶子，直接取长度会和分母（内部节点数）不是一个东西 */
    var opened = f.opened || [];
    var internals = f.tree.filter(function (n) { return !n.leaf; });
    var nOpen = internals.filter(function (n) { return opened.indexOf(n.path) >= 0; }).length;
    U.text(ctx, '已展开 ' + nOpen + ' / ' + internals.length + ' 个决策节点',
      14, 16, { size: 10.5, color: U.COLOR.mute });
    if (f.phase === 'end') {
      U.text(ctx, '叶子 ' + f.leafCount + ' 片 · 节点 ' + f.nodeCount +
                  ' 个 · 深度 ' + f.treeDepth,
        W - 14, 16, { size: 10.5, color: U.COLOR.mute, align: 'right' });
    }
  }

  /* ===== 段二结束，续段三（KNN 绘制） ===== */
  /* ==========================================================================
     4. KNN 的绘制
     ==========================================================================
     三层信息叠在同一张图上，从底到顶：
       ① 决策面网格 —— 每格单独判一次类，铺满整片区域；
       ② 训练点 —— 颜色即类别；
       ③ 本次查询 —— 查询点、它圈中的 K 个邻居、以及它们到查询点的连线。
     查询帧不画网格（只关心「这几个邻居是谁」），决策面帧才画网格 ——
     一帧里塞太多东西反而什么都看不清。
     ========================================================================== */
  function labelColorMap(labels) {
    var m = {}, i = 0;
    labels.forEach(function (v) {
      if (m[v] === undefined) m[v] = PALETTE[i++ % PALETTE.length];
    });
    return m;
  }

  function drawKnnView(ctx, W, H, f, opt) {
    var map = opt.map;
    var lc = labelColorMap(f.labels);
    var N = f.gridN || 0;

    /* ---- ① 决策面网格 ---- */
    if (f.grid && N) {
      var dw = (map.bbox.x1 - map.bbox.x0) / N;
      var dh = (map.bbox.y1 - map.bbox.y0) / N;
      for (var j = 0; j < N; j++) {
        for (var i = 0; i < N; i++) {
          var xa = map.x(map.bbox.x0 + i * dw);
          var xb = map.x(map.bbox.x0 + (i + 1) * dw);
          var ya = map.y(map.bbox.y0 + (j + 1) * dh);
          var yb = map.y(map.bbox.y0 + j * dh);
          ctx.fillStyle = withAlpha(lc[f.grid[j][i]] || U.COLOR.mute, 0.20);
          ctx.fillRect(xa, ya, (xb - xa) + 0.6, (yb - ya) + 0.6);
        }
      }
    }

    drawAxes(ctx, W, H, map, { xLabel: 'x₁', yLabel: 'x₂' });

    /* ---- ② 训练点。错标点单独描一圈红，否则看不出「这几个是故意的」 ---- */
    f.pts.forEach(function (p, i) {
      var px = map.x(p[0]), py = map.y(p[1]);
      var isNoisy = f.noisyAt && f.noisyAt.indexOf(i) >= 0;
      if (isNoisy) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, 8.5, 0, Math.PI * 2);
        ctx.setLineDash([2.5, 2.5]);
        ctx.strokeStyle = U.COLOR.danger;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
      dot(ctx, px, py, 4.2, lc[f.labels[i]] || U.COLOR.mute);
    });

    /* ---- ③ 本次查询 ---- */
    var qList = f.queries || [];
    qList.forEach(function (q, qi) {
      var cur = f.phase === 'query' && qi === f.qIndex;
      var px = map.x(q[0]), py = map.y(q[1]);
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, cur ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = cur ? '#ffffff' : 'rgba(255,255,255,0.75)';
      ctx.fill();
      ctx.strokeStyle = cur ? U.COLOR.text : U.COLOR.mute;
      ctx.lineWidth = cur ? 2.4 : 1.2;
      if (!cur) ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.restore();
      if (cur) {
        /* 查询点上的十字，和训练点区分开 */
        U.cross(ctx, px, py, 3.4, U.COLOR.text);
      }
      U.text(ctx, 'Q' + (qi + 1), px, py - 15,
        { size: 10, weight: '700', color: cur ? U.COLOR.text : U.COLOR.mute, align: 'center' });
    });

    /* ---- ④ 邻居高亮 ---- */
    if (f.phase === 'query' && f.neighbors) {
      var q = f.q;
      var qx = map.x(q[0]), qy = map.y(q[1]);

      /* 先画连线，后画圆，圆才能盖住线头 */
      f.neighbors.forEach(function (t) {
        U.line(ctx, qx, qy, map.x(t.x[0]), map.y(t.x[1]),
               withAlpha(lc[t.label] || U.COLOR.mute, 0.85), 1.8);
      });
      f.neighbors.forEach(function (t) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(map.x(t.x[0]), map.y(t.x[1]), 7.6, 0, Math.PI * 2);
        ctx.strokeStyle = lc[t.label] || U.COLOR.mute;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.restore();
      });

      /* 邻居的距离标注：只标前 3 个，全标会糊成一片 */
      f.neighbors.slice(0, 3).forEach(function (t, k) {
        var mx = (qx + map.x(t.x[0])) / 2, my = (qy + map.y(t.x[1])) / 2;
        U.text(ctx, 'd' + (k + 1) + '=' + fmt(t.d, 2), mx + 6, my - 6,
          { size: 9.5, mono: true, color: U.COLOR.dim });
      });
    }

    /* ---- 右下角：投票结果 ---- */
    if (f.phase === 'query' && f.votes) {
      var parts = Object.keys(f.votes).map(function (k) {
        return k + '：' + f.votes[k] + ' 票';
      });
      var txt = 'K=' + f.K + '  ' + parts.join('   ') + '  → 判「' + f.predict + '」' +
                (f.tied ? '（平票）' : '');
      var tw = ctx.measureText ? 0 : 0;
      ctx.save();
      ctx.font = '600 11px ' + U.MONO;
      tw = ctx.measureText(txt).width;
      ctx.restore();
      ctx.save();
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.strokeStyle = f.tied ? U.COLOR.warn : U.COLOR.border2;
      ctx.lineWidth = 1.2;
      U.roundRect(ctx, W - tw - 30, H - 32, tw + 20, 22, 6);
      ctx.fill(); ctx.stroke();
      ctx.restore();
      U.text(ctx, txt, W - 20, H - 21,
        { size: 11, mono: true, weight: '600', align: 'right',
          color: f.tied ? U.COLOR.warn : U.COLOR.text });
    }

    /* ---- 决策面帧的角落读数 ---- */
    if (f.phase === 'boundary' || f.phase === 'end') {
      var note = 'K=' + f.K + ' · ' + N + '×' + N + ' 格';
      if (f.looErr !== undefined) {
        note += ' · 留一法错分率 ' + fmt(f.looErr * 100, 1) + '%';
      }
      U.text(ctx, note, W - 16, H - 14,
        { size: 11, mono: true, color: U.COLOR.text, align: 'right' });
    }
  }

  /* ===== 段三结束，续段四（逻辑回归绘制） ===== */
  /* ==========================================================================
     5. 逻辑回归的绘制
     ==========================================================================
     这张图想说的话只有一句：**模型学到的是一条直线**。
     所以概率场用两色插值铺底 —— 一条直线把整片区域切成两半，
     颜色从蓝色平滑过渡到橙色，过渡带就落在直线上（p = 0.5）。
     边界是弯的？不可能。
     ========================================================================== */
  function toRGB(hex) {
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mixHex(h0, h1, t, a) {
    var a0 = toRGB(h0), a1 = toRGB(h1);
    return 'rgba(' +
      Math.round(a0[0] + (a1[0] - a0[0]) * t) + ',' +
      Math.round(a0[1] + (a1[1] - a0[1]) * t) + ',' +
      Math.round(a0[2] + (a1[2] - a0[2]) * t) + ',' + a + ')';
  }

  /** 由 w、b 现算直线与包围盒的两个交点（与引擎里的 boundaryLine 同一套算法） */
  function lineFromWB(w, b, bb) {
    var pts = [];
    if (Math.abs(w[1]) > 1e-12) {
      pts.push([bb.x0, -(w[0] * bb.x0 + b) / w[1]]);
      pts.push([bb.x1, -(w[0] * bb.x1 + b) / w[1]]);
    } else if (Math.abs(w[0]) > 1e-12) {
      var xc = -b / w[0];
      pts.push([xc, bb.y0]); pts.push([xc, bb.y1]);
    }
    return pts;
  }

  function drawLogregView(ctx, W, H, f, opt) {
    var map = opt.map;
    var lc = labelColorMap(f.labels);
    var c0 = lc[0] || U.COLOR.brand;
    var c1 = lc[1] || U.COLOR.warn;
    var N = f.gridN || 0;

    /* ---- 概率场 ---- */
    if (f.field && N) {
      var dw = (map.bbox.x1 - map.bbox.x0) / N;
      var dh = (map.bbox.y1 - map.bbox.y0) / N;
      for (var j = 0; j < N; j++) {
        for (var i = 0; i < N; i++) {
          var p = f.field[j * N + i].p;
          var xa = map.x(map.bbox.x0 + i * dw);
          var xb = map.x(map.bbox.x0 + (i + 1) * dw);
          var ya = map.y(map.bbox.y0 + (j + 1) * dh);
          var yb = map.y(map.bbox.y0 + j * dh);
          ctx.fillStyle = mixHex(c0, c1, p, 0.42);
          ctx.fillRect(xa, ya, (xb - xa) + 0.6, (yb - ya) + 0.6);
        }
      }
    }

    drawAxes(ctx, W, H, map, { xLabel: 'x₁', yLabel: 'x₂' });

    /* ---- 决策直线 ---- */
    var seg = f.boundary ? f.boundary.seg : lineFromWB(f.w, f.b, map.bbox);
    if (seg && seg.length === 2) {
      ctx.save();
      ctx.strokeStyle = U.COLOR.text;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(map.x(seg[0][0]), map.y(seg[0][1]));
      ctx.lineTo(map.x(seg[1][0]), map.y(seg[1][1]));
      ctx.stroke();
      ctx.restore();

      /* 直线两端标 w·x + b = 0，提醒「这条线的方程长这样」 */
      U.text(ctx, 'w·x + b = 0', map.x(seg[1][0]) - 6, map.y(seg[1][1]) - 12,
        { size: 10, mono: true, color: U.COLOR.text, align: 'right' });
    }

    /* ---- 训练点 ---- */
    f.pts.forEach(function (p, i) {
      var px = map.x(p[0]), py = map.y(p[1]);
      dot(ctx, px, py, 4.6, lc[f.labels[i]] || U.COLOR.mute);
    });

    /* ---- 左下角：权重读数 ---- */
    U.text(ctx, 'w = [' + f.w.map(function (v) { return fmt(v, 3); }).join(', ') +
                ']   b = ' + fmt(f.b, 3),
      14, H - 14, { size: 10.5, mono: true, color: U.COLOR.text });

    /* ---- 右下角：损失 ---- */
    var note = '损失 ' + fmt(f.loss, 5);
    if (f.accuracy !== undefined) note += ' · 准确率 ' + fmt(f.accuracy * 100, 1) + '%';
    U.text(ctx, note, W - 14, H - 14,
      { size: 10.5, mono: true, color: U.COLOR.text, align: 'right' });

    /* ---- 右上角：相对 ln2 的倍数，说明「到底降下去了没有」 ---- */
    if (f.loss !== undefined && f.loss !== null) {
      var ratio = f.loss / Math.LN2;
      var tip = ratio > 0.98 ? '损失几乎等于 ln2 —— 模型没学到东西'
              : ratio < 0.5 ? '损失明显低于 ln2 —— 模型确实分出两类'
              : '损失介于两者之间';
      U.text(ctx, '损失 / ln2 = ' + fmt(ratio, 4) + '　' + tip,
        14, 16, { size: 10.5, color: U.COLOR.mute });
    }
  }

  /* ===== 段四结束，续段五（明细面板 / 主流程 / 注册） ===== */
  /* ==========================================================================
     6. 自检面板
     ==========================================================================
     通过 / 跳过 / 失败是**三个分开的数**。
     把跳过混进通过里，就等于把「这一条此刻不适用」伪装成了「检查通过」，
     而这两件事的差别恰恰是自检可信度的全部来源。
     ========================================================================== */
  function kv(k, v) {
    return '<div class="kv-line"><span class="k">' + esc(k) + '</span>' +
           '<span class="v">' + U.md(v === null || v === undefined ? '—' : String(v)) + '</span></div>';
  }

  function statBox(k, v, cls) {
    return '<div class="stat"><div class="k">' + esc(k) + '</div>' +
           '<div class="v' + (cls ? ' ' + cls : '') + '">' + esc(v) + '</div></div>';
  }

  function renderInv(host, list, hintHost) {
    if (!host) return;
    var pass = 0, skip = 0, bad = [];
    list.forEach(function (it) {
      if (it.skip) skip++;
      else if (it.ok) pass++;
      else bad.push(it);
    });
    var cls = bad.length ? 'bad' : (pass ? 'ok' : 'skip');
    var head = bad.length ? ('✕ ' + bad.length + ' 条不成立')
             : (pass ? ('✓ ' + pass + ' 条成立') : '— 本帧没有可检项');

    var h = '<div class="inv-head ' + cls + '">' + esc(head) +
            '<span style="margin-left:auto;font-weight:400;font-size:11.5px">通过 ' +
            pass + ' · 跳过 ' + skip + ' · 失败 ' + bad.length + '</span></div>';
    h += '<div class="tbl-wrap"><table class="tbl inv-tbl"><tbody>';
    list.forEach(function (it) {
      var c = it.skip ? 'skip' : (it.ok ? '' : 'bad');
      var mark = it.skip ? '跳过' : (it.ok ? '通过' : '失败');
      h += '<tr class="' + c + '"><td>' + mark + '　' + esc(it.name) + '</td>' +
           '<td class="code">' + esc(it.msg || '') + '</td></tr>';
    });
    h += '</tbody></table></div>';
    host.innerHTML = h;
    if (hintHost) {
      hintHost.textContent = '通过 ' + pass + ' / 跳过 ' + skip + ' / 失败 ' + bad.length;
    }
  }

  /* ==========================================================================
     7. 明细面板：四种算法各写一个
     ========================================================================== */
  function detailKmeans(f) {
    var h = kv('阶段', PHASE_LABEL.kmeans[f.phase]);
    if (f.it) h += kv('轮次', '第 ' + f.it + ' 轮');
    if (f.inertia !== null && f.inertia !== undefined) h += kv('目标函数 J', fmt(f.inertia, 6));
    if (f.prevInertia !== null && f.prevInertia !== undefined) {
      var d = f.inertia - f.prevInertia;
      h += kv('上一轮 J', fmt(f.prevInertia, 6));
      h += kv('变化', (d <= 1e-12 ? '↓ 下降 ' : '↑ 上升 ') + fmt(Math.abs(d), 6));
    }
    if (f.changedCount !== null && f.changedCount !== undefined) {
      h += kv('本轮改变归属的点', f.changedCount + ' / ' + f.pts.length);
    }
    if (f.converged) h += kv('收敛', '是 —— 归属不再变化');
    var out = '<div class="kv-list" style="padding:0 0 10px">' + h + '</div>';

    if (f.assign) {
      var sums = new Array(f.cents.length).fill(0);
      f.assign.forEach(function (a) { sums[a.c] += a.d2; });
      out += '<div class="tbl-wrap"><table class="tbl code-tbl"><thead><tr>' +
             '<th>簇</th><th>点数</th><th>簇心</th><th>簇内平方和</th><th></th></tr></thead><tbody>';
      f.cents.forEach(function (c, k) {
        var empty = f.count && f.count[k] === 0;
        out += '<tr' + (empty ? ' class="pending"' : '') + '>' +
               '<td class="name">C' + (k + 1) + '</td>' +
               '<td class="code">' + (f.count ? f.count[k] : '—') + '</td>' +
               '<td class="code">(' + c.map(function (v) { return fmt(v, 3); }).join(', ') + ')</td>' +
               '<td class="code">' + fmt(sums[k], 4) + '</td>' +
               '<td class="note">' + (empty ? '空簇，位置不动' : '') + '</td></tr>';
      });
      out += '</tbody></table></div>';
    } else {
      out += '<div class="empty-note">起始帧还没有归属关系 —— 点「开始」进入第一轮分配。</div>';
    }
    return out;
  }

  function detailTree(f) {
    if (f.phase === 'setup') {
      return '<div class="empty-note">还没开始分裂。点「开始」，树会一个节点一个节点长出来。</div>';
    }
    if (f.phase === 'end') {
      return '<div class="kv-list" style="padding:0">' +
             kv('判据', f.metric === 'gini' ? '基尼指数 G = 1 − Σpᵢ²' : '信息熵 H = −Σpᵢ·log₂pᵢ') +
             kv('节点总数', f.nodeCount) + kv('叶子数', f.leafCount) + kv('树深度', f.treeDepth) +
             kv('叶子样本合计', f.tree.filter(function (n) { return n.leaf; })
                                  .reduce(function (a, b) { return a + b.n; }, 0) +
                                 ' / ' + f.rows.length) +
             '</div>';
    }

    var focusRec = null;
    f.tree.forEach(function (n) { if (n.path === f.focus) focusRec = n; });

    var out = '<div class="kv-list" style="padding:0 0 10px">' +
      kv('当前节点', f.focus === 'root' ? '根节点（全部样本）'
         : ('「' + (focusRec && focusRec.fromFeat ? focusRec.fromFeat : '') + ' = ' +
            (focusRec ? focusRec.onValue : '') + '」这一支')) +
      kv('本节点样本数', f.focusRows.length) +
      kv('判据', f.metric === 'gini' ? '基尼指数' : '信息熵') +
      '</div>';

    out += '<div class="tbl-wrap"><table class="tbl code-tbl"><thead><tr>' +
           '<th>候选特征</th><th>基准纯度</th><th>加权平均</th><th>增益</th><th>分组（取值×个数）</th>' +
           '</tr></thead><tbody>';
    f.candidates.forEach(function (c) {
      var hit = c.feat === f.chosen;
      out += '<tr' + (hit ? ' class="fresh"' : '') + '>' +
             '<td class="name">' + esc(c.featName) + (hit ? '　★ 选中' : '') + '</td>' +
             '<td class="code">' + fmt(c.base, 5) + '</td>' +
             '<td class="code">' + fmt(c.weighted, 5) + '</td>' +
             '<td class="code">' + (c.gain >= 0 ? '+' : '') + fmt(c.gain, 5) + '</td>' +
             '<td class="note">' + c.groups.map(function (g) {
               return esc(g.value) + '×' + g.n;
             }).join('　') + '</td></tr>';
    });
    out += '</tbody></table></div>';
    return out;
  }

  function detailKnn(f) {
    if (f.phase === 'setup') {
      return '<div class="kv-list" style="padding:0">' +
             kv('训练样本', f.pts.length + ' 个（全部保留，这就是「模型」）') +
             kv('查询点', f.queries.length + ' 个') +
             kv('K', f.K) +
             '</div><div class="empty-note">KNN 没有训练过程，下一步直接就是投票。</div>';
    }

    if (f.phase === 'query') {
      var out = '<div class="kv-list" style="padding:0 0 10px">' +
        kv('查询点', 'Q' + (f.qIndex + 1) + '  (' + f.q.map(function (v) { return fmt(v, 3); }).join(', ') + ')') +
        kv('K', f.K) + kv('参与投票的邻居', f.neighbors.length) +
        kv('投票结果', Object.keys(f.votes).map(function (k) {
          return k + ' 得 ' + f.votes[k] + ' 票';
        }).join('，')) +
        kv('判定类别', f.predict + (f.tied ? '（平票，取先出现的）' : '')) +
        '</div>';

      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl"><thead><tr>' +
             '<th>#</th><th>距离</th><th>坐标</th><th>类别</th><th>入选</th></tr></thead><tbody>';
      f.sorted.slice(0, 12).forEach(function (t, k) {
        var inTop = k < f.neighbors.length;
        out += '<tr' + (inTop ? ' class="fresh"' : ' class="pending"') + '>' +
               '<td class="code">' + (k + 1) + '</td>' +
               '<td class="code">' + fmt(t.d, 4) + '</td>' +
               '<td class="code">(' + t.x.map(function (v) { return fmt(v, 2); }).join(', ') + ')</td>' +
               '<td class="code">' + esc(t.label) + '</td>' +
               '<td class="note">' + (inTop ? '✓' : '') + '</td></tr>';
      });
      out += '</tbody></table></div>';
      if (f.sorted.length > 12) {
        out += '<div class="empty-note">只列了最近的 12 个，共 ' + f.sorted.length + ' 个</div>';
      }
      return out;
    }

    /* 决策面帧 */
    var out2 = '<div class="kv-list" style="padding:0">' +
      kv('网格', f.gridN + '×' + f.gridN + ' = ' + (f.gridN * f.gridN) + ' 格') +
      kv('每格', '拿该格中心单独跑一次 KNN') +
      kv('K', f.K);
    if (f.looErr !== undefined) {
      out2 += kv('留一法错分率', fmt(f.looErr * 100, 2) + '%');
      out2 += kv('说明', '把每个点自己拿掉，用其余点猜它 —— K=1 时它在训练集上的错分率永远是 0，' +
                        '那个 0 是假的');
    }
    out2 += '</div>';
    return out2;
  }

  function detailLogreg(f) {
    var out = '<div class="kv-list" style="padding:0 0 10px">' +
      kv('阶段', PHASE_LABEL.logreg[f.phase]) +
      kv('学习率 η', f.lr === null || f.lr === undefined ? '—' : f.lr) +
      kv('w', '[' + f.w.map(function (v) { return fmt(v, 5); }).join(', ') + ']') +
      kv('b', fmt(f.b, 5)) +
      kv('损失', fmt(f.loss, 6) + '　（ln2 = ' + fmt(Math.LN2, 6) + '）');
    if (f.probs) {
      var n1 = f.probs.filter(function (p) { return p >= 0.5; }).length;
      out += kv('判为类 1 的点', n1 + ' / ' + f.probs.length);
    }
    out += '</div>';

    if (f.gw) {
      out += '<div class="tbl-wrap"><table class="tbl code-tbl"><thead><tr>' +
             '<th>量</th><th>解析梯度</th><th>更新量（−η×g）</th></tr></thead><tbody>';
      f.gw.forEach(function (g, i) {
        out += '<tr><td class="name">w[' + i + ']</td><td class="code">' + fmt(g, 6) +
               '</td><td class="code">' + fmt(f.dw[i], 6) + '</td></tr>';
      });
      out += '<tr><td class="name">b</td><td class="code">' + fmt(f.gb, 6) +
             '</td><td class="code">' + fmt(f.db, 6) + '</td></tr>';
      out += '</tbody></table></div>';

      /* 最近若干步的损失，一眼看出是在降还是在跳 */
      out += '<div class="kv-list" style="padding:10px 0 0">' +
             kv('损失变化', fmt(f.prevLoss, 6) + ' → ' + fmt(f.loss, 6) +
                (f.loss <= f.prevLoss + 1e-12 ? '　↓' : '　↑ 过冲')) +
             '</div>';
    }
    return out;
  }

  var DETAIL = {
    kmeans: detailKmeans, tree: detailTree, knn: detailKnn, logreg: detailLogreg
  };

  var PHASE_LABEL = {
    kmeans: { setup: '起始', assign: '分配', update: '更新', end: '收敛' },
    tree:   { setup: '读表', node: '选择分裂特征', end: '成树' },
    knn:    { setup: '准备', query: '邻居投票', boundary: '铺设决策面', end: '收尾' },
    logreg: { setup: '起始', step: '梯度步', boundary: '决策边界', end: '收尾' }
  };
  var PHASE_COLOR = {
    kmeans: { setup: U.COLOR.mute, assign: U.COLOR.brand, update: U.COLOR.ok, end: U.COLOR.warn },
    tree:   { setup: U.COLOR.mute, node: U.COLOR.brand, end: U.COLOR.ok },
    knn:    { setup: U.COLOR.mute, query: U.COLOR.brand, boundary: U.COLOR.purple, end: U.COLOR.ok },
    logreg: { setup: U.COLOR.mute, step: U.COLOR.brand, boundary: U.COLOR.purple, end: U.COLOR.ok }
  };
  /* ==========================================================================
     8. 主流程
     ========================================================================== */
  var ALGO_NAME = {
    kmeans: 'K-means 聚类',
    tree: '决策树',
    knn: 'K 近邻（KNN）',
    logreg: '逻辑回归'
  };

  var ALGO_NOTE = {
    kmeans:
      '<strong>两句话交替</strong>：把每个点分给最近的簇心，再把每个簇心挪到名下所有点的重心。' +
      '<br><br>顺序不能颠倒 —— 「分配」用的是<strong>移动前</strong>的簇心。正因为这样，' +
      '目标函数（簇内平方和）每一轮都不增，交替下去一定停。' +
      '<br><br>但停下来只是<strong>局部最优</strong>：换一组初始簇心，可能落到完全不同的分组上。' +
      '想验证这一点，就切到 stretched 的两个种子对比着看。',
    tree:
      '每个节点做的是同一件事：<strong>把所有特征各试一次</strong>，' +
      '看按谁分完之后「纯度」提升最多，就选谁。' +
      '<br><br>纯度用信息熵或基尼指数衡量，两者形状很像，都在「只有一类」时取 0 —— ' +
      '区别只是熵带对数、更敏感，基尼全是平方、更快。' +
      '<br><br>这是个<strong>贪心</strong>过程：每一步都挑当前最好的，不保证全局最优，' +
      '但足够快，而且每一步的增益都能手算核对。',
    knn:
      '<strong>没有训练这一步</strong>。整堆训练样本原封不动留着，那就是「模型」。' +
      '<br><br>要预测一个点，就把全部样本按距离排一遍，取前 K 个投票，谁多听谁的。' +
      '<br><br>注意 K=1 时它在<strong>训练集</strong>上的准确率永远是 100% —— ' +
      '因为最近邻就是它自己。那个数字是假的。真要衡量得用留一法：把点自己拿掉再猜。',
    logreg:
      '模型就一行：<strong>p = σ(w·x + b)</strong>，损失是二元交叉熵，' +
      '梯度是 <strong>(p−y)·x</strong> 和 <strong>(p−y)</strong>。' +
      '<br><br>这和神经网络输出层的 δ 是同一个东西 —— 逻辑回归本来就是一个' +
      '没有隐藏层的单神经元网络。' +
      '<br><br>决策边界是 w·x + b = 0，<strong>一条直线</strong>。Sigmoid 只负责把' +
      '「离直线多远」翻译成概率，它不会把直线掰弯。所以在同心圆、月牙这类数据上' +
      '准确率会卡住 —— 那是模型的上限，不是训练不够。'
  };

  var CANVAS_H = { kmeans: 404, tree: 372, knn: 424, logreg: 424 };

  var player = null, speed = 58, cur = null;

  function buildSelect() {
    var sel = el('clPreset');
    var groups = { kmeans: [], tree: [], knn: [], logreg: [] };
    E.listKeys().forEach(function (k) {
      var eng = E.PRESETS[k].engine;
      (groups[eng] || (groups[eng] = [])).push(k);
    });
    var html = '';
    ['kmeans', 'tree', 'knn', 'logreg'].forEach(function (eng) {
      if (!groups[eng].length) return;
      html += '<optgroup label="' + esc(ALGO_NAME[eng]) + '">';
      groups[eng].forEach(function (k) {
        html += '<option value="' + esc(k) + '">' + esc(E.PRESETS[k].name) + '</option>';
      });
      html += '</optgroup>';
    });
    sel.innerHTML = html;
  }

  function bboxFor(f) {
    var all = (f.pts || []).slice();
    if (f.cents) all = all.concat(f.cents);
    if (f.centsPrev) all = all.concat(f.centsPrev);
    if (f.queries) all = all.concat(f.queries);
    if (!all.length) return { x0: 0, x1: 1, y0: 0, y1: 1 };
    /* KNN 与逻辑回归的网格是按 0.18 的余量铺的，画面必须留同样多 ——
       否则网格会顶到坐标框外面去，而 K-means 没有网格，按 0.12 就够 */
    var frac = (f.engine === 'kmeans') ? 0.12 : 0.18;
    return f.bbox || dataBBox(all, frac);
  }

  function drawCanvas(f) {
    var cv = el('clCanvas');
    if (!cv) return;
    var g = U.prepare(cv, CANVAS_H[f.engine] || 400);
    var ctx = g.ctx, W = g.W, H = g.H;

    if (f.engine === 'tree') { drawTreeView(ctx, W, H, f, {}); return; }

    var map = makeMap(bboxFor(f), W, H);
    if (f.engine === 'kmeans') drawKmeans(ctx, W, H, f, { map: map });
    else if (f.engine === 'knn') drawKnnView(ctx, W, H, f, { map: map });
    else if (f.engine === 'logreg') drawLogregView(ctx, W, H, f, { map: map });
  }

  var DETAIL_HINT = {
    kmeans: '簇心坐标与簇内平方和',
    tree: '各候选特征的增益对比',
    knn: '邻居排序与投票',
    logreg: '梯度、更新量与损失'
  };

  /* ==========================================================================
     图例
     ==========================================================================
     四种算法的画法差别很大，图例必须跟着算法走 —— 决策树里没有「类别色点」，
     KNN 里也没有「旧簇心」。所以这里按 engine 分四支，只列当帧画面上真有的东西。
     ========================================================================== */
  function buildLegend(f) {
    var host = el('clLegend');
    if (!host) return;
    var box = function (style, text) {
      return '<span class="item"><span class="sw" style="box-sizing:border-box;' +
        style + '"></span>' + esc(text) + '</span>';
    };
    var h = '';
    var eng = f.engine;

    if (eng === 'kmeans') {
      /* 簇编号是任意的，所以图例写 C1/C2/C3，不写「第几类」 */
      var K = (f.cents || []).length;
      for (var c = 0; c < K; c++) {
        var col = PALETTE[c % PALETTE.length];
        h += box('background:' + withAlpha(col, 0.30) + ';border:1.6px solid ' + col,
          '簇 C' + (c + 1));
      }
      h += box('background:#fff;border:2.2px solid ' + U.COLOR.mute + ';border-radius:50%', '簇心');
      if (f.centsPrev) {
        h += box('background:' + withAlpha(U.COLOR.mute, 0.85), '旧簇心 → 新簇心');
      }

    } else if (eng === 'tree') {
      h += box('background:' + U.COLOR.panel2 + ';border:1.5px solid ' + U.COLOR.border2, '还没展开');
      h += box('background:' + withAlpha(U.COLOR.brand, 0.20) + ';border:1.5px solid ' +
        U.COLOR.brand, '当前在选分裂特征');
      h += box('background:' + withAlpha(U.COLOR.ok, 0.22) + ';border:1.5px solid ' +
        U.COLOR.ok, '叶子（已能定类）');

    } else if (eng === 'knn') {
      var lc = labelColorMap(f.labels || []);
      Object.keys(lc).forEach(function (k) {
        h += box('background:' + lc[k] + ';border-radius:50%', '类别 ' + k);
      });
      if (f.noisyAt && f.noisyAt.length) {
        h += box('background:#fff;border:2.2px dashed ' + U.COLOR.danger + ';border-radius:50%',
          '错标点（人为放进去的噪声）');
      }
      h += box('background:#fff;border:2.4px solid ' + U.COLOR.text + ';border-radius:50%',
        '待分类的点（×）');
      if (f.neighbors && f.neighbors.length) {
        h += box('background:none;border:2px solid ' + U.COLOR.warn + ';border-radius:50%',
          'K 个最近邻');
      }
      if (f.grid) {
        h += box('background:' + withAlpha(PALETTE[0], 0.22), '决策面（格子颜色 = 该处的预测）');
      }

    } else if (eng === 'logreg') {
      var lc2 = labelColorMap(f.labels || []);
      Object.keys(lc2).forEach(function (k) {
        h += box('background:' + lc2[k] + ';border-radius:50%', '类别 ' + k);
      });
      h += box('background:linear-gradient(90deg,' + (lc2[0] || U.COLOR.brand) + ',' +
        (lc2[1] || U.COLOR.warn) + ')', '概率场：从左到右 p 由 0 到 1');
      h += box('background:' + U.COLOR.text, '决策边界 w·x + b = 0（永远是一条直线）');
    }
    host.innerHTML = h;
  }

  function render(f, idx, total) {
    if (!f) return;
    drawCanvas(f);
    buildLegend(f);

    el('clBadge').textContent = (PHASE_LABEL[f.engine] || {})[f.phase] || f.phase;
    var col = (PHASE_COLOR[f.engine] || {})[f.phase] || U.COLOR.mute;
    el('clPhase').innerHTML = '<span class="ph-dot" style="background:' + col + '"></span>' +
                              U.md(f.note || '');
    el('clProgress').textContent = (idx + 1) + ' / ' + total;
    el('clProgNote').textContent = ALGO_NAME[f.engine] + '　第 ' + (f.i + 1) + ' 帧';

    var pass = 0, skip = 0, bad = 0;
    (f.inv || []).forEach(function (it) {
      if (it.skip) skip++; else if (it.ok) pass++; else bad++;
    });
    el('clStats').innerHTML =
      statBox('总帧数', total) +
      statBox('当前帧', (idx + 1) + ' / ' + total) +
      statBox('自检通过', pass, pass ? 'ok' : '') +
      statBox('自检跳过', skip, 'warn') +
      statBox('自检失败', bad, bad ? 'danger' : '');

    el('clDetail').innerHTML = (DETAIL[f.engine] || function () { return ''; })(f);
    el('clDetailHint').textContent = DETAIL_HINT[f.engine] || '';

    renderInv(el('clInv'), f.inv || [], el('clInvHint'));
    syncButtons();
  }

  function syncButtons() {
    if (!player) return;
    var b = el('clRun');
    if (!b) return;
    b.textContent = player.isPlaying() ? '暂停' : (player.atEnd() ? '重播' : '开始');
  }

  function rerun(keepIdx) {
    var key = el('clPreset').value;
    var preset = E.PRESETS[key];
    if (!preset) return;

    var run;
    try {
      run = E.run(key, {});
    } catch (err) {
      el('clPhase').innerHTML = '<span class="ph-dot" style="background:' + U.COLOR.danger +
        '"></span>算例运行失败：' + esc(err.message);
      return;
    }
    cur = { key: key, preset: preset, run: run };

    el('clDesc').innerHTML = U.md(run.note || '');
    el('clAlgoHint').textContent = ALGO_NAME[preset.engine];
    el('clAlgoNote').innerHTML = ALGO_NOTE[preset.engine] || '';

    el('clParamBox').innerHTML =
      '<div class="kv-line"><span class="k">算法</span><span class="v">' +
      esc(ALGO_NAME[preset.engine]) + '</span></div>' +
      '<div class="kv-line"><span class="k">参数</span><span class="v">' +
      esc(run.paramText || '—') + '</span></div>' +
      '<div class="kv-line"><span class="k">帧数</span><span class="v">' +
      run.frames.length + '</span></div>';

    player.load(run.frames, keepIdx);
    syncButtons();
  }

  function init() {
    if (!el('clCanvas')) return false;

    buildSelect();
    speed = Number(el('clSpeed').value) || 58;
    el('clSpeedVal').textContent = speed + '%';

    player = new CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      onFinish: syncButtons,
      getSpeed: function () { return speed; }
    });

    el('clPreset').addEventListener('change', function () { rerun(false); });

    el('clSpeed').addEventListener('input', function () {
      speed = Number(el('clSpeed').value);
      el('clSpeedVal').textContent = speed + '%';
    });

    el('clRun').addEventListener('click', function () {
      if (player.atEnd() && !player.isPlaying()) { player.reset(); player.play(); }
      else player.toggle();
      syncButtons();
    });
    el('clStep').addEventListener('click', function () {
      player.stop();
      player.step();
      syncButtons();
    });
    el('clReset').addEventListener('click', function () {
      player.reset();
      syncButtons();
    });

    rerun(false);
    return true;
  }

  /* 切回本视图时要重绘：隐藏时容器宽度是 0，Canvas 在那种状态下画出来是空白的 */
  function onShow() {
    if (!player || !player.frames.length) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.classic = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

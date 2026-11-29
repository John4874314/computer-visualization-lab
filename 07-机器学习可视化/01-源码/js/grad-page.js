/**
 * ============================================================================
 * 梯度下降页：等高线地形 + 下降轨迹 + 梯度箭头
 * ============================================================================
 * 这一页要说清的事：**每一步到底往哪走、走了多远、为什么**。
 * 所以画布上同时有四层：
 *   ① 等高线地形（Marching Squares 现算，14 条，密在低值端）；
 *   ② 已经走过的轨迹（越近越深、越粗）；
 *   ③ 当前点处的梯度方向（红箭头）和这一步的实际位移（蓝箭头）；
 *   ④ 函数的最小值点（如果知道在哪）。
 *
 * 注意这里用的是**非等比**映射：等高线是按 view 那个矩形铺出来的，
 * 画面必须严格对上那个矩形，否则地形会被压扁、轨迹看着就偏了。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil, L = root.CpLayout, E = root.CpGradEngine;
  if (!U || !E) return;

  function el(id) { return document.getElementById(id); }
  function esc(s) { return U.esc(s); }

  function withAlpha(hex, a) {
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function fmt(v, d) { return E.fmt(v, d); }

  /* 非等比铺满：x 和 y 各按自己的比例拉伸，保证 view 矩形正好铺满绘图区 */
  function makeFillMap(bbox, W, H, pad) {
    pad = pad || {};
    var pl = pad.l === undefined ? 44 : pad.l;
    var pr = pad.r === undefined ? 18 : pad.r;
    var pt = pad.t === undefined ? 16 : pad.t;
    var pb = pad.b === undefined ? 30 : pad.b;
    var iw = W - pl - pr, ih = H - pt - pb;
    var bw = bbox.x1 - bbox.x0 || 1, bh = bbox.y1 - bbox.y0 || 1;
    var sx = iw / bw, sy = ih / bh;
    return {
      ox: pl, oy: pt, sx: sx, sy: sy, bbox: bbox,
      x: function (v) { return pl + (v - bbox.x0) * sx; },
      y: function (v) { return pt + (bbox.y1 - v) * sy; }
    };
  }

  function viewBBox(f) {
    var v = f.view;
    return { x0: v[0], x1: v[1], y0: v[2], y1: v[3] };
  }

  function drawAxes(ctx, W, H, map) {
    var b = map.bbox;
    U.line(ctx, map.x(b.x0), map.y(b.y0), map.x(b.x1), map.y(b.y0), U.COLOR.border2, 1.2);
    U.line(ctx, map.x(b.x0), map.y(b.y0), map.x(b.x0), map.y(b.y1), U.COLOR.border2, 1.2);

    function ticks(lo, hi) {
      var span = hi - lo;
      var step = Math.pow(10, Math.floor(Math.log(span / 5) / Math.LN10));
      var norm = span / 5 / step;
      if (norm >= 5) step *= 5; else if (norm >= 2) step *= 2;
      var out = [], v = Math.ceil(lo / step) * step;
      for (var g = 0; v <= hi + 1e-9 && g < 40; g++, v += step) out.push(v);
      return out;
    }
    ticks(b.x0, b.x1).forEach(function (v) {
      var px = map.x(v);
      U.line(ctx, px, map.y(b.y0), px, map.y(b.y0) + 4, U.COLOR.border2, 1);
      U.text(ctx, fmt(v, 1), px, map.y(b.y0) + 13,
        { size: 9.5, color: U.COLOR.mute, align: 'center' });
    });
    ticks(b.y0, b.y1).forEach(function (v) {
      var py = map.y(v);
      U.line(ctx, map.x(b.x0) - 4, py, map.x(b.x0), py, U.COLOR.border2, 1);
      U.text(ctx, fmt(v, 1), map.x(b.x0) - 7, py,
        { size: 9.5, color: U.COLOR.mute, align: 'right' });
    });
    U.text(ctx, 'x', map.x(b.x1), map.y(b.y0) + 22,
      { size: 10, color: U.COLOR.dim, align: 'right' });
    U.text(ctx, 'y', map.x(b.x0), map.y(b.y1) - 10,
      { size: 10, color: U.COLOR.dim, align: 'left' });
  }

  /* ==========================================================================
     等高线缓存
     ==========================================================================
     等高线只跟「函数 + view」有关，跟走到第几步无关 —— 所以每次换算例
     只算一次，之后所有帧共用。110×110 的网格做 14 层 Marching Squares
     大概几毫秒，但要是每帧都算，播起来就会明显掉帧。
     ========================================================================== */
  var cCache = null;

  function contoursFor(f) {
    if (cCache && cCache.key === f.key && cCache.fnKey === f.fnKey) return cCache;
    var v = f.view;
    var gd = E.grid(f.fnKey, v[0], v[1], v[2], v[3], 110, 110);
    var levels = E.levelsFor(gd);
    cCache = {
      key: f.key, fnKey: f.fnKey, gd: gd, levels: levels,
      layers: levels.map(function (lv) {
        return { lv: lv, segs: E.contour(gd, lv) };
      })
    };
    return cCache;
  }

  function drawContours(ctx, map, cc) {
    var n = cc.layers.length;
    cc.layers.forEach(function (item, i) {
      /* 低值区的线画深一点：那里是「谷底」，眼睛会先找它 */
      var t = i / Math.max(1, n - 1);
      var col = withAlpha(U.COLOR.brand, 0.13 + (1 - t) * 0.34);
      var w = (1 - t) < 0.25 ? 1.5 : 1;
      item.segs.forEach(function (s) {
        U.line(ctx, map.x(s.x1), map.y(s.y1), map.x(s.x2), map.y(s.y2), col, w);
      });
    });
  }

  function drawGradPage(ctx, W, H, f) {
    var map = makeFillMap(viewBBox(f), W, H);
    var cc = contoursFor(f);

    drawContours(ctx, map, cc);
    drawAxes(ctx, W, H, map);

    /* ---- 最小值点：如果函数有明确的谷底就标出来 ---- */
    if (f.fnMin && isFinite(f.fnMin[0])) {
      var mx = map.x(f.fnMin[0]), my = map.y(f.fnMin[1]);
      ctx.save();
      ctx.beginPath();
      ctx.arc(mx, my, 6, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(U.COLOR.ok, 0.55);
      ctx.fill();
      ctx.strokeStyle = U.COLOR.ok;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
      U.text(ctx, '最小值', mx, my + 16,
        { size: 9.5, color: U.COLOR.ok, align: 'center', weight: '700' });
    }

    /* ---- 轨迹 ---- */
    var path = f.path || [];
    for (var i = 1; i < path.length; i++) {
      var t = i / path.length;
      U.line(ctx,
        map.x(path[i - 1][0]), map.y(path[i - 1][1]),
        map.x(path[i][0]), map.y(path[i][1]),
        withAlpha(U.COLOR.brandDark, 0.22 + t * 0.68),
        1.4 + t * 1.3);
    }
    /* 轨迹上的落点小圆，越早的越小越淡 */
    for (var j = 0; j < path.length - 1; j++) {
      var tt = j / path.length;
      ctx.save();
      ctx.beginPath();
      ctx.arc(map.x(path[j][0]), map.y(path[j][1]), 2.2 + tt * 1.2, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(U.COLOR.brandDark, 0.30 + tt * 0.5);
      ctx.fill();
      ctx.restore();
    }

    /* ---- 梯度箭头（红）：方向就是「最陡上坡」，所以下降要反着走 ---- */
    var px = map.x(f.x), py = map.y(f.y);
    var gn = Math.hypot(f.gx, f.gy);
    if (gn > 1e-12 && f.phase !== 'end') {
      var LEN = 52;
      var ex = px + (f.gx / gn) * LEN;
      var ey = py - (f.gy / gn) * LEN;   /* 画布 y 与数据 y 反向 */
      U.arrow(ctx, px, py, ex, ey, U.COLOR.danger, 2.2);
      U.text(ctx, '∇f', ex + (f.gx / gn) * 10, ey - (f.gy / gn) * 10,
        { size: 10.5, mono: true, weight: '700', color: U.COLOR.danger,
          align: (f.gx >= 0 ? 'left' : 'right') });
    }

    /* ---- 这一步的实际位移（蓝）：真正「走了多远」 ---- */
    if (f.phase === 'step') {
      var ax = map.x(f.px), ay = map.y(f.py);
      U.arrow(ctx, ax, ay, px, py, U.COLOR.brand, 2.6);
      /* 起点留个空心圈，好看出「从哪来」 */
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, 5.5, 0, Math.PI * 2);
      ctx.setLineDash([3, 2.5]);
      ctx.strokeStyle = withAlpha(U.COLOR.brand, 0.9);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }

    /* ---- 对账帧：解析梯度（红实线）与数值梯度（紫虚线）并排画 ----
       两条完全不同的路子算出来的向量，如果一致，箭头就会**完全重合**。
       「重合」本身就是结论 —— 图上把两条叠在一起，比在表格里比数字直观得多。
       每隔几个点取一个样本，免得三十多个箭头糊成一片。 */
    if (f.phase === 'audit' && f.rows && f.rows.length) {
      var every = Math.max(1, Math.floor(f.rows.length / 6));
      f.rows.forEach(function (r, i) {
        if (i % every !== 0) return;
        var an = Math.hypot(r.ax, r.ay);
        if (!(an > 1e-9)) return;
        var cx = map.x(r.x), cy = map.y(r.y), LEN2 = 40;
        U.arrow(ctx, cx, cy, cx + r.ax / an * LEN2, cy - r.ay / an * LEN2,
          U.COLOR.danger, 2.2);
        U.arrow(ctx, cx, cy, cx + r.nx / an * LEN2, cy - r.ny / an * LEN2,
          U.COLOR.purple, 1.8, true);
      });
      if (f.worst) {
        var wx = map.x(f.worst.x), wy = map.y(f.worst.y);
        ctx.save();
        ctx.beginPath();
        ctx.arc(wx, wy, 8.5, 0, Math.PI * 2);
        ctx.setLineDash([3, 2.5]);
        ctx.strokeStyle = withAlpha(U.COLOR.warn, 0.95);
        ctx.lineWidth = 1.7;
        ctx.stroke();
        ctx.restore();
        U.text(ctx, '误差最大 ' + f.worst.err.toExponential(1), wx, wy - 15,
          { size: 9.5, color: U.COLOR.warn, align: 'center', weight: '700' });
      }
    }

    /* ---- 当前点 ---- */
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = U.COLOR.brandDark;
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.restore();
    U.text(ctx, 'w', px + 10, py - 9,
      { size: 10.5, mono: true, weight: '700', color: U.COLOR.brandDark });

    /* ---- 右上角：函数与优化器 ---- */
    U.text(ctx, f.fnName + '　' + f.optName,
      W - 16, 18, { size: 11, weight: '600', color: U.COLOR.text, align: 'right' });
    U.text(ctx, f.fnExpr, W - 16, 34,
      { size: 10.5, mono: true, color: U.COLOR.dim, align: 'right' });

    /* ---- 左下角：步数 / 学习率 / 损失 ---- */
    U.text(ctx, 'η = ' + fmt(f.lr, 3) + '　' + (f.k ? ('第 ' + f.k + ' 步') : f.badge),
      16, H - 14, { size: 10.5, mono: true, color: U.COLOR.text });
    U.text(ctx, 'f = ' + fmt(f.loss, 6), W - 16, H - 14,
      { size: 10.5, mono: true, color: U.COLOR.text, align: 'right' });
  }

  /* ===== 段一结束，续段二（明细面板 / 主流程 / 注册） ===== */
  /* ==========================================================================
     段二：明细面板 / 主流程 / 注册
     ========================================================================== */
  function kv(k, v) {
    return '<div class="kv-line"><span class="k">' + esc(k) + '</span>' +
           '<span class="v">' + U.md(v === null || v === undefined ? '—' : String(v)) + '</span></div>';
  }
  function statBox(k, v, cls) {
    return '<div class="stat"><div class="k">' + esc(k) + '</div>' +
           '<div class="v' + (cls ? ' ' + cls : '') + '">' + esc(v) + '</div></div>';
  }
  function rowTd(a, b, cls) {
    return '<tr><td class="name">' + esc(a) + '</td><td class="code' +
           (cls ? ' ' + cls : '') + '">' + esc(b) + '</td></tr>';
  }

  var PHASE_LABEL = {
    fn: '认识函数', setup: '起步', step: '走一步', audit: '梯度对账', end: '收尾'
  };
  var PHASE_COLOR = {
    fn: U.COLOR.mute, setup: U.COLOR.mute, step: U.COLOR.brand,
    audit: U.COLOR.purple, end: U.COLOR.ok
  };

  function detail(f) {
    var h = kv('函数', f.fnName + '　' + f.fnExpr) +
            kv('解析梯度', f.fnGrad) +
            kv('优化器', f.optName + '　' + f.optUpdate) +
            kv('学习率 η', fmt(f.lr, 4));
    if (f.cond) h += kv('条件数 κ', f.cond);
    var out = '<div class="kv-list" style="padding:0 0 10px">' + h + '</div>';

    if (f.phase === 'step') {
      var chg = f.loss - f.prevLoss;
      out += '<div class="tbl-wrap"><table class="tbl code-tbl"><tbody>';
      out += rowTd('位置 w', '(' + fmt(f.px, 5) + ', ' + fmt(f.py, 5) + ') → (' +
                            fmt(f.x, 5) + ', ' + fmt(f.y, 5) + ')');
      out += rowTd('解析梯度 ∇f', '(' + fmt(f.gx, 5) + ', ' + fmt(f.gy, 5) + ')');
      out += rowTd('梯度模长 |∇f|', fmt(Math.hypot(f.gx, f.gy), 5));
      out += rowTd('数值梯度（中心差分）', '(' + fmt(f.ngx, 5) + ', ' + fmt(f.ngy, 5) + ')');
      out += rowTd('更新量 Δ', '(' + fmt(f.dx, 6) + ', ' + fmt(f.dy, 6) + ')');
      out += rowTd('位移距离 |Δ|', fmt(Math.hypot(f.dx, f.dy), 6));
      out += rowTd('损失', fmt(f.prevLoss, 6) + ' → ' + fmt(f.loss, 6) +
                          (chg <= 1e-12 ? '　↓ 下降 ' + fmt(Math.abs(chg), 6)
                                        : '　↑ 上升 ' + fmt(chg, 6)));
      out += '</tbody></table></div>';

      var st = f.optStat;
      if (st && Object.keys(st).length) {
        out += '<div class="kv-list" style="padding:10px 0 0">' +
               kv('优化器内部状态', '') + '</div>';
        out += '<div class="tbl-wrap"><table class="tbl code-tbl"><tbody>';
        Object.keys(st).forEach(function (k) {
          var v = st[k];
          out += rowTd(k, Array.isArray(v)
            ? '[' + v.map(function (u) { return fmt(u, 6); }).join(', ') + ']'
            : fmt(v, 6));
        });
        out += '</tbody></table></div>';
      }
    } else if (f.phase === 'audit') {
      out += '<div class="kv-list" style="padding:0 0 10px">' +
             kv('参与对账的点数', f.rows.length) +
             kv('最大相对误差', f.worst.err.toExponential(3)) +
             kv('误差最大处', '(' + fmt(f.worst.x, 4) + ', ' + fmt(f.worst.y, 4) + ')') +
             kv('差分步长 h', '1e-5（太大有截断误差，太小被浮点舍入吃掉）') +
             '</div>';
      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl"><thead><tr>' +
             '<th>#</th><th>点位</th><th>解析 ∇f</th><th>数值 ∇f</th><th>相对误差</th>' +
             '</tr></thead><tbody>';
      f.rows.forEach(function (t, i) {
        var e = Math.max(E.gradErr(t.ax, t.nx), E.gradErr(t.ay, t.ny));
        out += '<tr><td class="code">' + (i + 1) + '</td>' +
               '<td class="code">(' + fmt(t.x, 3) + ', ' + fmt(t.y, 3) + ')</td>' +
               '<td class="code">(' + fmt(t.ax, 5) + ', ' + fmt(t.ay, 5) + ')</td>' +
               '<td class="code">(' + fmt(t.nx, 5) + ', ' + fmt(t.ny, 5) + ')</td>' +
               '<td class="code">' + e.toExponential(2) + '</td></tr>';
      });
      out += '</tbody></table></div>';
    } else if (f.phase === 'end') {
      var stat = { converged: '已收敛', diverged: '发散了', oscillating: '在振荡', running: '仍在跑' };
      out += '<div class="kv-list" style="padding:0 0 10px">' +
             kv('最终位置', '(' + fmt(f.x, 6) + ', ' + fmt(f.y, 6) + ')') +
             kv('最终损失', fmt(f.loss, 8)) +
             kv('梯度模长', fmt(f.finalGradNorm, 8)) +
             kv('状态', stat[f.status] || f.status) +
             kv('总共走了多少步', (f.k || 0)) +
             (f.stoppedEarly ? kv('提前收尾', '第 ' + f.stoppedEarly + ' 步就冲出画面 8 倍范围') : '') +
             '</div>';
    } else {
      out += '<div class="kv-list" style="padding:0">' +
             kv('起点', '(' + f.start[0] + ', ' + f.start[1] + ')') +
             kv('起点梯度', '(' + fmt(f.gx, 5) + ', ' + fmt(f.gy, 5) + ')') +
             kv('起点损失', fmt(f.loss, 6)) +
             kv('计划步数', f.iters) +
             '</div>';
    }
    return out;
  }

  function renderInv(host, list, hintHost) {
    if (!host) return;
    var pass = 0, skip = 0, bad = [];
    list.forEach(function (it) {
      if (it.skip) skip++; else if (it.ok) pass++; else bad.push(it);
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
    if (hintHost) hintHost.textContent = '通过 ' + pass + ' / 跳过 ' + skip + ' / 失败 ' + bad.length;
  }

  /* ==========================================================================
     学习率滑块：对数映射
     ==========================================================================
     算例里的 η 从 0.001 到 0.55，跨越近三个数量级。线性滑块会让小学习率那一段
     挤成一两个像素，根本没法细调。所以滑块位置 ↔ η 走的是对数：
       滑块 1 → 0.001，滑块 100 → 1.0
     ========================================================================== */
  var LR_MIN = 0.001, LR_MAX = 1.0;
  function sliderToLr(v) {
    return LR_MIN * Math.pow(LR_MAX / LR_MIN, (v - 1) / 99);
  }
  function lrToSlider(lr) {
    var t = Math.log(lr / LR_MIN) / Math.log(LR_MAX / LR_MIN);
    return Math.max(1, Math.min(100, Math.round(1 + t * 99)));
  }
  function fmtLr(v) {
    if (v >= 0.01) return String(Number(v.toFixed(4)));
    return String(Number(v.toPrecision(3)));
  }

  var player = null, speed = 58;

  function rerun(keepIdx) {
    var key = el('gradPreset').value;
    var P = E.PRESETS[key];
    if (!P) return;

    var optKey = el('gradOpt').value || P.opt;
    var lr = sliderToLr(Number(el('gradLr').value));

    var run;
    try {
      run = E.run(key, { opt: optKey, lr: lr });
    } catch (err) {
      el('gradPhase').innerHTML = '<span class="ph-dot" style="background:' + U.COLOR.danger +
        '"></span>算例运行失败：' + esc(err.message);
      return;
    }
    /* 引擎对不合法的 lr 会回退到预设值 —— 把回退后的真实值写回滑块 */
    var realLr = run.frames[0].lr;
    el('gradLr').value = String(lrToSlider(realLr));
    el('gradLrVal').textContent = fmtLr(realLr);

    el('gradDesc').innerHTML = U.md(P.desc || '');
    var f0 = run.frames[0];
    el('gradOptNote').innerHTML = U.md(
      f0.optNote + '\n\n更新式：`' + f0.optUpdate + '`　' + f0.fnNote);

    player.load(run.frames, keepIdx);
    syncButtons();
  }

  function applyPreset() {
    var key = el('gradPreset').value;
    var P = E.PRESETS[key];
    if (!P) return;
    el('gradFn').value = P.fn;
    el('gradOpt').value = P.opt;
    el('gradLr').value = String(lrToSlider(P.lr));
    el('gradLrVal').textContent = fmtLr(P.lr);
    rerun(false);
  }

  function draw() {
    var cv = el('gradCanvas');
    if (!cv) return;
    var g = U.prepare(cv, 442);
    var f = player.cur();
    if (f) drawGradPage(g.ctx, g.W, g.H, f);
  }

  /* ==========================================================================
     图例：跟着当前帧变。
     对账帧才出现的两个箭头（解析 / 数值）平时不列，免得让人找图上没有的东西。
     ========================================================================== */
  function buildLegend(f) {
    var host = el('gradLegend');
    if (!host) return;
    var box = function (style, text) {
      return '<span class="item"><span class="sw" style="box-sizing:border-box;' +
        style + '"></span>' + esc(text) + '</span>';
    };
    var h = '';
    h += box('background:' + withAlpha(U.COLOR.brand, 0.45), '等高线');
    h += box('background:' + U.COLOR.brandDark, '走过的轨迹');
    h += box('background:#fff;border:2.6px solid ' + U.COLOR.brandDark + ';border-radius:50%', '当前点 w');
    h += box('background:' + withAlpha(U.COLOR.ok, 0.55) + ';border:1.6px solid ' +
      U.COLOR.ok + ';border-radius:50%', '函数最小值');
    if (f.phase !== 'end') {
      h += box('background:' + U.COLOR.danger, '梯度方向 ∇f（最陡上坡）');
    }
    if (f.phase === 'step') {
      h += box('background:none;border:1.8px solid ' + U.COLOR.brand, '本步实际位移');
    }
    if (f.phase === 'audit') {
      h += box('background:' + U.COLOR.danger, '解析梯度');
      h += box('background:' + U.COLOR.purple, '数值梯度（中心差分）');
    }
    host.innerHTML = h;
  }

  function render(f, idx, total) {
    if (!f) return;
    draw();
    buildLegend(f);

    el('gradBadge').textContent = PHASE_LABEL[f.phase] || f.phase;
    el('gradPhase').innerHTML = '<span class="ph-dot" style="background:' +
      (PHASE_COLOR[f.phase] || U.COLOR.mute) + '"></span>' + U.md(f.note || '');
    el('gradProgress').textContent = (idx + 1) + ' / ' + total;
    el('gradProgNote').textContent = f.title || '';
    el('gradStatHint').textContent = f.gAt
      ? ('当前位置 ' + '(' + fmt(f.gAt[0], 3) + ', ' + fmt(f.gAt[1], 3) + ')') : '';

    var pass = 0, skip = 0, bad = 0;
    (f.inv || []).forEach(function (it) {
      if (it.skip) skip++; else if (it.ok) pass++; else bad++;
    });
    el('gradStats').innerHTML =
      statBox('总帧数', total) +
      statBox('当前帧', (idx + 1) + ' / ' + total) +
      statBox('当前损失', fmt(f.loss, 5)) +
      statBox('自检通过', pass, pass ? 'ok' : '') +
      statBox('自检跳过', skip, 'warn') +
      statBox('自检失败', bad, bad ? 'danger' : '');

    el('gradKv').innerHTML = detail(f);
    renderInv(el('gradInv'), f.inv || [], el('gradInvHint'));
    syncButtons();
  }

  function syncButtons() {
    if (!player) return;
    var b = el('gradRun');
    if (!b) return;
    b.textContent = player.isPlaying() ? '暂停' : (player.atEnd() ? '重播' : '开始');
  }

  function init() {
    if (!el('gradCanvas')) return false;

    el('gradPreset').innerHTML = Object.keys(E.PRESETS).map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(E.PRESETS[k].name) + '</option>';
    }).join('');

    el('gradFn').innerHTML = E.fnKeys.map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(E.FNS[k].name) + '</option>';
    }).join('');
    el('gradFn').disabled = true;   /* 函数由算例决定，这里只是显示 */

    el('gradOpt').innerHTML = E.optKeys.map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(E.OPTIMIZERS[k].name) + '</option>';
    }).join('');

    speed = Number(el('gradSpeed').value) || 58;
    el('gradSpeedVal').textContent = speed + '%';

    player = new CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      onFinish: syncButtons,
      getSpeed: function () { return speed; }
    });

    el('gradPreset').addEventListener('change', applyPreset);
    el('gradOpt').addEventListener('change', function () { rerun(true); });
    el('gradLr').addEventListener('input', function () {
      el('gradLrVal').textContent = fmtLr(sliderToLr(Number(el('gradLr').value)));
      rerun(true);
    });
    el('gradSpeed').addEventListener('input', function () {
      speed = Number(el('gradSpeed').value);
      el('gradSpeedVal').textContent = speed + '%';
    });
    el('gradRun').addEventListener('click', function () {
      if (player.atEnd() && !player.isPlaying()) { player.reset(); player.play(); }
      else player.toggle();
      syncButtons();
    });
    el('gradStep').addEventListener('click', function () {
      player.stop(); player.step(); syncButtons();
    });
    el('gradReset').addEventListener('click', function () {
      player.reset(); syncButtons();
    });

    applyPreset();
    return true;
  }

  function onShow() {
    if (!player || !player.frames.length) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.grad = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

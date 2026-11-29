/**
 * 计算机图形学可视化 —— 贝塞尔曲线页面
 * ============================================================
 * 绘制内容：
 *   1. 曲线本体（按扁平化结果画折线，看不出折角说明精度够了）
 *   2. 控制多边形（虚线）
 *   3. de Casteljau 每一层的连线段，越往下越红
 *   4. 当前 t 处的曲线点与切线
 *   5. 可拖动的控制点
 */
(function (global) {
  'use strict';

  var B = global.BezierAlgorithms;

  var state = {
    presetId: 'cubic',
    t: 0.5,
    tol: 0.25,
    showLevels: true,
    showCage: true,
    showTangent: false,
    pts: [],
    animating: false,
    animTimer: null,
    dragging: -1
  };

  var cv, ctx;

  /* 逻辑坐标 320×160，画布按比例拉伸 */
  var LW = 320, LH = 160;

  function init() {
    cv = document.getElementById('bezierCanvas');
    ctx = cv.getContext('2d');

    var sel = document.getElementById('bezSelect');
    B.PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      sel.appendChild(o);
    });
    sel.value = state.presetId;
    sel.addEventListener('change', function () {
      state.presetId = sel.value;
      loadPreset();
    });

    document.getElementById('tRange').addEventListener('input', function () {
      state.t = Number(this.value) / 1000;
      document.getElementById('tVal').textContent = state.t.toFixed(2);
      draw();
    });

    document.getElementById('tolRange').addEventListener('input', function () {
      /* 滑块 1..40 映射到容差 0.05..2.0 px。
         **往右 = 容差变大 = 更粗**，方向和说明页「往右拖会看到折角」一致。
         第一版写成了 2.0 - ...，方向是反的，往右反而更精细。 */
      var v = Number(this.value);
      state.tol = 0.05 + (v - 1) / 39 * 1.95;
      document.getElementById('tolVal').textContent = state.tol.toFixed(2) + ' px';
      draw();
    });

    document.getElementById('showLevels').addEventListener('change', function () {
      state.showLevels = this.checked;
      draw();
    });
    document.getElementById('showCage').addEventListener('change', function () {
      state.showCage = this.checked;
      draw();
    });
    document.getElementById('showTangent').addEventListener('change', function () {
      state.showTangent = this.checked;
      draw();
    });

    document.getElementById('btnBezAuto').addEventListener('click', toggleAnim);
    document.getElementById('btnBezReset').addEventListener('click', function () {
      stopAnim();
      loadPreset();
    });

    /* 拖动控制点 */
    cv.addEventListener('mousedown', onDown);
    cv.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', function () { state.dragging = -1; });

    loadPreset();
  }

  function loadPreset() {
    var p = null;
    for (var i = 0; i < B.PRESETS.length; i++) {
      if (B.PRESETS[i].id === state.presetId) { p = B.PRESETS[i]; break; }
    }
    if (!p) p = B.PRESETS[0];
    state.pts = p.pts.map(function (q) { return { x: q.x, y: q.y }; });
    draw();
  }

  /* ============================================================
     坐标换算
     ============================================================ */

  function toScreen(p) {
    return {
      x: p.x / LW * cv.width,
      y: p.y / LH * cv.height
    };
  }

  function toLogical(px, py) {
    var r = cv.getBoundingClientRect();
    return {
      x: (px - r.left) / r.width * LW,
      y: (py - r.top) / r.height * LH
    };
  }

  /* ============================================================
     绘制
     ============================================================ */

  function draw() {
    if (!ctx) return;

    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    drawGrid(W, H);

    var pts = state.pts;
    if (!pts.length) return;

    /* 1. 控制多边形 */
    if (state.showCage) {
      ctx.save();
      ctx.beginPath();
      var s0 = toScreen(pts[0]);
      ctx.moveTo(s0.x, s0.y);
      for (var i = 1; i < pts.length; i++) {
        var si = toScreen(pts[i]);
        ctx.lineTo(si.x, si.y);
      }
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 5]);
      ctx.stroke();
      ctx.restore();
    }

    /* 2. 曲线本体 —— 用扁平化折线 */
    var flat = B.flatten(pts, state.tol);
    ctx.save();
    ctx.beginPath();
    var f0 = toScreen(flat.points[0]);
    ctx.moveTo(f0.x, f0.y);
    for (var j = 1; j < flat.points.length; j++) {
      var fj = toScreen(flat.points[j]);
      ctx.lineTo(fj.x, fj.y);
    }
    ctx.strokeStyle = '#0ea5e9';
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    /* 3. de Casteljau 插值层 */
    var dc = B.deCasteljau(pts, state.t);
    if (state.showLevels && dc.levels.length > 1) {
      /* 从最外层（控制点）往内，颜色由浅灰渐变到橙红 */
      for (var L = 1; L < dc.levels.length; L++) {
        var seg = dc.levels[L];
        var ratio = L / (dc.levels.length - 1);
        ctx.save();
        ctx.beginPath();
        var a0 = toScreen(seg[0]);
        ctx.moveTo(a0.x, a0.y);
        for (var k = 1; k < seg.length; k++) {
          var ak = toScreen(seg[k]);
          ctx.lineTo(ak.x, ak.y);
        }
        /* 越靠内的层越亮、越粗 */
        ctx.strokeStyle = 'hsl(' + (30 + ratio * 15) + ', 90%, ' + (72 - ratio * 22) + '%)';
        ctx.lineWidth = 1.2 + ratio * 2.2;
        ctx.stroke();

        /* 层上的插值点 */
        for (var m = 0; m < seg.length; m++) {
          var sm = toScreen(seg[m]);
          ctx.beginPath();
          ctx.arc(sm.x, sm.y, 2.5 + ratio * 1.6, 0, Math.PI * 2);
          ctx.fillStyle = 'hsl(' + (30 + ratio * 15) + ', 90%, ' + (68 - ratio * 20) + '%)';
          ctx.fill();
        }
        ctx.restore();
      }
    }

    /* 4. 控制点 */
    pts.forEach(function (p, idx) {
      var s = toScreen(p);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = idx === 0 || idx === pts.length - 1 ? '#4f6ef7' : '#8b5cf6';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#fff';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(idx), s.x, s.y);
    });

    /* 5. 当前曲线点 */
    var cur = toScreen(dc.point);
    ctx.beginPath();
    ctx.arc(cur.x, cur.y, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    /* 6. 切线 */
    if (state.showTangent) {
      var ang = B.tangentAt(pts, state.t);
      var len = 44;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cur.x - Math.cos(ang) * len, cur.y - Math.sin(ang) * len);
      ctx.lineTo(cur.x + Math.cos(ang) * len, cur.y + Math.sin(ang) * len);
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.restore();
    }

    /* 更新统计与数值对照 */
    updateStats(flat, pts);
  }

  function drawGrid(W, H) {
    ctx.save();
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    var stepX = W / 16, stepY = H / 8;
    for (var x = 0; x <= W; x += stepX) {
      ctx.beginPath(); ctx.moveTo(x + .5, 0); ctx.lineTo(x + .5, H); ctx.stroke();
    }
    for (var y = 0; y <= H; y += stepY) {
      ctx.beginPath(); ctx.moveTo(0, y + .5); ctx.lineTo(W, y + .5); ctx.stroke();
    }
    ctx.restore();
  }

  function updateStats(flat, pts) {
    document.getElementById('stSegs').textContent = flat.segments;
    document.getElementById('stDepth').textContent = flat.depth;
    document.getElementById('stLen').textContent = B.polylineLength(flat.points).toFixed(1);
    document.getElementById('stPts').textContent = pts.length;

    /* 两种求值方式并排对照 */
    var dc = B.deCasteljau(pts, state.t).point;
    var bp = B.bernsteinPoint(pts, state.t);
    var dx = Math.abs(dc.x - bp.x);
    var dy = Math.abs(dc.y - bp.y);
    var diff = Math.max(dx, dy);

    var box = document.getElementById('bezCompare');
    box.innerHTML =
      '<table class="tbl" style="font-size:11.5px">' +
      '<thead><tr><th>方法</th><th class="num">x</th><th class="num">y</th></tr></thead>' +
      '<tbody>' +
      '<tr><td class="txt">de Casteljau</td><td class="num">' + dc.x.toFixed(4) + '</td><td class="num">' + dc.y.toFixed(4) + '</td></tr>' +
      '<tr><td class="txt">Bernstein</td><td class="num">' + bp.x.toFixed(4) + '</td><td class="num">' + bp.y.toFixed(4) + '</td></tr>' +
      '<tr><td class="txt">最大差值</td><td class="num" colspan="2" style="color:' +
        (diff < 1e-9 ? '#047857' : '#be123c') + ';font-weight:700">' + diff.toExponential(2) + '</td></tr>' +
      '</tbody></table>';

    document.getElementById('bezHint').textContent =
      't = ' + state.t.toFixed(2) + ' · 折成 ' + flat.segments + ' 段';
  }

  /* ============================================================
     交互
     ============================================================ */

  function onDown(e) {
    var p = toLogical(e.clientX, e.clientY);
    var best = -1, bestD = 14;
    state.pts.forEach(function (q, i) {
      var d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < bestD) { bestD = d; best = i; }
    });
    state.dragging = best;
    if (best >= 0) stopAnim();
  }

  function onMove(e) {
    if (state.dragging < 0) return;
    var p = toLogical(e.clientX, e.clientY);
    state.pts[state.dragging] = {
      x: Math.max(0, Math.min(LW, p.x)),
      y: Math.max(0, Math.min(LH, p.y))
    };
    draw();
  }

  function toggleAnim() {
    if (state.animating) { stopAnim(); return; }
    state.animating = true;
    document.getElementById('btnBezAuto').textContent = '暂停动画';
    var dir = 1;
    state.animTimer = setInterval(function () {
      state.t += dir * 0.008;
      if (state.t >= 1) { state.t = 1; dir = -1; }
      if (state.t <= 0) { state.t = 0; dir = 1; }
      document.getElementById('tRange').value = Math.round(state.t * 1000);
      document.getElementById('tVal').textContent = state.t.toFixed(2);
      draw();
    }, 24);
  }

  function stopAnim() {
    state.animating = false;
    if (state.animTimer) { clearInterval(state.animTimer); state.animTimer = null; }
    var b = document.getElementById('btnBezAuto');
    if (b) b.textContent = '动画 t';
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.bezier = {
    init: init,
    onShow: function () { if (ctx) draw(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

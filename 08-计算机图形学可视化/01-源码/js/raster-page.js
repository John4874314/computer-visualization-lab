/**
 * 计算机图形学可视化 —— 光栅化页面
 * ============================================================
 * 渲染职责：
 *   1. 把 48×36 的逻辑像素网格画成大方块，每格带行列号
 *   2. 逐帧播放时高亮当前测试的像素
 *   3. 多重采样时按覆盖率做颜色混合，肉眼可见抗锯齿
 */
(function (global) {
  'use strict';

  var R = global.RasterAlgorithms;

  /* 逻辑网格尺寸 —— 48×36 在 960×640 的画布上正好每格 20px */
  var GW = 48, GH = 36;
  var CELL = 20;

  var state = {
    presetId: 'axis',
    msaa: 1,
    topLeft: true,
    showTested: false,
    playing: false,
    done: false,
    frames: [],
    cursor: 0,
    timer: null,
    speed: 55,
    /* 已经画出来的像素，键为 "x,y" */
    painted: {},
    tested: {}
  };

  var cv, ctx, overlay;

  /* ============================================================
     初始化
     ============================================================ */

  function init() {
    cv = document.getElementById('rasterCanvas');
    ctx = cv.getContext('2d');
    overlay = document.getElementById('rOverlay');

    /* 填充示例下拉框 */
    var sel = document.getElementById('triSelect');
    R.PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      sel.appendChild(o);
    });
    sel.value = state.presetId;
    sel.addEventListener('change', function () {
      state.presetId = sel.value;
      reset();
    });

    document.getElementById('msaaRange').addEventListener('input', function () {
      state.msaa = Number(this.value);
      document.getElementById('msaaVal').textContent =
        state.msaa === 1 ? '1×（无 AA）' : (state.msaa * state.msaa) + '×（' + (state.msaa * state.msaa) + ' 个子采样）';
      reset();
    });

    document.getElementById('tlRule').addEventListener('change', function () {
      state.topLeft = this.checked;
      reset();
    });

    document.getElementById('showTested').addEventListener('change', function () {
      state.showTested = this.checked;
      draw();
    });

    document.getElementById('rspeedRange').addEventListener('input', function () {
      state.speed = Number(this.value);
      var label = state.speed < 30 ? '慢' : (state.speed < 70 ? '中' : '快');
      document.getElementById('rspeedVal').textContent = label;
      if (state.playing) { restartTimer(); }
    });

    document.getElementById('btnRRun').addEventListener('click', toggleRun);
    document.getElementById('btnRStep').addEventListener('click', step);
    document.getElementById('btnRReset').addEventListener('click', reset);
    document.getElementById('btnRAll').addEventListener('click', fillAll);

    reset();
  }

  /* ============================================================
     计算
     ============================================================ */

  function currentPreset() {
    for (var i = 0; i < R.PRESETS.length; i++) {
      if (R.PRESETS[i].id === state.presetId) return R.PRESETS[i];
    }
    return R.PRESETS[0];
  }

  function buildFrames() {
    var p = currentPreset();
    var samples = state.msaa > 1 ? R.sampleOffsets(state.msaa) : null;

    var res = R.rasterizeAll(p.p0, p.p1, p.p2, {
      w: GW,
      h: GH,
      samples: samples,
      skipEmpty: true
    });

    state.frames = res.frames;
    state.stats = res.result;

    document.getElementById('triInfo').textContent =
      '(' + p.p0.x + ',' + p.p0.y + ') (' + p.p1.x + ',' + p.p1.y + ') (' + p.p2.x + ',' + p.p2.y + ')';
    document.getElementById('triDesc').textContent =
      '面积 ' + R.area(p.p0, p.p1, p.p2).toFixed(1) + ' 像素²，包围盒 ' +
      (res.result.bbox.x1 - res.result.bbox.x0 + 1) + '×' +
      (res.result.bbox.y1 - res.result.bbox.y0 + 1);

    updateStats(res.result);
  }

  function updateStats(s) {
    document.getElementById('stCovered').textContent = s.covered;
    document.getElementById('stTheory').textContent = s.theory.toFixed(1);
    document.getElementById('stCovSum').textContent = s.covSum.toFixed(1);
    document.getElementById('stBBox').textContent = s.bboxCount;

    var errEl = document.getElementById('stError');
    var pct = (s.error * 100).toFixed(1) + '%';
    errEl.textContent = pct;
    errEl.className = 'v ' + (s.error < 0.02 ? 'ok' : (s.error < 0.06 ? 'warn' : 'danger'));

    var v = document.getElementById('rVerdict');
    if (state.msaa === 1) {
      v.className = 'verdict warn';
      v.innerHTML = '单采样下误差 <strong>' + pct + '</strong>，这是锯齿的量化形式：' +
        s.covered + ' 个整像素覆盖了本应 ' + s.theory.toFixed(1) + ' 的面积。把采样密度调高，误差会明显下降。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = '<strong>' + (state.msaa * state.msaa) + ' 个子采样</strong>把误差压到 <strong>' + pct +
        '</strong>。覆盖率让边缘像素与背景混合，台阶就化成了渐层。';
    }
  }

  /* ============================================================
     绘制
     ============================================================ */

  function draw() {
    var w = GW * CELL, h = GH * CELL;

    /* 背景 */
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    var p = currentPreset();
    var tri = R.normalizeWinding(p.p0, p.p1, p.p2);

    /* 先画三角形区域的淡底，方便看清目标形状 */
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tri[0].x * CELL, tri[0].y * CELL);
    ctx.lineTo(tri[1].x * CELL, tri[1].y * CELL);
    ctx.lineTo(tri[2].x * CELL, tri[2].y * CELL);
    ctx.closePath();
    ctx.fillStyle = 'rgba(79,110,247,.06)';
    ctx.fill();
    ctx.restore();

    /* 网格线 */
    ctx.strokeStyle = '#eef2f7';
    ctx.lineWidth = 1;
    for (var gx = 0; gx <= GW; gx++) {
      ctx.beginPath();
      ctx.moveTo(gx * CELL + .5, 0);
      ctx.lineTo(gx * CELL + .5, h);
      ctx.stroke();
    }
    for (var gy = 0; gy <= GH; gy++) {
      ctx.beginPath();
      ctx.moveTo(0, gy * CELL + .5);
      ctx.lineTo(w, gy * CELL + .5);
      ctx.stroke();
    }

    /* 已测试但未命中的像素（浅灰） */
    if (state.showTested) {
      for (var tk in state.tested) {
        if (state.painted[tk]) continue;
        var tp = tk.split(',');
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(Number(tp[0]) * CELL + 1, Number(tp[1]) * CELL + 1, CELL - 2, CELL - 2);
      }
    }

    /* 已命中的像素：按覆盖率混合颜色 */
    for (var pk in state.painted) {
      var pp = pk.split(',');
      var cov = state.painted[pk];
      var col = R.blend([255, 255, 255], [79, 110, 247], cov);
      ctx.fillStyle = R.rgb(col);
      ctx.fillRect(Number(pp[0]) * CELL + 1, Number(pp[1]) * CELL + 1, CELL - 2, CELL - 2);
    }

    /* 当前正在测试的像素 */
    if (state.cursor > 0 && state.cursor <= state.frames.length) {
      var f = state.frames[state.cursor - 1];
      if (f) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(f.x * CELL + 1.5, f.y * CELL + 1.5, CELL - 3, CELL - 3);
      }
    }

    /* 三角形轮廓 */
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tri[0].x * CELL, tri[0].y * CELL);
    ctx.lineTo(tri[1].x * CELL, tri[1].y * CELL);
    ctx.lineTo(tri[2].x * CELL, tri[2].y * CELL);
    ctx.closePath();
    ctx.strokeStyle = '#0ea5e9';
    ctx.lineWidth = 2;
    ctx.stroke();

    /* 顶点 */
    [tri[0], tri[1], tri[2]].forEach(function (pt, i) {
      ctx.beginPath();
      ctx.arc(pt.x * CELL, pt.y * CELL, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#0ea5e9';
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('P' + i, pt.x * CELL, pt.y * CELL);
    });
    ctx.restore();

    /* 进度条 */
    var pctDone = state.frames.length ? (state.cursor / state.frames.length * 100) : 0;
    document.getElementById('rProgress').style.width = pctDone + '%';

    document.getElementById('rHint').textContent = state.done
      ? ('完成 · ' + state.stats.covered + ' 像素')
      : ('第 ' + state.cursor + ' / ' + state.frames.length + ' 个像素');
  }

  /* ============================================================
     播放
     ============================================================ */

  function reset() {
    stop();
    state.painted = {};
    state.tested = {};
    state.cursor = 0;
    state.done = false;
    buildFrames();
    draw();
    document.getElementById('btnRRun').textContent = '开始';
    showOverlay('选一个三角形，点「开始」逐像素看它被填满');
  }

  function step() {
    if (state.cursor >= state.frames.length) {
      state.done = true;
      stop();
      draw();
      return;
    }
    var f = state.frames[state.cursor];
    commitFrame(f);
    state.cursor++;
    draw();
  }

  function commitFrame(f) {
    state.tested[f.x + ',' + f.y] = true;
    if (f.cov > 0) {
      var key = f.x + ',' + f.y;
      /* 同一像素可能被多次测试（MSAA 不会，但保险起见取最大覆盖率） */
      state.painted[key] = Math.max(state.painted[key] || 0, f.cov);
    }
  }

  function toggleRun() {
    if (state.playing) {
      stop();
      document.getElementById('btnRRun').textContent = '继续';
      return;
    }
    if (state.done) {
      reset();
      return;
    }
    state.playing = true;
    document.getElementById('btnRRun').textContent = '暂停';
    restartTimer();
  }

  function restartTimer() {
    if (state.timer) clearInterval(state.timer);
    /* 速度 1..100 映射到每帧间隔 90ms..3ms */
    var delay = Math.round(90 - (state.speed / 100) * 87);
    state.timer = setInterval(function () {
      if (!state.playing) return;
      step();
      if (state.cursor >= state.frames.length) {
        state.done = true;
        stop();
        document.getElementById('btnRRun').textContent = '重播';
        draw();
      }
    }, delay);
  }

  function stop() {
    state.playing = false;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function fillAll() {
    stop();
    state.painted = {};
    state.tested = {};
    for (var i = 0; i < state.frames.length; i++) {
      commitFrame(state.frames[i]);
    }
    state.cursor = state.frames.length;
    state.done = true;
    document.getElementById('btnRRun').textContent = '重播';
    draw();
    showOverlay('已填满。覆盖 ' + state.stats.covered + ' 像素，理论面积 ' + state.stats.theory.toFixed(1));
  }

  function showOverlay(text) {
    if (!overlay) return;
    overlay.textContent = text;
    overlay.classList.add('show');
    setTimeout(function () { overlay.classList.remove('show'); }, 2600);
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.raster = {
    init: init,
    onShow: function () { if (ctx) draw(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

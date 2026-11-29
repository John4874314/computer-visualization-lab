/**
 * CPU 调度页面控制器
 * ============================================================
 * 职责：
 *   ① 维护可编辑的进程表
 *   ② 预计算算法的全部帧，然后逐帧播放（暂停 / 单步 / 调速）
 *   ③ 用 Canvas 绘制甘特图
 *   ④ 计算并展示四类指标 + 多算法对比
 *
 * 播放速度的处理沿用「算法可视化」项目里验证过的方案：
 *   非线性映射 + 高速度档单帧批量推进多步，让高速挡真正快得起来。
 */
(function () {
  'use strict';

  var S = window.ScheduleAlgorithms;
  var $ = function (id) { return document.getElementById(id); };

  /* 进程配色：按出现顺序循环取用 */
  var PALETTE = ['#4f6ef7', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4',
                 '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#84cc16',
                 '#0ea5e9', '#d946ef'];

  /* ---------- 状态 ---------- */
  var state = {
    procs: [
      { id: 'P1', arrive: 0, burst: 7, priority: 3 },
      { id: 'P2', arrive: 2, burst: 4, priority: 1 },
      { id: 'P3', arrive: 4, burst: 1, priority: 4 },
      { id: 'P4', arrive: 5, burst: 4, priority: 2 }
    ],
    algoId: 'fcfs',
    frames: [],
    result: null,
    idx: -1,
    playing: false,
    timer: null,
    colorOf: {}
  };

  /* ============================================================
     一、进程表
     ============================================================ */
  function renderProcTable() {
    var body = $('procBody');
    body.innerHTML = '';
    state.procs.forEach(function (p, i) {
      var tr = document.createElement('tr');
      tr.innerHTML =
        '<td class="txt">' + p.id + '</td>' +
        '<td><input type="number" min="0" value="' + p.arrive + '" data-i="' + i + '" data-k="arrive"></td>' +
        '<td><input type="number" min="1" value="' + p.burst + '" data-i="' + i + '" data-k="burst"></td>' +
        '<td><input type="number" min="1" value="' + p.priority + '" data-i="' + i + '" data-k="priority"></td>';
      body.appendChild(tr);
    });

    body.querySelectorAll('input').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var i = Number(inp.dataset.i), k = inp.dataset.k;
        var v = Number(inp.value);
        if (isNaN(v)) v = 0;
        if (k !== 'arrive') v = Math.max(1, v);
        else v = Math.max(0, v);
        state.procs[i][k] = v;
        inp.value = v;
        invalidate();
      });
    });
  }

  function renumberProcs() {
    state.procs.forEach(function (p, i) { p.id = 'P' + (i + 1); });
  }

  /** 进程表变动后，之前的运行结果作废 */
  function invalidate() {
    stopPlay();
    state.frames = [];
    state.result = null;
    state.idx = -1;
    drawGantt();
    clearMetrics();
    $('ganttHint').textContent = '尚未开始';
    $('readyQueue').innerHTML = '<span class="chip empty">（空）</span>';
  }

  /* ============================================================
     二、甘特图
     ============================================================ */
  function fitCanvas(cv, h) {
    var dpr = window.devicePixelRatio || 1;
    var w = cv.parentElement.clientWidth;
    if (w <= 0) return false;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.height = h + 'px';
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function drawGantt() {
    var cv = $('ganttCanvas');
    var H = 112;
    if (!fitCanvas(cv, H)) return;
    var ctx = cv.getContext('2d');
    var W = cv.width / (window.devicePixelRatio || 1);

    ctx.clearRect(0, 0, W, H);

    var blocks = S.buildGantt(state.frames.slice(0, state.idx + 1));
    var procs = state.result ? state.result.rows : [];

    /* 时间轴总长：优先用最终结果，否则用当前帧 */
    var maxT = 0;
    if (blocks.length) maxT = blocks[blocks.length - 1].end;
    var finalResult = state.result;
    if (finalResult && finalResult.lastFinish) maxT = Math.max(maxT, finalResult.lastFinish);

    if (maxT === 0) {
      ctx.fillStyle = '#9aa4b2';
      ctx.font = '13px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('点击「开始」运⾏调度模拟', W / 2, H / 2);
      ctx.textAlign = 'left';
      return;
    }

    var padL = 10, padR = 12, top = 14, barH = 42;
    var plotW = W - padL - padR;
    var unit = plotW / maxT;

    /* --- 背景网格 --- */
    ctx.strokeStyle = '#f1f4f9';
    ctx.lineWidth = 1;
    var gridStep = Math.max(1, Math.ceil(maxT / 20));
    for (var t = 0; t <= maxT; t += gridStep) {
      var gx = padL + t * unit;
      ctx.beginPath();
      ctx.moveTo(gx, top);
      ctx.lineTo(gx, top + barH + 10);
      ctx.stroke();
    }

    /* --- 色块 --- */
    blocks.forEach(function (b) {
      var x = padL + b.start * unit;
      var w = Math.max(1, (b.end - b.start) * unit);
      var color = state.colorOf[b.pid] || '#4f6ef7';
      ctx.fillStyle = color;
      roundRect(ctx, x + 0.5, top, Math.max(1, w - 1), barH, 4);
      ctx.fill();

      /* 块宽足够时标注进程名 */
      if (w > 22) {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 12px "Cascadia Code", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.pid, x + w / 2, top + barH / 2 + 1);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
      }
    });

    /* --- 当前播放位置指示线 --- */
    if (state.idx >= 0 && state.idx < state.frames.length) {
      var ct = state.frames[state.idx].t;
      var cx = padL + ct * unit;
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, top - 6);
      ctx.lineTo(cx, top + barH + 10);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    /* --- 时间刻度 --- */
    ctx.fillStyle = '#9aa4b2';
    ctx.font = '10.5px "Cascadia Code", Consolas, monospace';
    ctx.textAlign = 'center';
    var labelStep = Math.max(1, Math.ceil(maxT / 14));
    for (var k = 0; k <= maxT; k += labelStep) {
      ctx.fillText(String(k), padL + k * unit, top + barH + 25);
    }
    /* 末尾时间点始终标注 */
    ctx.fillText(String(maxT), padL + maxT * unit, top + barH + 25);
    ctx.textAlign = 'left';

    /* --- 底座时间轴线 --- */
    ctx.strokeStyle = '#d5dbe4';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, top + barH + 12.5);
    ctx.lineTo(W - padR, top + barH + 12.5);
    ctx.stroke();
  }

  /* ============================================================
     三、指标展示
     ============================================================ */
  function clearMetrics() {
    ['statAvgTAT', 'statAvgWT', 'statAvgRT', 'statCPU', 'statTP', 'statSwitch']
      .forEach(function (id) { $(id).textContent = '—'; $(id).className = 'v'; });
    $('metricBody').innerHTML =
      '<tr><td colspan="9" style="text-align:center;color:var(--text-mute);font-family:var(--font)">尚未运行</td></tr>';
  }

  function renderMetrics() {
    var r = state.result;
    if (!r) return;
    $('statAvgTAT').textContent = r.avgTAT.toFixed(2);
    $('statAvgWT').textContent = r.avgWT.toFixed(2);
    $('statAvgRT').textContent = r.avgRT.toFixed(2);
    $('statCPU').textContent = (r.cpuUtil * 100).toFixed(1) + '%';
    $('statTP').textContent = r.throughput.toFixed(3) + ' /单位时间';
    $('statSwitch').textContent = r.switches;

    var rows = r.rows.slice().sort(function (a, b) {
      return Number(String(a.id).replace(/\D/g, '')) - Number(String(b.id).replace(/\D/g, ''));
    });
    $('metricBody').innerHTML = rows.map(function (x) {
      return '<tr>' +
        '<td class="txt">' + x.id + '</td>' +
        '<td class="num">' + x.arrive + '</td>' +
        '<td class="num">' + x.burst + '</td>' +
        '<td class="num">' + x.start + '</td>' +
        '<td class="num">' + x.finish + '</td>' +
        '<td class="num">' + x.finish + '</td>' +
        '<td class="num">' + x.tat + '</td>' +
        '<td class="num">' + x.wt + '</td>' +
        '<td class="num">' + x.rt + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderReadyQueue(frame) {
    var box = $('readyQueue');
    if (!frame || !frame.ready || !frame.ready.length) {
      box.innerHTML = '<span class="chip empty">（空）</span>';
      return;
    }
    box.innerHTML = frame.ready.map(function (id, i) {
      var c = state.colorOf[id] || '#94a3b8';
      return '<span class="chip" style="background:' + c + '">' + id + '</span>' +
             (i < frame.ready.length - 1 ? '<span style="color:#c7cfdb;font-size:11px">▸</span>' : '');
    }).join('');
  }

  /* ============================================================
     四、算法对比
     ============================================================ */
  function renderCompare() {
    var box = $('compareBox');
    var results = [];
    S.registry.forEach(function (meta) {
      try {
        var out = S.simulateAll(state.procs.map(function (p) { return Object.assign({}, p); }),
                                meta.id, { quantum: Number($('quantumRange').value) });
        results.push({ name: meta.name, wt: out.result.avgWT, tat: out.result.avgTAT });
      } catch (e) { /* 忽略 */ }
    });
    if (!results.length) return;

    results.sort(function (a, b) { return a.wt - b.wt; });
    var maxWT = Math.max.apply(null, results.map(function (r) { return r.wt; })) || 1;

    box.innerHTML = results.map(function (r, i) {
      var w = Math.max(3, (r.wt / maxWT) * 100);
      var color = i === 0 ? '#10b981' : '#4f6ef7';
      return '<div class="cmp-row">' +
        '<span class="name">' + r.name + '</span>' +
        '<span class="cmp-track"><span class="cmp-fill" style="width:' + w + '%;background:' + color + '"></span></span>' +
        '<span class="num" style="color:' + color + '">' + r.wt.toFixed(2) + '</span>' +
        '</div>';
    }).join('') +
    '<div style="font-size:11.5px;color:var(--text-mute);margin-top:9px;line-height:1.6">' +
    '按平均等待时间升序排列，绿色为最优。同一组进程下，SJF / SRTF 通常最优，FCFS 与 RR 视时间片而定。</div>';
  }

  /* ============================================================
     五、播放控制
     ============================================================ */
  function frameDelay() {
    var sp = Number($('speedRange').value);
    var t = sp / 100;
    return Math.max(0, Math.round(210 * Math.pow(1 - t, 2.2)));
  }

  /** 高速度档：单帧批量推进多步 */
  function stepsPerFrame() {
    var d = frameDelay();
    if (d >= 8) return 1;
    return Math.max(1, Math.round(16 / (d + 1)) * 4);
  }

  function prepare() {
    /* 分配配色 */
    state.colorOf = {};
    state.procs.forEach(function (p, i) {
      state.colorOf[p.id] = PALETTE[i % PALETTE.length];
    });

    var out = S.simulateAll(
      state.procs.map(function (p) { return Object.assign({}, p); }),
      state.algoId,
      { quantum: Number($('quantumRange').value), queues: 3 }
    );
    state.frames = out.frames;
    state.result = out.result;
    state.idx = -1;
  }

  function applyFrame() {
    var f = state.frames[state.idx];
    if (!f) return;
    drawGantt();
    renderReadyQueue(f);
    if (f.note) showOverlay(f.note);
    $('ganttHint').textContent = '时刻 ' + f.t;
  }

  function stepOnce() {
    if (!state.frames.length) { prepare(); }
    if (state.idx >= state.frames.length - 1) return false;
    state.idx++;
    applyFrame();
    return true;
  }

  var overlayTimer = null;
  function showOverlay(text) {
    var el = $('schedOverlay');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(function () { el.classList.remove('show'); }, 1400);
  }

  function tick() {
    if (!state.playing) return;
    var n = stepsPerFrame();
    for (var i = 0; i < n; i++) {
      if (!stepOnce()) {
        finish();
        return;
      }
    }
    var d = frameDelay();
    if (d <= 1) state.timer = requestAnimationFrame(tick);
    else state.timer = setTimeout(function () { requestAnimationFrame(tick); }, d);
  }

  function play() {
    if (state.playing) return;
    if (!state.frames.length || state.idx >= state.frames.length - 1) {
      prepare();
    }
    state.playing = true;
    $('btnRun').textContent = '暂停';
    tick();
  }

  function stopPlay() {
    state.playing = false;
    clearTimeout(state.timer);
    cancelAnimationFrame(state.timer);
    var b = $('btnRun');
    if (b) b.textContent = '开始';
  }

  function finish() {
    stopPlay();
    state.idx = state.frames.length - 1;
    applyFrame();
    renderMetrics();
    renderCompare();
    $('ganttHint').textContent = '调度完成（共 ' + state.frames.length + ' 步）';
    var r = state.result;
    showOverlay('调度完成：平均等待 ' + r.avgWT.toFixed(2) +
                '，平均周转 ' + r.avgTAT.toFixed(2) +
                '，上下文切换 ' + r.switches + ' 次');
  }

  /* ============================================================
     六、初始化
     ============================================================ */
  function init() {
    /* 算法下拉 */
    var sel = $('algoSelect');
    sel.innerHTML = S.registry.map(function (m) {
      return '<option value="' + m.id + '">' + m.name + '</option>';
    }).join('');

    function syncAlgo() {
      state.algoId = sel.value;
      var meta = S.registry.find(function (m) { return m.id === state.algoId; });
      $('algoDesc').textContent = meta ? meta.desc : '';
      $('quantumField').style.display = (meta && meta.needsQuantum) ? '' : 'none';
      invalidate();
    }
    sel.addEventListener('change', syncAlgo);

    $('quantumRange').addEventListener('input', function () {
      $('quantumVal').textContent = this.value;
      invalidate();
    });

    $('speedRange').addEventListener('input', function () {
      $('speedVal').textContent = this.value + '%';
    });

    $('btnAddProc').addEventListener('click', function () {
      if (state.procs.length >= 10) return;
      var last = state.procs[state.procs.length - 1];
      state.procs.push({
        id: 'P' + (state.procs.length + 1),
        arrive: last ? last.arrive + 1 : 0,
        burst: 3,
        priority: 3
      });
      renderProcTable(); invalidate();
    });

    $('btnDelProc').addEventListener('click', function () {
      if (state.procs.length <= 1) return;
      state.procs.pop();
      renderProcTable(); invalidate();
    });

    $('btnPreset').addEventListener('click', function () {
      state.procs = [
        { id: 'P1', arrive: 0, burst: 7, priority: 3 },
        { id: 'P2', arrive: 2, burst: 4, priority: 1 },
        { id: 'P3', arrive: 4, burst: 1, priority: 4 },
        { id: 'P4', arrive: 5, burst: 4, priority: 2 }
      ];
      renderProcTable(); invalidate();
    });

    $('btnRun').addEventListener('click', function () {
      if (state.playing) stopPlay();
      else play();
    });

    $('btnStep').addEventListener('click', function () {
      stopPlay();
      if (!state.frames.length) {
        prepare();
        /* 单步时先把第 0 帧展示出来 */
        state.idx = 0;
        applyFrame();
        return;
      }
      stepOnce();
    });

    $('btnReset').addEventListener('click', invalidate);

    window.addEventListener('resize', function () { drawGantt(); });

    renderProcTable();
    syncAlgo();
    drawGantt();
    clearMetrics();
  }

  /* 暴露给 main.js：切回本页时需要重绘（隐藏时 canvas 宽度为 0） */
  window.OSPages = window.OSPages || {};
  window.OSPages.schedule = {
    onShow: function () { drawGantt(); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();

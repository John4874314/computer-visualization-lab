/**
 * ============================================================================
 * 页面控制器：TCP 拥塞控制与流量控制
 * ============================================================================
 * 两张图：
 *   ① cwnd 演化曲线 —— 慢启动段绿色、拥塞避免段蓝色，ssthresh 用橙色虚线，
 *      事件点（超时 / 三个重复确认）用竖线加标记标出；
 *   ② 发送窗口尺 —— 上面一条是 cwnd，下面一条是 rwnd，
 *      取小后的「有效窗口」用深色高亮，直观体现「谁小听谁的」。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.NetUtil;
  var C = U.COLOR;
  var G = root.CongestionControl;

  var el = {};
  var player = null;
  var out = null;

  function q(id) { return document.getElementById(id); }

  var SCENARIOS = {
    none: { name: '理想情况（不丢包）', events: [] },
    timeout: { name: '第 6 轮超时', events: [{ round: 6, type: 'timeout' }] },
    dup3: { name: '第 3 轮收到三个重复确认', events: [{ round: 3, type: 'tripleDupAck' }] },
    mix: {
      name: '先超时、后快恢复（混合）',
      events: [{ round: 6, type: 'timeout' }, { round: 14, type: 'tripleDupAck' }]
    }
  };

  function readCfg() {
    var sc = SCENARIOS[el.scenario.value] || SCENARIOS.none;
    return {
      cwnd: 1,
      ssthresh: Math.max(2, Number(el.ssthresh.value) || 8),
      rounds: Math.max(6, Math.min(40, Number(el.rounds.value) || 20)),
      events: sc.events.slice(),
      rwnd: Math.max(1, Number(el.rwnd.value) || 12),
      rwndScript: el.shrink.checked ? [{ round: 5, value: 4 }] : []
    };
  }

  function rebuild() {
    out = G.run(readCfg());
    player.load(out.frames);
    renderStats(out.result);
    renderLog(player.cur());
  }

  function renderStats(res) {
    el.stMax.textContent = res.maxCwnd;
    el.stTimeout.textContent = res.timeouts;
    el.stFast.textContent = res.fastRecoveries;
    el.stFinal.textContent = res.finalCwnd;
  }

  /* ---------------------------------------------------------------
   * cwnd 演化曲线
   * --------------------------------------------------------------- */
  function drawChart(frame) {
    var cv = el.canvas;
    var H = 316;
    var p = U.prepare(cv, H);
    var ctx = p.ctx, W = p.W;

    var padL = 46, padR = 26, padT = 26, padB = 40;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;

    var frames = player.frames;
    var R = frames[frames.length - 1].round || 1;
    var maxVal = Math.max(
      Math.max.apply(null, frames.map(function (f) { return f.cwnd; })),
      Math.max.apply(null, frames.map(function (f) { return f.ssthresh; })),
      Math.max.apply(null, frames.map(function (f) { return f.rwnd; }))
    ) || 1;
    var top = Math.ceil(maxVal * 1.12);

    var xOf = function (r) { return padL + (r / R) * plotW; };
    var yOf = function (v) { return padT + plotH - (v / top) * plotH; };

    /* 网格与纵轴刻度 */
    var stepV = top <= 12 ? 2 : (top <= 30 ? 5 : 10);
    for (var v = 0; v <= top; v += stepV) {
      var yy = yOf(v);
      U.line(ctx, padL, yy, W - padR, yy, '#f1f5f9', 1);
      U.text(ctx, v, padL - 8, yy, { size: 10, color: C.mute, mono: true, align: 'right' });
    }
    U.line(ctx, padL, padT, padL, padT + plotH, C.border2, 1);
    U.line(ctx, padL, padT + plotH, W - padR, padT + plotH, C.border2, 1);
    U.text(ctx, 'cwnd（报文段）', padL - 34, 12, { size: 10, color: C.dim, rotated: true });

    /* 横轴刻度 */
    var xStep = R <= 12 ? 2 : (R <= 24 ? 4 : 5);
    for (var r = 0; r <= R; r += xStep) {
      U.text(ctx, r, xOf(r), padT + plotH + 14, { size: 10, color: C.mute, mono: true, align: 'center' });
    }
    U.text(ctx, '轮次（RTT）', padL + plotW / 2, H - 10, { size: 10, color: C.dim, align: 'center' });

    /* 事件竖线 */
    frames.forEach(function (f) {
      if (!f.event) return;
      var x = xOf(f.round);
      var col = G.EVENTS[f.event].color;
      U.line(ctx, x, padT, x, padT + plotH, col, 1.4, [4, 3]);
      ctx.save();
      ctx.fillStyle = col;
      ctx.beginPath();
      if (f.event === 'timeout') {
        ctx.moveTo(x, padT - 12);
        ctx.lineTo(x - 6, padT - 1);
        ctx.lineTo(x + 6, padT - 1);
      } else {
        ctx.arc(x, padT - 6, 6, 0, Math.PI * 2);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });

    /* rwnd（接收方通告窗口）：细虚线，用来对照流量控制 */
    ctx.save();
    ctx.strokeStyle = 'rgba(20,184,166,.55)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    frames.forEach(function (f, i) {
      var x = xOf(f.round), y = yOf(f.rwnd);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    /* ssthresh：橙色阶梯虚线 */
    ctx.save();
    ctx.strokeStyle = C.warn;
    ctx.lineWidth = 1.7;
    ctx.setLineDash([6, 3]);
    ctx.beginPath();
    frames.forEach(function (f, i) {
      var x = xOf(f.round), y = yOf(f.ssthresh);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    /* cwnd 折线：逐段上色（绿=慢启动，蓝=拥塞避免） */
    for (var i = 1; i < frames.length; i++) {
      var a = frames[i - 1], b = frames[i];
      var col = G.PHASES[b.state] ? G.PHASES[b.state].color : C.brand;
      U.line(ctx, xOf(a.round), yOf(a.cwnd), xOf(b.round), yOf(b.cwnd), col, 2.6);
    }

    /* 数据点：只画到当前帧 */
    frames.forEach(function (f, i) {
      if (f.round > frame.round) return;
      var col = G.PHASES[f.state] ? G.PHASES[f.state].color : C.brand;
      ctx.save();
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(xOf(f.round), yOf(f.cwnd), f.round === frame.round ? 4.6 : 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    });

    /* 当前轮次的光标 */
    var curX = xOf(frame.round);
    U.line(ctx, curX, padT, curX, padT + plotH, 'rgba(79,110,247,.35)', 1.6);

    /* 图例 */
    var lx = padL, ly = padT + plotH + 26;
    [['慢启动', G.PHASES.slowstart.color], ['拥塞避免', G.PHASES.ca.color],
     ['ssthresh', C.warn], ['rwnd', 'rgba(20,184,166,.85)']].forEach(function (it) {
      U.line(ctx, lx, ly, lx + 16, ly, it[1], 2.4, it[0] === 'ssthresh' || it[0] === 'rwnd' ? [5, 3] : null);
      U.text(ctx, it[0], lx + 21, ly, { size: 10, color: C.dim });
      lx += 21 + ctx.measureText(it[0]).width + 20;
    });

    el.hint.textContent = '第 ' + frame.round + ' 轮 / ' + R;
  }

  /* ---------------------------------------------------------------
   * 发送窗口尺：cwnd 与 rwnd 取小
   * --------------------------------------------------------------- */
  function drawWinBar(frame) {
    var cv = el.winCanvas;
    var H = 132;
    var p = U.prepare(cv, H);
    var ctx = p.ctx, W = p.W;

    var padL = 74, padR = 30;
    var barW = W - padL - padR;
    var maxV = Math.max(frame.cwnd, frame.rwnd, 8);
    var scaleW = function (v) { return Math.max(2, (v / maxV) * barW); };

    function bar(y, h, value, color, label, soft) {
      ctx.save();
      ctx.fillStyle = soft;
      U.roundRect(ctx, padL, y, barW, h, 6);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.fillStyle = color;
      U.roundRect(ctx, padL, y, scaleW(value), h, 6);
      ctx.fill();
      ctx.restore();
      U.text(ctx, label, padL - 10, y + h / 2, { size: 11.5, color: C.dim, align: 'right', mono: true });
      U.text(ctx, String(value), padL + scaleW(value) + 8, y + h / 2,
        { size: 12, color: color, mono: true, weight: '700' });
    }

    bar(20, 24, frame.cwnd, C.brand, 'cwnd', '#e8edfd');
    bar(62, 24, frame.rwnd, C.teal, 'rwnd', '#d6f5f0');

    /* 有效窗口：一条贯穿的指示带 */
    var effW = scaleW(frame.effWin);
    ctx.save();
    ctx.fillStyle = 'rgba(79,110,247,.10)';
    U.roundRect(ctx, padL, 98, effW, 22, 6);
    ctx.fill();
    ctx.strokeStyle = C.brandDark;
    ctx.setLineDash([4, 3]);
    U.roundRect(ctx, padL, 98, effW, 22, 6);
    ctx.stroke();
    ctx.restore();
    U.text(ctx, '有效窗口', padL - 10, 109, { size: 11.5, color: C.brandDark, align: 'right' });
    U.text(ctx, 'min(cwnd, rwnd) = ' + frame.effWin, padL + effW + 8, 109,
      { size: 11.5, color: C.brandDark, mono: true, weight: '700' });

    var who = frame.effWin === frame.cwnd && frame.cwnd < frame.rwnd ? '受网络拥塞限制（cwnd 更小）'
            : (frame.effWin === frame.rwnd && frame.rwnd < frame.cwnd ? '受接收方限制（rwnd 更小）'
            : '两者相等');
    U.text(ctx, who, padL, 12, { size: 10.5, color: C.mute });
  }

  function renderPhase(frame) {
    var ph = G.PHASES[frame.state];
    el.phaseBox.innerHTML =
      '<span class="ph-dot" style="background:' + ph.color + '"></span>' +
      '<strong style="color:' + ph.color + '">' + ph.name + '</strong>' +
      '<span style="color:var(--text-dim)">' + ph.desc + '</span>';
  }

  function renderLog(frame) {
    var rows = [];
    for (var i = Math.min(player.idx, player.frames.length - 1); i >= 0 && rows.length < 12; i--) {
      var f = player.frames[i];
      rows.push('<div class="ev-row' + (f.round === frame.round ? ' cur' : '') + '">' +
        '<span class="ev-t">第 ' + f.round + ' 轮</span>' +
        '<span class="ev-c">' + f.note + '</span></div>');
    }
    el.log.innerHTML = rows.join('');
  }

  function renderStatsNow(frame) {
    el.nowCwnd.textContent = frame.cwnd;
    el.nowSs.textContent = frame.ssthresh;
    el.nowRwnd.textContent = frame.rwnd;
    el.nowEff.textContent = frame.effWin;
  }

  function render(frame, idx, total) {
    if (!frame) return;
    drawChart(frame);
    drawWinBar(frame);
    renderPhase(frame);
    renderLog(frame);
    renderStatsNow(frame);
    el.progress.textContent = (frame.round) + ' / ' + (player.frames.length - 1);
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
      scenario: q('cgScenario'), ssthresh: q('cgSsthresh'), rounds: q('cgRounds'),
      rwnd: q('cgRwnd'), shrink: q('cgShrink'),
      speed: q('cgSpeedRange'), speedVal: q('cgSpeedVal'),
      run: q('cgRun'), step: q('cgStep'), reset: q('cgReset'),
      canvas: q('cgCanvas'), winCanvas: q('cgWinCanvas'),
      hint: q('cgHint'), progress: q('cgProgress'), log: q('cgLog'),
      phaseBox: q('cgPhaseBox'),
      nowCwnd: q('cgNowCwnd'), nowSs: q('cgNowSs'), nowRwnd: q('cgNowRwnd'), nowEff: q('cgNowEff'),
      stMax: q('cgStMax'), stTimeout: q('cgStTimeout'), stFast: q('cgStFast'), stFinal: q('cgStFinal')
    };
    if (!el.scenario) return false;

    player = new root.NetPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    [el.scenario, el.ssthresh, el.rounds, el.rwnd].forEach(function (node) {
      node.addEventListener('change', rebuild);
    });
    el.shrink.addEventListener('change', rebuild);
    el.speed.addEventListener('input', function () { el.speedVal.textContent = el.speed.value + '%'; });
    el.run.addEventListener('click', function () {
      if (player.atEnd()) player.load(out.frames);
      player.toggle();
    });
    el.step.addEventListener('click', function () { player.stop(); player.step(); });
    el.reset.addEventListener('click', function () { player.stop(); player.load(out.frames); });
    window.addEventListener('resize', onShow);

    rebuild();
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.NetPages = root.NetPages || {};
  root.NetPages.congestion = { init: init, onShow: onShow, SCENARIOS: SCENARIOS };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 页面控制器：CSMA/CD 与二进制指数退避
 * ============================================================================
 * 主视图是一张「时隙格图」：
 *   最上面一行是共享信道（空闲 / 被占用 / 冲突），
 *   下面每个站点一行，逐时隙标出它处于什么状态（监听、退避 k=?、发送、完成、放弃）。
 * 右侧另配一张退避窗口柱状图，直观展示 2^n 的指数膨胀与 1024 的封顶。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.NetUtil;
  var C = U.COLOR;
  var X = root.CsmaCd;

  var el = {};
  var player = null;
  var out = null;

  function q(id) { return document.getElementById(id); }

  function readCfg() {
    var n = Number(el.count.value) || 2;
    var staggered = el.preset.value === 'staggered';
    var stations = [];
    for (var i = 0; i < n; i++) {
      stations.push({
        id: String.fromCharCode(65 + i),
        readyAt: staggered ? i * 8 : 0
      });
    }
    var mode = el.backoff.value;
    var cfg = { stations: stations, frameSlots: 3, seed: Number(el.seed.value) || 7 };
    if (mode === 'zero') {
      cfg.backoffScript = new Array(240).fill(0);
    } else if (mode === 'script') {
      cfg.backoffScript = (el.script.value || '')
        .split(/[\s,，]+/).filter(function (s) { return s !== ''; })
        .map(function (s) { return Number(s) || 0; });
    }
    return cfg;
  }

  function rebuild() {
    out = X.run(readCfg());
    player.load(out.frames);
    renderStats(out.result);
    renderLog(player.cur());
    syncModeUI();
  }

  function syncModeUI() {
    var m = el.backoff.value;
    el.scriptWrap.style.display = (m === 'script') ? 'block' : 'none';
    el.seedWrap.style.display = (m === 'rng') ? 'block' : 'none';
  }

  function renderStats(res) {
    el.stCollisions.textContent = res.totalCollisions;
    el.stDone.textContent = res.completions.length + ' / ' + (res.completions.length + res.dropped.length);
    el.stDrop.textContent = res.dropped.length ? res.dropped.join(',') : '无';
    el.stDrop.className = 'v ' + (res.dropped.length ? 'danger' : 'ok');
    el.stUtil.textContent = (res.utilization * 100).toFixed(1) + '%';
    el.stMax.textContent = res.maxCollisions;
  }

  /* ---------------------------------------------------------------
   * 时隙格图
   * --------------------------------------------------------------- */
  function stateStyle(s) {
    switch (s.state) {
      case 'transmitting': return { bg: C.brand, fg: '#fff', text: '发送中' };
      case 'done': return { bg: C.okSoft, fg: '#047857', text: '完成' };
      case 'dropped': return { bg: C.dangerSoft, fg: '#991b1b', text: '放弃' };
      case 'backoff': return { bg: C.warnSoft, fg: '#92400e', text: 'k=' + s.backoff };
      case 'waiting': return { bg: '#f3f4f6', fg: C.dim, text: '等待' };
      default: return { bg: '#fbfcfe', fg: C.mute, text: '' };
    }
  }

  function drawGrid(frame) {
    var cv = el.canvas;
    var totalT = player.frames[player.frames.length - 1].t || 1;
    var n = frame.stations.length;
    var rowH = 30, headH = 30;
    var H = 52 + headH + n * rowH + 40;
    var p = U.prepare(cv, H);
    var ctx = p.ctx, W = p.W;

    var padL = 60, padR = 16;
    var plotW = W - padL - padR;
    var colW = plotW / Math.max(1, totalT);
    var top = 48;

    var xOf = function (t) { return padL + (t - 1) * colW; };

    /* 列底纹 + 当前时隙高亮 */
    for (var t = 1; t <= totalT; t++) {
      if (t % 2 === 1) {
        ctx.fillStyle = 'rgba(241,245,249,.55)';
        ctx.fillRect(xOf(t), top, colW, headH + n * rowH);
      }
    }
    if (frame.t >= 1) {
      ctx.fillStyle = 'rgba(79,110,247,.13)';
      ctx.fillRect(xOf(frame.t), top, Math.max(colW, 2), headH + n * rowH);
    }

    /* 时隙号 */
    var step = colW >= 26 ? 1 : (colW >= 14 ? 2 : 5);
    for (var t2 = 1; t2 <= totalT; t2 += step) {
      U.text(ctx, t2, xOf(t2) + colW / 2, top - 10,
        { size: 9.5, color: C.mute, mono: true, align: 'center' });
    }
    U.text(ctx, '时隙', padL - 10, top - 10, { size: 10, color: C.mute, align: 'right' });

    /* 信道行 */
    var chY = top;
    U.text(ctx, '信道', padL - 10, chY + headH / 2, { size: 11, color: C.dim, align: 'right', weight: '600' });
    for (var t3 = 1; t3 <= totalT; t3++) {
      var f = player.frames[t3];
      if (!f) continue;
      var bg = f.channel === 'collision' ? C.danger : (f.channel === 'busy' ? '#bfdbfe' : '#f8fafc');
      var fg = f.channel === 'collision' ? '#fff' : C.dim;
      ctx.save();
      ctx.fillStyle = bg;
      ctx.fillRect(xOf(t3) + 0.5, chY + 2, colW - 1, headH - 6);
      ctx.restore();
      if (colW >= 24) {
        U.textIn(ctx, f.channel === 'collision' ? '冲突' : (f.channel === 'busy' ? '占用' : '空闲'),
          xOf(t3) + 0.5, chY + 2, colW - 1, { size: 9, color: fg });
      }
    }

    /* 站点行 */
    frame.stations.forEach(function (s, si) {
      var y = top + headH + si * rowH;
      U.text(ctx, s.id + ' 站', padL - 10, y + rowH / 2,
        { size: 11.5, color: C.text, align: 'right', weight: '700', mono: true });
      if (s.collisions) {
        U.text(ctx, '冲突 ' + s.collisions + ' 次', padL - 10, y + rowH / 2 + 12,
          { size: 9, color: C.danger, align: 'right' });
      }
      for (var tt = 1; tt <= totalT; tt++) {
        var fr = player.frames[tt];
        if (!fr) continue;
        var st = fr.stations[si];
        var sty = stateStyle(st);
        ctx.save();
        ctx.fillStyle = sty.bg;
        ctx.fillRect(xOf(tt) + 0.5, y + 2, colW - 1, rowH - 6);
        ctx.restore();
        if (colW >= 22 && sty.text) {
          U.textIn(ctx, sty.text, xOf(tt) + 0.5, y + 2, colW - 1, { size: 9, color: sty.fg });
        }
      }
    });

    /* 图例 */
    var ly = top + headH + n * rowH + 20;
    var lx = padL;
    [['发送中', C.brand], ['退避(k)', C.warnSoft], ['完成', C.okSoft],
     ['放弃', C.dangerSoft], ['信道冲突', C.danger]].forEach(function (it, i) {
      ctx.save();
      ctx.fillStyle = it[1];
      ctx.fillRect(lx, ly - 6, 12, 12);
      ctx.strokeStyle = C.border2;
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly - 6, 12, 12);
      ctx.restore();
      U.text(ctx, it[0], lx + 16, ly, { size: 10, color: C.dim });
      lx += 16 + ctx.measureText(it[0]).width + 18;
    });

    el.hint.textContent = '时隙 ' + frame.t + ' / ' + totalT + '　' + frame.note;
  }

  /* ---------------------------------------------------------------
   * 退避窗口柱状图：2^n 的膨胀与封顶
   * --------------------------------------------------------------- */
  function drawWindowChart(frame) {
    var cv = el.winCanvas;
    var H = 168;
    var p = U.prepare(cv, H);
    var ctx = p.ctx, W = p.W;

    var padL = 34, padR = 14, padT = 22, padB = 30;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var N = 16;
    var maxLog = X.MAX_BACKOFF_EXP;   /* log2(1024) = 10 */

    var bw = plotW / N;

    U.line(ctx, padL, padT + plotH, padL + plotW, padT + plotH, C.border2, 1);
    U.text(ctx, '窗口上限 2^n（n 为连续冲突次数）', padL, 10, { size: 10, color: C.dim });

    for (var n = 1; n <= N; n++) {
      var win = X.backoffWindow(n);
      var lg = Math.min(n, maxLog);
      var h = (lg / maxLog) * plotH;
      var x = padL + (n - 1) * bw;
      var capped = n > maxLog;
      var cur = (frame.maxCollisions === n);
      ctx.save();
      ctx.fillStyle = cur ? C.danger : (capped ? '#c7d2fe' : C.brand);
      U.roundRect(ctx, x + bw * 0.16, padT + plotH - h, bw * 0.68, h, 3);
      ctx.fill();
      ctx.restore();
      U.text(ctx, n, x + bw / 2, padT + plotH + 12, { size: 9, color: C.mute, align: 'center', mono: true });
      if (bw >= 20) {
        U.text(ctx, String(win - 1), x + bw / 2, padT + plotH - h - 8,
          { size: 8.5, color: capped ? C.purple : C.brandDark, align: 'center', mono: true });
      }
    }
    U.text(ctx, '冲突次数 n', padL + plotW / 2, H - 8, { size: 10, color: C.dim, align: 'center' });

    ctx.save();
    ctx.strokeStyle = C.purple;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(padL + maxLog * bw, padT);
    ctx.lineTo(padL + maxLog * bw, padT + plotH);
    ctx.stroke();
    ctx.restore();
    if (bw >= 12) {
      U.text(ctx, 'n=10 起封顶在 1023', padL + maxLog * bw + 5, padT + 8,
        { size: 9.5, color: C.purple });
    }
  }

  function renderLog(frame) {
    var rows = [];
    for (var i = player.idx; i >= 0 && rows.length < 14; i--) {
      var f = player.frames[i];
      f.events.forEach(function (e) {
        rows.push('<div class="ev-row' + (f.t === frame.t ? ' cur' : '') + '">' +
          '<span class="ev-t">t=' + f.t + '</span><span class="ev-c">' + e + '</span></div>');
      });
    }
    el.log.innerHTML = rows.length ? rows.join('') :
      '<div class="ev-row"><span class="ev-c" style="color:var(--text-mute)">尚未开始</span></div>';
  }

  function render(frame, idx, total) {
    if (!frame) return;
    drawGrid(frame);
    drawWindowChart(frame);
    renderLog(frame);
    el.progress.textContent = frame.t + ' / ' + player.frames[player.frames.length - 1].t;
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
      count: q('csmaCount'), countVal: q('csmaCountVal'),
      preset: q('csmaPreset'), backoff: q('csmaBackoff'),
      script: q('csmaScript'), scriptWrap: q('csmaScriptWrap'),
      seed: q('csmaSeed'), seedWrap: q('csmaSeedWrap'),
      speed: q('csmaSpeedRange'), speedVal: q('csmaSpeedVal'),
      run: q('csmaRun'), step: q('csmaStep'), reset: q('csmaReset'),
      canvas: q('csmaCanvas'), winCanvas: q('csmaWinCanvas'),
      hint: q('csmaHint'), progress: q('csmaProgress'), log: q('csmaLog'),
      stCollisions: q('csmaStCollisions'), stDone: q('csmaStDone'), stDrop: q('csmaStDrop'),
      stUtil: q('csmaStUtil'), stMax: q('csmaStMax')
    };
    if (!el.count) return false;

    player = new root.NetPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.count.addEventListener('input', function () {
      el.countVal.textContent = el.count.value;
      rebuild();
    });
    [el.preset, el.backoff, el.seed].forEach(function (node) { node.addEventListener('change', rebuild); });
    el.script.addEventListener('change', rebuild);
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
    el.countVal.textContent = el.count.value;
    return true;
  }

  root.NetPages = root.NetPages || {};
  root.NetPages.csma = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

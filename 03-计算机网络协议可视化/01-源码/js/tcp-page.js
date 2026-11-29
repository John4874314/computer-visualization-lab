/**
 * ============================================================================
 * 页面控制器：TCP 连接管理（三次握手 / 四次挥手）
 * ============================================================================
 * 时序图：左侧客户端生命线，右侧服务器生命线，时间自上而下；
 * 每个报文段画一根箭头，箭头上标注 flags 与 seq/ack；
 * 生命线两侧贴出状态变更的标签，形成完整的状态机迁移轨迹。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.NetUtil;
  var C = U.COLOR;
  var T = root.TcpConnection;

  var el = {};
  var player = null;
  var out = null;
  var stateHistory = [];

  function q(id) { return document.getElementById(id); }

  function readCfg() {
    var phase = el.phase.value;
    var drop = Number(el.drop.value) || 0;
    return {
      phase: phase,
      drop: drop,
      timeout: 3,
      msl: 2,
      clientIsn: 100,
      serverIsn: 300
    };
  }

  function rebuild() {
    var cfg = readCfg();
    out = T.run(cfg);

    /* 状态变更历史：只在状态真的变化时记一笔 */
    stateHistory = [];
    var pc = null, ps = null;
    out.frames.forEach(function (f) {
      if (f.cState !== pc || f.sState !== ps) {
        stateHistory.push({ t: f.t, c: f.cState, s: f.sState });
        pc = f.cState; ps = f.sState;
      }
    });

    player.load(out.frames);
    renderStats(out.result);
    renderStatePath(out.result);
    renderSegments(out.result);
    syncDropUI();
  }

  /* 丢包选项只在前 3 个报文段（握手阶段）里有意义，挥手阶段单独放开 */
  function syncDropUI() {
    var phase = el.phase.value;
    el.dropNote.style.display = (phase === 'teardown') ? 'none' : 'block';
  }

  function renderStats(res) {
    el.stMessages.textContent = res.messages;
    el.stRetrans.textContent = res.retransmissions;
    el.stTicks.textContent = res.ticks;
    el.stLost.textContent = res.lost;
    el.stState.textContent = res.cState + ' / ' + res.sState;
    el.stState.className = 'v small ' + (res.complete ? 'ok' : 'warn');
  }

  /* 状态机迁移路径（客户端 / 服务器两列） */
  function renderStatePath(res) {
    var cIdx = T.CLIENT_STATES.indexOf(res.cState);
    var sIdx = T.SERVER_STATES.indexOf(res.sState);

    el.clientPath.innerHTML = T.CLIENT_STATES.map(function (s, i) {
      var cls = 'st-chip';
      if (s === res.cState) cls += ' cur';
      else if (i < cIdx) cls += ' passed';
      return '<span class="' + cls + '">' + s + '</span>';
    }).join('<span class="st-sep">›</span>');

    el.serverPath.innerHTML = T.SERVER_STATES.map(function (s, i) {
      var cls = 'st-chip';
      if (s === res.sState) cls += ' cur';
      else if (i < sIdx) cls += ' passed';
      return '<span class="' + cls + '">' + s + '</span>';
    }).join('<span class="st-sep">›</span>');
  }

  function renderSegments(res) {
    var rows = res.timeline.map(function (m) {
      var flags = m.flags.join('+');
      var cls = 'seg-row';
      if (m.lost) cls += ' lost';
      else if (m.retrans) cls += ' retrans';
      var dir = m.from === 'C' ? '客户端 → 服务器' : '服务器 → 客户端';
      return '<div class="' + cls + '">' +
        '<span class="seg-no">#' + m.id + (m.retrans ? '↻' : '') + '</span>' +
        '<span class="seg-flags">' + flags + '</span>' +
        '<span class="seg-seq">seq=' + m.seq + (m.ack === null ? '' : ' ack=' + m.ack) + '</span>' +
        '<span class="seg-dir">' + dir + '</span>' +
        (m.lost ? '<span class="seg-bad">丢失</span>' : '') +
        '</div>';
    });
    el.segList.innerHTML = rows.join('');
  }

  /* ---------------------------------------------------------------
   * 时序图
   * --------------------------------------------------------------- */
  function drawDiagram(frame) {
    var cv = el.canvas;
    var totalT = player.frames[player.frames.length - 1].t;
    var cellH = U.clamp(Math.floor(420 / Math.max(1, totalT)), 12, 30);
    var H = 64 + totalT * cellH + 22;
    var p = U.prepare(cv, H);
    var ctx = p.ctx, W = p.W;

    var leftX = 96, rightX = W - 96;
    var top = 58;
    var y = function (t) { return top + t * cellH; };
    var curT = frame.t;

    /* 当前时刻高亮 */
    ctx.fillStyle = 'rgba(79,110,247,.07)';
    ctx.fillRect(0, y(curT) - cellH * 0.5, W, Math.max(cellH, 3));

    /* 时间刻度 */
    for (var t = 0; t <= totalT; t++) {
      var yy = y(t);
      U.line(ctx, leftX - 18, yy, rightX + 18, yy, '#f1f5f9', 1);
      if (t % (cellH < 15 ? 5 : 2) === 0) {
        U.text(ctx, 't=' + t, leftX - 24, yy, { size: 9.5, color: C.mute, mono: true, align: 'right' });
      }
    }

    /* 生命线 */
    U.line(ctx, leftX, y(0), leftX, y(totalT), C.border2, 2, [6, 4]);
    U.line(ctx, rightX, y(0), rightX, y(totalT), C.border2, 2, [6, 4]);

    function head(x, label, color) {
      ctx.save();
      ctx.fillStyle = color;
      U.roundRect(ctx, x - 52, 14, 104, 30, 9);
      ctx.fill();
      ctx.restore();
      U.text(ctx, label, x, 29, { size: 12.5, color: '#fff', weight: '700', align: 'center' });
    }
    head(leftX, '客户端 Client', C.brand);
    head(rightX, '服务器 Server', C.teal);

    /* 报文段箭头 */
    var last = player.frames[player.frames.length - 1];
    last.timeline.forEach(function (m) {
      if (m.sentTick > curT) return;
      var isC = m.from === 'C';
      var x1 = isC ? leftX : rightX;
      var x2 = isC ? rightX : leftX;
      var y1 = y(m.sentTick);
      var y2 = y(m.recvTick === null ? Math.min(m.sentTick + 2, totalT) : m.recvTick);
      var hasSyn = m.flags.indexOf('SYN') >= 0;
      var hasFin = m.flags.indexOf('FIN') >= 0;
      var color = m.lost ? C.danger : (m.retrans ? C.warn : (hasSyn ? C.brand : (hasFin ? C.purple : C.ok)));

      if (m.lost) {
        var midX = (x1 + x2) / 2;
        var midY = (y1 + y2) / 2;
        U.arrow(ctx, x1, y1, midX + (isC ? -14 : 14), midY - 6, color, 1.6, true);
        U.cross(ctx, midX, midY, 6, color);
      } else {
        U.arrow(ctx, x1, y1, x2, y2, color, 1.8, m.retrans);
      }

      var label = m.flags.join('+');
      var sub = 'seq=' + m.seq + (m.ack === null ? '' : ' ack=' + m.ack);
      var lx = (x1 + x2) / 2;
      var ly = (y1 + y2) / 2;
      ctx.save();
      ctx.font = '600 10.5px ' + U.MONO;
      var wLab = Math.max(ctx.measureText(label).width, ctx.measureText(sub).width) + 14;
      ctx.fillStyle = 'rgba(255,255,255,.94)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      U.roundRect(ctx, lx - wLab / 2, ly - 19, wLab, 30, 6);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      U.text(ctx, label, lx, ly - 11, { size: 10.5, color: color, mono: true, align: 'center', weight: '600' });
      U.text(ctx, sub, lx, ly + 2, { size: 9, color: C.dim, mono: true, align: 'center' });
    });

    /* 状态标签：贴在生命线外侧，只在状态变化处出现 */
    var cShown = null, sShown = null;
    stateHistory.forEach(function (h) {
      if (h.t > curT) return;
      if (h.c !== cShown) {
        cShown = h.c;
        U.text(ctx, h.c, leftX - 26, y(h.t), { size: 9.5, color: C.brandDark, align: 'right', mono: true });
      }
      if (h.s !== sShown) {
        sShown = h.s;
        U.text(ctx, h.s, rightX + 26, y(h.t), { size: 9.5, color: '#0f766e', align: 'left', mono: true });
      }
    });

    el.hint.textContent = 't=' + curT + ' / ' + totalT + '　' + frame.note;
  }

  /* ---------------------------------------------------------------
   * 结论条：把当前阶段说明白
   * --------------------------------------------------------------- */
  function renderVerdict(frame) {
    var res = out.result;
    var box = el.verdict;
    if (frame.phase === 'idle') {
      box.className = 'verdict';
      box.style.background = '#f8fafc';
      box.style.borderColor = 'var(--border)';
      box.style.color = 'var(--text-dim)';
      box.innerHTML = '点击「开始」，逐步观察 TCP 报文的来回与状态迁移。';
      return;
    }
    if (frame.phase === 'closed') {
      box.className = 'verdict ok';
      box.style = '';
      box.innerHTML = '<strong>连接已彻底释放。</strong>客户端在 TIME_WAIT 状态等待 2MSL 之后才真正关闭 —— ' +
        '这段时间用来保证最后那个 ACK 有机会到达，同时让本次连接遗留的旧报文段在网络中自然消散，' +
        '避免它们被误当成新连接的报文。';
      return;
    }
    if (res.retransmissions > 0 && frame.phase === 'recv') {
      box.className = 'verdict warn';
      box.style = '';
      box.innerHTML = '<strong>注意这里发生了超时重传。</strong>' +
        '正因为有报文段丢失，才能看出为什么必须是三次握手：' +
        '如果只有两次，服务器无法确认客户端已经收到自己的 SYN+ACK。';
      return;
    }
    box.className = 'verdict ok';
    box.style = '';
    box.innerHTML = frame.note;
  }

  function render(frame, idx, total) {
    if (!frame) return;
    drawDiagram(frame);
    renderVerdict(frame);
    el.progress.textContent = (idx + 1) + ' / ' + total;
    el.segCur.textContent = frame.segmentNo ? ('#' + frame.segmentNo) : '—';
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
      phase: q('tcpPhase'), drop: q('tcpDrop'), dropNote: q('tcpDropNote'),
      speed: q('tcpSpeedRange'), speedVal: q('tcpSpeedVal'),
      run: q('tcpRun'), step: q('tcpStep'), reset: q('tcpReset'),
      canvas: q('tcpCanvas'), hint: q('tcpHint'), progress: q('tcpProgress'),
      segCur: q('tcpSegCur'), segList: q('tcpSegList'), verdict: q('tcpVerdict'),
      clientPath: q('tcpClientPath'), serverPath: q('tcpServerPath'),
      stMessages: q('tcpStMessages'), stRetrans: q('tcpStRetrans'), stTicks: q('tcpStTicks'),
      stLost: q('tcpStLost'), stState: q('tcpStState')
    };
    if (!el.phase) return false;

    player = new root.NetPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.phase.addEventListener('change', rebuild);
    el.drop.addEventListener('change', rebuild);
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
  root.NetPages.tcp = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

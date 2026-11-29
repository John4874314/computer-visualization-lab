/**
 * ============================================================================
 * 页面控制器：可靠传输协议（停等 / GBN / SR）
 * ============================================================================
 * 主视图是一张「时序图」：
 *   左边竖线是发送方，右边竖线是接收方，时间自上而下流动；
 *   数据分组画成从发送方斜向右下的箭头，确认画成反向箭头。
 *   丢失的分组画成红色虚线加一个叉，重传的分组用橙色区分。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.NetUtil;
  var C = U.COLOR;
  var R = root.ReliableProtocols;

  var el = {};
  var player = null;
  var out = null;          /* 当前这次的模拟结果 */
  var deliveryTicks = {};  /* 序号 -> 交付给上层的时刻 */

  function q(id) { return document.getElementById(id); }

  /* ---------------------------------------------------------------
   * 读取界面参数
   * --------------------------------------------------------------- */
  function readCfg() {
    var d = Number(el.dropData.value) || 0;
    var a = Number(el.dropAck.value) || 0;
    return {
      protocol: el.proto.value,
      n: Math.max(2, Math.min(12, Number(el.n.value) || 6)),
      windowSize: Number(el.win.value) || 3,
      lossData: d > 0 ? [d] : [],
      lossAck: a > 0 ? [a] : []
    };
  }

  /* ---------------------------------------------------------------
   * 重新跑一次模拟
   * --------------------------------------------------------------- */
  function rebuild() {
    var cfg = readCfg();
    out = R.run(cfg);

    /* 交付时刻：扫描每一帧，找出这一帧新交付的序号 */
    deliveryTicks = {};
    out.frames.forEach(function (f) {
      f.delivered.forEach(function (s) {
        if (deliveryTicks[s] === undefined) deliveryTicks[s] = f.t;
      });
    });

    player.load(out.frames);
    syncProtoUI();
    renderStats(out.result);
    renderCompare();
  }

  function syncProtoUI() {
    var id = el.proto.value;
    var meta = R.registry.filter(function (m) { return m.id === id; })[0];
    var desc = el.desc;
    desc.innerHTML = '<strong>' + meta.name + '</strong><br>' +
      meta.desc.replace(/\n/g, '<br>') +
      '<br><span style="color:var(--text-mute)">窗口大小 ' +
      (id === 'sw' ? '固定为 1' : '可调，当前 ' + el.win.value) + '</span>';

    if (id === 'sw') {
      el.win.disabled = true;
      el.winVal.textContent = '1';
      el.win.parentNode.style.opacity = '.5';
    } else {
      el.win.disabled = false;
      el.winVal.textContent = el.win.value;
      el.win.parentNode.style.opacity = '1';
    }
    el.srNote.style.display = (id === 'sr') ? 'block' : 'none';
  }

  /* ---------------------------------------------------------------
   * 时序图绘制
   * --------------------------------------------------------------- */
  function calcGeom(totalT) {
    var cellH = U.clamp(Math.floor(430 / Math.max(1, totalT)), 11, 30);
    return { cellH: cellH, H: 60 + totalT * cellH + 20 };
  }

  function drawDiagram(frame, idx, total) {
    var cv = el.canvas;
    var totalT = player.frames[player.frames.length - 1].t;
    var g = calcGeom(totalT);
    var p = U.prepare(cv, g.H);
    var ctx = p.ctx, W = p.W, H = p.H;

    /* 布局：最左侧留给序号列，再往右才是发送方生命线。
       两者必须留够间距，否则时间刻度会压在序号格上。 */
    var SEQ_X = 10, SEQ_W = 22;
    var padL = 118, padR = 92;
    var sendX = padL, recvX = W - padR;
    var top = 64;
    var cellH = g.cellH;
    var y = function (t) { return top + t * cellH; };

    /* ---- 背景：当前时刻高亮带 ---- */
    var curT = frame.t;
    ctx.fillStyle = 'rgba(79,110,247,.07)';
    ctx.fillRect(0, y(curT) - cellH * 0.5, W, Math.max(cellH, 3));

    /* ---- 时间刻度（右对齐贴住发送方生命线左侧） ---- */
    for (var t = 0; t <= totalT; t++) {
      var yy = y(t);
      if (t % (cellH < 16 ? 5 : 3) === 0) {
        U.line(ctx, sendX - 12, yy, recvX + 12, yy, '#f1f5f9', 1);
        U.text(ctx, 't=' + t, sendX - 16, yy, { size: 10, color: C.mute, mono: true, align: 'right' });
      }
    }

    /* ---- 两条生命线 ---- */
    var yEnd = y(totalT);
    U.line(ctx, sendX, y(0), sendX, yEnd, C.border2, 2, [6, 4]);
    U.line(ctx, recvX, y(0), recvX, yEnd, C.border2, 2, [6, 4]);

    /* ---- 端点标题 ---- */
    function head(x, label, sub, color) {
      ctx.save();
      ctx.fillStyle = color;
      U.roundRect(ctx, x - 44, 16, 88, 30, 8);
      ctx.fill();
      ctx.restore();
      U.text(ctx, label, x, 26, { size: 12.5, color: '#fff', weight: '700', align: 'center' });
      U.text(ctx, sub, x, 39, { size: 9.5, color: 'rgba(255,255,255,.82)', align: 'center', mono: true });
    }
    head(sendX, '发送方', '窗口 ' + (frame.proto === 'sw' ? 1 : frame.windowSize), C.brand);
    head(recvX, '接收方', frame.proto === 'sr' ? '带缓存' : '不缓存', C.teal);

    /* ---- 同一时刻会发出多个分组（GBN 一次发满窗口），
           如果都画在同一条线上会完全重叠，必须按组内次序横向错开 ---- */
    var last = player.frames[player.frames.length - 1];
    function spread(log) {
      var byTick = {};
      log.forEach(function (d) {
        if (!byTick[d.t]) byTick[d.t] = [];
        byTick[d.t].push(d);
      });
      var offset = new Map();
      Object.keys(byTick).forEach(function (k) {
        var grp = byTick[k];
        grp.forEach(function (d, i) {
          offset.set(d, (i - (grp.length - 1) / 2) * 13);
        });
      });
      return offset;
    }
    var dOff = spread(last.dataLog);
    var aOff = spread(last.ackLog);

    /* ---- 数据分组箭头 ---- */
    last.dataLog.forEach(function (d) {
      if (d.t > curT) return;
      var off = dOff.get(d) || 0;
      var x1 = sendX + off, x2 = recvX + off;
      var y1 = y(d.t), y2 = y(d.t + R.PROP);
      var isRetrans = d.kind === '重传';
      var color = d.lost ? C.danger : (isRetrans ? C.warn : C.brand);
      if (d.lost) {
        var midX = (x1 + x2) / 2;
        var midY = (y1 + y2) / 2;
        U.arrow(ctx, x1, y1, midX - 12, midY - 6, color, 1.6, true);
        U.cross(ctx, midX, midY, 6, color);
        U.text(ctx, '#' + d.seq, x1 + 9, (y1 + midY) / 2, { size: 10, color: color, mono: true });
      } else {
        U.arrow(ctx, x1, y1, x2, y2, color, 1.6, false);
        var ty = (y1 + y2) / 2 - 7;
        U.text(ctx, '#' + d.seq + (isRetrans ? '重' : ''), (x1 + x2) / 2, ty,
          { size: 10, color: color, mono: true, align: 'center' });
      }
    });

    /* ---- 确认箭头（从接收方斜向左上） ---- */
    last.ackLog.forEach(function (a) {
      if (a.t > curT) return;
      var off = aOff.get(a) || 0;
      var x1 = recvX + off, x2 = sendX + off;
      var y1 = y(a.t), y2 = y(a.t + R.PROP);
      var color = a.lost ? C.danger : C.ok;
      if (a.lost) {
        var midX = (x1 + x2) / 2;
        var midY = (y1 + y2) / 2;
        U.arrow(ctx, x1, y1, midX + 12, midY - 6, color, 1.4, true);
        U.cross(ctx, midX, midY, 5.5, color);
      } else {
        U.arrow(ctx, x1, y1, x2, y2, color, 1.4, false);
        U.text(ctx, 'ACK' + a.ack, (x1 + x2) / 2, (y1 + y2) / 2 + 7,
          { size: 9.5, color: color, mono: true, align: 'center' });
      }
    });

    /* ---- 接收方交付上层的时刻（绿点） ---- */
    Object.keys(deliveryTicks).forEach(function (s) {
      var dt = deliveryTicks[s];
      if (dt > curT) return;
      ctx.save();
      ctx.fillStyle = C.ok;
      ctx.beginPath();
      ctx.arc(recvX + 17, y(dt), 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    /* ---- 序号列（发送窗口状态） ---- */
    U.text(ctx, '序号', SEQ_X, 34, { size: 10, color: C.mute });
    for (var si = 0; si < frame.n; si++) {
      var by = top + si * Math.min(cellH, 18) + 6;
      var isAcked = frame.acked[si];
      var inWin = si >= frame.base && si < frame.base + frame.windowSize;
      var isUnsent = !isAcked && si >= frame.nextSeq;
      var bg = isAcked ? C.okSoft : (isUnsent ? '#f1f5f9' : (inWin ? C.brandSoft : '#f8fafc'));
      var bd = isAcked ? C.ok : (isUnsent ? C.border : C.brand);
      ctx.save();
      ctx.fillStyle = bg;
      ctx.strokeStyle = bd;
      ctx.lineWidth = inWin ? 1.6 : 1;
      U.roundRect(ctx, SEQ_X, by, SEQ_W, 15, 4);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      U.textIn(ctx, si, SEQ_X, by, SEQ_W, { size: 9.5, color: isAcked ? '#047857' : C.dim, mono: true });
    }

    /* ---- 底部图例 ---- */
    var ly = H - 12;
    var lx = sendX - 12;
    [
      { c: C.brand, t: '首发数据' },
      { c: C.warn, t: '重传数据' },
      { c: C.ok, t: '确认 ACK' },
      { c: C.danger, t: '信道丢失' }
    ].forEach(function (it) {
      U.line(ctx, lx, ly, lx + 14, ly, it.c, 2.4);
      U.text(ctx, it.t, lx + 19, ly, { size: 10, color: C.dim });
      lx += 19 + ctx.measureText(it.t).width + 18;
    });
    ctx.save();
    ctx.fillStyle = C.ok;
    ctx.beginPath();
    ctx.arc(lx + 7, ly, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    U.text(ctx, '交付上层', lx + 15, ly, { size: 10, color: C.dim });

    el.hint.textContent = 't=' + curT + ' / ' + totalT + '　' + frame.note;
  }

  /* ---------------------------------------------------------------
   * 右侧：统计与日志
   * --------------------------------------------------------------- */
  function renderStats(res) {
    el.stData.textContent = res.dataTransmissions;
    el.stRetrans.textContent = res.retransmissions;
    el.stTicks.textContent = res.ticks;
    el.stDeliver.textContent = res.delivered.length + ' / ' + res.n;
    el.stDeliver.className = 'v ' + (res.complete ? 'ok' : 'danger');
    el.stLost.textContent = res.lostData + ' / ' + res.lostAck;
  }

  function renderWindow(frame) {
    var html = '';
    for (var s = 0; s < frame.n; s++) {
      var cls = 'seq-cell';
      if (frame.acked[s]) cls += ' acked';
      else if (s >= frame.nextSeq) cls += ' unsent';
      else cls += ' inflight';
      if (s >= frame.base && s < frame.base + frame.windowSize) cls += ' inwin';
      html += '<span class="' + cls + '" title="序号 ' + s + '">' + s + '</span>';
    }
    el.winBox.innerHTML = html;

    var buf = frame.recvBuffer.length
      ? frame.recvBuffer.slice().sort(function (a, b) { return a - b; }).join(', ')
      : '（空）';
    el.recvBuf.textContent = frame.proto === 'sr'
      ? '缓存中乱序分组：' + buf
      : '接收方不设缓存，乱序分组直接丢弃';
    el.recvExp.textContent = frame.recvExpected;
  }

  function renderLog(frame) {
    var log = [];
    frame.events.forEach(function (e) { log.push(e); });
    var html = '<div class="ev-row cur"><span class="ev-t">t=' + frame.t + '</span>' +
      '<span class="ev-c">' + (log.length ? log.join('　·　') : frame.note) + '</span></div>';

    /* 往前补若干条历史，形成可滚动的过程记录 */
    var back = [];
    for (var i = player.idx - 1; i >= 0 && back.length < 14; i--) {
      var f = player.frames[i];
      f.events.forEach(function (e) {
        back.push('<div class="ev-row"><span class="ev-t">t=' + f.t + '</span>' +
          '<span class="ev-c">' + e + '</span></div>');
      });
    }
    el.log.innerHTML = html + back.reverse().join('');
  }

  function renderCompare() {
    var cfg = readCfg();
    var rows = R.compare({ n: cfg.n, lossData: cfg.lossData, lossAck: cfg.lossAck });
    var max = Math.max.apply(null, rows.map(function (r) { return r.transmissions; })) || 1;
    var colors = { sw: C.danger, gbn: C.warn, sr: C.ok };
    el.compare.innerHTML = rows.map(function (r) {
      var pct = Math.round(r.transmissions / max * 100);
      return '<div class="cmp-row">' +
        '<span class="name">' + r.name.replace(/ .*/, '') + '</span>' +
        '<span class="cmp-track"><span class="cmp-fill" style="width:' + pct +
        '%;background:' + colors[r.id] + '"></span></span>' +
        '<span class="num">' + r.transmissions + ' 次</span></div>';
    }).join('') +
      '<div style="font-size:11.5px;color:var(--text-mute);line-height:1.6;margin-top:8px">' +
      '同一组丢包设置下的数据发送总次数。次数越少，说明重传浪费的带宽越少 —— ' +
      '这也是 SR 比 GBN 复杂的代价换来的收益。</div>';
  }

  /* ---------------------------------------------------------------
   * 渲染总入口
   * --------------------------------------------------------------- */
  function render(frame, idx, total) {
    if (!frame) return;
    drawDiagram(frame, idx, total);
    renderWindow(frame);
    renderLog(frame);
    el.progress.textContent = (idx + 1) + ' / ' + total;
  }

  function syncButtons() {
    var playing = player.isPlaying();
    el.run.textContent = playing ? '暂停' : (player.atEnd() ? '重播' : '开始');
    el.step.disabled = player.atEnd() && !playing;
  }

  /* ---------------------------------------------------------------
   * 初始化
   * --------------------------------------------------------------- */
  function onShow() {
    if (!el.canvas) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  function init() {
    el = {
      proto: q('relProto'), desc: q('relDesc'), n: q('relN'),
      win: q('relWin'), winVal: q('relWinVal'),
      dropData: q('relDropData'), dropAck: q('relDropAck'),
      speed: q('relSpeedRange'), speedVal: q('relSpeedVal'),
      run: q('relRun'), step: q('relStep'), reset: q('relReset'),
      canvas: q('relCanvas'), hint: q('relHint'), progress: q('relProgress'),
      winBox: q('relWindow'), recvBuf: q('relRecvBuf'), recvExp: q('relRecvExp'),
      log: q('relLog'), compare: q('relCompare'),
      stData: q('relStData'), stRetrans: q('relStRetrans'), stTicks: q('relStTicks'),
      stDeliver: q('relStDeliver'), stLost: q('relStLost'),
      srNote: q('relSrNote')
    };
    if (!el.proto) return false;

    player = new root.NetPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.proto.addEventListener('change', function () { rebuild(); player.cur() && onShow(); });
    el.n.addEventListener('change', rebuild);
    el.win.addEventListener('input', function () { el.winVal.textContent = el.win.value; syncProtoUI(); });
    el.win.addEventListener('change', rebuild);
    el.dropData.addEventListener('change', rebuild);
    el.dropAck.addEventListener('change', rebuild);

    el.speed.addEventListener('input', function () { el.speedVal.textContent = el.speed.value + '%'; });

    el.run.addEventListener('click', function () {
      if (player.atEnd()) { player.load(out.frames); }
      player.toggle();
    });
    el.step.addEventListener('click', function () { player.stop(); player.step(); });
    el.reset.addEventListener('click', function () { player.stop(); player.load(out.frames); });

    window.addEventListener('resize', function () { onShow(); });

    rebuild();
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.NetPages = root.NetPages || {};
  root.NetPages.reliable = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

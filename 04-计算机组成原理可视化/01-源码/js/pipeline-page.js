/**
 * ============================================================================
 * 页面控制器：指令流水线（MIPS 五段流水线 + 数据冒险 / 控制冒险）
 * ============================================================================
 * 主视图是一张「时空图」：
 *   每一行是一条指令，每一列是一个时钟周期，格子里的字母就是该指令在该周期
 *   处于哪个流水段。这样停顿（气泡）会直接表现为格子之间出现空档，
 *   控制冒险的冲刷会表现为整行只有 IF、ID 两格就断掉。
 *
 * 时空图的占格规则（与引擎的 timeline 字段对应）：
 *   IF   占 1 格，起点 = timeline.IF
 *   ID   占 1 + idSpan 格，起点 = timeline.ID（停顿会把这一行拉长）
 *   EX / MEM / WB  各占 1 格
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var P = root.PipelineEngine;

  /* 五个流水段的配色 —— 全文一致，图例、格子、寄存器面板都用这一份 */
  var STAGE_STYLE = {
    IF:  { color: C.brand,  name: '取指' },
    ID:  { color: C.purple, name: '译码' },
    EX:  { color: C.warn,   name: '执行' },
    MEM: { color: C.cyan,   name: '访存' },
    WB:  { color: C.ok,     name: '写回' }
  };

  var el = {};
  var player = null;
  var out = null;

  function q(id) { return document.getElementById(id); }

  function readCfg() {
    return { preset: el.preset.value, forwarding: el.fwd.checked };
  }

  /* ---------------------------------------------------------------
   * 重新跑一次模拟
   * --------------------------------------------------------------- */
  function rebuild() {
    var cfg = readCfg();
    out = P.run(cfg.preset, { forwarding: cfg.forwarding });
    player.load(out.frames);
    syncDesc();
    renderStats(out.result);
    renderCompare();
  }

  function syncDesc() {
    var p = out.preset;
    el.desc.innerHTML = '<strong>' + p.name + '</strong><br>' + p.desc +
      '<br><span style="color:var(--text-mute)">共 ' + p.instructions.length +
      ' 条指令，' + (el.fwd.checked ? '已启用转发' : '未启用转发') + '</span>';
  }

  /* ---------------------------------------------------------------
   * 时空图
   * --------------------------------------------------------------- */
  /* 第 c 周期，第 i 条指令处于哪个段（null = 该周期在此行没有占用） */
  function stageAt(t, c) {
    if (t.IF === c) return 'IF';
    if (t.ID !== null && c >= t.ID && c < t.ID + 1 + (t.idSpan || 0)) return 'ID';
    if (t.EX === c) return 'EX';
    if (t.MEM === c) return 'MEM';
    if (t.WB === c) return 'WB';
    return null;
  }

  function drawTimeline(frame) {
    var last = player.frames[player.frames.length - 1];
    var total = last.cycle;                 /* 总周期数 */
    var tl = frame.timeline;
    var n = tl.length;
    var prog = (out.preset && out.preset.instructions) || [];

    var headH = 56, rowH = 27, footH = 34;
    var H = headH + n * rowH + footH;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    var leftW = Math.min(212, Math.max(126, Math.round(W * 0.23)));
    var padR = 8;
    /* 周期号从 1 开始数（第 1 拍就是第一条指令进 IF 的那一拍）。
       所以只画 1..total 共 total 列——早期版本画成 0..total，
       结果最左边多出一个永远是空的「第 0 拍」列。 */
    var colW = U.clamp((W - leftW - padR) / total, 16, 54);
    var xat = function (c) { return leftW + (c - 1) * colW; };
    var yat = function (i) { return headH + i * rowH; };
    var cur = frame.cycle;

    /* 判定「被跳转越过」：以最终帧为准——全程一次都没进过 IF、又不是被冲刷的，
       就是被分支跳过去的那条。这种行整行空白，必须写明，否则读者会以为漏画了。 */
    var lastTl = (last && last.timeline) || tl;
    var skipped = tl.map(function (t, i) {
      var f = lastTl[i];
      return !!(f && f.IF === null && !f.flushed);
    });
    /* 「被越过」这件事是在冲刷发生的那一拍才成立的，所以注记也等冲刷画完再出现，
       不要在开跑前就把后面会跳过谁剧透出来 */
    var skipAt = 0;
    tl.forEach(function (t) {
      if (!t.flushed) return;
      [t.IF, t.ID, t.EX, t.MEM, t.WB].forEach(function (v) {
        if (v !== null && v > skipAt) skipAt = v;
      });
    });
    if (skipAt) skipAt += 1;

    /* ---- 表头：周期刻度 ---- */
    U.text(ctx, '指令 ╲ 周期', 6, headH - 30, { size: 10.5, color: C.mute });
    var tickStep = colW < 20 ? 5 : (colW < 28 ? 2 : 1);
    for (var c = 1; c <= total + 1; c++) {
      U.line(ctx, xat(c), headH - 20, xat(c), headH + n * rowH, '#f1f5f9', 1);
      if (c <= total && c % tickStep === 0) {
        U.text(ctx, c, xat(c) + colW / 2, headH - 11,
          { size: 9.5, color: c === cur ? C.brand : C.mute, mono: true, align: 'center', weight: c === cur ? '700' : '' });
      }
    }

    /* ---- 当前周期高亮竖带 ---- */
    if (cur >= 1 && cur <= total) {
      ctx.save();
      ctx.fillStyle = 'rgba(79,110,247,.10)';
      ctx.fillRect(xat(cur), headH - 20, colW, n * rowH + 20);
      ctx.restore();
    }

    /* ---- 逐行画指令 ---- */
    tl.forEach(function (t, i) {
      var y = yat(i);
      var mid = y + rowH / 2;
      var gone = !!t.flushed;                 /* 被冲刷：整行淡出并划线 */

      U.line(ctx, 0, y + rowH, W, y + rowH, '#f1f5f9', 1);
      if (gone) {
        ctx.save();
        ctx.fillStyle = 'rgba(239,68,68,.05)';
        ctx.fillRect(0, y + 1, W, rowH - 2);
        ctx.restore();
      }

      /* 指令序号与汇编文本 */
      U.text(ctx, '#' + i, 6, mid, { size: 10, color: gone ? '#b6bec9' : C.mute, mono: true });
      var txt = prog[i] ? P.textOf(prog[i]) : '';
      U.text(ctx, txt, 26, mid, {
        size: 11, mono: true,
        /* 被冲刷的行仍然要能读清楚，只是用红色删除线标成作废 */
        color: gone ? '#94a3b8' : (t.WB !== null ? C.text : C.dim)
      });
      if (gone) {   /* 删除线表示这条指令白取了 */
        var tw = ctx.measureText(txt).width;
        U.line(ctx, 25, mid, 27 + tw + 4, mid, '#ef4444', 1.4);
      } else if (skipped[i] && cur >= skipAt) {
        /* 被跳转越过：一次都没进过流水线，右对齐注在格子区左侧 */
        U.text(ctx, '跳转越过 · 未取指', leftW - 6, mid, { size: 9.5, color: C.mute, align: 'right' });
      }
      if (t.WB !== null && !gone) {   /* 正常退休：右侧小绿点 */
        ctx.save();
        ctx.fillStyle = C.ok;
        ctx.beginPath();
        ctx.arc(W - 5, mid, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      /* 格子（只画已经发生过的周期，形成「逐格长出来」的效果） */
      for (var cc = 1; cc <= total && cc <= cur; cc++) {
        var st = stageAt(t, cc);
        if (!st) continue;
        var sty = STAGE_STYLE[st];
        var gx = xat(cc), gw = colW - 1.5;
        ctx.save();
        ctx.fillStyle = sty.color;
        if (gone) ctx.globalAlpha = 0.5;
        U.roundRect(ctx, gx + 1, y + 3.5, gw, rowH - 7, 4);
        ctx.fill();
        ctx.restore();
        if (gone) {   /* 冲刷掉的格子描一圈红虚线，一眼看出「这几拍白跑了」 */
          ctx.save();
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 2]);
          U.roundRect(ctx, gx + 1, y + 3.5, gw, rowH - 7, 4);
          ctx.stroke();
          ctx.restore();
        }
        if (colW >= 21) {
          ctx.save();
          if (gone) ctx.globalAlpha = 0.7;
          U.textIn(ctx, st, gx + 1, mid, gw, { size: 9.5, color: '#fff' });
          ctx.restore();
        }
      }
    });

    /* ---- 底部图例 ---- */
    var ly = headH + n * rowH + 17;
    var lx = 8;
    P.STAGES.forEach(function (s) {
      var sty = STAGE_STYLE[s];
      ctx.save();
      ctx.fillStyle = sty.color;
      U.roundRect(ctx, lx, ly - 6.5, 21, 13, 3);
      ctx.fill();
      ctx.restore();
      U.text(ctx, s, lx + 6.5, ly, { size: 9.5, color: '#fff', weight: '700', align: 'left' });
      var label = sty.name;
      U.text(ctx, label, lx + 25, ly, { size: 10, color: C.dim });
      lx += 25 + ctx.measureText(label).width + 14;
    });
    if (lx + 110 < W) {
      /* 和图里被冲刷的格子用同一种红虚线，读者才能对上号 */
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 20, ly);
      ctx.stroke();
      ctx.restore();
      U.text(ctx, '被冲刷的格子（白取了）', lx + 24, ly, { size: 10, color: C.dim });
      lx += 24 + ctx.measureText('被冲刷的格子（白取了）').width + 14;
    }
    if (lx + 150 < W) {
      U.line(ctx, lx + 2, ly, lx + 18, ly, '#cbd5e1', 1.4);
      U.text(ctx, '被跳转越过（整行没有格子）', lx + 24, ly, { size: 10, color: C.dim });
    }

    el.hint.textContent = cur > 0
      ? '第 ' + cur + ' / ' + total + ' 周期　' + (frame.note || '')
      : '尚未开始，点「开始」或「单步」推进　' + (frame.note || '');
  }

  /* ---------------------------------------------------------------
   * 流水段寄存器面板（当前周期各段在处理谁）
   * --------------------------------------------------------------- */
  function renderStages(frame) {
    var prog = (out.preset && out.preset.instructions) || [];
    el.stages.innerHTML = P.STAGES.map(function (s) {
      var idx = frame.stages ? frame.stages[s] : null;
      var sty = STAGE_STYLE[s];
      var isBubble = (idx === null || idx === undefined);
      var body = isBubble
        ? '<div class="ps-body dim">气泡</div>'
        : '<div class="ps-body"><span class="ps-idx">#' + idx + '</span>' +
          '<span class="ps-txt">' + (prog[idx] ? P.textOf(prog[idx]) : '') + '</span></div>';
      return '<div class="ps-cell' + (isBubble ? ' bubble' : '') + '">' +
        '<div class="ps-head" style="background:' + sty.color + '">' + s +
        '<span>' + sty.name + '</span></div>' + body + '</div>';
    }).join('');
  }

  /* ---------------------------------------------------------------
   * 寄存器堆 / 内存
   * --------------------------------------------------------------- */
  function renderRegs(frame) {
    var html = '<table class="tbl"><thead><tr>';
    for (var r = 0; r < 8; r++) html += '<th class="num">r' + r + '</th>';
    html += '</tr></thead><tbody><tr>';
    for (var r2 = 0; r2 < 8; r2++) {
      var v = frame.regs[r2];
      html += '<td class="num' + (v ? ' hot' : '') + '">' + v + '</td>';
    }
    html += '</tr></tbody></table>';
    el.regs.innerHTML = html;

    var keys = Object.keys(frame.mem);
    if (!keys.length) {
      el.mem.innerHTML = '<div class="empty-note">内存还没有被写过</div>';
      return;
    }
    el.mem.innerHTML = '<table class="tbl"><thead><tr><th>地址</th><th class="num">值</th></tr></thead><tbody>' +
      keys.map(function (k) {
        return '<tr><td>mem[' + k + ']</td><td class="num hot">' + frame.mem[k] + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  /* ---------------------------------------------------------------
   * 统计 / 对比 / 日志
   * --------------------------------------------------------------- */
  function renderStats(res) {
    el.stCycles.textContent = res.cycles;
    el.stExec.textContent = res.executed + ' / ' + res.instrs;
    el.stStall.textContent = res.stalls;
    el.stFlush.textContent = res.flushes;
    el.stCpi.textContent = res.cpi.toFixed(2);
    el.stIdeal.textContent = res.ideal;
    el.stOver.textContent = (res.overhead > 0 ? '+' : '') + res.overhead;
    el.stOver.className = 'v ' + (res.overhead > 0 ? 'warn' : 'ok');
  }

  function renderCompare() {
    var cmp = P.compare(out.preset);
    var max = Math.max(cmp.on.cycles, cmp.off.cycles) || 1;
    function row(label, res, color) {
      var pct = Math.round(res.cycles / max * 100);
      return '<div class="cmp-row"><span class="name">' + label + '</span>' +
        '<span class="cmp-track"><span class="cmp-fill" style="width:' + pct +
        '%;background:' + color + '"></span></span>' +
        '<span class="num">' + res.cycles + ' 拍</span></div>';
    }
    el.compare.innerHTML =
      row('启用转发', cmp.on, C.ok) +
      row('不启用', cmp.off, C.warn) +
      '<div style="font-size:11.5px;color:var(--text-mute);line-height:1.6;margin-top:9px">' +
      '同一段程序：启用转发 <strong>' + cmp.on.cycles + '</strong> 拍' +
      '（CPI ' + cmp.on.cpi.toFixed(2) + '），不启用 <strong>' + cmp.off.cycles + '</strong> 拍' +
      '（CPI ' + cmp.off.cpi.toFixed(2) + '），<strong>差了 ' + cmp.saved + ' 拍</strong>。' +
      '转发多加了一条数据通路，省下的就是这些空转周期。</div>';
  }

  function renderLog(frame) {
    var head = '<div class="ev-row cur"><span class="ev-t">第 ' + frame.cycle + ' 拍</span>' +
      '<span class="ev-c">' + (frame.events.length ? frame.events.join('　·　') : (frame.note || '—')) +
      '</span></div>';
    var back = [];
    for (var i = player.idx - 1; i >= 0 && back.length < 16; i--) {
      var f = player.frames[i];
      if (!f.events.length) continue;
      back.push('<div class="ev-row"><span class="ev-t">第 ' + f.cycle + ' 拍</span>' +
        '<span class="ev-c">' + f.events.join('　·　') + '</span></div>');
    }
    el.log.innerHTML = head + back.join('');
  }

  /* ---------------------------------------------------------------
   * 渲染总入口
   * --------------------------------------------------------------- */
  function render(frame, idx, total) {
    if (!frame) return;
    drawTimeline(frame);
    renderStages(frame);
    renderRegs(frame);
    renderLog(frame);
    el.progress.textContent = (idx + 1) + ' / ' + total;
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
      preset: q('plPreset'), desc: q('plDesc'), fwd: q('plFwd'),
      speed: q('plSpeedRange'), speedVal: q('plSpeedVal'),
      run: q('plRun'), step: q('plStep'), reset: q('plReset'),
      canvas: q('plCanvas'), hint: q('plHint'), progress: q('plProgress'),
      stages: q('plStages'), regs: q('plRegs'), mem: q('plMem'),
      compare: q('plCompare'), log: q('plLog'),
      stCycles: q('plStCycles'), stExec: q('plStExec'), stStall: q('plStStall'),
      stFlush: q('plStFlush'), stCpi: q('plStCpi'), stIdeal: q('plStIdeal'),
      stOver: q('plStOver')
    };
    if (!el.preset) return false;

    /* 场景下拉框直接由引擎的 PRESETS 生成，避免两边脱节 */
    el.preset.innerHTML = Object.keys(P.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + P.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'aluChain';

    player = new root.CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', rebuild);
    el.fwd.addEventListener('change', rebuild);

    el.speed.addEventListener('input', function () {
      el.speedVal.textContent = el.speed.value + '%';
    });

    el.run.addEventListener('click', function () {
      if (player.atEnd()) player.load(out.frames);
      player.toggle();
    });
    el.step.addEventListener('click', function () { player.stop(); player.step(); });
    el.reset.addEventListener('click', function () { player.stop(); player.load(out.frames); });

    window.addEventListener('resize', function () { onShow(); });

    rebuild();
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.pipeline = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

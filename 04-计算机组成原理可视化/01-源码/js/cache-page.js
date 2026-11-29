/**
 * ============================================================================
 * 页面控制器：Cache 存储器
 * ============================================================================
 * 主视图是 Cache 的「组 × 路」结构图：
 *   每一行是一个组，每一行里的格子就是该组的路。命中时该路变绿并跳动，
 *   缺失装入时该路变蓝，发生替换时被踢出去的那一路先闪红再被覆盖。
 *
 * 配套三块辅助视图：
 *   地址位域拆解 —— 把访问地址切成「标记 | 组号 | 块内偏移」三段；
 *   3C 缺失分类  —— 强制 / 冲突 / 容量 三条堆叠条，靠影子全相联缓存算出来；
 *   映射方式对比 —— 同一访问序列下，直接映射 / 2 路 / 全相联的命中率。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var CE = root.CacheEngine;

  var el = {};
  var player = null;
  var out = null;
  var prevFrame = null;      /* 上一帧，用来判断「哪一路刚被替换」 */

  function q(id) { return document.getElementById(id); }
  function bw(n) { var k = 0; while ((1 << k) < n) k++; return k; }   /* 位宽 */

  function readCfg() {
    return { preset: el.preset.value, policy: el.policy.value };
  }

  function rebuild() {
    var cfg = readCfg();
    out = CE.run(cfg.preset, { policy: cfg.policy });
    prevFrame = null;
    player.load(out.frames);
    syncDesc();
    renderStats(out.result);
    renderCompare();
  }

  function syncDesc() {
    var p = out.preset;
    var r = out.result;
    el.desc.innerHTML = '<strong>' + p.name + '</strong><br>' + p.desc +
      '<br><span style="color:var(--text-mute)">' +
      r.blocks + ' 块 / 每块 ' + r.blockWords + ' 字 / ' + r.ways + ' 路 → ' + r.sets +
      ' 组，策略 ' + r.policy + '（组号 = 块号 mod ' + r.sets + '，标记 = ⌊块号 / ' + r.sets + '⌋）</span>';
  }

  /* ---------------------------------------------------------------
   * Cache 结构图（组 × 路）
   * --------------------------------------------------------------- */
  function drawCache(frame) {
    var sets = frame.sets || out.result.sets;
    var ways = frame.ways || out.result.ways;
    var cur = frame;
    var headH = 44, rowH = Math.max(30, Math.min(46, Math.floor(330 / sets))), footH = 26;
    var H = headH + sets * rowH + footH;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    var leftW = 52;
    var gap = 8;
    var cellW = (W - leftW - 14 - (ways - 1) * gap) / ways;

    /* 表头 */
    U.text(ctx, '组', 6, headH - 20, { size: 10.5, color: C.mute });
    for (var w = 0; w < ways; w++) {
      U.text(ctx, ways === 1 ? '唯一一路' : ('第 ' + w + ' 路'),
        leftW + w * (cellW + gap) + cellW / 2, headH - 20,
        { size: 10.5, color: C.mute, align: 'center' });
    }

    /* 上一次访问受影响的那一路（用于闪烁提示） */
    var hotWay = (cur && cur.step > 0) ? cur.way : -1;
    var hotSet = (cur && cur.decoded) ? cur.decoded.setIndex : -1;

    for (var s = 0; s < sets; s++) {
      var y = headH + s * rowH;
      U.text(ctx, '组 ' + s, 6, y + rowH / 2, { size: 10.5, color: C.dim, mono: true });

      for (var w2 = 0; w2 < ways; w2++) {
        var row = frame.cache && frame.cache[s] ? frame.cache[s][w2] : null;
        var x = leftW + w2 * (cellW + gap);
        var cy = y + 3.5, ch = rowH - 7;

        var isHit = cur && cur.hit === true && cur.way === w2 && hotSet === s;
        var justLoaded = cur && cur.hit === false && cur.way === w2 && hotSet === s;
        var justEvicted = prevFrame && !prevFrame.hit && prevFrame.way === w2 &&
          prevFrame.decoded && prevFrame.decoded.setIndex === s;

        var bg = '#f8fafc', bd = C.border, lw = 1;
        if (!row || !row.valid) { bg = '#fbfcfe'; bd = '#edf0f5'; }
        if (justLoaded) { bg = isHit ? C.okSoft : '#e0e7ff'; bd = isHit ? C.ok : C.brand; lw = 2; }
        if (isHit) { bg = C.okSoft; bd = C.ok; lw = 2.2; }
        if (justEvicted && !isHit) { bd = C.danger; lw = 2; bg = '#fef2f2'; }

        ctx.save();
        ctx.fillStyle = bg;
        ctx.strokeStyle = bd;
        ctx.lineWidth = lw;
        U.roundRect(ctx, x, cy, cellW, ch, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        if (row && row.valid) {
          var main = '块 ' + row.block;
          var sub = '标 ' + row.tag + (row.lastUsed ? '　用 ' + row.lastUsed : '');
          U.text(ctx, main, x + cellW / 2, cy + ch / 2 - 6,
            { size: 11.5, color: isHit ? '#047857' : C.text, weight: '700', align: 'center', mono: true });
          U.text(ctx, sub, x + cellW / 2, cy + ch / 2 + 7,
            { size: 9.5, color: C.mute, align: 'center', mono: true });
        } else {
          U.text(ctx, '空', x + cellW / 2, cy + ch / 2, { size: 11, color: '#c3cad6', align: 'center' });
        }
      }
    }

    /* 底部提示 */
    var ly = headH + sets * rowH + 15;
    U.text(ctx, '块号 = ⌊地址 / 块大小⌋，组号 = 块号 mod ' + sets, 6, ly,
      { size: 10, color: C.mute, mono: true });
    if (cur && cur.note) {
      U.text(ctx, cur.hit ? '● 命中' : '○ 缺失', W - 76, ly,
        { size: 10.5, weight: '700', color: cur.hit ? C.ok : C.danger });
    }
  }

  /* ---------------------------------------------------------------
   * 地址位域拆解
   * --------------------------------------------------------------- */
  function renderBitfield(frame) {
    var r = out.result;
    var offBits = bw(r.blockWords);
    var setBits = bw(r.sets);
    var addr = frame.addr;
    var dec = frame.decoded;

    /* 最高位取「所有访问地址里最大的那个」所需位数，至少 6 位 */
    var maxA = Math.max.apply(null, r.config.accesses.concat([0]));
    var total = Math.max(6, Math.ceil(Math.log(maxA + 1) / Math.LN2) || 6);
    if (total < offBits + setBits + 1) total = offBits + setBits + 1;
    var tagBits = total - setBits - offBits;

    function seg(cls, label, val, bits) {
      /* 宽度严格按位数成比例：块只有 1 个字时「块内偏移」就是 0 位，
         此时给它一个刚好放得下标签的最小宽度，而不是硬撑成 1 位宽
         （那样看上去像是占了 1 位，和「0 位」的标注自相矛盾）。 */
      var style = 'flex:' + Math.max(0, bits) + ';';
      if (bits <= 0) style += 'min-width:92px;';
      return '<div class="bf-seg ' + cls + '" style="' + style + '">' +
        '<div class="bf-name">' + label + '</div>' +
        '<div class="bf-val">' + (val === null || val === undefined ? '—' : val) + '</div>' +
        '<div class="bf-bits">' + bits + ' 位</div></div>';
    }

    var html = '<div class="bf-row">' +
      seg('tag', '标记', dec ? dec.tag : null, tagBits) +
      seg('set', '组号', dec ? dec.setIndex : null, setBits) +
      seg('off', '块内偏移', dec ? dec.offset : null, offBits) +
      '</div>';

    /* 当前地址的二进制位串，按段着色 */
    if (addr !== null && addr !== undefined) {
      var bits = '';
      for (var i = total - 1; i >= 0; i--) {
        var cls = i >= setBits + offBits ? 'tag' : (i >= offBits ? 'set' : 'off');
        bits += '<span class="bf-bit ' + cls + '">' + ((addr >> i) & 1) + '</span>';
      }
      html += '<div class="bf-bitstr">' + bits + '</div>' +
        '<div class="bf-note">地址 <b>' + addr + '</b> → 块 <b>' + dec.blockNo +
        '</b> → 组 <b>' + dec.setIndex + '</b>，标记 <b>' + dec.tag + '</b>' +
        '，块内偏移 <b>' + dec.offset + '</b></div>';
    } else {
      var list = r.config.accesses.join(' → ');
      html += '<div class="bf-note">还没有发生访问。本次序列共 <b>' + r.config.accesses.length +
        '</b> 次：<b>' + list + '</b>。点「开始」或「单步」逐次观察。</div>';
    }
    el.bitfield.innerHTML = html;
  }

  /* ---------------------------------------------------------------
   * 3C 缺失分类
   * --------------------------------------------------------------- */
  function renderCC(stats) {
    var total = stats.compulsory + stats.conflict + stats.capacity;
    var started = stats.accesses > 0;
    var bar, legend;
    if (!started) {
      bar = '<div class="cc-bar"><span class="cc-none">还没有开始访问</span></div>';
    } else if (stats.misses === 0) {
      bar = '<div class="cc-bar"><span class="cc-none">全部命中，没有缺失</span></div>';
    } else {
      bar = '<div class="cc-bar">' +
        (stats.compulsory ? '<span class="cc-compulsory" style="width:' + (stats.compulsory / total * 100) + '%">强制 ' + stats.compulsory + '</span>' : '') +
        (stats.conflict ? '<span class="cc-conflict" style="width:' + (stats.conflict / total * 100) + '%">冲突 ' + stats.conflict + '</span>' : '') +
        (stats.capacity ? '<span class="cc-capacity" style="width:' + (stats.capacity / total * 100) + '%">容量 ' + stats.capacity + '</span>' : '') +
        '</div>';
    }
    legend = '<table class="tbl" style="margin-top:10px"><tbody>' +
      '<tr><td class="txt"><span class="sw-dot" style="background:' + C.brand + '"></span>强制缺失</td>' +
      '<td class="num">' + stats.compulsory + '</td>' +
      '<td class="txt" style="color:var(--text-mute)">这个块从来没被访问过 —— 第一次必然缺失</td></tr>' +
      '<tr><td class="txt"><span class="sw-dot" style="background:' + C.warn + '"></span>冲突缺失</td>' +
      '<td class="num">' + stats.conflict + '</td>' +
      '<td class="txt" style="color:var(--text-mute)">访问过，且在影子缓存里 —— 是相联度不够把它挤掉的</td></tr>' +
      '<tr><td class="txt"><span class="sw-dot" style="background:' + C.danger + '"></span>容量缺失</td>' +
      '<td class="num">' + stats.capacity + '</td>' +
      '<td class="txt" style="color:var(--text-mute)">既非首次、影子也没有 —— 总容量就装不下这个工作集</td></tr>' +
      '</tbody></table>';
    el.cc.innerHTML = bar + legend;

    if (!started) {
      el.verdict.className = 'verdict neutral';
      el.verdict.textContent = '点击「开始」或「单步」，逐步观察每一次访问落到哪一组、命中还是缺失。';
      return;
    }
    el.verdict.className = 'verdict ' + (stats.hitRate >= 0.5 ? 'ok' : (stats.hitRate > 0 ? 'warn' : 'danger'));
    el.verdict.innerHTML = stats.misses === 0
      ? '<strong>全部命中。</strong>这次访问序列的工作集完全装得下，没有任何缺失。'
      : '<strong>命中率 ' + (stats.hitRate * 100).toFixed(1) + '%</strong>（' +
        stats.hits + ' 命中 / ' + stats.misses + ' 缺失）。' +
        (stats.conflict > stats.capacity + stats.compulsory
          ? '缺失以<strong>冲突缺失</strong>为主 —— 提高相联度就能改善。'
          : (stats.capacity > 0
            ? '出现了<strong>容量缺失</strong> —— 工作集比缓存大，只能靠更大的缓存或更好的访问局部性。'
            : '缺失基本都是<strong>强制缺失</strong> —— 这是第一次访问不可避免的开销。'));
  }

  /* ---------------------------------------------------------------
   * 统计 / 对比 / 日志
   * --------------------------------------------------------------- */
  function renderStats(res) {
    var s = res.stats;
    el.stHits.textContent = s.hits;
    el.stMiss.textContent = s.misses;
    el.stRate.textContent = (s.hitRate * 100).toFixed(1) + '%';
    el.stRate.className = 'v ' + (s.hitRate >= 0.5 ? 'ok' : (s.hitRate > 0 ? 'warn' : 'danger'));
    el.stAmat.textContent = s.amat.toFixed(1);
    el.stAccess.textContent = s.accesses;
  }

  function renderCompare() {
    var rows = CE.compare(out.result.config);
    var colors = [C.danger, C.warn, C.ok];
    el.compare.innerHTML = rows.map(function (r, i) {
      var pct = Math.round(r.hitRate * 100);
      return '<div class="cmp-row"><span class="name">' + r.label + '</span>' +
        '<span class="cmp-track"><span class="cmp-fill" style="width:' + Math.max(2, pct) +
        '%;background:' + colors[Math.min(i, 2)] + '"></span></span>' +
        '<span class="num">' + pct + '%</span></div>';
    }).join('') +
      '<div style="font-size:11.5px;color:var(--text-mute);line-height:1.6;margin-top:9px">' +
      '同一个访问序列、同样的总容量，只改相联度。<strong>总块数相同</strong>，' +
      '所以命中率的差别全部来自「映射方式」而不是容量 —— 这正是冲突缺失的来源。</div>';
  }

  function renderLog(frame) {
    var head = '<div class="ev-row cur"><span class="ev-t">第 ' + frame.step + ' 次</span>' +
      '<span class="ev-c">' + (frame.note || '—') + '</span></div>';
    var back = [];
    for (var i = player.idx - 1; i >= 0 && back.length < 16; i--) {
      var f = player.frames[i];
      if (!f.note || f.step === 0) continue;
      back.push('<div class="ev-row"><span class="ev-t">第 ' + f.step + ' 次</span>' +
        '<span class="ev-c">' + f.note + '</span></div>');
    }
    el.log.innerHTML = head + back.join('');
  }

  /* ---------------------------------------------------------------
   * 渲染总入口
   * --------------------------------------------------------------- */
  function render(frame, idx, total) {
    if (!frame) return;
    drawCache(frame);
    renderBitfield(frame);
    renderCC(frame.stats || out.result.stats);
    renderLog(frame);
    el.progress.textContent = (idx + 1) + ' / ' + total;
    prevFrame = frame;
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
      preset: q('caPreset'), policy: q('caPolicy'), desc: q('caDesc'),
      speed: q('caSpeedRange'), speedVal: q('caSpeedVal'),
      run: q('caRun'), step: q('caStep'), reset: q('caReset'),
      canvas: q('caCanvas'), hint: q('caHint'), progress: q('caProgress'),
      bitfield: q('caBitfield'), cc: q('caCC'), verdict: q('caVerdict'),
      compare: q('caCompare'), log: q('caLog'),
      stHits: q('caStHits'), stMiss: q('caStMiss'), stRate: q('caStRate'),
      stAmat: q('caStAmat'), stAccess: q('caStAccess')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(CE.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + CE.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'conflict';

    el.policy.innerHTML = CE.POLICIES.map(function (p) {
      return '<option value="' + p + '">' + p + '</option>';
    }).join('');

    player = new root.CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', rebuild);
    el.policy.addEventListener('change', rebuild);
    el.speed.addEventListener('input', function () {
      el.speedVal.textContent = el.speed.value + '%';
    });

    el.run.addEventListener('click', function () {
      if (player.atEnd()) { prevFrame = null; player.load(out.frames); }
      player.toggle();
    });
    el.step.addEventListener('click', function () { player.stop(); player.step(); });
    el.reset.addEventListener('click', function () {
      player.stop(); prevFrame = null; player.load(out.frames); render(player.cur(), 0, out.frames.length);
    });

    window.addEventListener('resize', function () { onShow(); });

    rebuild();
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.cache = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

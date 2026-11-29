/**
 * ============================================================================
 * 页面控制器：定点乘除法
 * ============================================================================
 * 三种算法共用一套「位串演化图」：
 *   每一行是一帧（初始化 / 第 k 轮加 / 第 k 轮移位 …），
 *   把该帧各个寄存器的位串画成一排小方块，1 是深色、0 是浅色，
 *   与上一帧相比发生变化的位用橙色标出来 —— 一眼就能看出「右移一位」到底动了什么。
 *
 * 下面配一张数值表，逐轮列出寄存器的十进制值。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var A = root.ArithmeticEngine;

  var el = {};
  var player = null;
  var out = null;

  function q(id) { return document.getElementById(id); }

  /* 每个帧里有哪些寄存器（名字、位串、应有位宽） */
  function regsOf(fr, method) {
    if (method === 'signMag') {
      return [
        { name: '部分积 P', bits: fr.P, w: fr.width },
        { name: '乘数 C', bits: fr.C, w: fr.n }
      ];
    }
    if (method === 'booth') {
      return [
        { name: 'A', bits: fr.A, w: fr.A.length },
        { name: 'Q', bits: fr.Q, w: fr.n },
        { name: 'Q−1', bits: fr.Q1, w: 1 }
      ];
    }
    /* 除法：商是逐步长出来的，右侧用 · 补满，表示「还没算出来」 */
    var qb = fr.Q + new Array(Math.max(0, fr.n - fr.Q.length) + 1).join('·');
    return [
      { name: '余数 R', bits: fr.R, w: fr.width },
      { name: '商 Q', bits: qb, w: fr.n }
    ];
  }

  /* 步骤标签直接用引擎发出来的轮次 fr.round。
     以前是数 fr.steps 的长度推轮次——加法和移位在同一轮里长度相同，
     结果「移位」那行被标成了上一轮（轮 1·加 / 轮 0·移位）。 */
  function stepLabel(fr) {
    if (fr.kind === 'init') return '初始';
    if (fr.kind === 'done') return '结果';
    if (fr.kind === 'restore') return '轮 ' + fr.round + ' · 恢复余数';
    if (fr.kind === 'op') {
      if (fr.pair) return '轮 ' + fr.round + ' · ' + fr.pair;
      return '轮 ' + fr.round + ' · 运算';
    }
    if (fr.kind === 'add') return '轮 ' + fr.round + ' · 加';
    if (fr.kind === 'shift') return '轮 ' + fr.round + ' · 移位';
    return String(fr.kind);
  }

  /* ---------------------------------------------------------------
   * 位串演化图
   * --------------------------------------------------------------- */
  function drawBits(frame) {
    var method = out.result.method;
    var frames = player.frames;
    var rows = frames.length;

    var headH = 38, rowH = 26, footH = 24;
    var H = headH + rows * rowH + footH;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    var labW = 86;
    var maxBits = 0;
    frames.forEach(function (f) {
      regsOf(f, method).forEach(function (r) { maxBits += r.w; });
    });
    /* 位宽按最长的那一帧算：除法里商是一格一格长出来的 */
    var totalBits = 0;
    regsOf(frames[rows - 1], method).forEach(function (r) { totalBits += r.w; });
    var gap = 14 * (regsOf(frames[0], method).length - 1);
    var cellW = U.clamp((W - labW - 24 - gap) / Math.max(1, totalBits), 11, 40);

    /* 表头：寄存器名称 */
    var hx = labW;
    regsOf(frame, method).forEach(function (r) {
      U.text(ctx, r.name, hx + (r.w * cellW) / 2, headH - 15,
        { size: 10.5, color: C.dim, align: 'center' });
      hx += r.w * cellW + 14;
    });

    /* 逐帧画 */
    frames.forEach(function (fr, ri) {
      var y = headH + ri * rowH;
      var isCur = (ri === player.idx);
      var prev = ri > 0 ? frames[ri - 1] : null;
      var regs = regsOf(fr, method);
      var prevRegs = prev ? regsOf(prev, method) : null;

      if (isCur) {
        ctx.save();
        ctx.fillStyle = 'rgba(79,110,247,.10)';
        ctx.fillRect(0, y + 1, W, rowH - 2);
        ctx.restore();
      }
      U.line(ctx, 0, y + rowH, W, y + rowH, '#f1f5f9', 1);

      U.text(ctx, stepLabel(fr), 6, y + rowH / 2,
        { size: 10.5, color: isCur ? C.brand : C.dim, weight: isCur ? '700' : '', mono: true });

      var x = labW;
      regs.forEach(function (r, gi) {
        var prevBits = prevRegs ? prevRegs[gi].bits : null;
        for (var bi = 0; bi < r.bits.length; bi++) {
          var ch = r.bits.charAt(bi);
          var bx = x + bi * cellW;
          var by = y + 5;
          var bh = rowH - 10;
          var changed = prevBits && prevBits.charAt(bi) !== ch && prevBits.length === r.bits.length;
          var fill, stroke;
          if (ch === '·') { fill = '#f8fafc'; stroke = '#eef1f5'; }
          else if (ch === '1') { fill = changed ? C.warn : C.brand; stroke = changed ? C.warn : C.brand; }
          else { fill = changed ? '#fef3c7' : '#eef1f5'; stroke = changed ? C.warn : '#dfe4ec'; }
          ctx.save();
          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = changed ? 1.6 : 1;
          ctx.beginPath();
          ctx.rect(bx + 0.5, by, Math.max(2, cellW - 1), bh);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
          if (cellW >= 16 && ch !== '·') {
            U.textIn(ctx, ch, bx + 0.5, by + bh / 2, cellW - 1,
              { size: 10, color: ch === '1' ? '#fff' : C.dim, mono: true });
          }
        }
        x += r.w * cellW + 14;
      });
    });

    /* 底部图例 */
    var ly = headH + rows * rowH + 13;
    var lx = 8;
    [['#4f6ef7', '位 = 1'], ['#eef1f5', '位 = 0'], [C.warn, '本轮变化']].forEach(function (it) {
      ctx.save();
      ctx.fillStyle = it[0];
      ctx.strokeStyle = '#dfe4ec';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(lx + 0.5, ly - 5.5, 12, 11);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      U.text(ctx, it[1], lx + 17, ly, { size: 10, color: C.dim });
      lx += 17 + ctx.measureText(it[1]).width + 16;
    });
  }

  /* ---------------------------------------------------------------
   * 逐轮数值表
   * --------------------------------------------------------------- */
  function renderTable(idx) {
    var method = out.result.method;
    var frames = player.frames;
    var head, rowOf;

    if (method === 'signMag') {
      head = '<tr><th>步骤</th><th>操作</th><th>部分积 P</th><th>乘数 C</th><th class="num">部分积的值</th></tr>';
      rowOf = function (fr) {
        /* P 是「两位符号位 + n 位小数」的定点小数（代码和文档里都写作 00.xxxx），
           所以定标是 2^n 而不是 2^宽度。按 2^(n+2) 读的话 001101 会算成 0.2031，
           而它其实是 00.1101 = 0.8125 —— 和「加被乘数」这一步的直觉、以及
           文档里 00.0000 的记法就对不上了。 */
        return '<td class="txt note">' + (fr.action || '—') + '</td>' +
          '<td class="code">' + fr.P + '</td>' +
          '<td class="code">' + fr.C + '</td>' +
          '<td class="num">' + (A.bin2int(fr.P) / Math.pow(2, out.result.n)).toFixed(4) + '</td>';
      };
    } else if (method === 'booth') {
      head = '<tr><th>步骤</th><th>(Q0, Q−1)</th><th>操作</th><th>A</th><th>Q</th><th>Q−1</th><th class="num">A:Q</th></tr>';
      rowOf = function (fr) {
        return '<td class="code">' + (fr.pair || '—') + '</td>' +
          '<td class="txt note">' + (fr.action || '—') + '</td>' +
          '<td class="code">' + fr.A + '</td>' +
          '<td class="code">' + fr.Q + '</td>' +
          '<td class="code">' + fr.Q1 + '</td>' +
          '<td class="num">' + A.signed(fr.A + fr.Q) + '</td>';
      };
    } else {
      head = '<tr><th>步骤</th><th>操作</th><th>余数 R</th><th class="num">R 的值</th><th>商 Q</th></tr>';
      rowOf = function (fr) {
        return '<td class="code txt">' + (fr.action || '—') + '</td>' +
          '<td class="code">' + fr.R + '</td>' +
          '<td class="num">' + (fr.RValue !== undefined ? fr.RValue : A.signed(fr.R)) + '</td>' +
          '<td class="code">' + (fr.Q || '—') + '</td>';
      };
    }

    el.table.innerHTML = '<table class="tbl ar-tbl"><thead>' + head + '</thead><tbody>' +
      frames.map(function (fr, i) {
        return '<tr class="' + (i === idx ? 'cur' : (i < idx ? 'done' : '')) + '">' +
          '<td class="txt step">' + stepLabel(fr) + '</td>' + rowOf(fr) + '</tr>';
      }).join('') + '</tbody></table>';

    /* 把当前行滚进视野 */
    var cur = el.table.querySelector('tr.cur');
    if (cur && cur.scrollIntoView) {
      cur.scrollIntoView({ block: 'nearest' });
    }
  }

  /* ---------------------------------------------------------------
   * 结果卡
   * --------------------------------------------------------------- */
  function syncDesc() {
    var pr = out.preset;
    var r = out.result;
    if (!r.ok) {
      el.desc.innerHTML = '<strong>' + pr.name + '</strong><br>' + pr.desc +
        '<br><span style="color:var(--danger)">' + r.err + '</span>';
      return;
    }
    el.desc.innerHTML = '<strong>' + pr.name + '</strong><br>' + pr.desc;
  }

  function renderResult(res) {
    var cards = [];
    if (res.method === 'signMag') {
      cards.push(['符号位', res.sign === 1 ? '1（负）' : '0（正）', '']);
      cards.push(['乘积绝对值', res.magnitude, 'small']);
      cards.push(['数值', String(res.signedProduct), 'ok']);
      cards.push(['校验', String(res.expected), '']);
    } else if (res.method === 'booth') {
      cards.push(['结果 A:Q', res.product, 'small']);
      cards.push(['数值', String(res.productValue), 'ok']);
      cards.push(['被乘数 M', res.mValue + '（' + res.mBits + '）', 'small']);
      cards.push(['乘数 Q', res.qValue + '（' + res.qBits + '）', 'small']);
      cards.push(['校验', String(res.expected), '']);
    } else {
      cards.push(['商', '0.' + res.quotientBits, 'small']);
      cards.push(['商的值', String(res.quotient), 'ok']);
      cards.push(['余数', res.remainderRaw + ' × 2^−' + (2 * res.n) + ' = ' + res.remainder, 'small']);
      cards.push(['末轮是否恢复余数', res.restored ? '需要恢复' : '不需要', '']);
      cards.push(['真实商', String(res.expected), '']);
    }
    el.result.innerHTML = cards.map(function (c) {
      return '<div class="stat"><div class="k">' + c[0] + '</div><div class="v ' + c[2] + '">' +
        c[1] + '</div></div>';
    }).join('');

    /* 结论 */
    if (res.method === 'signMag') {
      el.verdict.className = 'verdict ' + (res.signedProduct === res.expected ? 'ok' : 'danger');
      el.verdict.innerHTML = '<strong>数值位与符号位分开算。</strong>' +
        '两数符号 <b>' + res.signX + '</b> ⊕ <b>' + res.signY + '</b> = <b>' + res.sign + '</b>；' +
        '数值位反复「加 + 右移」4 轮得到 <code>' + res.magnitude + '</code>' +
        '（= ' + res.magnitudeValue + '/' + res.scale + ' = ' + res.product + '）。' +
        '合起来就是 ' + (res.sign ? '−' : '+') + '0.' + res.magnitude +
        '，与直接相乘的结果 ' + res.expected + ' 一致。';
    } else if (res.method === 'booth') {
      el.verdict.className = 'verdict ' + (res.productValue === res.expected ? 'ok' : 'danger');
      el.verdict.innerHTML = '<strong>符号和数值一起算。</strong>' +
        'M = ' + res.mBits + '（' + res.mValue + '），Q = ' + res.qBits + '（' + res.qValue + '），' +
        '4 轮之后 A‖Q = <code>' + res.product + '</code> = <b>' + res.productValue + '</b>，' +
        '正好等于 ' + res.mValue + ' × ' + res.qValue + ' = ' + res.expected + '。' +
        '注意每一轮只做一次加法（或减）加一次右移，运算次数与乘数里 1 的个数无关 —— ' +
        '这正是两位编码的好处。';
    } else {
      el.verdict.className = 'verdict ' + (res.exact ? 'ok' : 'warn');
      el.verdict.innerHTML = '<strong>加减交替：负余数不立刻加回来。</strong>' +
        '商 = 0.' + res.quotientBits + ' = ' + res.quotient +
        '，余数 = ' + res.remainderRaw + ' × 2^−' + (2 * res.n) + ' = ' + res.remainder + '。' +
        '校验：商 × 除数 + 余数 = ' + res.quotient + ' × ' +
        (parseInt(res.yBits, 2) / Math.pow(2, res.n)) + ' + ' + res.remainder + ' = ' +
        (res.quotient * (parseInt(res.yBits, 2) / Math.pow(2, res.n)) + res.remainder) +
        '，恰好等于被除数 ' + (parseInt(res.xBits, 2) / Math.pow(2, res.n)) + '。' +
        (res.restored ? '末轮余数为负，多做一次 +y 恢复余数。' : '末轮余数为正，不需要恢复。');
    }
  }

  /* ---------------------------------------------------------------
   * 渲染总入口
   * --------------------------------------------------------------- */
  function render(frame, idx, total) {
    if (!frame) return;
    drawBits(frame);
    renderTable(idx);
    el.note.textContent = frame.note || '';
    el.progress.textContent = (idx + 1) + ' / ' + total;
    el.action.textContent = frame.action ? '本轮：' + frame.action : '—';
  }

  function syncButtons() {
    var playing = player.isPlaying();
    el.run.textContent = playing ? '暂停' : (player.atEnd() ? '重播' : '开始');
    el.step.disabled = player.atEnd() && !playing;
  }

  function rebuild() {
    out = A.run(el.preset.value);
    player.load(out.frames);
    syncDesc();
    renderResult(out.result);
  }

  function onShow() {
    if (!el.canvas) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  function init() {
    el = {
      preset: q('arPreset'), desc: q('arDesc'),
      speed: q('arSpeedRange'), speedVal: q('arSpeedVal'),
      run: q('arRun'), step: q('arStep'), reset: q('arReset'),
      canvas: q('arCanvas'), hint: q('arHint'), progress: q('arProgress'),
      note: q('arNote'), action: q('arAction'),
      table: q('arTable'), result: q('arResult'), verdict: q('arVerdict')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(A.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + A.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'signMag';

    player = new root.CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', rebuild);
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
  root.CpPages.arith = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

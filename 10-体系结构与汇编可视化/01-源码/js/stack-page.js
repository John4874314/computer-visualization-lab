/**
 * 体系结构与汇编可视化 —— 栈帧页面
 * ============================================================
 * 核心可视化：栈内存的纵向柱状图，$sp 与 $fp 两条指示线随调用移动。
 */
(function (global) {
  'use strict';

  var I = global.ISAAlgorithms;

  var state = {
    frameSize: 32,
    argCount: 2,
    cursor: 0,
    sim: null,
    playing: false,
    timer: null
  };

  var cv, ctx;

  function init() {
    cv = document.getElementById('stackCanvas');
    ctx = cv.getContext('2d');

    document.getElementById('frameRange').addEventListener('input', function () {
      state.frameSize = Number(this.value);
      document.getElementById('frameVal').textContent = state.frameSize + ' 字节';
      rebuild();
    });

    document.getElementById('argRange').addEventListener('input', function () {
      state.argCount = Number(this.value);
      document.getElementById('argVal').textContent = state.argCount;
      rebuild();
    });

    document.getElementById('btnStackRun').addEventListener('click', toggle);
    document.getElementById('btnStackStep').addEventListener('click', step);
    document.getElementById('btnStackReset').addEventListener('click', function () {
      stop();
      state.cursor = 0;
      render();
    });

    rebuild();
  }

  function rebuild() {
    stop();
    state.sim = I.simulateCall(state.frameSize, state.argCount);
    state.cursor = 0;
    render();
  }

  function step() {
    if (!state.sim) return;
    if (state.cursor < state.sim.steps.length - 1) {
      state.cursor++;
      render();
    } else {
      stop();
    }
  }

  function toggle() {
    if (state.playing) { stop(); return; }
    if (state.cursor >= state.sim.steps.length - 1) state.cursor = 0;
    state.playing = true;
    document.getElementById('btnStackRun').textContent = '暂停';
    state.timer = setInterval(function () {
      if (state.cursor >= state.sim.steps.length - 1) { stop(); return; }
      step();
    }, 700);
  }

  function stop() {
    state.playing = false;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    var b = document.getElementById('btnStackRun');
    if (b) b.textContent = '播放调用过程';
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    if (!state.sim) return;

    var steps = state.sim.steps;
    var cur = steps[Math.min(state.cursor, steps.length - 1)];

    /* 状态数字 */
    document.getElementById('stSP').textContent = I.hex32(cur.sp);
    document.getElementById('stFP').textContent = I.hex32(cur.fp);
    document.getElementById('stRA').textContent = I.hex32(cur.ra);

    var base = state.sim.baseSP;
    var used = base - cur.sp;
    document.getElementById('stUsed').textContent = used + ' 字节';

    document.getElementById('stackNote').innerHTML =
      '<strong>' + cur.label + '</strong> —— ' + esc(cur.desc);

    document.getElementById('stackProgress').style.width =
      ((state.cursor + 1) / steps.length * 100) + '%';

    document.getElementById('stackHint').textContent =
      (state.cursor + 1) + ' / ' + steps.length + ' · ' + cur.label;

    /* 时序表 */
    var body = document.getElementById('stackSteps');
    var html = '';
    steps.forEach(function (s, i) {
      var isCur = i === state.cursor;
      var delta = i > 0 ? (s.sp - steps[i - 1].sp) : 0;
      var deltaText = delta === 0 ? '—' : (delta > 0 ? '+' : '') + delta;
      var cls = delta < 0 ? 'bad' : (delta > 0 ? 'ok' : '');

      html += '<tr' + (isCur ? ' style="background:#d1fae5"' : '') + '>' +
        '<td class="txt">' + (i + 1) + '. ' + esc(s.label) + '</td>' +
        '<td style="font-size:11px">' + I.hex32(s.sp) + '</td>' +
        '<td>' + (cls ? '<span class="tag ' + cls + '">' + deltaText + '</span>' : deltaText) + '</td>' +
        '</tr>';
    });
    body.innerHTML = html;

    drawStack(cur);
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  /**
   * 画栈：高地址在上，$sp 与 $fp 用横向指示线标出。
   * 每一格 4 字节，从 baseSP 到当前 sp。
   */
  function drawStack(cur) {
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    var base = state.sim.baseSP;

    /* 显示范围：从 base 往下 96 字节 */
    var cells = 24;
    var cellH = Math.min(18, (H - 70) / cells);
    var topY = 36;
    var cx = 150;
    var cw = 300;

    /* 局部变量区在当前帧的 [fp - frameSize, fp) 之间。
       这块区域已经分配但还没写入值，所以要单独用浅色背景 + 虚线框标出来，
       否则看起来像「什么都没发生」。 */
    var localTop = cur.fp;
    var localBottom = cur.fp - state.frameSize;
    var hasLocals = sp_less(cur.sp, localBottom) || cur.sp <= localBottom;

    for (var i = 0; i < cells; i++) {
      var addr = base - i * 4;
      var y = topY + i * cellH;

      /* 地址标签 */
      ctx.textAlign = 'right';
      ctx.fillStyle = '#6b7280';
      ctx.font = '9.5px "Cascadia Code", monospace';
      ctx.fillText('0x' + (addr >>> 0).toString(16), cx - 10, y + cellH * 0.7);

      var val = cur.memory[addr];
      var filled = val !== undefined;

      /* 判断这一格是否落在局部变量区内 */
      var inLocal = addr < localTop && addr >= localBottom && cur.sp <= localBottom;

      /* 已写入的值按角色上色：
         baseSP-4 是 $ra（青绿），baseSP-8 是旧 $fp（天蓝），其余是局部/参数（琥珀）。
         第一版对所有 filled 都用了琥珀，导致 $ra 和旧 $fp 也变成棕色，
         和下方图例对不上。 */
      var roleColor = '#a16207';
      if (addr === base - 4) roleColor = '#0f766e';
      else if (addr === base - 8) roleColor = '#0284c7';

      ctx.beginPath();
      ctx.rect(cx, y, cw, cellH - 1);

      if (filled) {
        ctx.fillStyle = roleColor;
      } else if (inLocal) {
        ctx.fillStyle = '#fef3c7';
      } else {
        ctx.fillStyle = '#f8fafc';
      }
      ctx.fill();

      ctx.strokeStyle = filled ? 'rgba(255,255,255,.45)'
        : (inLocal ? '#fcd34d' : '#e3e8ef');
      ctx.lineWidth = 1;
      ctx.stroke();

      /* 值或占位文字 */
      ctx.textAlign = 'left';
      if (filled) {
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 10px "Cascadia Code", monospace';
        /* 垂直居中，避免被格子高度裁掉 */
        ctx.fillText('0x' + (val >>> 0).toString(16), cx + 8, y + cellH * 0.68);
      } else if (inLocal) {
        ctx.fillStyle = '#92400e';
        ctx.font = '9.5px "PingFang SC", sans-serif';
        ctx.fillText('局部变量（未写入）', cx + 8, y + cellH * 0.68);
      } else {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '9.5px "PingFang SC", sans-serif';
        ctx.fillText('空闲', cx + 8, y + cellH * 0.68);
      }
    }

    /* 局部变量区的括号标注 */
    if (cur.sp <= localBottom) {
      var yTop = topY + ((base - localTop) / 4) * cellH;
      var yBot = topY + ((base - localBottom) / 4) * cellH;
      var bracketX = cx + cw + 118;

      ctx.strokeStyle = '#a16207';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bracketX, yTop);
      ctx.lineTo(bracketX + 6, yTop);
      ctx.lineTo(bracketX + 6, yBot);
      ctx.lineTo(bracketX, yBot);
      ctx.stroke();

      ctx.fillStyle = '#92400e';
      ctx.font = 'bold 10.5px "PingFang SC", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('局部 ' + state.frameSize + ' 字节', bracketX + 12, (yTop + yBot) / 2);
    }

    /* $sp 与 $fp 指示线 */
    var spY = topY + ((base - cur.sp) / 4) * cellH;
    var fpY = topY + ((base - cur.fp) / 4) * cellH;

    /* 两个指针重合时错开一点，避免叠在一起看不清 */
    if (Math.abs(spY - fpY) < 6) fpY = spY + 6;

    drawPointer(ctx, cx + cw + 8, fpY, '$fp', '#0284c7', cur.fp);
    drawPointer(ctx, cx + cw + 8, spY, '$sp', '#0f766e', cur.sp);

    /* 标题 */
    ctx.fillStyle = '#1f2937';
    ctx.font = 'bold 12px "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('栈（向低地址增长 ↓）', cx, 20);
  }

  function sp_less(a, b) { return a < b; }

  function drawPointer(c, x, y, label, color, addr) {
    c.save();
    c.beginPath();
    c.moveTo(x - 10, y);
    c.lineTo(x, y);
    c.strokeStyle = color;
    c.lineWidth = 2.4;
    c.stroke();

    /* 三角形箭头 */
    c.beginPath();
    c.moveTo(x - 10, y);
    c.lineTo(x - 4, y - 4);
    c.lineTo(x - 4, y + 4);
    c.closePath();
    c.fillStyle = color;
    c.fill();

    c.fillStyle = color;
    c.font = 'bold 11px "Cascadia Code", monospace';
    c.textAlign = 'left';
    c.fillText(label, x + 6, y + 4);
    c.restore();
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.stack = {
    init: init,
    onShow: function () { if (ctx) render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

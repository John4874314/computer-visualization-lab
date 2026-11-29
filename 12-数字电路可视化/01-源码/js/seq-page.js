/**
 * 数字电路可视化 —— 时序电路页面
 * ============================================================
 * 核心可视化：CLK / D / Q 三条波形。看 Q 只在上升沿跟着 D 变。
 */
(function (global) {
  'use strict';

  var L = global.LogicAlgorithms;

  var state = {
    dSeq: [1, 0, 1, 1, 0],
    initQ: 0,
    modulus: 4
  };

  var cv, ctx;

  function init() {
    cv = document.getElementById('waveCanvas');
    ctx = cv.getContext('2d');

    document.getElementById('dSeqInput').addEventListener('input', function () {
      var s = this.value.replace(/[^01]/g, '').slice(0, 12);
      this.value = s;
      state.dSeq = s.split('').map(Number);
      document.getElementById('dSeqVal').textContent = s || '（空）';
      render();
    });

    document.getElementById('initQRange').addEventListener('input', function () {
      state.initQ = Number(this.value);
      document.getElementById('initQVal').textContent = state.initQ;
      render();
    });

    document.getElementById('modRange').addEventListener('input', function () {
      state.modulus = Number(this.value);
      document.getElementById('modVal').textContent = state.modulus;
      renderFSM();
    });

    render();
    renderFSM();
  }

  function render() {
    var trace = L.simulateDFlipFlop(state.dSeq, state.initQ);
    renderTable(trace);
    drawWave(trace);
  }

  /* ---------- 采样结果表 ---------- */
  function renderTable(trace) {
    var body = document.getElementById('dffBody');
    var html = '';

    trace.forEach(function (t) {
      var cls = t.q === 1 ? 'ok' : 'blue';
      html += '<tr>' +
        '<td class="num">' + t.cycle + '</td>' +
        '<td class="num">' + (t.d === null ? '—' : t.d) + '</td>' +
        '<td class="num" style="font-weight:700">' + t.q + '</td>' +
        '<td class="txt" style="font-size:11px">' + esc(t.note) + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;

    /* 统计：Q 变了多少次 */
    var flips = 0;
    for (var i = 1; i < trace.length; i++) {
      if (trace[i].q !== trace[i - 1].q) flips++;
    }

    var v = document.getElementById('dffVerdict');
    v.className = 'verdict info';
    v.innerHTML = state.dSeq.length + ' 个时钟周期里，Q 翻转了 <strong>' +
      flips + '</strong> 次。' +
      'D 只在<strong>上升沿</strong>被采样 —— 这就是「时钟同步」的含义：' +
      '所有触发器在同一时刻一起动作，其他时间电路在自由传播但不影响状态。';
  }

  /* ---------- 波形 ---------- */
  function drawWave(trace) {
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    var n = state.dSeq.length;
    if (n === 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '13px "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('输入 D 序列后显示波形', W / 2, H / 2);
      return;
    }

    var padL = 76, padR = 30, padT = 40;
    var plotW = W - padL - padR;

    /* 三行：CLK / D / Q */
    var rows = ['CLK', 'D', 'Q'];
    var rowH = 62;
    var gap = 12;

    /* 每个时钟周期占一格宽 */
    var cellW = plotW / n;

    var colors = { CLK: '#1d4ed8', D: '#64748b', Q: '#15803d' };

    rows.forEach(function (name, ri) {
      var baseY = padT + ri * (rowH + gap);
      var hiY = baseY + 14;
      var loY = baseY + rowH - 14;

      /* 行标签 */
      ctx.fillStyle = colors[name];
      ctx.font = 'bold 11.5px "Cascadia Code", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(name, padL - 12, (hiY + loY) / 2 + 4);

      /* 基线 */
      ctx.strokeStyle = '#f1f5f9';
      ctx.lineWidth = 1;
      [hiY, loY].forEach(function (y) {
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();
      });

      /* 波形：CLK 单独处理（方波），D 与 Q 按电平逐格画 */
      if (name === 'CLK') {
        /* 每个周期一个完整方波：前 40% 高电平，后 60% 低电平。
           注意 strokeStyle / lineWidth 必须在每个 beginPath 之后重设 ——
           第一版漏了这一步，CLK 沿用了上一行的样式，画出来是一条浅灰细线。 */
        for (var ci = 0; ci < n; ci++) {
          var cx1 = padL + ci * cellW;
          var cx2 = cx1 + cellW;
          var mid = cx1 + cellW * 0.4;

          ctx.beginPath();
          ctx.strokeStyle = colors.CLK;
          ctx.lineWidth = 2.4;
          ctx.lineJoin = 'round';

          ctx.moveTo(cx1, loY);
          ctx.lineTo(cx1, hiY);   /* 上升沿 */
          ctx.lineTo(mid, hiY);   /* 高电平段 */
          ctx.lineTo(mid, loY);   /* 下降沿 */
          ctx.lineTo(cx2, loY);   /* 低电平段 */
          ctx.stroke();
        }
      } else {
        ctx.beginPath();
        ctx.strokeStyle = colors[name];
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';

        for (var i = 0; i < n; i++) {
          var x1 = padL + i * cellW;
          var x2 = x1 + cellW;

          var val = (name === 'D') ? state.dSeq[i] : trace[i + 1].q;
          var y = val ? hiY : loY;

          if (i === 0) {
            ctx.moveTo(x1, y);
          } else {
            var prevVal = (name === 'D') ? state.dSeq[i - 1] : trace[i].q;
            var prevY = prevVal ? hiY : loY;
            ctx.lineTo(x1, prevY);
            ctx.lineTo(x1, y);
          }
          ctx.lineTo(x2, y);
        }
        ctx.stroke();
      }

      /* 上升沿标记（CLK 行） */
      if (name === 'CLK') {
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        for (var k = 0; k < n; k++) {
          var xk = padL + k * cellW;
          ctx.beginPath();
          ctx.moveTo(xk, padT - 6);
          ctx.lineTo(xk, padT + 3 * (rowH + gap) - gap);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
    });

    /* 标题 */
    ctx.fillStyle = '#1f2937';
    ctx.font = 'bold 12px "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('虚线 = 时钟上升沿（Q 只在这些时刻采样 D）', padL, 22);

    /* 横轴周期编号 */
    ctx.fillStyle = '#6b7280';
    ctx.font = '10px "Cascadia Code", monospace';
    ctx.textAlign = 'center';
    for (var c = 0; c < n; c++) {
      ctx.fillText(String(c + 1), padL + c * cellW + cellW / 2,
        padT + 3 * (rowH + gap) + 6);
    }
    ctx.fillText('周期', padL + plotW / 2, padT + 3 * (rowH + gap) + 22);
  }

  /* ---------- 状态机 ---------- */
  function renderFSM() {
    var fsm = L.counterFSM(state.modulus);
    var body = document.getElementById('fsmBody');
    var html = '';

    fsm.states.forEach(function (s) {
      html += '<tr>' +
        '<td class="num">' + s.id + '</td>' +
        '<td style="font-family:var(--mono);font-weight:700">' + s.bin + '</td>' +
        '<td class="num">' + s.next + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;

    var v = document.getElementById('fsmVerdict');
    v.className = 'verdict ok';
    v.innerHTML = '模 <strong>' + state.modulus + '</strong> 计数器需要 <strong>' +
      fsm.bits + '</strong> 位编码（2^' + fsm.bits + ' = ' + (1 << fsm.bits) +
      ' ≥ ' + state.modulus + '）。' +
      '最后一个状态 <strong>' + (state.modulus - 1) + '</strong> 的下一个是 ' +
      '<strong>0</strong> —— 这就是「回绕」，靠组合逻辑检测最大状态后清零实现。';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.seq = {
    init: init,
    onShow: function () { render(); renderFSM(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 体系结构与汇编可视化 —— 乱序执行页面
 * ============================================================
 * 核心可视化：同一段程序的顺序 / 乱序两条时序条，
 * 横向是周期，每条指令一根柱子，能直接看出哪里在等、哪里填满了。
 */
(function (global) {
  'use strict';

  var P = global.PipelineAlgorithms;

  var state = {
    data: null,
    hazard: 'reorder'
  };

  var cv, ctx;

  function init() {
    cv = document.getElementById('oooCanvas');
    ctx = cv.getContext('2d');

    /* 程序表 */
    var body = document.getElementById('oooProgBody');
    var html = '';
    P.OOO_PROGRAM.forEach(function (ins, i) {
      html += '<tr>' +
        '<td class="num">' + (i + 1) + '</td>' +
        '<td style="font-family:var(--mono);font-size:11.5px">' +
        ins.op + ' ' + ins.dest + ', ' + ins.srcs.join(', ') + '</td>' +
        '<td class="num">' + ins.latency + '</td>' +
        '<td class="txt" style="font-size:11px">' + esc(ins.desc) + '</td>' +
        '</tr>';
    });
    body.innerHTML = html;

    /* 存储层次表 */
    var mem = document.getElementById('memBody');
    var mh = '';
    P.MEMORY_LATENCY.forEach(function (m) {
      var cls = m.cycles <= 4 ? 'ok' : (m.cycles <= 40 ? 'warn' : 'danger');
      mh += '<tr><td class="txt">' + m.name + '</td>' +
        '<td class="num"><span class="tag ' + cls + '">' + m.cycles.toLocaleString() + '</span></td>' +
        '<td class="txt" style="font-size:11px">' + m.human + '</td></tr>';
    });
    mem.innerHTML = mh;

    document.getElementById('btnHzStall').addEventListener('click', function () { setHazard('stall'); });
    document.getElementById('btnHzForward').addEventListener('click', function () { setHazard('forward'); });
    document.getElementById('btnHzReorder').addEventListener('click', function () { setHazard('reorder'); });

    state.data = P.compareOOO(P.OOO_PROGRAM);
    render();
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  function setHazard(s) {
    state.hazard = s;
    renderHazard();
  }

  function render() {
    renderStats();
    renderHazard();
    draw();
  }

  function renderStats() {
    var d = state.data;
    document.getElementById('stInOrder').textContent = d.inOrder.totalCycles;
    document.getElementById('stOoO').textContent = d.outOfOrder.totalCycles;
    document.getElementById('stSaved').textContent = d.saved + ' 周期';
    document.getElementById('stSpeedup').textContent = d.speedup.toFixed(2) + '×';

    document.getElementById('oooHint').textContent =
      '顺序 ' + d.inOrder.totalCycles + ' → 乱序 ' + d.outOfOrder.totalCycles + ' 周期';

    /* 哪条指令实际提前了 */
    var advanced = [];
    d.outOfOrder.timeline.forEach(function (t, i) {
      var inOrderStart = d.inOrder.timeline[i].start;
      if (t.start < inOrderStart) advanced.push(t.op + '（提前 ' + (inOrderStart - t.start) + '）');
    });

    var v = document.getElementById('oooVerdict');
    if (advanced.length) {
      v.className = 'verdict ok';
      v.innerHTML = '乱序让 <strong>' + advanced.join('、') +
        '</strong> 提前执行，节省 <strong>' + d.saved + '</strong> 个周期（' +
        d.speedup.toFixed(2) + '×）。提交仍按程序序，外部看到的语义不变。';
    } else {
      v.className = 'verdict info';
      v.innerHTML = '这段程序乱序收益有限 —— 说明依赖性太强，没有可以填空档的独立指令。';
    }
  }

  function renderHazard() {
    var h = P.hazardCost(state.hazard);
    var box = document.getElementById('hazardBox');

    var rows = ['stall', 'forward', 'reorder'].map(function (k) {
      var r = P.hazardCost(k);
      var isCur = k === state.hazard;
      return '<div class="cmp-row"' + (isCur ? ' style="font-weight:700"' : '') + '>' +
        '<div class="name">' + r.strategy + '</div>' +
        '<div class="cmp-track"><div class="cmp-fill" style="width:' +
        (r.cycles / 12 * 100) + '%;background:' +
        (isCur ? '#0f766e' : '#cbd5e1') + '"></div></div>' +
        '<div class="num">' + r.cycles + '</div></div>';
    });

    box.innerHTML = rows.join('') +
      '<div style="font-size:12px;color:var(--text-dim);margin-top:8px;line-height:1.55">' +
      '当前：<strong>' + h.strategy + '</strong>，' + h.cycles +
      ' 周期，' + h.bubbles + ' 个气泡。</div>';
  }

  /* ---------- 时序条 ---------- */
  function draw() {
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    var d = state.data;
    var maxCycle = d.inOrder.totalCycles;
    var padL = 130, padR = 24, padT = 44, padB = 30;
    var plotW = W - padL - padR;
    var rowH = 26;
    var groupH = rowH * 5 + 26;

    function xOf(cycle) { return padL + plotW * cycle / maxCycle; }

    /* 两组：顺序 / 乱序 */
    [d.inOrder, d.outOfOrder].forEach(function (group, gi) {
      var top = padT + gi * (groupH + 20);

      /* 组标题 */
      ctx.fillStyle = gi === 0 ? '#0f766e' : '#0284c7';
      ctx.font = 'bold 12px "PingFang SC", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(group.mode + '（' + group.totalCycles + ' 周期）', 8, top - 8);

      /* 周期网格 */
      ctx.strokeStyle = '#f1f5f9';
      ctx.lineWidth = 1;
      for (var c = 0; c <= maxCycle; c++) {
        var x = xOf(c);
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + rowH * group.timeline.length);
        ctx.stroke();
      }

      group.timeline.forEach(function (t, ti) {
        var y = top + ti * rowH;

        /* 指令名 */
        ctx.fillStyle = '#374151';
        ctx.font = '10.5px "Cascadia Code", monospace';
        ctx.textAlign = 'right';
        ctx.fillText(t.op + ' ' + t.dest, padL - 10, y + rowH * 0.62);

        /* 发射点 */
        var issueX = xOf(t.issued !== undefined ? t.issued : t.start);

        /* 执行条 */
        var x1 = xOf(t.start);
        var x2 = xOf(t.end);

        if (t.stalled && gi === 1) {
          /* 等依赖的部分标红 */
          ctx.beginPath();
          ctx.rect(issueX + 1, y + 5, x1 - issueX - 1, rowH - 10);
          ctx.fillStyle = '#fee2e2';
          ctx.fill();
        }

        ctx.beginPath();
        ctx.rect(x1, y + 5, Math.max(2, x2 - x1), rowH - 10);
        ctx.fillStyle = gi === 0 ? '#0f766e' : '#0284c7';
        ctx.fill();

        /* 提交标记（乱序组） */
        if (gi === 1 && t.committed !== undefined) {
          var cxp = xOf(t.committed);
          ctx.beginPath();
          ctx.moveTo(cxp, y + 3);
          ctx.lineTo(cxp, y + rowH - 3);
          ctx.strokeStyle = '#a16207';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      });
    });

    /* 横轴 */
    var axisY = padT + 2 * (groupH + 20) - 14;
    ctx.fillStyle = '#545d6b';
    ctx.font = '10px "Cascadia Code", monospace';
    ctx.textAlign = 'center';
    for (var k = 0; k <= maxCycle; k += 2) {
      ctx.fillText(k, xOf(k), axisY);
    }
    ctx.fillText('周期', padL + plotW / 2, H - 4);

    /* 标题提示 */
    ctx.fillStyle = '#6b7280';
    ctx.font = '10.5px "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('橙色竖线 = 提交时刻（乱序组）', padL, 16);
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.ooo = {
    init: init,
    onShow: function () { if (ctx) { renderStats(); draw(); } }
  };

})(typeof window !== 'undefined' ? window : globalThis);

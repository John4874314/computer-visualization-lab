/**
 * 体系结构与汇编可视化 —— 分支预测页面
 * ============================================================
 * 核心可视化：逐条预测结果（T/N 位串 + 预测错误标红）+ 策略对比柱状图
 */
(function (global) {
  'use strict';

  var P = global.PipelineAlgorithms;

  var state = {
    patternId: 'loop',
    initState: 1,
    depth: 20,
    ratio: 20,
    result: null
  };

  var cvStrategy, ctxStrategy, cvCost, ctxCost, cvFsm, ctxFsm;

  function init() {
    cvStrategy = document.getElementById('strategyCanvas');
    ctxStrategy = cvStrategy.getContext('2d');
    cvCost = document.getElementById('costCanvas');
    ctxCost = cvCost.getContext('2d');
    cvFsm = document.getElementById('fsmCanvas');
    ctxFsm = cvFsm.getContext('2d');

    var sel = document.getElementById('patternSel');
    P.makePatterns(40).forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      sel.appendChild(o);
    });
    sel.value = state.patternId;
    sel.addEventListener('change', function () {
      state.patternId = sel.value;
      recompute();
    });

    document.getElementById('initRange').addEventListener('input', function () {
      state.initState = Number(this.value);
      document.getElementById('initVal').textContent = P.STATES[state.initState].name;
      recompute();
    });

    document.getElementById('depthRange').addEventListener('input', function () {
      state.depth = Number(this.value);
      document.getElementById('depthVal').textContent = state.depth;
      recompute();
    });

    document.getElementById('ratioRange').addEventListener('input', function () {
      state.ratio = Number(this.value);
      document.getElementById('ratioVal').textContent = state.ratio + '%';
      recompute();
    });

    document.getElementById('markMiss').addEventListener('change', render);

    recompute();
  }

  function currentPattern() {
    var list = P.makePatterns(40);
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === state.patternId) return list[i];
    }
    return list[0];
  }

  function recompute() {
    var pat = currentPattern();
    state.result = P.simulatePredictor(pat.taken, state.initState);
    state.pattern = pat;
    render();
  }

  function render() {
    renderBits();
    renderStats();
    drawStrategy();
    drawCost();
    drawFsm();
  }

  /* ---------- 逐条位串 ---------- */
  function renderBits() {
    var box = document.getElementById('branchBits');
    var mark = document.getElementById('markMiss').checked;
    var html = '<div class="bits-strip">';

    state.result.history.forEach(function (h) {
      var cls = 'bp-cell';
      if (h.actual) cls += ' taken';
      if (h.hit) cls += ' hit';
      if (!h.hit && mark) cls += ' miss';
      html += '<div class="' + cls + '" title="第 ' + (h.index + 1) +
        ' 条：预测' + (h.predicted ? '跳' : '不跳') +
        '，实际' + (h.actual ? '跳' : '不跳') + '">' +
        (h.actual ? 'T' : 'N') + '</div>';
    });

    html += '</div>';
    box.innerHTML = html;

    document.getElementById('branchHint').textContent =
      '准确率 ' + (state.result.accuracy * 100).toFixed(1) +
      '% · 错 ' + (state.result.total - state.result.correct) + ' 次';
  }

  function renderStats() {
    var acc = state.result.accuracy;
    document.getElementById('stAcc').textContent = (acc * 100).toFixed(1) + '%';

    var cost = P.branchCost(state.depth, acc, state.ratio / 100);
    document.getElementById('stPenalty').textContent = cost.penaltyPerK.toFixed(0);
    document.getElementById('stCPI').textContent = cost.cpi.toFixed(2);

    var v = document.getElementById('branchVerdict');
    if (acc > 0.9) {
      v.className = 'verdict ok';
      v.innerHTML = '准确率 <strong>' + (acc * 100).toFixed(1) +
        '%</strong>，深度 ' + state.depth + '、分支占比 ' + state.ratio +
        '% 时每千条浪费 <strong>' + cost.penaltyPerK.toFixed(0) +
        '</strong> 周期，CPI 从 1.00 涨到 ' + cost.cpi.toFixed(2) + '。';
    } else {
      v.className = 'verdict warn';
      v.innerHTML = '准确率只有 <strong>' + (acc * 100).toFixed(1) +
        '%</strong>，每千条浪费 <strong>' + cost.penaltyPerK.toFixed(0) +
        '</strong> 周期。这个模式下预测器几乎没帮上忙 —— 换成「循环」看看差别。';
    }
  }

  /* ---------- 策略对比 ---------- */
  function drawStrategy() {
    var strategies = P.comparePredictors(state.pattern.taken);
    var W = cvStrategy.width, H = cvStrategy.height;

    ctxStrategy.clearRect(0, 0, W, H);
    ctxStrategy.fillStyle = '#ffffff';
    ctxStrategy.fillRect(0, 0, W, H);

    var padL = 150, padR = 80, padT = 30, padB = 20;
    var plotW = W - padL - padR;
    var rowH = (H - padT - padB) / strategies.length;

    strategies.forEach(function (s, i) {
      var y = padT + i * rowH + rowH / 2;

      /* 名称 */
      ctxStrategy.fillStyle = '#374151';
      ctxStrategy.font = '11.5px "PingFang SC", sans-serif';
      ctxStrategy.textAlign = 'right';
      ctxStrategy.fillText(s.name, padL - 12, y + 4);

      /* 轨道 */
      ctxStrategy.beginPath();
      ctxStrategy.rect(padL, y - 9, plotW, 18);
      ctxStrategy.fillStyle = '#f1f5f9';
      ctxStrategy.fill();

      /* 填充 */
      var w = plotW * s.accuracy;
      var isDynamic = (s.id === 'bit2');
      ctxStrategy.beginPath();
      ctxStrategy.rect(padL, y - 9, Math.max(2, w), 18);
      ctxStrategy.fillStyle = isDynamic ? '#0f766e' : '#0284c7';
      ctxStrategy.fill();

      /* 百分比 */
      ctxStrategy.fillStyle = '#374151';
      ctxStrategy.font = 'bold 11px "Cascadia Code", monospace';
      ctxStrategy.textAlign = 'left';
      ctxStrategy.fillText((s.accuracy * 100).toFixed(1) + '%', padL + plotW + 10, y + 4);
    });

    /* 标题 */
    ctxStrategy.fillStyle = '#1f2937';
    ctxStrategy.font = 'bold 12px "PingFang SC", sans-serif';
    ctxStrategy.textAlign = 'left';
    ctxStrategy.fillText('同一组分支下，各策略的准确率', padL, 18);
  }

  /* ---------- 代价曲线 ---------- */
  function drawCost() {
    var W = cvCost.width, H = cvCost.height;

    ctxCost.clearRect(0, 0, W, H);
    ctxCost.fillStyle = '#ffffff';
    ctxCost.fillRect(0, 0, W, H);

    var padL = 56, padR = 58, padT = 26, padB = 34;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;

    /* 三条线：准确率 90% / 95% / 99% */
    var curves = [
      { acc: 0.90, color: '#be123c', label: '90%' },
      { acc: 0.95, color: '#a16207', label: '95%' },
      { acc: 0.99, color: '#0f766e', label: '99%' }
    ];

    var maxPenalty = 0;
    curves.forEach(function (c) {
      for (var d = 5; d <= 40; d += 5) {
        var p = P.branchCost(d, c.acc, state.ratio / 100).penaltyPerK;
        maxPenalty = Math.max(maxPenalty, p);
      }
    });
    maxPenalty = Math.max(1, maxPenalty);

    /* 网格 */
    ctxCost.strokeStyle = '#f1f5f9';
    ctxCost.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var gy = padT + plotH - plotH * g / 4;
      ctxCost.beginPath();
      ctxCost.moveTo(padL, gy);
      ctxCost.lineTo(W - padR, gy);
      ctxCost.stroke();

      ctxCost.fillStyle = '#6b7280';
      ctxCost.font = '10px "Cascadia Code", monospace';
      ctxCost.textAlign = 'right';
      ctxCost.fillText(Math.round(maxPenalty * g / 4), padL - 8, gy + 4);
    }

    /* 曲线 */
    curves.forEach(function (c) {
      ctxCost.beginPath();
      var first = true;
      for (var d = 5; d <= 40; d++) {
        var p = P.branchCost(d, c.acc, state.ratio / 100).penaltyPerK;
        var x = padL + plotW * (d - 5) / 35;
        var y = padT + plotH - plotH * (p / maxPenalty);
        if (first) { ctxCost.moveTo(x, y); first = false; }
        else ctxCost.lineTo(x, y);
      }
      ctxCost.strokeStyle = c.color;
      ctxCost.lineWidth = 2.4;
      ctxCost.stroke();

      /* 末端标签 */
      var lastP = P.branchCost(40, c.acc, state.ratio / 100).penaltyPerK;
      ctxCost.fillStyle = c.color;
      ctxCost.font = 'bold 11px "PingFang SC", sans-serif';
      ctxCost.textAlign = 'left';
      ctxCost.fillText(c.label, W - padR + 2, padT + plotH - plotH * (lastP / maxPenalty) + 4);
    });

    /* 当前参数标记 */
    var curP = P.branchCost(state.depth, state.result.accuracy, state.ratio / 100).penaltyPerK;
    var cx = padL + plotW * (state.depth - 5) / 35;
    var cy = padT + plotH - plotH * (curP / maxPenalty);

    ctxCost.beginPath();
    ctxCost.arc(cx, cy, 6, 0, Math.PI * 2);
    ctxCost.fillStyle = '#0f766e';
    ctxCost.fill();
    ctxCost.strokeStyle = '#fff';
    ctxCost.lineWidth = 2;
    ctxCost.stroke();

    /* 坐标轴 */
    ctxCost.fillStyle = '#545d6b';
    ctxCost.font = '10.5px "PingFang SC", sans-serif';
    ctxCost.textAlign = 'center';
    for (var d2 = 5; d2 <= 40; d2 += 7) {
      ctxCost.fillText(d2, padL + plotW * (d2 - 5) / 35, padT + plotH + 16);
    }
    ctxCost.fillText('流水线深度', padL + plotW / 2, H - 4);

    ctxCost.save();
    ctxCost.translate(12, padT + plotH / 2);
    ctxCost.rotate(-Math.PI / 2);
    ctxCost.textAlign = 'center';
    ctxCost.fillText('每千条浪费周期', 0, 0);
    ctxCost.restore();
  }

  /* ---------- 2 bit 状态机 ---------- */
  function drawFsm() {
    var W = cvFsm.width, H = cvFsm.height;
    ctxFsm.clearRect(0, 0, W, H);
    ctxFsm.fillStyle = '#ffffff';
    ctxFsm.fillRect(0, 0, W, H);

    /* 四个状态横向排开 */
    var states = [
      { id: 0, label: '强不跳', code: '00' },
      { id: 1, label: '弱不跳', code: '01' },
      { id: 2, label: '弱跳', code: '10' },
      { id: 3, label: '强跳', code: '11' }
    ];

    var r = 26;
    var gap = (W - 40) / 4;
    var cy = H / 2;

    var curState = state.result.history.length
      ? state.result.history[state.result.history.length - 1].stateAfter
      : state.initState;

    states.forEach(function (s, i) {
      var cx = 20 + gap * i + gap / 2;

      ctxFsm.beginPath();
      ctxFsm.arc(cx, cy, r, 0, Math.PI * 2);
      ctxFsm.fillStyle = (s.id === curState) ? P.STATES[s.id].color : '#f1f5f9';
      ctxFsm.fill();
      ctxFsm.strokeStyle = P.STATES[s.id].color;
      ctxFsm.lineWidth = (s.id === curState) ? 3 : 1.6;
      ctxFsm.stroke();

      ctxFsm.fillStyle = (s.id === curState) ? '#fff' : '#374151';
      ctxFsm.font = 'bold 11px "PingFang SC", sans-serif';
      ctxFsm.textAlign = 'center';
      ctxFsm.fillText(s.label, cx, cy - 2);

      ctxFsm.font = '9.5px "Cascadia Code", monospace';
      ctxFsm.fillText(s.code, cx, cy + 11);
    });

    /* 箭头：跳转向右，不跳向左 */
    for (var i = 0; i < 3; i++) {
      var x1 = 20 + gap * i + gap / 2 + r + 2;
      var x2 = 20 + gap * (i + 1) + gap / 2 - r - 2;

      ctxFsm.beginPath();
      ctxFsm.moveTo(x1, cy - 6);
      ctxFsm.lineTo(x2, cy - 6);
      ctxFsm.strokeStyle = '#047857';
      ctxFsm.lineWidth = 1.8;
      ctxFsm.stroke();

      ctxFsm.beginPath();
      ctxFsm.moveTo(x2, cy - 6);
      ctxFsm.lineTo(x2 - 5, cy - 10);
      ctxFsm.lineTo(x2 - 5, cy - 2);
      ctxFsm.closePath();
      ctxFsm.fillStyle = '#047857';
      ctxFsm.fill();

      ctxFsm.fillStyle = '#047857';
      ctxFsm.font = '9.5px "PingFang SC", sans-serif';
      ctxFsm.textAlign = 'center';
      ctxFsm.fillText('跳', (x1 + x2) / 2, cy - 10);
    }

    for (var j = 3; j > 0; j--) {
      var a1 = 20 + gap * j + gap / 2 - r - 2;
      var a2 = 20 + gap * (j - 1) + gap / 2 + r + 2;

      ctxFsm.beginPath();
      ctxFsm.moveTo(a1, cy + 8);
      ctxFsm.lineTo(a2, cy + 8);
      ctxFsm.strokeStyle = '#be123c';
      ctxFsm.lineWidth = 1.8;
      ctxFsm.stroke();

      ctxFsm.beginPath();
      ctxFsm.moveTo(a2, cy + 8);
      ctxFsm.lineTo(a2 + 5, cy + 4);
      ctxFsm.lineTo(a2 + 5, cy + 12);
      ctxFsm.closePath();
      ctxFsm.fillStyle = '#be123c';
      ctxFsm.fill();

      ctxFsm.fillStyle = '#be123c';
      ctxFsm.font = '9.5px "PingFang SC", sans-serif';
      ctxFsm.textAlign = 'center';
      ctxFsm.fillText('不跳', (a1 + a2) / 2, cy + 22);
    }

    ctxFsm.fillStyle = '#1f2937';
    ctxFsm.font = 'bold 11px "PingFang SC", sans-serif';
    ctxFsm.textAlign = 'left';
    ctxFsm.fillText('两跳一不跳：迁移要错两次才翻面', 10, 16);
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.branch = {
    init: init,
    onShow: function () {
      if (ctxStrategy) { drawStrategy(); drawCost(); drawFsm(); }
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 编译器后端与优化 —— 指令调度页面
 */
(function (global) {
  'use strict';

  var C = global.CompilerAlgorithms;

  var WIDTHS = [1, 2, 4, 6];

  var state = {
    widthIdx: 2,       /* 默认 4 */
    chain: null,
    parallel: null
  };

  function init() {
    document.getElementById('widthRange').addEventListener('input', function () {
      state.widthIdx = Number(this.value);
      document.getElementById('widthVal').textContent = WIDTHS[state.widthIdx];
      reschedule();
    });

    document.getElementById('btnResched').addEventListener('click', reschedule);

    document.getElementById('widthVal').textContent = WIDTHS[state.widthIdx];
    reschedule();
  }

  function reschedule() {
    var w = WIDTHS[state.widthIdx];

    /* 每次都要新的指令对象 —— buildDependencyGraph 会给它们加 _idx */
    var demos = C.dependencyDemos();
    state.chain = demos.chain;
    state.parallel = demos.parallel;

    /* 用当前宽度重跑 */
    state.chain = C.listSchedule(JSON.parse(JSON.stringify(demos.chain.instrs)), { width: w });
    state.parallel = C.listSchedule(JSON.parse(JSON.stringify(demos.parallel.instrs)), { width: w });

    /* 两张甘特图共用同一把尺子 ——
       否则 12 周期和 3 周期会被各自拉伸到满宽，看起来一样长，完全误导。 */
    var commonMax = Math.max(state.chain.totalCycles, state.parallel.totalCycles);

    renderGantt('chainGantt', 'chainIns', state.chain, 'chain', 'chainHint', commonMax);
    renderGantt('parGantt', 'parIns', state.parallel, 'par', 'parHint', commonMax);
    renderCompare();
    renderEdges();
  }

  /* ---------- 甘特图 ---------- */
  function renderGantt(ganttId, insId, r, kind, hintId, commonMax) {
    var box = document.getElementById(ganttId);
    /* 轨道长度用 commonMax（两张图一致），空白部分表示「提前完成」 */
    var total = commonMax || r.totalCycles || 1;

    document.getElementById(hintId).textContent =
      r.totalCycles + ' 周期 · 关键路径 ' + r.criticalPath;

    var html = '';

    r.instrs.forEach(function (ins, i) {
      var start = r.startCycle[i];
      var finish = r.finishCycle[i];
      var lat = (C.LATENCY[ins.op] !== undefined ? C.LATENCY[ins.op] : 1);

      html += '<div class="gantt-row">' +
        '<span class="gr-label">' + esc(ins.dst || ins.op) + '</span>' +
        '<span class="gantt-track">';

      for (var c = 0; c < total; c++) {
        var isRun = c >= start && c < finish;
        var cls = 'gantt-cell';
        if (isRun) {
          cls += ' run' + (kind === 'chain' ? ' chain' : '');
        } else if (kind === 'par' && c >= r.totalCycles && c < total) {
          /* 独立指令提前结束的那一段：用浅色标出来，视觉上「这块没用上」 */
          cls += ' done';
        }
        var txt = (isRun && c === start) ? ins.op : '';
        html += '<span class="' + cls + '">' + txt + '</span>';
      }

      html += '</span></div>';
    });

    /* 坐标轴 */
    var axis = '<div class="gantt-axis">';
    for (var c2 = 0; c2 < total; c2++) {
      axis += '<span>' + (c2 % 4 === 0 ? c2 : '') + '</span>';
    }
    axis += '</div>';
    /* 图例：标出「实际用了 N 周期」 */

    box.innerHTML = html + axis;

    /* 指令列表 */
    var list = '';
    r.instrs.forEach(function (ins, i) {
      var opCls = 'op-' + (ins.op === 'const' ? 'const' : ins.op);
      list += '<div class="ins-row">' +
        '<span class="ir-op ' + opCls + '">' + esc(ins.op) + '</span>' +
        '<span class="ir-text">' + esc(ins.label || instrText(ins)) + '</span>' +
        '<span class="ir-cyc">' + r.startCycle[i] + '→' + r.finishCycle[i] +
        '</span></div>';
    });
    document.getElementById(insId).innerHTML = list;
  }

  function instrText(ins) {
    if (ins.op === 'const') return ins.dst + ' = ' + ins.value;
    var sym = { add: '+', sub: '-', mul: '*', div: '/' };
    var opText = sym[ins.op] || ins.op;
    return ins.dst + ' = ' + (ins.src || []).join(' ' + opText + ' ');
  }

  /* ---------- 对比 ---------- */
  function renderCompare() {
    var c = state.chain;
    var p = state.parallel;
    var box = document.getElementById('schedCmp');

    box.innerHTML =
      '<div class="bigcmp-box bad">' +
      '<div class="bc-title">链式依赖</div>' +
      '<div class="bc-num" style="color:#991b1b">' + c.totalCycles + '</div>' +
      '<div class="bc-sub">周期（关键路径 ' + c.criticalPath + '）</div>' +
      '</div>' +
      '<div class="bigcmp-box good">' +
      '<div class="bc-title">独立指令</div>' +
      '<div class="bc-num" style="color:#15803d">' + p.totalCycles + '</div>' +
      '<div class="bc-sub">周期（关键路径 ' + p.criticalPath + '）</div>' +
      '</div>';

    var v = document.getElementById('schedVerdict');
    var ratio = p.totalCycles ? c.totalCycles / p.totalCycles : 0;

    v.className = 'verdict warn';
    v.innerHTML = '同样 <strong>' + c.instrs.length + ' 条乘法</strong>，' +
      '发射宽度 <strong>' + WIDTHS[state.widthIdx] + '</strong>：<br>' +
      '链式 <strong>' + c.totalCycles + '</strong> 周期，独立 <strong>' +
      p.totalCycles + '</strong> 周期 —— ' +
      '相差 <strong>' + ratio.toFixed(1) + ' 倍</strong>。<br>' +
      '链式的串行周期是 ' + c.serialCycles + '，调度后还是 ' +
      c.totalCycles + '：<strong>宽度对纯依赖链毫无帮助</strong>。<br>' +
      '<span style="font-size:11px">宽度只能让「同时可发的」并行；' +
      '关键路径是硬下界，任何调度都超不过它。</span>';
  }

  /* ---------- 依赖边 ---------- */
  function renderEdges() {
    var body = document.getElementById('edgeBody');
    var r = state.chain;
    var html = '';

    if (!r.edges.length) {
      html = '<tr><td colspan="4" style="color:var(--text-mute);font-size:11px">' +
        '没有依赖边 —— 这就是它快的原因</td></tr>';
    } else {
      r.edges.forEach(function (e) {
        html += '<tr>' +
          '<td class="txt">' + esc(r.instrs[e.from].dst) + '</td>' +
          '<td class="txt">' + esc(r.instrs[e.to].dst) + '</td>' +
          '<td><span class="tag ' + (e.type === 'RAW' ? 'bad' : 'warn') + '">' +
          e.type + '</span></td>' +
          '<td class="txt"><code>' + esc(e.var || '') + '</code></td>' +
          '</tr>';
      });
    }

    body.innerHTML = html;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.sched = {
    init: init,
    onShow: function () { reschedule(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

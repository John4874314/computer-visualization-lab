/**
 * 可观测性可视化 —— 链路追踪页面
 */
(function (global) {
  'use strict';

  var O = global.ObsAlgorithms;

  var state = {
    traceId: 'slowdb',
    showCritical: true,
    tree: null,
    cp: null,
    attr: null
  };

  /* 服务配色 */
  var SVC_COLOR = {
    gateway: '#0e7490',
    auth: '#0d9488',
    order: '#4338ca',
    inventory: '#7c3aed',
    payment: '#b45309',
    mysql: '#c2410c',
    user: '#15803d'
  };

  function init() {
    var sel = document.getElementById('traceSel');
    O.TRACES.forEach(function (t) {
      var o = document.createElement('option');
      o.value = t.id;
      o.textContent = t.name;
      sel.appendChild(o);
    });
    sel.value = state.traceId;
    sel.addEventListener('change', function () {
      state.traceId = sel.value;
      rebuild();
    });

    document.getElementById('showCritical').addEventListener('change', function () {
      state.showCritical = this.checked;
      renderWaterfall();
    });

    rebuild();
  }

  function currentTrace() {
    for (var i = 0; i < O.TRACES.length; i++) {
      if (O.TRACES[i].id === state.traceId) return O.TRACES[i];
    }
    return O.TRACES[0];
  }

  function rebuild() {
    var t = currentTrace();
    state.tree = O.buildSpanTree(t.spans);
    state.cp = O.criticalPath(state.tree);
    state.attr = O.selfTimeByService(state.tree);

    renderCriticalPath();
    renderAttribution();
    renderWaterfall();
    renderSpans();
  }

  /* ---------- 关键路径 ---------- */
  function renderCriticalPath() {
    var box = document.getElementById('cpBox');
    var cp = state.cp;
    var html = '';

    cp.path.forEach(function (n, i) {
      var indent = '　'.repeat(n.depth);
      html += '<div>' +
        '<span style="color:var(--text-mute)">' + (i + 1) + '.</span> ' +
        indent +
        '<span style="color:' + (SVC_COLOR[n.service] || '#64748b') +
        ';font-weight:700">' + esc(n.service) + '</span>' +
        '<span style="color:var(--text-dim)"> / ' + esc(n.op) + '</span> ' +
        '<span style="color:#dc2626;font-weight:700">' + n.dur + 'ms</span>' +
        '</div>';
    });

    box.innerHTML = html;

    document.getElementById('cpHint').textContent =
      cp.path.length + ' 层 · 占总时长 ' + (cp.total ? (cp.path[cp.path.length - 1].dur / cp.total * 100).toFixed(0) : 0) + '%';

    var v = document.getElementById('cpVerdict');
    var last = cp.path[cp.path.length - 1];
    var root = cp.path[0];

    v.className = 'verdict warn';
    v.innerHTML = '关键路径是从根一路选「结束最晚」的子 span 走到底。<br>' +
      '这条链路上，<strong>' + esc(last.service) + ' / ' + esc(last.op) +
      '</strong> 耗时 ' + last.dur + 'ms，占总时长 ' + root.dur + 'ms 的 ' +
      (last.dur / root.dur * 100).toFixed(0) + '%。<br>' +
      '优化其他分支对总耗时没有帮助 —— 只有缩短这条路径才有用。';
  }

  /* ---------- self time 归因 ---------- */
  function renderAttribution() {
    var box = document.getElementById('attrBox');
    var list = state.attr.list;
    var max = list.length ? list[0].self : 1;
    var html = '';

    list.forEach(function (x) {
      var w = max ? (x.self / max * 100) : 0;
      var color = SVC_COLOR[x.service] || '#64748b';

      html += '<div class="attr-row">' +
        '<span class="ar-svc" style="color:' + color + '">' + esc(x.service) + '</span>' +
        '<span class="ar-track"><span class="ar-fill" style="width:' +
        w.toFixed(1) + '%;background:' + color + '"></span></span>' +
        '<span class="ar-num">' + x.self + 'ms · ' +
        (x.selfPct * 100).toFixed(0) + '%</span>' +
        '</div>';
    });

    box.innerHTML = html;

    var top = list[0];
    var v = document.getElementById('attrVerdict');
    v.className = 'verdict info';
    v.innerHTML = '按 self time 排序，<strong>' + esc(top.service) + '</strong> 自己花了 ' +
      top.self + 'ms，占全部的 ' + (top.selfPct * 100).toFixed(0) + '%。<br>' +
      '这张表才是优化的第一张表 —— 它告诉你时间真正花在谁身上，' +
      '而不是被调用层级掩盖。';
  }

  /* ---------- 瀑布图 ---------- */
  function renderWaterfall() {
    var box = document.getElementById('waterfall');
    var tree = state.tree;
    var root = tree.roots[0];
    if (!root) { box.innerHTML = ''; return; }

    var total = root.dur;
    var cpIds = {};
    if (state.showCritical) {
      state.cp.path.forEach(function (n) { cpIds[n.id] = true; });
    }

    var html = '';
    tree.flat.forEach(function (n) {
      var leftPct = (n.start / total * 100);
      var wPct = Math.max(0.6, n.dur / total * 100);
      var color = SVC_COLOR[n.service] || '#64748b';
      var isCritical = cpIds[n.id];

      /* 标签放在条形内，太窄就放外面 */
      var label = wPct > 12 ? (n.service + ' ' + n.op) : '';

      html += '<div class="wf-row' + (isCritical ? ' critical' : '') + '">' +
        '<span class="wf-name" title="' + esc(n.service + ' / ' + n.op) + '">' +
        '　'.repeat(n.depth) + esc(n.op) + '</span>' +
        '<span class="wf-track">' +
        '<span class="wf-bar" style="left:' + leftPct.toFixed(2) + '%;width:' +
        wPct.toFixed(2) + '%;background:' + color + '">' +
        esc(label) + '</span></span>' +
        '<span class="wf-dur">' + n.dur + 'ms</span>' +
        '</div>';
    });

    box.innerHTML = html;

    document.getElementById('wfHint').textContent =
      tree.flat.length + ' 个 span · 总 ' + total + 'ms';
  }

  /* ---------- Span 明细 ---------- */
  function renderSpans() {
    var body = document.getElementById('spanBody');
    var tree = state.tree;
    var html = '';

    tree.flat.forEach(function (n) {
      var color = SVC_COLOR[n.service] || '#64748b';
      var selfColor = n.selfTime > n.dur * 0.5 ? '#b45309' : 'var(--text-dim)';

      html += '<tr>' +
        '<td>' +
        '<span style="color:' + color + ';font-weight:700;font-size:11px">' +
        esc(n.service) + '</span>' +
        '<span style="color:var(--text-mute);font-size:10px"> / </span>' +
        '<span style="font-size:11px">' + esc(n.op) + '</span>' +
        '</td>' +
        '<td class="num" style="font-size:10.5px">' + n.start + '</td>' +
        '<td class="num" style="font-weight:700">' + n.dur + '</td>' +
        '<td class="num" style="color:' + selfColor + ';font-weight:700">' +
        n.selfTime + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.trace = {
    init: init,
    onShow: function () { rebuild(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

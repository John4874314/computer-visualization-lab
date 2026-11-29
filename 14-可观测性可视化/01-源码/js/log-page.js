/**
 * 可观测性可视化 —— 日志页面
 */
(function (global) {
  'use strict';

  var O = global.ObsAlgorithms;

  var state = {
    count: 1000,
    seed: 42,
    headRate: 0.1,
    logs: [],
    dist: null,
    groups: null,
    sampling: null
  };

  function init() {
    bindRange('logCountRange', 'logCountVal', function (v) {
      state.count = v;
      regen();
    });

    bindRange('logSeedRange', 'logSeedVal', function (v) {
      state.seed = v;
      regen();
    });

    bindRange('headRateRange', 'headRateVal', function (v) {
      state.headRate = v / 100;
      renderSampling();
    }, function (v) { return v + '%'; });

    document.getElementById('btnRegenLogs').addEventListener('click', regen);

    regen();
  }

  function bindRange(id, labelId, cb, fmt) {
    var el = document.getElementById(id);
    var lb = document.getElementById(labelId);
    if (!el) return;

    el.addEventListener('input', function () {
      var v = Number(this.value);
      lb.textContent = fmt ? fmt(v) : v;
      cb(v);
    });
    lb.textContent = fmt ? fmt(Number(el.value)) : el.value;
  }

  function regen() {
    state.logs = O.generateLogs(state.count, { seed: state.seed });
    state.dist = O.levelDistribution(state.logs);
    state.groups = O.fingerprintGroups(state.logs);

    renderLevels();
    renderLogList();
    renderFingerprints();
    renderSampling();
  }

  /* ---------- 级别分布 ---------- */
  function renderLevels() {
    var body = document.getElementById('levelBody');
    var html = '';

    state.dist.rows.forEach(function (r) {
      if (r.count === 0) return;
      html += '<tr>' +
        '<td><span class="ll-level ' + r.level + '" style="display:inline-block;width:48px">' +
        r.level + '</span></td>' +
        '<td class="num" style="font-weight:700">' + r.count + '</td>' +
        '<td class="num">' + (r.pct * 100).toFixed(1) + '%</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  /* ---------- 日志流 ---------- */
  function renderLogList() {
    var box = document.getElementById('logList');
    var html = '';

    /* 只显示前 200 条，避免 DOM 过大 */
    var show = state.logs.slice(0, 200);

    show.forEach(function (l) {
      html += '<div class="log-line">' +
        '<span class="ll-time">' + l.time + '</span>' +
        '<span class="ll-level ' + l.level + '">' + l.level + '</span>' +
        '<span class="ll-msg">' + esc(l.msg) + '</span>' +
        '</div>';
    });

    if (state.logs.length > 200) {
      html += '<div style="padding:10px 12px;font-size:11px;color:var(--text-mute);' +
        'text-align:center">还有 ' + (state.logs.length - 200) + ' 条未显示</div>';
    }

    box.innerHTML = html;

    document.getElementById('logHint').textContent =
      state.logs.length + ' 条 · 显示前 ' + Math.min(200, state.logs.length);
  }

  /* ---------- 指纹聚合 ---------- */
  function renderFingerprints() {
    var box = document.getElementById('fpBox');
    var groups = state.groups;
    var max = groups.length ? groups[0].count : 1;
    var html = '';

    /* 只显示前 15 组 */
    groups.slice(0, 15).forEach(function (g) {
      var w = max ? (g.count / max * 100) : 0;
      var color = g.level === 'ERROR' || g.level === 'FATAL'
        ? 'background:linear-gradient(135deg,#dc2626,#991b1b)'
        : '';

      html += '<div class="fp-row">' +
        '<span class="ll-level ' + g.level + '" style="width:44px;flex:none">' +
        g.level + '</span>' +
        '<span class="fp-bar"><i style="width:' + w.toFixed(1) + '%;' + color + '"></i></span>' +
        '<span class="fp-count">' + g.count + '</span>' +
        '<span class="fp-text" title="' + esc(g.sample) + '">' +
        esc(g.fingerprint) + '</span>' +
        '</div>';
    });

    if (groups.length > 15) {
      html += '<div style="padding:8px 14px;font-size:11px;color:var(--text-mute)">' +
        '还有 ' + (groups.length - 15) + ' 组未显示</div>';
    }

    box.innerHTML = html;

    document.getElementById('fpHint').textContent =
      state.logs.length + ' 条 → ' + groups.length + ' 组';

    /* 错误集中度 */
    var errGroups = groups.filter(function (g) {
      return g.level === 'ERROR' || g.level === 'FATAL';
    });
    var errTotal = errGroups.reduce(function (s, g) { return s + g.count; }, 0);

    var v = document.getElementById('fpVerdict');
    if (errGroups.length) {
      v.className = 'verdict info';
      v.innerHTML = state.logs.length + ' 条日志聚成 <strong>' + groups.length +
        '</strong> 组，其中错误只有 <strong>' + errGroups.length + '</strong> 组' +
        '（共 ' + errTotal + ' 条）。<br>' +
        '这意味着排障时你只需要看这 ' + errGroups.length + ' 个问题，' +
        '而不是翻 ' + state.logs.length + ' 条日志。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = state.logs.length + ' 条日志聚成 ' + groups.length + ' 组，没有错误。';
    }
  }

  /* ---------- 采样对比 ---------- */
  function renderSampling() {
    var s = O.samplingStrategies(state.logs, { headRate: state.headRate });
    state.sampling = s;

    var body = document.getElementById('sampleBody');
    var html = '';

    s.strategies.forEach(function (st) {
      var recallCls = st.errorRecall >= 0.99 ? 'ok'
        : (st.errorRecall >= 0.5 ? 'warn' : 'bad');

      html += '<tr>' +
        '<td style="font-weight:600">' + esc(st.name) + '</td>' +
        '<td class="num">' + st.kept +
        '<span style="color:var(--text-mute);font-size:10px"> (' +
        (st.keptRatio * 100).toFixed(0) + '%)</span></td>' +
        '<td class="num"><span class="tag ' + recallCls + '">' +
        (st.errorRecall * 100).toFixed(0) + '%</span></td>' +
        '<td class="num" style="font-family:var(--mono);font-size:11px">' +
        (isFinite(st.costPerError) ? st.costPerError.toFixed(1) : '—') + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;

    var head = s.strategies[0];
    var tail = s.strategies[1];
    var v = document.getElementById('sampleVerdict');

    v.className = 'verdict warn';
    v.innerHTML = '总量 ' + s.total + ' 条，其中错误 ' + s.totalErrors + ' 条。<br>' +
      '头部采样保留 ' + head.kept + ' 条，但<strong>只捞到 ' +
      (head.errorRecall * 100).toFixed(0) + '% 的错误</strong>；<br>' +
      '尾部采样保留 ' + tail.kept + ' 条，<strong>错误全保留</strong>。<br>' +
      '「每错误成本」= 保留条数 ÷ 捞到的错误数 —— 越小越划算。' +
      '尾部采样只多花一点存储，换来全部错误。';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.log = {
    init: init,
    onShow: function () {
      renderLevels();
      renderLogList();
      renderFingerprints();
      renderSampling();
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);

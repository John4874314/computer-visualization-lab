/**
 * 分布式系统可视化 —— 选主与复制页面
 */
(function (global) {
  'use strict';

  var D = global.DistAlgorithms;

  var state = {
    cluster: null,
    nodeCount: 5,
    playing: false,
    timer: null,
    events: []
  };

  function init() {
    document.getElementById('nodeCountRange').addEventListener('input', function () {
      state.nodeCount = Number(this.value);
      document.getElementById('nodeCountVal').textContent = state.nodeCount;
      reset();
    });

    document.getElementById('btnRaftPlay').addEventListener('click', togglePlay);
    document.getElementById('btnRaftStep').addEventListener('click', function () {
      stepOnce();
      render();
    });
    document.getElementById('btnRaftReset').addEventListener('click', reset);
    document.getElementById('btnWrite').addEventListener('click', doWrite);

    reset();
  }

  function reset() {
    stopPlay();
    state.cluster = D.createCluster(state.nodeCount);
    state.events = [];
    render();
  }

  function stepOnce() {
    var ev = D.stepCluster(state.cluster);
    state.events = state.events.concat(ev);
    if (state.events.length > 80) state.events = state.events.slice(-80);
  }

  function togglePlay() {
    if (state.playing) { stopPlay(); return; }

    state.playing = true;
    document.getElementById('btnRaftPlay').textContent = '暂停';
    state.timer = setInterval(function () {
      stepOnce();
      render();
      /* 跑够 60 tick 自动停 */
      if (state.cluster.tick >= 60) stopPlay();
    }, 420);
  }

  function stopPlay() {
    state.playing = false;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    var b = document.getElementById('btnRaftPlay');
    if (b) b.textContent = '自动运行';
  }

  function doWrite() {
    var key = document.getElementById('writeKey').value.trim() || 'k';
    var val = document.getElementById('writeValue').value.trim() || '1';
    var r = D.clientWrite(state.cluster, key, val);

    var v = document.getElementById('writeVerdict');
    if (r.ok) {
      v.className = 'verdict ok';
      v.innerHTML = '写入已追加到 <strong>节点 ' + r.leader + '</strong> 的日志索引 ' +
        '<strong>' + r.index + '</strong>。' +
        '它现在还是<strong>未提交</strong>状态 —— 要等多数派持有才算提交。' +
        '点「单步」推进几拍。';
    } else {
      v.className = 'verdict danger';
      v.innerHTML = '写入失败：<strong>' + esc(r.error) + '</strong>';
    }

    render();
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    if (!state.cluster) return;

    renderNodes();
    renderEvents();
    renderKV();

    var c = state.cluster;
    var leaders = c.nodes.filter(function (n) { return n.role === D.ROLE.LEADER; });
    var leaderText = leaders.length
      ? 'leader = 节点 ' + leaders[0].id + '（term ' + leaders[0].term + '）'
      : '暂无 leader';

    document.getElementById('raftStatus').textContent =
      'tick ' + c.tick + ' · ' + leaderText;

    document.getElementById('raftHint').textContent =
      c.n + ' 节点 · 多数派 ' + D.majority(c.n) + ' · term 最高 ' +
      Math.max.apply(null, c.nodes.map(function (n) { return n.term; }));
  }

  function renderNodes() {
    var box = document.getElementById('nodesGrid');
    var c = state.cluster;
    var html = '';

    c.nodes.forEach(function (nd) {
      var cls = 'node-card';
      if (!nd.alive) cls += ' dead';
      else if (nd.role === D.ROLE.LEADER) cls += ' leader';
      else if (nd.role === D.ROLE.CANDIDATE) cls += ' candidate';

      var roleCls = nd.role === D.ROLE.LEADER ? 'leader'
        : (nd.role === D.ROLE.CANDIDATE ? 'candidate' : 'follower');
      var roleText = nd.role === D.ROLE.LEADER ? 'LEADER'
        : (nd.role === D.ROLE.CANDIDATE ? 'CANDID' : 'FOLLOW');

      /* 日志条 */
      var logs = '';
      for (var i = 1; i < nd.log.length; i++) {
        var e = nd.log[i];
        var lcls = 'log-cell';
        if (i <= nd.commitIndex) lcls += ' committed';
        else lcls += ' pending';
        logs += '<div class="' + lcls + '" title="索引 ' + i + ' term ' + e.term +
          ' cmd ' + (e.cmd ? e.cmd.key + '=' + e.cmd.value : '空') + '">' +
          (e.cmd ? e.cmd.value : '·') + '</div>';
      }
      if (!logs) logs = '<div style="font-size:10px;color:var(--text-mute)">（空日志）</div>';

      html += '<div class="' + cls + '">' +
        '<div class="nc-head">' +
        '<span class="nc-id">节点 ' + nd.id + '</span>' +
        '<span class="nc-role ' + roleCls + '">' + roleText + '</span>' +
        '</div>' +
        '<div class="nc-line">term ' + nd.term + ' · commit ' + nd.commitIndex + '</div>' +
        '<div class="nc-line">超时 ' + (nd.role === D.ROLE.LEADER
          ? '心跳 ' + nd.heartbeatTimer
          : nd.electionTimer) + '</div>' +
        '<div class="log-strip">' + logs + '</div>' +
        '</div>';
    });

    box.innerHTML = html;
  }

  function renderEvents() {
    var box = document.getElementById('eventsBox');
    document.getElementById('evCount').textContent = state.events.length + ' 条';

    if (!state.events.length) {
      box.innerHTML = '<div style="color:var(--text-mute);font-size:11.5px">' +
        '点「单步」或「自动运行」开始。</div>';
      return;
    }

    var html = '';
    /* 最新的在上 */
    state.events.slice().reverse().forEach(function (ev, i) {
      html += '<div class="ev-item t-' + ev.type + '">' +
        '<span class="ev-tick">' + (state.events.length - i) + '</span>' +
        esc(ev.text) + '</div>';
    });

    box.innerHTML = html;
  }

  function renderKV() {
    var body = document.getElementById('kvBody');
    var c = state.cluster;

    /* 汇总：每个键在各节点的值 */
    var keys = {};
    c.nodes.forEach(function (nd) {
      Object.keys(nd.kv).forEach(function (k) {
        if (!keys[k]) keys[k] = {};
        keys[k][nd.id] = nd.kv[k];
      });
    });

    var names = Object.keys(keys);
    if (!names.length) {
      body.innerHTML = '<tr><td colspan="3" class="txt" style="color:var(--text-mute)">' +
        '还没有已提交的写入。</td></tr>';
      return;
    }

    var html = '';
    names.forEach(function (k) {
      var holders = Object.keys(keys[k]).map(Number).sort(function (a, b) { return a - b; });
      var vals = holders.map(function (id) { return keys[k][id]; });
      var same = vals.every(function (v) { return v === vals[0]; });

      html += '<tr>' +
        '<td style="font-weight:700">' + esc(k) + '</td>' +
        '<td>' + (same
          ? '<span class="tag ok">' + esc(String(vals[0])) + '</span>'
          : '<span class="tag bad">不一致</span>') + '</td>' +
        '<td class="txt" style="font-size:11px">节点 ' + holders.join(', ') + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.raft = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

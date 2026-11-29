/**
 * 分布式系统可视化 —— 分区与 CAP 页面
 */
(function (global) {
  'use strict';

  var D = global.DistAlgorithms;

  var state = {
    cluster: null,
    preset: '3-2',
    result: null
  };

  /* 预设：每项给出节点总数和分区划分 */
  var PRESETS = {
    '3-2': { n: 5, groups: [[0, 1, 2], [3, 4]] },
    '2-2-1': { n: 5, groups: [[0, 1], [2, 3], [4]] },
    '2-1': { n: 3, groups: [[0, 1], [2]] },
    '1-1-1': { n: 3, groups: [[0], [1], [2]] }
  };

  function init() {
    document.getElementById('capPreset').addEventListener('change', function () {
      state.preset = this.value;
      /* 换预设时先恢复连通，等用户点应用 */
      state.cluster = D.createCluster(PRESETS[state.preset].n);
      state.result = null;
      render();
    });

    document.getElementById('btnCapApply').addEventListener('click', apply);
    document.getElementById('btnCapHeal').addEventListener('click', heal);

    state.cluster = D.createCluster(PRESETS[state.preset].n);
    render();
  }

  function apply() {
    var p = PRESETS[state.preset];
    state.cluster = D.createCluster(p.n);
    state.result = D.partitionScenario(state.cluster, p.groups[0], p.groups[1] || []);

    /* 如果有第三组，手动补进去（partitionScenario 只处理两组） */
    if (p.groups.length > 2) {
      state.cluster.partitions = p.groups;
      state.result = {
        groups: p.groups.map(function (g) {
          var canElect = g.length >= D.majority(p.n);
          return {
            index: 0,
            nodes: g,
            size: g.length,
            canElect: canElect,
            canWrite: canElect,
            note: canElect
              ? g.length + ' 个节点 ≥ 多数派 ' + D.majority(p.n) + '，可以选主并接受写入'
              : g.length + ' 个节点 < 多数派 ' + D.majority(p.n) + '，选不出主，拒绝写入'
          };
        }),
        majoritySize: D.majority(p.n)
      };
    }

    render();
  }

  function heal() {
    state.cluster = D.createCluster(state.cluster ? state.cluster.n : PRESETS[state.preset].n);
    state.result = null;
    render();
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    if (!state.cluster) return;

    renderView();
    renderTable();

    document.getElementById('capHint').textContent = state.result
      ? (state.cluster.n + ' 节点切成 ' + state.result.groups.length + ' 组')
      : '未分区';
  }

  function renderView() {
    var box = document.getElementById('capView');
    var c = state.cluster;

    if (!state.result) {
      /* 未分区：所有节点连在一起 */
      var allNodes = '';
      c.nodes.forEach(function (nd) {
        allNodes += '<span class="tag blue" style="margin:2px 4px 2px 0;padding:3px 10px">' +
          '节点 ' + nd.id + '</span>';
      });
      box.innerHTML = '<div style="font-size:12px;color:var(--text-dim);margin-bottom:8px">' +
        '全部 ' + c.n + ' 个节点互通</div>' +
        '<div style="line-height:2">' + allNodes + '</div>';
      return;
    }

    /* 分区：每组一个框 */
    var html = '';
    state.result.groups.forEach(function (g, gi) {
      var nodeTags = '';
      g.nodes.forEach(function (id) {
        nodeTags += '<span class="tag ok" style="margin:2px 4px 2px 0;padding:3px 10px">' +
          '节点 ' + id + '</span>';
      });

      var ok = g.canElect;
      html += '<div style="border:2px ' + (ok ? 'solid #c2410c' : 'dashed #cbd5e1') +
        ';border-radius:8px;padding:10px 12px;margin-bottom:10px;background:' +
        (ok ? '#fff7ed' : '#f8fafc') + '">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">' +
        '<strong style="font-size:12.5px">分区 ' + (gi + 1) + '（' + g.size + ' 节点）</strong>' +
        (ok
          ? '<span class="tag ok">可服务</span>'
          : '<span class="tag bad">拒绝写入</span>') +
        '</div>' +
        '<div style="line-height:2">' + nodeTags + '</div>' +
        '</div>';
    });

    /* 分区之间的断开标记 */
    html += '<div style="text-align:center;font-size:11px;color:var(--text-mute);margin:4px 0">' +
      '↑ 分区之间网络不通（消息被丢弃）</div>';

    box.innerHTML = html;
  }

  function renderTable() {
    var body = document.getElementById('capBody');

    if (!state.result) {
      body.innerHTML = '<tr><td colspan="5" class="txt" style="color:var(--text-mute)">' +
        '点「应用分区」查看各分区能力。</td></tr>';
      return;
    }

    var html = '';
    state.result.groups.forEach(function (g, gi) {
      html += '<tr>' +
        '<td><strong>分区 ' + (gi + 1) + '</strong><br>' +
        '<span style="font-size:10.5px;color:var(--text-mute)">节点 ' +
        g.nodes.join(', ') + '</span></td>' +
        '<td class="num" style="font-weight:700">' + g.size + '</td>' +
        '<td class="num">' + (g.canElect
          ? '<span class="tag ok">能</span>'
          : '<span class="tag bad">不能</span>') + '</td>' +
        '<td class="num">' + (g.canWrite
          ? '<span class="tag ok">能</span>'
          : '<span class="tag bad">不能</span>') + '</td>' +
        '<td class="txt" style="font-size:11px">' + esc(g.note) + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.cap = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

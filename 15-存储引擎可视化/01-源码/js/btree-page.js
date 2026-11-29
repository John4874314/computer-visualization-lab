/**
 * 存储引擎可视化 —— B+ 树页面
 */
(function (global) {
  'use strict';

  var S = global.StorageAlgorithms;

  var state = {
    tree: null,
    events: [],
    hlIds: [],
    splitIds: []
  };

  function init() {
    document.getElementById('btnBtInsert').addEventListener('click', doBatchInsert);
    document.getElementById('btnBtReset').addEventListener('click', reset);
    document.getElementById('btnBtSearch').addEventListener('click', doSearch);

    document.getElementById('btPageSize').textContent = S.PAGE_SIZE;

    document.getElementById('btBatch').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') doBatchInsert();
    });

    reset();
  }

  function reset() {
    state.tree = S.createBPlusTree();
    state.events = [];
    state.hlIds = [];
    state.splitIds = [];
    render();
  }

  /* ---------- 批量插入 ---------- */
  function doBatchInsert() {
    var raw = document.getElementById('btBatch').value || '';
    var keys = raw.split(/[,，\s]+/).map(function (s) {
      return Number(s.trim());
    }).filter(function (n) {
      return !isNaN(n) && n !== 0;
    });

    if (!keys.length) return;

    state.events = [];
    state.splitIds = [];
    state.hlIds = [];

    keys.forEach(function (k) {
      var r = S.bplusInsert(state.tree, k, 'v' + k);
      r.events.forEach(function (e) {
        state.events.push(e);
        if (e.type === 'split' || e.type === 'newroot') {
          if (e.node !== undefined) state.splitIds.push(e.node);
          if (e.new_node !== undefined) state.splitIds.push(e.new_node);
        }
      });
    });

    render();
  }

  /* ---------- 查找 ---------- */
  function doSearch() {
    var raw = document.getElementById('btSearch').value;
    var key = Number(raw);

    if (isNaN(key)) return;

    var r = S.bplusSearch(state.tree, key);
    state.hlIds = r.path;

    var v = document.getElementById('btSearchVerdict');
    if (r.found) {
      v.className = 'verdict ok';
      v.innerHTML = '找到了！key <strong>' + key + '</strong> 在叶子页 <strong>' +
        r.leafId + '</strong> 的第 ' + r.index + ' 位。<br>' +
        '路径 depth = <strong>' + r.path.length + '</strong>，' +
        '也就是读了 ' + r.path.length + ' 个页 —— 这就是这一层的读放大。';
    } else {
      v.className = 'verdict warn';
      v.innerHTML = 'key <strong>' + key + '</strong> 不存在。<br>' +
        '查找仍然走了 <strong>' + r.path.length + '</strong> 层才确认找不到 —— ' +
        '这就是 B+ 树「查不到」也要付 IO 成本的原因。';
    }

    render();
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    renderTree();
    renderEvents();
    renderStats();
  }

  function renderTree() {
    var box = document.getElementById('btTree');
    var tree = state.tree;
    var levels = S.bplusLevels(tree);
    var html = '';

    var hlSet = {};
    state.hlIds.forEach(function (id) { hlSet[id] = true; });

    var splitSet = {};
    state.splitIds.forEach(function (id) { splitSet[id] = true; });

    levels.forEach(function (nodes, li) {
      var isLast = li === levels.length - 1;
      html += '<div class="bt-level">' +
        '<div class="lvl-label">第 ' + (li + 1) + ' 层 · ' +
        (isLast ? '叶子（存数据）' : '内部（存索引）') +
        ' · ' + nodes.length + ' 个页</div>' +
        '<div class="bt-pages">';

      nodes.forEach(function (n) {
        var cls = 'bt-page' + (n.leaf ? ' leaf' : '');
        if (hlSet[n.id]) cls += ' hl';
        if (splitSet[n.id]) cls += ' split-flash';

        html += '<div class="' + cls + '">' +
          '<div class="pg-id">#' + n.id + (n.leaf ? ' L' : ' I') + '</div>';

        /* 显示 key，空位补齐到页容量，让「满没满」visible */
        var cap = n.leaf ? n.keys.length : Math.max(n.keys.length, 1);
        for (var i = 0; i < Math.max(n.keys.length, Math.min(S.PAGE_SIZE, cap)); i++) {
          if (i < n.keys.length) {
            html += '<div class="bt-cell">' + n.keys[i] + '</div>';
          } else {
            html += '<div class="bt-cell empty">·</div>';
          }
        }
        if (!n.keys.length) {
          html += '<div class="bt-cell empty">空</div>';
        }

        html += '</div>';
      });

      html += '</div></div>';
    });

    box.innerHTML = html;

    document.getElementById('btHint').textContent =
      levels.length + ' 层 · ' + S.bplusStats(tree).pages + ' 页';
  }

  function renderEvents() {
    var box = document.getElementById('btEvents');
    document.getElementById('btEvCount').textContent = state.events.length + ' 条';

    if (!state.events.length) {
      box.innerHTML = '<div style="padding:10px 14px;color:var(--text-mute);font-size:11.5px">' +
        '点「插入」开始。</div>';
      return;
    }

    var html = '';
    /* 最新的在上 */
    state.events.slice().reverse().forEach(function (e) {
      html += '<div class="ev-item t-' + e.type + '">' + esc(e.text) + '</div>';
    });
    box.innerHTML = html;
  }

  function renderStats() {
    var st = S.bplusStats(state.tree);
    document.getElementById('btHeight').textContent = st.height;
    document.getElementById('btPages').textContent = st.pages;
    document.getElementById('btLeaves').textContent = st.leaves;
    document.getElementById('btKeys').textContent = st.totalKeys;

    var v = document.getElementById('btVerdict');

    if (st.totalKeys === 0) {
      v.className = 'verdict info';
      v.innerHTML = '树是空的。输入一些 key 开始。';
      return;
    }

    /* 平均每页 key 数 */
    var avg = st.totalKeys / st.leaves;

    v.className = 'verdict warn';
    v.innerHTML = '插了 <strong>' + st.totalKeys + '</strong> 个 key，' +
      '树高 <strong>' + st.height + '</strong>，共 ' + st.pages + ' 页。<br>' +
      '读一次要经过 ' + st.height + ' 个页 —— ' +
      '如果这些页都在磁盘上，就是 ' + st.height + ' 次 IO。<br>' +
      '叶子页平均装了 ' + avg.toFixed(1) + ' 个 key（容量 ' + S.PAGE_SIZE + '）。';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.btree = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

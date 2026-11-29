/**
 * 分布式系统可视化 —— 一致性模型页面
 */
(function (global) {
  'use strict';

  var D = global.DistAlgorithms;

  var state = {
    preset: 'fresh',
    history: []
  };

  /* 四个操作历史场景 */
  var HISTORIES = {
    fresh: {
      name: '读到最新值',
      hist: [
        { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
        { type: 'write', key: 'k', value: 'B', time: 2, client: 'c1' },
        { type: 'read', key: 'k', value: 'B', time: 3, client: 'c2' }
      ]
    },
    stale: {
      name: '读到过期值',
      hist: [
        { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
        { type: 'write', key: 'k', value: 'B', time: 2, client: 'c1' },
        { type: 'read', key: 'k', value: 'A', time: 3, client: 'c2' }
      ]
    },
    ghost: {
      name: '读到从未写过的值',
      hist: [
        { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
        { type: 'read', key: 'k', value: 'GHOST', time: 2, client: 'c2' }
      ]
    },
    causal: {
      name: '自己写的自己读不到',
      hist: [
        { type: 'write', key: 'k', value: 'X', time: 1, client: 'me' },
        { type: 'read', key: 'k', value: 'Y', time: 2, client: 'me' }
      ]
    }
  };

  function init() {
    document.getElementById('histPreset').addEventListener('change', function () {
      state.preset = this.value;
      render();
    });

    renderModels();
    render();
  }

  function renderModels() {
    var box = document.getElementById('modelList');
    var html = '';

    D.CONSISTENCY_MODELS.forEach(function (m) {
      html += '<div class="model-row">' +
        '<div class="mr-name">' + esc(m.name) + '</div>' +
        '<div class="mr-desc">' + esc(m.desc) + '</div>' +
        '<div class="mr-strict">' + m.strict + '</div>' +
        '</div>';
    });

    box.innerHTML = html;
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    var scene = HISTORIES[state.preset];
    state.history = scene.hist;

    renderHistory(scene);
    renderVerdicts(scene);
  }

  function renderHistory(scene) {
    var box = document.getElementById('histBox');
    var html = '';

    /* 按时间排序显示 */
    var sorted = scene.hist.slice().sort(function (a, b) { return a.time - b.time; });

    sorted.forEach(function (op) {
      var isWrite = op.type === 'write';
      var typeCls = isWrite ? 'org' : 'blue';
      var typeText = isWrite ? 'WRITE' : 'READ';

      html += '<div class="hist-row">' +
        '<span class="h-time">t=' + op.time + '</span>' +
        '<span class="h-type" style="color:' +
        (isWrite ? '#c2410c' : '#1e40af') + '">' + typeText + '</span>' +
        '<span style="flex:1">' +
        (isWrite
          ? op.client + ' 写 ' + esc(op.key) + ' = <strong>' + esc(String(op.value)) + '</strong>'
          : op.client + ' 读 ' + esc(op.key) + ' → <strong>' + esc(String(op.value)) + '</strong>') +
        '</span></div>';
    });

    box.innerHTML = html;

    document.getElementById('histHint').textContent =
      scene.name + ' · ' + scene.hist.length + ' 个操作';
  }

  function renderVerdicts(scene) {
    var body = document.getElementById('verdictBody');
    var html = '';
    var legalCount = 0;

    D.CONSISTENCY_MODELS.forEach(function (m) {
      var r = D.checkHistory(m.strict, scene.hist);
      if (r.legal) legalCount++;

      var reason = r.legal
        ? '没有发现违规'
        : (r.violations[0] ? r.violations[0].reason : '有违规');

      html += '<tr>' +
        '<td>' + esc(m.name) + '</td>' +
        '<td class="num">' + m.strict + '</td>' +
        '<td class="num">' + (r.legal
          ? '<span class="tag ok">合法</span>'
          : '<span class="tag bad">违规</span>') + '</td>' +
        '<td class="txt" style="font-size:11px">' + esc(reason) + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;

    var v = document.getElementById('consistVerdict');
    if (legalCount === 0) {
      v.className = 'verdict danger';
      v.innerHTML = '四种模型<strong>全部判定违规</strong> —— 这个历史在任何一致性标准下都不成立。' +
        '典型例子是「读到从未被写过的值」，那只能是数据损坏或 bug。';
    } else if (legalCount === 4) {
      v.className = 'verdict ok';
      v.innerHTML = '四种模型<strong>全部合法</strong> —— 这个历史完全符合最强的一致性标准。' +
        '符合线性一致的历史必然符合所有更弱的模型（它们是包含关系）。';
    } else {
      v.className = 'verdict warn';
      v.innerHTML = '四种模型里有 <strong>' + legalCount + ' 种</strong>判定合法。' +
        '严格度越低的模型要求越少 —— 这也是「弱一致性」的代价：' +
        '它对异常历史更宽容，所以需要应用层自己处理。';
    }
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.consist = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

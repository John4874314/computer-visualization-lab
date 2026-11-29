/**
 * 缓存层级与性能 —— 遍历顺序页面
 */
(function (global) {
  'use strict';

  var C = global.CacheAlgorithms;

  var SIZES = [16, 32, 64, 96, 128];
  var CACHE_OPTS = { sizeBytes: 4096, lineBytes: 64, ways: 4 };

  var state = {
    sizeIdx: 2,     /* 默认 64 */
    result: null,
    rowTrace: null,
    colTrace: null
  };

  function init() {
    document.getElementById('matSizeRange').addEventListener('input', function () {
      state.sizeIdx = Number(this.value);
      document.getElementById('matSizeVal').textContent = SIZES[state.sizeIdx];
      run();
    });

    document.getElementById('btnCompare').addEventListener('click', run);

    run();
  }

  /** 跑对比，同时记录每个格子是命中还是 miss，用于画热力图 */
  function run() {
    var n = SIZES[state.sizeIdx];

    /* 用引擎算统计 */
    state.result = C.compareTraversal(n, n, CACHE_OPTS);

    /* 再跑一遍，这次记录逐格结果 */
    state.rowTrace = traceOrder(n, 'row');
    state.colTrace = traceOrder(n, 'col');

    renderCompare();
    renderMissBars();
    renderMatrices();
  }

  /** 按指定顺序遍历，返回长度 n*n 的布尔数组（按 [i][j] 存放） */
  function traceOrder(n, order) {
    var cache = C.createCache(CACHE_OPTS);
    var marks = new Array(n * n).fill(false);

    if (order === 'row') {
      for (var i = 0; i < n; i++) {
        for (var j = 0; j < n; j++) {
          var addr = (i * n + j) * 4;
          var r = C.cacheAccess(cache, addr);
          marks[i * n + j] = r.hit;
        }
      }
    } else {
      for (var j2 = 0; j2 < n; j2++) {
        for (var i2 = 0; i2 < n; i2++) {
          var addr2 = (i2 * n + j2) * 4;
          var r2 = C.cacheAccess(cache, addr2);
          marks[i2 * n + j2] = r2.hit;
        }
      }
    }

    return marks;
  }

  /* ---------- 对比框 ---------- */
  function renderCompare() {
    var r = state.result;
    var box = document.getElementById('travCompare');

    box.innerHTML =
      boxHtml('按行遍历（i 外层）', r.row, 'good') +
      boxHtml('按列遍历（j 外层）', r.col, 'bad');

    var v = document.getElementById('travVerdict');

    if (r.slowdown < 1.1) {
      v.className = 'verdict ok';
      v.innerHTML = '矩阵只有 <strong>' + (r.row.rows * r.row.cols * 4 / 1024).toFixed(0) +
        ' KB</strong>，装得进 4 KB 的 L1 —— 两种顺序<strong>一样快</strong>。<br>' +
        '这是最干净的证据：<strong>这不是算法问题，纯粹是缓存问题。</strong>';
    } else {
      v.className = 'verdict warn';
      v.innerHTML = '访问次数<strong>完全相同</strong>（' + r.row.total + ' 次，都是 O(n²)），' +
        '但按列遍历慢 <strong>' + r.slowdown.toFixed(2) + ' 倍</strong>。<br>' +
        '按行命中率 <strong>' + (r.row.hitRate * 100).toFixed(1) + '%</strong>，' +
        '按列只有 <strong>' + (r.col.hitRate * 100).toFixed(1) + '%</strong>。<br>' +
        '原因：C 语言二维数组按行存储，' +
        '<strong>按列访问每一步都在跳到一个新的缓存行</strong>。';
    }
  }

  function boxHtml(title, st, cls) {
    return '<div class="trav-box ' + cls + '">' +
      '<div class="tb-title">' + title + '</div>' +
      '<div class="tb-rate" style="color:' +
      (cls === 'good' ? '#15803d' : '#991b1b') + '">' +
      (st.hitRate * 100).toFixed(1) + '%</div>' +
      '<div class="tb-sub">命中率</div>' +
      '<div class="tb-sub" style="margin-top:6px">' +
      st.misses + ' 次 miss · 平均 ' + st.avgLatency.toFixed(0) + ' 周期</div>' +
      '</div>';
  }

  /* ---------- 失效类型条 ---------- */
  function renderMissBars() {
    var r = state.result;
    drawBar('rowMissBar', r.row);
    drawBar('colMissBar', r.col);
  }

  function drawBar(elId, st) {
    var el = document.getElementById(elId);
    var total = st.total || 1;

    var parts = [
      { cls: 'mb-hit', n: st.hits, label: '命中 ' + st.hits },
      { cls: 'mb-comp', n: st.compulsory, label: '冷 ' + st.compulsory },
      { cls: 'mb-conf', n: st.conflict, label: '冲突 ' + st.conflict },
      { cls: 'mb-cap', n: st.capacity, label: '容量 ' + st.capacity }
    ];

    var html = '';
    parts.forEach(function (p) {
      if (!p.n) return;
      var w = p.n / total * 100;
      /* 太窄就不写字，避免文字被压缩成乱码 */
      var text = w > 8 ? p.label : '';
      html += '<span class="' + p.cls + '" style="width:' + w.toFixed(2) + '%">' +
        text + '</span>';
    });

    el.innerHTML = html;
  }

  /* ---------- 热力图 ---------- */
  function renderMatrices() {
    drawMatrix('rowMatrix', state.rowTrace, SIZES[state.sizeIdx]);
    drawMatrix('colMatrix', state.colTrace, SIZES[state.sizeIdx]);
  }

  function drawMatrix(elId, marks, n) {
    var box = document.getElementById(elId);

    /* 尺寸别太大，否则画不出来 */
    if (n > 64) {
      /* 大矩阵降采样：每 2×2 取一格，只要有一个 miss 就标红 */
      var step = Math.ceil(n / 64);
      var m = Math.ceil(n / step);
      var html = '<div class="matrix-grid" style="grid-template-columns:repeat(' +
        m + ',10px)">';
      for (var i = 0; i < n; i += step) {
        for (var j = 0; j < n; j += step) {
          var allHit = true;
          for (var di = 0; di < step && i + di < n; di++) {
            for (var dj = 0; dj < step && j + dj < n; dj++) {
              if (!marks[(i + di) * n + (j + dj)]) allHit = false;
            }
          }
          html += '<div class="mx-cell ' + (allHit ? 'hit' : 'miss') + '"></div>';
        }
      }
      html += '</div>';
      box.innerHTML = html;
      return;
    }

    var h2 = '<div class="matrix-grid" style="grid-template-columns:repeat(' +
      n + ',10px)">';
    for (var k = 0; k < n * n; k++) {
      h2 += '<div class="mx-cell ' + (marks[k] ? 'hit' : 'miss') + '"></div>';
    }
    h2 += '</div>';
    box.innerHTML = h2;
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.trav = {
    init: init,
    onShow: function () { run(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 存储引擎可视化 —— 缓冲池页面
 */
(function (global) {
  'use strict';

  var S = global.StorageAlgorithms;

  var state = {
    pool: null,
    capacity: 8,
    hotPages: 4
  };

  function init() {
    document.getElementById('btnBpAccess').addEventListener('click', doAccess);
    document.getElementById('btnBpReset').addEventListener('click', reset);
    document.getElementById('btnBpWarm').addEventListener('click', doWarm);
    document.getElementById('btnBpScan').addEventListener('click', doScan);

    bindRange('bpCapRange', 'bpCapVal', function (v) {
      state.capacity = v;
      reset();
      renderCompare();
    });

    bindRange('bpHotRange', 'bpHotVal', function (v) {
      state.hotPages = v;
      renderCompare();
    });

    document.getElementById('bpPage').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') doAccess();
    });

    reset();
    renderCompare();
  }

  function bindRange(id, labelId, cb) {
    var el = document.getElementById(id);
    var lb = document.getElementById(labelId);
    if (!el) return;
    el.addEventListener('input', function () {
      var v = Number(this.value);
      lb.textContent = v;
      cb(v);
    });
    lb.textContent = el.value;
  }

  function reset() {
    state.pool = S.createBufferPool(state.capacity, 2);
    render();
  }

  function doAccess() {
    var p = document.getElementById('bpPage').value.trim();
    if (!p) return;
    S.bufferAccess(state.pool, p);
    render();
  }

  /** 预热：把 H1..Hn 各读 3 遍，让它们进 protected */
  function doWarm() {
    for (var round = 0; round < 3; round++) {
      for (var h = 1; h <= state.hotPages; h++) {
        S.bufferAccess(state.pool, 'H' + h);
      }
    }
    render();
  }

  /** 全表扫描：读 20 个冷页 */
  function doScan() {
    for (var s = 1; s <= 20; s++) {
      S.bufferAccess(state.pool, 'S' + s);
    }
    render();
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    renderZones();
    renderStats();
    renderTrace();
  }

  function renderZones() {
    var pool = state.pool;

    document.getElementById('bpProtSize').textContent = pool.protectedSize;

    /* protected 槽位 */
    var pBox = document.getElementById('bpProtected');
    var html = '';
    for (var i = 0; i < pool.protectedSize; i++) {
      var pg = pool.protected[i];
      if (pg !== undefined) {
        html += '<div class="bp-slot filled prot">' + esc(pg) + '</div>';
      } else {
        html += '<div class="bp-slot">空</div>';
      }
    }
    pBox.innerHTML = html;

    /* probation 槽位 */
    var qBox = document.getElementById('bpProbation');
    var qhtml = '';
    var probCap = pool.capacity - pool.protectedSize;
    for (var j = 0; j < probCap; j++) {
      var p2 = pool.probation[j];
      if (p2 !== undefined) {
        qhtml += '<div class="bp-slot filled">' + esc(p2) + '</div>';
      } else {
        qhtml += '<div class="bp-slot">空</div>';
      }
    }
    qBox.innerHTML = qhtml;

    document.getElementById('bpHint').textContent =
      '容量 ' + pool.capacity + ' · 已用 ' + S.bufferStats(pool).probationSize +
      '+' + pool.protected.length;
  }

  function renderStats() {
    var st = S.bufferStats(state.pool);
    document.getElementById('bpHits').textContent = st.hits;
    document.getElementById('bpMiss').textContent = st.misses;

    var v = document.getElementById('bpHitVerdict');
    if (st.total === 0) {
      v.className = 'verdict info';
      v.innerHTML = '还没有访问。点「访问」或「预热热数据」。';
      return;
    }

    v.className = st.hitRate > 0.5 ? 'verdict ok' : 'verdict warn';
    v.innerHTML = '共 ' + st.total + ' 次访问，命中 <strong>' + st.hits +
      '</strong> 次，命中率 <strong>' + (st.hitRate * 100).toFixed(1) + '%</strong>。';
  }

  function renderTrace() {
    var box = document.getElementById('bpTrace');
    var trace = state.pool.trace;

    if (!trace.length) {
      box.innerHTML = '<div style="padding:10px 14px;color:var(--text-mute);font-size:11.5px">' +
        '每次访问都会记一行，命中/未命中/淘汰都标出来。</div>';
      return;
    }

    var html = '';
    /* 最新在上，只显示最近 40 条 */
    trace.slice().reverse().slice(0, 40).forEach(function (t, idx) {
      var tag = t.hit
        ? '<span class="tag ok">命中</span>'
        : '<span class="tag bad">未命中</span>';
      var extra = '';
      if (t.evicted) {
        extra = '<span style="color:#dc2626;font-size:10px"> 淘汰 ' +
          esc(t.evicted) + '</span>';
      }

      html += '<div class="ev-item">' +
        '<span style="color:var(--text-mute)">' + (trace.length - idx) + '</span> ' +
        '<strong>' + esc(t.page) + '</strong> ' + tag + extra + '</div>';
    });

    box.innerHTML = html;
  }

  /* ---------- 核心对比 ---------- */
  function renderCompare() {
    var hot = Math.min(state.hotPages, state.capacity - 1);
    if (hot < 1) hot = 1;

    var r = S.scanComparison(state.capacity, hot, 20);

    var body = document.getElementById('bpCompareBody');
    var html = '';

    [['单段 LRU', r.lru1], ['2Q 两段', r.lru2]].forEach(function (pair) {
      var name = pair[0];
      var x = pair[1];
      var survCls = x.hotResident === 0 ? 'bad'
        : (x.hotSurvival === 1 ? 'ok' : 'warn');

      html += '<tr>' +
        '<td style="font-weight:700">' + name + '</td>' +
        '<td class="num">' + (x.hitRateBefore * 100).toFixed(1) + '%</td>' +
        '<td class="num">' + (x.hitRateAfter * 100).toFixed(1) + '%</td>' +
        '<td class="num"><span class="tag ' + survCls + '">' +
        x.hotResident + '/' + x.hotTotal + '</span></td>' +
        '</tr>';
    });

    body.innerHTML = html;

    var v = document.getElementById('bpCompareVerdict');
    v.className = 'verdict warn';
    v.innerHTML = '参数：池容量 <strong>' + state.capacity + '</strong>，' +
      '热数据 <strong>' + hot + '</strong> 页，扫描 20 个冷页。<br>' +
      '单段 LRU 跑完扫描后热数据存活 <strong>' + r.lru1.hotResident + '/' +
      r.lru1.hotTotal + '</strong>；2Q 存活 <strong>' + r.lru2.hotResident + '/' +
      r.lru2.hotTotal + '</strong>。<br>' +
      '这就是「一次全表扫描把缓存洗白」和「扫描不影响热数据」的差别。';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.buffer = {
    init: init,
    onShow: function () { render(); renderCompare(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

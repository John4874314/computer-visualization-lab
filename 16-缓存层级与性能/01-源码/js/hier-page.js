/**
 * 缓存层级与性能 —— 层级页面
 */
(function (global) {
  'use strict';

  var C = global.CacheAlgorithms;

  /* 缓存大小档位 */
  var SIZES = [
    { bytes: 1024, text: '1024 B' },
    { bytes: 2048, text: '2048 B' },
    { bytes: 4096, text: '4096 B' },
    { bytes: 8192, text: '8192 B' }
  ];

  /* 相联度档位 */
  var WAYS = [
    { n: 1, text: '1 路（直接映射）' },
    { n: 2, text: '2 路' },
    { n: 4, text: '4 路' }
  ];

  var state = {
    sizeIdx: 0,
    waysIdx: 1,
    cache: null,
    lastResult: null
  };

  function init() {
    renderHierarchy();

    document.getElementById('csSizeRange').addEventListener('input', function () {
      state.sizeIdx = Number(this.value);
      document.getElementById('csSizeVal').textContent = SIZES[state.sizeIdx].text;
      rebuild();
    });

    document.getElementById('csWaysRange').addEventListener('input', function () {
      state.waysIdx = Number(this.value);
      document.getElementById('csWaysVal').textContent = WAYS[state.waysIdx].text;
      rebuild();
    });

    document.getElementById('btnSetReset').addEventListener('click', rebuild);
    document.getElementById('btnDecompose').addEventListener('click', doDecompose);
    document.getElementById('btnSeq').addEventListener('click', doSequential);

    Array.prototype.forEach.call(
      document.querySelectorAll('button[data-addr]'),
      function (b) {
        b.addEventListener('click', function () {
          doAccess(Number(this.dataset.addr));
        });
      }
    );

    rebuild();
    doDecompose();
  }

  /* ---------- 五级阶梯 ---------- */
  function renderHierarchy() {
    var box = document.getElementById('hierBox');
    var html = '';
    var maxLat = 200;

    C.HIERARCHY.forEach(function (h) {
      /* L1 以下算「片上」，用蓝色；L3 和 DRAM 用琥珀色 */
      var onChip = h.id === 'reg' || h.id === 'l1' || h.id === 'l2';
      var color = onChip ? '#0284c7' : '#a16207';

      /* 条形长度用对数 —— 4 周期和 200 周期差 50 倍，
         线性刻度会让前三级完全看不见 */
      var w = h.latency === 0 ? 0.5
        : Math.max(0.5, Math.log(h.latency + 1) / Math.log(maxLat + 1) * 100);

      html += '<div class="hier-step">' +
        '<span class="hs-name" style="color:' + color + '">' + esc(h.name) + '</span>' +
        '<span class="hs-size">' + esc(h.sizeText) + '</span>' +
        '<span class="hs-track"><span class="hs-fill" style="width:' +
        w.toFixed(1) + '%;background:' + color + '"></span></span>' +
        '<span class="hs-lat" style="color:' + color + '">' +
        (h.latency === 0 ? '0 周期' : h.latency + ' 周期') + '</span>' +
        '</div>';
    });

    box.innerHTML = html;

    var l1 = C.HIERARCHY.find(function (x) { return x.id === 'l1'; });
    var dram = C.HIERARCHY.find(function (x) { return x.id === 'dram'; });
    var ratio = Math.round(dram.latency / l1.latency);

    var v = document.getElementById('hierVerdict');
    v.className = 'verdict warn';
    v.innerHTML = 'L1 命中只要 <strong>' + l1.latency + ' 周期</strong>，' +
      'DRAM 要 <strong>' + dram.latency + ' 周期</strong> —— ' +
      '相差 <strong>' + ratio + ' 倍</strong>。<br>' +
      '这意味着：<strong>L1 里少一次命中，就等于白干 ' +
      (ratio - 1) + ' 次计算</strong>。<br>' +
      '所有「同样的算法复杂度、速度差十倍」的故事，根子在 50 倍这个倍数上。<br>' +
      '<span style="font-size:10px;color:var(--text-mute)">' +
      '（条形用对数刻度，否则前三级会被压成看不见的细线）</span>';
  }

  /* ---------- 重建缓存 ---------- */
  function rebuild() {
    state.cache = C.createCache({
      sizeBytes: SIZES[state.sizeIdx].bytes,
      lineBytes: C.CACHE_LINE,
      ways: WAYS[state.waysIdx].n
    });
    state.lastResult = null;
    renderSets();
    renderAccStats();
  }

  /* ---------- 组与槽 ---------- */
  function renderSets() {
    var box = document.getElementById('setGrid');
    var cache = state.cache;
    var html = '';

    /* 组太多就只画前 16 组 */
    var showSets = Math.min(cache.sets, 16);

    for (var s = 0; s < showSets; s++) {
      html += '<div class="set-row">' +
        '<span class="sr-idx">' + s + '</span>' +
        '<span class="set-slots">';

      for (var w = 0; w < cache.ways; w++) {
        var entry = cache.group[s][w];
        if (entry) {
          html += '<span class="slot filled">' + entry.tag + '</span>';
        } else {
          html += '<span class="slot">·</span>';
        }
      }

      html += '</span></div>';
    }

    if (cache.sets > 16) {
      html += '<div style="font-size:10px;color:var(--text-mute);' +
        'text-align:center;padding:4px">还有 ' + (cache.sets - 16) +
        ' 组未显示</div>';
    }

    box.innerHTML = html;

    document.getElementById('setHint').textContent =
      cache.sets + ' 组 × ' + cache.ways + ' 路 · ' +
      SIZES[state.sizeIdx].text;
  }

  /* ---------- 访问 ---------- */
  function doAccess(addr) {
    var r = C.cacheAccess(state.cache, addr);
    state.lastResult = { addr: addr, result: r };

    renderSets();
    renderAccStats();

    var d = C.decomposeAddress(state.cache, addr);
    var v = document.getElementById('accVerdict');

    if (r.hit) {
      v.className = 'verdict ok';
      v.innerHTML = '地址 <strong>' + addr + '</strong>：' +
        '<strong>命中</strong>！<br>' +
        '行 ' + d.lineIndex + ' → 组 ' + d.set + '，tag ' + d.tag +
        ' 已经在槽里。<br>' +
        '<span style="font-size:11px">花了 4 个周期。</span>';
    } else {
      var evictNote = r.evictedLine !== null
        ? '（踢掉了行 ' + r.evictedLine + '）'
        : '（组里还有空槽）';

      v.className = 'verdict warn';
      v.innerHTML = '地址 <strong>' + addr + '</strong>：' +
        '<strong>未命中</strong> ' + esc(evictNote) + '<br>' +
        '行 ' + d.lineIndex + ' → 组 ' + d.set + '，tag ' + d.tag +
        '，类型：<strong>' + missTypeText(r.missType) + '</strong><br>' +
        '<span style="font-size:11px">花了 200 个周期 —— 相当于 50 次 L1 命中。</span>';
    }
  }

  function doSequential() {
    /* 从地址 0 开始，每次 +4 字节（一个 int32），走 32 次 */
    var results = [];
    for (var i = 0; i < 32; i++) {
      var r = C.cacheAccess(state.cache, i * 4);
      results.push(r);
    }

    renderSets();
    renderAccStats();

    var misses = results.filter(function (r) { return !r.hit; }).length;
    var lines = Math.ceil(32 * 4 / C.CACHE_LINE);

    var v = document.getElementById('accVerdict');
    v.className = 'verdict ok';
    v.innerHTML = '顺序访问 32 个 int32（共 128 字节）：' +
      '只有 <strong>' + misses + '</strong> 次未命中，' +
      '<strong>' + (32 - misses) + '</strong> 次命中。<br>' +
      '128 字节 ÷ 64 = <strong>' + lines + '</strong> 个缓存行 —— ' +
      '正好 miss ' + lines + ' 次，其余全命中。<br>' +
      '这就是「缓存行」的意义：' +
      '<strong>取一个字节和取一整行，成本一样。</strong>';
  }

  function renderAccStats() {
    var st = C.cacheStats(state.cache);
    document.getElementById('accStats').textContent =
      st.total === 0 ? '还没有访问'
        : st.total + ' 次 · 命中率 ' + (st.hitRate * 100).toFixed(1) + '%';
  }

  /* ---------- 地址拆解 ---------- */
  function doDecompose() {
    var raw = document.getElementById('addrInput').value;
    var addr = Number(raw);

    if (isNaN(addr) || addr < 0) {
      document.getElementById('addrBox').innerHTML =
        '<span style="color:#991b1b">请输入非负整数地址</span>';
      return;
    }

    var d = C.decomposeAddress(state.cache, addr);
    var box = document.getElementById('addrBox');

    box.innerHTML =
      '<div>地址 <strong>' + addr + '</strong>（缓存 ' +
      SIZES[state.sizeIdx].text + '，' + state.cache.sets + ' 组，' +
      state.cache.ways + ' 路）</div>' +
      '<div style="margin-top:6px">' +
      '<span style="color:#94a3b8">offset</span>　' +
      addr + ' % ' + d.lineBytes + ' = <strong style="color:#0369a1">' +
      d.offset + '</strong>' +
      '<span style="color:var(--text-mute);font-size:10px">　行内第几个字节</span></div>' +
      '<div>' +
      '<span style="color:#94a3b8">set</span>　　' +
      '⌊' + addr + '/' + d.lineBytes + '⌋ % ' + d.sets + ' = ' +
      '<strong style="color:#a16207">' + d.set + '</strong>' +
      '<span style="color:var(--text-mute);font-size:10px">　落到哪一组（行号 ' +
      d.lineIndex + '）</span></div>' +
      '<div>' +
      '<span style="color:#94a3b8">tag</span>　　' +
      '⌊' + addr + '/' + d.lineBytes + '/' + d.sets + '⌋ = ' +
      '<strong style="color:#15803d">' + d.tag + '</strong>' +
      '<span style="color:var(--text-mute);font-size:10px">　组内标记，用来比对</span></div>';

    var v = document.getElementById('addrVerdict');
    v.className = 'verdict info';
    v.innerHTML = '为什么要拆：<strong>offset 不参与比较</strong> ' +
      '（同一行换字节仍是命中），<strong>set 直接定位组</strong>，' +
      '<strong>只比 tag</strong> —— 比较几十位就够了，不用比整个 64 位地址。';
  }

  function missTypeText(t) {
    if (t === 'compulsory') return '冷启动（第一次见这个行）';
    if (t === 'conflict') return '冲突（组满了，被别的行占了）';
    if (t === 'capacity') return '容量（缓存太小装不下）';
    return t;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.hier = {
    init: init,
    onShow: function () { renderSets(); renderAccStats(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

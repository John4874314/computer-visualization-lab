/**
 * 内存布局可视化 —— 堆分配页面
 * ============================================================
 * 核心可视化：横向内存条，紫色是已分配、斜纹绿是空闲。
 * 三种策略并排对比，重点看「探针落在哪」。
 */
(function (global) {
  'use strict';

  var M = global.MemoryAlgorithms;

  var state = {
    strategy: 'first',
    totalSize: 1000,
    heap: null,
    lastRun: null
  };

  function init() {
    document.getElementById('heapStrategy').addEventListener('change', function () {
      state.strategy = this.value;
      run();
    });

    document.getElementById('heapSizeRange').addEventListener('input', function () {
      state.totalSize = Number(this.value);
      document.getElementById('heapSizeVal').textContent = state.totalSize + ' 字节';
      run();
    });

    document.getElementById('btnHeapRun').addEventListener('click', run);
    document.getElementById('btnHeapReset').addEventListener('click', function () {
      state.heap = M.createHeap(state.totalSize);
      state.lastRun = null;
      render();
    });

    run();
  }

  /* ============================================================
     跑一遍演示脚本
     ============================================================ */

  function run() {
    state.lastRun = M.runHeapScript(state.strategy, state.totalSize);
    state.heap = state.lastRun.heap;
    render();
  }

  function render() {
    if (!state.heap) state.heap = M.createHeap(state.totalSize);

    renderStrip();
    renderStats();
    renderLog();
    renderStrategies();
    renderProbe();
  }

  /* ---------- 内存条 ---------- */
  function renderStrip() {
    var box = document.getElementById('heapStrip');
    var h = state.heap;
    var total = h.total;

    /* 把空闲块与已分配块按地址合并成一条序列 */
    var segs = [];
    h.free.forEach(function (b) {
      segs.push({ type: 'free', offset: b.offset, size: b.size });
    });
    h.allocated.forEach(function (c) {
      if (!c.alive) return;
      segs.push({
        type: 'used',
        offset: c.offset,
        size: c.size,
        id: c.id,
        probe: c.size === M.HEAP_PROBE_SIZE
      });
    });
    segs.sort(function (a, b) { return a.offset - b.offset; });

    var html = '<div class="hs-track">';
    segs.forEach(function (s) {
      var pct = (s.size / total * 100).toFixed(3);
      if (s.type === 'free') {
        html += '<div class="hs-block free" style="width:' + pct + '%" ' +
          'title="空闲 ' + s.size + ' 字节 @' + s.offset + '">' +
          (s.size >= total * 0.06 ? '<span class="hs-sz">空闲 ' + s.size + '</span>' : '') +
          '</div>';
      } else {
        var cls = 'hs-block used' + (s.probe ? ' probe' : '');
        html += '<div class="' + cls + '" style="width:' + pct + '%" ' +
          'title="#' + s.id + ' ' + s.size + ' 字节 @' + s.offset + '">' +
          (s.size >= total * 0.06
            ? '<span class="hs-id">#' + s.id + (s.probe ? ' 探针' : '') + '</span>' +
              '<span class="hs-sz">' + s.size + '</span>'
            : '') +
          '</div>';
      }
    });
    html += '</div>';

    box.innerHTML = html;

    document.getElementById('heapHint').textContent =
      '策略 ' + strategyName(state.strategy) + ' · 共 ' + segs.length + ' 段';
  }

  /* ---------- 统计 ---------- */
  function renderStats() {
    var st = M.fragmentation(state.heap);

    document.getElementById('stFreeBlocks').textContent = st.freeBlocks;
    document.getElementById('stTotalFree').textContent = st.totalFree + ' B';
    document.getElementById('stMaxFree').textContent = st.maxFree + ' B';
    document.getElementById('stFrag').textContent = (st.frag * 100).toFixed(0) + '%';

    var v = document.getElementById('heapVerdict');
    if (st.frag > 0.5) {
      v.className = 'verdict warn';
      v.innerHTML = '碎片率 <strong>' + (st.frag * 100).toFixed(0) +
        '%</strong> —— 总空闲 ' + st.totalFree + ' 字节，但最大的连续块只有 ' +
        st.maxFree + ' 字节。想分配 ' + (st.maxFree + 1) + ' 字节就会失败，' +
        '尽管空闲总量完全够。';
    } else if (st.frag > 0.01) {
      v.className = 'verdict info';
      v.innerHTML = '碎片率 <strong>' + (st.frag * 100).toFixed(0) +
        '%</strong>。空闲 ' + st.totalFree + ' 字节分布在 ' + st.freeBlocks +
        ' 块里，最大的一块 ' + st.maxFree + ' 字节。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = '空闲区连续（碎片率 <strong>0%</strong>），' +
        '最大的连续块就是全部空闲 —— 这是理想状态。';
    }
  }

  /* ---------- 操作日志 ---------- */
  function renderLog() {
    var body = document.getElementById('heapLog');
    if (!state.lastRun) {
      body.innerHTML = '<tr><td colspan="3" class="txt" style="color:var(--text-mute)">还没有执行。</td></tr>';
      return;
    }

    var html = '';
    state.lastRun.log.forEach(function (l) {
      html += '<tr>' +
        '<td class="num">' + (l.index + 1) + '</td>' +
        '<td style="font-family:var(--mono);font-size:11px">' + esc(l.op) + '</td>' +
        '<td>' + (l.ok
          ? '<span class="tag ok">成功</span>'
          : '<span class="tag bad">失败</span>') + '</td>' +
        '</tr>';
    });
    body.innerHTML = html;
  }

  /* ---------- 三种策略对比 ---------- */
  function renderStrategies() {
    var box = document.getElementById('strategyBox');
    var results = ['first', 'best', 'worst'].map(function (s) {
      var r = M.runHeapScript(s, state.totalSize);
      /* 探针偏移才是三种策略的核心差异。
         一开始这里画的是「空闲块数」，结果三种策略都是 3 块，
         条形一样长，图上看不出任何区别 —— 等于白画。
         改成画探针偏移，差异立刻可见。 */
      var probe = null;
      r.heap.allocated.forEach(function (c) {
        if (c.size === M.HEAP_PROBE_SIZE) probe = c;
      });
      return {
        strategy: s,
        probeOffset: probe ? probe.offset : -1,
        maxFree: r.stats.maxFree,
        frag: r.stats.frag
      };
    });

    var maxOff = Math.max.apply(null, results.map(function (r) {
      return Math.max(1, r.probeOffset);
    }));

    var html = '';
    results.forEach(function (r) {
      var isCur = r.strategy === state.strategy;
      html += '<div class="cmp-row"' + (isCur ? ' style="font-weight:700"' : '') + '>' +
        '<div class="name">' + strategyName(r.strategy) + '</div>' +
        '<div class="cmp-track"><div class="cmp-fill" style="width:' +
        (r.probeOffset / maxOff * 100) + '%;background:' +
        (isCur ? '#7c3aed' : '#cbd5e1') + '"></div></div>' +
        '<div class="num">@' + r.probeOffset + '</div>' +
        '</div>';
    });

    html += '<div style="font-size:12px;color:var(--text-dim);padding:6px 14px 4px;line-height:1.55">' +
      '条形长度 = <strong>40 字节探针落在哪个偏移</strong>。' +
      '三种策略选的位置不同，这就是它们唯一的区别。</div>';

    box.innerHTML = html;
  }

  /* ---------- 探针落在哪 ---------- */
  function renderProbe() {
    var body = document.getElementById('probeBody');
    var expect = { first: 0, best: 120, worst: 190 };

    var why = {
      first: '第一个够大的洞（洞 A 有 100，够用）',
      best: '够大的洞里最小的（洞 B 只有 50，切走 40 剩 10）',
      worst: '最大的洞（洞 C 有 300，切走 40 还剩 260）'
    };

    var html = '';
    ['first', 'best', 'worst'].forEach(function (s) {
      var r = M.runHeapScript(s, state.totalSize);
      /* 探针是最后一条分配，size === 40 */
      var probe = null;
      r.heap.allocated.forEach(function (c) {
        if (c.size === M.HEAP_PROBE_SIZE) probe = c;
      });

      var isCur = s === state.strategy;
      var offset = probe ? probe.offset : -1;
      /* 只有默认 1000 字节时偏移才是 0/120/190；
         堆大小变了位置也会变，所以只在默认值时标出预期 */
      var mark = (state.totalSize === 1000 && offset === expect[s])
        ? '<span class="tag ok">符合预期</span>' : '';

      html += '<tr' + (isCur ? ' style="background:#f5f3ff"' : '') + '>' +
        '<td>' + strategyName(s) + '</td>' +
        '<td class="num" style="font-weight:700">' + offset + '</td>' +
        '<td class="txt" style="font-size:11px">' + esc(why[s]) + ' ' + mark + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function strategyName(s) {
    return { first: '首次适配', best: '最佳适配', worst: '最坏适配' }[s] || s;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.heap = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

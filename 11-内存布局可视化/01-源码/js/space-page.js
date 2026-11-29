/**
 * 内存布局可视化 —— 地址空间页面
 * ============================================================
 * 核心可视化：进程地址空间的竖排段图（低地址在上），
 * 两个滑块分别控制堆与栈的用量，实时看到间隙缩小到负。
 */
(function (global) {
  'use strict';

  var M = global.MemoryAlgorithms;

  var state = {
    heapUsed: 0,     /* MB */
    stackUsed: 0,    /* MB */
    timer: null,
    playing: false
  };

  function init() {
    document.getElementById('heapUsedRange').addEventListener('input', function () {
      state.heapUsed = Number(this.value);
      document.getElementById('heapUsedVal').textContent = state.heapUsed + ' MB';
      render();
    });

    document.getElementById('stackUsedRange').addEventListener('input', function () {
      state.stackUsed = Number(this.value);
      document.getElementById('stackUsedVal').textContent = state.stackUsed + ' MB';
      render();
    });

    document.getElementById('btnSpaceDemo').addEventListener('click', toggleDemo);

    render();
  }

  /* ---------- 自动增长演示 ---------- */
  function toggleDemo() {
    if (state.playing) { stopDemo(); return; }

    state.playing = true;
    document.getElementById('btnSpaceDemo').textContent = '停止';
    state.heapUsed = 0;
    state.stackUsed = 0;

    state.timer = setInterval(function () {
      /* 堆每次 +40 MB，栈每次 +30 MB —— 让堆先撞上 */
      state.heapUsed = Math.min(1200, state.heapUsed + 40);
      state.stackUsed = Math.min(1200, state.stackUsed + 30);

      document.getElementById('heapUsedRange').value = state.heapUsed;
      document.getElementById('stackUsedRange').value = state.stackUsed;
      document.getElementById('heapUsedVal').textContent = state.heapUsed + ' MB';
      document.getElementById('stackUsedVal').textContent = state.stackUsed + ' MB';

      render();

      if (state.heapUsed >= 1200 && state.stackUsed >= 1200) stopDemo();
    }, 220);
  }

  function stopDemo() {
    state.playing = false;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    var b = document.getElementById('btnSpaceDemo');
    if (b) b.textContent = '自动增长演示';
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    renderSpace();
    renderCollision();
    renderSegTable();
  }

  /** 竖排段图 —— 用对数刻度定位，否则 64 KB 的 .text 在 2 GB 跨度里只能占 0.003% 宽 */
  function renderSpace() {
    var box = document.getElementById('asSpace');
    var heapBytes = state.heapUsed * 1024 * 1024;
    var stackBytes = state.stackUsed * 1024 * 1024;

    var LO = 0x00400000;
    var HI = 0x7fff0000;

    /* 对数映射：地址 -> 0..100 的位置百分比。
       线性映射下 .text(64KB) / .rodata(32KB) 这些段全都被压成看不见的线，
       而对数刻度能同时容纳「段本身很小」和「段之间跨度很大」两件事。 */
    var logLo = Math.log(LO);
    var logHi = Math.log(HI);
    function pos(addr) {
      var v = Math.log(Math.max(LO, Math.min(HI, addr)));
      return (v - logLo) / (logHi - logLo) * 100;
    }

    var rows = [];
    M.SEGMENTS.forEach(function (seg) {
      var size = seg.size;
      if (seg.id === 'heap') size = Math.max(size, heapBytes);
      if (seg.id === 'stack') size = Math.max(size, stackBytes);

      var top = seg.dir === 'down' ? seg.base - size : seg.base;
      var bottom = top + size;

      var p1 = pos(top);
      var p2 = pos(bottom);

      /* 最小宽度 5%，保证小段也能画出名字 */
      var w = Math.max(5, p2 - p1);

      rows.push({ seg: seg, top: top, leftPct: p1, wPct: w, size: size });
    });

    var html = '';
    rows.forEach(function (r) {
      var seg = r.seg;
      var dirMark = seg.dir === 'up' ? '↑' : (seg.dir === 'down' ? '↓' : '·');
      var dirColor = seg.dir === 'up' ? '#b45309' : (seg.dir === 'down' ? '#be123c' : '#94a3b8');

      var left = Math.min(r.leftPct, 90);
      var width = Math.min(r.wPct, 100 - left);

      /* 标签放条形外侧 —— 条太窄时文字塞不进去，全被截成「代码」「只读数」。
         条形右侧空间够就放右边，不够就放左边。 */
      var labelRight = (left + width) < 72;
      var labelStyle = labelRight
        ? 'left:' + (left + width + 1.2).toFixed(2) + '%;'
        : 'right:' + (100 - left + 1.2).toFixed(2) + '%;';

      html += '<div class="as-row">' +
        '<div class="as-addr">' + M.hex32(r.top) + '</div>' +
        '<div class="as-dir" style="color:' + dirColor + '">' + dirMark + '</div>' +
        '<div class="as-slot">' +
        '<div class="as-bar" style="background:' + seg.color +
        ';left:' + left.toFixed(2) + '%;width:' + Math.max(0.4, width).toFixed(2) + '%">' +
        '</div>' +
        '<div class="as-label" style="' + labelStyle + '">' +
        esc(seg.name) +
        (seg.grows ? ' · ' + fmtMB(r.size) : '') +
        '</div></div></div>';
    });

    box.innerHTML = html;
  }

  /** 碰撞检查 */
  function renderCollision() {
    var heapBytes = state.heapUsed * 1024 * 1024;
    var stackBytes = state.stackUsed * 1024 * 1024;
    var g = M.growthCollision(heapBytes, stackBytes);

    document.getElementById('stHeapTop').textContent = M.hex32(g.heapTop);
    document.getElementById('stStackBottom').textContent = M.hex32(g.stackBottom);

    var v = document.getElementById('spaceVerdict');
    var note = document.getElementById('asNote');

    if (g.collide) {
      v.className = 'verdict danger';
      v.innerHTML = '<strong>堆和栈撞上了！</strong>堆顶 ' + M.hex32(g.heapTop) +
        ' 已经越过栈底 ' + M.hex32(g.stackBottom) + '，间隙 ' +
        (g.gap / 1024 / 1024).toFixed(1) + ' MB。' +
        '现实中这表现为 malloc 返回 NULL，或者栈溢出直接杀掉进程。';
      note.innerHTML = '堆顶 <strong>' + M.hex32(g.heapTop) +
        '</strong> 越过栈底 <strong>' + M.hex32(g.stackBottom) + '</strong> —— 碰撞。';
    } else {
      v.className = 'verdict info';
      v.innerHTML = '堆顶 ' + M.hex32(g.heapTop) + '，栈底 ' + M.hex32(g.stackBottom) +
        '，中间还剩 <strong>' + (g.gap / 1024 / 1024).toFixed(1) + ' MB</strong>。' +
        '这段空隙就是堆和栈共用的生存空间。';
      note.innerHTML = '堆向高地址长、栈向低地址长，两者相向而行。' +
        '中间那块空隙 <strong>' + (g.gap / 1024 / 1024).toFixed(1) + ' MB</strong> 谁先占谁得。';
    }
  }

  /** 段说明表 */
  function renderSegTable() {
    var body = document.getElementById('segBody');
    var html = '';

    M.SEGMENTS.forEach(function (s) {
      var dirText = s.dir === 'up' ? '向高地址增长'
        : (s.dir === 'down' ? '向低地址增长' : '固定大小');

      html += '<tr>' +
        '<td>' +
        '<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:' +
        s.color + ';margin-right:6px"></span>' +
        '<strong>' + esc(s.name) + '</strong></td>' +
        '<td class="num" style="font-size:10.5px">' + M.hex32(s.base) + '</td>' +
        '<td class="txt" style="font-size:11px">' + esc(s.desc) +
        '<br><span style="color:var(--text-mute)">' + dirText + '</span></td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function fmtMB(n) {
    var mb = n / 1024 / 1024;
    if (mb >= 1) return mb.toFixed(0) + ' MB';
    return (n / 1024).toFixed(0) + ' KB';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.space = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

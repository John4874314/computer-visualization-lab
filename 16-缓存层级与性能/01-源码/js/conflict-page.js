/**
 * 缓存层级与性能 —— 冲突与伪共享页面
 */
(function (global) {
  'use strict';

  var C = global.CacheAlgorithms;

  var THREADS = [2, 4];
  var ITERS = [10, 20, 50, 100];

  var state = {
    pointers: 4,
    threads: 2,
    iters: 20,
    confResult: null,
    assocList: null,
    fsResult: null
  };

  function init() {
    document.getElementById('ptrRange').addEventListener('input', function () {
      state.pointers = Number(this.value);
      document.getElementById('ptrVal').textContent = state.pointers;
      runConflict();
    });

    document.getElementById('fsThreadsRange').addEventListener('input', function () {
      state.threads = THREADS[Number(this.value)];
      document.getElementById('fsThreadsVal').textContent = state.threads;
      runFS();
    });

    document.getElementById('fsIterRange').addEventListener('input', function () {
      state.iters = ITERS[Number(this.value)];
      document.getElementById('fsIterVal').textContent = state.iters;
      runFS();
    });

    document.getElementById('btnConflict').addEventListener('click', runConflict);
    document.getElementById('btnFS').addEventListener('click', runFS);

    runConflict();
    runFS();
  }

  /* ============================================================
     冲突部分
     ============================================================ */

  function runConflict() {
    var ways = Math.min(state.pointers, 8);

    /* 找出所有指针同组的最小可用配置 */
    state.confResult = C.conflictDemo({
      sizeBytes: 1024, lineBytes: 64, ways: 1,
      pointers: state.pointers, rounds: 4
    });

    state.assocList = C.compareAssociativity({
      sizeBytes: 1024, pointers: state.pointers, rounds: 4,
      wayList: [1, 2, 4, 8]
    });

    renderConfSet();
    renderAssoc();
  }

  /** 画「同一组里的冲突行」 */
  function renderConfSet() {
    var box = document.getElementById('confSetGrid');
    var r = state.confResult;

    /* 画组 0 的槽（直接映射 = 1 个槽）+ 排队想进来的行 */
    var html = '';

    html += '<div class="set-row">' +
      '<span class="sr-idx">组 0</span>' +
      '<span class="set-slots">' +
      '<span class="slot filled" style="background:#fee2e2;border-color:#dc2626;color:#991b1b">' +
      '行 0</span>' +
      '</span></div>';

    html += '<div style="padding:6px 0 0 38px;font-size:10px;color:var(--text-mute)">' +
      '↑ 只有 1 个槽（1 路），但下面这些行都要挤进来：</div>';

    for (var i = 1; i < state.pointers; i++) {
      html += '<div class="set-row">' +
        '<span class="sr-idx">行 ' + (i * r.totalSets) + '</span>' +
        '<span class="set-slots">' +
        '<span class="slot" style="background:#fef3c7;border-color:#d97706;color:#92400e">' +
        'tag ' + i + '</span>' +
        '</span></div>';
    }

    box.innerHTML = html;

    document.getElementById('setDetail').textContent =
      state.pointers + ' 个指针 → 全部映射到组 0';

    var v = document.getElementById('confSetVerdict');
    v.className = 'verdict warn';
    v.innerHTML = '这些指针的地址间隔是 <strong>' + r.stride +
      ' 字节</strong>（正好是缓存总容量），所以它们<strong>全部落在组 0</strong>。<br>' +
      '缓存共 <strong>' + r.totalSets + ' 组</strong>，只用了 1 组 —— ' +
      '但因为相联度只有 1，装不下 ' + state.pointers + ' 个，于是轮转着互相踢。<br>' +
      '这就是<strong>冲突失效</strong>：缓存明明有空位，却用不上。';
  }

  function renderAssoc() {
    var body = document.getElementById('confBody');
    var list = state.assocList;
    var html = '';

    list.forEach(function (x) {
      var cls = x.hitRate === 0 ? 'bad'
        : (x.hitRate >= 0.7 ? 'ok' : 'warn');
      var note;

      if (x.ways < state.pointers) {
        note = '槽不够，全部抖动';
      } else {
        note = '刚好装下，只有冷启动 miss';
      }

      html += '<tr>' +
        '<td class="num" style="font-weight:700">' + x.ways + ' 路</td>' +
        '<td class="num"><span class="tag ' + cls + '">' +
        (x.hitRate * 100).toFixed(1) + '%</span></td>' +
        '<td class="num">' + x.conflict + '</td>' +
        '<td class="txt" style="font-size:11px">' + note + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;

    document.getElementById('confHint').textContent =
      state.pointers + ' 个指针抢同组';

    var v = document.getElementById('confVerdict');
    var need = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].hitRate > 0) { need = list[i].ways; break; }
    }

    if (need === null) {
      v.className = 'verdict bad';
      v.innerHTML = '所有相联度都是 0% 命中 —— 指针数超过了最高相联度。';
    } else {
      var w1 = list.find(function (x) { return x.ways === 1; });
      v.className = 'verdict warn';
      v.innerHTML = '关键发现：这是<strong>门槛效应，不是渐变</strong>。<br>' +
        '1 路命中率 <strong>' + (w1.hitRate * 100).toFixed(0) + '%</strong>，' +
        '2 路<strong>仍然是 ' +
        ((list.find(function (x) { return x.ways === 2; }) || {}).hitRate * 100 || 0).toFixed(0) +
        '%</strong> —— 差一个槽就是全 miss。<br>' +
        '要 <strong>' + need + ' 路</strong>才能装下 ' + state.pointers + ' 个指针。<br>' +
        '<span style="font-size:11px">原因：元素在槽里轮转，LRU 恰好每次淘汰「下一个要用的」，' +
        '这叫<strong>抖动（thrashing）</strong>。真实 CPU 用 8-16 路就是为了让这个门槛足够高。</span>';
    }
  }

  /* ============================================================
     伪共享部分
     ============================================================ */

  function runFS() {
    state.fsResult = C.compareFalseSharing({
      threads: state.threads,
      iterations: state.iters
    });

    renderFS();
    renderFSTrace();
  }

  function renderFS() {
    var body = document.getElementById('fsBody');
    var r = state.fsResult;

    [['同一行（伪共享）', r.bad, 'bad'], ['各占一行（padding）', r.good, 'ok']]
      .forEach(function (pair) {
        var name = pair[0];
        var x = pair[1];
        var cls = pair[2];

        body.innerHTML += '<tr>' +
          '<td><span class="tag ' + cls + '">' + name + '</span></td>' +
          '<td class="num" style="font-weight:' + (x.invalidations ? '700' : '400') +
          ';color:' + (x.invalidations ? '#991b1b' : 'var(--text-dim)') + '">' +
          x.invalidations + '</td>' +
          '<td class="num" style="font-weight:700">' + x.transfers + '</td>' +
          '<td class="num">' + x.transfersPerWrite.toFixed(2) + '</td>' +
          '</tr>';
      });

    var v = document.getElementById('fsVerdict');
    v.className = 'verdict warn';
    v.innerHTML = '两种布局的<strong>写入次数完全一样</strong>（' +
      r.bad.writes + ' 次），但缓存行传输 ' +
      '<strong>' + r.bad.transfers + '</strong> vs <strong>' +
      r.good.transfers + '</strong> —— 相差 <strong>' +
      r.ratio.toFixed(1) + ' 倍</strong>。<br>' +
      '注意失效次数是 <strong>' + r.bad.invalidations +
      '</strong> 而不是 ' + state.iters +
      '：写是严格交替的，<strong>每一次都换线程</strong>，所以除第一次外每次写都失效。<br>' +
      '<span style="font-size:11px">实测经验：伪共享能让多线程程序「加机器反而更慢」。</span>';
  }

  function renderFSTrace() {
    var box = document.getElementById('fsTrace');
    var r = state.fsResult;
    var steps = r.bad.steps;

    document.getElementById('fsHint').textContent =
      steps.length + ' 次行传输';

    if (!steps.length) {
      box.innerHTML = '<div style="padding:10px 14px;color:var(--text-mute);' +
        'font-size:11.5px">同一行布局下，每次写都会抢行。</div>';
      return;
    }

    var html = '';
    /* 只显示前 30 条，最新的在下 */
    steps.slice(0, 30).forEach(function (s, i) {
      var evText = s.event === 'load' ? '首次加载' : '抢走（原属线程 ' + s.from + '）';
      var color = s.event === 'load' ? '#0284c7' : '#dc2626';

      html += '<div class="fs-row">' +
        '<span class="fs-t">轮 ' + s.iter + '</span>' +
        '<span style="color:' + color + '">线程 ' + s.thread + '</span>' +
        '<span class="fs-ev" style="color:' + color + '">' + esc(evText) + '</span>' +
        '<span class="fs-note">行 ' + s.line + '</span>' +
        '</div>';
    });

    if (steps.length > 30) {
      html += '<div style="padding:8px 14px;font-size:10px;color:var(--text-mute)">' +
        '还有 ' + (steps.length - 30) + ' 条未显示</div>';
    }

    box.innerHTML = html;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.conflict = {
    init: init,
    onShow: function () { runConflict(); runFS(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

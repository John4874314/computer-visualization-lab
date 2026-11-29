/**
 * 内存管理页面控制器
 * ============================================================
 * 两种模式：
 *   ① 连续分配 · 动态分区 —— 用户主动申请/释放/紧凑，逐步观察分区变化
 *   ② 分页式 · 页面置换   —— 逐次访问页面，动画展示命中与淘汰
 */
(function () {
  'use strict';

  var M = window.MemoryAlgorithms;
  var $ = function (id) { return document.getElementById(id); };

  var PALETTE = ['#4f6ef7', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4',
                 '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#84cc16'];

  var state = {
    mode: 'partition',
    /* --- 动态分区 --- */
    total: 640,
    partitions: M.createMemory(640),
    cursor: 0,
    partAlgo: 'ff',
    colorOf: {},
    opSeq: 0,
    /* --- 页面置换 --- */
    replAlgo: 'fifo',
    replFrames: [],
    replResult: null,
    replIdx: -1,
    replPlaying: false,
    replTimer: null
  };

  /* ============================================================
     一、动态分区
     ============================================================ */

  function colorFor(pid) {
    if (!state.colorOf[pid]) {
      var used = Object.keys(state.colorOf).length;
      state.colorOf[pid] = PALETTE[used % PALETTE.length];
    }
    return state.colorOf[pid];
  }

  function renderMemBar() {
    var bar = $('memBar');
    var total = state.total;
    bar.innerHTML = state.partitions.map(function (p) {
      var pct = (p.size / total) * 100;
      var showText = pct > 6;   /* 太窄就不写字，避免糊成一团 */
      if (p.free) {
        return '<div class="mem-block free" style="width:' + pct + '%" title="空闲 ' +
               p.start + '~' + (p.start + p.size) + ' (' + p.size + ' KB)">' +
               (showText ? p.size + 'K' : '') + '</div>';
      }
      var c = colorFor(p.pid);
      return '<div class="mem-block" style="width:' + pct + '%;background:' + c + '" title="' +
             p.pid + ' ' + p.start + '~' + (p.start + p.size) + ' (' + p.size + ' KB)">' +
             (showText ? '<span style="text-align:center;line-height:1.25;font-size:10.5px">' +
                         p.pid + '<br><span style="opacity:.8;font-size:9.5px">' + p.size + 'K</span></span>'
                       : '') +
             '</div>';
    }).join('');
    $('memEndLabel').textContent = total + ' KB';
  }

  function renderPartStats(extra) {
    var free = M.freeTotal(state.partitions);
    var largest = M.maxFreeBlock(state.partitions);
    var frag = free > 0 ? 1 - largest / free : 0;

    $('partStatFree').textContent = free + ' KB';
    $('partStatLargest').textContent = largest + ' KB';
    var fragEl = $('partStatFrag');
    fragEl.textContent = (frag * 100).toFixed(1) + '%';
    fragEl.className = 'v ' + (frag > 0.5 ? 'danger' : frag > 0.2 ? 'warn' : 'ok');
  }

  /** 在内存条上高亮刚刚变动的分区 */
  function sparkAndRender() {
    renderMemBar();
    renderPartStats();
    /* 简单脉冲：给所有块加一次动画类 */
    var blocks = $('memBar').querySelectorAll('.mem-block');
    blocks.forEach(function (b) {
      b.classList.add('spark');
      setTimeout(function () { b.classList.remove('spark'); }, 520);
    });
  }

  function note(text, kind) {
    var el = $('partNote');
    el.textContent = text;
    el.style.color = kind === 'error' ? 'var(--danger)'
                   : kind === 'ok' ? '#065f46' : 'var(--text-dim)';
  }

  function resetPartition() {
    try {
      state.total = Math.max(100, Number($('memTotal').value) || 640);
    } catch (e) { state.total = 640; }
    state.partitions = M.createMemory(state.total);
    state.cursor = 0;
    state.colorOf = {};
    state.opSeq = 0;
    sparkAndRender();
    $('memHint').textContent = '初始状态';
    note('已重置为 ' + state.total + ' KB 的连续空闲内存。');
  }

  function doAlloc() {
    var pid = ($('opPid').value || '').trim() || ('J' + (++state.opSeq));
    var size = Math.max(1, Number($('opSize').value) || 1);

    /* 作业名重复检查 */
    if (state.partitions.some(function (p) { return !p.free && p.pid === pid; })) {
      note('作业名「' + pid + '」已存在，请换一个名字。', 'error');
      return;
    }

    var r = M.allocate(state.partitions, size, pid, state.partAlgo, state.cursor);
    if (r.ok) {
      state.partitions = r.partitions;
      state.cursor = r.cursor;
      state.opSeq++;
      sparkAndRender();
      $('memHint').textContent = '已装入 ' + pid;
      note(r.note, 'ok');
    } else {
      sparkAndRender();
      $('memHint').textContent = '分配失败';
      note(r.note, 'error');
    }
  }

  function doFree() {
    var pid = ($('opPid').value || '').trim();
    if (!pid) { note('请先在上方填写要释放的作业名。', 'error'); return; }
    var r = M.freePartition(state.partitions, pid);
    if (r.ok) {
      state.partitions = r.partitions;
      sparkAndRender();
      $('memHint').textContent = '已释放 ' + pid;
      note(r.note, 'ok');
    } else {
      note(r.note, 'error');
    }
  }

  function doCompact() {
    var before = M.maxFreeBlock(state.partitions);
    var r = M.compact(state.partitions);
    state.partitions = r.partitions;
    sparkAndRender();
    $('memHint').textContent = '紧凑完成';
    note(r.note + '（紧凑前最大空闲块仅 ' + before + ' KB）', 'ok');
  }

  var PART_DESC = {
    ff: '从低地址开始查找，选第一个装得下的空闲分区。保留高地址大分区，但低地址会积累大量小碎片。',
    nf: '从上一次分配的位置继续向后查找，使空闲分区分布更均匀，但容易缺乏大分区。',
    bf: '选能满足要求的最小空闲分区，避免大材小用，却会留下大量难以利用的外部碎片。',
    wf: '每次都挑最大的空闲分区，剩余部分不至于太小，但大分区会被迅速切碎耗尽。'
  };

  /* ============================================================
     二、页面置换
     ============================================================ */

  function parseRefInput() {
    return M.parseRef($('refInput').value);
  }

  function renderFrameBlocks(frame) {
    var grid = $('frameGrid');
    if (!frame) {
      grid.innerHTML = '<div style="color:var(--text-mute);font-size:12.5px">尚未开始</div>';
      return;
    }
    grid.innerHTML = frame.frames.map(function (pg, i) {
      var cls = 'pblock';
      if (frame.fault) cls += ' fault';
      else cls += ' hit';
      if (frame.victim !== null && frame.victim !== undefined) {
        /* 被淘汰的位置做闪烁提示 */
      }
      return '<div class="' + cls + '">' +
        '<div class="idx">块 ' + (i + 1) + '</div>' +
        '<div class="pg' + (pg === null ? ' empty' : '') + '">' +
          (pg === null ? '空' : pg) +
        '</div>' +
      '</div>';
    }).join('');

    /* 被淘汰的块单独加脉冲 */
    if (frame.victim !== null && frame.victim !== undefined) {
      var idx = frame.frames.indexOf(frame.page);
      var el = grid.children[idx];
      if (el) el.classList.add('victim');
    }
  }

  function renderRefString() {
    var pages = M.parseRef($('refInput').value);
    var box = $('refString');
    if (!pages.length) {
      box.innerHTML = '<span style="color:var(--text-mute);font-size:12.5px">请输入页面访问串</span>';
      return;
    }
    var upto = state.replIdx;
    box.innerHTML = pages.map(function (p, i) {
      var cls = 'ref-cell';
      if (upto >= 0) {
        if (i > upto) cls += ' done';
        else if (i === upto) cls += ' cur';
        else {
          var f = state.replFrames[i + 1];
          cls += (f && f.fault) ? ' fault' : ' hit';
        }
      }
      return '<div class="' + cls + '">' + p + '</div>';
    }).join('');
  }

  function renderReplStats() {
    /* 边播放边统计：只统计已播放到的部分 */
    if (state.replIdx < 0) {
      ['statFaults', 'statFaultRate', 'statHitRate'].forEach(function (id) {
        $(id).textContent = '—';
      });
      return;
    }
    var played = state.replFrames.slice(1, state.replIdx + 2);
    var faults = played.filter(function (f) { return f.fault; }).length;
    var total = played.length;
    $('statFaults').textContent = faults + ' / ' + total;
    var rate = total ? faults / total : 0;
    $('statFaultRate').textContent = (rate * 100).toFixed(1) + '%';
    $('statHitRate').textContent = ((1 - rate) * 100).toFixed(1) + '%';
    $('statFaultRate').className = 'v ' + (rate > 0.7 ? 'danger' : rate > 0.4 ? 'warn' : 'ok');
  }

  function renderReplCompare() {
    var pages = parseRefInput();
    var frameCount = Number($('frameRange').value);
    if (!pages.length) return;
    var cmp = M.compareReplace(pages, frameCount);
    var maxF = Math.max.apply(null, cmp.map(function (c) { return c.faults; })) || 1;

    $('replCompare').innerHTML = cmp.map(function (c, i) {
      var w = Math.max(4, (c.faults / maxF) * 100);
      var color = i === 0 ? '#10b981' : '#4f6ef7';
      return '<div class="cmp-row">' +
        '<span class="name">' + c.name + '</span>' +
        '<span class="cmp-track"><span class="cmp-fill" style="width:' + w + '%;background:' + color + '"></span></span>' +
        '<span class="num" style="color:' + color + '">' + c.faults + ' 次</span>' +
        '</div>';
    }).join('') +
    '<div style="font-size:11.5px;color:var(--text-mute);margin-top:9px;line-height:1.6">' +
    '物理块 ' + frameCount + ' 个，共 ' + pages.length + ' 次访问。' +
    'OPT 为理论下界；若 FIFO 的缺页数随物理块增加而上升，那就是 Belady 异常。</div>';
  }

  function replNote(text, color) {
    var el = $('replNote');
    el.textContent = text;
    el.style.color = color || 'var(--text-dim)';
  }

  function applyReplFrame() {
    var f = state.replFrames[state.replIdx + 1];
    if (!f) return;
    renderFrameBlocks(f);
    renderRefString();
    renderReplStats();
    if (f.note) replNote(f.note, f.fault ? 'var(--danger)' : '#065f46');
    $('replHint').textContent = '第 ' + f.step + ' 次访问' + (f.fault ? '（缺页）' : '（命中）');
  }

  function prepareRepl() {
    var pages = parseRefInput();
    if (!pages.length) { replNote('页面访问串不能为空。', 'var(--danger)'); return false; }
    var frameCount = Number($('frameRange').value);
    var out = M.runReplace(pages, frameCount, state.replAlgo);
    state.replFrames = out.frames;
    state.replResult = out.result;
    return true;
  }

  function replReset() {
    stopRepl();
    state.replFrames = [];
    state.replResult = null;
    state.replIdx = -1;
    renderFrameBlocks(state.replFrames[0] || { frames: new Array(Number($('frameRange').value)).fill(null) });
    renderRefString();
    renderReplStats();
    renderReplCompare();
    $('replHint').textContent = '等待开始';
    replNote('点击「开始」逐次访问页面。');
  }

  function replStepOnce() {
    if (!state.replFrames.length) {
      if (!prepareRepl()) return false;
      renderFrameBlocks(state.replFrames[0]);
      renderRefString();
    }
    if (state.replIdx >= state.replFrames.length - 2) return false;
    state.replIdx++;
    applyReplFrame();
    return true;
  }

  function replDelay() {
    var sp = Number($('replSpeedRange').value);
    var t = sp / 100;
    return Math.max(0, Math.round(200 * Math.pow(1 - t, 2.2)));
  }

  function replTick() {
    if (!state.replPlaying) return;
    var d = replDelay();
    var n = d < 8 ? Math.max(1, Math.round(16 / (d + 1)) * 3) : 1;
    for (var i = 0; i < n; i++) {
      if (!replStepOnce()) { replFinish(); return; }
    }
    var nd = replDelay();
    if (nd <= 1) state.replTimer = requestAnimationFrame(replTick);
    else state.replTimer = setTimeout(function () { requestAnimationFrame(replTick); }, nd);
  }

  function replPlay() {
    if (state.replPlaying) return;
    if (!state.replFrames.length || state.replIdx >= state.replFrames.length - 2) {
      if (!prepareRepl()) return;
      state.replIdx = -1;
      renderFrameBlocks(state.replFrames[0]);
      renderRefString();
    }
    state.replPlaying = true;
    $('btnReplRun').textContent = '暂停';
    replTick();
  }

  function stopRepl() {
    state.replPlaying = false;
    clearTimeout(state.replTimer);
    cancelAnimationFrame(state.replTimer);
    var b = $('btnReplRun');
    if (b) b.textContent = '开始';
  }

  function replFinish() {
    stopRepl();
    state.replIdx = state.replFrames.length - 2;
    applyReplFrame();
    var r = state.replResult;
    $('replHint').textContent = '完成（' + r.algo + '）';
    replNote('访问结束：共 ' + r.total + ' 次访问，缺页 ' + r.faults + ' 次，缺页率 ' +
             (r.rate * 100).toFixed(1) + '%。', r.rate > 0.5 ? 'var(--danger)' : '#065f46');
    renderReplCompare();
  }

  /* ============================================================
     三、模式切换与初始化
     ============================================================ */
  function switchMode() {
    state.mode = $('memMode').value;
    var isPart = state.mode === 'partition';
    $('partitionCtrl').style.display = isPart ? '' : 'none';
    $('partitionView').style.display = isPart ? '' : 'none';
    $('pagingCtrl').style.display = isPart ? 'none' : '';
    $('pagingView').style.display = isPart ? 'none' : '';

    if (isPart) { sparkAndRender(); renderPartStats(); }
    else { renderRefString(); renderReplCompare(); }
  }

  function init() {
    /* 算法下拉 */
    $('partAlgoSelect').addEventListener('change', function () {
      state.partAlgo = this.value;
      $('partAlgoDesc').textContent = PART_DESC[this.value] || '';
      note('已切换到「' + this.options[this.selectedIndex].text + '」，当前内存状态保持不变。');
    });
    $('partAlgoDesc').textContent = PART_DESC.ff;

    $('memTotal').addEventListener('change', resetPartition);
    $('btnAlloc').addEventListener('click', doAlloc);
    $('btnFree').addEventListener('click', doFree);
    $('btnCompact').addEventListener('click', doCompact);
    $('btnPartReset').addEventListener('click', resetPartition);

    /* 页面置换 */
    var rsel = $('replAlgoSelect');
    rsel.innerHTML = M.replaceRegistry.map(function (m) {
      return '<option value="' + m.id + '">' + m.name + '</option>';
    }).join('');
    function syncReplAlgo() {
      state.replAlgo = rsel.value;
      var meta = M.replaceRegistry.find(function (m) { return m.id === state.replAlgo; });
      $('replAlgoDesc').textContent = meta ? meta.desc : '';
      replReset();
    }
    rsel.addEventListener('change', syncReplAlgo);

    $('frameRange').addEventListener('input', function () {
      $('frameVal').textContent = this.value;
      replReset();
    });

    $('refInput').addEventListener('change', replReset);

    $('replSpeedRange').addEventListener('input', function () {
      $('replSpeedVal').textContent = this.value + '%';
    });

    $('btnReplRun').addEventListener('click', function () {
      if (state.replPlaying) stopRepl();
      else replPlay();
    });

    $('btnReplStep').addEventListener('click', function () {
      stopRepl();
      replStepOnce();
    });

    $('btnReplReset').addEventListener('click', replReset);

    $('memMode').addEventListener('change', switchMode);

    /* 初始化两套视图 */
    resetPartition();
    syncReplAlgo();
    switchMode();
  }

  window.OSPages = window.OSPages || {};
  window.OSPages.memory = {
    onShow: function () {
      if (state.mode === 'partition') sparkAndRender();
      else { renderRefString(); renderReplCompare(); }
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();

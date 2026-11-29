/**
 * 死锁页面控制器
 * ============================================================
 * 两块内容：
 *   ① 银行家算法 —— 资源矩阵编辑 + 安全性检查逐步推导 + 资源请求试探
 *   ② 资源分配图 —— Canvas 交互式绘图 + 环路检测（单实例下有环即死锁）
 */
(function () {
  'use strict';

  var D = window.DeadlockAlgorithms;
  var $ = function (id) { return document.getElementById(id); };

  var state = {
    procNames: [],
    max: [],
    alloc: [],
    available: [],
    /* 推导 */
    frames: [],
    result: null,
    idx: -1,
    playing: false,
    timer: null,
    /* 资源分配图 */
    nodes: [],       // { id, type:'P'|'R', x, y }
    edges: [],       // { from, to }
    linkFrom: null,
    drag: null
  };

  /* ============================================================
     一、矩阵渲染
     ============================================================ */

  /** 载入一份预设数据 */
  function loadPreset(preset) {
    state.procNames = preset.procNames.slice();
    state.available = preset.available.slice();
    state.max = preset.max.map(function (r) { return r.slice(); });
    state.alloc = preset.alloc.map(function (r) { return r.slice(); });
    resetDerive();
    renderAll();
  }

  function renderAll() {
    renderMatrix(null);
    renderAvail();
    renderVerdict(null);
  }

  function renderAvail() {
    $('availDisplay').innerHTML = state.available.map(function (v, i) {
      return '<span class="chip" style="background:#f59e0b">R' + (i + 1) + ' = ' + v + '</span>';
    }).join(' ');
    $('workDisplay').innerHTML =
      '<span style="color:var(--text-mute);font-size:12.5px">推导开始后显示</span>';
  }

  function renderWork(work) {
    if (!work) {
      $('workDisplay').innerHTML =
        '<span style="color:var(--text-mute);font-size:12.5px">推导开始后显示</span>';
      return;
    }
    $('workDisplay').innerHTML = work.map(function (v, i) {
      return '<span class="chip" style="background:#4f6ef7">R' + (i + 1) + ' = ' + v + '</span>';
    }).join(' ');
  }

  function renderMatrix(frame) {
    var need = D.calcNeed(state.max, state.alloc);
    var body = $('dlMatrixBody');
    var cols = state.available.length;

    body.innerHTML = state.procNames.map(function (name, i) {
      var cells = [];
      /* Max（可编辑） */
      for (var j = 0; j < cols; j++) {
        cells.push('<td class="num"><input type="number" min="0" value="' + state.max[i][j] +
                   '" data-t="max" data-i="' + i + '" data-j="' + j + '"></td>');
      }
      /* Allocation（可编辑） */
      for (var k = 0; k < cols; k++) {
        cells.push('<td class="num"><input type="number" min="0" value="' + state.alloc[i][k] +
                   '" data-t="alloc" data-i="' + i + '" data-j="' + k + '"></td>');
      }
      /* Need（只读展示） */
      var needCls = '';
      if (frame) {
        var w = frame.work;
        needCls = D.leq(need[i], w) ? 'done' : '';
      }
      for (var m = 0; m < cols; m++) {
        cells.push('<td class="num ' + needCls + '">' + need[i][m] + '</td>');
      }
      /* 完成标记 */
      var fin = frame ? frame.finish[i] : false;
      var inSeq = frame ? frame.safeSeq.indexOf(name) !== -1 : false;
      var mark = '';
      if (frame) {
        if (inSeq) mark = '<span class="badge green">已入序列</span>';
        else if (fin) mark = '<span class="badge blue">完成</span>';
        else mark = '<span class="badge orange">候选</span>';
      } else {
        mark = '<span class="badge blue">就绪</span>';
      }
      /* 高亮当前帧选中的进程 */
      var rowCls = '';
      if (frame && frame.candidate === i) rowCls = ' style="background:rgba(16,185,129,.10)"';
      else if (frame && inSeq) rowCls = ' style="background:rgba(79,110,247,.05)"';

      return '<tr' + rowCls + '><td class="txt"><b>' + name + '</b></td>' +
             cells.join('') + '<td>' + mark + '</td></tr>';
    }).join('');

    /* 绑定编辑事件 */
    body.querySelectorAll('input').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var t = inp.dataset.t, i = Number(inp.dataset.i), j = Number(inp.dataset.j);
        var v = Math.max(0, Number(inp.value) || 0);
        if (t === 'max') state.max[i][j] = v;
        else {
          if (v > state.max[i][j]) { v = state.max[i][j]; }   /* 已分配不能超过最大需求 */
          state.alloc[i][j] = v;
        }
        inp.value = v;
        resetDerive();
        renderMatrix(null);
        renderVerdict(null);
      });
    });
  }

  function renderSafeSeq(seq) {
    var box = $('safeSeqBox');
    if (!seq || !seq.length) {
      box.innerHTML = '<span style="color:var(--text-mute);font-size:12.5px">尚未排出任何进程</span>';
      return;
    }
    box.innerHTML = seq.map(function (n) {
      return '<span class="seq-node">' + n + '</span>';
    }).join('<span class="seq-arrow">→</span>');
  }

  function renderVerdict(info, reqResult) {
    var box = $('dlVerdictBox');
    if (reqResult) {
      var cls = reqResult.granted ? 'ok' : (reqResult.stage === 'unsafe' ? 'danger' : 'warn');
      box.innerHTML = '<div class="verdict ' + cls + '"><strong>' +
        (reqResult.granted ? '请求被满足' : '请求被拒绝') + '</strong>　' +
        reqResult.reason + '</div>';
      return;
    }
    if (!info) { box.innerHTML = ''; return; }
    var c = info.safe ? 'ok' : 'danger';
    box.innerHTML = '<div class="verdict ' + c + '">' +
      (info.safe
        ? '<strong>系统处于安全状态</strong>　存在安全序列，按此顺序分配资源可保证所有进程都能完成。'
        : '<strong>系统处于不安全状态</strong>　无法找到完整的执行顺序，继续分配可能导致死锁，应拒绝新的资源请求。') +
      '</div>';
  }

  /* ============================================================
     二、安全性检查推导
     ============================================================ */

  function resetDerive() {
    stopPlay();
    state.frames = [];
    state.result = null;
    state.idx = -1;
    renderSafeSeq([]);
    renderWork(null);
    renderMatrix(null);
    $('dlNote').textContent = '点击左侧「开始推导」，系统会逐步寻找 Need ≤ Work 的进程。';
    $('dlNote').style.color = 'var(--text-dim)';
  }

  function prepare() {
    var gen = D.safetyCheck(state.available, state.max, state.alloc, state.procNames);
    var frames = [];
    var r = gen.next();
    while (!r.done) { frames.push(r.value); r = gen.next(); }
    state.frames = frames;
    state.result = r.value;
  }

  function applyFrame() {
    var f = state.frames[state.idx];
    if (!f) return;
    renderMatrix(f);
    renderWork(f.work);
    renderSafeSeq(f.safeSeq);
    $('dlNote').textContent = f.note;
    $('dlNote').style.color = f.step > 0 ? 'var(--text)' : 'var(--text-dim)';
  }

  function stepOnce() {
    if (!state.frames.length) {
      prepare();
      state.idx = 0;
      applyFrame();
      return true;
    }
    if (state.idx >= state.frames.length - 1) return false;
    state.idx++;
    applyFrame();
    return true;
  }

  function dlDelay() {
    var sp = Number($('dlSpeedRange').value);
    var t = sp / 100;
    return Math.max(0, Math.round(520 * Math.pow(1 - t, 2.0)));
  }

  function tick() {
    if (!state.playing) return;
    var d = dlDelay();
    var n = d < 8 ? Math.max(1, Math.round(16 / (d + 1)) * 2) : 1;
    for (var i = 0; i < n; i++) {
      if (!stepOnce()) { finish(); return; }
    }
    var nd = dlDelay();
    if (nd <= 1) state.timer = requestAnimationFrame(tick);
    else state.timer = setTimeout(function () { requestAnimationFrame(tick); }, nd);
  }

  function play() {
    if (state.playing) return;
    if (!state.frames.length || state.idx >= state.frames.length - 1) {
      if (state.frames.length && state.idx >= state.frames.length - 1) {
        state.idx = -1;
        state.frames = [];
      }
      prepare();
      state.idx = -1;
    }
    state.playing = true;
    $('btnDlRun').textContent = '暂停';
    tick();
  }

  function stopPlay() {
    state.playing = false;
    clearTimeout(state.timer);
    cancelAnimationFrame(state.timer);
    var b = $('btnDlRun');
    if (b) b.textContent = '开始推导';
  }

  function finish() {
    stopPlay();
    state.idx = state.frames.length - 1;
    applyFrame();
    if (state.result) {
      renderVerdict({ safe: state.result.safe, seq: state.result.seq });
    }
  }

  /* ============================================================
     三、资源请求
     ============================================================ */
  function doRequest() {
    var pi = Number($('reqProc').value);
    var req = String($('reqVec').value).split(/[\s,，、]+/)
      .filter(function (s) { return s !== ''; }).map(function (s) { return Number(s) || 0; });

    while (req.length < state.available.length) req.push(0);
    req = req.slice(0, state.available.length);

    var r = D.requestResources(state.available, state.max, state.alloc, state.procNames, pi, req);
    renderVerdict(null, r);
    renderSafeSeq(r.safeInfo && r.safeInfo.safe ? r.safeInfo.seq : []);

    if (r.granted) {
      /* 真正落实分配 */
      state.available = r.available;
      state.alloc = r.alloc;
      resetDerive();
      renderMatrix(null);
      renderAvail();
    } else if (r.stage === 'unsafe') {
      resetDerive();
      renderMatrix(null);
    }
    renderVerdict(null, r);
  }

  function renderReqProc() {
    $('reqProc').innerHTML = state.procNames.map(function (n, i) {
      return '<option value="' + i + '">' + n + '</option>';
    }).join('');
  }

  /* ============================================================
     四、资源分配图
     ============================================================ */
  var cv, ctx, CW = 0, CH = 320;

  function fitGraph() {
    var dpr = window.devicePixelRatio || 1;
    CW = cv.parentElement.clientWidth;
    if (CW <= 0) return false;
    cv.width = Math.round(CW * dpr);
    cv.height = Math.round(CH * dpr);
    cv.style.height = CH + 'px';
    ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  function nodeById(id) {
    return state.nodes.find(function (n) { return n.id === id; });
  }

  function drawGraph() {
    if (!fitGraph()) return;
    ctx.clearRect(0, 0, CW, CH);

    /* 判断哪些边在环上 */
    var cyc = D.detectCycle(state.edges);
    var cycleNodes = {};
    if (cyc.hasCycle) cyc.path.forEach(function (n) { cycleNodes[n] = true; });

    /* --- 画边 --- */
    state.edges.forEach(function (e) {
      var a = nodeById(e.from), b = nodeById(e.to);
      if (!a || !b) return;
      var onCycle = cyc.hasCycle && (function () {
        for (var i = 0; i < cyc.path.length - 1; i++) {
          if (cyc.path[i] === e.from && cyc.path[i + 1] === e.to) return true;
        }
        return false;
      })();

      var dx = b.x - a.x, dy = b.y - a.y;
      var dist = Math.sqrt(dx * dx + dy * dy) || 1;
      var ux = dx / dist, uy = dy / dist;
      var r1 = a.type === 'P' ? 20 : 22;
      var r2 = b.type === 'P' ? 20 : 22;
      var x1 = a.x + ux * r1, y1 = a.y + uy * r1;
      var x2 = b.x - ux * r2, y2 = b.y - uy * r2;

      ctx.strokeStyle = onCycle ? '#ef4444' : '#94a3b8';
      ctx.lineWidth = onCycle ? 2.6 : 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      /* 箭头 */
      var ang = Math.atan2(y2 - y1, x2 - x1);
      var ah = 8;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - ah * Math.cos(ang - 0.4), y2 - ah * Math.sin(ang - 0.4));
      ctx.lineTo(x2 - ah * Math.cos(ang + 0.4), y2 - ah * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fill();
    });

    /* --- 画节点 --- */
    state.nodes.forEach(function (n) {
      var inCycle = cyc.hasCycle && cycleNodes[n.id];
      if (n.type === 'P') {
        ctx.beginPath();
        ctx.arc(n.x, n.y, 20, 0, Math.PI * 2);
        ctx.fillStyle = inCycle ? '#fee2e2' : '#eef1fe';
        ctx.fill();
        ctx.strokeStyle = inCycle ? '#ef4444' : '#4f6ef7';
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.fillStyle = inCycle ? '#fee2e2' : '#fef3c7';
        ctx.fillRect(n.x - 22, n.y - 20, 44, 40);
        ctx.strokeStyle = inCycle ? '#ef4444' : '#f59e0b';
        ctx.lineWidth = 2;
        ctx.strokeRect(n.x - 22, n.y - 20, 44, 40);
      }
      ctx.fillStyle = '#1f2937';
      ctx.font = 'bold 12px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.id, n.x, n.y + 1);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    });

    /* --- 结论 --- */
    var hint = $('dlGraphHint');
    if (hint) {
      hint.textContent = state.nodes.length
        ? (cyc.hasCycle ? '检测到环路 → 存在死锁' : '未检测到环路')
        : '双击加进程 · 右键加资源 · 依次点两节点连边';
      hint.style.color = cyc.hasCycle ? 'var(--danger)' : 'var(--text-mute)';
    }
    return cyc;
  }

  function addNode(type, x, y) {
    var prefix = type === 'P' ? 'P' : 'R';
    var n = 1;
    while (nodeById(prefix + n)) n++;
    state.nodes.push({ id: prefix + n, type: type, x: x, y: y });
    drawGraph();
    reportCycle();
  }

  function reportCycle() {
    var cyc = D.detectCycle(state.edges);
    var box = $('dlVerdictBox');
    if (!state.edges.length) return;
    if (cyc.hasCycle) {
      box.innerHTML = '<div class="verdict danger"><strong>检测到资源环路</strong>　' +
        cyc.path.join(' → ') +
        '。在每类资源仅一个实例的前提下，这意味着系统已经死锁。</div>';
    }
  }

  function initGraph() {
    cv = $('dlGraphCanvas');

    function pos(e) {
      var r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    cv.addEventListener('dblclick', function (e) {
      var p = pos(e);
      /* 避开已有节点 */
      if (state.nodes.some(function (n) {
        return Math.abs(n.x - p.x) < 30 && Math.abs(n.y - p.y) < 30;
      })) return;
      addNode('P', p.x, p.y);
    });

    cv.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      var p = pos(e);
      if (state.nodes.some(function (n) {
        return Math.abs(n.x - p.x) < 30 && Math.abs(n.y - p.y) < 30;
      })) return;
      addNode('R', p.x, p.y);
    });

    cv.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      var p = pos(e);
      var hit = null;
      for (var i = state.nodes.length - 1; i >= 0; i--) {
        var n = state.nodes[i];
        var rr = n.type === 'P' ? 20 : 24;
        if (Math.sqrt((n.x - p.x) * (n.x - p.x) + (n.y - p.y) * (n.y - p.y)) <= rr) { hit = n; break; }
      }
      if (!hit) return;

      if (state.linkFrom && state.linkFrom !== hit.id) {
        /* 第二次点击 → 连边 */
        var exists = state.edges.some(function (ed) {
          return ed.from === state.linkFrom && ed.to === hit.id;
        });
        if (!exists) state.edges.push({ from: state.linkFrom, to: hit.id });
        state.linkFrom = null;
        drawGraph();
        reportCycle();
        return;
      }
      state.drag = hit;
      state.linkFrom = hit.id;
    });

    window.addEventListener('mousemove', function (e) {
      if (!state.drag) return;
      var r = cv.getBoundingClientRect();
      state.drag.x = e.clientX - r.left;
      state.drag.y = e.clientY - r.top;
      drawGraph();
    });

    window.addEventListener('mouseup', function () {
      if (state.drag) { state.drag = null; drawGraph(); }
    });

    $('btnGraphPreset').addEventListener('click', function () {
      /* 画布宽度是动态的，节点位置按实际宽度居中排布 */
      if (!CW) fitGraph();
      var cx = CW / 2, cy = CH / 2;
      state.nodes = [
        { id: 'P1', type: 'P', x: cx - 170, y: cy - 80 },
        { id: 'P2', type: 'P', x: cx + 50, y: cy - 80 },
        { id: 'R1', type: 'R', x: cx - 170, y: cy + 80 },
        { id: 'R2', type: 'R', x: cx + 50, y: cy + 80 },
        { id: 'P3', type: 'P', x: cx + 260, y: cy }
      ];
      state.edges = [
        { from: 'P1', to: 'R1' }, { from: 'R1', to: 'P2' },
        { from: 'P2', to: 'R2' }, { from: 'R2', to: 'P1' },
        { from: 'P3', to: 'R1' }
      ];
      state.linkFrom = null;
      drawGraph();
      reportCycle();
    });

    $('btnGraphClear').addEventListener('click', function () {
      state.nodes = []; state.edges = []; state.linkFrom = null;
      drawGraph();
      $('dlVerdictBox').innerHTML = '';
    });

    window.addEventListener('resize', function () { drawGraph(); });
    drawGraph();
  }

  /* ============================================================
     五、初始化
     ============================================================ */
  function init() {
    loadPreset(D.presets.safe);
    renderReqProc();

    $('btnPresetSafe').addEventListener('click', function () {
      loadPreset(D.presets.safe);
      renderReqProc();
    });
    $('btnPresetUnsafe').addEventListener('click', function () {
      loadPreset(D.presets.unsafe);
      renderReqProc();
    });

    $('dlSpeedRange').addEventListener('input', function () {
      $('dlSpeedVal').textContent = this.value + '%';
    });

    $('btnDlRun').addEventListener('click', function () {
      if (state.playing) stopPlay();
      else play();
    });

    $('btnDlStep').addEventListener('click', function () {
      stopPlay();
      stepOnce();
    });

    $('btnDlReset').addEventListener('click', resetDerive);

    $('btnRequest').addEventListener('click', doRequest);

    initGraph();
  }

  window.OSPages = window.OSPages || {};
  window.OSPages.deadlock = {
    onShow: function () { drawGraph(); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();

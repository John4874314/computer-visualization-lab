/* ==========================================================================
   迷宫生成与寻路 —— 页面控制器
   ---------------------------------------------------------------------------
   功能：
   - 可视化三种迷宫生成算法（逐帧展示挖墙/开门过程）
   - 可视化四种寻路算法（逐帧展示探索过程 + 最终路径）
   - 支持鼠标拖拽调整起点/终点、涂改墙体
   - 单步 / 播放 / 调速 / 重置
   - 统计：路径长度、扩展节点数、耗时，用于算法对比
   ========================================================================== */

(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  const canvas       = $('mazeCanvas');
  const ctx          = canvas.getContext('2d');
  const genSelect    = $('mazeGenSelect');
  const searchSelect = $('mazeSearchSelect');
  const sizeSelect   = $('mazeSizeSelect');
  const speedRange   = $('mazeSpeedRange');
  const speedVal     = $('mazeSpeedVal');
  const heurSelect   = $('heurSelect');
  const weightRange  = $('weightRange');
  const weightVal    = $('weightVal');
  const diagCheck    = $('diagCheck');
  const btnGen       = $('btnGenMaze');
  const btnSearch    = $('btnSearch');
  const btnPause     = $('btnPauseSearch');
  const btnStep      = $('btnStepSearch');
  const btnClearPath = $('btnClearPath');
  const overlay      = $('mazeOverlay');

  /* ------------------------------------------------------------------
     配色：浅色主题下的功能分区
     ------------------------------------------------------------------ */
  const COLOR = {
    wall:      '#334155',    // 墙
    road:      '#ffffff',    // 通路
    visited:   '#c7dbff',    // 已探索
    frontier:  '#9dc0f7',    // 待探索（边界）
    current:   '#f59e0b',    // 当前扩展节点
    path:      '#fbbf24',    // 最终路径
    start:     '#10b981',    // 起点
    goal:      '#ef4444',    // 终点
    grid:      '#e6ecf4'     // 网格线
  };

  /* ------------------------------------------------------------------
     状态
     ------------------------------------------------------------------ */
  const state = {
    cols: 41,
    rows: 41,
    grid: null,
    start: 0,
    goal: 0,
    gen: null,                 // 当前活动生成器（迷宫或寻路）
    mode: 'idle',              // idle | genmaze | search
    frame: null,
    playing: false,
    timer: null,
    done: false,
    stepIndex: 0,
    cell: 14,                  // 单元格像素尺寸（渲染时计算）
    dragging: null,            // 'start' | 'goal' | 'wall'
    dragWallValue: null,
    stats: { pathLen: 0, expanded: 0, elapsed: 0 },
    lastOptions: null          // 上次寻路参数，便于重跑
  };

  const idx = (x, y) => y * state.cols + x;
  const isWall = i => state.grid[i] === MazeEngine.WALL;

  /* ------------------------------------------------------------------
     初始化网格：全墙 + 外框，起点左上、终点右下
     ------------------------------------------------------------------ */
  function initEmptyGrid() {
    state.grid = new Array(state.cols * state.rows).fill(MazeEngine.WALL);
    state.start = idx(1, 1);
    state.goal  = idx(state.cols - 2, state.rows - 2);
    state.frame = null;
    state.stepIndex = 0;
    state.stats = { pathLen: 0, expanded: 0, elapsed: 0 };
  }

  /* ------------------------------------------------------------------
     Canvas 尺寸
     ------------------------------------------------------------------ */
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const wrapW = canvas.parentElement.clientWidth - 24;
    const maxSide = Math.min(wrapW, 620);
    const side = Math.max(320, maxSide);

    canvas.style.height = side + 'px';
    canvas.width  = Math.round(side * dpr);
    canvas.height = Math.round(side * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    state.cell = side / state.cols;
    return side;
  }

  /* ------------------------------------------------------------------
     渲染
     ------------------------------------------------------------------ */
  function render() {
    const side = resizeCanvas();
    const cell = state.cell;
    const cols = state.cols, rows = state.rows;

    ctx.clearRect(0, 0, side, side);

    const f = state.frame;
    const visitedSet  = f ? new Set(f.visited || []) : new Set();
    const frontierSet = f ? new Set(f.frontier || []) : new Set();
    const pathSet     = f ? new Set(f.path || []) : new Set();
    const current     = f ? f.current : (state.mode === 'genmaze' && f ? f.current : null);

    // 逐格绘制。用 fillRect 而非 strokeRect，避免大量绘制调用拖慢性能。
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = idx(x, y);
        const px = x * cell, py = y * cell;
        let color;

        if (state.grid[i] === MazeEngine.WALL) {
          color = COLOR.wall;
        } else if (pathSet.has(i)) {
          color = COLOR.path;
        } else if (i === state.start) {
          color = COLOR.start;
        } else if (i === state.goal) {
          color = COLOR.goal;
        } else if (visitedSet.has(i)) {
          color = COLOR.visited;
        } else if (frontierSet.has(i)) {
          color = COLOR.frontier;
        } else {
          color = COLOR.road;
        }

        ctx.fillStyle = color;

        // 用「向上取整」的尺寸避免格子之间出现 1px 白缝
        const w = Math.ceil(cell + 0.5);
        ctx.fillRect(px, py, w, w);
      }
    }

    // 当前扩展节点用醒目色块覆盖
    if (current !== null && current !== undefined && !pathSet.has(current)) {
      const cx = (current % cols) * cell;
      const cy = Math.floor(current / cols) * cell;
      ctx.fillStyle = COLOR.current;
      ctx.fillRect(cx, cy, Math.ceil(cell + 0.5), Math.ceil(cell + 0.5));
    }

    // 起终点标记（画圆点，便于在色块中辨认）
    drawMarker(state.start, COLOR.start);
    drawMarker(state.goal, COLOR.goal);

    // 网格线：格子足够大时才画，避免视觉噪点
    if (cell >= 10) {
      ctx.strokeStyle = COLOR.grid;
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      for (let i = 1; i < cols; i++) {
        ctx.moveTo(Math.round(i * cell) + 0.5, 0);
        ctx.lineTo(Math.round(i * cell) + 0.5, side);
      }
      for (let j = 1; j < rows; j++) {
        ctx.moveTo(0, Math.round(j * cell) + 0.5);
        ctx.lineTo(side, Math.round(j * cell) + 0.5);
      }
      ctx.stroke();
    }
  }

  function drawMarker(i, color) {
    if (i === undefined || i === null || i < 0) return;
    const cell = state.cell;
    const x = (i % state.cols) * cell + cell / 2;
    const y = Math.floor(i / state.cols) * cell + cell / 2;
    const r = Math.max(2, Math.min(cell * 0.32, 7));

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.arc(x, y, r + 1.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /* ------------------------------------------------------------------
     统计显示
     ------------------------------------------------------------------ */
  function renderStats() {
    $('mPathLen').textContent  = state.stats.pathLen || '—';
    $('mExpanded').textContent = state.stats.expanded || '—';
    $('mSteps').textContent    = state.stepIndex.toLocaleString();
    $('mElapsed').textContent  = state.stats.elapsed ? state.stats.elapsed.toFixed(1) + ' ms' : '—';
    $('mSize').textContent     = `${state.cols}×${state.rows}`;
  }

  /* ------------------------------------------------------------------
     生成迷宫
     ------------------------------------------------------------------ */
  function startGenerate() {
    stopPlay();
    const meta = MazeEngine.generators.find(g => g.id === genSelect.value);
    if (!meta) return;

    initEmptyGrid();
    state.mode = 'genmaze';
    state.gen = meta.fn(state.cols, state.rows);
    state.done = false;
    state.frame = { grid: state.grid.slice(), current: null, note: '开始生成…' };
    state.stepIndex = 0;
    hideOverlay();
    render();
    renderStats();

    // 生成动画直接跑，速度跟随滑块
    state.playing = true;
    runLoop(meta.name);
  }

  /* ------------------------------------------------------------------
     开始寻路
     ------------------------------------------------------------------ */
  function startSearch() {
    stopPlay();
    const meta = MazeEngine.searchers.find(s => s.id === searchSelect.value);
    if (!meta) return;

    // 寻路前必须保证起终点均在通路上
    if (isWall(state.start) || isWall(state.goal)) {
      showOverlay('起终点位于墙上', '请先把起点或终点拖到通路上，或点击「生成迷宫」。');
      return;
    }

    const options = {
      heuristic: heurSelect.value,
      weight: Number(weightRange.value) / 100,
      diagonal: diagCheck.checked
    };
    state.lastOptions = options;

    state.mode = 'search';
    state.done = false;
    state.frame = { visited: [], path: [], current: state.start, frontier: [], note: '开始搜索…' };
    state.stepIndex = 0;
    state.stats = { pathLen: 0, expanded: 0, elapsed: 0 };
    hideOverlay();

    // 清掉上一轮的结果（保留墙体）
    state.gen = meta.fn(state.grid, state.cols, state.rows, state.start, state.goal, options);

    state.playing = true;
    runLoop(meta.name);
  }

  /* ------------------------------------------------------------------
     播放循环：同时服务于「生成迷宫」和「寻路」两种生成器
     ------------------------------------------------------------------ */
  function runLoop(label) {
    if (!state.stats.t0) state.stats.t0 = performance.now();

    const tick = () => {
      if (!state.playing) return;

      const budget = frameCost();
      let steps = stepsPerTick();

      for (let s = 0; s < steps; s++) {
        const res = state.gen.next();
        if (res.done) {
          finish(label, res.value);
          return;
        }
        state.frame = res.value;
        state.stepIndex++;

        // 迷宫生成过程中同步更新真正的网格，保证后续寻路可用
        if (state.mode === 'genmaze' && res.value.grid) {
          state.grid = res.value.grid.slice();
        }
      }

      state.stats.elapsed = performance.now() - state.stats.t0;
      if (state.stepIndex % 5 === 0) renderStats();
      render();

      const delay = frameCost();
      state.timer = delay <= 1
        ? requestAnimationFrame(tick)
        : setTimeout(() => requestAnimationFrame(tick), delay);
    };

    state.timer = requestAnimationFrame(tick);
  }

  function frameCost() {
    const sp = Number(speedRange.value);       // 1~100
    const t = sp / 100;
    if (sp >= 96) return 0;                    // 极速挡
    return Math.round(110 * Math.pow(1 - t, 3.0));
  }

  // 每帧连推步数：速度越高越多，保证大网格下高速挡不掉帧
  function stepsPerTick() {
    const sp = Number(speedRange.value);
    if (sp >= 96) return 600;
    if (sp >= 80) return 30;
    if (sp >= 60) return 6;
    if (sp >= 40) return 2;
    return 1;
  }

  function finish(label, result) {
    state.playing = false;
    if (state.timer) { clearTimeout(state.timer); cancelAnimationFrame(state.timer); state.timer = null; }
    state.done = true;
    state.stats.elapsed = performance.now() - (state.stats.t0 || performance.now());

    if (state.mode === 'genmaze' && state.frame && state.frame.grid) {
      state.grid = state.frame.grid.slice();
      state.stats.t0 = 0;
      state.stats.elapsed = 0;
      renderStats();
      showOverlay(`${label} 完成`, '点击「开始寻路」运行所选寻路算法，或拖动起终点后重跑。');
    } else if (result) {
      state.stats.pathLen = result.found ? result.path.length : 0;
      state.stats.expanded = result.expanded;
      state.frame = {
        visited: result.visitedOrder, path: result.path,
        current: null, frontier: [], note: ''
      };
      renderStats();
      if (result.found) {
        showOverlay('寻路完成',
          `路径长度 ${result.path.length} 步，扩展 ${result.expanded} 个节点，用时 ${state.stats.elapsed.toFixed(1)} ms。`);
      } else {
        showOverlay('未找到路径', '终点被墙体完全隔开，无法到达。');
      }
    }

    render();
    state.gen = null;
  }

  function stopPlay() {
    state.playing = false;
    if (state.timer) { clearTimeout(state.timer); cancelAnimationFrame(state.timer); state.timer = null; }
  }

  /* ------------------------------------------------------------------
     浮层
     ------------------------------------------------------------------ */
  function showOverlay(title, detail) {
    overlay.innerHTML = `<strong>${title}</strong><span>${detail || ''}</span>`;
    overlay.classList.add('show');
  }
  function hideOverlay() { overlay.classList.remove('show'); }

  /* ------------------------------------------------------------------
     鼠标交互：拖拽起终点、涂改墙体
     ------------------------------------------------------------------ */
  function eventToCell(e) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - rect.left) / state.cell);
    const y = Math.floor((e.clientY - rect.top) / state.cell);
    if (x < 0 || y < 0 || x >= state.cols || y >= state.rows) return -1;
    return idx(x, y);
  }

  function bindCanvas() {
    canvas.addEventListener('mousedown', (e) => {
      const i = eventToCell(e);
      if (i < 0) return;
      stopPlay();

      if (i === state.start)      { state.dragging = 'start'; return; }
      if (i === state.goal)       { state.dragging = 'goal'; return; }

      // 空白处左键涂墙、右键擦墙
      state.dragging = 'wall';
      state.dragWallValue = e.button === 2 ? MazeEngine.ROAD : MazeEngine.WALL;
      if (state.grid[i] !== state.dragWallValue) {
        state.grid[i] = state.dragWallValue;
      }
      clearSearchResult();
      render();
    });

    canvas.addEventListener('mousemove', (e) => {
      if (!state.dragging) return;
      const i = eventToCell(e);
      if (i < 0) return;

      if (state.dragging === 'start') {
        if (i !== state.goal && !isWall(i)) { state.start = i; state.frame = null; clearSearchResult(); render(); }
      } else if (state.dragging === 'goal') {
        if (i !== state.start && !isWall(i)) { state.goal = i; state.frame = null; clearSearchResult(); render(); }
      } else {
        if (i !== state.start && i !== state.goal && state.grid[i] !== state.dragWallValue) {
          state.grid[i] = state.dragWallValue;
          render();
        }
      }
    });

    const endDrag = () => { state.dragging = null; };
    canvas.addEventListener('mouseup', endDrag);
    canvas.addEventListener('mouseleave', endDrag);

    // 禁用右键菜单，方便右键擦墙
    canvas.addEventListener('contextmenu', e => e.preventDefault());
  }

  function clearSearchResult() {
    if (state.mode === 'search') {
      state.frame = null;
      state.stepIndex = 0;
      state.stats = { pathLen: 0, expanded: 0, elapsed: 0 };
      renderStats();
    }
  }

  /* ------------------------------------------------------------------
     事件绑定
     ------------------------------------------------------------------ */
  function bind() {
    btnGen.addEventListener('click', startGenerate);
    btnSearch.addEventListener('click', startSearch);

    btnPause.addEventListener('click', () => {
      if (state.playing) {
        stopPlay();
        btnPause.textContent = '继续';
      } else if (state.gen && !state.done) {
        state.playing = true;
        btnPause.textContent = '暂停';
        runLoop('继续');
      }
    });

    btnStep.addEventListener('click', () => {
      stopPlay();
      if (!state.gen || state.done) return;
      const res = state.gen.next();
      if (res.done) { finish('单步', res.value); return; }
      state.frame = res.value;
      state.stepIndex++;
      if (state.mode === 'genmaze' && res.value.grid) state.grid = res.value.grid.slice();
      render();
      renderStats();
    });

    btnClearPath.addEventListener('click', () => {
      stopPlay();
      stopPlay();
      state.gen = null;
      state.done = false;
      state.mode = 'idle';
      state.frame = null;
      state.stepIndex = 0;
      state.stats = { pathLen: 0, expanded: 0, elapsed: 0 };
      btnPause.textContent = '暂停';
      renderStats();
      render();
      hideOverlay();
    });

    speedRange.addEventListener('input', () => {
      speedVal.textContent = speedRange.value + '%';
    });

    weightRange.addEventListener('input', () => {
      weightVal.textContent = (Number(weightRange.value) / 100).toFixed(1);
    });

    // 更换尺寸 = 重建网格
    sizeSelect.addEventListener('change', () => {
      const n = Number(sizeSelect.value);
      state.cols = n;
      state.rows = n;
      stopPlay();
      initEmptyGrid();
      state.mode = 'idle';
      render();
      renderStats();
      showOverlay('网格已重置', `当前尺寸 ${n}×${n}，请先点击「生成迷宫」。`);
    });

    // 启发函数与权重仅在 A* 下生效
    searchSelect.addEventListener('change', () => {
      const isAstar = searchSelect.value === 'astar';
      heurSelect.disabled = !isAstar;
      weightRange.disabled = !isAstar;
      diagCheck.disabled = !isAstar;
    });

    window.addEventListener('resize', () => render());
  }

  /* ------------------------------------------------------------------
     初始化
     ------------------------------------------------------------------ */
  function init() {
    genSelect.innerHTML = MazeEngine.generators
      .map(g => `<option value="${g.id}">${g.name}</option>`).join('');
    searchSelect.innerHTML = MazeEngine.searchers
      .map(s => `<option value="${s.id}">${s.name}</option>`).join('');

    speedVal.textContent = speedRange.value + '%';
    weightVal.textContent = (Number(weightRange.value) / 100).toFixed(1);
    heurSelect.disabled = true;
    weightRange.disabled = true;
    diagCheck.disabled = true;

    initEmptyGrid();
    bind();
    bindCanvas();
    render();
    renderStats();

    showOverlay('准备就绪',
      '先点击「生成迷宫」得到可通行地图，再选择寻路算法点击「开始寻路」。<br>可拖动绿色起点、红色终点；左键涂墙、右键擦墙。');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

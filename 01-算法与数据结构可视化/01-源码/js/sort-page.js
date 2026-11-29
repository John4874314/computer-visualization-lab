/* ==========================================================================
   排序可视化 —— 页面控制器
   ---------------------------------------------------------------------------
   职责：
   1. 生成/重置随机数组（支持六种初始分布：随机、近乎有序、逆序、少量唯一值、
      已排序、锯齿）
   2. 用一个「播放器」驱动任意排序算法生成器：支持开始/暂停/单步/重置/调速
   3. 把帧数据渲染到 Canvas（柱状图 + 高亮 + 已就位标记）
   4. 统计比较次数、交换次数、耗时，并与理论复杂度对照
   ========================================================================== */

(() => {
  'use strict';

  /* ------------------------------------------------------------------
     一、DOM 引用
     ------------------------------------------------------------------ */
  const $ = id => document.getElementById(id);

  const canvas      = $('sortCanvas');
  const ctx         = canvas.getContext('2d');
  const algoSelect  = $('algoSelect');
  const sizeRange   = $('sizeRange');
  const sizeVal     = $('sizeVal');
  const speedRange  = $('speedRange');
  const speedVal    = $('speedVal');
  const distSelect  = $('distSelect');
  const btnNew      = $('btnNew');
  const btnStart    = $('btnStart');
  const btnPause    = $('btnPause');
  const btnStep     = $('btnStep');
  const btnReset    = $('btnReset');
  const overlay     = $('overlayMsg');

  /* ------------------------------------------------------------------
     二、配色方案：柱子的不同状态用不同颜色
     ------------------------------------------------------------------ */
  const COLOR = {
    idle:       '#93b4e8',   // 普通柱子
    compareA:   '#f59e0b',   // 主要比较对象
    compareB:   '#ef4444',   // 次要比较对象
    pivot:      '#8b5cf6',   // 基准/特殊标记
    sorted:     '#34d399',   // 已就位
    sortedTop:  '#10b981',   // 已就位（顶部渐变色，让完成态更醒目）
    text:       '#5b6777'
  };

  /* ------------------------------------------------------------------
     三、全局状态
     ------------------------------------------------------------------ */
  const state = {
    arr: [],            // 当前工作数组
    original: [],       // 初始数组（重置用）
    gen: null,          // 当前算法的生成器实例
    currentFrame: null, // 当前显示的帧
    playing: false,     // 是否正在自动播放
    timer: null,        // requestAnimationFrame 或 setTimeout 句柄
    done: false,        // 是否排序完成
    stats: { compare: 0, swap: 0, startTime: 0, elapsed: 0 }
  };

  /* ------------------------------------------------------------------
     四、数组生成器：六种分布
     ------------------------------------------------------------------ */
  function generateArray(n, dist) {
    const arr = [];
    const base = 5;                 // 最小值，避免高度为 0 看不见
    const span = 95;                // 数值跨度

    switch (dist) {
      case 'random':
        for (let i = 0; i < n; i++) arr.push(base + Math.floor(Math.random() * span) + 1);
        break;

      case 'nearly':              // 近乎有序：先生成有序，再随机扰动少量元素
        for (let i = 0; i < n; i++) arr.push(base + Math.round((i + 1) / n * span));
        {
          const swaps = Math.max(1, Math.floor(n * 0.08));
          for (let s = 0; s < swaps; s++) {
            const i = Math.floor(Math.random() * n);
            const j = Math.min(n - 1, i + 1 + Math.floor(Math.random() * 3));
            [arr[i], arr[j]] = [arr[j], arr[i]];
          }
        }
        break;

      case 'reversed':            // 完全逆序：快排最坏情况
        for (let i = 0; i < n; i++) arr.push(base + span - Math.round(i / n * span) + 1);
        break;

      case 'fewUnique':           // 少量唯一值：考察算法对重复元素的处理
        {
          const mod = Math.max(2, Math.floor(n / 10));
          for (let i = 0; i < n; i++) arr.push(base + (Math.floor(Math.random() * mod) + 1) * (span / mod));
        }
        break;

      case 'sorted':              // 已排序：插入排序最优情况
        for (let i = 0; i < n; i++) arr.push(base + Math.round((i + 1) / n * span));
        break;

      case 'sawtooth':            // 锯齿：多个峰谷，视觉信息密度高
        {
          const period = Math.max(2, Math.floor(n / 5));
          for (let i = 0; i < n; i++) arr.push(base + ((i % period) + 1) / period * span);
        }
        break;

      default:
        for (let i = 0; i < n; i++) arr.push(base + Math.floor(Math.random() * span) + 1);
    }

    // 计数排序/基数排序要求非负整数，这里统一取整
    return arr.map(v => Math.max(1, Math.round(v)));
  }

  /* ------------------------------------------------------------------
     五、Canvas 尺寸自适应（考虑设备像素比，保证线条清晰）
     ------------------------------------------------------------------ */
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.parentElement.clientWidth - 24;   // 减去 padding
    const cssH = Math.max(300, Math.min(480, Math.round(cssW * 0.42)));

    canvas.style.height = cssH + 'px';
    canvas.width  = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    return { w: cssW, h: cssH };
  }

  /* ------------------------------------------------------------------
     六、渲染：把当前帧画到画布上
     ------------------------------------------------------------------ */
  function render() {
    const f = state.currentFrame;
    const { w, h } = resizeCanvas();

    ctx.clearRect(0, 0, w, h);

    if (!f || !f.arr.length) return;

    const arr = f.arr;
    const n = arr.length;
    const maxVal = Math.max(...arr);

    const padTop = 22;      // 顶部留白（放说明文字）
    const padBottom = 18;   // 底部留白
    const plotH = h - padTop - padBottom;

    const gapRatio = n > 120 ? 0.06 : n > 60 ? 0.18 : 0.28;
    const barW = (w / n) * (1 - gapRatio);
    const step = w / n;

    // 已就位集合，便于 O(1) 判断
    const sortedSet = new Set(f.sorted);

    for (let i = 0; i < n; i++) {
      const x = i * step;
      const barH = Math.max(1, (arr[i] / maxVal) * plotH);
      const y = padTop + (plotH - barH);

      // 决定柱子颜色：优先级 已就位 > 主高亮 > 次高亮 > 普通
      const isSorted = sortedSet.has(i);
      let color = COLOR.idle;
      if (isSorted)              color = COLOR.sorted;
      else if (i === f.a)        color = COLOR.compareA;
      else if (i === f.b)        color = COLOR.compareB;

      // 已就位的柱子用上浅下深的竖向渐变，让「完成态」更醒目
      if (isSorted && barW > 2) {
        const grad = ctx.createLinearGradient(0, y, 0, y + barH);
        grad.addColorStop(0, COLOR.sorted);
        grad.addColorStop(1, COLOR.sortedTop);
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = color;
      }
      ctx.beginPath();

      // 柱子太窄时用直角，宽时用圆角，兼顾性能与美观
      const r = Math.min(3, barW / 2);
      if (barW > 4 && r > 0.5) {
        roundRect(ctx, x, y, barW, barH, r);
      } else {
        ctx.rect(x, y, barW, barH);
      }
      ctx.fill();
    }

    // 顶部说明文字
    if (f.note) {
      ctx.fillStyle = COLOR.text;
      ctx.font = '12px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(f.note, 2, 4);
    }

    // 右下角步进序号（在对比模式下由外层覆盖显示）
    if (state.stepIndex !== undefined && !state.compareMode) {
      ctx.fillStyle = '#b9c4d2';
      ctx.font = '11px Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`步 ${state.stepIndex}`, w - 2, h - 2);
    }
  }

  // 圆角矩形路径
  function roundRect(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h);
    c.lineTo(x, y + h);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }

  /* ------------------------------------------------------------------
     七、统计：从帧序列里数比较与交换
     这里采用「估算 + 精确」结合：算法生成器本身不便埋点，
     因此改为在推进过程中比对前后帧的数组差异来判断是否发生移动。
     ------------------------------------------------------------------ */
  function updateStatsFromFrame(prev, cur) {
    if (!prev || !cur) return;

    // 数组发生变化的元素个数 > 0 视为发生了「写操作」
    let diff = 0;
    for (let i = 0; i < cur.arr.length; i++) {
      if (prev.arr[i] !== cur.arr[i]) diff++;
    }
    if (diff > 0) state.stats.swap += Math.ceil(diff / 2);
    state.stats.compare += 1;   // 每帧视为一次基本操作（近似比较次数）
  }

  function renderStats() {
    $('statCompare').textContent = state.stats.compare.toLocaleString();
    $('statSwap').textContent    = state.stats.swap.toLocaleString();
    $('statElapsed').textContent = state.stats.elapsed.toFixed(1) + ' ms';
    $('statSteps').textContent   = (state.stepIndex || 0).toLocaleString();
    $('statSize').textContent    = state.arr.length;
  }

  function resetStats() {
    state.stats = { compare: 0, swap: 0, startTime: 0, elapsed: 0 };
    state.stepIndex = 0;
    renderStats();
  }

  /* ------------------------------------------------------------------
     八、播放器：驱动生成器逐帧推进
     ------------------------------------------------------------------ */
  function initGenerator() {
    const meta = SortAlgorithms.registry.find(a => a.id === algoSelect.value);
    if (!meta) return false;

    // 每次开始都从原始数组副本出发，保证可重复
    state.arr = state.original.slice();
    state.gen = meta.fn(state.arr.slice());
    state.currentFrame = { arr: state.arr.slice(), a: -1, b: -1, sorted: [], note: '准备就绪，点击「开始」或「单步」' };
    state.done = false;
    state.stepIndex = 0;
    resetStats();
    render();
    return true;
  }

  // 推进一帧；返回 true 表示还有后续
  function nextFrame() {
    if (!state.gen) return false;

    const prev = state.currentFrame;
    const res = state.gen.next();

    if (res.done) {
      state.done = true;
      state.playing = false;
      renderStats();
      hideOverlay();
      return false;
    }

    state.stepIndex++;
    state.currentFrame = res.value;
    updateStatsFromFrame(prev, res.value);

    // 用帧里带的最新数组回写，保证 state.arr 与显示一致
    state.arr = res.value.arr.slice();
    render();
    renderStats();
    return true;
  }

  // 根据速度滑块计算每帧间隔（毫秒）。速度越大，延迟越小。
  function frameDelay() {
    const sp = Number(speedRange.value);      // 1 ~ 100
    // 非线性映射：低速区每一步都看得清，高速区迅速趋近于 0
    const t = sp / 100;
    if (sp >= 96) return 0;                   // 极速挡：不再按帧节流，直接连推
    const delay = Math.round(240 * Math.pow(1 - t, 3.0));
    return Math.max(0, delay);
  }

  // 每帧应当连推多少步。速度越高，单帧内步数越多，从而真正跑得动大数组。
  function stepsPerTick() {
    const sp = Number(speedRange.value);
    if (sp >= 96) return 400;                 // 极速：几乎瞬时完成
    if (sp >= 80) return 40;
    if (sp >= 60) return 8;
    if (sp >= 40) return 3;
    return 1;
  }

  // 自动播放循环
  function play() {
    if (state.done) return;
    state.playing = true;
    hideOverlay();
    btnStart.disabled = true;
    btnPause.disabled = false;

    let last = performance.now();
    if (!state.stats.startTime) state.stats.startTime = last;

    const tick = (now) => {
      if (!state.playing) return;

      // 一帧内可连续推进多步：速度越高，单帧步数越多，
      // 这样大数组在高速挡下才能真正“跑得动”，而不是被帧率卡住。
      const steps = stepsPerTick();

      for (let s = 0; s < steps; s++) {
        if (!nextFrame()) {
          state.elapsed = performance.now() - state.stats.startTime;
          state.stats.elapsed = state.elapsed;
          renderStats();
          onFinish();
          return;
        }
      }

      // 定期更新耗时显示，避免每帧都改 DOM
      state.stats.elapsed = performance.now() - state.stats.startTime;
      if (state.stepIndex % 10 === 0) renderStats();

      last = now;
      const delay = frameDelay();
      if (delay <= 1) {
        state.timer = requestAnimationFrame(tick);
      } else {
        state.timer = setTimeout(() => requestAnimationFrame(tick), delay);
      }
    };

    state.timer = requestAnimationFrame(tick);
  }

  function pause() {
    state.playing = false;
    if (state.timer) {
      clearTimeout(state.timer);
      cancelAnimationFrame(state.timer);
      state.timer = null;
    }
    btnStart.disabled = false;
    btnPause.disabled = true;
  }

  function onFinish() {
    state.playing = false;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    btnStart.disabled = false;
    btnPause.disabled = true;
    btnStep.disabled = true;

    if (verifySorted(state.arr)) {
      showOverlay('排序完成', `共 ${state.stepIndex} 步，用时 ${state.stats.elapsed.toFixed(1)} ms。数组已升序排列。`);
    } else {
      showOverlay('排序结束，但结果异常',
        '检测到数组并非升序，这属于 bug，请反馈。');
    }
    render();
  }

  /* ------------------------------------------------------------------
     九、正确性自检：结果必须严格非递减
     ------------------------------------------------------------------ */
  function verifySorted(arr) {
    for (let i = 1; i < arr.length; i++) {
      if (arr[i] < arr[i - 1]) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------------
     十、浮层提示
     ------------------------------------------------------------------ */
  function showOverlay(title, detail) {
    overlay.innerHTML = `<strong>${title}</strong><span>${detail || ''}</span>`;
    overlay.classList.add('show');
  }

  function hideOverlay() { overlay.classList.remove('show'); }

  /* ------------------------------------------------------------------
     十一、事件绑定
     ------------------------------------------------------------------ */
  function onNewArray() {
    pause();
    const n = Number(sizeRange.value);
    state.original = generateArray(n, distSelect.value);
    state.compareMode = false;
    btnStep.disabled = false;
    initGenerator();
    hideOverlay();
    renderStats();
  }

  function onStart() {
    if (state.done) { onNewArray(); }
    if (!state.gen) { if (!initGenerator()) return; }
    if (!state.stats.startTime) state.stats.startTime = performance.now();
    state.playing ? pause() : play();
  }

  function onStep() {
    if (state.done) return;
    if (!state.gen) { if (!initGenerator()) return; }
    hideOverlay();
    if (!state.stats.startTime) state.stats.startTime = performance.now();
    if (!nextFrame()) onFinish();
  }

  function onReset() {
    pause();
    state.arr = state.original.slice();
    state.compareMode = false;
    btnStep.disabled = false;
    initGenerator();
    hideOverlay();
    renderStats();
  }

  function bind() {
    btnNew.addEventListener('click', onNewArray);
    btnStart.addEventListener('click', onStart);
    btnPause.addEventListener('click', () => { pause(); });
    btnStep.addEventListener('click', onStep);
    btnReset.addEventListener('click', onReset);

    sizeRange.addEventListener('input', () => {
      sizeVal.textContent = sizeRange.value;
      onNewArray();
    });

    speedRange.addEventListener('input', () => {
      speedVal.textContent = speedRange.value + '%';
    });

    distSelect.addEventListener('change', onNewArray);

    algoSelect.addEventListener('change', () => {
      onNewArray();
      const meta = SortAlgorithms.registry.find(a => a.id === algoSelect.value);
      if (meta) {
        $('algoDesc').textContent = meta.desc;
        showOverlay(meta.name, meta.desc);
      }
    });

    window.addEventListener('resize', () => render());
    window.addEventListener('keydown', (e) => {
      // 空格 = 播放/暂停，右方向键 = 单步
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); onStart(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); onStep(); }
      else if (e.code === 'KeyR') { e.preventDefault(); onReset(); }
      else if (e.code === 'KeyN') { e.preventDefault(); onNewArray(); }
    });
  }

  /* ------------------------------------------------------------------
     十二、初始化
     ------------------------------------------------------------------ */
  function init() {
    // 填充算法下拉框
    algoSelect.innerHTML = SortAlgorithms.registry
      .map(a => `<option value="${a.id}">${a.name}</option>`).join('');

    // 初始化速度和规模显示
    sizeVal.textContent = sizeRange.value;
    speedVal.textContent = speedRange.value + '%';
    $('statSize').textContent = sizeRange.value;

    bind();
    onNewArray();

    // 初次展示复杂度信息
    const meta = SortAlgorithms.registry[0];
    $('algoDesc').textContent = meta.desc;
    showOverlay('准备就绪', '选择算法与数据分布，点击「开始」观看排序过程。空格键=播放/暂停，右方向键=单步。');
  }

  // DOM 就绪后启动
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 暴露给对比模式使用
  window.SortPage = { state, generateArray, frameDelay, render, COLOR,
                      verifySorted, renderStats, resetStats, play, pause, nextFrame };
})();

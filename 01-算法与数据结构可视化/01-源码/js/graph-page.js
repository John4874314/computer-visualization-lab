/* ==========================================================================
   图算法可视化 —— 页面控制器
   ---------------------------------------------------------------------------
   功能：
   - 交互式增删节点/边：双击空白处加节点，拖拽节点移动，点两个节点连边
   - 三种预设图一键加载（加权无向图 / DAG / 负权图）
   - 九种图算法的逐步可视化
   - 距离表格实时显示（最短路类算法）
   ========================================================================== */

(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  const canvas      = $('graphCanvas');
  const ctx         = canvas.getContext('2d');
  const algoSelect  = $('graphAlgoSelect');
  const presetSelect= $('graphPresetSelect');
  const directedChk = $('directedCheck');
  const sourceSelect= $('graphSourceSelect');
  const targetSelect= $('graphTargetSelect');
  const speedRange  = $('graphSpeedRange');
  const speedVal    = $('graphSpeedVal');
  const btnLoad     = $('btnLoadPreset');
  const btnRun      = $('btnRunGraph');
  const btnPause    = $('btnPauseGraph');
  const btnStep     = $('btnStepGraph');
  const btnClear    = $('btnClearGraph');
  const overlay     = $('graphOverlay');

  /* ------------------------------------------------------------------
     配色
     ------------------------------------------------------------------ */
  const COLOR = {
    node:        '#ffffff',
    nodeBorder:  '#94a3b8',
    nodeText:    '#1f2937',
    visiting:    '#fbbf24',
    visited:     '#93c5fd',
    inTree:      '#6ee7b7',
    path:        '#f59e0b',
    source:      '#10b981',
    target:      '#ef4444',
    edge:        '#b9c4d2',
    edgeText:    '#5b6777',
    checking:    '#f59e0b',
    accepted:    '#10b981',
    rejected:    '#ef4444',
    inPath:      '#f59e0b'
  };

  /* ------------------------------------------------------------------
     状态
     ------------------------------------------------------------------ */
  const state = {
    nodes: [],
    edges: [],
    nextNodeNum: 1,
    nextEdgeId: 1,
    directed: false,
    source: null,
    target: null,
    gen: null,
    frame: null,
    playing: false,
    timer: null,
    done: false,
    stepIndex: 0,
    hitRadius: 18,
    visual: {},              // 节点/边的累计状态（跨帧保留）
    nodeState: {},           // {id: 'visiting'|'visited'|'in-tree'}
    edgeState: {},           // {edgeId: 'checking'|'accepted'|'rejected'}
    lastResult: null,
    interaction: { mode: null, nodeId: null, startX: 0, startY: 0 }
  };

  /* ------------------------------------------------------------------
     Canvas 尺寸
     ------------------------------------------------------------------ */
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const wrapW = canvas.parentElement.clientWidth - 24;
    const cssW = Math.max(360, wrapW);
    const cssH = Math.max(340, Math.min(540, Math.round(cssW * 0.70)));

    canvas.style.height = cssH + 'px';
    canvas.width  = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: cssW, h: cssH };
  }

  // 归一化坐标 → 像素坐标
  function nodePos(n, w, h) {
    const pad = 34;
    return {
      x: pad + n.x * (w - pad * 2),
      y: pad + n.y * (h - pad * 2)
    };
  }

  /* ------------------------------------------------------------------
     渲染
     ------------------------------------------------------------------ */
  function render() {
    const { w, h } = resizeCanvas();
    ctx.clearRect(0, 0, w, h);

    const f = state.frame || {};
    const ns = Object.assign({}, state.nodeState, f.nodeState || {});
    const es = Object.assign({}, state.edgeState, f.edgeState || {});

    /* ---------- 1. 先画边 ---------- */
    for (const e of state.edges) {
      const nu = state.nodes.find(n => n.id === e.u);
      const nv = state.nodes.find(n => n.id === e.v);
      if (!nu || !nv) continue;

      const pu = nodePos(nu, w, h);
      const pv = nodePos(nv, w, h);

      const st = es[e.id];
      let color = COLOR.edge, width = 2;

      if (st === 'checking')      { color = COLOR.checking; width = 3.5; }
      else if (st === 'accepted') { color = COLOR.accepted; width = 3.5; }
      else if (st === 'rejected') { color = COLOR.rejected; width = 2.5; }
      else if (st === 'in-path')  { color = COLOR.inPath;   width = 4.5; }

      // 到节点边缘截断，避免线穿进圆里
      const R = 17;
      const dx = pv.x - pu.x, dy = pv.y - pu.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;

      const x1 = pu.x + ux * R, y1 = pu.y + uy * R;
      const x2 = pv.x - ux * R, y2 = pv.y - uy * R;

      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // 有向图：在终点端画箭头
      if (state.directed) {
        const ah = 9;
        const ax = x2, ay = y2;
        const ang = Math.atan2(uy, ux);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - ah * Math.cos(ang - 0.4), ay - ah * Math.sin(ang - 0.4));
        ctx.lineTo(ax - ah * Math.cos(ang + 0.4), ay - ah * Math.sin(ang + 0.4));
        ctx.closePath();
        ctx.fill();
      }

      // 权重标签（只对加权图显示，权重全为 1 时不显示以免杂乱）
      const showWeight = state.edges.some(x => x.w !== 1);
      if (showWeight) {
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const label = String(e.w);

        ctx.font = 'bold 11px Consolas, monospace';
        const tw = ctx.measureText(label).width + 8;
        ctx.fillStyle = 'rgba(255,255,255,0.94)';
        ctx.beginPath();
        roundRect(ctx, mx - tw / 2, my - 9, tw, 17, 4);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = color === COLOR.edge ? COLOR.edgeText : color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, mx, my - 0.5);
      }
    }

    /* ---------- 2. 再画节点 ---------- */
    for (const n of state.nodes) {
      const { x, y } = nodePos(n, w, h);
      const st = ns[n.id];
      const isSource = n.id === state.source;
      const isTarget = n.id === state.target;

      let fill = COLOR.node, border = COLOR.nodeBorder, lw = 2;

      if (isSource)                 { fill = '#d1fae5'; border = COLOR.source; lw = 3; }
      if (isTarget)                 { fill = '#fee2e2'; border = COLOR.target; lw = 3; }
      if (st === 'visiting')        { fill = COLOR.visiting; }
      else if (st === 'visited')    { fill = COLOR.visited; }
      else if (st === 'in-tree')    { fill = COLOR.inTree; }

      ctx.beginPath();
      ctx.arc(x, y, 17, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = border;
      ctx.lineWidth = lw;
      ctx.stroke();

      // 节点标签
      ctx.fillStyle = COLOR.nodeText;
      ctx.font = 'bold 13px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.label || n.id, x, y + 0.5);

      // 距离标签（最短路算法运行时显示在每个节点上方）
      if (f.dist && f.dist.has && f.dist.has(n.id)) {
        const d = f.dist.get(n.id);
        const txt = d === Infinity ? '∞' : String(Math.round(d * 100) / 100);
        ctx.font = '11px Consolas, monospace';
        const tw = ctx.measureText(txt).width + 10;
        ctx.fillStyle = 'rgba(37,99,235,0.10)';
        ctx.beginPath();
        roundRect(ctx, x - tw / 2, y - 30, tw, 16, 4);
        ctx.fill();
        ctx.fillStyle = '#2563eb';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, x, y - 21);
      }
    }

    // 连边预览线（正在从某节点拖向另一点时）
    if (state.interaction.mode === 'linking' && state.interaction.from) {
      const from = state.nodes.find(n => n.id === state.interaction.from);
      if (from) {
        const p = nodePos(from, w, h);
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(state.interaction.curX, state.interaction.curY);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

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
     状态更新：把帧里的增量状态合并到累计状态中
     ------------------------------------------------------------------ */
  function applyFrame(f) {
    if (!f) return;
    if (f.nodeState) Object.assign(state.nodeState, f.nodeState);
    if (f.edgeState) {
      for (const [k, v] of Object.entries(f.edgeState)) {
        // checking 是瞬时状态：下一帧若没重申就清掉
        state.edgeState[k] = v;
      }
      // 清除本帧未提及的 checking 状态
      for (const k of Object.keys(state.edgeState)) {
        if (state.edgeState[k] === 'checking' && (!f.edgeState || f.edgeState[k] === undefined)) {
          delete state.edgeState[k];
        }
      }
    }
    state.frame = f;
  }

  function resetVisual() {
    state.nodeState = {};
    state.edgeState = {};
    state.frame = null;
    state.stepIndex = 0;
  }

  /* ------------------------------------------------------------------
     统计与表格
     ------------------------------------------------------------------ */
  function renderStats() {
    $('gNodes').textContent = state.nodes.length;
    $('gEdges').textContent = state.edges.length;
    $('gSteps').textContent = state.stepIndex.toLocaleString();
    $('gResult').textContent = state.resultText || '—';
  }

  function renderDistTable(dist) {
    const body = $('distTableBody');
    if (!dist) { body.innerHTML = '<tr><td colspan="2">—</td></tr>'; return; }

    const rows = [];
    for (const n of state.nodes) {
      const d = dist.get ? dist.get(n.id) : undefined;
      const txt = d === undefined ? '—' : (d === Infinity ? '∞' : String(Math.round(d * 1000) / 1000));
      rows.push(`<tr><td class="mono">${n.label || n.id}</td><td class="num">${txt}</td></tr>`);
    }
    body.innerHTML = rows.join('');
  }

  /* ------------------------------------------------------------------
     执行算法
     ------------------------------------------------------------------ */
  function runAlgorithm() {
    stopPlay();
    const meta = GraphEngine.registry.find(a => a.id === algoSelect.value);
    if (!meta) return;

    if (!state.nodes.length) {
      showOverlay('图为空', '请先加载一个预设图，或双击画布空白处添加节点。');
      return;
    }

    // 有向性校验
    if (meta.onlyUndirected && state.directed) {
      showOverlay('算法不适用', `${meta.name} 仅适用于无向图，请取消勾选「有向图」。`);
      return;
    }
    if (meta.onlyDirected && !state.directed) {
      showOverlay('算法不适用', `${meta.name} 仅适用于有向图，请勾选「有向图」。`);
      return;
    }
    // 源点校验
    if (meta.needsSource && !state.source) {
      showOverlay('未选择起点', '请在左侧「起点」下拉框中选择一个节点。');
      return;
    }

    resetVisual();
    state.done = false;
    state.resultText = '';
    state.t0 = 0;                 // 重置计时基准，否则第二次运行耗时会被累加
    renderStats();
    hideOverlay();

    const src = state.source || (state.nodes[0] && state.nodes[0].id);
    state.gen = meta.fn(state.nodes, state.edges, src, state.directed);

    state.playing = true;
    $('graphResultNote').textContent = meta.desc;
    runLoop(meta);
  }

  function runLoop(meta) {
    if (!state.t0) state.t0 = performance.now();

    const tick = () => {
      if (!state.playing) return;

      const delay = frameCost();
      let steps = stepsPerTick();

      for (let s = 0; s < steps; s++) {
        const res = state.gen.next();
        if (res.done) { finish(meta, res.value); return; }
        applyFrame(res.value);
        state.stepIndex++;
      }

      render();
      renderStats();
      if (state.frame && state.frame.dist) renderDistTable(state.frame.dist);
      if (state.frame && state.frame.note) $('graphResultNote').textContent = state.frame.note;

      // 播放过程中即时更新结果读数
      if (state.frame && state.frame.note) state.resultText = truncate(state.frame.note, 34);

      const d = frameCost();
      state.timer = d <= 1
        ? requestAnimationFrame(tick)
        : setTimeout(() => requestAnimationFrame(tick), d);
    };

    state.timer = requestAnimationFrame(tick);
  }

  function frameCost() {
    const sp = Number(speedRange.value);
    const t = sp / 100;
    if (sp >= 96) return 0;                    // 极速挡
    return Math.round(130 * Math.pow(1 - t, 3.0));
  }

  // 每帧连推步数：让高速挡在大图上也能快速跑完
  function stepsPerTick() {
    const sp = Number(speedRange.value);
    if (sp >= 96) return 400;
    if (sp >= 80) return 30;
    if (sp >= 60) return 6;
    if (sp >= 40) return 2;
    return 1;
  }

  function finish(meta, result) {
    state.playing = false;
    if (state.timer) { clearTimeout(state.timer); cancelAnimationFrame(state.timer); state.timer = null; }
    state.done = true;
    state.lastResult = result;

    const note = state.frame && state.frame.note ? state.frame.note : '算法结束';

    // 针对不同算法，给出更有针对性的结果摘要
    if (result) {
      if (result.mstEdges) {
        state.resultText = `${result.total}`;
        $('graphResultNote').textContent =
          `${meta.name}：生成树总权重 = ${result.total}，共 ${result.mstEdges.length} 条边`;
      } else if (result.order) {
        state.resultText = result.order.join('→') || '无解';
        $('graphResultNote').textContent = `访问/拓扑顺序：${result.order.join(' → ') || '（不存在）'}`;
      } else if (result.dist) {
        const reach = [...result.dist.values()].filter(v => v !== Infinity).length;
        state.resultText = `${reach}/${state.nodes.length}`;
        $('graphResultNote').textContent =
          `已确定 ${reach}/${state.nodes.length} 个节点的最短距离` +
          (result.hasNegCycle ? '（检测到负权环）' : '');
        renderDistTable(result.dist);
      } else {
        $('graphResultNote').textContent = note;
      }
    } else {
      $('graphResultNote').textContent = note;
    }

    renderStats();
    render();
    state.gen = null;
  }

  function stopPlay() {
    state.playing = false;
    if (state.timer) { clearTimeout(state.timer); cancelAnimationFrame(state.timer); state.timer = null; }
  }

  function truncate(s, n) { return s.length > n ? s.slice(0, n) + '…' : s; }

  /* ------------------------------------------------------------------
     浮层
     ------------------------------------------------------------------ */
  function showOverlay(title, detail) {
    overlay.innerHTML = `<strong>${title}</strong><span>${detail || ''}</span>`;
    overlay.classList.add('show');
  }
  function hideOverlay() { overlay.classList.remove('show'); }

  /* ------------------------------------------------------------------
     下拉框：同步节点列表
     ------------------------------------------------------------------ */
  function refreshNodeSelects() {
    const opts = state.nodes.map(n => `<option value="${n.id}">${n.label || n.id}</option>`).join('');
    sourceSelect.innerHTML = opts || '<option value="">（无节点）</option>';
    targetSelect.innerHTML = opts || '<option value="">（无节点）</option>';

    if (state.source && state.nodes.some(n => n.id === state.source)) sourceSelect.value = state.source;
    else if (state.nodes.length) { state.source = state.nodes[0].id; sourceSelect.value = state.source; }
    else state.source = null;

    if (state.target && state.nodes.some(n => n.id === state.target)) targetSelect.value = state.target;
    else if (state.nodes.length) { state.target = state.nodes[1] ? state.nodes[1].id : state.nodes[0].id; targetSelect.value = state.target; }
    else state.target = null;

    // 按算法需求启用/禁用
    const meta = GraphEngine.registry.find(a => a.id === algoSelect.value);
    if (meta) {
      sourceSelect.disabled = !meta.needsSource;
      targetSelect.disabled = !meta.needsTarget;
    }
  }

  /* ------------------------------------------------------------------
     预设图加载
     ------------------------------------------------------------------ */
  function loadPreset(key) {
    const p = GraphEngine.presets[key];
    if (!p) return;
    stopPlay();
    state.nodes = p.nodes.map(n => ({ ...n, label: n.id }));
    state.edges = p.edges.map((e, i) => ({ ...e, id: 'e' + (i + 1) }));
    state.nextEdgeId = p.edges.length + 1;
    state.nextNodeNum = p.nodes.length + 1;
    state.directed = key === 'dag';
    directedChk.checked = state.directed;
    state.source = null;
    state.target = null;
    resetVisual();
    state.done = false;
    state.resultText = '';
    refreshNodeSelects();
    renderStats();
    renderDistTable(null);
    render();
    hideOverlay();
  }

  /* ------------------------------------------------------------------
     画布交互
     ------------------------------------------------------------------ */
  function hitNode(px, py, w, h) {
    for (let i = state.nodes.length - 1; i >= 0; i--) {
      const n = state.nodes[i];
      const p = nodePos(n, w, h);
      if (Math.hypot(p.x - px, p.y - py) <= state.hitRadius) return n;
    }
    return null;
  }

  function toLocal(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function bindCanvas() {
    let clickTimer = null;   // 用于区分单击（连边）与双击（增删）

    canvas.addEventListener('mousedown', (e) => {
      const { x, y } = toLocal(e);
      const { w, h } = { w: canvas.clientWidth, h: canvas.clientHeight };
      const n = hitNode(x, y, w, h);

      if (n) {
        state.interaction = { mode: 'drag', nodeId: n.id, startX: x, startY: y, moved: false };
      }
    });

    canvas.addEventListener('mousemove', (e) => {
      const { x, y } = toLocal(e);
      const w = canvas.clientWidth, h = canvas.clientHeight;

      if (state.interaction.mode === 'drag') {
        const n = state.nodes.find(x2 => x2.id === state.interaction.nodeId);
        if (n) {
          const pad = 34;
          n.x = Math.max(0.02, Math.min(0.98, (x - pad) / (w - pad * 2)));
          n.y = Math.max(0.02, Math.min(0.98, (y - pad) / (h - pad * 2)));
          state.interaction.moved = true;
          render();
        }
      } else if (state.interaction.mode === 'linking') {
        state.interaction.curX = x;
        state.interaction.curY = y;
        render();
      } else {
        // 悬停时改变鼠标指针
        const n = hitNode(x, y, w, h);
        canvas.style.cursor = n ? 'grab' : 'default';
      }
    });

    canvas.addEventListener('mouseup', (e) => {
      if (state.interaction.mode === 'drag') {
        // 拖拽结束：若没移动，视为一次点击（用于建立连边）
        if (!state.interaction.moved) {
          const nodeId = state.interaction.nodeId;
          if (state.interaction.linkFrom) {
            addEdge(state.interaction.linkFrom, nodeId);
            state.interaction = { mode: null };
          } else {
            state.interaction = { mode: 'linking', from: nodeId, curX: 0, curY: 0 };
            toast(`已选中 ${nodeId}，再点击另一个节点即可连边（按 Esc 取消）`);
          }
        } else {
          state.interaction = { mode: null };
        }
      } else if (state.interaction.mode === 'linking') {
        const { x, y } = toLocal(e);
        const n = hitNode(x, y, canvas.clientWidth, canvas.clientHeight);
        if (n && n.id !== state.interaction.from) {
          addEdge(state.interaction.from, n.id);
        }
        state.interaction = { mode: null };
      }
      render();
    });

    // 双击空白处：添加节点；双击节点：删除该节点
    canvas.addEventListener('dblclick', (e) => {
      const { x, y } = toLocal(e);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const n = hitNode(x, y, w, h);

      if (n) {
        removeNode(n.id);
      } else {
        addNodeAt(x, y, w, h);
      }
      e.preventDefault();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        state.interaction = { mode: null };
        render();
      }
    });
  }

  function addNodeAt(px, py, w, h) {
    const pad = 34;
    // 生成一个不重复的字母标签
    let label;
    for (let c = 65; c <= 90; c++) {
      const cand = String.fromCharCode(c);
      if (!state.nodes.some(n => n.id === cand)) { label = cand; break; }
    }
    if (!label) label = 'N' + state.nextNodeNum++;

    state.nodes.push({
      id: label, label,
      x: Math.max(0.02, Math.min(0.98, (px - pad) / (w - pad * 2))),
      y: Math.max(0.02, Math.min(0.98, (py - pad) / (h - pad * 2)))
    });
    resetVisual();
    refreshNodeSelects();
    render();
    renderStats();
  }

  function removeNode(id) {
    state.nodes = state.nodes.filter(n => n.id !== id);
    state.edges = state.edges.filter(e => e.u !== id && e.v !== id);
    if (state.source === id) state.source = null;
    if (state.target === id) state.target = null;
    resetVisual();
    refreshNodeSelects();
    render();
    renderStats();
    toast(`已删除节点 ${id} 及其关联边`);
  }

  function addEdge(u, v) {
    if (u === v) { toast('不能连接自身'); return; }
    if (state.edges.some(e =>
      (e.u === u && e.v === v) || (!state.directed && e.v === u && e.u === v))) {
      toast('这两个节点之间已存在边');
      return;
    }
    const w = prompt(`设置边 ${u} — ${v} 的权重：`, '1');
    if (w === null) { toast('已取消'); return; }
    const weight = Number(w);
    if (!isFinite(weight)) { toast('权重必须为数字'); return; }

    state.edges.push({ u, v, w: weight, id: 'e' + state.nextEdgeId++ });
    resetVisual();
    render();
    renderStats();
    toast(`已添加边 ${u} — ${v}（权重 ${weight}）`);
  }

  /* ------------------------------------------------------------------
     消息条
     ------------------------------------------------------------------ */
  let toastTimer = null;
  function toast(msg) {
    let el = $('graphToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  /* ------------------------------------------------------------------
     事件绑定
     ------------------------------------------------------------------ */
  function bind() {
    algoSelect.addEventListener('change', () => {
      const meta = GraphEngine.registry.find(a => a.id === algoSelect.value);
      if (!meta) return;
      $('graphResultNote').textContent = meta.desc;
      $('graphComplexity').textContent = meta.complexity;
      sourceSelect.disabled = !meta.needsSource;
      targetSelect.disabled = !meta.needsTarget;
      resetVisual();
      renderStats();
      render();
    });

    btnLoad.addEventListener('click', () => loadPreset(presetSelect.value));
    btnRun.addEventListener('click', runAlgorithm);

    btnPause.addEventListener('click', () => {
      if (state.playing) {
        stopPlay();
        btnPause.textContent = '继续';
      } else if (state.gen && !state.done) {
        state.playing = true;
        btnPause.textContent = '暂停';
        runLoop(GraphEngine.registry.find(a => a.id === algoSelect.value));
      }
    });

    btnStep.addEventListener('click', () => {
      stopPlay();
      if (!state.gen || state.done) return;
      const res = state.gen.next();
      if (res.done) { finish(GraphEngine.registry.find(a => a.id === algoSelect.value), res.value); return; }
      applyFrame(res.value);
      state.stepIndex++;
      if (state.frame && state.frame.dist) renderDistTable(state.frame.dist);
      if (state.frame && state.frame.note) $('graphResultNote').textContent = state.frame.note;
      render(); renderStats();
    });

    btnClear.addEventListener('click', () => {
      stopPlay();
      state.nodes = [];
      state.edges = [];
      state.source = state.target = null;
      state.done = false;
      state.resultText = '';
      resetVisual();
      refreshNodeSelects();
      renderStats();
      renderDistTable(null);
      render();
      showOverlay('已清空', '双击空白处添加节点；依次点击两个节点可连边。');
    });

    directedChk.addEventListener('change', () => {
      state.directed = directedChk.checked;
      resetVisual();
      render();
      const meta = GraphEngine.registry.find(a => a.id === algoSelect.value);
      if (meta && ((meta.onlyUndirected && state.directed) || (meta.onlyDirected && !state.directed))) {
        showOverlay('提示', `当前算法 ${meta.name} 与图的有向性不匹配，请在左侧调整。`);
      }
    });

    sourceSelect.addEventListener('change', () => {
      state.source = sourceSelect.value;
      resetVisual(); render();
    });
    targetSelect.addEventListener('change', () => {
      state.target = targetSelect.value;
      resetVisual(); render();
    });

    speedRange.addEventListener('input', () => {
      speedVal.textContent = speedRange.value + '%';
    });

    window.addEventListener('resize', () => render());
  }

  /* ------------------------------------------------------------------
     初始化
     ------------------------------------------------------------------ */
  function init() {
    // 算法下拉框按 group 分组
    const groups = {};
    for (const a of GraphEngine.registry) {
      (groups[a.group] = groups[a.group] || []).push(a);
    }
    algoSelect.innerHTML = Object.entries(groups).map(([g, list]) =>
      `<optgroup label="${g}">` +
      list.map(a => `<option value="${a.id}">${a.name}</option>`).join('') +
      `</optgroup>`
    ).join('');

    presetSelect.innerHTML = Object.entries(GraphEngine.presets)
      .map(([k, p]) => `<option value="${k}">${p.name}</option>`).join('');

    speedVal.textContent = speedRange.value + '%';

    bind();
    bindCanvas();
    loadPreset('weighted');

    const meta = GraphEngine.registry[0];
    $('graphComplexity').textContent = meta.complexity;
    $('graphResultNote').textContent = meta.desc;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

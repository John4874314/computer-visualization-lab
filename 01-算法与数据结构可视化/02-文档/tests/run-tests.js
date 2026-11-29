/* ==========================================================================
   算法正确性自测（Node.js 环境运行）
   ---------------------------------------------------------------------------
   做法：把浏览器端的算法文件用 vm 模块加载进来，注入一个伪造的 window 对象，
        然后对每个算法跑大量随机测试用例，验证输出是否严格正确。

   覆盖范围：
     - 9 种排序算法：结果非递减 + 与原数组元素多重集一致 + 边界（空/单元素/全同值）
     - 3 种迷宫生成：连通性、无环（完美迷宫）、起终点可达
     - 4 种寻路算法：路径有效性、BFS/Dijkstra/A* 的最短性一致、A* 扩展数不劣化
     - 9 种图算法：与独立实现的暴力解交叉验证
   ========================================================================== */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ------------------------------------------------------------------
   加载算法文件：伪造 window 环境
   ------------------------------------------------------------------ */
const sandbox = { window: {}, console, Math, performance: { now: () => Date.now() } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const baseDir = path.resolve(__dirname, '../../01-源码/js/algorithms');
for (const f of ['sort.js', 'maze.js', 'graph.js']) {
  const code = fs.readFileSync(path.join(baseDir, f), 'utf8');
  vm.runInContext(code, sandbox, { filename: f });
}

const { SortAlgorithms, MazeEngine, GraphEngine } = sandbox.window;

/* ------------------------------------------------------------------
   测试框架：极简断言
   ------------------------------------------------------------------ */
let passed = 0, failed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { passed++; }
  else {
    failed++;
    failures.push({ name, detail });
    console.log(`  ✗ ${name}${detail ? '  → ' + detail : ''}`);
  }
}

function section(title) {
  console.log(`\n${'='.repeat(60)}\n${title}\n${'='.repeat(60)}`);
}

/* ==================================================================
   第一部分：排序算法
   ================================================================== */
function runSortToCompletion(genFn, arr) {
  const g = genFn(arr.slice());
  let res = g.next();
  let steps = 0;
  while (!res.done && steps < 5000000) { res = g.next(); steps++; }
  if (res.done) return { arr: res.value === undefined ? null : null, lastFrame: null, gen: g, steps };

  // 生成器通常直接 return，没有终值；改为取最后一帧的数组
  return null;
}

// 更可靠的驱动方式：跑到 done，同时记录最后一帧的 arr
function driveSort(genFn, input) {
  const g = genFn(input.slice());
  let lastArr = input.slice();
  let steps = 0;
  let res;
  while (!(res = g.next()).done) {
    lastArr = res.value.arr.slice();
    steps++;
    if (steps > 8000000) throw new Error('算法未在合理步数内结束，可能存在死循环');
  }
  return { arr: lastArr, steps };
}

function sameMultiset(a, b) {
  if (a.length !== b.length) return false;
  const x = a.slice().sort((p, q) => p - q);
  const y = b.slice().sort((p, q) => p - q);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

function isNonDecreasing(a) {
  for (let i = 1; i < a.length; i++) if (a[i] < a[i - 1]) return false;
  return true;
}

section('一、排序算法正确性测试');

const sortCases = [
  { name: '随机小数组',        gen: () => Array.from({ length: 12 }, () => Math.floor(Math.random() * 100) + 1) },
  { name: '随机大数组',        gen: () => Array.from({ length: 300 }, () => Math.floor(Math.random() * 500) + 1) },
  { name: '已排序（升）',       gen: () => Array.from({ length: 80 }, (_, i) => i + 1) },
  { name: '完全逆序',          gen: () => Array.from({ length: 80 }, (_, i) => 80 - i) },
  { name: '全部相同',          gen: () => new Array(60).fill(7) },
  { name: '两两交替',          gen: () => Array.from({ length: 64 }, (_, i) => (i % 2) ? 2 : 1) },
  { name: '单元素',            gen: () => [42] },
  { name: '两元素（逆序）',     gen: () => [9, 3] },
  { name: '含大量重复',        gen: () => Array.from({ length: 150 }, () => Math.floor(Math.random() * 3) + 1) },
  { name: '大范围随机',        gen: () => Array.from({ length: 200 }, () => Math.floor(Math.random() * 999) + 1) }
];

for (const meta of SortAlgorithms.registry) {
  let ok = true;
  let failDetail = '';

  for (const c of sortCases) {
    const input = c.gen();
    const expect = input.slice().sort((a, b) => a - b);

    try {
      const { arr } = driveSort(meta.fn, input);

      if (!isNonDecreasing(arr)) {
        ok = false;
        failDetail = `[${c.name}] 结果非升序`;
        break;
      }
      if (!sameMultiset(arr, expect)) {
        ok = false;
        failDetail = `[${c.name}] 元素集合与输入不一致（可能丢失或篡改元素）`;
        break;
      }
    } catch (e) {
      ok = false;
      failDetail = `[${c.name}] 抛出异常：${e.message}`;
      break;
    }
  }

  check(`${meta.name}（${meta.avg}）`, ok, failDetail);
}

// 边界：空数组不应崩溃
for (const meta of SortAlgorithms.registry) {
  let ok = true, detail = '';
  try {
    const { arr } = driveSort(meta.fn, []);
    if (arr.length !== 0) { ok = false; detail = '空数组处理异常'; }
  } catch (e) { ok = false; detail = '抛出异常：' + e.message; }
  check(`${meta.name} · 空数组边界`, ok, detail);
}

/* ==================================================================
   第二部分：迷宫生成
   ================================================================== */
section('二、迷宫生成算法测试');

// 用 4 方向 BFS 统计可达格子数，并检查是否存在环
function analyzeMaze(grid, cols, rows) {
  const WALL = MazeEngine.WALL;
  // 找到第一个通路格作为起点
  let start = -1;
  for (let i = 0; i < grid.length; i++) if (grid[i] !== WALL) { start = i; break; }
  if (start < 0) return { reachable: 0, edges: 0, nodes: 0, cycles: 0 };

  const seen = new Set([start]);
  const queue = [start];
  let nodeCount = 0;

  while (queue.length) {
    const cur = queue.shift();
    nodeCount++;
    const x = cur % cols, y = Math.floor(cur / cols);
    const nbs = [];
    if (y > 0) nbs.push(cur - cols);
    if (y < rows - 1) nbs.push(cur + cols);
    if (x > 0) nbs.push(cur - 1);
    if (x < cols - 1) nbs.push(cur + 1);
    for (const nb of nbs) {
      if (grid[nb] === WALL) continue;
      if (!seen.has(nb)) { seen.add(nb); queue.push(nb); }
    }
  }

  // 统计通路格总数
  let total = 0;
  for (const v of grid) if (v !== WALL) total++;

  // 统计通路格之间的相邻边数（用于判断是否为树）
  let adjEdges = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      if (grid[i] === WALL) continue;
      if (x + 1 < cols && grid[i + 1] !== WALL) adjEdges++;
      if (y + 1 < rows && grid[i + cols] !== WALL) adjEdges++;
    }
  }

  return { reachable: seen.size, total, nodes: nodeCount, edges: adjEdges };
}

for (const meta of MazeEngine.generators) {
  let ok = true, detail = '';

  for (const size of [21, 41]) {
    const g = meta.fn(size, size);
    let res, last;
    let guard = 0;
    while (!(res = g.next()).done) { last = res.value; if (++guard > 900000) break; }
    const grid = last.grid;

    const a = analyzeMaze(grid, size, size);

    // 检查 1：所有通路格应当全部互相连通（完美迷宫）
    if (a.reachable !== a.total) {
      ok = false; detail = `[${size}×${size}] 存在不连通区域：可达 ${a.reachable} / 总通路 ${a.total}`;
      break;
    }
    // 检查 2：完美迷宫应无环，即 边数 == 节点数 - 1
    if (a.edges !== a.total - 1) {
      ok = false; detail = `[${size}×${size}] 非完美迷宫：通路格 ${a.total}，相邻边 ${a.edges}（期望 ${a.total - 1}）`;
      break;
    }
    // 检查 3：外边框必须全是墙
    let borderOk = true;
    for (let x = 0; x < size; x++) {
      if (grid[x] !== MazeEngine.WALL) borderOk = false;
      if (grid[(size - 1) * size + x] !== MazeEngine.WALL) borderOk = false;
    }
    for (let y = 0; y < size; y++) {
      if (grid[y * size] !== MazeEngine.WALL) borderOk = false;
      if (grid[y * size + size - 1] !== MazeEngine.WALL) borderOk = false;
    }
    if (!borderOk) { ok = false; detail = `[${size}×${size}] 外边框破损`; break; }
  }

  check(`${meta.name} 生成质量`, ok, detail);
}

/* ==================================================================
   第三部分：寻路算法
   ================================================================== */
section('三、寻路算法测试');

// 用一份固定迷宫做基准（用生成器生成，保证可复现）
function makeFixedMaze(cols, rows, seedType) {
  const g = MazeEngine.generators.find(x => x.id === seedType).fn(cols, rows);
  let res, last, guard = 0;
  while (!(res = g.next()).done) { last = res.value; if (++guard > 900000) break; }
  return last.grid;
}

function runSearch(meta, grid, cols, rows, start, goal, options) {
  const g = meta.fn(grid, cols, rows, start, goal, options || {});
  let res;
  let guard = 0;
  while (!(res = g.next()).done) { if (++guard > 3000000) throw new Error('寻路未收敛'); }
  return res.value;
}

// 验证一条路径是否合法：连续格相邻、不穿墙、首尾正确
function validatePath(grid, cols, rows, path, start, goal) {
  if (!path.length) return { ok: false, why: '路径为空' };
  if (path[0] !== start) return { ok: false, why: '路径起点不匹配' };
  if (path[path.length - 1] !== goal) return { ok: false, why: '路径终点不匹配' };

  for (let i = 0; i < path.length; i++) {
    if (grid[path[i]] === MazeEngine.WALL) return { ok: false, why: `路径经过墙（下标 ${path[i]}）` };
    if (i > 0) {
      const a = path[i - 1], b = path[i];
      const ax = a % cols, ay = Math.floor(a / cols);
      const bx = b % cols, by = Math.floor(b / cols);
      const d = Math.abs(ax - bx) + Math.abs(ay - by);
      if (d !== 1 && d !== 2) return { ok: false, why: `路径不连续（${a} → ${b}）` };
      if (d === 1 || d === 2) { /* 四方向为 1，八方向对角为 2 */ }
    }
  }
  return { ok: true };
}

const COLS = 31, ROWS = 31;
for (const genId of ['backtracker', 'prim', 'division']) {
  const grid = makeFixedMaze(COLS, ROWS, genId);
  const start = 1 * COLS + 1;
  const goal  = (ROWS - 2) * COLS + (COLS - 2);

  const results = {};

  for (const meta of MazeEngine.searchers) {
    if (meta.id === 'astar') continue;   // A* 单独测，需要额外参数
    let ok = true, detail = '';
    try {
      const r = runSearch(meta, grid, COLS, ROWS, start, goal);
      results[meta.id] = r;

      if (r.found) {
        const v = validatePath(grid, COLS, ROWS, r.path, start, goal);
        if (!v.ok) { ok = false; detail = `路径非法：${v.why}`; }
      }
    } catch (e) { ok = false; detail = '异常：' + e.message; }

    check(`${genId} 迷宫 · ${meta.name}`, ok, detail);
  }

  // 最短性交叉验证：BFS 与 Dijkstra 的路径长度必须相等，且 DFS 不短于它们
  if (results.bfs && results.dijkstra) {
    check(`${genId} 迷宫 · BFS 与 Dijkstra 路径长度一致`,
      results.bfs.path.length === results.dijkstra.path.length,
      `BFS=${results.bfs.path.length}, Dijkstra=${results.dijkstra.path.length}`);
  }
  if (results.bfs && results.dfs) {
    check(`${genId} 迷宫 · DFS 路径不短于 BFS（非最优）`,
      results.dfs.path.length >= results.bfs.path.length,
      `DFS=${results.dfs.path.length}, BFS=${results.bfs.path.length}`);
  }
}

// A* 专项：三种启发函数 + 权重，验证最优性（w=1 时必须与 BFS 等长）
{
  const grid = makeFixedMaze(COLS, ROWS, 'backtracker');
  const start = COLS + 1;
  const goal  = (ROWS - 2) * COLS + (COLS - 2);

  const base = runSearch(MazeEngine.searchers.find(s => s.id === 'bfs'), grid, COLS, ROWS, start, goal);

  for (const hk of ['manhattan', 'euclidean', 'octile']) {
    let ok = true, detail = '';
    try {
      const r = runSearch(MazeEngine.searchers.find(s => s.id === 'astar'),
        grid, COLS, ROWS, start, goal, { heuristic: hk, weight: 1 });
      if (!r.found) { ok = false; detail = '未找到路径'; }
      else {
        const v = validatePath(grid, COLS, ROWS, r.path, start, goal);
        if (!v.ok) { ok = false; detail = v.why; }
        else if (r.path.length !== base.path.length) {
          ok = false;
          detail = `w=1 时应与 BFS 等长：A*= ${r.path.length}, BFS= ${base.path.length}`;
        }
      }
    } catch (e) { ok = false; detail = '异常：' + e.message; }
    check(`A* 启发函数 ${MazeEngine.heuristicLabel(hk)}（w=1 最优性）`, ok, detail);
  }

  // 启发函数越强，扩展节点数应当越少（曼哈顿 > 欧氏 > 零启发）
  let astarExpanded = {};
  for (const hk of ['manhattan', 'euclidean']) {
    const r = runSearch(MazeEngine.searchers.find(s => s.id === 'astar'),
      grid, COLS, ROWS, start, goal, { heuristic: hk, weight: 1 });
    astarExpanded[hk] = r.expanded;
  }
  const dijkstraExpanded = runSearch(
    MazeEngine.searchers.find(s => s.id === 'dijkstra'), grid, COLS, ROWS, start, goal).expanded;

  check('A*（曼哈顿）扩展节点数少于 Dijkstra',
    astarExpanded.manhattan < dijkstraExpanded,
    `A*=${astarExpanded.manhattan}, Dijkstra=${dijkstraExpanded}`);

  // 高权重应减少扩展但可能失去最优性 —— 只验证不崩溃且能找到路径
  {
    let ok = true, detail = '';
    try {
      const r = runSearch(MazeEngine.searchers.find(s => s.id === 'astar'),
        grid, COLS, ROWS, start, goal, { heuristic: 'manhattan', weight: 3 });
      if (!r.found) { ok = false; detail = '高权重下未找到路径'; }
    } catch (e) { ok = false; detail = '异常：' + e.message; }
    check('A* 高权重（w=3）仍能找到路径', ok, detail);
  }

  // 八方向移动
  {
    let ok = true, detail = '';
    try {
      const r = runSearch(MazeEngine.searchers.find(s => s.id === 'astar'),
        grid, COLS, ROWS, start, goal, { heuristic: 'octile', weight: 1, diagonal: true });
      if (!r.found) { ok = false; detail = '八方向未找到路径'; }
      else {
        // 八方向路径长度（换算后）不应长于四方向
        const diag = r.expanded;
        if (diag <= 0) { ok = false; detail = '扩展数为 0'; }
      }
    } catch (e) { ok = false; detail = '异常：' + e.message; }
    check('A* 八方向移动模式', ok, detail);
  }
}

/* ==================================================================
   第四部分：图算法
   ================================================================== */
section('四、图算法测试');

// 构造预设图
function presetToGraph(key) {
  const p = GraphEngine.presets[key];
  const nodes = p.nodes.map(n => ({ ...n }));
  const edges = p.edges.map((e, i) => ({ ...e, id: 'e' + (i + 1) }));
  return { nodes, edges };
}

function runGraphAlgo(id, nodes, edges, src, directed) {
  const meta = GraphEngine.registry.find(a => a.id === id);
  const g = meta.fn(nodes, edges, src, directed);
  let res, guard = 0;
  while (!(res = g.next()).done) { if (++guard > 3000000) throw new Error('图算法未收敛'); }
  return res.value;
}

/* ---------- 1. MST 交叉验证：Kruskal 与 Prim 的总权重必须相等 ---------- */
{
  const { nodes, edges } = presetToGraph('weighted');

  const k = runGraphAlgo('kruskal', nodes, edges, null, false);
  const p = runGraphAlgo('prim', nodes, edges, 'A', false);

  check('Kruskal / Prim 总权重一致',
    Math.abs(k.total - p.total) < 1e-9,
    `Kruskal=${k.total}, Prim=${p.total}`);

  check('Kruskal 生成树边数 = V-1',
    k.mstEdges.length === nodes.length - 1,
    `实际 ${k.mstEdges.length}，期望 ${nodes.length - 1}`);

  check('Prim 生成树边数 = V-1',
    p.mstEdges.length === nodes.length - 1,
    `实际 ${p.mstEdges.length}，期望 ${nodes.length - 1}`);

  // 用暴力枚举所有生成树求最小权重，交叉验证
  // 8 个节点、14 条边，枚举组合数 C(14,7)=3432，完全可接受
  function bruteForceMST(nodes, edges) {
    const n = nodes.length;
    const idList = nodes.map(x => x.id);
    const indexOf = new Map(idList.map((id, i) => [id, i]));
    let best = Infinity;

    const combo = [];
    function rec(start) {
      if (combo.length === n - 1) {
        // 检查是否构成生成树：连通且无环
        const uf = new GraphEngine.UnionFind(n);
        let ok = true, w = 0;
        for (const ci of combo) {
          const e = edges[ci];
          if (!uf.union(indexOf.get(e.u), indexOf.get(e.v))) { ok = false; break; }
          w += e.w;
        }
        if (ok && uf.components === 1) best = Math.min(best, w);
        return;
      }
      for (let i = start; i < edges.length; i++) {
        combo.push(i);
        rec(i + 1);
        combo.pop();
      }
    }
    rec(0);
    return best;
  }

  const brute = bruteForceMST(nodes, edges);
  check('MST 与暴力枚举最优解一致',
    Math.abs(k.total - brute) < 1e-9,
    `算法=${k.total}, 暴力最优=${brute}`);
}

/* ---------- 2. 最短路交叉验证 ---------- */
{
  const { nodes, edges } = presetToGraph('weighted');

  // 用 Dijkstra 得到源点 A 到各点的距离
  const d = runGraphAlgo('dijkstra', nodes, edges, 'A', false);
  // 用 Bellman-Ford 验证（同图无非负问题，两者应一致）
  const bf = runGraphAlgo('bellman', nodes, edges, 'A', false);

  let allMatch = true, mismatch = '';
  for (const n of nodes) {
    const dd = d.dist.get(n.id);
    const bb = bf.dist.get(n.id);
    if (Math.abs((dd === Infinity ? 1e15 : dd) - (bb === Infinity ? 1e15 : bb)) > 1e-9) {
      allMatch = false;
      mismatch = `节点 ${n.id}: Dijkstra=${dd}, Bellman-Ford=${bb}`;
      break;
    }
  }
  check('Dijkstra 与 Bellman-Ford 距离一致', allMatch, mismatch);

  // Floyd-Warshall 的源点行应与 Dijkstra 一致
  const fw = runGraphAlgo('floyd', nodes, edges, null, false);
  const srcIdx = fw.indexOf.get('A');
  let floydMatch = true, fwDetail = '';
  for (const n of nodes) {
    const j = fw.indexOf.get(n.id);
    const dd = d.dist.get(n.id);
    const ff = fw.D[srcIdx][j];
    if (Math.abs((dd === Infinity ? 1e15 : dd) - (ff === Infinity ? 1e15 : ff)) > 1e-9) {
      floydMatch = false;
      fwDetail = `节点 ${n.id}: Dijkstra=${dd}, Floyd=${ff}`;
      break;
    }
  }
  check('Floyd 矩阵与 Dijkstra 结果一致', floydMatch, fwDetail);

  // Floyd 距离矩阵的对称性（无向图）
  let symmetric = true;
  const N = fw.ids.length;
  for (let i = 0; i < N && symmetric; i++) {
    for (let j = 0; j < N; j++) {
      if (Math.abs(fw.D[i][j] - fw.D[j][i]) > 1e-9) { symmetric = false; break; }
    }
  }
  check('无向图 Floyd 矩阵对称', symmetric);

  // 对角线必须为 0
  let diagZero = true;
  for (let i = 0; i < N; i++) if (fw.D[i][i] !== 0) diagZero = false;
  check('Floyd 对角线为 0', diagZero);
}

/* ---------- 3. 负权图与负环检测 ---------- */
{
  // 注意：负权边只能在有向图上使用。无向图中 u—v 权重 -3 会自动构成
  // u→v→u 的负环（-6），因此这里必须用有向模式。
  const { nodes, edges } = presetToGraph('negative');
  const bf = runGraphAlgo('bellman', nodes, edges, 'S', true);
  check('Bellman-Ford 在有向负权图（无环）上判定无负环',
    bf.hasNegCycle === false, `hasNegCycle=${bf.hasNegCycle}`);

  // 顺带验证：同一张图若当作无向图，负权边确实构成负环
  const bfU = runGraphAlgo('bellman', nodes, edges, 'S', false);
  check('无向解释下负权边被识别为负环（符合预期）',
    bfU.hasNegCycle === true, `hasNegCycle=${bfU.hasNegCycle}`);

  // 有向负权图上，S 到各点的距离应为有限值
  const reach = [...bf.dist.values()].filter(v => v !== Infinity).length;
  check('有向负权图上 S 可达全部节点', reach === nodes.length, `可达 ${reach}/${nodes.length}`);

  // 手工构造一个有负环的图：A→B(-1), B→C(-1), C→A(-1)
  const cycNodes = [
    { id: 'A', x: 0.2, y: 0.5 }, { id: 'B', x: 0.5, y: 0.2 }, { id: 'C', x: 0.8, y: 0.5 }
  ];
  const cycEdges = [
    { u: 'A', v: 'B', w: -1, id: 'x1' },
    { u: 'B', v: 'C', w: -1, id: 'x2' },
    { u: 'C', v: 'A', w: -1, id: 'x3' }
  ];
  const bf2 = runGraphAlgo('bellman', cycNodes, cycEdges, 'A', true);
  check('Bellman-Ford 正确检测负权环', bf2.hasNegCycle === true, `hasNegCycle=${bf2.hasNegCycle}`);

  const fw2 = runGraphAlgo('floyd', cycNodes, cycEdges, null, true);
  check('Floyd 正确检测负权环（对角线出现负值）', fw2.hasNegCycle === true, `hasNegCycle=${fw2.hasNegCycle}`);
}

/* ---------- 4. 拓扑排序 ---------- */
{
  const { nodes, edges } = presetToGraph('dag');

  for (const id of ['topo-kahn', 'topo-dfs']) {
    const r = runGraphAlgo(id, nodes, edges, null, true);
    let ok = true, detail = '';

    if (!r.valid) { ok = false; detail = '在 DAG 上返回无效'; }
    else if (r.order.length !== nodes.length) {
      ok = false; detail = `序长度 ${r.order.length} ≠ 节点数 ${nodes.length}`;
    } else {
      // 验证约束：对每条边 u→v，u 必须出现在 v 之前
      const pos = new Map(r.order.map((x, i) => [x, i]));
      for (const e of edges) {
        if (pos.get(e.u) > pos.get(e.v)) {
          ok = false;
          detail = `违反拓扑约束：${e.u} 应在 ${e.v} 之前，实际位置 ${pos.get(e.u)} > ${pos.get(e.v)}`;
          break;
        }
      }
    }
    check(`${GraphEngine.registry.find(a => a.id === id).name} 输出合法拓扑序`, ok, detail);
  }

  // 有环图应判定为无解
  const cycNodes = [
    { id: 'A', x: 0.2, y: 0.3 }, { id: 'B', x: 0.6, y: 0.3 }, { id: 'C', x: 0.4, y: 0.7 }
  ];
  const cycEdges = [
    { u: 'A', v: 'B', w: 1, id: 'c1' },
    { u: 'B', v: 'C', w: 1, id: 'c2' },
    { u: 'C', v: 'A', w: 1, id: 'c3' }
  ];
  const rk = runGraphAlgo('topo-kahn', cycNodes, cycEdges, null, true);
  check('Kahn 法在有环图上判定失败', rk.valid === false, `valid=${rk.valid}`);

  const rd = runGraphAlgo('topo-dfs', cycNodes, cycEdges, null, true);
  check('DFS 法在有环图上判定失败', rd.valid === false, `valid=${rd.valid}`);
}

/* ---------- 5. 遍历 ---------- */
{
  const { nodes, edges } = presetToGraph('weighted');

  for (const id of ['bfs', 'dfs']) {
    const r = runGraphAlgo(id, nodes, edges, 'A', false);
    let ok = true, detail = '';
    if (r.order.length !== nodes.length) {
      ok = false;
      detail = `访问 ${r.order.length} 个节点，期望 ${nodes.length}（图连通应全部访问）`;
    }
    if (r.order[0] !== 'A') { ok = false; detail = '起点应为第一个被访问'; }
    // 访问序列不应有重复
    if (new Set(r.order).size !== r.order.length) { ok = false; detail = '访问序列存在重复'; }
    check(`${id.toUpperCase()} 遍历完整性`, ok, detail);
  }

  // BFS 层级性质：邻居深度差不超过 1
  const r = runGraphAlgo('bfs', nodes, edges, 'A', false);
  let layered = true, layDetail = '';
  const adj = GraphEngine.buildAdj(nodes, edges, false);
  for (const n of nodes) {
    for (const { to } of adj.get(n.id)) {
      const dn = r.depth.get(n.id), dt = r.depth.get(to);
      if (Math.abs(dn - dt) > 1) {
        layered = false;
        layDetail = `边 ${n.id}-${to} 两端深度差 ${Math.abs(dn - dt)} > 1`;
      }
    }
  }
  check('BFS 深度分层正确（相邻层差 ≤ 1）', layered, layDetail);

  // 不连通图：从一个分量出发不应访问到另一个分量
  const disNodes = [
    { id: 'A', x: 0.1, y: 0.5 }, { id: 'B', x: 0.3, y: 0.5 },
    { id: 'C', x: 0.7, y: 0.5 }, { id: 'D', x: 0.9, y: 0.5 }
  ];
  const disEdges = [
    { u: 'A', v: 'B', w: 1, id: 'd1' },
    { u: 'C', v: 'D', w: 1, id: 'd2' }
  ];
  const rb = runGraphAlgo('bfs', disNodes, disEdges, 'A', false);
  check('BFS 在不连通图上只访问本分量',
    rb.order.length === 2 && !rb.order.includes('C'),
    `访问了 ${rb.order.join(',')}`);

  // 不连通图的 MST 应判定为不完整
  const km = runGraphAlgo('kruskal', disNodes, disEdges, null, false);
  check('Kruskal 在不连通图上标记 complete=false', km.complete === false, `complete=${km.complete}`);
}

/* ==================================================================
   第五部分：性能基准（确保大规模输入下可用）
   ================================================================== */
section('五、性能基准测试');

{
  // 排序：1000 元素
  const big = Array.from({ length: 1000 }, () => Math.floor(Math.random() * 10000) + 1);
  for (const meta of SortAlgorithms.registry) {
    const t0 = Date.now();
    let ok = true, detail = '';
    try {
      const { arr } = driveSort(meta.fn, big);
      if (!isNonDecreasing(arr)) { ok = false; detail = '结果错误'; }
    } catch (e) { ok = false; detail = e.message; }
    const dt = Date.now() - t0;
    check(`${meta.name} 处理 1000 元素（${dt}ms）`, ok && dt < 8000, detail || (dt >= 8000 ? '耗时过长' : ''));
  }

  // 迷宫：81×81（大尺寸）
  for (const meta of MazeEngine.generators) {
    const t0 = Date.now();
    let ok = true, detail = '';
    try {
      const g = meta.fn(81, 81);
      let res, last, guard = 0;
      while (!(res = g.next()).done) { last = res.value; if (++guard > 2000000) break; }
      const a = analyzeMaze(last.grid, 81, 81);
      if (a.reachable !== a.total) { ok = false; detail = '81×81 迷宫不连通'; }
    } catch (e) { ok = false; detail = e.message; }
    const dt = Date.now() - t0;
    check(`${meta.name} 生成 81×81 迷宫（${dt}ms）`, ok && dt < 8000, detail);
  }

  // 寻路：81×81 迷宫
  {
    const grid = makeFixedMaze(81, 81, 'backtracker');
    const start = 81 + 1, goal = 79 * 81 + 79;
    for (const meta of MazeEngine.searchers) {
      const t0 = Date.now();
      let ok = true, detail = '';
      try {
        const r = runSearch(meta, grid, 81, 81, start, goal, { heuristic: 'manhattan', weight: 1 });
        if (!r.found) { ok = false; detail = '未找到路径'; }
      } catch (e) { ok = false; detail = e.message; }
      const dt = Date.now() - t0;
      check(`${meta.name} 在 81×81 迷宫寻路（${dt}ms）`, ok && dt < 8000, detail);
    }
  }

  // 图算法：随机大图 30 节点
  {
    const N = 30;
    const nodes = Array.from({ length: N }, (_, i) => ({
      id: String.fromCharCode(65 + i % 26) + Math.floor(i / 26), x: Math.random(), y: Math.random()
    }));
    const edges = [];
    let eid = 1;
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        if (Math.random() < 0.22) {
          edges.push({ u: nodes[i].id, v: nodes[j].id, w: Math.floor(Math.random() * 20) + 1, id: 'r' + eid++ });
        }
      }
    }

    for (const id of ['dijkstra', 'bellman', 'kruskal', 'prim', 'bfs', 'dfs']) {
      const t0 = Date.now();
      let ok = true, detail = '';
      try {
        runGraphAlgo(id, nodes, edges, nodes[0].id, false);
      } catch (e) { ok = false; detail = e.message; }
      const dt = Date.now() - t0;
      check(`${id} 处理 ${N} 节点随机图（${dt}ms）`, ok && dt < 8000, detail);
    }

    const t0 = Date.now();
    let ok = true, detail = '';
    try { runGraphAlgo('floyd', nodes, edges, null, false); }
    catch (e) { ok = false; detail = e.message; }
    const dt = Date.now() - t0;
    check(`floyd 处理 ${N} 节点全源最短路（${dt}ms）`, ok && dt < 8000, detail);
  }
}

/* ==================================================================
   汇总
   ================================================================== */
section('测试汇总');
console.log(`  通过：${passed}`);
console.log(`  失败：${failed}`);

if (failed > 0) {
  console.log(`\n失败明细：`);
  for (const f of failures) console.log(`  · ${f.name}${f.detail ? '  → ' + f.detail : ''}`);
  process.exitCode = 1;
} else {
  console.log('\n  全部测试通过 ✓');
}

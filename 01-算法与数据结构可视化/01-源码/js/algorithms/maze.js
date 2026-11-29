/* ==========================================================================
   迷宫生成 + 寻路算法引擎
   ---------------------------------------------------------------------------
   数据结构约定：
   网格用一维数组表示，下标 = y * cols + x，值为：
     0 = 通路（可通行）
     1 = 墙（障碍）
   网格尺寸统一为奇数（如 41x41），保证迷宫外圈是墙、内部按格生成。

   生成算法（都是「在格图上生成生成树」）：
     - 递归回溯 Recursive Backtracker（DFS）：通道细长蜿蜒，死路少
     - 随机 Prim：分支多、通道短、死路多，视觉上更「像迷宫」
     - 递归分割 Recursive Division：房间感强，长长走廊 + 规则房间

   寻路算法：
     - BFS：无权图最短路，探索呈同心圆扩散，保证最短跳数
     - DFS：不保证最短，探索呈细长蛇形
     - Dijkstra：带权最短路，h=0 的 A*，呈圆形扩散
     - A*：启发式引导，扩展节点数远少于 Dijkstra，本实现支持
           Manhattan / Euclidean / Octile 三种启发函数与权重调节
   ========================================================================== */

const MazeEngine = (() => {

  const WALL = 1;
  const ROAD = 0;

  /* ==================================================================
     第一部分：迷宫生成
     ================================================================== */

  /* ------------------------------------------------------------------
     1. 递归回溯法（Recursive Backtracker / DFS）
     思路：从起点一路挖到底，遇到四面都挖过就回退，直到栈空。
     特点：通道笔直细长，分支少，死路少，有明确的「唯一路径」感。
     ------------------------------------------------------------------ */
  function* generateBacktracker(cols, rows) {
    const grid = new Array(cols * rows).fill(WALL);
    const idx = (x, y) => y * cols + x;
    const inBounds = (x, y) => x > 0 && y > 0 && x < cols - 1 && y < rows - 1;

    const stack = [[1, 1]];
    grid[idx(1, 1)] = ROAD;
    yield { grid: grid.slice(), current: [1, 1], note: '起点 (1,1) 已打通' };

    const dirs = [[0, -2], [2, 0], [0, 2], [-2, 0]];

    while (stack.length) {
      const [cx, cy] = stack[stack.length - 1];

      // 收集所有「两步之外且尚未打通」的邻居
      const candidates = [];
      for (const [dx, dy] of dirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (inBounds(nx, ny) && grid[idx(nx, ny)] === WALL) candidates.push([nx, ny, dx, dy]);
      }

      if (candidates.length === 0) {
        stack.pop();                      // 无路可走，回退
        continue;
      }

      // 随机挑一个方向，打通中间那堵墙和目标格
      const [nx, ny, dx, dy] = candidates[Math.floor(Math.random() * candidates.length)];
      grid[idx(cx + dx / 2, cy + dy / 2)] = ROAD;
      grid[idx(nx, ny)] = ROAD;
      stack.push([nx, ny]);

      yield { grid: grid.slice(), current: [nx, ny], note: `打通到 (${nx},${ny})` };
    }

    yield { grid: grid.slice(), current: null, note: '迷宫生成完成（递归回溯法）' };
    return grid;
  }

  /* ------------------------------------------------------------------
     2. 随机 Prim 算法
     思路：维护一个「边界墙」列表，每次随机取一堵墙，若墙另一侧未访问就打通。
     特点：分支均匀、死路多，中心区域密集，整体像矮胖的树。
     ------------------------------------------------------------------ */
  function* generatePrim(cols, rows) {
    const grid = new Array(cols * rows).fill(WALL);
    const idx = (x, y) => y * cols + x;
    const inBounds = (x, y) => x > 0 && y > 0 && x < cols - 1 && y < rows - 1;
    const visited = new Array(cols * rows).fill(false);

    // 从中心附近起步，让扩散更均匀
    const sx = 1, sy = 1;
    visited[idx(sx, sy)] = true;
    grid[idx(sx, sy)] = ROAD;

    // 边界墙列表：[x, y, 来源x, 来源y]
    const walls = [];
    const pushWalls = (x, y) => {
      for (const [dx, dy] of [[0, -2], [2, 0], [0, 2], [-2, 0]]) {
        const nx = x + dx, ny = y + dy;
        if (inBounds(nx, ny) && !visited[idx(nx, ny)]) walls.push([nx, ny, x, y]);
      }
    };
    pushWalls(sx, sy);

    yield { grid: grid.slice(), current: [sx, sy], note: '初始化边界墙列表' };

    while (walls.length) {
      // O(1) 随机取出：与末位交换后 pop
      const r = Math.floor(Math.random() * walls.length);
      const [nx, ny, fx, fy] = walls[r];
      walls[r] = walls[walls.length - 1];
      walls.pop();

      if (visited[idx(nx, ny)]) continue;   // 已访问，跳过（这堵墙不通）

      // 打通来源格与目标格之间的墙
      grid[idx((nx + fx) / 2, (ny + fy) / 2)] = ROAD;
      grid[idx(nx, ny)] = ROAD;
      visited[idx(nx, ny)] = true;
      pushWalls(nx, ny);

      yield { grid: grid.slice(), current: [nx, ny], note: `从边界墙打通 (${nx},${ny})` };
    }

    yield { grid: grid.slice(), current: null, note: '迷宫生成完成（随机 Prim）' };
    return grid;
  }

  /* ------------------------------------------------------------------
     3. 递归分割法（Recursive Division）
     思路：先把整个区域打通，再不断用带一个缺口的墙把区域一分为二，递归进行。
     特点：规则感强，有「房间」和长走廊，与其他两种视觉差异明显。
     ------------------------------------------------------------------ */
  function* generateRecursiveDivision(cols, rows) {
    const grid = new Array(cols * rows).fill(ROAD);
    const idx = (x, y) => y * cols + x;
    const W = WALL;

    // 先加外边框
    for (let x = 0; x < cols; x++) { grid[idx(x, 0)] = W; grid[idx(x, rows - 1)] = W; }
    for (let y = 0; y < rows; y++) { grid[idx(0, y)] = W; grid[idx(cols - 1, y)] = W; }

    yield { grid: grid.slice(), current: null, note: '清空内部并加外边框，开始递归分割' };

    // 在 [x1,x2] x [y1,y2] 区域内做一次分割，然后递归两半
    const stack = [[1, 1, cols - 2, rows - 2]];

    while (stack.length) {
      const [x1, y1, x2, y2] = stack.pop();
      const w = x2 - x1 + 1;
      const h = y2 - y1 + 1;

      // 区域太小就不再分割
      if (w < 3 || h < 3) continue;

      // 横向分割还是纵向分割？区域宽就竖着切，区域高就横着切
      const horizontal = h > w ? true : w > h ? false : Math.random() < 0.5;

      if (horizontal) {
        // 选一条横墙（偶数行），在其上留一个缺口
        const possibleRows = [];
        for (let y = y1 + 1; y < y2; y += 2) possibleRows.push(y);
        if (!possibleRows.length) continue;
        const wy = possibleRows[Math.floor(Math.random() * possibleRows.length)];

        const possibleGaps = [];
        for (let x = x1; x <= x2; x += 2) possibleGaps.push(x);
        const gx = possibleGaps[Math.floor(Math.random() * possibleGaps.length)];

        for (let x = x1; x <= x2; x++) {
          if (x !== gx) grid[idx(x, wy)] = W;
        }
        yield { grid: grid.slice(), current: [gx, wy], note: `横向切分 y=${wy}，缺口在 x=${gx}` };

        stack.push([x1, y1, x2, wy - 1]);
        stack.push([x1, wy + 1, x2, y2]);
      } else {
        // 选一条竖墙（偶数列），在其上留一个缺口
        const possibleCols = [];
        for (let x = x1 + 1; x < x2; x += 2) possibleCols.push(x);
        if (!possibleCols.length) continue;
        const wx = possibleCols[Math.floor(Math.random() * possibleCols.length)];

        const possibleGaps = [];
        for (let y = y1; y <= y2; y += 2) possibleGaps.push(y);
        const gy = possibleGaps[Math.floor(Math.random() * possibleGaps.length)];

        for (let y = y1; y <= y2; y++) {
          if (y !== gy) grid[idx(wx, y)] = W;
        }
        yield { grid: grid.slice(), current: [wx, gy], note: `纵向切分 x=${wx}，缺口在 y=${gy}` };

        stack.push([x1, y1, wx - 1, y2]);
        stack.push([wx + 1, y1, x2, y2]);
      }
    }

    yield { grid: grid.slice(), current: null, note: '迷宫生成完成（递归分割法）' };
    return grid;
  }

  /* ==================================================================
     第二部分：寻路算法
     统一帧格式：
       { visited: [...已访问下标], path: [...最终路径下标],
         current: 当前扩展节点下标, frontier: [...待扩展下标], note }
     ================================================================== */

  // 取四方向邻居（可通行且在地图内）
  function neighbors(grid, cols, rows, i) {
    const x = i % cols, y = Math.floor(i / cols);
    const out = [];
    if (y > 0)        out.push(i - cols);
    if (y < rows - 1) out.push(i + cols);
    if (x > 0)        out.push(i - 1);
    if (x < cols - 1) out.push(i + 1);
    return out.filter(j => grid[j] !== WALL);
  }

  // 由父指针回溯出路径
  function buildPath(parent, start, goal) {
    const path = [];
    let cur = goal;
    while (cur !== undefined && cur !== -1) {
      path.push(cur);
      if (cur === start) break;
      cur = parent[cur];
    }
    return path.reverse();
  }

  /* ------------------------------------------------------------------
     1. BFS 广度优先搜索
     无权图最短路径。用队列，逐层扩展，探索范围呈同心圆。
     ------------------------------------------------------------------ */
  function* bfs(grid, cols, rows, start, goal) {
    const visited = new Array(grid.length).fill(false);
    const parent = new Array(grid.length).fill(-1);
    const queue = [start];
    visited[start] = true;
    const visitedOrder = [];
    let expanded = 0;

    while (queue.length) {
      const cur = queue.shift();
      expanded++;
      visitedOrder.push(cur);

      if (cur === goal) {
        const path = buildPath(parent, start, goal);
        yield { visited: visitedOrder.slice(), path, current: cur, frontier: queue.slice(),
                note: `到达终点，路径长度 ${path.length}，扩展 ${expanded} 个节点` };
        return { found: true, path, visitedOrder, expanded };
      }

      for (const nb of neighbors(grid, cols, rows, cur)) {
        if (!visited[nb]) {
          visited[nb] = true;
          parent[nb] = cur;
          queue.push(nb);
        }
      }

      yield { visited: visitedOrder.slice(), path: [], current: cur, frontier: queue.slice(),
              note: `扩展 (${cur % cols},${Math.floor(cur / cols)})，队列待扩展 ${queue.length} 个` };
    }

    yield { visited: visitedOrder.slice(), path: [], current: null, frontier: [],
            note: `终点不可达，共扩展 ${expanded} 个节点` };
    return { found: false, path: [], visitedOrder, expanded };
  }

  /* ------------------------------------------------------------------
     2. DFS 深度优先搜索
     不保证最短路径，但内存占用小。探索呈细长蛇形。
     ------------------------------------------------------------------ */
  function* dfs(grid, cols, rows, start, goal) {
    const visited = new Array(grid.length).fill(false);
    const parent = new Array(grid.length).fill(-1);
    const stack = [start];
    const visitedOrder = [];
    let expanded = 0;

    while (stack.length) {
      const cur = stack.pop();
      if (visited[cur]) continue;
      visited[cur] = true;
      expanded++;
      visitedOrder.push(cur);

      if (cur === goal) {
        const path = buildPath(parent, start, goal);
        yield { visited: visitedOrder.slice(), path, current: cur, frontier: stack.slice(),
                note: `到达终点，路径长度 ${path.length}，扩展 ${expanded} 个节点（不保证最短）` };
        return { found: true, path, visitedOrder, expanded };
      }

      // 逆序压栈，使弹出顺序更自然
      const nbs = neighbors(grid, cols, rows, cur);
      for (let k = nbs.length - 1; k >= 0; k--) {
        const nb = nbs[k];
        if (!visited[nb]) {
          if (parent[nb] === -1) parent[nb] = cur;
          stack.push(nb);
        }
      }

      yield { visited: visitedOrder.slice(), path: [], current: cur, frontier: stack.slice(),
              note: `深入 (${cur % cols},${Math.floor(cur / cols)})，栈深 ${stack.length}` };
    }

    yield { visited: visitedOrder.slice(), path: [], current: null, frontier: [],
            note: `终点不可达，共扩展 ${expanded} 个节点` };
    return { found: false, path: [], visitedOrder, expanded };
  }

  /* ------------------------------------------------------------------
     3. Dijkstra 算法
     带权最短路。等价于 h(n)=0 的 A*，向四周等代价扩展。
     本网格为无权图（每步代价 1），故结果与 BFS 相同，
     但通过「距离数组 + 优先队列」的框架展示带权最短路的标准形态。
     ------------------------------------------------------------------ */
  function* dijkstra(grid, cols, rows, start, goal) {
    const dist = new Array(grid.length).fill(Infinity);
    const parent = new Array(grid.length).fill(-1);
    const done = new Array(grid.length).fill(false);
    const visitedOrder = [];

    dist[start] = 0;
    const pq = [[0, start]];        // [距离, 下标]
    let expanded = 0;

    // 简易二叉堆（最小堆）
    const push = (heap, item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = (heap) => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        while (true) {
          const l = 2 * i + 1, r = 2 * i + 2;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };

    while (pq.length) {
      const [d, cur] = pop(pq);
      if (done[cur]) continue;
      done[cur] = true;
      expanded++;
      visitedOrder.push(cur);

      if (cur === goal) {
        const path = buildPath(parent, start, goal);
        yield { visited: visitedOrder.slice(), path, current: cur, frontier: pq.map(p => p[1]),
                note: `到达终点，最短距离 ${d}，扩展 ${expanded} 个节点` };
        return { found: true, path, visitedOrder, expanded };
      }

      for (const nb of neighbors(grid, cols, rows, cur)) {
        const nd = d + 1;                    // 无权图，每步代价为 1
        if (nd < dist[nb]) {
          dist[nb] = nd;
          parent[nb] = cur;
          push(pq, [nd, nb]);
        }
      }

      yield { visited: visitedOrder.slice(), path: [], current: cur, frontier: pq.map(p => p[1]),
              note: `确定 (${cur % cols},${Math.floor(cur / cols)}) 最短距离 ${d}，待扩展 ${pq.length} 个` };
    }

    yield { visited: visitedOrder.slice(), path: [], current: null, frontier: [],
            note: `终点不可达，共扩展 ${expanded} 个节点` };
    return { found: false, path: [], visitedOrder, expanded };
  }

  /* ------------------------------------------------------------------
     4. A* 算法
     f(n) = g(n) + h(n)
       g：起点到 n 的实际代价
       h：n 到终点的启发式估计（必须可采纳，即不高估）
     启发函数：
       - Manhattan（曼哈顿）：|dx|+|dy|，适合四方向移动 —— 本网格默认
       - Euclidean（欧氏）：√(dx²+dy²)，任意方向移动
       - Octile（八方向）：max+(√2-1)*min，适合八方向移动
     权重 w：f = g + w*h。w>1 会加速但可能失去最优性。
     ------------------------------------------------------------------ */
  function* astar(grid, cols, rows, start, goal, options = {}) {
    const heuristic = options.heuristic || 'manhattan';
    const weight = options.weight === undefined ? 1 : options.weight;
    const allowDiagonal = options.diagonal === true;

    const gx = goal % cols, gy = Math.floor(goal / cols);

    const h = (i) => {
      const x = i % cols, y = Math.floor(i / cols);
      const dx = Math.abs(x - gx), dy = Math.abs(y - gy);
      let raw;
      if (heuristic === 'euclidean')      raw = Math.sqrt(dx * dx + dy * dy);
      else if (heuristic === 'octile')    raw = Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
      else                                raw = dx + dy;   // manhattan
      return raw * weight;
    };

    const gScore = new Array(grid.length).fill(Infinity);
    const parent = new Array(grid.length).fill(-1);
    const closed = new Array(grid.length).fill(false);
    const visitedOrder = [];

    gScore[start] = 0;
    // [f, g, 下标]
    const open = [[h(start), 0, start]];
    let expanded = 0;

    const push = (heap, item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = (heap) => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        while (true) {
          const l = 2 * i + 1, r = 2 * i + 2;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };

    while (open.length) {
      const [f, g, cur] = pop(open);
      if (closed[cur]) continue;
      closed[cur] = true;
      expanded++;
      visitedOrder.push(cur);

      if (cur === goal) {
        const path = buildPath(parent, start, goal);
        yield { visited: visitedOrder.slice(), path, current: cur, frontier: open.map(o => o[2]),
                note: `到达终点，路径长度 ${path.length}，扩展 ${expanded} 个节点（A*，${heuristicLabel(heuristic)}）` };
        return { found: true, path, visitedOrder, expanded };
      }

      // 八方向时额外考虑对角邻居
      const nbs = allowDiagonal
        ? neighbors8(grid, cols, rows, cur)
        : neighbors(grid, cols, rows, cur).map(j => [j, 1]);

      for (const [nb, cost] of nbs) {
        const ng = g + cost;
        if (ng < gScore[nb]) {
          gScore[nb] = ng;
          parent[nb] = cur;
          push(open, [ng + h(nb), ng, nb]);
        }
      }

      yield { visited: visitedOrder.slice(), path: [], current: cur, frontier: open.map(o => o[2]),
              note: `扩展 (${cur % cols},${Math.floor(cur / cols)})，f=${f.toFixed(1)}，待扩展 ${open.length} 个` };
    }

    yield { visited: visitedOrder.slice(), path: [], current: null, frontier: [],
            note: `终点不可达，共扩展 ${expanded} 个节点` };
    return { found: false, path: [], visitedOrder, expanded };
  }

  // 八方向邻居（含对角，代价 1 或 √2），并防止「穿墙角」
  function neighbors8(grid, cols, rows, i) {
    const x = i % cols, y = Math.floor(i / cols);
    const out = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const j = ny * cols + nx;
        if (grid[j] === WALL) continue;
        // 对角移动时，要求两个正交方向都可通行，避免斜穿墙角
        if (dx !== 0 && dy !== 0) {
          if (grid[y * cols + nx] === WALL && grid[ny * cols + x] === WALL) continue;
        }
        out.push([j, dx !== 0 && dy !== 0 ? Math.SQRT2 : 1]);
      }
    }
    return out;
  }

  function heuristicLabel(key) {
    return { manhattan: '曼哈顿距离', euclidean: '欧氏距离', octile: '八方向距离' }[key] || key;
  }

  /* ==================================================================
     注册表
     ================================================================== */
  const generators = [
    { id: 'backtracker',      name: '递归回溯（DFS）', fn: generateBacktracker,
      trait: '通道细长蜿蜒、分支少', complexity: 'O(N)' },
    { id: 'prim',             name: '随机 Prim',       fn: generatePrim,
      trait: '分支均匀、死路多、扩散感强', complexity: 'O(N log N)' },
    { id: 'division',         name: '递归分割',        fn: generateRecursiveDivision,
      trait: '规则房间 + 长走廊', complexity: 'O(N log N)' }
  ];

  const searchers = [
    { id: 'bfs',      name: 'BFS 广度优先',  fn: bfs,      optimal: true,  weighted: false,
      note: '保证无权图最短路径，探索呈同心圆扩散' },
    { id: 'dfs',      name: 'DFS 深度优先',  fn: dfs,      optimal: false, weighted: false,
      note: '不保证最短路径，探索呈细长蛇形，内存占用小' },
    { id: 'dijkstra', name: 'Dijkstra',      fn: dijkstra, optimal: true,  weighted: true,
      note: '带权图最短路，等价于 h=0 的 A*，呈圆形扩散' },
    { id: 'astar',    name: 'A* 启发式搜索', fn: astar,    optimal: true,  weighted: true,
      note: 'f=g+h 引导搜索朝终点前进，扩展节点数通常远少于 Dijkstra' }
  ];

  return {
    WALL, ROAD, generators, searchers, neighbors, buildPath, heuristicLabel
  };

})();

window.MazeEngine = MazeEngine;

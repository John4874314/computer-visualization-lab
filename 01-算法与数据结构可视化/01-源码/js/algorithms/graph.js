/* ==========================================================================
   图算法引擎
   ---------------------------------------------------------------------------
   图的数据结构（无向/有向统一处理）：
     nodes: [{ id, x, y, label }]        节点，x/y 为画布上的归一化坐标(0~1)
     edges: [{ u, v, w, id }]            边，u/v 是节点 id，w 是权重

   实现的算法：
     【最短路】
       - Dijkstra        单源最短路，非负权，优先队列 O(E log V)
       - Bellman-Ford    单源最短路，可处理负权、可检测负环 O(VE)
       - Floyd-Warshall  全源最短路，动态规划 O(V³)
     【最小生成树】（仅无向图）
       - Kruskal         按边权排序 + 并查集 O(E log E)
       - Prim            从起点生长 + 优先队列 O(E log V)
     【遍历与排序】
       - DFS 遍历 / BFS 遍历
       - 拓扑排序（Kahn 入度法 + DFS 逆后序法）

   所有算法都以生成器产出「帧」，帧里描述高亮状态：
     { nodeState: {id: 'visiting'|'visited'|'in-tree'|'path'},
       edgeState: {edgeId: 'checking'|'accepted'|'rejected'|'in-path'},
       dist: {id: value}, note: '说明' }
   ========================================================================== */

const GraphEngine = (() => {

  /* ==================================================================
     工具：并查集（Union-Find），带路径压缩 + 按秩合并
     Kruskal 算法的核心数据结构，判断两个节点是否已连通只需近似 O(1)
     ================================================================== */
  class UnionFind {
    constructor(n) {
      this.parent = Array.from({ length: n }, (_, i) => i);
      this.rank = new Array(n).fill(0);
      this.components = n;
    }
    find(x) {
      // 路径压缩：一路把自己接到根节点上
      while (this.parent[x] !== x) {
        this.parent[x] = this.parent[this.parent[x]];
        x = this.parent[x];
      }
      return x;
    }
    union(a, b) {
      const ra = this.find(a), rb = this.find(b);
      if (ra === rb) return false;
      // 按秩合并：矮树挂到高树上，防止树退化
      if (this.rank[ra] < this.rank[rb])      this.parent[ra] = rb;
      else if (this.rank[ra] > this.rank[rb]) this.parent[rb] = ra;
      else { this.parent[rb] = ra; this.rank[ra]++; }
      this.components--;
      return true;
    }
  }

  /* ==================================================================
     工具：邻接表构建
     ================================================================== */
  function buildAdj(nodes, edges, directed) {
    const adj = new Map();
    for (const n of nodes) adj.set(n.id, []);
    for (const e of edges) {
      adj.get(e.u).push({ to: e.v, w: e.w, edgeId: e.id, forward: true });
      if (!directed) adj.get(e.v).push({ to: e.u, w: e.w, edgeId: e.id, forward: false });
    }
    return adj;
  }

  // 前驱回溯路径
  function tracePath(prev, start, goal) {
    const path = [];
    let cur = goal;
    while (cur !== undefined && cur !== null) {
      path.push(cur);
      if (cur === start) break;
      cur = prev.get(cur);
    }
    return path.reverse();
  }

  // 根据节点序列找出经过的边 id
  function pathEdges(path, edges, directed) {
    const ids = [];
    for (let i = 0; i < path.length - 1; i++) {
      const e = edges.find(x =>
        (x.u === path[i] && x.v === path[i + 1]) ||
        (!directed && x.v === path[i] && x.u === path[i + 1]));
      if (e) ids.push(e.id);
    }
    return ids;
  }

  /* ==================================================================
     一、Dijkstra 单源最短路
     ================================================================== */
  function* dijkstra(nodes, edges, source, directed) {
    const adj = buildAdj(nodes, edges, directed);
    const dist = new Map();
    const prev = new Map();
    const visited = new Set();

    for (const n of nodes) dist.set(n.id, Infinity);
    if (!adj.has(source)) {
      yield { note: `源点 ${source} 不存在` };
      return { dist, prev, reachable: new Set() };
    }
    dist.set(source, 0);

    // 最小堆
    const heap = [[0, source]];
    const push = (item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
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

    yield { nodeState: { [source]: 'in-tree' }, edgeState: {},
            dist: new Map(dist), note: `初始化：dist[${source}] = 0，其余为 ∞` };

    while (heap.length) {
      const [d, u] = pop();
      if (visited.has(u)) continue;
      if (d > dist.get(u)) continue;      // 过期堆项

      visited.add(u);
      yield { nodeState: { [u]: 'visited' }, edgeState: {},
              dist: new Map(dist), note: `确定 ${u} 的最短距离 = ${d}（出队即定型）` };

      for (const { to, w, edgeId } of adj.get(u)) {
        if (visited.has(to)) continue;

        yield { nodeState: {}, edgeState: { [edgeId]: 'checking' },
                dist: new Map(dist),
                note: `松弛边 ${u}→${to}：候选 ${d + w}，当前 ${dist.get(to) === Infinity ? '∞' : dist.get(to)}` };

        if (d + w < dist.get(to)) {
          dist.set(to, d + w);
          prev.set(to, u);
          push([d + w, to]);
          yield { nodeState: {}, edgeState: { [edgeId]: 'accepted' },
                  dist: new Map(dist),
                  note: `更新 dist[${to}] = ${d + w}` };
        }
      }
    }

    yield { nodeState: {}, edgeState: {}, dist: new Map(dist), note: '算法结束，所有可达节点距离已确定' };
    return { dist, prev, reachable: visited };
  }

  /* ==================================================================
     二、Bellman-Ford 单源最短路（可处理负权边，可检测负环）
     ================================================================== */
  function* bellmanFord(nodes, edges, source, directed) {
    const dist = new Map();
    const prev = new Map();
    for (const n of nodes) dist.set(n.id, Infinity);
    dist.set(source, 0);

    const V = nodes.length;
    yield { note: `初始化：dist[${source}]=0，其余 ∞。最多进行 ${V - 1} 轮松弛` };

    let updated = false;
    for (let round = 1; round <= V - 1; round++) {
      updated = false;
      for (const e of edges) {
        const du = dist.get(e.u);
        const dv = dist.get(e.v);

        // 正向：u → v
        if (du !== Infinity && du + e.w < dv) {
          dist.set(e.v, du + e.w);
          prev.set(e.v, e.u);
          updated = true;
          yield { edgeState: { [e.id]: 'accepted' }, dist: new Map(dist),
                  note: `第 ${round} 轮：松弛 ${e.u}→${e.v} 得 ${du + e.w}` };
        }
        // 无向图还要反向松弛
        if (!directed && dv !== Infinity && dv + e.w < du) {
          dist.set(e.u, dv + e.w);
          prev.set(e.u, e.v);
          updated = true;
          yield { edgeState: { [e.id]: 'accepted' }, dist: new Map(dist),
                  note: `第 ${round} 轮：松弛 ${e.v}→${e.u} 得 ${dv + e.w}` };
        }
      }
      if (!updated) {
        yield { dist: new Map(dist), note: `第 ${round} 轮无更新 → 提前收敛` };
        break;
      }
    }

    // 第 V 轮仍能松弛 → 存在负权环
    let hasNegCycle = false;
    for (const e of edges) {
      const du = dist.get(e.u);
      if (du !== Infinity && du + e.w < dist.get(e.v)) { hasNegCycle = true; break; }
      if (!directed) {
        const dv = dist.get(e.v);
        if (dv !== Infinity && dv + e.w < dist.get(e.u)) { hasNegCycle = true; break; }
      }
    }

    yield { dist: new Map(dist),
            note: hasNegCycle ? '检测到负权环！最短路径不存在' : '算法结束，无负权环，距离为最终结果' };
    return { dist, prev, hasNegCycle };
  }

  /* ==================================================================
     三、Floyd-Warshall 全源最短路
     思路：动态规划。依次允许经过节点 k，更新所有点对的最短距离。
     复杂度：时间 O(V³)，空间 O(V²)
     ================================================================== */
  function* floydWarshall(nodes, edges, directed) {
    const ids = nodes.map(n => n.id);
    const N = ids.length;
    const indexOf = new Map(ids.map((id, i) => [id, i]));

    // 距离矩阵与路径矩阵
    const D = Array.from({ length: N }, () => new Array(N).fill(Infinity));
    const NX = Array.from({ length: N }, () => new Array(N).fill(-1));   // 下一跳

    for (let i = 0; i < N; i++) D[i][i] = 0;

    for (const e of edges) {
      const i = indexOf.get(e.u), j = indexOf.get(e.v);
      if (i === undefined || j === undefined) continue;
      if (e.w < D[i][j]) { D[i][j] = e.w; NX[i][j] = j; }
      if (!directed && e.w < D[j][i]) { D[j][i] = e.w; NX[j][i] = i; }
    }

    yield { note: `初始化 ${N}×${N} 距离矩阵，起点到自身为 0，不可达为 ∞` };

    for (let k = 0; k < N; k++) {
      yield { note: `--- 允许经过中间点 ${ids[k]} ---` };
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          if (D[i][k] === Infinity || D[k][j] === Infinity) continue;
          const through = D[i][k] + D[k][j];
          if (through < D[i][j]) {
            D[i][j] = through;
            NX[i][j] = NX[i][k];
            yield { note: `经 ${ids[k]} 中转更优：d(${ids[i]},${ids[j]}) = ${through}`,
                    matrix: { D: D.map(r => r.slice()), k, i, j, ids } };
          }
        }
      }
    }

    // 对角线出现负数即为负权环
    let hasNegCycle = false;
    for (let i = 0; i < N; i++) if (D[i][i] < 0) hasNegCycle = true;

    yield { note: hasNegCycle ? '检测到负权环' : '算法结束，已得到全源最短距离矩阵',
            matrix: { D: D.map(r => r.slice()), k: -1, ids },
            hasNegCycle };
    return { D, NX, ids, indexOf, hasNegCycle };
  }

  /* ==================================================================
     四、Kruskal 最小生成树
     思路：把所有边按权重升序排序，依次尝试加入；若两端点已在同一连通分量
           （用并查集判断）则跳过，否则加入。共取 V-1 条边即完成。
     复杂度：O(E log E)，瓶颈在排序
     ================================================================== */
  function* kruskal(nodes, edges, directed) {
    if (directed) {
      yield { note: '⚠ Kruskal 要求无向图，请切换为无向图模式' };
      return { mstEdges: [], total: 0 };
    }

    const idList = nodes.map(n => n.id);
    const indexOf = new Map(idList.map((id, i) => [id, i]));
    const uf = new UnionFind(idList.length);

    // 按权重排序（稳定排序不影响结果，同权边顺序任意）
    const sorted = edges.slice().sort((a, b) => a.w - b.w);

    yield { note: `共 ${edges.length} 条边，按权重升序排列：${sorted.map(e => e.w).join(', ')}` };

    const mstEdges = [];
    let total = 0;

    for (const e of sorted) {
      const iu = indexOf.get(e.u), iv = indexOf.get(e.v);
      if (iu === undefined || iv === undefined) continue;

      yield { edgeState: { [e.id]: 'checking' },
              nodeState: {}, note: `考察边 ${e.u}—${e.v}（权重 ${e.w}）` };

      if (uf.find(iu) === uf.find(iv)) {
        // 两端已连通，加入会形成环
        yield { edgeState: { [e.id]: 'rejected' },
                note: `✗ ${e.u} 与 ${e.v} 已连通，加入会成环，跳过` };
        continue;
      }

      uf.union(iu, iv);
      mstEdges.push(e);
      total += e.w;

      yield { edgeState: { [e.id]: 'accepted' },
              nodeState: { [e.u]: 'in-tree', [e.v]: 'in-tree' },
              note: `✓ 加入边 ${e.u}—${e.v}，累计权重 ${total}（已有 ${mstEdges.length}/${idList.length - 1} 条）` };

      if (mstEdges.length === idList.length - 1) break;
    }

    const complete = mstEdges.length === idList.length - 1;
    yield { edgeState: {}, nodeState: {},
            note: complete
              ? `最小生成树完成，总权重 ${total}`
              : `图不连通：只能得到最小生成森林，共 ${mstEdges.length} 条边，总权重 ${total}` };

    return { mstEdges, total, complete };
  }

  /* ==================================================================
     五、Prim 最小生成树
     思路：从任意起点开始，维护「已入树集合」；每步选一条连接树内与树外的
           最小权重边，把新节点并入树中，重复直到所有节点入树。
     复杂度：O(E log V)
     ================================================================== */
  function* prim(nodes, edges, startId, directed) {
    if (directed) {
      yield { note: '⚠ Prim 要求无向图，请切换为无向图模式' };
      return { mstEdges: [], total: 0 };
    }

    const adj = buildAdj(nodes, edges, false);
    const inTree = new Set();
    const mstEdges = [];
    let total = 0;

    if (!adj.has(startId)) {
      yield { note: '起点不存在' };
      return { mstEdges: [], total: 0 };
    }

    inTree.add(startId);
    yield { nodeState: { [startId]: 'in-tree' }, note: `从起点 ${startId} 开始生长` };

    // 候选边堆：[权重, 从, 到, edgeId]
    const heap = [];
    const push = (item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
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

    const addEdges = (u) => {
      for (const { to, w, edgeId } of adj.get(u)) {
        if (!inTree.has(to)) push([w, u, to, edgeId]);
      }
    };
    addEdges(startId);

    while (heap.length) {
      const [w, u, v, edgeId] = pop();
      if (inTree.has(v)) {
        // 到树内节点的边已无意义，跳过
        continue;
      }

      yield { edgeState: { [edgeId]: 'checking' },
              note: `候选最小边 ${u}—${v}（权重 ${w}）` };

      inTree.add(v);
      mstEdges.push({ u, v, w, id: edgeId });
      total += w;
      addEdges(v);

      yield { edgeState: { [edgeId]: 'accepted' },
              nodeState: { [v]: 'in-tree' },
              note: `✓ ${v} 并入生成树，累计权重 ${total}（${mstEdges.length}/${nodes.length - 1}）` };
    }

    const complete = inTree.size === nodes.length;
    yield { edgeState: {}, nodeState: {},
            note: complete
              ? `最小生成树完成，总权重 ${total}`
              : `图不连通：仅覆盖 ${inTree.size}/${nodes.length} 个节点，总权重 ${total}` };

    return { mstEdges, total, complete };
  }

  /* ==================================================================
     六、DFS / BFS 遍历
     ================================================================== */
  function* traverse(nodes, edges, startId, mode, directed) {
    if (!nodes.length) { yield { note: '图为空' }; return {}; }

    const adj = buildAdj(nodes, edges, directed);
    const visited = new Set();
    const order = [];
    const treeEdges = new Set();      // 遍历树边
    const parentOf = new Map();
    const depth = new Map();

    if (mode === 'bfs') {
      /* ---------- BFS：队列，逐层扩展 ---------- */
      const queue = [startId];
      visited.add(startId);
      depth.set(startId, 0);

      yield { nodeState: { [startId]: 'visiting' }, note: `BFS 起点 ${startId} 入队` };

      while (queue.length) {
        const u = queue.shift();
        order.push(u);
        yield { nodeState: { [u]: 'visited' }, note: `出队访问 ${u}（第 ${depth.get(u)} 层）` };

        for (const { to, edgeId } of adj.get(u)) {
          if (!visited.has(to)) {
            visited.add(to);
            parentOf.set(to, u);
            depth.set(to, depth.get(u) + 1);
            treeEdges.add(edgeId);
            queue.push(to);
            yield { nodeState: { [to]: 'visiting' }, edgeState: { [edgeId]: 'accepted' },
                    note: `${u} → ${to} 入队（第 ${depth.get(to)} 层）` };
          }
        }
      }
    } else {
      /* ---------- DFS：栈（迭代实现，避免深递归爆栈） ---------- */
      const stack = [[startId, null, null]];      // [节点, 父节点, 来的边]
      yield { nodeState: { [startId]: 'visiting' }, note: `DFS 从 ${startId} 开始` };

      while (stack.length) {
        const [u, p, viaEdge] = stack.pop();
        if (visited.has(u)) continue;
        visited.add(u);
        order.push(u);
        parentOf.set(u, p);
        depth.set(u, p === null ? 0 : (depth.get(p) || 0) + 1);
        if (viaEdge !== null) treeEdges.add(viaEdge);

        yield { nodeState: { [u]: 'visited' },
                edgeState: viaEdge !== null ? { [viaEdge]: 'accepted' } : {},
                note: `访问 ${u}（深度 ${depth.get(u)}）` };

        // 逆序压栈，让邻居按自然顺序被访问
        const nbs = adj.get(u);
        for (let k = nbs.length - 1; k >= 0; k--) {
          const { to, edgeId } = nbs[k];
          if (!visited.has(to)) stack.push([to, u, edgeId]);
        }
      }
    }

    yield { nodeState: {}, edgeState: {},
            note: `${mode.toUpperCase()} 遍历完成，访问顺序：${order.join(' → ')}` };

    return { order, treeEdges, depth, parentOf, component: visited };
  }

  /* ==================================================================
     七、拓扑排序（仅适用于有向无环图 DAG）
     ================================================================== */
  function* topological(nodes, edges, directed, method) {
    if (!directed) {
      yield { note: '⚠ 拓扑排序要求有向图，请先切换为有向图' };
      return { order: [], valid: false };
    }

    // 自环检测
    for (const e of edges) {
      if (e.u === e.v) {
        yield { note: `检测到自环 ${e.u}→${e.v}，不存在拓扑序` };
        return { order: [], valid: false };
      }
    }

    const adj = buildAdj(nodes, edges, true);
    const inDeg = new Map();
    for (const n of nodes) inDeg.set(n.id, 0);
    for (const e of edges) inDeg.set(e.v, (inDeg.get(e.v) || 0) + 1);

    if (method === 'dfs') {
      /* ---------- DFS 逆后序法 ---------- */
      const visited = new Set();
      const onStack = new Set();      // 递归栈上的节点，用于环检测
      const post = [];

      yield { note: 'DFS 逆后序法：完成时间越晚的节点排在越前面' };

      // 用显式栈模拟递归，避免深图爆栈
      for (const n of nodes) {
        if (visited.has(n.id)) continue;

        const stack = [[n.id, 0]];
        while (stack.length) {
          const top = stack[stack.length - 1];
          const u = top[0];

          if (top[1] === 0) {
            if (visited.has(u)) { stack.pop(); continue; }
            visited.add(u);
            onStack.add(u);
            yield { nodeState: { [u]: 'visiting' }, note: `进入节点 ${u}` };
          }

          const nbs = adj.get(u);
          if (top[1] < nbs.length) {
            const { to, edgeId } = nbs[top[1]];
            top[1]++;
            if (onStack.has(to)) {
              yield { edgeState: { [edgeId]: 'rejected' },
                      note: `发现回边 ${u}→${to} → 存在环，无拓扑序` };
              return { order: [], valid: false };
            }
            if (!visited.has(to)) {
              yield { edgeState: { [edgeId]: 'checking' }, note: `沿边 ${u}→${to} 深入` };
              stack.push([to, 0]);
            }
          } else {
            post.push(u);
            onStack.delete(u);
            stack.pop();
            yield { nodeState: { [u]: 'visited' }, note: `节点 ${u} 完成，加入后序列表` };
          }
        }
      }

      const order = post.reverse();
      yield { nodeState: {}, edgeState: {},
              note: `拓扑序（DFS 法）：${order.join(' → ')}` };
      return { order, valid: true };
    }

    /* ---------- Kahn 入度法 ---------- */
    const queue = [];
    for (const n of nodes) if (inDeg.get(n.id) === 0) queue.push(n.id);

    yield { note: `入度为 0 的节点：${queue.join(', ') || '（无）'}` };

    const order = [];
    while (queue.length) {
      const u = queue.shift();
      order.push(u);

      yield { nodeState: { [u]: 'visited' }, note: `取出入度 0 的节点 ${u}，输出为第 ${order.length} 位` };

      for (const { to, edgeId } of adj.get(u)) {
        inDeg.set(to, inDeg.get(to) - 1);
        yield { edgeState: { [edgeId]: 'accepted' },
                note: `${u} → ${to}：${to} 的入度减为 ${inDeg.get(to)}` };
        if (inDeg.get(to) === 0) {
          queue.push(to);
          yield { nodeState: { [to]: 'visiting' }, note: `${to} 入度归零，入队` };
        }
      }
    }

    if (order.length !== nodes.length) {
      yield { nodeState: {}, edgeState: {},
              note: `只输出了 ${order.length}/${nodes.length} 个节点 → 图中存在环，不是 DAG` };
      return { order, valid: false };
    }

    yield { nodeState: {}, edgeState: {},
            note: `拓扑序（Kahn 法）：${order.join(' → ')}` };
    return { order, valid: true };
  }

  /* ==================================================================
     预设图：方便一键体验
     ================================================================== */
  const presets = {
    // 经典加权无向图，用于 MST 与最短路
    weighted: {
      name: '加权无向图（MST 演示）',
      nodes: [
        { id: 'A', x: 0.12, y: 0.20 }, { id: 'B', x: 0.42, y: 0.10 },
        { id: 'C', x: 0.78, y: 0.18 }, { id: 'D', x: 0.22, y: 0.58 },
        { id: 'E', x: 0.55, y: 0.48 }, { id: 'F', x: 0.86, y: 0.62 },
        { id: 'G', x: 0.38, y: 0.86 }, { id: 'H', x: 0.76, y: 0.88 }
      ],
      edges: [
        { u: 'A', v: 'B', w: 4 }, { u: 'A', v: 'D', w: 8 },
        { u: 'B', v: 'C', w: 8 }, { u: 'B', v: 'E', w: 11 },
        { u: 'B', v: 'D', w: 8 }, { u: 'C', v: 'E', w: 4 },
        { u: 'C', v: 'F', w: 7 }, { u: 'D', v: 'E', w: 2 },
        { u: 'D', v: 'G', w: 6 }, { u: 'E', v: 'F', w: 6 },
        { u: 'E', v: 'G', w: 7 }, { u: 'E', v: 'H', w: 9 },
        { u: 'F', v: 'H', w: 3 }, { u: 'G', v: 'H', w: 5 }
      ]
    },
    // 有向无环图，用于拓扑排序
    dag: {
      name: '有向无环图（拓扑排序）',
      nodes: [
        { id: 'A', x: 0.10, y: 0.50 }, { id: 'B', x: 0.30, y: 0.18 },
        { id: 'C', x: 0.30, y: 0.82 }, { id: 'D', x: 0.54, y: 0.18 },
        { id: 'E', x: 0.54, y: 0.82 }, { id: 'F', x: 0.78, y: 0.50 },
        { id: 'G', x: 0.94, y: 0.50 }
      ],
      edges: [
        { u: 'A', v: 'B', w: 1 }, { u: 'A', v: 'C', w: 1 },
        { u: 'B', v: 'D', w: 1 }, { u: 'C', v: 'D', w: 1 },
        { u: 'C', v: 'E', w: 1 }, { u: 'D', v: 'F', w: 1 },
        { u: 'E', v: 'F', w: 1 }, { u: 'F', v: 'G', w: 1 }
      ]
    },
    // 负权图，用于 Bellman-Ford
    negative: {
      name: '含负权边的图（Bellman-Ford）',
      nodes: [
        { id: 'S', x: 0.10, y: 0.50 }, { id: 'A', x: 0.35, y: 0.18 },
        { id: 'B', x: 0.35, y: 0.82 }, { id: 'C', x: 0.62, y: 0.18 },
        { id: 'D', x: 0.62, y: 0.82 }, { id: 'T', x: 0.90, y: 0.50 }
      ],
      edges: [
        { u: 'S', v: 'A', w: 4 }, { u: 'S', v: 'B', w: 5 },
        { u: 'A', v: 'C', w: -3 }, { u: 'B', v: 'D', w: 2 },
        { u: 'C', v: 'T', w: 4 }, { u: 'D', v: 'C', w: -2 },
        { u: 'D', v: 'T', w: 6 }
      ]
    }
  };

  /* ==================================================================
     注册表
     ================================================================== */
  const registry = [
    { id: 'dijkstra',  name: 'Dijkstra 最短路',    fn: dijkstra,     group: '最短路径',
      needsSource: true,  needsTarget: true, onlyUndirected: false,
      complexity: 'O(E log V)', desc: '非负权单源最短路。每次取出距离最小的节点并松弛其邻边。' },
    { id: 'bellman',   name: 'Bellman-Ford 最短路', fn: bellmanFord,  group: '最短路径',
      needsSource: true,  needsTarget: true, onlyUndirected: false,
      complexity: 'O(V·E)', desc: '可处理负权边，并能检测负权环。做 V-1 轮全边松弛。' },
    { id: 'floyd',     name: 'Floyd-Warshall 全源', fn: floydWarshall, group: '最短路径',
      needsSource: false, needsTarget: false, onlyUndirected: false,
      complexity: 'O(V³)', desc: '动态规划求所有点对最短距离。依次允许每个节点作为中转。' },
    // 注意：以下所有函数的调用签名统一为 (nodes, edges, src, directed)，
    // 各自按需忽略用不到的参数。这样 UI 层可以无差别调用，避免参数错位。
    { id: 'kruskal',   name: 'Kruskal 最小生成树',  fn: (n, e, s, d) => kruskal(n, e, d), group: '最小生成树',
      needsSource: false, needsTarget: false, onlyUndirected: true,
      complexity: 'O(E log E)', desc: '边按权排序，用并查集跳过会成环的边。适合稀疏图。' },
    { id: 'prim',      name: 'Prim 最小生成树',     fn: (n, e, s, d) => prim(n, e, s, d), group: '最小生成树',
      needsSource: true,  needsTarget: false, onlyUndirected: true,
      complexity: 'O(E log V)', desc: '从起点向外生长，每次并入最小权重跨越边。适合稠密图。' },
    { id: 'bfs',       name: 'BFS 遍历',            fn: (n, e, s, d) => traverse(n, e, s, 'bfs', d), group: '图遍历',
      needsSource: true,  needsTarget: false, onlyUndirected: false,
      complexity: 'O(V + E)', desc: '队列逐层访问，可求无权图最短路与连通分量。' },
    { id: 'dfs',       name: 'DFS 遍历',            fn: (n, e, s, d) => traverse(n, e, s, 'dfs', d), group: '图遍历',
      needsSource: true,  needsTarget: false, onlyUndirected: false,
      complexity: 'O(V + E)', desc: '栈深度优先，用于连通性、环检测、拓扑排序等。' },
    { id: 'topo-kahn', name: '拓扑排序（Kahn）',    fn: (n, e, s, d) => topological(n, e, d, 'kahn'), group: '拓扑排序',
      needsSource: false, needsTarget: false, onlyUndirected: false, onlyDirected: true,
      complexity: 'O(V + E)', desc: '反复取入度为 0 的节点。能直接判断是否存在环。' },
    { id: 'topo-dfs',  name: '拓扑排序（DFS）',     fn: (n, e, s, d) => topological(n, e, d, 'dfs'), group: '拓扑排序',
      needsSource: false, needsTarget: false, onlyUndirected: false, onlyDirected: true,
      complexity: 'O(V + E)', desc: 'DFS 逆后序：完成时间越晚排在越前。' }
  ];

  return { registry, presets, UnionFind, buildAdj, tracePath, pathEdges };

})();

window.GraphEngine = GraphEngine;

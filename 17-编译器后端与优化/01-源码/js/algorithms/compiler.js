/**
 * 编译器后端与优化 —— SSA / 调度 / 优化遍引擎
 * ============================================================
 * 与项目六（编译原理）的分工：
 *   06 讲「源码 → 词法 → 语法 → 四元式 → 寄存器分配」
 *   17 只讲「四元式之后」：SSA 构造、指令调度、优化遍
 *
 * 三个模块：
 *   1. SSA 与支配：支配树、支配边界、phi 节点插入（真算）
 *   2. 指令调度：带延迟的列表调度，对比调度前后的周期数（真算）
 *   3. 优化遍：常量折叠、死代码消除、循环不变量外提（真算）
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、CFG 与支配关系
     ============================================================ */

  /**
   * 创建 CFG。
   * blocks: [{ id, succ: [id...], instrs: [instr...] }]
   */
  function createCFG(blocks) {
    var byId = {};
    blocks.forEach(function (b) { byId[b.id] = b; });

    return {
      blocks: blocks,
      byId: byId,
      entry: blocks[0].id
    };
  }

  /**
   * 计算支配关系（Cooper-Harvey-Kennedy 迭代算法）。
   *
   * 一个块 d 支配块 n，意思是：从入口到 n 的每条路径都经过 d。
   * 支配树就是「每个块最近的严格支配者」（idom）。
   *
   * 算法要点：按后序遍历给块编号，idom 一定比被支配者的编号小，
   * 所以可以一趟趟迭代直到收敛 —— 不需要求交集时反复算全集合。
   */
  function computeDominators(cfg) {
    /* --- 1. 后序遍历，给每个块一个编号 --- */
    var postorder = [];
    var visited = {};

    function dfs(id) {
      visited[id] = true;
      (cfg.byId[id].succ || []).forEach(function (s) {
        if (!visited[s]) dfs(s);
      });
      postorder.push(id);
    }
    dfs(cfg.entry);

    /* 编号：入口得 0，越晚访问编号越大（这就是逆后序编号 RPO）。
       idom 一定比被支配者的 RPO 小，所以求交集时
       「编号大的一方向根爬」，两者相遇即为共同支配者。 */
    var order = {};
    postorder.forEach(function (id, i) { order[id] = postorder.length - 1 - i; });

    /* --- 2. 计算前驱 --- */
    var preds = {};
    cfg.blocks.forEach(function (b) { preds[b.id] = []; });
    cfg.blocks.forEach(function (b) {
      (b.succ || []).forEach(function (s) {
        if (preds[s]) preds[s].push(b.id);
      });
    });

    /* --- 3. 迭代求 idom --- */
    var idom = {};
    idom[cfg.entry] = cfg.entry;

    function intersect(a, b) {
      var guard = 0;
      while (a !== b && guard++ < 200) {
        /* 关键：比较方向是「大于」而不是「小于」。
           入口 RPO = 0 且 idom[entry] = entry，
           如果写成 order[a] < order[b] 就会把 b 一路推到入口后卡死在那里 ——
           第一版就是这么死循环的。 */
        while (order[a] > order[b] && guard++ < 200) a = idom[a];
        while (order[b] > order[a] && guard++ < 200) b = idom[b];
      }
      return a;
    }

    var changed = true;
    var guard = 0;
    while (changed && guard++ < 200) {
      changed = false;
      /* 按逆后序处理（入口除外） */
      for (var i = postorder.length - 2; i >= 0; i--) {
        var id = postorder[i];
        var ps = preds[id].filter(function (p) { return idom[p] !== undefined; });
        if (!ps.length) continue;

        var newIdom = ps[0];
        for (var j = 1; j < ps.length; j++) {
          newIdom = intersect(ps[j], newIdom);
        }

        if (idom[id] !== newIdom) {
          idom[id] = newIdom;
          changed = true;
        }
      }
    }

    /* --- 4. 展开成支配集合 --- */
    var dom = {};
    cfg.blocks.forEach(function (b) {
      var set = {};
      var cur = b.id;
      var g = 0;
      while (cur !== undefined && g++ < 100) {
        set[cur] = true;
        if (cur === cfg.entry) break;
        cur = idom[cur];
      }
      dom[b.id] = set;
    });

    return { idom: idom, dom: dom, preds: preds, postorder: postorder, order: order };
  }

  /**
   * 支配边界 DF(n)：
   *   存在一条从某个前驱到 n 的路径，中途不经过 n 的其他支配者。
   *
   * 直观理解：n 支配了 b，但 b 的某个前驱不被 n 支配 ——
   * 那说明控制流在 b 这里「汇合」了，需要 phi 节点。
   */
  function dominanceFrontier(cfg, domInfo) {
    var df = {};
    cfg.blocks.forEach(function (b) { df[b.id] = {}; });

    cfg.blocks.forEach(function (b) {
      var ps = domInfo.preds[b.id];
      if (ps.length < 2) return;

      ps.forEach(function (p) {
        var runner = p;
        var g = 0;
        /* 从每个前驱往上走，直到走到 b 的 idom */
        while (runner !== undefined && runner !== domInfo.idom[b.id] && g++ < 100) {
          df[runner][b.id] = true;
          runner = domInfo.idom[runner];
          if (runner === cfg.entry && cfg.entry !== domInfo.idom[b.id]) {
            df[cfg.entry][b.id] = true;
            break;
          }
        }
      });
    });

    /* 转成数组 */
    var out = {};
    Object.keys(df).forEach(function (k) {
      out[k] = Object.keys(df[k]);
    });

    return out;
  }

  /* ============================================================
     二、SSA 构造
     ============================================================ */

  /**
   * 从 CFG 构造 SSA。
   *
   * 步骤（Cytron 算法的简化版）：
   *   1. 求支配树与支配边界
   *   2. 对每个变量，找出所有定义点
   *   3. 沿支配边界迭代插 phi
   *
   * 本项目只处理「每个块内变量最多定义一次」的情况（即已经是 SSA-friendly），
   * 重点演示 phi 该插在哪里 —— 这是初学者最难理解的环节。
   */
  function buildSSA(cfg) {
    var domInfo = computeDominators(cfg);
    var df = dominanceFrontier(cfg, domInfo);

    /* 收集所有变量与它们的定义块 */
    var defs = {};      /* var -> {blockId: true} */
    var vars = {};

    cfg.blocks.forEach(function (b) {
      (b.instrs || []).forEach(function (ins) {
        if (ins.dst) {
          vars[ins.dst] = true;
          if (!defs[ins.dst]) defs[ins.dst] = {};
          defs[ins.dst][b.id] = true;
        }
      });
    });

    /* --- 插 phi --- */
    var phiAt = {};     /* blockId -> [var...] */
    var varList = Object.keys(vars).sort();

    varList.forEach(function (v) {
      var worklist = Object.keys(defs[v] || {});
      var hasPhi = {};
      var guard = 0;

      while (worklist.length && guard++ < 500) {
        var b = worklist.shift();
        (df[b] || []).forEach(function (f) {
          if (!hasPhi[f + ':' + v]) {
            hasPhi[f + ':' + v] = true;
            if (!phiAt[f]) phiAt[f] = [];
            phiAt[f].push(v);
            /* 如果 f 里没有这个变量的定义，继续往它的 DF 传 */
            if (!defs[v] || !defs[v][f]) {
              worklist.push(f);
            }
          }
        });
      }
    });

    /* 排序，保证渲染稳定 */
    Object.keys(phiAt).forEach(function (k) {
      phiAt[k].sort();
    });

    return {
      domInfo: domInfo,
      df: df,
      phiAt: phiAt,
      defs: defs,
      vars: varList,
      /** phi 总数 */
      phiCount: Object.keys(phiAt).reduce(function (s, k) {
        return s + phiAt[k].length;
      }, 0)
    };
  }

  /* ============================================================
     三、指令调度
     ============================================================ */

  /** 典型指令延迟（周期）。
      每条指令至少占 1 个周期 —— 发射本身就要一个周期，
      只有「纯寄存器重命名」才是 0。第一版把 const/copy 写成 0，
      导致串行周期数算出来比指令条数还少。 */
  var LATENCY = {
    add: 1, sub: 1, mul: 3, div: 12,
    load: 4, store: 1, const: 1, copy: 1
  };

  /**
   * 从指令序列建立依赖 DAG。
   *
   * 三类依赖：
   *   - 真依赖 RAW（读后写）：前一条写、后一条读
   *   - 反依赖 WAR（写后读）：前一条读、后一条写
   *   - 输出依赖 WAW（写后写）：两条都写同一个寄存器
   *
   * 本项目都算进去 —— 真实的调度器要考虑寄存器重命名才能消除 WAR/WAW，
   * 简化模型里保守地全部保留。
   */
  function buildDependencyGraph(instrs) {
    var edges = [];     /* [{from, to, type}] */
    var lastWriter = {};
    var readers = {};

    instrs.forEach(function (ins, i) {
      ins._idx = i;
      readers[i] = [];

      /* 入边：读的变量，找最近的写者 */
      (ins.src || []).forEach(function (s) {
        if (lastWriter[s] !== undefined) {
          edges.push({ from: lastWriter[s], to: i, type: 'RAW', var: s });
        }
        if (!readers[s]) readers[s] = [];
        readers[s].push(i);
      });

      /* 写之前，所有读过这个变量的都要先完成（WAR） */
      if (ins.dst) {
        (readers[ins.dst] || []).forEach(function (r) {
          if (r !== i) edges.push({ from: r, to: i, type: 'WAR', var: ins.dst });
        });
        /* 上一个写者（WAW） */
        if (lastWriter[ins.dst] !== undefined) {
          edges.push({ from: lastWriter[ins.dst], to: i, type: 'WAW', var: ins.dst });
        }
        lastWriter[ins.dst] = i;
      }
    });

    return edges;
  }

  /**
   * 列表调度。
   *
   * 输入：指令序列、发射宽度（每周期最多几条）
   * 输出：每条指令的开始/结束周期、总周期数、关键路径
   *
   * 核心约束（第一版漏掉的就是这条）：
   *   **消费者必须等生产者的结果真正算出来才能开始**，
   *   而不是「生产者发射了就可以」。
   *   乘法延迟 3 周期，意味着发射后第 3 个周期结果才可用。
   *
   * 优先级用「从这条指令出发到结束的最长路径」（关键路径），
   * 优先调度关键路径上的指令 —— 列表调度的标准做法。
   */
  function listSchedule(instrs, opts) {
    opts = opts || {};
    var width = opts.width || 1;

    var n = instrs.length;
    var edges = buildDependencyGraph(instrs);

    function lat(ins) {
      return LATENCY[ins.op] !== undefined ? LATENCY[ins.op] : 1;
    }

    /* 后继表与前驱表 */
    var succ = [], preds = [], indeg = [];
    for (var i = 0; i < n; i++) { succ.push([]); preds.push([]); indeg.push(0); }
    edges.forEach(function (e2) {
      succ[e2.from].push(e2);
      preds[e2.to].push(e2.from);
      indeg[e2.to]++;
    });

    /* --- 1. 关键路径长度（逆拓扑序算） --- */
    var cp = new Array(n).fill(0);
    var topo = [];
    var deg = indeg.slice();
    var queue = [];
    for (var q = 0; q < n; q++) if (deg[q] === 0) queue.push(q);

    while (queue.length) {
      var cur = queue.shift();
      topo.push(cur);
      succ[cur].forEach(function (e2) {
        if (--deg[e2.to] === 0) queue.push(e2.to);
      });
    }

    for (var t = topo.length - 1; t >= 0; t--) {
      var idx = topo[t];
      var best = 0;
      succ[idx].forEach(function (e2) { best = Math.max(best, cp[e2.to]); });
      cp[idx] = lat(instrs[idx]) + best;
    }

    /* --- 2. 列表调度 --- */
    var startCycle = new Array(n).fill(-1);
    var finishCycle = new Array(n).fill(-1);
    var ready = [];
    var scheduled = 0;
    var cycle = 0;
    var slots = [];
    var guard = 0;
    var stalls = 0;      /* 空转周期数 */

    while (scheduled < n && guard++ < 5000) {
      /* 把「所有前驱都已完成」的指令加入 ready */
      for (var k = 0; k < n; k++) {
        if (startCycle[k] !== -1) continue;
        if (ready.indexOf(k) >= 0) continue;
        var ok = true;
        for (var p = 0; p < preds[k].length; p++) {
          var pd = preds[k][p];
          /* 前驱没发射，或发射了但还没算完 → 不能开始 */
          if (startCycle[pd] === -1 || finishCycle[pd] > cycle) { ok = false; break; }
        }
        if (ok) ready.push(k);
      }

      if (!ready.length) {
        /* 全都卡在等结果：直接跳到最早完成的那个周期 */
        var minF = Infinity;
        for (var m = 0; m < n; m++) {
          if (startCycle[m] !== -1 && finishCycle[m] > cycle) {
            minF = Math.min(minF, finishCycle[m]);
          }
        }
        if (minF === Infinity) break;   /* 死锁保护 */
        stalls += minF - cycle;
        cycle = minF;
        continue;
      }

      /* 关键路径优先 */
      ready.sort(function (a, b) { return cp[b] - cp[a]; });

      var issued = 0;
      while (issued < width && ready.length) {
        var pick = ready.shift();
        startCycle[pick] = cycle;
        finishCycle[pick] = cycle + lat(instrs[pick]);
        scheduled++;
        issued++;
      }
      slots.push({ cycle: cycle, count: issued });
      cycle++;
    }

    var totalCycles = 0;
    for (var f = 0; f < n; f++) {
      if (finishCycle[f] > totalCycles) totalCycles = finishCycle[f];
    }

    return {
      instrs: instrs,
      edges: edges,
      startCycle: startCycle,
      finishCycle: finishCycle,
      cp: cp,
      totalCycles: totalCycles,
      slots: slots,
      stalls: stalls,
      width: width,
      /** 严格按序执行的周期数（保留所有依赖） */
      serialCycles: instrs.reduce(function (s, ins) { return s + lat(ins); }, 0),
      /** 关键路径长度 —— 理论下界 */
      criticalPath: cp.length ? Math.max.apply(null, cp) : 0
    };
  }

  /* ============================================================
     四、依赖链 vs 独立链
     ============================================================ */

  /**
   * 同样 4 条乘法、同样 4 条指令，唯一的差别是依赖关系。
   *
   * 这是「指令调度」最纯粹的教学例子：
   *   - 链式：t1 依赖 t0，t2 依赖 t1…… → 关键路径 12 周期
   *   - 独立：4 条互不依赖 → 宽度 4 时 3 周期就够
   *
   * 工作量完全一样，只是写法不同。
   */
  function dependencyDemos() {
    /* 链式：一条长依赖链，宽度再大也没用 */
    var chain = [
      { op: 'mul', dst: 't1', src: ['a', 'x'], label: 't1 = a * x' },
      { op: 'mul', dst: 't2', src: ['t1', 'x'], label: 't2 = t1 * x' },
      { op: 'mul', dst: 't3', src: ['t2', 'x'], label: 't3 = t2 * x' },
      { op: 'mul', dst: 't4', src: ['t3', 'x'], label: 't4 = t3 * x' }
    ];

    /* 独立：同样 4 条乘法，但互不依赖 */
    var parallel = [
      { op: 'mul', dst: 't1', src: ['a', 'x'], label: 't1 = a * x' },
      { op: 'mul', dst: 't2', src: ['b', 'x'], label: 't2 = b * x' },
      { op: 'mul', dst: 't3', src: ['c', 'x'], label: 't3 = c * x' },
      { op: 'mul', dst: 't4', src: ['d', 'x'], label: 't4 = d * x' }
    ];

    return {
      chain: listSchedule(chain, { width: 4 }),
      parallel: listSchedule(parallel, { width: 4 })
    };
  }

  /* ============================================================
     五、优化遍
     ============================================================ */

  /**
   * 常量折叠：把所有操作数都是常量的运算直接算出来。
   */
  function constantFold(instrs) {
    var constVal = {};
    var out = [];
    var folded = [];

    instrs.forEach(function (ins) {
      /* 常量定义 */
      if (ins.op === 'const') {
        constVal[ins.dst] = ins.value;
        out.push(ins);
        return;
      }

      /* 所有源都是常量 → 折叠 */
      var allConst = ins.src && ins.src.length &&
        ins.src.every(function (s) { return constVal[s] !== undefined; });

      if (allConst && ['add', 'sub', 'mul', 'div'].indexOf(ins.op) >= 0) {
        var a = constVal[ins.src[0]];
        var b = constVal[ins.src[1]];
        var v;
        if (ins.op === 'add') v = a + b;
        else if (ins.op === 'sub') v = a - b;
        else if (ins.op === 'mul') v = a * b;
        else v = b === 0 ? 0 : Math.floor(a / b);

        constVal[ins.dst] = v;
        folded.push({ from: ins, to: { op: 'const', dst: ins.dst, value: v } });
        out.push({ op: 'const', dst: ins.dst, value: v, label: ins.dst + ' = ' + v });
        return;
      }

      out.push(ins);
    });

    return { instrs: out, folded: folded, count: folded.length };
  }

  /**
   * 死代码消除：一个定义如果从来没被读过、也不影响输出，就删掉。
   *
   * 用「活跃变量分析」的逆向思路：从输出指令开始，反向标记所有被读到的定义。
   */
  function deadCodeEliminate(instrs, outputs) {
    outputs = outputs || [];
    var live = {};
    outputs.forEach(function (v) { live[v] = true; });

    var keep = new Array(instrs.length).fill(false);
    var removed = [];

    /* 反向扫 */
    for (var i = instrs.length - 1; i >= 0; i--) {
      var ins = instrs[i];
      var isLive = false;

      /* 副作用指令（store / br / 有输出的）必须保留 */
      if (ins.op === 'store' || ins.op === 'br' || ins.op === 'ret') {
        isLive = true;
      }
      /* 目标变量活跃 → 保留 */
      if (ins.dst && live[ins.dst]) isLive = true;

      if (isLive) {
        keep[i] = true;
        /* 它的源变成活跃 */
        (ins.src || []).forEach(function (s) { live[s] = true; });
      } else {
        removed.push(ins);
      }
    }

    var out = instrs.filter(function (_, idx) { return keep[idx]; });

    return { instrs: out, removed: removed, count: removed.length };
  }

  /**
   * 循环不变量外提（LICM）。
   *
   * 如果一条指令在循环里，但它的所有源都在循环外定义（或都是常量），
   * 那它每次迭代算出来的值都一样 —— 提到循环外算一次就够了。
   *
   * 简化模型：给每条指令标 inLoop，源在循环外的都可以提。
   */
  function loopInvariantHoist(instrs, loopBody, outputs) {
    var definedInLoop = {};
    loopBody.forEach(function (idx) {
      if (instrs[idx] && instrs[idx].dst) definedInLoop[instrs[idx].dst] = true;
    });

    /* 迭代直到不动点：提出去一条后，依赖它的也可能变成不变量 */
    var hoisted = [];
    var changed = true;
    var guard = 0;
    var loopSet = {};
    loopBody.forEach(function (i) { loopSet[i] = true; });

    while (changed && guard++ < 50) {
      changed = false;
      loopBody.forEach(function (idx) {
        var ins = instrs[idx];
        if (!ins || ins._hoisted) return;
        if (!ins.src || !ins.src.length) return;
        if (ins.op === 'store' || ins.op === 'br' || ins.op === 'ret') return;

        /* 所有源都不在循环里定义 */
        var allOutside = ins.src.every(function (s) {
          return !definedInLoop[s];
        });

        if (allOutside) {
          ins._hoisted = true;
          hoisted.push(idx);
          /* 提出去之后，它定义的变量就不算「循环内定义」了 */
          if (ins.dst) delete definedInLoop[ins.dst];
          changed = true;
        }
      });
    }

    hoisted.sort(function (a, b) { return a - b; });

    /* 重建顺序：被提的指令移到循环前 */
    var out = [];
    var hoistedSet = {};
    hoisted.forEach(function (i) { hoistedSet[i] = true; });

    hoisted.forEach(function (i) { out.push(instrs[i]); });
    instrs.forEach(function (ins, i) {
      if (!hoistedSet[i]) out.push(ins);
    });

    return {
      instrs: out,
      hoisted: hoisted.map(function (i) { return instrs[i]; }),
      count: hoisted.length
    };
  }

  /* ============================================================
     六、预设
     ============================================================ */

  /** SSA 演示用的 CFG：一个 if-else 汇合 */
  var CFG_DIAMOND = [
    {
      id: 'entry', succ: ['then', 'else'],
      instrs: [{ op: 'const', dst: 'x', value: 1 }]
    },
    {
      id: 'then', succ: ['join'],
      instrs: [{ op: 'add', dst: 'x', src: ['x', 'one'] }]
    },
    {
      id: 'else', succ: ['join'],
      instrs: [{ op: 'mul', dst: 'x', src: ['x', 'two'] }]
    },
    {
      id: 'join', succ: [],
      instrs: [{ op: 'ret', src: ['x'] }]
    }
  ];

  /** 更复杂的 CFG：带循环，能看到多层 phi */
  var CFG_LOOP = [
    {
      id: 'entry', succ: ['loop'],
      instrs: [{ op: 'const', dst: 'i', value: 0 }]
    },
    {
      id: 'loop', succ: ['body', 'exit'],
      instrs: [{ op: 'br', src: ['i'] }]
    },
    {
      id: 'body', succ: ['loop'],
      instrs: [{ op: 'add', dst: 'i', src: ['i', 'one'] }]
    },
    {
      id: 'exit', succ: [],
      instrs: [{ op: 'ret', src: ['i'] }]
    }
  ];

  var CFGS = [
    { id: 'diamond', name: 'if-else 汇合', blocks: CFG_DIAMOND },
    { id: 'loop', name: '循环（回边）', blocks: CFG_LOOP }
  ];

  /* ============================================================
     七、导出
     ============================================================ */

  global.CompilerAlgorithms = {
    LATENCY: LATENCY,
    CFGS: CFGS,
    CFG_DIAMOND: CFG_DIAMOND,
    CFG_LOOP: CFG_LOOP,

    createCFG: createCFG,
    computeDominators: computeDominators,
    dominanceFrontier: dominanceFrontier,
    buildSSA: buildSSA,

    buildDependencyGraph: buildDependencyGraph,
    listSchedule: listSchedule,
    dependencyDemos: dependencyDemos,

    constantFold: constantFold,
    deadCodeEliminate: deadCodeEliminate,
    loopInvariantHoist: loopInvariantHoist
  };

})(typeof window !== 'undefined' ? window : globalThis);

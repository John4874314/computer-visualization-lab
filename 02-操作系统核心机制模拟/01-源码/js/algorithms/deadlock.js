/**
 * 操作系统核心机制模拟 —— 死锁与银行家算法引擎
 * ============================================================
 * 包含：
 *
 * 一、银行家算法（Banker's Algorithm）
 *     核心是「安全性检查」：不断寻找 Need[i] ≤ Work 的进程，
 *     让它执行完并归还资源，若最终所有进程都能完成则系统处于安全状态，
 *     此时记录下的进程顺序就是一条「安全序列」。
 *     每一步都产出帧，供页面做逐步推导动画。
 *
 * 二、资源分配图环路检测
 *     对「每个资源仅一个实例」的情形，系统中存在环 ⇔ 存在死锁。
 *     用 DFS 在混合图上找环。
 *
 * 三、资源请求试探
 *     按银行家算法规范处理进程的 Request：
 *       Request ≤ Need 且 Request ≤ Available 才继续，
 *       然后「试探性分配 → 安全性检查 → 安全则确认，否则回滚」。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、银行家算法
     ============================================================ */

  function clone2d(m) { return m.map(function (r) { return r.slice(); }); }

  /** 由 Max 与 Allocation 推出 Need 矩阵 */
  function calcNeed(max, alloc) {
    return max.map(function (row, i) {
      return row.map(function (v, j) { return v - (alloc[i][j] || 0); });
    });
  }

  /** 向量比较：a ≤ b */
  function leq(a, b) {
    for (var i = 0; i < a.length; i++) if (a[i] > b[i]) return false;
    return true;
  }

  /** 向量加 */
  function vadd(a, b) { return a.map(function (v, i) { return v + b[i]; }); }

  /** 向量减 */
  function vsub(a, b) { return a.map(function (v, i) { return v - b[i]; }); }

  /** 校验输入矩阵的合法性 */
  function validate(available, max, alloc) {
    var errs = [];
    if (!max.length) errs.push('进程数量不能为 0');
    if (!available.length) errs.push('资源种类不能为 0');
    max.forEach(function (row, i) {
      if (row.length !== available.length) {
        errs.push('第 ' + (i + 1) + ' 个进程的 Max 向量长度与资源种类数不一致');
      }
    });
    alloc.forEach(function (row, i) {
      if (row.length !== available.length) {
        errs.push('第 ' + (i + 1) + ' 个进程的 Allocation 向量长度与资源种类数不一致');
      }
      row.forEach(function (v, j) {
        if (max[i] && v > max[i][j]) {
          errs.push('进程 ' + (i + 1) + ' 对第 ' + (j + 1) + ' 类资源的已分配量超过其最大需求');
        }
      });
    });
    available.forEach(function (v) {
      if (v < 0) errs.push('可用资源量不能为负');
    });
    return errs;
  }

  /**
   * 安全性检查（产生逐步推导帧）
   * @param {number[]} available  可用资源向量
   * @param {number[][]} max      最大需求矩阵
   * @param {number[][]} alloc    已分配矩阵
   * @param {string[]} procNames  进程名
   * @returns generator，逐帧产出推导过程，最终 return 结论
   */
  function* safetyCheck(available, max, alloc, procNames) {
    var n = max.length;
    var need = calcNeed(max, alloc);
    var work = available.slice();
    var finish = new Array(n).fill(false);
    var safeSeq = [];
    var frames = [];

    function pushFrame(step, candidate, note) {
      var f = {
        step: step,
        work: work.slice(),
        need: clone2d(need),
        alloc: clone2d(alloc),
        finish: finish.slice(),
        safeSeq: safeSeq.slice(),
        candidate: candidate === undefined ? null : candidate,
        note: note
      };
      frames.push(f);
      return f;
    }

    var f0 = pushFrame(0, null,
      '初始：Work = Available = [' + work.join(', ') + ']，所有进程均未完成。' +
      '每次从 Need ≤ Work 的进程中挑一个，让它执行完并归还全部资源。');
    yield f0;

    var step = 0;
    var progress = true;

    while (progress) {
      progress = false;
      for (var i = 0; i < n; i++) {
        if (finish[i]) continue;
        if (leq(need[i], work)) {
          /* 找到可执行进程 */
          var name = procNames[i] || ('P' + (i + 1));
          step++;
          var before = work.slice();
          work = vadd(work, alloc[i]);      // 执行完归还资源
          finish[i] = true;
          safeSeq.push(name);
          progress = true;

          var f = pushFrame(step, i,
            '第 ' + step + ' 步：' + name + ' 的 Need = [' + need[i].join(', ') +
            '] ≤ Work = [' + before.join(', ') + ']，可以执行。' +
            '它执行完归还资源后 Work 变为 [' + work.join(', ') + ']。');
          yield f;
          break;   // 每轮只推进一个进程，保证推导过程可见
        }
      }
    }

    var safe = safeSeq.length === n;
    var last = pushFrame(step + 1, null,
      safe
        ? '所有进程均已加入安全序列，系统处于【安全状态】。安全序列：' + safeSeq.join(' → ')
        : '仍有 ' + (n - safeSeq.length) + ' 个进程的 Need 无法被满足，' +
          '当前资源分配会让系统进入【不安全状态】，可能导致死锁，应拒绝这次分配。');
    yield last;

    return {
      safe: safe,
      seq: safeSeq,
      need: need,
      work: work,
      finish: finish,
      frames: frames
    };
  }

  /**
   * 处理资源请求（银行家算法规范流程）
   * @returns {Object} { granted, reason, available, alloc, need, safeInfo }
   */
  function requestResources(available, max, alloc, procNames, pidIndex, request) {
    var need = calcNeed(max, alloc);
    var name = procNames[pidIndex] || ('P' + (pidIndex + 1));

    /* ① Request ≤ Need ？ */
    if (!leq(request, need[pidIndex])) {
      return {
        granted: false, stage: 'need',
        reason: name + ' 的请求 [' + request.join(', ') + '] 超过了它的还需量 Need = [' +
                need[pidIndex].join(', ') + ']，属于非法请求（进程不该申请超过声明的最大需求）。',
        available: available.slice(), alloc: clone2d(alloc), need: clone2d(need)
      };
    }

    /* ② Request ≤ Available ？ */
    if (!leq(request, available)) {
      return {
        granted: false, stage: 'available',
        reason: '当前可用资源 Available = [' + available.join(', ') +
                '] 不足以满足请求 [' + request.join(', ') + ']，' + name + ' 必须等待。',
        available: available.slice(), alloc: clone2d(alloc), need: clone2d(need)
      };
    }

    /* ③ 试探性分配 */
    var tAvail = vsub(available, request);
    var tAlloc = clone2d(alloc);
    tAlloc[pidIndex] = vadd(tAlloc[pidIndex], request);
    var tNeed = calcNeed(max, tAlloc);

    /* ④ 对试探状态做安全性检查 */
    var gen = safetyCheck(tAvail, max, tAlloc, procNames);
    var r = gen.next();
    while (!r.done) r = gen.next();
    var info = r.value;

    if (info.safe) {
      return {
        granted: true, stage: 'ok',
        reason: '试探分配后系统仍处于安全状态，可以满足 ' + name +
                ' 的请求。安全序列：' + info.seq.join(' → '),
        available: tAvail, alloc: tAlloc, need: tNeed, safeInfo: info
      };
    }

    /* ⑤ 不安全 → 回滚 */
    return {
      granted: false, stage: 'unsafe',
      reason: '若满足 ' + name + ' 的请求，系统将进入【不安全状态】' +
              '（剩余资源无法让任何进程完成），存在死锁风险，因此本次请求被拒绝并回滚。',
      available: available.slice(), alloc: clone2d(alloc), need: clone2d(need), safeInfo: info
    };
  }

  /* ============================================================
     二、资源分配图环路检测
     ------------------------------------------------------------
     混合图：进程 → 资源 为请求边，资源 → 进程 为分配边。
     约定「每类资源仅一个实例」，此时图中存在环 ⇔ 存在死锁。
     ============================================================ */

  /**
   * @param {Array} edges [{from:'P1', to:'R1'}, ...]
   * @returns {Object} { hasCycle, path }
   */
  function detectCycle(edges) {
    var adj = {};
    edges.forEach(function (e) {
      if (!adj[e.from]) adj[e.from] = [];
      adj[e.from].push(e.to);
    });

    var WHITE = 0, GRAY = 1, BLACK = 2;
    var color = {};
    var stack = [];
    var cyclePath = null;

    function dfs(node) {
      color[node] = GRAY;
      stack.push(node);
      var outs = adj[node] || [];
      for (var i = 0; i < outs.length; i++) {
        var nxt = outs[i];
        if (color[nxt] === undefined) color[nxt] = WHITE;
        if (color[nxt] === WHITE) {
          if (dfs(nxt)) return true;
        } else if (color[nxt] === GRAY) {
          /* 找到回边：从栈中截取环 */
          var start = stack.indexOf(nxt);
          cyclePath = stack.slice(start).concat([nxt]);
          return true;
        }
      }
      stack.pop();
      color[node] = BLACK;
      return false;
    }

    var nodes = {};
    edges.forEach(function (e) { nodes[e.from] = 1; nodes[e.to] = 1; });
    var keys = Object.keys(nodes).sort();

    for (var i = 0; i < keys.length; i++) {
      if (color[keys[i]] === undefined) color[keys[i]] = WHITE;
      if (color[keys[i]] === WHITE) {
        if (dfs(keys[i])) break;
      }
    }

    return {
      hasCycle: !!cyclePath,
      path: cyclePath || [],
      deadlock: !!cyclePath   // 单实例前提下，环即死锁
    };
  }

  /* ============================================================
     三、内置示例数据
     ============================================================ */

  /** 经典安全状态示例：5 进程 3 类资源 */
  var presetSafe = {
    name: '安全状态示例',
    available: [3, 3, 2],
    procNames: ['P0', 'P1', 'P2', 'P3', 'P4'],
    max: [
      [7, 5, 3],
      [3, 2, 2],
      [9, 0, 2],
      [2, 2, 2],
      [4, 3, 3]
    ],
    alloc: [
      [0, 1, 0],
      [2, 0, 0],
      [3, 0, 2],
      [2, 1, 1],
      [0, 0, 2]
    ]
  };

  /** 不安全状态示例：同样的 Max 与 Allocation，但可用资源更少 */
  var presetUnsafe = {
    name: '不安全状态示例',
    available: [1, 0, 0],
    procNames: ['P0', 'P1', 'P2', 'P3', 'P4'],
    max: [
      [7, 5, 3],
      [3, 2, 2],
      [9, 0, 2],
      [2, 2, 2],
      [4, 3, 3]
    ],
    alloc: [
      [0, 1, 0],
      [2, 0, 0],
      [3, 0, 2],
      [2, 1, 1],
      [0, 0, 2]
    ]
  };

  /** 死锁示例：每类资源仅 1 个实例，P1→R1→P2→R2→P1 构成环 */
  var presetDeadlockEdges = [
    { from: 'P1', to: 'R1' }, { from: 'R1', to: 'P2' },
    { from: 'P2', to: 'R2' }, { from: 'R2', to: 'P1' },
    { from: 'P3', to: 'R3' }
  ];

  global.DeadlockAlgorithms = {
    calcNeed: calcNeed,
    validate: validate,
    safetyCheck: safetyCheck,
    requestResources: requestResources,
    detectCycle: detectCycle,
    presets: { safe: presetSafe, unsafe: presetUnsafe, deadlockEdges: presetDeadlockEdges },
    /* 供测试使用的向量工具 */
    leq: leq, vadd: vadd, vsub: vsub
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 操作系统核心机制模拟 —— CPU 调度算法引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 全部算法用 generator 逐「帧」产出模拟过程，与渲染层彻底解耦：
 *    既能脱离 UI 单独跑测试，也天然支持暂停 / 单步 / 调速 / 多算法对比。
 *
 * 2. 帧的时间语义：第 t 帧描述时间区间 [t-1, t) 的运行情况。
 *    甘特图据此可直接拼接色块，不需要再去推断区间边界。
 *
 * 3. FCFS / SJF / SRTF / RR / 优先级 共用一个通用推进框架，
 *    差异收敛到 policy 的三个钩子：select / shouldPreempt / pushBack。
 *    多级反馈队列（MFQ）队列结构特殊，单独实现。
 *
 * 4. 统一的评价指标：完成时间 CT、周转时间 TAT、等待时间 WT、响应时间 RT，
 *    以及平均值、CPU 利用率、吞吐量、上下文切换次数。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、通用工具
     ============================================================ */

  /** 把外部传入的进程表整理成标准结构（深拷贝，避免污染调用方数据） */
  function normalize(procs) {
    return procs.map(function (p, i) {
      var burst = Math.max(1, Number(p.burst) || 1);
      return {
        id: p.id || ('P' + (i + 1)),
        arrive: Math.max(0, Number(p.arrive) || 0),
        burst: burst,
        priority: Number(p.priority) || 1,
        /* ---- 运行时字段 ---- */
        remaining: burst,   // 剩余需要运行的时间
        start: -1,          // 首次获得 CPU 的时刻（用于算响应时间）
        finish: -1          // 完成时刻
      };
    });
  }

  /** 进程 id 的自然序比较：P2 应排在 P10 前面 */
  function cmpId(a, b) {
    var na = parseInt(String(a.id).replace(/\D/g, ''), 10);
    var nb = parseInt(String(b.id).replace(/\D/g, ''), 10);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
    return String(a.id) < String(b.id) ? -1 : 1;
  }

  /** 构造一帧模拟状态 */
  function makeFrame(procs, t, running, ready, note) {
    return {
      t: t,
      running: running,                                        // 本区间运行的进程 id，空闲为 null
      ready: ready.map(function (p) { return p.id; }),          // 就绪队列快照
      remaining: procs.map(function (p) { return p.remaining; }),// 各进程剩余时间
      finished: procs.filter(function (p) { return p.finish >= 0; })
                     .map(function (p) { return p.id; }),
      note: note
    };
  }

  /** 汇总评价指标 */
  function summarize(procs, timeline, algoName) {
    var n = procs.length;
    var sumTAT = 0, sumWT = 0, sumRT = 0;
    var rows = procs.map(function (p) {
      var tat = p.finish - p.arrive;
      var wt = tat - p.burst;
      var rt = (p.start >= 0 ? p.start : p.finish) - p.arrive;
      sumTAT += tat; sumWT += wt; sumRT += rt;
      return {
        id: p.id, arrive: p.arrive, burst: p.burst, priority: p.priority,
        start: p.start, finish: p.finish,
        tat: tat, wt: wt, rt: rt
      };
    });

    var lastFinish = Math.max.apply(null, procs.map(function (p) { return p.finish; }));
    var firstArrive = Math.min.apply(null, procs.map(function (p) { return p.arrive; }));
    var makespan = lastFinish - firstArrive;
    var busy = procs.reduce(function (s, p) { return s + p.burst; }, 0);

    /* 上下文切换：相邻两个时间区间运行的进程不同，即发生一次切换 */
    var switches = 0;
    for (var i = 1; i < timeline.length; i++) {
      if (timeline[i].running !== timeline[i - 1].running) switches++;
    }

    return {
      algo: algoName,
      rows: rows,
      avgTAT: n ? sumTAT / n : 0,
      avgWT: n ? sumWT / n : 0,
      avgRT: n ? sumRT / n : 0,
      cpuUtil: makespan > 0 ? busy / makespan : 0,
      throughput: makespan > 0 ? n / makespan : 0,
      switches: switches,
      makespan: makespan,
      lastFinish: lastFinish
    };
  }

  /* ============================================================
     二、通用调度推进框架
     ------------------------------------------------------------
     每个时间单位循环执行：
       ① 到达的进程入就绪队列
       ② 判断是否抢占当前进程（若是，把当前进程放回就绪队列）
       ③ 若 CPU 空闲，按策略从就绪队列选出下一个进程
       ④ 若无进程可运行，跳跃到下一个到达时刻（避免产出大量空闲帧）
       ⑤ 运行一个时间单位，推进时间，记录帧
     ============================================================ */

  function* runGeneric(input, policy) {
    var procs = normalize(input);
    var arrivalOrder = procs.slice().sort(function (a, b) {
      return a.arrive - b.arrive || cmpId(a, b);
    });

    var idx = 0;                 // arrivalOrder 中下一个尚未入队的下标
    var t = 0;
    var ready = [];
    var timeline = [];
    var current = null;
    var quantumUsed = 0;
    var Q = policy.quantum || Infinity;

    function allDone() {
      for (var i = 0; i < procs.length; i++) if (procs[i].finish < 0) return false;
      return true;
    }

    function admit(arriveLimit) {
      while (idx < arrivalOrder.length && arrivalOrder[idx].arrive <= arriveLimit) {
        ready.push(arrivalOrder[idx]);
        idx++;
      }
    }

    if (procs.length === 0) return summarize(procs, timeline, policy.name);

    admit(t);   // 处理 t=0 时刻到达的进程

    while (!allDone()) {
      /* ② 抢占判断 */
      if (current && policy.shouldPreempt(current, ready, { t: t, quantumUsed: quantumUsed, quantum: Q })) {
        policy.pushBack(ready, current);
        current = null;
        quantumUsed = 0;
      }

      /* ③ 选进程 */
      if (!current) {
        current = policy.select(ready, { t: t });
        quantumUsed = 0;
      }

      /* ④ 空闲跳跃 */
      if (!current) {
        if (idx >= arrivalOrder.length) break;         // 理论不可达，防御性退出
        var nextArrive = arrivalOrder[idx].arrive;
        for (var tt = t + 1; tt <= nextArrive; tt++) {
          var idleFrame = makeFrame(procs, tt, null, ready, 'CPU 空闲，等待进程到达');
          timeline.push(idleFrame);
          yield idleFrame;
        }
        t = nextArrive;
        admit(t);
        continue;
      }

      /* ⑤ 运行一个时间单位 */
      var ran = current;
      if (ran.start < 0) ran.start = t;
      ran.remaining--;
      quantumUsed++;
      t++;

      var justFinished = false;
      if (ran.remaining === 0) {
        ran.finish = t;
        justFinished = true;
      }

      /* 运行期间新到达的进程入队（本轮循环开头的 admit 只覆盖到上一时刻） */
      admit(t);

      var note = ran.id + ' 运行中，剩余 ' + ran.remaining + ' 个时间单位';
      if (justFinished) note = ran.id + ' 执行完毕，完成时刻 ' + t;

      var f = makeFrame(procs, t, ran.id, ready, note);
      timeline.push(f);
      yield f;

      if (justFinished) {
        current = null;
        quantumUsed = 0;
      }
    }

    return summarize(procs, timeline, policy.name);
  }

  /* ============================================================
     三、各调度策略（即通用框架的三个钩子）
     ============================================================ */

  /** 取就绪队列中「优先级数值最小」的进程（约定数值越小优先级越高） */
  function takeHighestPriority(ready) {
    if (!ready.length) return null;
    var bi = 0;
    for (var i = 1; i < ready.length; i++) {
      if (ready[i].priority < ready[bi].priority ||
          (ready[i].priority === ready[bi].priority && cmpId(ready[i], ready[bi]) < 0)) {
        bi = i;
      }
    }
    return ready.splice(bi, 1)[0];
  }

  /** 取就绪队列中「剩余时间最短」的进程 */
  function takeShortestRemaining(ready) {
    if (!ready.length) return null;
    var bi = 0;
    for (var i = 1; i < ready.length; i++) {
      if (ready[i].remaining < ready[bi].remaining ||
          (ready[i].remaining === ready[bi].remaining && cmpId(ready[i], ready[bi]) < 0)) {
        bi = i;
      }
    }
    return ready.splice(bi, 1)[0];
  }

  /** 取就绪队列中「服务时间（burst）最短」的进程 */
  function takeShortestJob(ready) {
    if (!ready.length) return null;
    var bi = 0;
    for (var i = 1; i < ready.length; i++) {
      if (ready[i].burst < ready[bi].burst ||
          (ready[i].burst === ready[bi].burst && cmpId(ready[i], ready[bi]) < 0)) {
        bi = i;
      }
    }
    return ready.splice(bi, 1)[0];
  }

  var pushToTail = function (ready, p) { ready.push(p); };

  /* ---------- 多级反馈队列结构（单独实现） ---------- */
  function* runMFQ(input, opts) {
    var queues = (opts && opts.queues) || 3;
    var baseQuantum = (opts && opts.quantum) || 1;
    var procs = normalize(input);
    var arrivalOrder = procs.slice().sort(function (a, b) {
      return a.arrive - b.arrive || cmpId(a, b);
    });

    var idx = 0, t = 0;
    var qs = [];
    for (var i = 0; i < queues; i++) qs.push([]);   // qs[0] 优先级最高
    var timeline = [];
    var current = null, currentQ = 0, quantumUsed = 0;

    function allDone() {
      for (var i = 0; i < procs.length; i++) if (procs[i].finish < 0) return false;
      return true;
    }
    function admit(limit) {
      while (idx < arrivalOrder.length && arrivalOrder[idx].arrive <= limit) {
        qs[0].push(arrivalOrder[idx]);   // 新进程一律进入最高优先级队列
        idx++;
      }
    }
    function pickFromQueues() {
      for (var q = 0; q < queues; q++) {
        if (qs[q].length) return { proc: qs[q].shift(), q: q };
      }
      return null;
    }
    /** 第 q 级队列的时间片：逐级加倍，模拟「随着降级获得更长连续执行时间」 */
    function quantumOf(q) { return baseQuantum * Math.pow(2, q); }

    if (procs.length === 0) return summarize(procs, timeline, '多级反馈队列');

    admit(t);

    while (!allDone()) {
      if (!current) {
        var picked = pickFromQueues();
        if (!picked) {
          if (idx >= arrivalOrder.length) break;
          var nextArrive = arrivalOrder[idx].arrive;
          for (var tt = t + 1; tt <= nextArrive; tt++) {
            var idleFrame = makeFrame(procs, tt, null, [].concat.apply([], qs),
              '各级就绪队列全空，CPU 空闲');
            timeline.push(idleFrame); yield idleFrame;
          }
          t = nextArrive;
          admit(t);
          continue;
        }
        current = picked.proc;
        currentQ = picked.q;
        quantumUsed = 0;
      }

      var ran = current;
      if (ran.start < 0) ran.start = t;
      ran.remaining--;
      quantumUsed++;
      t++;

      var finished = false;
      if (ran.remaining === 0) { ran.finish = t; finished = true; }
      admit(t);

      var note, demote = false;
      if (finished) {
        note = ran.id + ' 在第 ' + (currentQ + 1) + ' 级队列执行完毕，完成时刻 ' + t;
      } else if (quantumUsed >= quantumOf(currentQ)) {
        /* 时间片用完仍未完成 → 降入下一级队列队尾（最后一级则留在原地，用 RR 轮转） */
        var target = Math.min(currentQ + 1, queues - 1);
        qs[target].push(ran);
        demote = true;
        note = ran.id + ' 用完第 ' + (currentQ + 1) + ' 级时间片（' + quantumOf(currentQ) +
               '），降入第 ' + (target + 1) + ' 级队列';
      } else {
        note = ran.id + ' 在第 ' + (currentQ + 1) + ' 级队列运行，剩余 ' + ran.remaining;
      }

      var flat = [].concat.apply([], qs);
      var f = makeFrame(procs, t, ran.id, flat, note);
      timeline.push(f);
      yield f;

      if (finished || demote) { current = null; quantumUsed = 0; }
    }

    return summarize(procs, timeline, '多级反馈队列');
  }

  /* ============================================================
     四、算法注册表
     ============================================================ */
  var registry = [
    {
      id: 'fcfs', name: 'FCFS 先来先服务', group: '非抢占',
      desc: '按到达顺序排队，一旦获得 CPU 就一直运行到结束。实现最简单，但对短作业不利。',
      needsQuantum: false, needsPriority: false,
      run: function (procs) {
        return runGeneric(procs, {
          name: 'FCFS 先来先服务',
          quantum: Infinity,
          select: function (ready) { return ready.shift() || null; },
          shouldPreempt: function () { return false; },
          pushBack: pushToTail
        });
      }
    },
    {
      id: 'sjf', name: 'SJF 短作业优先', group: '非抢占',
      desc: '每次选择服务时间最短的作业。可使平均等待时间最小，但长作业可能饿死。',
      needsQuantum: false, needsPriority: false,
      run: function (procs) {
        return runGeneric(procs, {
          name: 'SJF 短作业优先',
          quantum: Infinity,
          select: takeShortestJob,
          shouldPreempt: function () { return false; },
          pushBack: pushToTail
        });
      }
    },
    {
      id: 'srtf', name: 'SRTF 最短剩余时间优先', group: '抢占',
      desc: 'SJF 的抢占版：新进程若剩余时间更短，立即抢占当前进程。平均等待时间理论上最优。',
      needsQuantum: false, needsPriority: false,
      run: function (procs) {
        return runGeneric(procs, {
          name: 'SRTF 最短剩余时间优先',
          quantum: Infinity,
          select: takeShortestRemaining,
          shouldPreempt: function (cur, ready) {
            for (var i = 0; i < ready.length; i++) {
              if (ready[i].remaining < cur.remaining) return true;
            }
            return false;
          },
          pushBack: pushToTail
        });
      }
    },
    {
      id: 'rr', name: 'RR 时间片轮转', group: '抢占',
      desc: '按到达顺序排队，每个进程最多连续运行一个时间片，用完放回队尾。响应快，适合分时系统。',
      needsQuantum: true, needsPriority: false,
      run: function (procs, opts) {
        var q = Math.max(1, (opts && opts.quantum) || 2);
        return runGeneric(procs, {
          name: 'RR 时间片轮转（q=' + q + '）',
          quantum: q,
          select: function (ready) { return ready.shift() || null; },
          shouldPreempt: function (cur, ready, ctx) { return ctx.quantumUsed >= ctx.quantum; },
          pushBack: pushToTail
        });
      }
    },
    {
      id: 'prio-np', name: '优先级（非抢占）', group: '非抢占',
      desc: '总选择优先级最高的就绪进程（数值越小优先级越高），获得 CPU 后不被打断。',
      needsQuantum: false, needsPriority: true,
      run: function (procs) {
        return runGeneric(procs, {
          name: '优先级（非抢占）',
          quantum: Infinity,
          select: takeHighestPriority,
          shouldPreempt: function () { return false; },
          pushBack: pushToTail
        });
      }
    },
    {
      id: 'prio-p', name: '优先级（抢占）', group: '抢占',
      desc: '高优先级进程一到达就立即抢占当前进程。实时性最好，但低优先级进程可能饿死。',
      needsQuantum: false, needsPriority: true,
      run: function (procs) {
        return runGeneric(procs, {
          name: '优先级（抢占）',
          quantum: Infinity,
          select: takeHighestPriority,
          shouldPreempt: function (cur, ready) {
            for (var i = 0; i < ready.length; i++) {
              if (ready[i].priority < cur.priority) return true;
            }
            return false;
          },
          pushBack: pushToTail
        });
      }
    },
    {
      id: 'mfq', name: '多级反馈队列', group: '抢占',
      desc: '设置多级队列，新进程进入最高级；用完时间片未完成则降级，时间片逐级加倍。兼顾短作业响应与大作业吞吐。',
      needsQuantum: true, needsPriority: false,
      run: function (procs, opts) {
        return runMFQ(procs, { queues: (opts && opts.queues) || 3, quantum: (opts && opts.quantum) || 1 });
      }
    }
  ];

  /* ============================================================
     五、对外接口
     ============================================================ */

  /** 跑完某个算法，返回 { frames, result } */
  function simulateAll(procs, algoId, opts) {
    var meta = null;
    for (var i = 0; i < registry.length; i++) if (registry[i].id === algoId) meta = registry[i];
    if (!meta) throw new Error('未知调度算法: ' + algoId);

    var gen = meta.run(procs, opts || {});
    var frames = [];
    var r = gen.next();
    while (!r.done) {
      frames.push(r.value);
      r = gen.next();
    }
    return { frames: frames, result: r.value, meta: meta };
  }

  /** 由帧序列还原甘特图色块：[{ pid, start, end }] */
  function buildGantt(frames) {
    var blocks = [];
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (f.running === null) continue;
      var last = blocks[blocks.length - 1];
      if (last && last.pid === f.running && last.end === f.t - 1) {
        last.end = f.t;
      } else {
        blocks.push({ pid: f.running, start: f.t - 1, end: f.t });
      }
    }
    return blocks;
  }

  global.ScheduleAlgorithms = {
    registry: registry,
    simulateAll: simulateAll,
    buildGantt: buildGantt,
    normalize: normalize,
    summarize: summarize
  };

})(typeof window !== 'undefined' ? window : globalThis);

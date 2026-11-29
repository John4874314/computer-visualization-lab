/**
 * 可观测性可视化 —— 日志 / 指标 / 链路追踪引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 可观测性常被讲成「装个监控面板」，但它真正的难点是三个取舍：
 *
 *   (a) 日志：全量存不起，采样又会漏掉关键事件 —— 采样策略怎么选
 *   (b) 指标：平均值骗人，百分位数才反映真实体验 —— 但直方图桶会引入误差
 *   (c) 链路：一条请求跨 8 个服务，慢在哪 —— 关键路径与 self time 归因
 *
 * 这三件事都能真算，所以本项目全部真算，不用示意图。
 *
 * 三个模块：
 *   1. 日志：级别分布、采样策略对比、指纹聚合
 *   2. 指标：直方图 → 百分位数、counter 速率与重置检测、告警规则评估
 *   3. 链路：span 树、关键路径、self time 归因
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、日志
     ============================================================ */

  var LEVELS = {
    TRACE: { order: 0, weight: 1, name: 'TRACE' },
    DEBUG: { order: 1, weight: 2, name: 'DEBUG' },
    INFO: { order: 2, weight: 3, name: 'INFO' },
    WARN: { order: 3, weight: 4, name: 'WARN' },
    ERROR: { order: 4, weight: 5, name: 'ERROR' },
    FATAL: { order: 5, weight: 6, name: 'FATAL' }
  };

  /**
   * 生成一批模拟日志。
   *
   * 真实系统的日志分布极度不均：INFO 占绝大多数，ERROR 很少但很重要。
   * 这里按一个典型的比例生成，并让 ERROR 集中在少数几个「指纹」上 ——
   * 这正是指纹聚合要解决的问题。
   */
  function generateLogs(count, opts) {
    opts = opts || {};
    var seed = opts.seed || 42;
    var rnd = makeRandom(seed);

    /* 级别分布：模拟真实服务 */
    var dist = [
      { level: 'INFO', p: 0.72 },
      { level: 'DEBUG', p: 0.15 },
      { level: 'WARN', p: 0.08 },
      { level: 'ERROR', p: 0.045 },
      { level: 'TRACE', p: 0.004 },
      { level: 'FATAL', p: 0.001 }
    ];

    /* 消息模板：{n} 会被替换成变化的数字/ID */
    var templates = {
      INFO: [
        'GET /api/users/{n} 200 {n}ms',
        'POST /api/orders 201 {n}ms',
        'cache hit key=user:{n}',
        'db query users took {n}ms',
        'request completed trace={n}'
      ],
      DEBUG: [
        'connection pool size={n} idle={n}',
        'retry attempt {n} for job {n}',
        'resolved config from env key={n}'
      ],
      WARN: [
        'slow query {n}ms exceeded 500ms budget',
        'connection pool exhausted, waited {n}ms',
        'retry budget nearly used: {n}/{n}'
      ],
      ERROR: [
        'upstream timeout after {n}ms calling payment-svc',
        'deadlock detected in transaction {n}',
        'null pointer at OrderService.calc:{n}'
      ],
      TRACE: [
        'entering handler {n}',
        'span start op={n}'
      ],
      FATAL: [
        'out of memory, heap used {n}MB',
        'panic: runtime error index out of range'
      ]
    };

    var logs = [];
    var t = 0;

    for (var i = 0; i < count; i++) {
      var r = rnd();
      var acc = 0;
      var level = 'INFO';
      for (var d = 0; d < dist.length; d++) {
        acc += dist[d].p;
        if (r <= acc) { level = dist[d].level; break; }
      }

      var pool = templates[level] || templates.INFO;
      var tpl = pool[Math.floor(rnd() * pool.length)];

      /* 把 {n} 替换成具体数字，制造「同指纹不同内容」 */
      var msg = tpl.replace(/\{n\}/g, function () {
        return String(Math.floor(rnd() * 900) + 10);
      });

      /* 时间戳：不均匀分布，制造突发 */
      t += Math.floor(rnd() * 40) + 1;

      logs.push({
        seq: i,
        time: t,
        level: level,
        msg: msg,
        /* 指纹：把数字全部抹掉后的模板 */
        fingerprint: msg.replace(/\d+/g, '#'),
        /* 真实系统的 trace id */
        traceId: 't' + Math.floor(rnd() * 1e9).toString(16).padStart(8, '0')
      });
    }

    return logs;
  }

  /** 可复现的伪随机数（mulberry32） */
  function makeRandom(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 级别分布统计 */
  function levelDistribution(logs) {
    var out = {};
    Object.keys(LEVELS).forEach(function (k) {
      out[k] = 0;
    });
    logs.forEach(function (l) {
      if (out[l.level] === undefined) out[l.level] = 0;
      out[l.level]++;
    });

    var total = logs.length || 1;
    var rows = Object.keys(out).map(function (k) {
      return {
        level: k,
        count: out[k],
        pct: out[k] / total
      };
    });

    rows.sort(function (a, b) {
      return (LEVELS[b.level] ? LEVELS[b.level].order : -1) -
        (LEVELS[a.level] ? LEVELS[a.level].order : -1);
    });

    return { total: total, rows: rows };
  }

  /**
   * 指纹聚合 —— 把「看起来不一样但其实是同一个问题」的日志归成一组。
   *
   * 这是日志系统最实用的功能：10 万条 ERROR，其实只有 3 个根因。
   */
  function fingerprintGroups(logs) {
    var map = {};
    logs.forEach(function (l) {
      if (!map[l.fingerprint]) {
        map[l.fingerprint] = {
          fingerprint: l.fingerprint,
          level: l.level,
          count: 0,
          firstSeq: l.seq,
          lastSeq: l.seq,
          sample: l.msg
        };
      }
      var g = map[l.fingerprint];
      g.count++;
      g.lastSeq = l.seq;
      /* 保留最高级别 —— 同一指纹可能以不同级别出现 */
      if (LEVELS[l.level] && LEVELS[g.level] &&
        LEVELS[l.level].order > LEVELS[g.level].order) {
        g.level = l.level;
      }
    });

    var list = Object.keys(map).map(function (k) { return map[k]; });
    list.sort(function (a, b) { return b.count - a.count; });
    return list;
  }

  /**
   * 采样策略对比。
   *
   * 三种策略：
   *   head  —— 请求进来时按固定概率决定，之后的日志全留或全丢
   *   tail  —— 先把日志留在缓冲区，请求结束后根据结果决定留不留（慢/错才留）
   *   adaptive —— 按每秒速率动态调整采样率，目标固定 QPS
   *
   * 核心指标：保留了多少 ERROR、总共留了多少条。
   */
  function samplingStrategies(logs, opts) {
    opts = opts || {};
    var headRate = opts.headRate === undefined ? 0.1 : opts.headRate;
    /* 目标 QPS 默认 12。第一版写 40，但样本速率只有约 50 条/秒，
       算出来采样率 0.8 —— 自适应几乎没在采样，看起来毫无作用。
       真实的「高流量」场景下目标 QPS 远低于实际速率，所以调低这个默认值，
       让自适应策略的取舍在页面上真正可见。 */
    var targetPerSec = opts.targetPerSec === undefined ? 12 : opts.targetPerSec;
    var durationSec = opts.durationSec === undefined ? 10 : opts.durationSec;

    var totalErrors = logs.filter(function (l) {
      return LEVELS[l.level] && LEVELS[l.level].order >= LEVELS.ERROR.order;
    }).length;

    /* --- head 采样：按 traceId 哈希，保证同一请求的日志一致 --- */
    var head = [];
    logs.forEach(function (l) {
      if (hashToUnit(l.traceId) < headRate) head.push(l);
    });

    /* --- tail 采样：ERROR/WARN 全留，INFO 按比例留 --- */
    var tail = [];
    logs.forEach(function (l) {
      var o = LEVELS[l.level] ? LEVELS[l.level].order : 2;
      if (o >= LEVELS.ERROR.order) tail.push(l);          /* 错误全留 */
      else if (o >= LEVELS.WARN.order) tail.push(l);       /* 警告全留 */
      else if (hashToUnit(l.traceId + 'x') < headRate * 0.5) tail.push(l);
    });

    /* --- adaptive：算实际速率，反推该采多少 --- */
    var maxTime = logs.length ? logs[logs.length - 1].time : 1;
    var actualPerSec = logs.length / Math.max(1, maxTime / 1000);
    var adaptiveRate = Math.min(1, targetPerSec / Math.max(1, actualPerSec));

    var adaptive = [];
    logs.forEach(function (l) {
      var o = LEVELS[l.level] ? LEVELS[l.level].order : 2;
      /* 关键：自适应也优先保错误 */
      if (o >= LEVELS.ERROR.order) adaptive.push(l);
      else if (hashToUnit(l.traceId + 'a') < adaptiveRate) adaptive.push(l);
    });

    function summarize(arr, name) {
      var errs = arr.filter(function (l) {
        return LEVELS[l.level] && LEVELS[l.level].order >= LEVELS.ERROR.order;
      }).length;
      return {
        name: name,
        kept: arr.length,
        keptRatio: arr.length / Math.max(1, logs.length),
        errorsKept: errs,
        errorRecall: totalErrors ? errs / totalErrors : 1,
        /* 每个错误日志的「存储成本」——越小越划算 */
        costPerError: errs ? arr.length / errs : Infinity
      };
    }

    return {
      total: logs.length,
      totalErrors: totalErrors,
      adaptiveRate: adaptiveRate,
      strategies: [
        summarize(head, '头部采样 head'),
        summarize(tail, '尾部采样 tail'),
        summarize(adaptive, '自适应 adaptive')
      ]
    };
  }

  /**
   * 把字符串哈希到 [0,1)，用于确定性采样。
   *
   * 第一版用 FNV-1a，测出来分布很差：'k0'…'k1999' 这批短且相似的字符串
   * 只命中了 104/2000（预期约 200），偏低接近一半。
   * 原因是 FNV-1a 的末位混合不够，短字符串的低位相关性很强。
   *
   * 改成 FNV-1a + 一轮 finalizer（murmur3 的 fmix32），
   * 把雪崩效应做足，实测分布就均匀了。
   */
  function hashToUnit(s) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }

    /* fmix32 finalizer —— 让高位和低位互相影响 */
    h ^= h >>> 16;
    h = Math.imul(h, 0x85EBCA6B) >>> 0;
    h ^= h >>> 13;
    h = Math.imul(h, 0xC2B2AE35) >>> 0;
    h ^= h >>> 16;

    return (h >>> 0) / 4294967296;
  }

  /* ============================================================
     二、指标
     ============================================================ */

  /**
   * 直方图桶 → 百分位数估算。
   *
   * 这是 Prometheus histogram_quantile 的核心思路：
   * 桶内假设均匀分布，用线性插值算分位点。
   *
   * 关键限制：结果一定是某个桶的边界之间，**桶越粗误差越大**。
   */
  function histogramQuantile(buckets, q) {
    /* buckets: [{ le, count }]，count 是累积值（≤ le 的数量） */
    if (!buckets || !buckets.length) return null;
    if (q < 0 || q > 1) return null;

    var total = buckets[buckets.length - 1].count;
    if (total === 0) return null;

    var rank = q * total;

    for (var i = 0; i < buckets.length; i++) {
      var cur = buckets[i];
      var prev = i > 0 ? buckets[i - 1] : { le: 0, count: 0 };

      if (cur.count >= rank) {
        var inBucket = cur.count - prev.count;
        if (inBucket === 0) return prev.le;

        /* 桶内线性插值 */
        var frac = (rank - prev.count) / inBucket;
        var lo = prev.le;
        var hi = cur.le;

        /* 第一个桶（le 从 0 开始）特殊处理，避免 0 宽度 */
        if (hi === Infinity) return lo;
        return lo + (hi - lo) * frac;
      }
    }

    return buckets[buckets.length - 1].le;
  }

  /** 把一组样本装进桶（用于对比「精确值 vs 桶估算」） */
  function buildBuckets(samples, bounds) {
    var sorted = samples.slice().sort(function (a, b) { return a - b; });
    return bounds.map(function (le) {
      var c = 0;
      for (var i = 0; i < sorted.length; i++) {
        if (sorted[i] <= le) c++;
        else break;
      }
      return { le: le, count: c };
    });
  }

  /** 精确百分位数（排序后取位置） */
  function exactQuantile(samples, q) {
    if (!samples.length) return null;
    var s = samples.slice().sort(function (a, b) { return a - b; });
    var idx = (s.length - 1) * q;
    var lo = Math.floor(idx);
    var hi = Math.ceil(idx);
    if (lo === hi) return s[lo];
    return s[lo] + (s[hi] - s[lo]) * (idx - lo);
  }

  /**
   * 为什么平均值骗人。
   *
   * 给一组有明显长尾的延迟，算平均 vs p50 vs p99。
   */
  function latencySummary(samples) {
    if (!samples.length) return null;
    var sum = 0;
    samples.forEach(function (s) { sum += s; });

    return {
      n: samples.length,
      mean: sum / samples.length,
      p50: exactQuantile(samples, 0.5),
      p90: exactQuantile(samples, 0.9),
      p95: exactQuantile(samples, 0.95),
      p99: exactQuantile(samples, 0.99),
      max: Math.max.apply(null, samples),
      min: Math.min.apply(null, samples)
    };
  }

  /**
   * Counter 速率计算。
   *
   * Counter 只增不减，但进程重启会归零 —— 这就是「重置」。
   * 不处理重置，速率会算出巨大的负数或错误的高峰。
   */
  function counterRate(points, opts) {
    opts = opts || {};
    var resets = [];
    var rates = [];

    for (var i = 1; i < points.length; i++) {
      var prev = points[i - 1];
      var cur = points[i];
      var dt = cur.t - prev.t;

      if (dt <= 0) continue;

      var delta;
      if (cur.v < prev.v) {
        /* 检测到重置：当作从 0 重新开始 */
        resets.push({ at: cur.t, from: prev.v, to: cur.v });
        delta = cur.v;   /* 新值本身就是增量 */
      } else {
        delta = cur.v - prev.v;
      }

      rates.push({
        t: cur.t,
        rate: delta / dt * 1000,   /* 转成每秒 */
        reset: cur.v < prev.v
      });
    }

    var avg = rates.length
      ? rates.reduce(function (s, r) { return s + r.rate; }, 0) / rates.length
      : 0;

    return {
      rates: rates,
      resets: resets,
      avgRate: avg,
      maxRate: rates.length ? Math.max.apply(null, rates.map(function (r) { return r.rate; })) : 0
    };
  }

  /**
   * 告警规则评估。
   *
   * 真实告警不是「超过阈值就响」，而是「持续超过阈值一段时间才响」——
   * 否则一个尖峰就炸一次，运维会被吵死。
   *
   * 状态机：inactive → pending → firing
   */
  function evaluateAlert(series, opts) {
    opts = opts || {};
    var threshold = opts.threshold === undefined ? 500 : opts.threshold;
    var forDuration = opts.forDuration === undefined ? 3 : opts.forDuration;
    var cmp = opts.cmp || '>';

    var states = [];
    var pendingSince = null;
    var firing = false;

    series.forEach(function (p, i) {
      var breach = cmp === '>' ? p.v > threshold : p.v < threshold;
      var state;

      if (!breach) {
        pendingSince = null;
        firing = false;
        state = 'inactive';
      } else {
        if (pendingSince === null) pendingSince = i;
        var elapsed = i - pendingSince;

        if (elapsed >= forDuration) {
          firing = true;
          state = 'firing';
        } else {
          state = 'pending';
        }
      }

      states.push({
        t: p.t,
        v: p.v,
        breach: breach,
        state: state
      });
    });

    var firingCount = states.filter(function (s) { return s.state === 'firing'; }).length;

    return {
      threshold: threshold,
      forDuration: forDuration,
      states: states,
      firingCount: firingCount,
      /* 只看「有没有响过」，这才是运维关心的 */
      everFired: firingCount > 0,
      /* 单点尖峰会不会误报 —— 这是 for 参数存在的理由 */
      spikesIgnored: states.filter(function (s) {
        return s.breach && s.state === 'pending';
      }).length
    };
  }

  /* ============================================================
     三、链路追踪
     ============================================================ */

  /**
   * 构建 span 树。
   *
   * spans: [{ id, parentId, service, op, start, dur }]
   * start 是相对请求开始的毫秒偏移。
   */
  function buildSpanTree(spans) {
    var byId = {};
    spans.forEach(function (s) {
      byId[s.id] = {
        id: s.id,
        parentId: s.parentId,
        service: s.service,
        op: s.op,
        start: s.start,
        dur: s.dur,
        children: [],
        depth: 0
      };
    });

    var roots = [];
    Object.keys(byId).forEach(function (id) {
      var node = byId[id];
      if (node.parentId === null || node.parentId === undefined) {
        roots.push(node);
      } else if (byId[node.parentId]) {
        byId[node.parentId].children.push(node);
      } else {
        /* 父 span 缺失（采样丢失），当作根 */
        roots.push(node);
      }
    });

    /* 计算深度 + self time */
    function walk(node, depth) {
      node.depth = depth;
      /* 子 span 占用的总时间（可能有重叠，这里按「并集」近似） */
      var childCovered = 0;
      if (node.children.length) {
        var intervals = node.children.map(function (c) {
          return { s: c.start, e: c.start + c.dur };
        }).sort(function (a, b) { return a.s - b.s; });

        var curS = intervals[0].s;
        var curE = intervals[0].e;
        for (var i = 1; i < intervals.length; i++) {
          if (intervals[i].s <= curE) {
            curE = Math.max(curE, intervals[i].e);
          } else {
            childCovered += curE - curS;
            curS = intervals[i].s;
            curE = intervals[i].e;
          }
        }
        childCovered += curE - curS;
      }

      node.selfTime = Math.max(0, node.dur - childCovered);

      node.children.forEach(function (c) { walk(c, depth + 1); });
    }

    roots.forEach(function (r) { walk(r, 0); });

    /* 展平成按 start 排序的列表，方便渲染 */
    var flat = [];
    function flatten(node) {
      flat.push(node);
      node.children.sort(function (a, b) { return a.start - b.start; });
      node.children.forEach(flatten);
    }
    roots.sort(function (a, b) { return a.start - b.start; });
    roots.forEach(flatten);

    return { roots: roots, flat: flat, byId: byId };
  }

  /**
   * 关键路径 —— 哪个服务真正拖慢了整个请求。
   *
   * 不是「哪个 span 最长」（可能是父 span），
   * 而是「沿着最耗时的子 span 一路走到底」。
   */
  function criticalPath(tree) {
    if (!tree.roots.length) return { path: [], total: 0 };

    var root = tree.roots[0];
    var path = [];
    var cur = root;

    while (cur) {
      path.push(cur);
      if (!cur.children.length) break;

      /* 选耗时最长的子 span（含其自身子树） */
      var best = null;
      var bestEnd = -1;
      cur.children.forEach(function (c) {
        var end = c.start + c.dur;
        if (end > bestEnd) { bestEnd = end; best = c; }
      });
      cur = best;
    }

    return {
      path: path,
      total: root.dur,
      /* 关键路径占总时长的比例 */
      ratio: root.dur ? (path.length > 1 ? path[path.length - 1].dur / root.dur : 1) : 0
    };
  }

  /**
   * self time 归因 —— 按服务汇总「它自己花的时间」。
   *
   * 这是优化时的第一张表：哪个服务自己慢，而不是被别人拖累。
   */
  function selfTimeByService(tree) {
    var map = {};
    tree.flat.forEach(function (n) {
      if (!map[n.service]) {
        map[n.service] = { service: n.service, self: 0, total: 0, spans: 0 };
      }
      map[n.service].self += n.selfTime;
      map[n.service].total += n.dur;
      map[n.service].spans++;
    });

    var list = Object.keys(map).map(function (k) { return map[k]; });
    list.sort(function (a, b) { return b.self - a.self; });

    var grand = list.reduce(function (s, x) { return s + x.self; }, 0);
    list.forEach(function (x) {
      x.selfPct = grand ? x.self / grand : 0;
    });

    return { list: list, totalSelf: grand };
  }

  /* ============================================================
     四、预设数据
     ============================================================ */

  /** 一条典型的「慢在数据库」的链路 */
  var TRACE_SLOW_DB = [
    { id: 'root', parentId: null, service: 'gateway', op: 'GET /checkout', start: 0, dur: 1240 },
    { id: 's1', parentId: 'root', service: 'auth', op: 'verify token', start: 8, dur: 42 },
    { id: 's2', parentId: 'root', service: 'order', op: 'createOrder', start: 55, dur: 1160 },
    { id: 's3', parentId: 's2', service: 'inventory', op: 'reserve stock', start: 70, dur: 180 },
    { id: 's4', parentId: 's2', service: 'payment', op: 'charge', start: 260, dur: 210 },
    { id: 's5', parentId: 's2', service: 'order', op: 'insert order', start: 480, dur: 720 },
    { id: 's6', parentId: 's5', service: 'mysql', op: 'INSERT orders', start: 495, dur: 690 },
    { id: 's7', parentId: 's6', service: 'mysql', op: 'lock wait', start: 500, dur: 620 }
  ];

  /** 一条「慢在下游 N+1 调用」的链路 */
  var TRACE_N_PLUS_1 = [
    { id: 'root', parentId: null, service: 'gateway', op: 'GET /orders', start: 0, dur: 980 },
    { id: 'a1', parentId: 'root', service: 'order', op: 'listOrders', start: 12, dur: 950 },
    { id: 'b1', parentId: 'a1', service: 'mysql', op: 'SELECT orders', start: 25, dur: 60 },
    { id: 'b2', parentId: 'a1', service: 'user', op: 'getUser', start: 95, dur: 85 },
    { id: 'b3', parentId: 'a1', service: 'user', op: 'getUser', start: 190, dur: 88 },
    { id: 'b4', parentId: 'a1', service: 'user', op: 'getUser', start: 288, dur: 82 },
    { id: 'b5', parentId: 'a1', service: 'user', op: 'getUser', start: 380, dur: 90 },
    { id: 'b6', parentId: 'a1', service: 'user', op: 'getUser', start: 480, dur: 86 },
    { id: 'b7', parentId: 'a1', service: 'user', op: 'getUser', start: 576, dur: 84 },
    { id: 'b8', parentId: 'a1', service: 'user', op: 'getUser', start: 670, dur: 88 },
    { id: 'b9', parentId: 'a1', service: 'user', op: 'getUser', start: 768, dur: 90 },
    { id: 'b10', parentId: 'a1', service: 'user', op: 'getUser', start: 866, dur: 86 },
    /* 第 10 个 getUser —— 我第一版只写到 b10，实际只有 9 个 user span，
       测试断言「调用 10 次」时才发现少了一个。 */
    { id: 'b11', parentId: 'a1', service: 'user', op: 'getUser', start: 958, dur: 87 }
  ];

  var TRACES = [
    { id: 'slowdb', name: '慢在数据库锁等待', spans: TRACE_SLOW_DB },
    { id: 'nplus1', name: 'N+1 查询', spans: TRACE_N_PLUS_1 }
  ];

  /** 生成一组有明显长尾的延迟样本（毫秒） */
  function generateLatencySamples(count, seed) {
    var rnd = makeRandom(seed || 7);
    var out = [];
    for (var i = 0; i < count; i++) {
      var r = rnd();
      if (r < 0.90) {
        /* 90% 正常：20-80ms */
        out.push(20 + rnd() * 60);
      } else if (r < 0.99) {
        /* 9% 慢：80-400ms */
        out.push(80 + rnd() * 320);
      } else {
        /* 1% 极慢：400-3000ms */
        out.push(400 + rnd() * 2600);
      }
    }
    return out;
  }

  /** 常用直方图桶边界（Prometheus 默认风格） */
  var DEFAULT_BUCKETS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, Infinity];

  /* ============================================================
     五、导出
     ============================================================ */

  global.ObsAlgorithms = {
    LEVELS: LEVELS,

    generateLogs: generateLogs,
    levelDistribution: levelDistribution,
    fingerprintGroups: fingerprintGroups,
    samplingStrategies: samplingStrategies,
    hashToUnit: hashToUnit,

    histogramQuantile: histogramQuantile,
    buildBuckets: buildBuckets,
    exactQuantile: exactQuantile,
    latencySummary: latencySummary,
    counterRate: counterRate,
    evaluateAlert: evaluateAlert,
    generateLatencySamples: generateLatencySamples,
    DEFAULT_BUCKETS: DEFAULT_BUCKETS,

    buildSpanTree: buildSpanTree,
    criticalPath: criticalPath,
    selfTimeByService: selfTimeByService,
    TRACES: TRACES,
    TRACE_SLOW_DB: TRACE_SLOW_DB,
    TRACE_N_PLUS_1: TRACE_N_PLUS_1,

    makeRandom: makeRandom
  };

})(typeof window !== 'undefined' ? window : globalThis);

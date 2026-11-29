/**
 * 缓存层级与性能可视化 —— 缓存模拟引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 这个项目要回答一个问题：
 *   为什么两段「算法复杂度完全一样」的代码，速度能差 10 倍？
 *
 * 答案几乎总是缓存。所以本项目的核心不是画金字塔图，
 * 而是一个**真的缓存模拟器** —— 给定地址序列，算出命中率、
 * 冲突次数、失效次数。所有结论都是跑出来的数字，不是断言。
 *
 * 三个模块：
 *   1. 层级：各级缓存的容量与延迟，用「如果 L1 是一张纸」的尺度感呈现
 *   2. 遍历：行优先 vs 列优先访问同一个矩阵，命中率差多少
 *   3. 冲突：直接映射的冲突失效，以及伪共享（多核互相踢缓存行）
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、缓存层级
     ============================================================ */

  /**
   * 典型 x86-64 桌面/服务器处理器的缓存层级。
   *
   * 延迟用「周期数」而不是纳秒 —— 周期数才是架构相关的真实量，
   * 纳秒取决于主频。换算方式：3 GHz 下 1 周期 ≈ 0.33 ns。
   */
  var HIERARCHY = [
    {
      id: 'reg',
      name: '寄存器',
      size: 64 * 4,
      sizeText: '~256 字节（32 个 64 位寄存器）',
      latency: 0,
      latencyText: '0 周期（直接操作）',
      note: '编译器分配给它。超出部分要溢出到栈'
    },
    {
      id: 'l1',
      name: 'L1 缓存',
      size: 32 * 1024,
      sizeText: '32 KB（每核独占）',
      latency: 4,
      latencyText: '~4 周期',
      note: '8 路组相联，行大小 64 字节'
    },
    {
      id: 'l2',
      name: 'L2 缓存',
      size: 512 * 1024,
      sizeText: '512 KB（每核独占）',
      latency: 12,
      latencyText: '~12 周期',
      note: '8 路组相联，指令与数据统一'
    },
    {
      id: 'l3',
      name: 'L3 缓存',
      size: 16 * 1024 * 1024,
      sizeText: '16 MB（所有核共享）',
      latency: 40,
      latencyText: '~40 周期',
      note: '16 路组相联，按切片分布'
    },
    {
      id: 'dram',
      name: '主存 DRAM',
      size: 16 * 1024 * 1024 * 1024,
      sizeText: '16 GB（典型）',
      latency: 200,
      latencyText: '~200 周期',
      note: '比 L1 慢 50 倍。每一次未命中都要付这个代价'
    }
  ];

  var CACHE_LINE = 64;   /* 字节 */

  /* ============================================================
     二、组相联缓存模拟器
     ============================================================ */

  /**
   * 创建缓存。
   *
   * @param {object} opts
   *   sizeBytes      总容量（字节）
   *   lineBytes      行大小（字节，默认 64）
   *   ways           相联度（1 = 直接映射，size/line = 全相联）
   */
  function createCache(opts) {
    opts = opts || {};
    var sizeBytes = opts.sizeBytes || 32768;
    var lineBytes = opts.lineBytes || CACHE_LINE;
    var ways = opts.ways || 8;

    /* 组数 = 总容量 / (行大小 × 相联度) */
    var sets = Math.max(1, Math.floor(sizeBytes / (lineBytes * ways)));

    var slotArrays = [];
    for (var i = 0; i < sets; i++) slotArrays.push([]);

    return {
      sizeBytes: sizeBytes,
      lineBytes: lineBytes,
      ways: ways,
      sets: sets,
      /** 每组一个数组，元素 { tag, lastUsed }，按 LRU 排序 */
      group: slotArrays,
      clock: 0,
      hits: 0,
      misses: 0,
      /** 编译期失效（冷启动）与冲突失效分开统计 */
      compulsoryMisses: 0,
      conflictMisses: 0,
      capacityMisses: 0,
      /** 曾经见过的所有 tag，用来区分「冷」与「冲突」 */
      seenTags: {}
    };
  }

  /**
   * 访问一个字节地址。
   *
   * 返回 { hit, setIndex, tag, evicted, missType }
   */
  function cacheAccess(cache, address) {
    cache.clock++;

    var lineIndex = Math.floor(address / cache.lineBytes);
    var setIndex = lineIndex % cache.sets;
    var tag = Math.floor(lineIndex / cache.sets);

    var lineKey = setIndex + ':' + tag;
    var group = cache.group[setIndex];

    /* --- 命中 --- */
    for (var i = 0; i < group.length; i++) {
      if (group[i].tag === tag) {
        group[i].lastUsed = cache.clock;
        cache.hits++;
        return { hit: true, setIndex: setIndex, tag: tag, evicted: null, missType: null };
      }
    }

    /* --- 未命中 --- */
    cache.misses++;

    /* 判断失效类型：见过这个 tag → 是冲突/容量；没见过 → 冷启动 */
    var firstTime = !cache.seenTags[lineKey];
    cache.seenTags[lineKey] = true;

    var missType;
    if (firstTime) {
      missType = 'compulsory';
      cache.compulsoryMisses++;
    } else if (group.length >= cache.ways) {
      /* 组满了还要踢人 —— 说明有更好的位置但被占了，算冲突 */
      missType = 'conflict';
      cache.conflictMisses++;
    } else {
      missType = 'capacity';
      cache.capacityMisses++;
    }

    var evictedTag = null;
    var evictedLine = null;

    if (group.length >= cache.ways) {
      /* 淘汰 lastUsed 最小的（LRU） */
      group.sort(function (a, b) { return a.lastUsed - b.lastUsed; });
      evictedTag = group.shift().tag;
      /* 由 tag 反推行号：lineIndex = tag * sets + setIndex。
         只返回 tag 的话，调用方（页面、测试）得自己换算，容易搞错 ——
         我第一版就在这里把 tag 当成行号了。 */
      evictedLine = evictedTag * cache.sets + setIndex;
    }

    group.push({ tag: tag, lastUsed: cache.clock });

    return {
      hit: false,
      setIndex: setIndex,
      tag: tag,
      /** 被淘汰的 tag（组内编号） */
      evictedTag: evictedTag,
      /** 被淘汰的全局行号 —— 展示用这个更直观 */
      evictedLine: evictedLine,
      /** 兼容旧字段名 */
      evicted: evictedLine,
      missType: missType
    };
  }

  function cacheStats(cache) {
    var total = cache.hits + cache.misses;
    return {
      hits: cache.hits,
      misses: cache.misses,
      total: total,
      hitRate: total ? cache.hits / total : 0,
      compulsory: cache.compulsoryMisses,
      conflict: cache.conflictMisses,
      capacity: cache.capacityMisses,
      /** 平均访问延迟（按层级延迟加权） */
      avgLatency: total
        ? (cache.hits * 4 + cache.misses * 200) / total
        : 0
    };
  }

  /* ============================================================
     三、矩阵遍历顺序
     ============================================================ */

  /**
   * 模拟遍历一个 rows × cols 的 int32 矩阵，按行或按列。
   *
   * C 语言里二维数组按行存储：a[i][j] 的地址是 base + (i*cols + j)*4。
   * 按行遍历 → 地址连续
   * 按列遍历 → 每次跳 cols*4 字节
   *
   * @param {number} rows
   * @param {number} cols
   * @param {string} order 'row' | 'col'
   * @param {object} cacheOpts
   */
  function traverseMatrix(rows, cols, order, cacheOpts) {
    var cache = createCache(cacheOpts);
    var base = cacheOpts && cacheOpts.base ? cacheOpts.base : 0;
    var elemSize = 4;

    if (order === 'row') {
      for (var i = 0; i < rows; i++) {
        for (var j = 0; j < cols; j++) {
          cacheAccess(cache, base + (i * cols + j) * elemSize);
        }
      }
    } else {
      for (var j2 = 0; j2 < cols; j2++) {
        for (var i2 = 0; i2 < rows; i2++) {
          cacheAccess(cache, base + (i2 * cols + j2) * elemSize);
        }
      }
    }

    var st = cacheStats(cache);
    st.order = order;
    st.rows = rows;
    st.cols = cols;
    /* 理论最少需要的行数：矩阵总字节 / 行大小 */
    st.minLines = Math.ceil(rows * cols * elemSize / cache.lineBytes);
    return st;
  }

  /** 对比两种遍历顺序 */
  function compareTraversal(rows, cols, cacheOpts) {
    var row = traverseMatrix(rows, cols, 'row', cacheOpts);
    var col = traverseMatrix(rows, cols, 'col', cacheOpts);

    return {
      row: row,
      col: col,
      /** 列优先比行优先慢多少倍（用平均延迟比） */
      slowdown: row.avgLatency ? col.avgLatency / row.avgLatency : 1,
      hitGap: row.hitRate - col.hitRate
    };
  }

  /* ============================================================
     四、关联度与冲突失效
     ============================================================ */

  /**
   * 冲突失效的经典演示。
   *
   * 构造一组地址，它们全部映射到同一个组 —— 无论缓存多大，
   * 只要相联度不够，就会互相踢。
   *
   * @param {object} opts
   *   sizeBytes     缓存大小
   *   lineBytes     行大小
   *   ways          相联度
   *   pointers      指针个数（每个指向一个 64 字节对齐的结构体）
   *   rounds        往返几轮
   */
  function conflictDemo(opts) {
    opts = opts || {};
    var sizeBytes = opts.sizeBytes || 1024;
    var lineBytes = opts.lineBytes || CACHE_LINE;
    var ways = opts.ways || 1;
    var pointers = opts.pointers || 4;
    var rounds = opts.rounds || 4;

    var cache = createCache({ sizeBytes: sizeBytes, lineBytes: lineBytes, ways: ways });

    /* 关键：让所有指针落在同一组。
       组的数量 = sizeBytes / (lineBytes * ways)
       所以让地址间隔 = sizeBytes / ways 字节，
       也就是每跨一个「组的容量」，组索引就转回来了。 */
    var stride = sizeBytes / ways;

    var addrs = [];
    for (var p = 0; p < pointers; p++) {
      addrs.push(p * stride);
    }

    /* 验证一下：确认它们真的在同一组 */
    var setOf = addrs.map(function (a) {
      return Math.floor(a / lineBytes) % Math.floor(sizeBytes / (lineBytes * ways));
    });

    var trace = [];
    for (var r = 0; r < rounds; r++) {
      for (var i = 0; i < addrs.length; i++) {
        var res = cacheAccess(cache, addrs[i]);
        trace.push({
          round: r,
          ptr: i,
          addr: addrs[i],
          hit: res.hit,
          missType: res.missType
        });
      }
    }

    var st = cacheStats(cache);
    st.stride = stride;
    st.pointers = pointers;
    st.rounds = rounds;
    st.allSameSet = setOf.every(function (s) { return s === setOf[0]; });
    st.setIndex = setOf[0];
    st.trace = trace;
    st.totalSets = Math.floor(sizeBytes / (lineBytes * ways));

    /* 冲突失效占比 */
    st.conflictRatio = st.misses
      ? st.conflict / st.misses
      : 0;

    return st;
  }

  /**
   * 在同样大小的缓存、同样的访问序列下，比较不同相联度。
   */
  function compareAssociativity(opts) {
    opts = opts || {};
    var sizeBytes = opts.sizeBytes || 1024;
    var pointers = opts.pointers || 4;
    var rounds = opts.rounds || 4;

    var wayList = opts.wayList || [1, 2, 4, 8];
    var out = [];

    wayList.forEach(function (w) {
      /* 相联度不能超过指针数 —— 否则一条命中，对比就没意义 */
      if (w > pointers) return;
      var r = conflictDemo({
        sizeBytes: sizeBytes,
        ways: w,
        pointers: pointers,
        rounds: rounds
      });
      r.ways = w;
      out.push(r);
    });

    return out;
  }

  /* ============================================================
     五、伪共享
     ============================================================ */

  /**
   * 伪共享模拟。
   *
   * 场景：两个线程各写自己的计数器，但两个计数器在**同一缓存行**上。
   * 每次写都要把整行抢过来（独占状态），另一个核的副本就被作废。
   *
   * 模型简化：只跟踪「这一行当前归哪个核」，不模拟真实的一致性协议细节，
   * 但「每写一次就失效一次对方副本」这个代价是真实的。
   *
   * @param {object} opts
   *   threads      线程数（2 或 4）
   *   iterations   每线程写多少次
   *   sameLine     true = 所有计数器在同一行；false = 各占一行
   *   lineBytes    行大小
   */
  function falseSharingDemo(opts) {
    opts = opts || {};
    var threads = opts.threads || 2;
    var iterations = opts.iterations || 20;
    var sameLine = opts.sameLine !== false;
    var lineBytes = opts.lineBytes || CACHE_LINE;

    /* 计数器布局：同行为 0 偏移，不同行按 lineBytes 拉开 */
    var counters = [];
    for (var i = 0; i < threads; i++) {
      counters.push({
        id: i,
        addr: sameLine ? i * 4 : i * lineBytes,
        line: sameLine ? 0 : i
      });
    }

    /* 模拟：轮转交替写，像两个核在抢同一行 */
    var owner = {};        /* line -> 当前独占的线程 */
    var invalidations = 0;
    var transfers = 0;
    var steps = [];

    var values = counters.map(function () { return 0; });

    for (var it = 0; it < iterations; it++) {
      for (var t = 0; t < threads; t++) {
        var line = counters[t].line;

        /* 要写就必须独占这一行 */
        if (owner[line] === undefined) {
          /* 第一次，从内存拉进来 */
          owner[line] = t;
          transfers++;
          steps.push({ iter: it, thread: t, line: line, event: 'load', from: null });
        } else if (owner[line] !== t) {
          /* 已经被别的核占了 —— 必须把它踢掉，自己拿过来 */
          invalidations++;
          transfers++;
          steps.push({
            iter: it, thread: t, line: line, event: 'invalidate',
            from: owner[line]
          });
          owner[line] = t;
        }

        values[t]++;
      }
    }

    return {
      threads: threads,
      iterations: iterations,
      sameLine: sameLine,
      lineBytes: lineBytes,
      invalidations: invalidations,
      transfers: transfers,
      /** 总写入次数 */
      writes: threads * iterations,
      /** 每次写平均要传几次缓存行 */
      transfersPerWrite: (threads * iterations) ? transfers / (threads * iterations) : 0,
      steps: steps,
      counters: counters
    };
  }

  /** 对比「同一行」和「各占一行」两条代码 */
  function compareFalseSharing(opts) {
    opts = opts || {};
    var bad = falseSharingDemo({
      threads: opts.threads || 2,
      iterations: opts.iterations || 20,
      sameLine: true
    });
    var good = falseSharingDemo({
      threads: opts.threads || 2,
      iterations: opts.iterations || 20,
      sameLine: false
    });

    return {
      bad: bad,
      good: good,
      /** 伪共享带来的额外开销倍数 */
      ratio: bad.transfers && good.transfers
        ? bad.transfers / good.transfers
        : 1
    };
  }

  /* ============================================================
     六、辅助：地址与行号换算
     ============================================================ */

  /** 把地址拆成 tag / set / offset —— 页面用来画「一次访存拆成三段」 */
  function decomposeAddress(cache, address) {
    var lineIndex = Math.floor(address / cache.lineBytes);
    var setIndex = lineIndex % cache.sets;
    var tag = Math.floor(lineIndex / cache.sets);
    var offset = address % cache.lineBytes;

    return {
      address: address,
      lineIndex: lineIndex,
      tag: tag,
      set: setIndex,
      offset: offset,
      lineBytes: cache.lineBytes,
      sets: cache.sets
    };
  }

  /** 一行能放几个该类型的元素 */
  function elementsPerLine(elemSize) {
    return Math.floor(CACHE_LINE / (elemSize || 4));
  }

  /* ============================================================
     七、导出
     ============================================================ */

  global.CacheAlgorithms = {
    CACHE_LINE: CACHE_LINE,
    HIERARCHY: HIERARCHY,

    createCache: createCache,
    cacheAccess: cacheAccess,
    cacheStats: cacheStats,

    traverseMatrix: traverseMatrix,
    compareTraversal: compareTraversal,

    conflictDemo: conflictDemo,
    compareAssociativity: compareAssociativity,

    falseSharingDemo: falseSharingDemo,
    compareFalseSharing: compareFalseSharing,

    decomposeAddress: decomposeAddress,
    elementsPerLine: elementsPerLine
  };

})(typeof window !== 'undefined' ? window : globalThis);

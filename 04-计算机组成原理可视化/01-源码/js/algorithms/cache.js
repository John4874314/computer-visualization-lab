/**
 * ============================================================================
 * Cache 存储器引擎 —— 三种映射方式 + 三种替换策略 + 3C 缺失分类
 * ============================================================================
 *
 * 一、主存地址怎么切成三段
 * ---------------------------------------------------------------------------
 *   主存按「块」为单位与 Cache 交换。一个字地址 A 被切成：
 *
 *      块号 = ⌊A / 块大小⌋         块内偏移 = A mod 块大小
 *      组号 = 块号 mod 组数         标记   = ⌊块号 / 组数⌋
 *
 *   于是「标记 | 组号 | 块内偏移」三段定位一个 Cache 行。
 *   命中条件：该组内存在某一路的「有效位=1 且标记相等」。
 *
 *   三种映射其实是同一个公式的不同参数：
 *     直接映射    组数 = 总块数，路数 = 1
 *     n 路组相联  组数 = 总块数 / n，路数 = n
 *     全相联      组数 = 1，路数 = 总块数
 *
 * 二、替换策略（只在组内、且该组已满时才需要选一行踢出去）
 * ---------------------------------------------------------------------------
 *     LRU     踢最久没被访问的那一行
 *     FIFO    踢最早进来的那一行
 *     RANDOM  用种子固定的伪随机数选一行（可复现）
 *
 * 三、3C 缺失分类（这是本模块的精华，靠一个「影子全相联缓存」判定）
 * ---------------------------------------------------------------------------
 *   强制缺失 (Compulsory)：这个块**从来没被访问过**，第一次必然缺失。
 *   冲突缺失 (Conflict)  ：同一个块**以前访问过**，而且它现在正躺在影子缓存里
 *                        —— 说明是「相联度不够 / 映射方式不好」把它挤掉了。
 *   容量缺失 (Capacity)  ：既不是第一次访问，影子缓存里也没有
 *                        —— 说明缓存**总容量**装不下这个工作集。
 *
 *   影子缓存 = 一个和主 Cache 同样总块数、但**全相联 + LRU** 的假想缓存。
 *   它代表「同样容量下能拿到的最好结果」，用它把冲突和容量区分开。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var POLICIES = ['LRU', 'FIFO', 'RANDOM'];
  var DEFAULT_MISS_PENALTY = 30;

  /* 线性同余伪随机：种子固定 -> 序列固定 -> 整个模拟可复现 */
  function makeRng(seed) {
    var s = (seed === undefined || seed === null || seed === 0) ? 12345 : (seed >>> 0);
    return function (n) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return (s >>> 8) % n;
    };
  }

  function ilog2(x) {
    var k = 0;
    while ((1 << k) < x) k++;
    return k;
  }

  function validate(cfg) {
    var blocks = cfg.cacheBlocks || 4;
    var blockWords = cfg.blockWords || 1;
    var ways = cfg.ways || 1;
    var errs = [];
    if (blocks < 2) errs.push('总块数至少为 2');
    if (blockWords < 1) errs.push('块大小至少为 1 个字');
    if (ways < 1) errs.push('路数至少为 1');
    if (blocks % ways !== 0) errs.push('总块数必须是路数的整数倍（否则组数不是整数）');
    /* 组数与块大小必须是 2 的幂，地址位域才能整齐切开 */
    var sets = blocks / ways;
    if ((sets & (sets - 1)) !== 0) errs.push('组数必须为 2 的幂（总块数/路数）');
    if ((blockWords & (blockWords - 1)) !== 0) errs.push('块大小必须为 2 的幂');
    return { ok: errs.length === 0, errs: errs };
  }

  function decode(addr, blockWords, sets) {
    var blockNo = Math.floor(addr / blockWords);
    return {
      addr: addr,
      offset: addr % blockWords,
      blockNo: blockNo,
      setIndex: blockNo % sets,
      tag: Math.floor(blockNo / sets)
    };
  }

  /**
   * 主模拟。每访问一个地址产出一帧，一次性跑完返回 { frames, result }。
   *   cfg = {
   *     cacheBlocks : 总块数
   *     blockWords  : 每块多少个字
   *     ways        : 路数（1=直接映射，=总块数=全相联）
   *     policy      : 'LRU' | 'FIFO' | 'RANDOM'
   *     accesses    : [字地址, ...]
   *     seed        : RANDOM 策略的种子
   *     missPenalty : 一次缺失的额外代价（用于算平均访问时间）
   *   }
   */
  function simulate(cfg) {
    cfg = cfg || {};
    var blocks = cfg.cacheBlocks || 4;
    var blockWords = cfg.blockWords || 1;
    var ways = cfg.ways || 1;
    var policy = (POLICIES.indexOf(cfg.policy) >= 0) ? cfg.policy : 'LRU';
    var accesses = (cfg.accesses || []).slice();
    var sets = blocks / ways;
    var penalty = cfg.missPenalty === undefined ? DEFAULT_MISS_PENALTY : cfg.missPenalty;
    var rnd = makeRng(cfg.seed);

    var chk = validate(cfg);
    if (!chk.ok) {
      return {
        frames: [{
          step: 0, addr: null, decoded: null, hit: null, way: null, evicted: null,
          cache: [], shadow: [], stats: null, note: '参数不合法：' + chk.errs.join('；'),
          error: chk.errs
        }],
        result: { ok: false, errs: chk.errs }
      };
    }

    /* Cache 主体：sets × ways 个行；每行 {valid, tag, block, insert, lastUsed} */
    var cache = [];
    for (var s = 0; s < sets; s++) {
      var setWays = [];
      for (var w = 0; w < ways; w++) setWays.push({ valid: false, tag: null, block: null, insert: 0, lastUsed: 0 });
      cache.push(setWays);
    }

    /* 影子全相联 LRU 缓存：代表「同容量下的最好情况」，用来分 3C */
    var shadow = [];          /* [{block, lastUsed}] */
    var seen = {};            /* 块号 -> true，判断「第一次访问」 */

    var clock = 0;
    var hits = 0, misses = 0;
    var cComp = 0, cConf = 0, cCap = 0;
    var frames = [];
    var events = [];

    function cacheSnapshot() {
      return cache.map(function (setWays) {
        return setWays.map(function (ln) {
          return { valid: ln.valid, tag: ln.tag, block: ln.block, insert: ln.insert, lastUsed: ln.lastUsed };
        });
      });
    }
    function shadowSnapshot() {
      return shadow.map(function (e) { return { block: e.block, lastUsed: e.lastUsed }; });
    }
    function statsObj() {
      var n = hits + misses;
      return {
        accesses: n,
        hits: hits,
        misses: misses,
        hitRate: n ? Math.round((hits / n) * 1000) / 1000 : 0,
        compulsory: cComp,
        conflict: cConf,
        capacity: cCap,
        amat: n ? Math.round((1 + (misses / n) * penalty) * 1000) / 1000 : 1,
        missPenalty: penalty
      };
    }

    function makeFrame(step, dec, hit, way, evicted, note) {
      return {
        step: step,
        addr: dec ? dec.addr : null,
        decoded: dec,
        hit: hit,
        way: way,
        evicted: evicted,
        sets: sets,
        ways: ways,
        blockWords: blockWords,
        policy: policy,
        cache: cacheSnapshot(),
        shadow: shadowSnapshot(),
        events: events.slice(),
        stats: statsObj(),
        note: note || ''
      };
    }

    /* 第 0 帧：空缓存 */
    frames.push(makeFrame(0, null, null, null, null,
      '空缓存。共 ' + blocks + ' 块 / 每块 ' + blockWords + ' 字 / ' + ways + ' 路 → '
      + sets + ' 组，替换策略 ' + policy + '（组号 = 块号 mod ' + sets + '，标记 = ⌊块号/' + sets + '⌋）'));

    for (var a = 0; a < accesses.length; a++) {
      clock++;
      var dec = decode(accesses[a], blockWords, sets);
      var setArr = cache[dec.setIndex];
      var hit = false, wayIdx = -1, evicted = null, note = '';

      /* ---- 查表：组内逐路比较标记 ---- */
      for (var w2 = 0; w2 < setArr.length; w2++) {
        if (setArr[w2].valid && setArr[w2].tag === dec.tag) { hit = true; wayIdx = w2; break; }
      }

      /* ---- 影子缓存同步（每次访问都要动，LRU 顺序才准） ---- */
      var hadSeen = !!seen[dec.blockNo];
      var inShadow = false;
      for (var q = 0; q < shadow.length; q++) if (shadow[q].block === dec.blockNo) { inShadow = true; break; }

      var kind = '';
      if (hit) {
        hits++;
        setArr[wayIdx].lastUsed = clock;
        note = '命中：地址 ' + dec.addr + ' → 块 ' + dec.blockNo + '，组 ' + dec.setIndex
             + ' 第 ' + wayIdx + ' 路标记 ' + dec.tag + ' 相符';
        events.push('访问 ' + dec.addr + '：命中（组 ' + dec.setIndex + ' / 第 ' + wayIdx + ' 路）');
      } else {
        misses++;
        /* 先分类，再插入 —— 顺序不能反，否则影子已经被污染了 */
        if (!hadSeen) { kind = '强制'; cComp++; }
        else if (inShadow) { kind = '冲突'; cConf++; }
        else { kind = '容量'; cCap++; }

        /* ---- 找空行；没有空行就按策略替换 ---- */
        var empty = -1;
        for (var w3 = 0; w3 < setArr.length; w3++) if (!setArr[w3].valid) { empty = w3; break; }
        if (empty >= 0) {
          wayIdx = empty;
          note = kind + '缺失：地址 ' + dec.addr + ' → 块 ' + dec.blockNo + '，组 ' + dec.setIndex
               + ' 第 ' + wayIdx + ' 路为空，直接装入';
        } else {
          /* 一组只有 1 路时（直接映射，或全相联只剩 1 块）没有任何选择余地，
             替换策略在这里不起作用 —— 文案要说清楚，不能糊一句「按 LRU 替换」 */
          var victim = 0;
          var how = '';
          if (setArr.length === 1) {
            how = '这组只有 1 路，没有选择余地，只能换掉第 0 路';
          } else if (policy === 'LRU') {
            for (var w4 = 1; w4 < setArr.length; w4++) if (setArr[w4].lastUsed < setArr[victim].lastUsed) victim = w4;
            how = '按 LRU 换掉最久没用过的第 ' + victim + ' 路';
          } else if (policy === 'FIFO') {
            for (var w5 = 1; w5 < setArr.length; w5++) if (setArr[w5].insert < setArr[victim].insert) victim = w5;
            how = '按 FIFO 换掉最早进来的第 ' + victim + ' 路';
          } else {
            victim = rnd(setArr.length);
            how = '随机选中第 ' + victim + ' 路';
          }
          wayIdx = victim;
          evicted = setArr[victim].block;
          note = kind + '缺失：地址 ' + dec.addr + ' → 块 ' + dec.blockNo + '，组 ' + dec.setIndex
               + ' 已满，' + how
               + (evicted === null ? '' : '（踢出块 ' + evicted + '）');
        }
        setArr[wayIdx].valid = true;
        setArr[wayIdx].tag = dec.tag;
        setArr[wayIdx].block = dec.blockNo;
        setArr[wayIdx].insert = clock;
        setArr[wayIdx].lastUsed = clock;
        events.push('访问 ' + dec.addr + '：' + kind + '缺失 → 装入组 ' + dec.setIndex + ' / 第 ' + wayIdx + ' 路'
          + (evicted === null ? '' : '，替换出块 ' + evicted));
      }

      /* ---- 更新影子缓存（全相联 + LRU） ---- */
      seen[dec.blockNo] = true;
      var sIdx = -1;
      for (var q2 = 0; q2 < shadow.length; q2++) if (shadow[q2].block === dec.blockNo) { sIdx = q2; break; }
      if (sIdx >= 0) {
        shadow[sIdx].lastUsed = clock;
      } else {
        if (shadow.length >= blocks) {
          var lru = 0;
          for (var q3 = 1; q3 < shadow.length; q3++) if (shadow[q3].lastUsed < shadow[lru].lastUsed) lru = q3;
          shadow.splice(lru, 1);
        }
        shadow.push({ block: dec.blockNo, lastUsed: clock });
      }

      frames.push(makeFrame(a + 1, dec, hit, wayIdx, evicted, note));
    }

    var finalStats = statsObj();
    return {
      frames: frames,
      result: {
        ok: true,
        blocks: blocks,
        blockWords: blockWords,
        ways: ways,
        sets: sets,
        policy: policy,
        accesses: accesses.length,
        stats: finalStats,
        config: {
          cacheBlocks: blocks, blockWords: blockWords, ways: ways, policy: policy,
          accesses: accesses.slice(), seed: cfg.seed, missPenalty: penalty
        }
      }
    };
  }

  /* ------------------------------------------------------------------
   * 同一个访问序列在多种映射方式下的对比（界面右侧的对比条）
   * ------------------------------------------------------------------ */
  function compare(cfg) {
    var combos = [
      { ways: 1, label: '直接映射' },
      { ways: 2, label: '2 路组相联' },
      { ways: cfg.cacheBlocks || 4, label: '全相联' }
    ];
    var out = [];
    var seenWays = {};
    combos.forEach(function (cb) {
      var w = cb.ways;
      if (seenWays[w] || (cfg.cacheBlocks || 4) % w !== 0) return;
      seenWays[w] = true;
      var r = simulate({
        cacheBlocks: cfg.cacheBlocks, blockWords: cfg.blockWords || 1,
        ways: w, policy: cfg.policy || 'LRU', accesses: cfg.accesses,
        seed: cfg.seed, missPenalty: cfg.missPenalty
      });
      if (r.result.ok) {
        out.push({
          ways: w,
          label: (w === 1 ? '直接映射' : (w === (cfg.cacheBlocks || 4) ? '全相联' : w + ' 路组相联')),
          hitRate: r.result.stats.hitRate,
          hits: r.result.stats.hits,
          misses: r.result.stats.misses,
          compulsory: r.result.stats.compulsory,
          conflict: r.result.stats.conflict,
          capacity: r.result.stats.capacity,
          amat: r.result.stats.amat
        });
      }
    });
    return out;
  }

  /* ------------------------------------------------------------------
   * 预置的访问序列与配置
   * ------------------------------------------------------------------ */
  var PRESETS = {
    conflict: {
      key: 'conflict',
      name: '冲突缺失',
      desc: '4 块直接映射，反复访问块 0 与块 4 —— 块号都对 4 取余得 0，落在同一组里互相抢占，每次访问都缺失。换成 2 路组相联后命中率立刻从 0% 升到 60%。',
      config: { cacheBlocks: 4, blockWords: 1, ways: 1, policy: 'LRU', accesses: [0, 4, 0, 4, 0] }
    },
    twoWay: {
      key: 'twoWay',
      name: '2 路组相联消除冲突',
      desc: '访问序列与上一个完全相同，只把路数改成 2。冲突消失，命中率从 0% 升到 60%。',
      config: { cacheBlocks: 4, blockWords: 1, ways: 2, policy: 'LRU', accesses: [0, 4, 0, 4, 0] }
    },
    spatial: {
      key: 'spatial',
      name: '空间局部性',
      desc: '每块 2 个字，顺序访问 0,1,2,3,4,5 —— 相邻地址落在同一块里，第二次访问就能命中。',
      config: { cacheBlocks: 4, blockWords: 2, ways: 1, policy: 'LRU', accesses: [0, 1, 2, 3, 4, 5] }
    },
    capacityFit: {
      key: 'capacityFit',
      name: '容量刚好够（第二遍全命中）',
      desc: '全相联 4 块，工作集正好 4 块 —— 第一遍 4 次强制缺失，第二遍遍历 4 次全部命中，既无冲突也无容量缺失（总命中率 50%）。',
      config: { cacheBlocks: 4, blockWords: 1, ways: 4, policy: 'LRU', accesses: [0, 1, 2, 3, 0, 1, 2, 3] }
    },
    capacityOver: {
      key: 'capacityOver',
      name: '容量不够（LRU 抖动）',
      desc: '工作集 5 块 > 容量 4 块。LRU 在这种「循环访问」下会完全失效：刚被换出的马上又要用回来，命中率掉到 0。',
      config: { cacheBlocks: 4, blockWords: 1, ways: 4, policy: 'LRU', accesses: [0, 1, 2, 3, 4, 0, 1, 2, 3, 4] }
    },
    loop: {
      key: 'loop',
      name: '循环访问（高命中）',
      desc: '反复访问同一小块数据，缓存一次装下后全部命中 —— 这就是局部性带来的收益。',
      config: { cacheBlocks: 4, blockWords: 1, ways: 1, policy: 'LRU', accesses: [0, 1, 0, 1, 0, 1, 0, 1] }
    },
    fifoVsLru: {
      key: 'fifoVsLru',
      name: 'LRU 与 FIFO 的差别',
      desc: '4 块 2 路组相联，访问 0,2,0,4,0。LRU 记得「块 0 刚用过」而把它留下；FIFO 只看进入顺序，会把还要用的块 0 踢掉。把替换策略切到 FIFO 对比命中率。',
      config: { cacheBlocks: 4, blockWords: 1, ways: 2, policy: 'LRU', accesses: [0, 2, 0, 4, 0] }
    }
  };

  /**
   * 便捷入口：按预设名跑一遍。
   *   opts 里的配置会覆盖预设 config（如 opts.policy = 'FIFO'）。
   * 返回 { frames, result, preset }。
   */
  function run(presetKey, opts) {
    var p = PRESETS[presetKey];
    if (!p) {
      return { frames: [], result: { ok: false, errs: ['未知场景：' + presetKey] }, preset: null };
    }
    opts = opts || {};
    var cfg = Object.assign({}, p.config, opts);
    var out = simulate(cfg);
    out.preset = p;
    return out;
  }

  root.CacheEngine = {
    simulate: simulate,
    run: run,
    compare: compare,
    validate: validate,
    decode: decode,
    PRESETS: PRESETS,
    POLICIES: POLICIES,
    DEFAULT_MISS_PENALTY: DEFAULT_MISS_PENALTY
  };

})(typeof window !== 'undefined' ? window : this);

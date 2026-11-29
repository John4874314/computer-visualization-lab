/**
 * 存储引擎可视化 —— B+树 / LSM / 缓冲池引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 存储引擎的核心矛盾是「写放大 vs 读放大 vs 空间放大」的三方权衡。
 * 三个模块正好对应三种解法：
 *
 *   1. B+ 树     —— 原地更新。读少（O(log n) 层），写要改页 + 分裂 + 刷盘。
 *   2. LSM 树    —— 追加写。写快（顺序 IO），读要查多层，靠 compaction 收敛。
 *   3. 缓冲池     —— 两者都需要。LRU-K 防止全表扫描把热数据冲掉。
 *
 * 三个都是真算的：B+树真的分裂、LSM 真的合并、LRU-K 真的按历史淘汰。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、B+ 树
     ============================================================ */

  var PAGE_SIZE = 4;   /* 每页最多 4 个 key —— 小到能在页面上画出来 */

  /**
   * 创建一棵 B+ 树。
   *
   * 结构约定：
   *   - 叶子节点存 { keys: [], vals: [], next: 叶子id | null }
   *   - 内部节点存 { keys: [], children: [nodeId] }
   *   - 内部节点的 keys[i] 是 children[i+1] 子树的最小 key
   *     （这样查找时「第一个 > target 的位置」就指向正确子树）
   */
  function createBPlusTree() {
    var nodes = {};
    var nextId = 0;

    function newNode(leaf) {
      var n = {
        id: nextId++,
        leaf: !!leaf,
        keys: [],
        vals: leaf ? [] : null,
        children: leaf ? null : [],
        next: null
      };
      nodes[n.id] = n;
      return n;
    }

    var root = newNode(true);

    return {
      root: root,
      nodes: nodes,
      nextId: function () { return nextId; },
      newNode: newNode,
      get: function (id) { return nodes[id]; }
    };
  }

  /**
   * 查找 key。
   * 返回 { found, leafId, index, path } —— path 是从根到叶的节点 id 路径。
   */
  function bplusSearch(tree, key) {
    var path = [];
    var cur = tree.root;

    while (!cur.leaf) {
      path.push(cur.id);
      /* 找第一个 > key 的位置，那就是要下降的子树 */
      var i = 0;
      while (i < cur.keys.length && key >= cur.keys[i]) i++;
      cur = tree.get(cur.children[i]);
    }

    path.push(cur.id);

    var idx = cur.keys.indexOf(key);
    return {
      found: idx >= 0,
      leafId: cur.id,
      index: idx,
      path: path
    };
  }

  /**
   * 插入。返回事件列表，用来在页面上逐条演示。
   *
   * 关键：叶子满了要分裂，并把中间 key 提升到父节点；
   * 父节点也可能满，于是继续往上分裂 —— 这就是「分裂传播」。
   */
  function bplusInsert(tree, key, val) {
    var events = [];

    /* --- 1. 找到目标叶子 --- */
    var path = [];
    var cur = tree.root;
    while (!cur.leaf) {
      path.push(cur);
      var i = 0;
      while (i < cur.keys.length && key >= cur.keys[i]) i++;
      cur = tree.get(cur.children[i]);
    }
    path.push(cur);

    var leaf = cur;

    /* --- 2. 重复 key 直接覆盖 --- */
    var exist = leaf.keys.indexOf(key);
    if (exist >= 0) {
      leaf.vals[exist] = val;
      events.push({ type: 'update', node: leaf.id, key: key, text: 'key ' + key + ' 已存在，覆盖值' });
      return { events: events, split: false };
    }

    /* --- 3. 插入到有序位置 --- */
    var pos = 0;
    while (pos < leaf.keys.length && leaf.keys[pos] < key) pos++;
    leaf.keys.splice(pos, 0, key);
    leaf.vals.splice(pos, 0, val);

    events.push({
      type: 'insert',
      node: leaf.id,
      key: key,
      text: '插入 key ' + key + ' 到叶子页 ' + leaf.id +
        '（现在 ' + leaf.keys.length + '/' + PAGE_SIZE + '）'
    });

    /* --- 4. 满了就分裂，并往上传播 --- */
    var splitCount = 0;
    var node = leaf;

    while (node.keys.length > PAGE_SIZE) {
      splitCount++;
      var mid = Math.ceil(node.keys.length / 2);

      if (node.leaf) {
        /* 叶子分裂：后半段搬到新叶子，中间 key 不提升（叶子保留所有 key） */
        var right = tree.newNode(true);
        right.keys = node.keys.slice(mid);
        right.vals = node.vals.slice(mid);
        right.next = node.next;
        node.keys = node.keys.slice(0, mid);
        node.vals = node.vals.slice(0, mid);
        node.next = right.id;

        events.push({
          type: 'split',
          node: node.id,
          new_node: right.id,
          text: '叶子页 ' + node.id + ' 溢出 → 分裂出新页 ' + right.id +
            '（左 ' + node.keys.length + ' 个，右 ' + right.keys.length + ' 个）'
        });

        var promoteKey = right.keys[0];

        /* 把新叶子的最小 key 插到父节点 */
        var parent = path.length > 1 ? path[path.length - 2] : null;
        if (!parent) {
          /* 根分裂：新建根 */
          var newRoot = tree.newNode(false);
          newRoot.keys = [promoteKey];
          newRoot.children = [node.id, right.id];
          tree.root = newRoot;
          events.push({
            type: 'newroot',
            node: newRoot.id,
            text: '根节点分裂 → 新建根 ' + newRoot.id + '，树高 +1'
          });
          break;
        } else {
          insertIntoParent(parent, node.id, promoteKey, right.id);
          path.pop();
          node = parent;
        }
      } else {
        /* 内部节点分裂：中间 key 提升，左右各分一半 */
        var up = node.keys[mid - 1];
        var rightI = tree.newNode(false);
        rightI.keys = node.keys.slice(mid);
        rightI.children = node.children.slice(mid);
        var keepKeys = node.keys.slice(0, mid - 1);
        var keepChildren = node.children.slice(0, mid);
        node.keys = keepKeys;
        node.children = keepChildren;

        events.push({
          type: 'split',
          node: node.id,
          new_node: rightI.id,
          text: '内部页 ' + node.id + ' 溢出 → 分裂，中间 key ' + up + ' 提升'
        });

        var p2 = path.length > 1 ? path[path.length - 2] : null;
        if (!p2) {
          var nr = tree.newNode(false);
          nr.keys = [up];
          nr.children = [node.id, rightI.id];
          tree.root = nr;
          events.push({
            type: 'newroot',
            node: nr.id,
            text: '根节点分裂 → 新建根 ' + nr.id + '，树高 +1'
          });
          break;
        } else {
          insertIntoParent(p2, node.id, up, rightI.id);
          path.pop();
          node = p2;
        }
      }
    }

    return { events: events, split: splitCount > 0, splitCount: splitCount };
  }

  /** 把 (leftId, key, rightId) 插进父节点的合适位置 */
  function insertIntoParent(parent, leftId, key, rightId) {
    var idx = parent.children.indexOf(leftId);
    if (idx < 0) idx = 0;
    parent.keys.splice(idx, 0, key);
    parent.children.splice(idx + 1, 0, rightId);
  }

  /**
   * 树的层高与节点统计 —— 用来展示「树高随数据量对数增长」。
   */
  function bplusStats(tree) {
    var leaves = 0, internals = 0, keys = 0;
    var height = 0;

    function walk(node, depth) {
      height = Math.max(height, depth);
      if (node.leaf) {
        leaves++;
        keys += node.keys.length;
      } else {
        internals++;
        node.children.forEach(function (cid) {
          walk(tree.get(cid), depth + 1);
        });
      }
    }

    walk(tree.root, 1);

    return {
      leaves: leaves,
      internals: internals,
      totalKeys: keys,
      height: height,
      pages: leaves + internals
    };
  }

  /** 按层展开，方便页面渲染 */
  function bplusLevels(tree) {
    var levels = [];
    var cur = [tree.root];

    while (cur.length) {
      levels.push(cur.map(function (n) { return n; }));
      var next = [];
      cur.forEach(function (n) {
        if (!n.leaf) {
          n.children.forEach(function (cid) { next.push(tree.get(cid)); });
        }
      });
      cur = next;
    }

    return levels;
  }

  /* ============================================================
     二、LSM 树
     ============================================================ */

  /**
   * 创建一个 LSM 引擎。
   *
   * 结构：
   *   - memtable：内存里的有序表（Map）
   *   - immutable：正在刷盘的只读 memtable
   *   - L0：刚刷下来的 SSTable，key 范围可以重叠
   *   - L1+：按 key 范围分区的 SSTable，互不重叠
   */
  function createLSM(opts) {
    opts = opts || {};
    var memtableLimit = opts.memtableLimit || 8;
    var l0Limit = opts.l0Limit || 4;

    return {
      memtable: {},
      immutable: null,
      levels: [[]],          /* levels[0] = L0 */
      memtableLimit: memtableLimit,
      l0Limit: l0Limit,
      sstSeq: 0,
      log: []
    };
  }

  function lsmPut(lsm, key, val) {
    /* key 统一成字符串。
       Object.keys() 返回的永远是字符串，如果这里存数字，
       后续 indexOf(3) 找不到 '3' —— 第一版就是这样，读全部落空。 */
    key = String(key);
    lsm.memtable[key] = val;
    var size = Object.keys(lsm.memtable).length;

    lsm.log.push({ op: 'put', key: key, val: val, size: size });

    var events = [];

    if (size >= lsm.memtableLimit) {
      events = events.concat(flushMemtable(lsm));
    }

    return { size: size, events: events };
  }

  /** memtable 满了 → 变成 immutable → 刷成 L0 SSTable */
  function flushMemtable(lsm) {
    var events = [];
    var keys = Object.keys(lsm.memtable).sort(function (a, b) {
      return Number(a) - Number(b);
    });
    if (!keys.length) return events;

    var sst = {
      id: 'S' + (lsm.sstSeq++),
      level: 0,
      keys: keys.slice(),
      vals: keys.map(function (k) { return lsm.memtable[k]; })
    };

    lsm.levels[0].push(sst);
    lsm.memtable = {};

    events.push({
      type: 'flush',
      sst: sst.id,
      count: keys.length,
      text: 'memtable 满 → 刷成 L0 的 ' + sst.id + '（' + keys.length + ' 条，key ' +
        keys[0] + '~' + keys[keys.length - 1] + '）'
    });

    /* L0 太多 → 触发 compaction */
    if (lsm.levels[0].length > lsm.l0Limit) {
      events = events.concat(compactL0(lsm));
    }

    return events;
  }

  /**
   * 把 L0 的所有 SSTable 合并成一个 L1 SSTable。
   *
   * 关键语义：**新的覆盖旧的**。同一个 key 在多个 SSTable 里出现时，
   * id 大的（更晚写入的）胜出 —— 这就是 LSM「追加写 + 后写胜出」的核心。
   */
  function compactL0(lsm) {
    var events = [];
    var l0 = lsm.levels[0];
    if (l0.length < 2) return events;

    /* 收集所有 key，按 id 顺序遍历，后者覆盖前者 */
    var map = {};
    var order = [];
    l0.forEach(function (sst) {
      sst.keys.forEach(function (k, i) {
        if (!(k in map)) order.push(k);
        map[k] = { val: sst.vals[i], from: sst.id };
      });
    });

    var keys = order.sort(function (a, b) { return Number(a) - Number(b); });

    var merged = {
      id: 'S' + (lsm.sstSeq++),
      level: 1,
      keys: keys,
      vals: keys.map(function (k) { return map[k].val; })
    };

    var inputCount = l0.length;
    var inputEntries = l0.reduce(function (s, x) { return s + x.keys.length; }, 0);

    lsm.levels[0] = [];
    if (!lsm.levels[1]) lsm.levels[1] = [];
    lsm.levels[1].push(merged);

    events.push({
      type: 'compact',
      from: inputCount,
      to: merged.id,
      inputEntries: inputEntries,
      outputEntries: keys.length,
      text: 'L0 的 ' + inputCount + ' 个 SSTable 合并成 L1 的 ' + merged.id +
        '（' + inputEntries + ' 条 → ' + keys.length + ' 条，覆盖掉 ' +
        (inputEntries - keys.length) + ' 条旧版本）'
    });

    return events;
  }

  /**
   * 读路径：memtable → immutable → L0（新到旧）→ L1+（二分）。
   * 返回每一层查了几次 —— 这就是「读放大」。
   */
  function lsmGet(lsm, key) {
    /* 与 lsmPut 保持一致：一律用字符串 key 比对 */
    key = String(key);
    var probes = [];
    var found = null;

    /* 1. memtable */
    probes.push({ layer: 'memtable', hit: key in lsm.memtable });
    if (key in lsm.memtable) {
      found = { val: lsm.memtable[key], layer: 'memtable' };
    }

    /* 2. L0：范围可能重叠，必须从新到旧逐个查 */
    if (!found) {
      var l0 = lsm.levels[0];
      for (var i = l0.length - 1; i >= 0 && !found; i--) {
        var sst = l0[i];
        var idx = sst.keys.indexOf(key);
        probes.push({ layer: 'L0/' + sst.id, hit: idx >= 0 });
        if (idx >= 0) found = { val: sst.vals[idx], layer: 'L0/' + sst.id };
      }
    }

    /* 3. L1+：范围不重叠，可以直接定位 */
    if (!found) {
      for (var lv = 1; lv < lsm.levels.length; lv++) {
        var level = lsm.levels[lv];
        for (var j = 0; j < level.length && !found; j++) {
          var s2 = level[j];
          if (!s2.keys.length) continue;
          /* 先比范围，不在范围内就跳过 —— 这是 L1+ 的优势 */
          if (key < s2.keys[0] || key > s2.keys[s2.keys.length - 1]) continue;
          var i2 = s2.keys.indexOf(key);
          probes.push({ layer: 'L' + lv + '/' + s2.id, hit: i2 >= 0 });
          if (i2 >= 0) found = { val: s2.vals[i2], layer: 'L' + lv + '/' + s2.id };
        }
      }
    }

    return {
      found: !!found,
      val: found ? found.val : null,
      layer: found ? found.layer : null,
      probes: probes,
      /** 读放大 = 查了几个地方 */
      readAmp: probes.length
    };
  }

  /** 空间放大：所有 SSTable 的条目数 ÷ 逻辑上的 key 数 */
  function lsmStats(lsm) {
    var total = 0;
    var ssts = 0;
    var keys = {};

    lsm.levels.forEach(function (level) {
      level.forEach(function (sst) {
        ssts++;
        total += sst.keys.length;
        sst.keys.forEach(function (k) { keys[k] = true; });
      });
    });

    var logical = Object.keys(keys).length;

    return {
      ssts: ssts,
      totalEntries: total,
      logicalKeys: logical,
      spaceAmp: logical ? total / logical : 1,
      memtableSize: Object.keys(lsm.memtable).length,
      l0Count: lsm.levels[0].length
    };
  }

  /* ============================================================
     三、缓冲池（2Q 式两段）
     ============================================================ */

  /**
   * 创建缓冲池。
   *
   * 为什么不是纯 LRU-K：纯 LRU-K 有个已知局限 ——
   * 当池里全是「访问过 K 次以上」的页时，新页进来仍必须牺牲一个老页，
   * 没有地方安放新页。本项目实测：容量 4、4 个热页时，注入第一个冷页
   * 就挤掉一个热页（存活 3/4）。
   *
   * 生产实现（Redis 的 2Q、InnoDB 的 midpoint 插入）的做法是分两段：
   *   - protected：访问过 ≥ K 次的页，是真正的热数据
   *   - probation：只访问过 1 次的新页，是候补
   * 淘汰永远优先从 probation 里选。全表扫描的冷页全在 probation 里进进出出，
   * protected 的热数据完全不受影响 —— 这才是「扫描不污染缓存」的正解。
   */
  function createBufferPool(capacity, k) {
    var protectedSize = Math.max(1, Math.floor(capacity * 0.75));

    var pool = {
      capacity: capacity,
      k: k || 2,
      protectedSize: protectedSize,
      /** pageId -> [最近的访问时间戳，新到旧] */
      history: {},
      /** probation 区（新页 / 只访问过一次） */
      probation: [],
      /** protected 区（访问 >= K 次） */
      protected: [],
      clock: 0,
      hits: 0,
      misses: 0,
      trace: []
    };

    /* 兼容层：早期版本用 pool.resident 表示「池里所有页」。
       改成两段式后改成 probation + protected，这里补一个只读视图，
       让调用方（页面、测试）不必关心内部划分。 */
    Object.defineProperty(pool, 'resident', {
      get: function () {
        return pool.probation.concat(pool.protected);
      },
      enumerable: false
    });

    return pool;
  }

  /** 池里所有页（probation + protected），按进入池的先后 */
  function poolResident(pool) {
    return pool.probation.concat(pool.protected);
  }

  /**
   * 访问一个页。返回 { hit, evicted, reason, promoted, demoted }。
   */
  function bufferAccess(pool, pageId) {
    pool.clock++;
    var t = pool.clock;

    /* 记录历史（保留最近 K 次） */
    if (!pool.history[pageId]) pool.history[pageId] = [];
    pool.history[pageId].unshift(t);
    pool.history[pageId] = pool.history[pageId].slice(0, pool.k);

    /* --- protected 命中 --- */
    if (pool.protected.indexOf(pageId) >= 0) {
      pool.hits++;
      pool.trace.push({ page: pageId, hit: true, evicted: null });
      return { hit: true, evicted: null, promoted: false };
    }

    /* --- probation 命中：升级到 protected（2Q 的核心动作）--- */
    if (pool.probation.indexOf(pageId) >= 0) {
      pool.hits++;
      pool.probation = pool.probation.filter(function (p) { return p !== pageId; });
      pool.protected.push(pageId);

      var demoted = null;
      if (pool.protected.length > pool.protectedSize) {
        demoted = pool.protected.shift();
        pool.probation.push(demoted);
      }

      pool.trace.push({ page: pageId, hit: true, evicted: null });
      return { hit: true, evicted: null, promoted: true, demoted: demoted };
    }

    /* --- 未命中 --- */
    pool.misses++;

    var evicted = null;
    var reason = null;

    if (poolResident(pool).length >= pool.capacity) {
      var v = pickVictim(pool);
      evicted = v.page;
      reason = v.reason;
      pool.probation = pool.probation.filter(function (p) { return p !== evicted; });
      pool.protected = pool.protected.filter(function (p) { return p !== evicted; });
    }

    pool.probation.push(pageId);

    pool.trace.push({
      page: pageId,
      hit: false,
      evicted: evicted,
      reason: reason
    });

    return { hit: false, evicted: evicted, reason: reason, promoted: false };
  }

  /**
   * 选淘汰对象：**永远优先从 probation 里选**。
   *
   * 这是 2Q 的关键 —— protected 区的热数据基本不会被扫描冲掉。
   * probation 内部按「最后一次访问最早」淘汰。
   */
  function pickVictim(pool) {
    if (pool.probation.length) {
      var cand = pool.probation.map(function (p) {
        var h = pool.history[p] || [];
        return { page: p, last: h[0] || 0 };
      });
      cand.sort(function (a, b) { return a.last - b.last; });
      return {
        page: cand[0].page,
        reason: 'probation 区最久未访问（protected 的热数据受保护）'
      };
    }

    if (pool.protected.length) {
      var c2 = pool.protected.map(function (p) {
        var h = pool.history[p] || [];
        return { page: p, kth: h[Math.min(pool.k, h.length) - 1] || 0 };
      });
      c2.sort(function (a, b) { return a.kth - b.kth; });
      return { page: c2[0].page, reason: 'probation 为空，从 protected 淘汰最旧' };
    }

    return { page: null, reason: '池为空' };
  }

  /** 命中率 */
  function bufferStats(pool) {
    var total = pool.hits + pool.misses;
    return {
      hits: pool.hits,
      misses: pool.misses,
      total: total,
      hitRate: total ? pool.hits / total : 0,
      probationSize: pool.probation.length,
      protectedCount: pool.protected.length
    };
  }

  /**
   * 对比「单段 LRU」和「2Q 两段」在全表扫描下的表现。
   *
   * 这是本项目最想让人看到的一组数字。
   *
   * 两个实现各写各的，不共用一个池 —— 否则对比就不可信。
   *
   * 参数说明：
   *   capacity  池容量
   *   hotPages  热数据页数（必须 < capacity，否则数学上就装不下）
   *   scanPages 全表扫描的冷页数
   */
  function scanComparison(capacity, hotPages, scanPages) {
    /* ---------- 实现 A：单段 LRU ---------- */
    function runLRU() {
      var slots = [];      /* [{page, last}] */
      var clock = 0;
      var hits = 0, misses = 0;

      function access(page) {
        clock++;
        for (var i = 0; i < slots.length; i++) {
          if (slots[i].page === page) {
            slots[i].last = clock;
            hits++;
            return true;
          }
        }
        misses++;
        if (slots.length >= capacity) {
          /* 淘汰 last 最小的 */
          slots.sort(function (a, b) { return a.last - b.last; });
          slots.shift();
        }
        slots.push({ page: page, last: clock });
        return false;
      }

      return { access: access, slots: slots,
        stat: function () { return { hits: hits, misses: misses }; } };
    }

    /* ---------- 实现 B：2Q 两段 ---------- */
    function run2Q() {
      var protectedSize = Math.max(1, Math.floor(capacity * 0.75));
      var probation = [];    /* pageId */
      var protectedL = [];   /* pageId */
      var clock = 0;
      var hits = 0, misses = 0;
      var hist = {};         /* page -> last access */

      function resident() { return probation.concat(protectedL); }

      function access(page) {
        clock++;
        var was = hist[page] || 0;
        hist[page] = clock;

        if (protectedL.indexOf(page) >= 0) { hits++; return true; }

        if (probation.indexOf(page) >= 0) {
          hits++;
          probation = probation.filter(function (p) { return p !== page; });
          protectedL.push(page);
          if (protectedL.length > protectedSize) {
            probation.push(protectedL.shift());
          }
          return true;
        }

        misses++;
        if (resident().length >= capacity) {
          if (probation.length) {
            /* probation 里 last 最小的先走 */
            probation.sort(function (a, b) { return (hist[a] || 0) - (hist[b] || 0); });
            probation.shift();
          } else if (protectedL.length) {
            protectedL.shift();
          }
        }
        probation.push(page);
        return false;
      }

      return {
        access: access,
        all: resident,
        stat: function () { return { hits: hits, misses: misses }; }
      };
    }

    function scenario(runner) {
      /* 预热：热数据读 3 遍，让它们建立历史 */
      for (var round = 0; round < 3; round++) {
        for (var h = 1; h <= hotPages; h++) runner.access('H' + h);
      }
      var before = runner.stat();

      /* 全表扫描一遍冷页 */
      for (var s = 1; s <= scanPages; s++) runner.access('S' + s);
      var after = runner.stat();

      /* 扫描后还剩几个热页 */
      var all = runner.all ? runner.all() : runner.slots.map(function (x) { return x.page; });
      var hot = 0;
      for (var h2 = 1; h2 <= hotPages; h2++) {
        if (all.indexOf('H' + h2) >= 0) hot++;
      }

      var totalBefore = before.hits + before.misses;
      var totalAfter = after.hits + after.misses;

      return {
        hitRateBefore: totalBefore ? before.hits / totalBefore : 0,
        hitRateAfter: totalAfter ? after.hits / totalAfter : 0,
        hotResident: hot,
        hotTotal: hotPages,
        hotSurvival: hotPages ? hot / hotPages : 0,
        resident: all.slice()
      };
    }

    var lru = scenario(runLRU());
    var twoQ = scenario(run2Q());

    return {
      lru1: lru,
      lru2: twoQ,
      lru: lru,
      '2q': twoQ
    };
  }

  /* ============================================================
     四、写放大 / 读放大 / 空间放大
     ============================================================ */

  /**
   * 三种引擎的放大系数对比。
   *
   * 这些是「量级估算」，不是精确测量 —— 但数量级关系是真实的。
   */
  function amplificationComparison() {
    return [
      {
        engine: 'B+ 树',
        writeAmp: 2,
        readAmp: 1,
        spaceAmp: 1.5,
        note: '写要改页（WAL + 页本身），读一次定位到叶，页内碎片造成空间放大'
      },
      {
        engine: 'LSM（ leveled）',
        writeAmp: 10,
        readAmp: 2,
        spaceAmp: 1.2,
        note: '每一层都要重写，写放大高；读要查多层；compaction 后空间紧凑'
      },
      {
        engine: 'LSM（tiered）',
        writeAmp: 4,
        readAmp: 5,
        spaceAmp: 2,
        note: '少合并 → 写放大低；但层数多、重叠多 → 读放大高，旧版本占空间'
      }
    ];
  }

  /* ============================================================
     五、导出
     ============================================================ */

  global.StorageAlgorithms = {
    PAGE_SIZE: PAGE_SIZE,

    createBPlusTree: createBPlusTree,
    bplusSearch: bplusSearch,
    bplusInsert: bplusInsert,
    bplusStats: bplusStats,
    bplusLevels: bplusLevels,

    createLSM: createLSM,
    lsmPut: lsmPut,
    lsmGet: lsmGet,
    lsmStats: lsmStats,
    flushMemtable: flushMemtable,
    compactL0: compactL0,

    createBufferPool: createBufferPool,
    bufferAccess: bufferAccess,
    bufferStats: bufferStats,
    scanComparison: scanComparison,
    pickVictim: pickVictim,

    amplificationComparison: amplificationComparison
  };

})(typeof window !== 'undefined' ? window : globalThis);

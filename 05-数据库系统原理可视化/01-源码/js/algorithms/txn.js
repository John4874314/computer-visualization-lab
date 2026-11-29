/**
 * ============================================================================
 * 事务并发控制引擎（数据库系统原理可视化 · 模块三）
 * ============================================================================
 * 三块内容，一块比一块更接近「真实数据库在干什么」：
 *
 *   ① 冲突可串行化：把并发调度画成前趋图，有环就说明这个调度没法等价于任何串行执行
 *   ② 两阶段锁 2PL：锁请求 → 相容性判定 → 阻塞 → 死锁检测 → 挑一个牺牲者回滚
 *   ③ 隔离级别的三种异常：脏读、不可重复读、幻读，以及四种级别各挡住哪几种
 *
 * 【① 可串行化判定的三条规则】
 *   冲突：两个操作来自不同事务、访问同一个数据项、且至少有一个是写（W）。
 *         R 与 R 不冲突 —— 两条只读的操作谁先谁后都一样。
 *   前趋边：冲突的两个操作里，先执行的那个所属事务 → 后执行的那个所属事务。
 *   结论：**前趋图无环 ⟺ 调度冲突可串行化**。无环时，任何一个拓扑序都是与之等价的串行顺序。
 *
 * 【② 两阶段锁】
 *   增长阶段：只能申请锁，不能释放；收缩阶段：只能释放锁，不能再申请。
 *   「锁定点」就是两个阶段的交界 —— 这条纪律保证了产生出来的调度一定是冲突可串行化的。
 *   代价是并发度下降，以及可能死锁：
 *   严格 2PL 把「释放」推迟到事务结束（提交/回滚）**一次性释放**，
 *   从而避免脏读和级联回滚 —— 这也是几乎所有真实数据库默认的做法。
 *
 * 【③ 「隔离级别」这张表其实是一张妥协表】
 *   级别越高，能挡住的异常越多，并发度越低。SQL 标准给的四级是**最低要求**，
 *   实现可以做得更严（MySQL InnoDB 的可重复读就顺手把幻读也挡了）。
 * ============================================================================
 */
(function (root) {
  'use strict';

  /* ==================== 隔离级别 ==================== */

  var LEVELS = [
    { key: 'RU', name: '读未提交', en: 'READ UNCOMMITTED',
      dirty: true, nonRepeatable: true, phantom: true,
      desc: '什么都不挡。能读到别人还没提交的修改 —— 那个修改随时可能被回滚掉。' },
    { key: 'RC', name: '读已提交', en: 'READ COMMITTED',
      dirty: false, nonRepeatable: true, phantom: true,
      desc: '只读已提交的数据，挡住脏读。但同一事务内两次读同一条记录，结果可能不一样。' },
    { key: 'RR', name: '可重复读', en: 'REPEATABLE READ',
      dirty: false, nonRepeatable: false, phantom: true,
      desc: '事务内每次读都走同一个快照，两次读结果一致。SQL 标准允许幻读 —— 但 MySQL InnoDB 用 MVCC 快照读 + 间隙锁把它也挡住了，属于「实现比标准更严」。' },
    { key: 'SER', name: '可串行化', en: 'SERIALIZABLE',
      dirty: false, nonRepeatable: false, phantom: false,
      desc: '三种异常全挡。代价是并发度最低，通常靠加范围锁或冲突时回滚来保证。' }
  ];

  function levelByKey(k) {
    return LEVELS.filter(function (x) { return x.key === k; })[0] || LEVELS[3];
  }

  /* ==================== ① 冲突可串行化 ==================== */

  function isWrite(op) { return op.op === 'W'; }
  function isRead(op) { return op.op === 'R'; }

  /** 两个数据操作是否冲突：不同事务 + 同一数据项 + 至少一个写 */
  function conflictsOf(a, b) {
    if (a.t === b.t) return null;
    if (a.item !== b.item) return null;
    if (!(isRead(a) || isWrite(a)) || !(isRead(b) || isWrite(b))) return null;
    if (isRead(a) && isRead(b)) return null;
    if (isWrite(a) && isWrite(b)) return 'WW';
    if (isWrite(a) && isRead(b)) return 'WR';
    return 'RW';
  }

  /**
   * 由调度构建前趋图。
   * 返回 { nodes, edges, edgeInfo }，其中 edgeInfo 记下每条边是哪两个冲突操作产生的 ——
   * 展示时能把「为什么有这条边」讲清楚，而不是只甩一张图。
   */
  function buildGraph(sched) {
    var nodes = [], seen = {};
    sched.forEach(function (o) {
      if (!seen[o.t]) { seen[o.t] = true; nodes.push(o.t); }
    });
    nodes.sort();

    var edgeMap = {};
    var edgeInfo = [];
    for (var i = 0; i < sched.length; i++) {
      for (var j = i + 1; j < sched.length; j++) {
        var kind = conflictsOf(sched[i], sched[j]);
        if (!kind) continue;
        var from = sched[i].t, to = sched[j].t;
        var key = from + '>' + to;
        edgeMap[key] = (edgeMap[key] || 0) + 1;
        edgeInfo.push({
          from: from, to: to, kind: kind,
          left: sched[i], right: sched[j],
          leftIdx: i, rightIdx: j
        });
      }
    }
    var edges = Object.keys(edgeMap).map(function (k) {
      var p = k.split('>');
      return { from: p[0], to: p[1], count: edgeMap[k] };
    });
    return { nodes: nodes, edges: edges, edgeInfo: edgeInfo };
  }

  /** DFS 找一个环；返回环上的节点序列，找不到返回 null */
  function findCycle(nodes, edges) {
    var adj = {};
    nodes.forEach(function (n) { adj[n] = []; });
    edges.forEach(function (e) { adj[e.from].push(e.to); });

    var state = {};   /* 0 未访问 1 在栈上 2 已完成 */
    nodes.forEach(function (n) { state[n] = 0; });
    var stack = [], found = null;

    function dfs(u) {
      if (found) return;
      state[u] = 1;
      stack.push(u);
      for (var i = 0; i < adj[u].length; i++) {
        var v = adj[u][i];
        if (state[v] === 1) {
          var at = stack.indexOf(v);
          found = stack.slice(at).concat([v]);
          return;
        }
        if (state[v] === 0) dfs(v);
        if (found) return;
      }
      stack.pop();
      state[u] = 2;
    }
    nodes.forEach(function (n) { if (state[n] === 0 && !found) dfs(n); });
    return found;
  }

  /** Kahn 拓扑排序；有环时返回已完成的部分和剩余的环上节点 */
  function topoSort(nodes, edges) {
    var indeg = {}, adj = {};
    nodes.forEach(function (n) { indeg[n] = 0; adj[n] = []; });
    edges.forEach(function (e) { adj[e.from].push(e.to); indeg[e.to]++; });

    var queue = nodes.filter(function (n) { return indeg[n] === 0; }).sort();
    var order = [];
    while (queue.length) {
      var u = queue.shift();
      order.push(u);
      adj[u].forEach(function (v) {
        indeg[v]--;
        if (indeg[v] === 0) { queue.push(v); queue.sort(); }
      });
    }
    return { order: order, remaining: nodes.filter(function (n) { return order.indexOf(n) < 0; }) };
  }

  /* ==================== ② 两阶段锁 ==================== */

  var COMPAT = {
    S: { S: true, X: false },     /* 共享锁与共享锁相容 */
    X: { S: false, X: false }     /* 排它锁与谁都互斥 */
  };

  function lockModeOf(op) {
    if (op.op === 'R') return 'S';
    if (op.op === 'W') return 'X';
    return null;
  }

  /**
   * 锁模拟器。
   * 规则：
   *   · 读要 S 锁、写要 X 锁，申请不到就阻塞（真实数据库里就是「这个事务卡住了」）
   *   · 严格 2PL：所有锁一直攥到事务结束（提交/回滚）才一次性释放
   *   · 阻塞链成环 → 死锁 → 挑一个牺牲者回滚，把它的锁全放掉
   *
   * 【实现上的一个取舍】本模拟器只做**严格 2PL**。基本 2PL 允许「中途释放锁、
   * 释放后不能再申请」，那需要有真实的「锁定点」概念，而本例的算例都不需要它，
   * 加了反而是没人走的死代码。opts.strict 只用来切换说明文案：
   * 严格模式下告诉读者「锁必须攥到事务结束」，这正是它挡住脏读和级联回滚的原因。
   */
  function lockSim(ops, opts) {
    opts = opts || {};
    var strict = opts.strict !== false;
    var frames = [];
    var locks = {};                       /* item → { readers: [], writer: null } */
    var heldBy = {};                      /* txn → [item...] */
    var txns = [];

    /* ---- 每个事务一条操作队列 ----
       不能用一条全局 FIFO 把所有人的操作混在一起推进：那样 T1 的「提交」
       会抢在 T1 自己那个还被锁卡住的操作之前先跑掉，凭空造出
       「一边卡着一边提交」这种真实数据库里根本不会出现的局面。
       事务内部的操作必须按原序执行；一旦队头被卡，整个事务一起停。 */
    var queues = {};
    var order = [];
    ops.forEach(function (o) {
      if (!queues[o.t]) { queues[o.t] = []; order.push(o.t); }
      queues[o.t].push(o);
    });
    var blockedTxn = {};                  /* txn → true：它的队头正卡在锁上 */
    var state = {};                       /* txn → 'active' | 'committed' | 'aborted' */
    var values = opts.values || { A: 100, B: 200, C: 300 };
    var committed = {};
    Object.keys(values).forEach(function (k) { committed[k] = values[k]; });

    function ensure(item) {
      if (!locks[item]) locks[item] = { readers: [], writer: null };
      return locks[item];
    }

    function note(t) {
      /* 去重必须全表查一遍，不能只比最后一个元素：
         事务是交替推进的（T1、T2、T1、T2…），只比最后一个的话
         每一轮都会重新 push 一遍，txns 会变成 ["T1","T2","T1","T2"]，
         于是页面的「事务状态」面板把同一个事务列了两遍。 */
      if (txns.indexOf(t) < 0) txns.push(t);
      if (!heldBy[t]) heldBy[t] = [];
      if (!state[t]) state[t] = 'active';
    }

    function lockSnapshot() {
      var o = {};
      Object.keys(locks).forEach(function (item) {
        var L = locks[item];
        var parts = [];
        if (L.writer) parts.push(L.writer + ':X');
        L.readers.forEach(function (r) { parts.push(r + ':S'); });
        if (parts.length) o[item] = parts.join(' ');
      });
      return o;
    }

    function snap(kind, action, detail, extra) {
      var f = {
        step: frames.length, kind: kind, action: action, detail: detail || '',
        locks: lockSnapshot(),
        held: JSON.parse(JSON.stringify(heldBy)),
        values: JSON.parse(JSON.stringify(committed)),
        state: JSON.parse(JSON.stringify(state)),
        txns: txns.slice()
      };
      if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) f[k] = extra[k];
      frames.push(f);
      return f;
    }

    /* 尝试执行一个操作；返回 'ok' | 'blocked' */
    function tryRun(op) {
      note(op.t);
      if (op.op === 'C' || op.op === 'A') {
        /* 事务结束：释放它持有的全部锁 */
        (heldBy[op.t] || []).forEach(function (item) {
          var L = ensure(item);
          if (L.writer === op.t) L.writer = null;
          L.readers = L.readers.filter(function (r) { return r !== op.t; });
        });
        heldBy[op.t] = [];
        state[op.t] = op.op === 'C' ? 'committed' : 'aborted';
        if (op.op === 'C') {
          /* 提交：把暂存值落实 */
          Object.keys(pending).forEach(function (item) {
            if (pending[item].by === op.t) {
              committed[item] = pending[item].value;
              lastWriter[item] = op.t;
              delete pending[item];
            }
          });
        } else {
          Object.keys(pending).forEach(function (item) {
            if (pending[item].by === op.t) delete pending[item];
          });
        }
        return 'ok';
      }

      var mode = lockModeOf(op);
      var L = ensure(op.item);
      if (mode === 'X') {
        if (L.writer && L.writer !== op.t) return 'blocked';
        var others = L.readers.filter(function (r) { return r !== op.t; });
        if (others.length) return 'blocked';
        L.writer = op.t;
      } else {
        if (L.writer && L.writer !== op.t) return 'blocked';
        if (L.readers.indexOf(op.t) < 0) L.readers.push(op.t);
      }
      if (heldBy[op.t].indexOf(op.item) < 0) heldBy[op.t].push(op.item);

      /* 读写数据 */
      if (op.op === 'R') {
        var src = (op.level && levelByKey(op.level).dirty && pending[op.item])
          ? pending[op.item].value : committed[op.item];
        op._read = src;
      } else {
        pending[op.item] = { value: op.value, by: op.t };
      }
      return 'ok';
    }

    var pending = {};      /* item → { value, by } 未提交的写 */
    var lastWriter = {};

    /** 某个操作真正执行成功之后，记一帧 */
    function opDone(op) {
      var extra = { active: op.t, cursor: op.idx };
      if (op.op === 'R') extra.read = op._read;
      if (op.op === 'W') extra.write = op.value;
      snap(op.op === 'R' ? 'read' : (op.op === 'W' ? 'write' : (op.op === 'C' ? 'commit' : 'abort')),
        op.t + (op.op === 'R' ? ' 读 ' + op.item + ' = ' + op._read
          : op.op === 'W' ? ' 写 ' + op.item + ' = ' + op.value
            : op.op === 'C' ? ' 提交' : ' 回滚'),
        op.op === 'R'
          ? '读到 ' + op.item + ' = ' + op._read +
            (pending[op.item] && pending[op.item].by !== op.t
              ? '（**这是 ' + pending[op.item].by + ' 还没提交的值**）' : '')
          : op.op === 'W'
            ? '先把新值写在事务自己的暂存区里。**提交之前，这个值对别人不可见** —— 这正是锁要解决的问题之一。'
            : op.op === 'C'
              ? '提交：暂存区里的修改正式落库，同时释放 ' + op.t + ' 持有的所有锁。' +
                (strict ? '（严格 2PL 规定锁必须攥到这一步才放）' : '')
              : '回滚：暂存区里的修改全部丢掉，锁也全部释放。',
        extra);
    }

    /* 主循环：外层每跑一圈 = 「推进一批 + 卡死了就解一次死锁」。
       打破死锁后必须回到外层再来一遍 —— 牺牲者回滚掉的只是它自己的操作，
       其它被阻塞的事务这时才有机会继续。
       （一开始只写了单层循环，回滚完就直接返回了，于是「剩下的等待者可以继续」
         这句话只写在文案里，代码里并没有真的继续。） */

    /** 某事务队头的操作；队列空了就返回 null */
    function headOf(k) { return (queues[k] && queues[k].length) ? queues[k][0] : null; }
    /** 还有没有任何事务剩着操作没跑 */
    function hasWork() {
      for (var i = 0; i < order.length; i++) if (queues[order[i]].length) return true;
      return false;
    }
    /** 当前所有「被卡住的队头操作」 */
    function blockedHeads() {
      return order.filter(function (k) { return blockedTxn[k]; }).map(headOf).filter(Boolean);
    }

    var aborted = [];
    var deadlock = null;
    var round = 0;

    while (hasWork() && round++ < 20) {
      /* ---- 内层：一直推进，直到这一轮再没有任何操作能成功 ---- */
      var spin = 0;
      while (spin++ < 500) {
        var progress = false;

        /* ① 先给上一轮卡住的队头一次机会：锁可能刚刚被释放 */
        order.forEach(function (k) {
          if (!blockedTxn[k]) return;
          var head = headOf(k);
          if (!head) { delete blockedTxn[k]; return; }
          if (tryRun(head) === 'ok') {
            queues[k].shift();
            delete blockedTxn[k];
            opDone(head);
            progress = true;
            snap('unblock', k + ' 拿到锁了',
              k + ' 终于等到 ' + head.item + ' 上的锁被释放，这个 ' +
              (head.op === 'R' ? '读' : '写') + '操作得以继续。',
              { active: k, cursor: head.idx });
          }
        });

        /* ② 再让没被卡住的事务各推进一步 */
        order.forEach(function (k) {
          if (blockedTxn[k]) return;
          var head = headOf(k);
          if (!head) return;
          if (tryRun(head) === 'ok') {
            queues[k].shift();
            opDone(head);
            progress = true;
          } else {
            blockedTxn[k] = true;
            snap('block', k + ' 被阻塞',
              k + ' 想对 ' + head.item + ' 加' + (head.op === 'W' ? '排它锁 X' : '共享锁 S') +
              '，但 ' + head.item + ' 已经被 ' +
              [[locks[head.item].writer], locks[head.item].readers].reduce(function (a, x) {
                return a.concat(x.filter(Boolean));
              }, []).join('、') + ' 占着了。锁不相容 → ' + k +
              ' 只能等。注意两点：① **它卡住的只是自己这一个事务，别的事务照跑**；' +
              '② 它的后续操作也被一起挡住 —— 事务内部的操作是有先后顺序的，' +
              '前一个没做完，后面那个不能偷偷先跑。',
              { active: k, cursor: head.idx, blocked: head.item });
          }
        });

        if (!progress) break;      /* 谁都没动 → 卡住了 */
      }

      if (!hasWork()) break;       /* 全都干完了 */

      /* ---- 还有活没干完、但谁也推不动 → 画等待图找环 ---- */
      var blocked = blockedHeads();
      var waitNodes = order.filter(function (k) { return queues[k].length; });
      var waitEdges = [], seenEdge = {};
      blocked.forEach(function (b) {
        var L = locks[b.item] || { readers: [], writer: null };
        var holders = [];
        if (L.writer && L.writer !== b.t) holders.push(L.writer);
        L.readers.forEach(function (r) { if (r !== b.t) holders.push(r); });
        holders.forEach(function (h) {
          var key = b.t + '>' + h;
          if (seenEdge[key]) return;
          seenEdge[key] = true;
          waitEdges.push({ from: b.t, to: h, item: b.item });
        });
      });
      var cyc = findCycle(waitNodes.slice().sort(), waitEdges);
      deadlock = { nodes: waitNodes, edges: waitEdges, cycle: cyc, blocked: blocked.slice() };

      /* 【为什么 cyc 理论上一定非空】
         退出内层的条件是「这一轮没有任何操作能成功」。而此刻**每一个**还没跑完的
         事务都已经被标进 blockedTxn 了 —— 没被标记的那个，它的队头在这一轮里
         必然被试过一次：试成功就是 progress，试失败就当场变成 blocked。
         于是等待图里每个节点都至少有一条出边，而「人人有出边」的有向图必然有环。
         真跑到无环，只可能是锁的相容性表被改坏了。这里直接停住，不进死循环，
         顺便把这件事明说给读者 —— 它是一条例外的自检路径，不是正常流程。 */
      if (!cyc) {
        snap('deadlock', '检测到等待链（无环）',
          '剩下的操作都在等锁，但等待图里没有环 —— 按锁的相容性规则，这不该出现。' +
          '请检查锁相容性表 COMPAT 是否被改坏。',
          { wait: deadlock });
        break;
      }

      snap('deadlock', '检测到死锁',
        '所有还活着的事务都在等锁，等待图里出现了一个环：**' + cyc.join(' → ') + '**。' +
        '环上每个人都攥着别人想要的东西，谁也不肯先松手 —— 这就是死锁。' +
        '数据库必须自己打破它：挑一个「牺牲者」回滚，把它的锁全部释放，让其他人继续走。',
        { wait: deadlock });

      /* ---- 挑牺牲者。这里简单地取环上第一个；真实数据库会挑「回滚代价最小」的 ---- */
      var victim = cyc[0];
      snap('victim', '牺牲者：' + victim,
        '选中 ' + victim + ' 作为牺牲者回滚。真实数据库的选择标准是「回滚代价最小」：' +
        '写完的少、拿的锁少、重算起来便宜的那个。对用户来说，就是这次事务失败了，需要重试。',
        { victim: victim });

      var vLocks = heldBy[victim] || [];
      vLocks.forEach(function (item) {
        var LL = ensure(item);
        if (LL.writer === victim) LL.writer = null;
        LL.readers = LL.readers.filter(function (r) { return r !== victim; });
      });
      heldBy[victim] = [];
      state[victim] = 'aborted';
      aborted.push(victim);

      /* 牺牲者整条事务作废：还没跑的操作、暂存区里没提交的写，全丢。
         （只清「正卡在锁上」的那一个是远远不够的 —— 它队列里剩下的 R/W/C
           也会照常执行，回滚之后它那个 Commit 一跑，事务又变回 committed 了。） */
      var nDropped = queues[victim].length;
      queues[victim] = [];
      delete blockedTxn[victim];
      Object.keys(pending).forEach(function (item) {
        if (pending[item].by === victim) delete pending[item];
      });

      snap('rollback', victim + ' 被回滚',
        victim + ' 的事务被强制回滚：它持有的 ' + vLocks.length +
        ' 个锁全部释放，还没来得及跑的 ' + nDropped + ' 个操作一并作废，' +
        '暂存区里没提交的修改也丢掉了。剩下的等待者可以继续了。',
        { active: victim });
    }

    return {
      frames: frames,
      blocked: blockedHeads(),
      aborted: aborted,
      deadlock: deadlock,
      finalState: state,
      finalValues: committed,
      txns: txns
    };
  }

  /* ==================== ③ 隔离级别的三种异常 ==================== */

  /**
   * 三种异常各跑一遍。关键点在于：**跑的东西完全一样，只有隔离级别在变**，
   * 于是「哪个级别挡住哪件事」就变成一件可观察、可复现的事实，而不是背下来的表格。
   */
  function anomalySim(kind, levelKey) {
    var lv = levelByKey(levelKey);
    var frames = [];
    var occurs = false;
    var note = '';

    function snap(action, detail, extra) {
      var f = { step: frames.length, action: action, detail: detail || '', level: lv.key, kind: kind };
      if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) f[k] = extra[k];
      frames.push(f);
      return f;
    }

    if (kind === 'dirty') {
      var A = 100, uncommitted = 500;
      snap('A = 100（已提交）', '表里现在只有一个值：A = 100。');
      snap('T1：写 A = 500（未提交）',
        'T1 把 A 改成 500，但**还没提交**。这个 500 现在只存在于 T1 的暂存区里，' +
        '一旦 T1 回滚，它就当没发生过。',
        { A: uncommitted, pending: true });
      occurs = lv.dirty;
      snap('T2：读 A',
        occurs
          ? 'T2 读到了 **500** —— 这是 T1 还没提交的值。' +
            (levelKey === 'RU' ? '读未提交级别允许这么做，所以脏读发生了。' : '')
          : 'T2 读到的是 **100**。' + lv.name + ' 不会让 T2 看见别人的暂存区，' +
            '所以 T2 拿到的是最后一个已提交的值。',
        { A: occurs ? uncommitted : A, read: occurs ? uncommitted : A });
      snap('T1：回滚',
        'T1 回滚，500 被丢弃，A 回到 100。' +
        (occurs
          ? ' 于是 T2 手里那个 500 **是一个从未存在过的值** —— 这就是脏读的可怕之处：' +
            '它读到了一个「数据库从来没有承认过」的数据。'
          : ' T2 手里仍然是 100，和数据库完全一致，什么事都没有。'),
        { A: A });
      note = occurs
        ? '脏读发生了：' + lv.name + ' 允许读到未提交的数据。'
        : lv.name + ' 挡住了脏读。';

    } else if (kind === 'nonRepeatable') {
      var v = 100, nv = 300;
      snap('A = 100（已提交）', 'A 的初始值是 100。');
      snap('T1：第 1 次读 A = ' + v, 'T1 开始，先读一次 A。',
        { A: v, reads: [v] });
      snap('T2：写 A = 300 并提交',
        'T2 把 A 改成 300，并且**提交了**。现在 A 的已提交值就是 300。',
        { A: nv });
      occurs = lv.nonRepeatable;
      snap('T1：第 2 次读 A',
        occurs
          ? 'T1 又读了一次，拿到 **300** —— 同一个事务里、同一条记录的两次读，结果不一样。' +
            '不是因为 T1 自己的操作，而是因为别人在中间改了数据并提交了。'
          : 'T1 拿到 **100** —— 和第一次一样。' +
            '因为 ' + lv.name + ' 让 T1 整个事务都对着同一个快照读，外面怎么改都看不见。',
        { A: occurs ? nv : v, reads: occurs ? [v, nv] : [v, v] });
      snap('T1：提交',
        'T1 提交。' +
        (occurs
          ? ' 问题在于：T1 内部两次读到不同的值，这会让「读—算—写」这种模式直接算错，' +
            '比如 T1 想说「A 加 10」，它读到 100 再读到 300，最后写回去多少才合理？'
          : ' 全程数据一致，T1 可以放心地基于这个值做判断。'));
      note = occurs
        ? '不可重复读发生了：' + lv.name + ' 下，同一事务两次读结果可能不同。'
        : lv.name + ' 挡住了不可重复读（靠事务级快照）。';

    } else {
      /* 幻读：范围查询 + 别人插入新行 */
      var rows = ['张三', '李四'], nrow = '王五';
      snap("SELECT COUNT(*) WHERE dept = '计算机' → " + rows.length,
        "T1 做了一次范围查询，数出来 " + rows.length + " 个人。注意它查的不是某一行，" +
        "而是**一个范围**：所有 dept = '计算机' 的行。",
        { count: rows.length, rows: rows.slice() });
      snap("T2：INSERT 一条 dept = '计算机' 并提交",
        "T2 插入了一条新的「计算机」系记录（王五）并提交。这一行在 T1 第一次查询时**根本不存在**。",
        { count: rows.length, rows: rows.slice(), inserted: nrow });
      occurs = lv.phantom;
      var now = occurs ? rows.concat([nrow]) : rows;
      snap("T1：再查一次 COUNT(*)",
        occurs
          ? "数出来 **" + now.length + "** 个人，多了一个。它没被更新，也没被删除，" +
            "而是**凭空多出来一行** —— 这就是「幻读」这个名字的来历：多出来的是一行「幻影」。"
          : "还是 **" + rows.length + "** 个人。" + lv.name +
            " 挡住了幻读（靠给范围加锁，或者让整个事务走同一个快照）。",
        { count: now.length, rows: now, phantom: occurs ? nrow : null });
      snap('T1：提交',
        "T1 提交。" + (occurs
          ? " 幻读的危险在于「我先检查再写入」这类逻辑：T1 数到 2 个人就以为可以插第 3 个，结果发现别人已经插了。"
          : " T1 两次查询看到的行集合完全一致，范围判断是可靠的。"));
      note = occurs
        ? "幻读发生了：" + lv.name + " 下，同一个范围条件两次查询的行集合可能不同。"
        : lv.name + " 挡住了幻读。";
    }

    /* 收官：把结论补进最后一帧，并让最后一帧继承前面出现过的展示字段。
     *
     * 这里踩过一个坑：occurs 原本只放在返回值的 result 里，而页面是按帧渲染的 ——
     * 用户停在最后一帧上，而最后一帧恰好「提交」那一步、不带 occurs，
     * 于是「③ 隔离级别与异常」这一页最关键的判定永远显示不出来，
     * 侧栏的 KV 卡也永远是空的。修法就是下面这几行：
     * 结论给最后一帧，缺的上下文按帧序从 history 里补（后出现覆盖先出现）。 */
    var history = {};
    frames.forEach(function (f) {
      ['A', 'read', 'count', 'reads', 'rows'].forEach(function (k) {
        if (f[k] !== undefined) history[k] = f[k];
      });
    });
    var fin = frames[frames.length - 1];
    fin.occurs = occurs;
    fin.note = note;
    for (var hk in history) {
      if (history.hasOwnProperty(hk) && fin[hk] === undefined) fin[hk] = history[hk];
    }

    return { frames: frames, occurs: occurs, note: note, level: lv, kind: kind,
      matrix: { dirty: lv.dirty, nonRepeatable: lv.nonRepeatable, phantom: lv.phantom } };
  }

  /** 四级 × 三异常 的完整矩阵（界面上一张表看完） */
  function anomalyMatrix() {
    return LEVELS.map(function (lv) {
      return {
        key: lv.key, name: lv.name, en: lv.en, desc: lv.desc,
        dirty: lv.dirty, nonRepeatable: lv.nonRepeatable, phantom: lv.phantom
      };
    });
  }

  /* ==================== 预设算例 ==================== */
  /* 调度写法：{ t:'T1', op:'R'|'W'|'C'|'A', item:'A', value?:n } */

  function op(t, o, item, value, idx) {
    return { t: t, op: o, item: item, value: value, idx: idx };
  }

  var PRESETS = {
    serial1: {
      name: '可串行化：一条边，无环',
      kind: 'sched',
      desc: '最简单的交错：T1 先写 A，T2 再读写 A。前趋图里只有 T1 → T2 一条边，' +
            '没有环 → 这个调度等价于「先跑完 T1 再跑 T2」。',
      sched: [
        op('T1', 'R', 'A', null, 0), op('T1', 'W', 'A', 110, 1),
        op('T2', 'R', 'A', null, 2), op('T2', 'W', 'A', 220, 3),
        op('T1', 'C', null, null, 4), op('T2', 'C', null, null, 5)
      ]
    },
    cycle2: {
      name: '不可串行化：两事务成环',
      kind: 'sched',
      desc: 'T1 读 A 之后 T2 改 A（T1 → T2），T2 读 B 之后 T1 改 B（T2 → T1），' +
            '两条边一正一反，前趋图里出现了一个环 —— 这个调度无论怎么串行都复现不了。',
      sched: [
        op('T1', 'R', 'A', null, 0), op('T2', 'W', 'A', 120, 1),
        op('T2', 'R', 'B', null, 2), op('T1', 'W', 'B', 210, 3),
        op('T1', 'C', null, null, 4), op('T2', 'C', null, null, 5)
      ]
    },
    cycle3: {
      name: '不可串行化：三事务成环',
      kind: 'sched',
      desc: 'T1 → T2 → T3 → T1，环上有三个事务。环的长度不影响结论：只要成环，' +
            '就找不到任何等价的串行顺序。',
      sched: [
        op('T1', 'R', 'A', null, 0), op('T2', 'W', 'A', 130, 1),
        op('T2', 'R', 'B', null, 2), op('T3', 'W', 'B', 230, 3),
        op('T3', 'R', 'C', null, 4), op('T1', 'W', 'C', 310, 5),
        op('T1', 'C', null, null, 6), op('T2', 'C', null, null, 7), op('T3', 'C', null, null, 8)
      ]
    },
    swappable: {
      name: '可交换：两条只读操作',
      kind: 'sched',
      desc: 'R 与 R 不冲突 —— 两条只读操作谁先谁后都不影响结果，所以它们之间不画边。' +
            '这是冲突定义里最容易忽略的一条。',
      sched: [
        op('T1', 'R', 'A', null, 0), op('T2', 'R', 'A', null, 1),
        op('T2', 'R', 'B', null, 2), op('T1', 'R', 'B', null, 3),
        op('T1', 'C', null, null, 4), op('T2', 'C', null, null, 5)
      ]
    },
    deadlock: {
      name: '2PL 死锁：两个人互相等',
      kind: 'lock',
      desc: 'T1 先锁住 A、T2 先锁住 B，然后各自去要对方手里的那个锁。' +
            '等待图里出现环 → 死锁 → 数据库挑一个牺牲者回滚。',
      ops: [
        op('T1', 'W', 'A', 110, 0), op('T2', 'W', 'B', 220, 1),
        op('T1', 'W', 'B', 111, 2), op('T2', 'W', 'A', 221, 3),
        op('T1', 'C', null, null, 4), op('T2', 'C', null, null, 5)
      ],
      strict: true
    },
    serialize: {
      name: '2PL 排队：会卡住，但不会出错',
      kind: 'lock',
      desc: 'T1 一直占着 A 到提交为止，T2 想写 A 只能等。看起来效率低，' +
            '但这正是 2PL 用「等待」换来的正确性。',
      ops: [
        op('T1', 'W', 'A', 150, 0), op('T2', 'W', 'A', 250, 1),
        op('T1', 'C', null, null, 2), op('T2', 'C', null, null, 3)
      ],
      strict: true
    },
    dirty: {
      name: '异常一：脏读',
      kind: 'anomaly', anomaly: 'dirty',
      desc: 'T1 改了 A 但还没提交，T2 就把这个值读走了；随后 T1 回滚 —— ' +
            'T2 手里那个数，数据库从来没有承认过。'
    },
    nonrep: {
      name: '异常二：不可重复读',
      kind: 'anomaly', anomaly: 'nonRepeatable',
      desc: '同一个事务里读同一条记录两次，中间别人改了它并提交，两次结果就不一样了。'
    },
    phantom: {
      name: '异常三：幻读',
      kind: 'anomaly', anomaly: 'phantom',
      desc: '同一个范围条件查两次，中间别人插入了一行符合条件的新记录，' +
            '第二次就凭空多出来一行「幻影」。'
    }
  };

  /* ==================== 统一入口 ==================== */

  function simulateSched(sched) {
    var frames = [];
    var graph = { nodes: [], edges: [], edgeInfo: [] };
    var cycle = null;
    var topo = { order: [], remaining: [] };

    /* 帧 1：空图 */
    frames.push({ step: 0, kind: 'init', action: '初始状态',
      detail: '调度还没开始执行，前趋图是空的。',
      sched: sched.map(function (o) { return { t: o.t, op: o.op, item: o.item, value: o.value, done: false }; }),
      cursor: -1, graph: JSON.parse(JSON.stringify(graph)), cycle: null });

    for (var i = 0; i < sched.length; i++) {
      var o = sched[i];
      var partial = sched.slice(0, i + 1);
      graph = buildGraph(partial);
      cycle = findCycle(graph.nodes, graph.edges);
      topo = topoSort(graph.nodes, graph.edges);

      var note;
      if (o.op === 'C' || o.op === 'A') {
        note = o.t + ' ' + (o.op === 'C' ? '提交' : '回滚') + '。' +
          '提交/回滚只标志事务结束，它本身不是数据操作，不参与冲突判定。';
      } else {
        /* 这一步新产生的冲突边 */
        var newEdges = graph.edgeInfo.filter(function (e) { return e.rightIdx === i; });
        if (!newEdges.length) {
          note = o.t + ' ' + o.op + '(' + o.item + ') 与前面所有操作**都不冲突** —— ' +
            '要么数据项不同，要么两边都是读。所以这一步没有加任何边。';
        } else {
          note = o.t + ' ' + o.op + '(' + o.item + ') 与前面的 ' +
            newEdges.map(function (e) {
              return e.left.t + ':' + e.left.op + '(' + e.left.item + ')';
            }).join('、') + ' 冲突（' + newEdges.map(function (e) { return e.kind; }).join('、') + '），' +
            '于是加上' + (newEdges.length > 1 ? '几条' : '一条') + '边：' +
            newEdges.map(function (e) { return e.from + ' → ' + e.to; }).join('、') +
            '。' + (cycle ? ' **注意：图上出现环了！**' : '');
        }
      }

      frames.push({
        step: frames.length, kind: o.op === 'C' ? 'commit' : (o.op === 'A' ? 'abort' : o.op.toLowerCase()),
        action: o.t + ' ' + o.op + (o.item ? '(' + o.item + ')' : ''),
        detail: note,
        sched: sched.map(function (x, ix) {
          return { t: x.t, op: x.op, item: x.item, value: x.value, done: ix <= i };
        }),
        cursor: i,
        graph: JSON.parse(JSON.stringify(graph)),
        newEdges: graph.edgeInfo.filter(function (e) { return e.rightIdx === i; }),
        cycle: cycle ? cycle.slice() : null,
        topo: topo
      });
    }

    var serializable = !cycle;
    frames.push({
      step: frames.length, kind: 'verdict',
      action: serializable ? '判定：冲突可串行化' : '判定：不可串行化',
      detail: serializable
        ? '前趋图无环 → 这个并发调度等价于某个串行执行。一个合法的串行顺序是 **' +
          topo.order.join(' → ') + '**（拓扑排序的结果，不是唯一的）。' +
          '也就是说，虽然这 ' + sched.length + ' 个操作在时间上是交错的，' +
          '但从数据一致性的角度看，它和「一个一个排队跑」没有任何区别。'
        : '前趋图有环 → **找不到任何等价的串行顺序**。环是：' + cycle.join(' → ') + '。' +
          '这说明调度过程中发生了「互相依赖」：环上每个事务都需要先看到别人的结果，' +
          '才能产生自己的结果。真实数据库绝不允许这种调度通过 —— ' +
          '要么用封锁（2PL）从一开始就挡掉，要么用时间戳/快照（MVCC）做等价性判定。',
      sched: sched.map(function (x) { return { t: x.t, op: x.op, item: x.item, value: x.value, done: true }; }),
      cursor: sched.length - 1,
      graph: JSON.parse(JSON.stringify(graph)),
      cycle: cycle ? cycle.slice() : null,
      topo: topo,
      serializable: serializable
    });

    return {
      frames: frames,
      result: {
        graph: graph, cycle: cycle, serializable: serializable,
        topoOrder: topo.order, remaining: topo.remaining,
        conflicts: graph.edgeInfo.length, edges: graph.edges.length,
        nodes: graph.nodes
      }
    };
  }

  function lockPreset(ops, strict) {
    return lockSim(ops, { strict: strict });
  }

  function run(presetKey, opts) {
    var p = PRESETS[presetKey];
    if (!p) throw new Error('未知算例：' + presetKey);
    var r;

    if (p.kind === 'sched') {
      r = simulateSched(p.sched);
    } else if (p.kind === 'lock') {
      var ls = lockPreset(p.ops, p.strict);
      r = {
        frames: ls.frames,
        result: {
          deadlock: ls.deadlock,
          finalState: ls.finalState,
          finalValues: ls.finalValues,
          blocked: ls.blocked.length,
          txns: ls.txns,
          strict: p.strict
        }
      };
    } else {
      var lv = (opts && opts.level) || 'RC';
      var as = anomalySim(p.anomaly, lv);
      r = {
        frames: as.frames,
        result: {
          occurs: as.occurs, note: as.note, level: as.level.key,
          anomaly: p.anomaly, matrix: as.matrix
        }
      };
    }

    r.preset = presetKey;
    r.presetName = p.name;
    r.presetDesc = p.desc;
    r.kind = p.kind;
    return r;
  }

  root.TxnEngine = {
    PRESETS: PRESETS,
    LEVELS: LEVELS,
    levelByKey: levelByKey,
    run: run,
    simulateSched: simulateSched,
    lockSim: lockSim,
    anomalySim: anomalySim,
    anomalyMatrix: anomalyMatrix,
    conflictsOf: conflictsOf,
    buildGraph: buildGraph,
    findCycle: findCycle,
    topoSort: topoSort,
    COMPAT: COMPAT
  };

})(typeof window !== 'undefined' ? window : this);

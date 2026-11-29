/**
 * ============================================================================
 * MVCC 与日志恢复引擎（数据库系统原理可视化 · 模块四）
 * ============================================================================
 * 模块三讲的是「用锁把并发挡住」—— 代价是读和写互相排队。
 * 模块四讲真实数据库的另一条路：**不加锁也能读对**，以及
 * 「万一机器突然断电，怎么把数据救回来」。
 *
 *   ① Read View：一条记录为什么能同时有好几个「正确答案」
 *   ② 快照读 vs 当前读：同一个事务里两次读同一条记录，为什么会读出两个值
 *   ③ WAL：为什么必须「日志先落盘，数据页后落盘」
 *   ④ ARIES 三阶段恢复：Analysis / Redo / Undo，以及 checkpoint 到底省了什么
 *
 * 【① 版本链与 Read View】
 *   修改不是原地覆盖，而是往这一行的版本链**头部插一个新版本**，旧版本留在
 *   undo log 里。于是「A 现在是多少」这个问题本身没有唯一答案 ——
 *   答案取决于「你站在哪个时刻问」。
 *
 *   Read View 就是那个「时刻」，由四个数定死：
 *     m_ids        建立快照时还活着（未提交）的事务 id 集合
 *     min_trx_id   m_ids 里最小的那个（没有活跃事务时就等于 max_trx_id）
 *     max_trx_id   建立快照时「下一个将要分配」的事务 id
 *     creator      建这个快照的事务自己
 *
 *   判定一个版本可不可见，五条规则从上往下问，命中就停：
 *     1. 版本是本事务自己写的       → 可见
 *     2. 版本 trxId < min_trx_id    → 可见（建快照前就提交了）
 *     3. 版本 trxId >= max_trx_id   → 不可见（快照建立之后才开工）
 *     4. 版本 trxId 在 m_ids 里     → 不可见（快照建立时还没提交）
 *     5. 都不命中                   → 可见（建快照前已提交）
 *   不可见就顺着版本链往下一个版本走，直到找到一个可见的为止。
 *
 *   **RC 与 RR 的全部差别就在「多久建一次快照」**：
 *     RC（读已提交）  每条语句都新建一个 Read View
 *     RR（可重复读）  整个事务只建一次，之后一直复用
 *   代码只差一行，行为却差出「不可重复读」和「幻读」。
 *
 * 【② 快照读 vs 当前读】
 *   快照读（普通 SELECT）走上面的可见性判定，永远不阻塞。
 *   当前读（SELECT ... FOR UPDATE / UPDATE / DELETE）**不看快照**，直接读版本链
 *   链首那个最新值，并且必须拿到行锁 —— 于是它可能被别人的未提交写挡住。
 *   同一个事务里，快照读读到 100、当前读读到 200，两个都是对的。
 *
 * 【③ WAL：Write-Ahead Logging】
 *   一条纪律：**任何数据页在落盘之前，描述这次修改的日志必须先落盘。**
 *   为什么？崩溃时内存里的缓冲池全丢，磁盘上只剩两样东西：已落盘的日志、
 *   已落盘的数据页。如果数据页抢在日志前面落了盘，恢复程序就会看到一个
 *   「日志里没有记载的新值」—— 它既不知道该不该保留，也无从撤销，
 *   只能带着这个来历不明的值继续跑。日志是事实的唯一来源，数据页只是它的缓存。
 *
 * 【④ ARIES 三阶段】
 *   Analysis  从最后一个 checkpoint 往后扫，重建「崩溃瞬间谁还活着」(TT)
 *             和「哪些页改了还没落盘」(DPT)
 *   Redo      从 DPT 里最早的 recLSN 开始重做 —— **连未提交事务的修改也要重做**。
 *             这叫 repeating history：先把数据库还原到崩溃那一瞬间，再谈撤销。
 *             顺序反过来（先撤未提交的）就错了。
 *   Undo      把所有崩溃时还没提交的事务反向撤销，每撤一条写一条 CLR（补偿日志）。
 *             CLR 的意义是：万一撤销到一半又崩了，下次恢复看到 CLR 就知道
 *             这条已经撤过，不会撤第二遍。
 * ============================================================================
 */
(function (root) {
  'use strict';

  /* ========================================================================
   * ① Read View 与可见性判定
   * ====================================================================== */

  /**
   * 深拷贝。帧必须是**纯数据快照**，不能留任何对活对象的引用 ——
   * 否则页面播放到第 3 帧时，看到的会是第 20 帧之后的最终状态。
   * 放在模块级是因为 mvccSim / walSim / emitRecoveryFrames 都要用它。
   */
  function cp(o) { return JSON.parse(JSON.stringify(o)); }

  /** 五个判定分支。visible 是结论，short 是页面上那句短语 */
  var RULES = {
    own: { visible: true, short: '这是本事务自己写的版本' },
    old: { visible: true, short: '比 min_trx_id 还老 → 快照建立前就提交了' },
    tooNew: { visible: false, short: '不早于 max_trx_id → 快照建立之后才开工' },
    active: { visible: false, short: '在 m_ids 里 → 快照建立时它还没提交' },
    committed: { visible: true, short: '不在 m_ids 里 → 快照建立前已提交' }
  };

  /** 建一个 Read View。txns 是当前所有事务，nextId 是下一个要分配的 id */
  function makeView(txns, nextId, creator) {
    var active = txns.filter(function (t) {
      return t.state === 'running' && t.id !== creator;
    }).map(function (t) { return t.id; })
      .sort(function (a, b) { return a - b; });
    var maxId = nextId;
    var minId = active.length ? active[0] : maxId;
    return { creator: creator, m_ids: active, min: minId, max: maxId };
  }

  /**
   * 判定单个版本对某个 Read View 是否可见。
   * 五条规则的顺序不能调 —— 顺序本身就是规则的一部分。
   */
  function checkVersion(version, view) {
    var id = version.trxId;
    var rule;
    if (id === view.creator) rule = 'own';
    else if (id < view.min) rule = 'old';
    else if (id >= view.max) rule = 'tooNew';
    else if (view.m_ids.indexOf(id) >= 0) rule = 'active';
    else rule = 'committed';
    return {
      trxId: id, value: version.value, rule: rule,
      visible: RULES[rule].visible, short: RULES[rule].short
    };
  }

  /** 顺着版本链找第一个可见版本。trace 记下逐格判定，页面可以一格一格画 */
  function readRow(table, item, view) {
    var chain = table[item].versions;
    var trace = [];
    for (var i = 0; i < chain.length; i++) {
      var c = checkVersion(chain[i], view);
      c.chainIdx = i;
      trace.push(c);
      if (c.visible) {
        return { value: chain[i].value, chainIdx: i, hops: i, trace: trace };
      }
    }
    return { value: null, chainIdx: -1, hops: chain.length, trace: trace };
  }

  /** 写 = 往链首插一个新版本（旧版本原封不动留着，别人的快照还要用） */
  function writeRow(table, item, value, trxId) {
    table[item].versions.unshift({ trxId: trxId, value: value });
    return table[item].versions[0];
  }

  function chainOf(table, item) { return table[item].versions.slice(); }

  /* ========================================================================
   * ② MVCC 场景模拟
   * ====================================================================== */

  /**
   * 剧本格式：
   *   { op:'begin', t:'T1', level:'RC'|'RR' }     开始一个事务
   *   { op:'read', t:'T2', item:'A' }             快照读
   *   { op:'write', t:'T1', item:'A', value:200 } 写（往链首插版本）
   *   { op:'currentRead', t:'T2', item:'A' }      当前读（读链首 + 加行锁）
   *   { op:'commit', t:'T1' } / { op:'rollback', t:'T1' }
   */
  function mvccSim(script, opts) {
    opts = opts || {};
    var initial = opts.initial || { A: 100 };
    var table = {};
    Object.keys(initial).forEach(function (k) {
      table[k] = { versions: [{ trxId: 0, value: initial[k] }] };
    });

    var frames = [];
    var txns = [];
    var nextId = 1;
    var locks = {};                    /* item → 持有行锁的事务名 */

    function snap(kind, action, detail, extra) {
      var f = {
        step: frames.length, kind: kind, action: action, detail: detail || '',
        table: cp(table),
        txns: txns.map(function (t) {
          return {
            id: t.id, name: t.name, state: t.state, level: t.level,
            view: t.view ? cp(t.view) : null
          };
        }),
        nextId: nextId,
        locks: cp(locks)
      };
      if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) f[k] = extra[k];
      frames.push(f);
      return f;
    }

    function byName(n) {
      return txns.filter(function (t) { return t.name === n; })[0];
    }
    function byId(id) {
      return txns.filter(function (t) { return t.id === id; })[0];
    }

    snap('init', '初始状态',
      '表里只有一个值：' + Object.keys(initial).map(function (k) {
        return k + ' = ' + initial[k];
      }).join('、') + '。它属于一个 id 为 0 的「史前事务」—— 一个早就提交了的祖先版本。' +
      '链上没有别的版本，所以答案唯一。');

    script.forEach(function (st) {
      var t, r, v;

      if (st.op === 'begin') {
        t = {
          id: nextId++, name: st.t, state: 'running',
          level: st.level || opts.level || 'RR', view: null
        };
        txns.push(t);
        snap('begin', t.name + ' 开始（事务 id = ' + t.id + '，隔离级别 ' + t.level + '）',
          '分配到一个递增的事务 id ' + t.id + '。注意：' + t.name + ' 现在**还没有快照** —— ' +
          'Read View 是在它第一次做快照读的那一刻才建的，不是 begin 的时候。' +
          '（这一点常被说反：所谓「事务开始时的快照」，实际是「事务第一次 SELECT 时的快照」。）',
          { active: t.name, txnId: t.id });
        return;
      }

      if (st.op === 'read') {
        t = byName(st.t);
        var built = false;
        if (!t.view || t.level === 'RC') {
          t.view = makeView(txns, nextId, t.id);
          built = true;
        }
        v = t.view;
        r = readRow(table, st.item, v);
        var grid = r.trace.map(function (x, ix) {
          return '  第 ' + (ix + 1) + ' 格  { trxId:' + x.trxId + ', ' + st.item + ':' + x.value +
            ' }  → ' + (x.visible ? '✔ 可见' : '✘ 不可见') + '（' + x.short + '）';
        }).join('\n');
        snap('read', t.name + ' 快照读 ' + st.item + ' = ' + r.value,
          (built
            ? (t.level === 'RC'
              ? '**RC：每条语句都新建一个 Read View** → '
              : '**RR：第一次读时建立 Read View，之后整个事务复用这一个** → ')
            : '**RR：复用事务里第一次读时建的那个快照** → ') +
          'm_ids = [' + v.m_ids.join(',') + ']，min_trx_id = ' + v.min +
          '，max_trx_id = ' + v.max + '，creator = ' + v.creator + '\n' +
          '从链首往下逐格问：\n' + grid + '\n' +
          '第 ' + (r.chainIdx + 1) + ' 格命中 → 读到的值是 **' + r.value + '**' +
          (r.hops > 0
            ? '（沿链回退了 ' + r.hops + ' 格，链首那个 ' +
              table[st.item].versions[0].value + ' 它看不见）'
            : '（链首就是它要的，一格没退）') + '。',
          {
            active: t.name, txnId: t.id, item: st.item, read: r.value,
            trace: r.trace, view: cp(v), hops: r.hops, chainIdx: r.chainIdx
          });
        return;
      }

      if (st.op === 'write') {
        t = byName(st.t);
        var oldHead = table[st.item].versions[0];
        writeRow(table, st.item, st.value, t.id);
        snap('write', t.name + ' 写 ' + st.item + ' = ' + st.value,
          '不是原地覆盖，而是往版本链**链首插一个新版本** ' +
          '{ trxId: ' + t.id + ', ' + st.item + ' = ' + st.value + ' }，' +
          '原来那个 { trxId: ' + oldHead.trxId + ', ' + st.item + ' = ' + oldHead.value + ' } ' +
          '原封不动留在链上。\n' +
          '**这就是 MVCC「读不加锁、写不挡读」的全部秘密**：每个读的人都按自己的快照' +
          '在链上挑一个版本，各看各的，互不干扰。代价是旧版本都得留着（占空间），' +
          '而且要有人负责在没人需要它们时清理掉。\n' +
          '注意：新版本此刻还是**未提交**的，按规则 4 只有 ' + st.t + ' 自己能看见它。',
          { active: t.name, txnId: t.id, item: st.item });
        return;
      }

      if (st.op === 'commit') {
        t = byName(st.t);
        t.state = 'committed';
        snap('commit', t.name + ' 提交',
          t.name + ' 的版本正式生效。但它**不需要去改写任何人的快照** —— ' +
          '只是从这一刻起，新建的 Read View 里不再包含它，于是它的版本按规则 5 变成可见。\n' +
          '还在用旧快照的事务仍然看不到它（规则 4），这正是「可重复读」的来源：' +
          '快照一旦建立，外面提交什么都与它无关。',
          { active: t.name, txnId: t.id });
        return;
      }

      if (st.op === 'rollback') {
        t = byName(st.t);
        t.state = 'aborted';
        Object.keys(table).forEach(function (item) {
          table[item].versions = table[item].versions.filter(function (x) {
            return x.trxId !== t.id;
          });
        });
        snap('rollback', t.name + ' 回滚',
          '回滚比提交简单得多：它插进链里的那些版本**从来没被别人看见过**，' +
          '直接从链上摘掉就行。注意对比模块三 —— 那边回滚要释放一堆锁，' +
          '这边只是把几个版本从链表里删掉。',
          { active: t.name, txnId: t.id });
        return;
      }

      if (st.op === 'currentRead') {
        t = byName(st.t);
        var head = table[st.item].versions[0];
        var writer = byId(head.trxId);
        var pending = !!writer && writer.state === 'running' && writer.id !== t.id;
        if (pending) {
          snap('block', t.name + ' 当前读 ' + st.item + '：被挡住',
            '当前读（SELECT ... FOR UPDATE / UPDATE / DELETE）**不看快照**，' +
            '它要看版本链链首那个最新值 —— 而链首是 ' + writer.name + ' 还没提交的写 ' +
            '(trxId = ' + head.trxId + ', ' + st.item + ' = ' + head.value + ')。\n' +
            '要读它就得先拿到这一行的行锁，但锁在 ' + writer.name + ' 手里 → ' +
            t.name + ' 只能等。\n' +
            '**这就是快照读和当前读最大的分野**：快照读永远不阻塞，因为它读的是' +
            '「过去的某个版本」；当前读必须排队，因为它读的是「现在的真相」，' +
            '而真相正被一个还没提交的事务攥着。',
            { active: t.name, item: st.item, blockedBy: writer.name, current: head.value });
        } else {
          locks[st.item] = t.name;
          snap('currentRead', t.name + ' 当前读 ' + st.item + ' = ' + head.value,
            '当前读直接取版本链**链首**：' + head.value +
            '。不看自己的快照长什么样子，也不管这个版本属于谁、提没提交。\n' +
            '拿到值的同时给这一行加上行锁（现在锁在 ' + t.name + ' 手里）。\n' +
            '代价是：可能被别人的未提交写挡住（就是上面那种情况），' +
            '换来的好处是「读到的一定是最新的」。',
            { active: t.name, item: st.item, read: head.value, current: true, chainIdx: 0 });
        }
        return;
      }

      throw new Error('mvcc 剧本里不认识的 op：' + st.op);
    });

    return {
      frames: frames,
      result: {
        table: cp(table),
        txns: txns.map(function (t) {
          return { id: t.id, name: t.name, state: t.state, level: t.level };
        }),
        levels: txns.map(function (t) { return t.level; }),
        initial: initial
      }
    };
  }

  /* ========================================================================
   * ③ 日志写入器（WAL 与 ARIES 共用）
   * ====================================================================== */

  /**
   * 只负责一件事：分配递增的 LSN，并给每条记录挂上「同一事务的上一条日志」
   * （prevLsn）。Undo 阶段要沿着这条 prevLsn 链往回走，所以它是必需的。
   * LSN 用「第几条」表示，即 log[i].lsn === i + 1，取记录就是 log[lsn - 1]。
   */
  function LogWriter() {
    this.recs = [];
    this.prevLsn = {};                 /* txn 名 → 上一条属于它的日志 lsn */
  }
  LogWriter.prototype.push = function (rec) {
    rec.lsn = this.recs.length + 1;
    if (rec.t) {
      rec.prevLsn = this.prevLsn[rec.t] || 0;
      this.prevLsn[rec.t] = rec.lsn;
    }
    this.recs.push(rec);
    return rec;
  };

  var TXN_STATE = { running: '运行中', committed: '已提交', aborted: '已回滚' };

  /* ========================================================================
   * ④ WAL 场景模拟：日志缓冲区 / 已落盘日志 / 内存页 / 磁盘页
   * ====================================================================== */

  /**
   * 剧本格式：
   *   { op:'begin', t:'T1' }
   *   { op:'update', t:'T1', item:'A', value:110 }
   *   { op:'commit', t:'T1' }          提交 = 日志必须刷盘（这是提交的真正含义）
   *   { op:'flushLog' }                手动刷日志缓冲区
   *   { op:'flushPage', item:'A' }     刷某个数据页（可能违反 WAL，脚本故意示范）
   *   { op:'ckpt' }                    检查点
   *   { op:'crash' }                   崩溃
   */
  function walSim(script, opts) {
    opts = opts || {};
    var initial = opts.initial || { A: 100, B: 200, C: 300 };

    var W = new LogWriter();
    var pages = {};                    /* 内存数据页（缓冲池）—— 崩溃时全丢 */
    var disk = {};                     /* 磁盘数据页 —— 崩溃后还在 */
    var dirty = {};                    /* item → 最早那条未落盘修改的 lsn（recLSN） */
    var logBuf = [];                   /* 日志缓冲区 —— 崩溃时丢 */
    var logDisk = [];                  /* 已落盘的日志 —— 崩溃后还在 */
    var txns = [];
    var frames = [];
    var nextId = 1;
    var walViolations = [];

    Object.keys(initial).forEach(function (k) { pages[k] = initial[k]; disk[k] = initial[k]; });

    function findT(name) {
      return txns.filter(function (t) { return t.name === name; })[0];
    }
    function lastLogDiskLsn() {
      return logDisk.length ? logDisk[logDisk.length - 1].lsn : 0;
    }

    function snap(kind, action, detail, extra) {
      var f = {
        step: frames.length, kind: kind, action: action, detail: detail || '',
        logBuf: cp(logBuf), logDisk: cp(logDisk),
        pages: cp(pages), disk: cp(disk), dirty: cp(dirty),
        txns: txns.map(function (t) {
          return { id: t.id, name: t.name, state: t.state, lastLsn: t.lastLsn };
        }),
        logDiskLsn: lastLogDiskLsn()
      };
      if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) f[k] = extra[k];
      frames.push(f);
      return f;
    }

    snap('init', '初始状态',
      '磁盘上的数据页：' + Object.keys(initial).map(function (k) {
        return k + ' = ' + initial[k];
      }).join('、') + '。内存缓冲池里是同一份拷贝，日志文件是空的。\n' +
      '接下来每一步都要盯住**四个格子**：日志缓冲区、已落盘的日志、内存数据页、磁盘数据页。' +
      '崩溃时，前两个里的第一个和后两个里的第一个会一起蒸发。');

    script.forEach(function (st) {
      var t, r, item, need, okWAL, flushed, active, dpt, lostLog, lostPages, pagesAtCrash;

      if (st.op === 'begin') {
        t = { id: nextId++, name: st.t, state: 'running', lastLsn: 0 };
        txns.push(t);
        r = W.push({ type: 'begin', t: st.t });
        logBuf.push(r);
        t.lastLsn = r.lsn;
        snap('begin', st.t + ' 开始（LSN ' + r.lsn + '）',
          '写一条 begin 日志（LSN ' + r.lsn + '）进**日志缓冲区**。begin 记录本身不碰数据，' +
          '它的作用是让恢复程序知道「这个事务开工过」。',
          { lsn: r.lsn });
        return;
      }

      if (st.op === 'update') {
        t = findT(st.t);
        var old = pages[st.item];
        r = W.push({ type: 'update', t: st.t, item: st.item, old: old, new: st.value });
        logBuf.push(r);
        pages[st.item] = st.value;
        t.lastLsn = r.lsn;
        if (dirty[st.item] === undefined) dirty[st.item] = r.lsn;
        snap('update', st.t + ' 改 ' + st.item + '：' + old + ' → ' + st.value + '（LSN ' + r.lsn + '）',
          '两个动作，**顺序不能颠倒**：\n' +
          '① 先在日志缓冲区里写一条更新记录（LSN ' + r.lsn + '）：' +
          '{ ' + st.item + ': ' + old + ' → ' + st.value + ' }。' +
          '**旧值 ' + old + ' 一定要记下来** —— 它是将来撤销这次修改的唯一依据。\n' +
          '② 再改内存里的数据页：' + st.item + ' = ' + st.value + '。\n' +
          '此刻这张页变成「脏页」，' + st.item + ' 进入脏页表，' +
          'recLSN = ' + dirty[st.item] + '（意思是「这张页上最早的未落盘修改在 LSN ' +
          dirty[st.item] + '」）。',
          { lsn: r.lsn, active: st.t, item: st.item });
        return;
      }

      if (st.op === 'commit' || st.op === 'abort') {
        t = findT(st.t);
        r = W.push({ type: st.op, t: st.t });
        logBuf.push(r);
        t.lastLsn = r.lsn;
        t.state = st.op === 'commit' ? 'committed' : 'aborted';
        flushed = logBuf.length;
        logDisk = logDisk.concat(logBuf);
        logBuf = [];
        snap(st.op, st.t + (st.op === 'commit' ? ' 提交' : ' 回滚') + '（LSN ' + r.lsn + '）',
          '写一条 ' + (st.op === 'commit' ? 'commit' : 'abort') + ' 记录（LSN ' + r.lsn + '），' +
          '**并且把整个日志缓冲区（' + flushed + ' 条）刷到磁盘上**。\n' +
          '这就是「提交」这两个字在存储层面的全部含义：不是数据变了，' +
          '而是**日志里有了这条记录、并且它已经躺在磁盘上**。至于数据页，' +
          '现在多半还脏在内存里 —— 没关系，只要日志在，Redo 一定能把它重做出来。',
          { lsn: r.lsn, active: st.t });
        return;
      }

      if (st.op === 'flushLog') {
        flushed = logBuf.length;
        logDisk = logDisk.concat(logBuf);
        logBuf = [];
        snap('flushLog', '日志缓冲区刷盘（' + flushed + ' 条）',
          flushed
            ? '把缓冲区里 ' + flushed + ' 条记录写进日志文件，日志文件现在到 LSN ' +
              lastLogDiskLsn() + '。'
            : '缓冲区本来就是空的，什么都没发生。',
          {});
        return;
      }

      if (st.op === 'flushPage') {
        item = st.item;
        need = dirty[item];
        okWAL = !need || need <= lastLogDiskLsn();
        disk[item] = pages[item];
        if (!okWAL) {
          walViolations.push({ item: item, needLsn: need, logDiskLsn: lastLogDiskLsn() });
        }
        delete dirty[item];
        snap('flushPage',
          (okWAL ? '' : '⚠ ') + item + ' 的数据页落盘（值 ' + disk[item] + '）',
          okWAL
            ? '把 ' + item + ' 的页从缓冲池写到磁盘。WAL 检查通过：描述这张页上修改的那条日志' +
              '（LSN ' + (need || '—') + '）已经在磁盘上了（日志文件到 LSN ' +
              lastLogDiskLsn() + '）。页落盘后从脏页表里移出。'
            : '**⚠ 违反了 WAL！** 这张页上最早的未落盘修改是 LSN ' + need +
              '，但日志文件只到 LSN ' + lastLogDiskLsn() +
              ' —— 也就是说，**数据页抢在描述它的日志前面落了盘**。\n' +
              '看现在这一刻，好像没事：值确实写下去了，磁盘上就是最新的。' +
              '可一旦现在崩溃，磁盘上就会留下一个「日志里查无此事」的新值，' +
              '而这个值属于一个**从未提交**的事务。',
          { item: item, walViolation: !okWAL });
        return;
      }

      if (st.op === 'ckpt') {
        active = txns.filter(function (x) { return x.state === 'running'; })
          .map(function (x) { return { t: x.name, state: x.state, lastLsn: x.lastLsn }; });
        dpt = cp(dirty);
        r = W.push({ type: 'ckpt', active: active, dpt: dpt });
        logBuf.push(r);
        logDisk = logDisk.concat(logBuf);
        logBuf = [];
        snap('ckpt', '检查点（LSN ' + r.lsn + '）',
          '检查点不干别的，只做**一件事**：把当下两个关键小表抄进日志 ——\n' +
          '  · 事务表 TT：现在还活着的事务 = ' + (active.length
            ? active.map(function (a) { return a.t + '(lastLsn ' + a.lastLsn + ')'; }).join('、')
            : '空') + '\n' +
          '  · 脏页表 DPT：改了还没落盘的页 = ' + (Object.keys(dpt).length
            ? Object.keys(dpt).map(function (k) { return k + '(recLSN ' + dpt[k] + ')'; }).join('、')
            : '空') + '\n' +
          '恢复时 Analysis 从这里往后扫就够了，不用从日志第一页翻起 —— ' +
          '**这就是检查点的全部价值：不是让恢复变快，而是让要看的范围变小**。\n' +
          '（它不负责刷脏页。脏页该怎么慢慢刷还怎么刷，所以叫「模糊检查点」。）',
          { lsn: r.lsn, ckpt: cp(r) });
        return;
      }

      if (st.op === 'crash') {
        lostLog = logBuf.length;
        lostPages = Object.keys(dirty);
        pagesAtCrash = cp(pages);
        var lostLsnList = logBuf.map(function (x) { return x.lsn; });
        logBuf = [];
        pages = cp(disk);
        snap('crash', '⚡ 崩溃',
          '内存里的一切瞬间蒸发：\n' +
          '  · **日志缓冲区里 ' + lostLog + ' 条还没落盘的日志没了**' +
          (lostLog ? '（LSN ' + lostLsnList.join('、') + '）—— ' : '') +
          '这些操作**就当从没发生过**，恢复程序根本不知道它们存在；\n' +
          '  · **缓冲池里 ' + lostPages.length + ' 个脏页也没了**' +
          (lostPages.length ? '（' + lostPages.join('、') + '，内存里它们的新值是 ' +
            lostPages.map(function (k) { return k + '=' + pagesAtCrash[k]; }).join('、') + '）' : '') + '。\n' +
          '**活下来的只有磁盘上的两样东西**：已落盘的日志（到 LSN ' + lastLogDiskLsn() + '）' +
          '和已落盘的数据页（' + Object.keys(disk).map(function (k) {
            return k + '=' + disk[k];
          }).join('、') + '）。\n' +
          '恢复程序能用的资源，就这么多了。',
          { crashed: true });
        return;
      }

      throw new Error('wal 剧本里不认识的 op：' + st.op);
    });

    /* ---------- 崩溃 → 立刻跑一遍恢复 ---------- */
    var rec = null;
    if (frames.length && frames[frames.length - 1].kind === 'crash') {
      rec = recover(logDisk, disk, { initial: initial, ignoreCkpt: !!opts.ignoreCkpt });
      rec.logDisk = logDisk;
      emitRecoveryFrames(rec, frames, initial);
    }

    return {
      frames: frames,
      result: {
        recovered: !!rec,
        finalValues: cp(rec ? rec.final : disk),
        logDisk: cp(logDisk),
        disk: cp(disk),
        expected: expectedAfterRecovery(logDisk, initial),
        walViolations: walViolations,
        redoStart: rec ? rec.analysis.redoStart : null,
        undoList: rec ? rec.analysis.undoList : [],
        scanned: rec ? rec.analysis.scanned : 0,
        phases: rec ? {
          analysis: rec.analysis.trace.length,
          redo: rec.redo.trace.length,
          undo: rec.undo.trace.length,
          clr: rec.undo.clrs.length
        } : null
      }
    };
  }

  /** 把恢复过程铺成帧：小结 / 每步明细，三阶段各来一遍 */
  function emitRecoveryFrames(rec, frames, initial) {
    var a = rec.analysis;

    frames.push({
      step: frames.length, kind: 'phase', action: '阶段一：Analysis（分析）',
      detail:
        (a.ckpt
          ? '找到最后一个检查点在 LSN ' + a.ckpt.lsn + '，**从它后面开始扫**（不用从日志第一页翻起）。'
          : '日志里没有检查点 → 只能从 LSN 1 从头扫。') +
        '\n这一步的目的只有两个：重建「崩溃时谁还活着」(TT) 和「哪些页改了还没落盘」(DPT)。' +
        '**它不改任何数据。**',
      phase: 'analysis', logDisk: cp(rec.logDisk || []),
      tt: cp(a.TT), dpt: cp(a.DPT), undoList: a.undoList.slice(), redoStart: a.redoStart
    });
    a.trace.forEach(function (x) {
      frames.push({
        step: frames.length, kind: 'ana', action: 'Analysis @ LSN ' + x.lsn,
        detail: x.detail, phase: 'analysis', lsn: x.lsn,
        tt: cp(a.TT), dpt: cp(a.DPT)
      });
    });
    frames.push({
      step: frames.length, kind: 'ana-sum', action: 'Analysis 结果',
      detail:
        '事务表 TT = ' + (Object.keys(a.TT).length
          ? Object.keys(a.TT).map(function (k) {
            return k + '(' + TXN_STATE[a.TT[k].state] + ', lastLsn ' + a.TT[k].lastLsn + ')';
          }).join('、')
          : '空') + '\n' +
        '脏页表 DPT = ' + (Object.keys(a.DPT).length
          ? Object.keys(a.DPT).map(function (k) { return k + '(recLSN ' + a.DPT[k] + ')'; }).join('、')
          : '空') + '\n' +
        '→ **Undo 名单**（崩溃时还没提交的）= [' + a.undoList.join(',') + ']；' +
        '**Redo 起点** = min(DPT 里所有 recLSN) = LSN ' + a.redoStart + '。\n' +
        '为什么 Redo 起点取「最小的 recLSN」？因为比它更早的修改，对应的页早就落盘了，' +
        '磁盘上的值已经是最新的，不必再重做一遍。',
      phase: 'analysis', filter: 'sum', tt: cp(a.TT), dpt: cp(a.DPT),
      undoList: a.undoList.slice(), redoStart: a.redoStart
    });

    frames.push({
      step: frames.length, kind: 'phase', action: '阶段二：Redo（重做）',
      detail:
        '从 LSN ' + a.redoStart + ' 开始，把日志里所有更新**原样重放一遍** —— ' +
        '**包括那些未提交事务的修改**。\n' +
        '这个顺序一开始很难接受：「未提交的改动，干嘛还要专门去重做它？」' +
        '因为 ARIES 的口诀是 **repeating history** —— 先把数据库一字不差地还原到' +
        '崩溃那一瞬间的样子，把「到底发生过什么」完整复现出来，然后才谈撤销。\n' +
        '如果反过来先撤未提交的，你就是在**一个没还原完整的状态上做判断**：' +
        '撤到一半可能发现根本没有那条记录，逻辑立刻崩掉。',
      phase: 'redo', redoStart: a.redoStart, diskBefore: cp(rec.diskBefore)
    });
    rec.redo.trace.forEach(function (x) {
      frames.push({
        step: frames.length, kind: x.kind === 'redo' ? 'redo' : 'skip',
        action: 'Redo @ LSN ' + x.lsn, detail: x.detail, phase: 'redo', lsn: x.lsn,
        t: x.t, item: x.item, disk: cp(x.state)
      });
    });
    frames.push({
      step: frames.length, kind: 'redo-sum', action: 'Redo 结果',
      detail: '磁盘上的数据页现在是 ' + Object.keys(rec.redo.state).map(function (k) {
        return k + ' = ' + rec.redo.state[k];
      }).join('、') + '。\n' +
        '**这里面还混着未提交事务的修改** —— 这正是「崩溃那一瞬间的真实状态」。' +
        '下一步的 Undo 才是把它们清理干净。',
      phase: 'redo', filter: 'sum', disk: cp(rec.redo.state)
    });

    frames.push({
      step: frames.length, kind: 'phase', action: '阶段三：Undo（撤销）',
      detail: '反向扫描日志，把 Undo 名单里每个事务的修改逐条撤销。\n' +
        '关键机制是**沿事务的 prevLsn 链往回走**：每条日志都记着「同一事务的上一条日志在哪」，' +
        '所以哪怕这个事务的日志和别的事务交错在一起，也能一条不漏地全找出来。\n' +
        '每撤销一条，就补写一条 **CLR（补偿日志）**。',
      phase: 'undo', undoList: a.undoList.slice()
    });
    rec.undo.trace.forEach(function (x) {
      frames.push({
        step: frames.length,
        kind: x.kind === 'undo' ? 'undo' : (x.kind === 'abort' ? 'abort' : 'walk'),
        action: x.kind === 'undo' ? ('Undo @ LSN ' + x.lsn)
          : (x.kind === 'abort' ? 'Undo 结束：' + x.t : ('跳转 @ LSN ' + x.lsn)),
        detail: x.detail, phase: 'undo', lsn: x.lsn,
        t: x.t, item: x.item,
        disk: cp(x.state), clr: x.clr || null
      });
    });
    frames.push({
      step: frames.length, kind: 'undo-sum', action: 'Undo 结果',
      detail: '撤销完毕，磁盘上的数据页 = ' + Object.keys(rec.undo.state).map(function (k) {
        return k + ' = ' + rec.undo.state[k];
      }).join('、') + '。\n' +
        '再算一遍「把所有已提交事务按顺序重放应该得到什么」：' +
        Object.keys(rec.finalExpected).map(function (k) {
          return k + ' = ' + rec.finalExpected[k];
        }).join('、') + ' —— 两者应当完全一致。\n' +
        '**这就是崩溃恢复的正确性判据**：恢复完之后，库里应当恰好是' +
        '「崩溃前所有已提交事务的修改」，不多一条，也不少一条。',
      phase: 'undo', filter: 'sum', disk: cp(rec.undo.state),
      expected: cp(rec.finalExpected)
    });

    frames.push({
      step: frames.length, kind: 'done', action: '恢复完成',
      detail: '崩溃恢复结束。三阶段各自的作用，一句话总结：\n' +
        '  · Analysis 回答「崩溃时有哪些事没干完」\n' +
        '  · Redo 把「干过的事」原样恢复（连没干完的那些也恢复）\n' +
        '  · Undo 把「没干完的事」撤干净\n' +
        '整个过程中 **日志是唯一的事实来源**，数据页只是日志的一个缓存。',
      phase: 'done', disk: cp(rec.final), clrCount: rec.undo.clrs.length
    });
  }

  /* ========================================================================
   * ⑤ ARIES 三阶段
   * ====================================================================== */

  /**
   * Analysis：从最后一个检查点往后扫，重建事务表 TT 和脏页表 DPT。
   * 不改任何数据 —— 它只回答「崩溃时有哪些事没干完」。
   */
  function analysis(log, opts) {
    opts = opts || {};
    var TT = {}, DPT = {};
    var trace = [];
    var ckpt = null;

    for (var i = log.length - 1; i >= 0; i--) {
      if (log[i].type === 'ckpt') { ckpt = log[i]; break; }
    }

    var startLsn = 1;
    if (ckpt && !opts.ignoreCkpt) {
      startLsn = ckpt.lsn + 1;
      (ckpt.active || []).forEach(function (at) {
        TT[at.t] = { state: at.state, lastLsn: at.lastLsn };
      });
      Object.keys(ckpt.dpt || {}).forEach(function (k) { DPT[k] = ckpt.dpt[k]; });
      trace.push({
        lsn: ckpt.lsn, kind: 'ckpt',
        detail: '最后一个检查点在 LSN ' + ckpt.lsn + '，**从 LSN ' + startLsn + ' 开始扫**。' +
          '先拿检查点里抄下来的两张小表打底：' +
          'TT = ' + ((ckpt.active || []).length
            ? ckpt.active.map(function (x) { return x.t + '(lastLsn ' + x.lastLsn + ')'; }).join('、')
            : '空') +
          '，DPT = ' + (Object.keys(ckpt.dpt || {}).length
            ? Object.keys(ckpt.dpt).map(function (k) { return k + '(recLSN ' + ckpt.dpt[k] + ')'; }).join('、')
            : '空') + '。'
      });
    } else {
      trace.push({
        lsn: 0, kind: 'start',
        detail: (opts.ignoreCkpt && ckpt
          ? '**这次故意忽略检查点**（对比实验）→ 只能从 LSN 1 从头扫，' +
            '而检查点明明就在 LSN ' + ckpt.lsn + '。'
          : '日志里没有检查点 → 只能从 LSN 1 从头扫。') +
          '下面每一条日志都得过一遍 —— 这就是检查点想帮你省掉的那部分工作。'
      });
    }

    for (var j = startLsn - 1; j < log.length; j++) {
      var r = log[j];
      if (r.type === 'ckpt') continue;

      if (r.type === 'begin') {
        TT[r.t] = { state: 'running', lastLsn: r.lsn };
        trace.push({
          lsn: r.lsn, kind: 'begin', t: r.t,
          detail: r.t + ' 开始 → 记进 TT，状态「运行中」。'
        });
      } else if (r.type === 'update') {
        if (!TT[r.t]) TT[r.t] = { state: 'running', lastLsn: 0 };
        TT[r.t].lastLsn = r.lsn;
        if (DPT[r.item] === undefined || DPT[r.item] > r.lsn) DPT[r.item] = r.lsn;
        trace.push({
          lsn: r.lsn, kind: 'update', t: r.t, item: r.item,
          detail: '更新 ' + r.item + '（' + r.old + ' → ' + r.new + '）→ ' +
            'DPT 记下「' + r.item + ' 这张页脏了，最早的未落盘修改在 LSN ' + DPT[r.item] + '」；' +
            'TT 里 ' + r.t + ' 的 lastLsn 推进到这个 LSN。'
        });
      } else if (r.type === 'commit') {
        TT[r.t] = { state: 'committed', lastLsn: r.lsn };
        trace.push({
          lsn: r.lsn, kind: 'commit', t: r.t,
          detail: r.t + ' 提交 → TT 里改成「已提交」，**它就从 Undo 名单里出去了**。' +
            '但留意：它**不会**从脏页表里消失 —— 已提交事务的修改同样可能还在内存里没落盘，' +
            'Redo 阶段照样得重做。'
        });
      } else if (r.type === 'abort') {
        TT[r.t] = { state: 'aborted', lastLsn: r.lsn };
        trace.push({
          lsn: r.lsn, kind: 'abort', t: r.t,
          detail: r.t + ' 回滚结束 → 记「已回滚」。它的修改已经被它自己的回滚程序撤销过了，' +
            '恢复时不用再管它。'
        });
      } else if (r.type === 'clr') {
        if (!TT[r.t]) TT[r.t] = { state: 'running', lastLsn: 0 };
        TT[r.t].lastLsn = r.lsn;
        if (DPT[r.item] === undefined || DPT[r.item] > r.lsn) DPT[r.item] = r.lsn;
        trace.push({
          lsn: r.lsn, kind: 'clr', t: r.t, item: r.item,
          detail: '一条 CLR（补偿记录）：' + r.t + ' 的 ' + r.item +
            ' 已经被撤回过一次。它存在的唯一理由就是防「撤销到一半又崩了」—— ' +
            '下次恢复看到 CLR，就知道这条不用重做、更不能撤第二遍。'
        });
      }
    }

    var undoList = Object.keys(TT).filter(function (k) { return TT[k].state === 'running'; }).sort();
    var recLsns = Object.keys(DPT).map(function (k) { return DPT[k]; });
    var redoStart = recLsns.length ? Math.min.apply(null, recLsns) : (log.length + 1);

    return {
      TT: TT, DPT: DPT, undoList: undoList, redoStart: redoStart,
      startLsn: startLsn, ckpt: ckpt, trace: trace,
      scanned: Math.max(0, log.length - startLsn + 1)
    };
  }

  /** 这个事务最后是提交还是回滚（都没有就是没结束） */
  function endStateOf(log, name) {
    var s = 'running';
    log.forEach(function (r) {
      if (r.t !== name) return;
      if (r.type === 'commit') s = 'committed';
      if (r.type === 'abort') s = 'aborted';
    });
    return s;
  }

  /**
   * Redo：从 redoStart 开始把更新重放一遍。
   * 判据是 recLSN(item) <= LSN(record) 才重做 —— 否则说明这张页在磁盘上
   * 已经比这条记录还新（页早就落盘了），跳过即可。
   * 重做本身是幂等的（直接把值设成 new），所以即使多做了也无害。
   */
  function redo(log, redoStart, baseDisk, dpt) {
    var state = JSON.parse(JSON.stringify(baseDisk));
    var trace = [];
    for (var j = redoStart - 1; j < log.length; j++) {
      var r = log[j];
      if (r.type !== 'update' && r.type !== 'clr') continue;
      var recLsn = dpt[r.item];
      if (recLsn === undefined) continue;
      if (recLsn > r.lsn) {
        trace.push({
          lsn: r.lsn, kind: 'skip', item: r.item, t: r.t,
          state: JSON.parse(JSON.stringify(state)),
          detail: '跳过 LSN ' + r.lsn + '（' + r.t + ' 改 ' + r.item + '）：' +
            'recLSN(' + r.item + ') = ' + recLsn + ' > ' + r.lsn +
            '，说明是在这条记录**之后**这张页才变脏的，也就是说它早就落盘了，' +
            '磁盘上的值已经比这条更新还新，不必重做。'
        });
        continue;
      }
      var before = state[r.item];
      state[r.item] = r.new;
      trace.push({
        lsn: r.lsn, kind: 'redo', t: r.t, item: r.item, from: before, to: r.new,
        state: JSON.parse(JSON.stringify(state)),
        detail: '重做 LSN ' + r.lsn + '：' + r.item + ' ' + before + ' → ' + r.new + '。' +
          (endStateOf(log, r.t) === 'committed'
            ? '（' + r.t + ' 已提交，这条本来就该恢复。）'
            : '（**' + r.t + ' 并没有提交，这条照样要重做** —— repeating history。' +
              '它会在 Undo 阶段被撤回去。）')
      });
    }
    return { state: state, trace: trace };
  }

  /**
   * Undo：把所有未提交事务的修改撤掉。
   * 用「永远先撤 lastLsn 最大的那个」来实现全局反向扫描 ——
   * lastLsn 就是「这个事务最后的动静发生在哪」，谁的动静最靠后谁先撤。
   * 每撤一条写一条 CLR，然后沿着 prevLsn 链继续往回。
   *
   * 【这套「写回 old 值」的物理回滚为什么是对的 —— 它有个前提】
   *   前提是：**同一个数据项的多个写事务是串行的**，也就是模块三那套行锁
   *   （严格 2PL）真的在起作用。有了它，「日志里同一 item 的更新序列」就等于
   *   「这些事务依次独占改它的顺序」，于是反向逐条写回 old，走到的恰好是
   *   「最后一个已提交事务留下的值」。
   *
   *   要是没有这个前提，物理回滚是会出错的。举个反例：T2 写 A = 217（未提交），
   *   T3 紧接着写 A = 138 并提交，最后崩溃。这时撤 T2 那条会把 A 写回 217 之前
   *   的 100 —— 把 T3 已经提交的 138 一起擦掉了。所以：**undo 的正确性不是
   *   日志自己给的，是锁给的。** 这一点在讲 ARIES 时几乎总被跳过，但它才是
   *   整套恢复机制能成立的地基。
   */
  function undo(log, undoList, tt, afterRedo) {
    var state = JSON.parse(JSON.stringify(afterRedo));
    var trace = [];
    var cursor = {};
    undoList.forEach(function (t) { cursor[t] = tt[t] ? tt[t].lastLsn : 0; });

    var clrLsn = log.length + 1;
    var clrs = [];
    var guard = 0;

    while (guard++ < 500) {
      var alive = Object.keys(cursor).filter(function (t) { return cursor[t] > 0; });
      if (!alive.length) break;
      alive.sort(function (a, b) { return cursor[b] - cursor[a]; });
      var t = alive[0];
      var lsn = cursor[t];
      var rec = log[lsn - 1];
      var before, clr;

      if (rec && rec.type === 'update' && rec.t === t) {
        before = state[rec.item];
        state[rec.item] = rec.old;
        clr = {
          lsn: clrLsn++, type: 'clr', t: t, item: rec.item,
          old: before, new: rec.old, undoNextLsn: rec.prevLsn || 0
        };
        clrs.push(clr);
        trace.push({
          lsn: rec.lsn, kind: 'undo', t: t, item: rec.item, from: before, to: rec.old,
          state: JSON.parse(JSON.stringify(state)),
          clr: { lsn: clr.lsn, item: clr.item, to: clr.new, undoNextLsn: clr.undoNextLsn },
          detail: '撤销 ' + t + ' 在 LSN ' + rec.lsn + ' 对 ' + rec.item + ' 的修改：' +
            before + ' → ' + rec.old + '（写回的正是那条日志里记下的旧值 ' + rec.old + '）。\n' +
            '同时补一条 **CLR**（LSN ' + clr.lsn + '）：{ 已撤销 ' + rec.item +
            '，恢复到 ' + rec.old + '，下一条该撤 LSN ' + clr.undoNextLsn + ' }。' +
            '万一这时再崩一次，恢复程序看到 CLR 就知道这条已经撤过，不会撤第二遍。'
        });
        cursor[t] = rec.prevLsn || 0;
      } else {
        /* 不是这个事务的 update（可能是它的 begin）→ 沿 prevLsn 继续往回 */
        cursor[t] = (rec && rec.prevLsn) ? rec.prevLsn : 0;
        if (cursor[t]) {
          trace.push({
            lsn: lsn, kind: 'walk', t: t,
            state: JSON.parse(JSON.stringify(state)),
            detail: 'LSN ' + lsn + ' 不是 ' + t + ' 的数据操作（' +
              (rec ? rec.type : '?') + '），不撤它，顺着这条记录的 prevLsn 跳到 LSN ' +
              cursor[t] + ' 继续。'
          });
        }
      }

      if (!cursor[t]) {
        trace.push({
          lsn: lsn, kind: 'abort', t: t,
          state: JSON.parse(JSON.stringify(state)),
          detail: t + ' 的所有修改都撤干净了 → 在日志里补一条 abort 记录，' +
            '这个事务到此彻底结束。'
        });
        delete cursor[t];
      }
    }

    return { state: state, trace: trace, clrs: clrs, nextLsn: clrLsn };
  }

  /**
   * 「正确结果」的参照实现：把日志里所有**属于已提交事务**的更新，
   * 按日志顺序依次应用到初始值上。
   * （因为有行锁，同一数据项的多个写事务，其提交顺序必然与写的顺序一致，
   *   所以「按日志顺序应用」和「按提交顺序应用」在最终值上等价。）
   */
  function expectedAfterRecovery(log, initial) {
    var st = JSON.parse(JSON.stringify(initial));
    var committed = {};
    log.forEach(function (r) {
      if (r.type === 'commit') committed[r.t] = true;
      if (r.type === 'abort') committed[r.t] = false;
    });
    log.forEach(function (r) {
      if (r.type === 'update' && committed[r.t]) st[r.item] = r.new;
    });
    return st;
  }

  /** 完整的 ARIES 恢复 */
  function recover(log, baseDisk, opts) {
    opts = opts || {};
    var a = analysis(log, opts);
    var diskBefore = JSON.parse(JSON.stringify(baseDisk));
    var rd = redo(log, a.redoStart, baseDisk, a.DPT);
    var un = undo(log, a.undoList, a.TT, rd.state);
    return {
      analysis: a,
      redo: rd,
      undo: un,
      final: un.state,
      diskBefore: diskBefore,
      logDisk: log,
      finalExpected: expectedAfterRecovery(log, opts.initial || baseDisk)
    };
  }

  /* ========================================================================
   * ⑥ 预设算例
   * ====================================================================== */

  /* RC 与 RR 用**完全一样**的剧本。这是故意的：
     隔离级别一换结果就变，才说明差别真的出在快照策略上 ——
     而不是因为两个剧本本来就写得不一样。 */
  var SNAP_SCRIPT = [
    { op: 'begin', t: 'T1' },
    { op: 'begin', t: 'T2' },
    { op: 'write', t: 'T1', item: 'A', value: 200 },
    { op: 'read', t: 'T2', item: 'A' },        /* ① T1 未提交时读一次 */
    { op: 'commit', t: 'T1' },
    { op: 'read', t: 'T2', item: 'A' },        /* ② T1 提交之后再读一次 */
    { op: 'commit', t: 'T2' }
  ];

  /* ARIES 的完整剧本。下面的编号是**日志记录**的 LSN —— 注意 flushPage 和
     flushLog 自己并不写日志，所以它们不占编号（这个坑第一次数编号时踩过）：
       1 begin T1
       2 update T1 A 100→110
       3 commit T1            ← 提交 → 整段日志刷盘
       · flushPage A          （无日志）A 落盘＝110，A 从脏页表移出，WAL 检查通过
       4 begin T2
       5 update T2 B 200→220
       6 ckpt                 ← TT = {T2: lastLsn 5}，DPT = {B: 5}
       7 begin T3
       8 update T3 C 300→330
       9 update T2 A 110→120
       · flushLog             （无日志）让崩溃前日志全部落盘，好让 Undo 有活干
       crash
     于是：Undo 名单 = [T2, T3]，Redo 起点 = min(5,8,9) = 5。 */
  var ARIES_SCRIPT = [
    { op: 'begin', t: 'T1' },
    { op: 'update', t: 'T1', item: 'A', value: 110 },
    { op: 'commit', t: 'T1' },
    { op: 'flushPage', item: 'A' },
    { op: 'begin', t: 'T2' },
    { op: 'update', t: 'T2', item: 'B', value: 220 },
    { op: 'ckpt' },
    { op: 'begin', t: 'T3' },
    { op: 'update', t: 'T3', item: 'C', value: 330 },
    { op: 'update', t: 'T2', item: 'A', value: 120 },
    { op: 'flushLog' },
    { op: 'crash' }
  ];

  var PRESETS = {
    /* ---------------- MVCC ---------------- */
    rcSnap: {
      name: 'RC：每条语句都新建快照',
      kind: 'mvcc', level: 'RC', initial: { A: 100 },
      desc: 'T1 改了 A 还没提交时，T2 第一次读；T1 提交后，T2 再读一次。' +
            'RC 每条语句都新建一个 Read View，所以第二次读就看见了 T1 的提交 —— ' +
            '同一个事务里同一条记录的两次读结果不一样，这就是「不可重复读」。',
      script: SNAP_SCRIPT
    },
    rrSnap: {
      name: 'RR：整个事务共用一个快照',
      kind: 'mvcc', level: 'RR', initial: { A: 100 },
      desc: '**剧本和 RC 一模一样，只把隔离级别换成可重复读。**' +
            'RR 只用第一次读时建的那一个 Read View，所以 T1 提交与否跟 T2 无关 —— ' +
            '两次读都是 100。把这一页和上一页并排看，差别只有一行代码。',
      script: SNAP_SCRIPT
    },
    versionChain: {
      name: '版本链：一条数据怎么会同时有四个值',
      kind: 'mvcc', level: 'RR', initial: { A: 100 },
      desc: 'T1 改成 110 并提交，T2 改成 220（未提交），T3 改成 330（未提交）。' +
            'T4 此时开始读 —— 它得沿链回退两格才找到自己该看的那个版本。' +
            '之后 T2、T3 陆续提交，链首已经变成 330，而 T4 三次读到的**始终是 110**。',
      script: [
        { op: 'begin', t: 'T1' },
        { op: 'write', t: 'T1', item: 'A', value: 110 },
        { op: 'commit', t: 'T1' },
        { op: 'begin', t: 'T2' },
        { op: 'write', t: 'T2', item: 'A', value: 220 },
        { op: 'begin', t: 'T3' },
        { op: 'write', t: 'T3', item: 'A', value: 330 },
        { op: 'begin', t: 'T4' },
        { op: 'read', t: 'T4', item: 'A' },      /* 回退 2 格 → 110 */
        { op: 'commit', t: 'T2' },
        { op: 'read', t: 'T4', item: 'A' },      /* 仍然 110 */
        { op: 'commit', t: 'T3' },
        { op: 'read', t: 'T4', item: 'A' },      /* 仍然 110 */
        { op: 'commit', t: 'T4' }
      ]
    },
    currentRead: {
      name: '快照读 vs 当前读：同一条记录，两个答案',
      kind: 'mvcc', level: 'RR', initial: { A: 100 },
      desc: 'T1 把 A 改成 200 但没提交。T2 先做一次普通 SELECT（快照读）拿到 100，' +
            '再做一次 SELECT ... FOR UPDATE（当前读）却被 T1 的行锁挡住。' +
            'T1 提交后 T2 的当前读拿到 200，可它自己的快照读**仍然是 100** —— ' +
            '一个事务里两个值并存，而且**两个都对**。',
      script: [
        { op: 'begin', t: 'T1' },
        { op: 'write', t: 'T1', item: 'A', value: 200 },
        { op: 'begin', t: 'T2' },
        { op: 'read', t: 'T2', item: 'A' },         /* 快照读 → 100 */
        { op: 'currentRead', t: 'T2', item: 'A' },  /* 当前读 → 被挡住 */
        { op: 'commit', t: 'T1' },
        { op: 'currentRead', t: 'T2', item: 'A' },  /* 当前读 → 200 */
        { op: 'read', t: 'T2', item: 'A' },         /* 快照读 → 还是 100 */
        { op: 'commit', t: 'T2' }
      ]
    },

    /* ---------------- WAL 与恢复 ---------------- */
    walBasic: {
      name: 'WAL：日志先落盘，数据页慢慢来',
      kind: 'wal', initial: { A: 100, B: 200 },
      desc: 'T1 把 A 改成 110 并提交（提交时日志刷盘），T2 又把 A 改成 120 但没提交，' +
            '随后崩溃。数据页一张都没落盘 —— 但没关系：Redo 会把日志里的两条更新都重放出来' +
            '（A 一度变成 120），Undo 再把 T2 那条撤回去，最后恰好是 T1 提交的 110。',
      script: [
        { op: 'begin', t: 'T1' },
        { op: 'update', t: 'T1', item: 'A', value: 110 },
        { op: 'commit', t: 'T1' },
        { op: 'begin', t: 'T2' },
        { op: 'update', t: 'T2', item: 'A', value: 120 },
        { op: 'flushLog' },
        { op: 'crash' }
      ]
    },
    walNoWal: {
      name: '不守 WAL 会怎样：数据页抢跑',
      kind: 'wal', initial: { A: 100, B: 200 },
      desc: 'T1 把 A 改成 110，改了**但没有提交**，然后把数据页刷了盘 —— ' +
            '而描述这次修改的日志还躺在缓冲区里。接着崩溃。' +
            '磁盘上 A 变成了 110，可日志文件是空的。恢复程序看了一圈，' +
            '无事可做，只好原样保留 —— 一个从未提交的值，就这样永久留在了库里。',
      script: [
        { op: 'begin', t: 'T1' },
        { op: 'update', t: 'T1', item: 'A', value: 110 },
        { op: 'flushPage', item: 'A' },     /* ← 故意违反 WAL */
        { op: 'crash' }
      ]
    },
    ariesFull: {
      name: 'ARIES 三阶段恢复（带检查点）',
      kind: 'wal', initial: { A: 100, B: 200, C: 300 },
      desc: 'T1 改 A 提交、T2 改 B（未提交）、T3 改 C（未提交）、T2 又改了 A。' +
            '中间有一次检查点。崩溃之后，Analysis 从检查点往后扫，Redo 从最早的 recLSN 开始' +
            '把更新全部重放（**含两个未提交事务的**），Undo 再按 prevLsn 链把它们逐条撤干净。' +
            '最后得到的结果，应当恰好等于「T1 提交的那一份」。',
      script: ARIES_SCRIPT
    },
    ariesNoCkpt: {
      name: '对照：没有检查点要扫多少',
      kind: 'wal', initial: { A: 100, B: 200, C: 300 }, ignoreCkpt: true,
      desc: '**日志内容一个字节都没变**，只是让恢复程序假装没看见那个检查点。' +
            '于是 Analysis 只能从 LSN 1 从头扫 —— 扫描条数立刻变多。' +
            '把这一页和上一页并排看，就知道检查点省掉的到底是多少活儿。',
      script: ARIES_SCRIPT
    }
  };

  /* ========================================================================
   * ⑦ 统一入口
   * ====================================================================== */

  function run(presetKey, opts) {
    opts = opts || {};
    var p = PRESETS[presetKey];
    if (!p) throw new Error('未知算例：' + presetKey);
    var r;

    if (p.kind === 'mvcc') {
      r = mvccSim(p.script, { initial: p.initial, level: p.level });
    } else {
      r = walSim(p.script, { initial: p.initial, ignoreCkpt: !!p.ignoreCkpt });
    }

    r.preset = presetKey;
    r.presetName = p.name;
    r.presetDesc = p.desc;
    r.kind = p.kind;
    return r;
  }

  root.MvccEngine = {
    PRESETS: PRESETS,
    RULES: RULES,
    TXN_STATE: TXN_STATE,
    run: run,
    mvccSim: mvccSim,
    walSim: walSim,
    makeView: makeView,
    checkVersion: checkVersion,
    readRow: readRow,
    writeRow: writeRow,
    chainOf: chainOf,
    LogWriter: LogWriter,
    analysis: analysis,
    redo: redo,
    undo: undo,
    recover: recover,
    expectedAfterRecovery: expectedAfterRecovery,
    endStateOf: endStateOf
  };

})(typeof window !== 'undefined' ? window : this);

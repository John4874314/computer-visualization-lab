/**
 * 分布式系统可视化 —— 集群与一致性引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 明确划定范围，不贪大：
 *
 *   做：3-5 节点的集群模拟，真实跑 Raft 风格的选主 + 日志复制 + 网络分区。
 *       每个节点有 term / 角色 / 日志，消息真的在节点间传递，能复现
 *       「脑裂」「日志冲突」「多数派提交」这些核心现象。
 *
 *   不做：真实网络、持久化、快照、成员变更、多数据中心。
 *       这些工程细节不适合在一张网页里讲清，硬做只会变成半成品。
 *
 * 三个模块：
 *   (a) 一致性模型：线性一致 / 顺序一致 / 因果一致 / 最终一致，用一个
 *       「读到的值对不对」的判定器区分它们
 *   (b) 选主与复制：Raft 的 RequestVote / AppendEntries，逐 tick 推进
 *   (c) 分区与 CAP：切断网络，看哪一侧能选出主、哪一侧拒绝写入
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、节点与集群
     ============================================================ */

  var ROLE = {
    FOLLOWER: 'follower',
    CANDIDATE: 'candidate',
    LEADER: 'leader'
  };

  /**
   * 创建一个节点。
   * 日志用数组表示，每项 { term, index, cmd }。index 从 1 开始（0 是哨兵）。
   */
  function createNode(id, totalNodes) {
    return {
      id: id,
      role: ROLE.FOLLOWER,
      term: 0,
      votedFor: null,
      /* 日志：第 0 项是哨兵，term=0 */
      log: [{ term: 0, index: 0, cmd: null }],
      commitIndex: 0,
      lastApplied: 0,
      /* 已应用的键值（状态机） */
      kv: {},
      /* 选举超时计数（tick），初始随机错开，避免同时竞选 */
      electionTimer: 5 + (id * 3) % 7,
      electionTimeout: 10,
      /* 心跳超时 */
      heartbeatTimer: 0,
      alive: true,
      /* 收到的票数（candidate 用） */
      votes: 0
    };
  }

  function createCluster(n) {
    var nodes = [];
    for (var i = 0; i < n; i++) nodes.push(createNode(i, n));
    return {
      n: n,
      nodes: nodes,
      tick: 0,
      /* 分区：partitions 是 节点 id 的数组的数组，null 表示全连通 */
      partitions: null,
      /* 网络是否完全断开 */
      isolated: {},
      /* 事件日志 */
      events: []
    };
  }

  /** 两个节点之间能不能通信（考虑分区） */
  function canTalk(cluster, a, b) {
    if (a === b) return true;
    if (cluster.isolated[a] || cluster.isolated[b]) return false;
    if (!cluster.partitions) return true;

    var pa = -1, pb = -1;
    cluster.partitions.forEach(function (group, gi) {
      group.forEach(function (id) {
        if (id === a) pa = gi;
        if (id === b) pb = gi;
      });
    });
    /* 同一个分区内才能通信 */
    return pa >= 0 && pa === pb;
  }

  /** 多数派大小 */
  function majority(n) {
    return Math.floor(n / 2) + 1;
  }

  /* ============================================================
     二、Raft 选主与复制（简化版）
     ============================================================ */

  /**
   * 推进一个 tick。
   *
   * 每个 tick 做的事：
   *   1. 所有节点计时器减一
   *   2. follower 超时 → 变成 candidate，term+1，给自己投票，请求投票
   *   3. candidate 收到足够票 → 变成 leader
   *   4. leader 每 tick 发心跳（AppendEntries 空包）
   *   5. leader 复制未提交的日志
   */
  function stepCluster(cluster) {
    cluster.tick++;
    var ev = [];

    /* --- 1. 计时器 --- */
    cluster.nodes.forEach(function (nd) {
      if (!nd.alive) return;
      if (nd.role === ROLE.LEADER) {
        nd.heartbeatTimer++;
      } else {
        nd.electionTimer--;
      }
    });

    /* --- 2. follower 超时 → candidate --- */
    cluster.nodes.forEach(function (nd) {
      if (!nd.alive) return;
      if (nd.role === ROLE.FOLLOWER && nd.electionTimer <= 0) {
        nd.role = ROLE.CANDIDATE;
        nd.term++;
        nd.votedFor = nd.id;
        nd.votes = 1;
        nd.electionTimer = nd.electionTimeout;
        ev.push({
          type: 'campaign',
          node: nd.id,
          term: nd.term,
          text: '节点 ' + nd.id + ' 超时，开始竞选（term ' + nd.term + '）'
        });
      }
    });

    /* --- 3. 投票 --- */
    cluster.nodes.forEach(function (nd) {
      if (!nd.alive || nd.role !== ROLE.CANDIDATE) return;

      cluster.nodes.forEach(function (peer) {
        if (!peer.alive || peer.id === nd.id) return;
        if (!canTalk(cluster, nd.id, peer.id)) return;

        /* 投票条件：对方 term 比自己大，且自己还没投票，且对方日志不比自己旧 */
        if (nd.term > peer.term && peer.votedFor === null) {
          var upToDate = lastLogTerm(nd) >= lastLogTerm(peer) &&
            lastLogIndex(nd) >= lastLogIndex(peer);
          if (upToDate) {
            peer.term = nd.term;
            peer.votedFor = nd.id;
            peer.electionTimer = peer.electionTimeout;  /* 重置超时 */
            nd.votes++;
            ev.push({
              type: 'vote',
              from: peer.id,
              to: nd.id,
              term: nd.term,
              text: '节点 ' + peer.id + ' 投票给 ' + nd.id
            });
          }
        }
      });

      /* 顺便检查能不能上位 */
      if (nd.votes >= majority(cluster.n)) {
        nd.role = ROLE.LEADER;
        ev.push({
          type: 'elect',
          node: nd.id,
          term: nd.term,
          text: '节点 ' + nd.id + ' 得到 ' + nd.votes + '/' + cluster.n +
            ' 票，成为 leader'
        });
      }
    });

    /* --- 4 & 5. leader 心跳 + 复制 --- */
    cluster.nodes.forEach(function (nd) {
      if (!nd.alive || nd.role !== ROLE.LEADER) return;
      if (nd.heartbeatTimer < 2) return;
      nd.heartbeatTimer = 0;

      cluster.nodes.forEach(function (peer) {
        if (!peer.alive || peer.id === nd.id) return;
        if (!canTalk(cluster, nd.id, peer.id)) return;

        /* 只能给 term 不比自己大的节点复制 */
        if (peer.term > nd.term) {
          /* 对方 term 更高：自己退位 */
          nd.role = ROLE.FOLLOWER;
          nd.term = peer.term;
          nd.votedFor = null;
          ev.push({
            type: 'stepdown',
            node: nd.id,
            term: peer.term,
            text: '节点 ' + nd.id + ' 发现更高 term，退位'
          });
          return;
        }

        peer.term = nd.term;
        peer.role = ROLE.FOLLOWER;
        peer.electionTimer = peer.electionTimeout;

        /* 复制日志：把 leader 的日志补齐到 peer */
        var appended = replicateLog(nd, peer);
        if (appended > 0) {
          ev.push({
            type: 'replicate',
            from: nd.id,
            to: peer.id,
            count: appended,
            text: '节点 ' + nd.id + ' → ' + peer.id + ' 追加 ' + appended + ' 条日志'
          });
        }
      });

      /* 提交：leader 看自己日志被多少节点持有 */
      advanceCommit(cluster, nd, ev);
    });

    cluster.events = cluster.events.concat(ev);
    if (cluster.events.length > 200) {
      cluster.events = cluster.events.slice(-200);
    }
    return ev;
  }

  function lastLogIndex(nd) {
    return nd.log.length - 1;
  }

  function lastLogTerm(nd) {
    return nd.log[nd.log.length - 1].term;
  }

  /**
   * 把 leader 的日志同步给 follower。
   * 简化策略：从 follower 的末尾开始，找第一个 term 匹配的位置，之后全部覆盖。
   * 真实 Raft 有 nextIndex / matchIndex 的逐步回退，这里做了简化。
   */
  function replicateLog(leader, follower) {
    var count = 0;

    /* 找到最后一个 term 匹配的位置 */
    var match = 0;
    var minLen = Math.min(leader.log.length, follower.log.length);
    for (var i = 1; i < minLen; i++) {
      if (leader.log[i].term === follower.log[i].term) match = i;
      else break;
    }

    /* 如果 follower 有冲突日志，截断 */
    if (follower.log.length > match + 1) {
      follower.log = follower.log.slice(0, match + 1);
    }

    /* 追加 leader 后面的日志 */
    for (var j = match + 1; j < leader.log.length; j++) {
      if (follower.log[j] && follower.log[j].term === leader.log[j].term) continue;
      follower.log[j] = {
        term: leader.log[j].term,
        index: j,
        cmd: leader.log[j].cmd
      };
      count++;
    }

    /* 推进 follower 的 commitIndex。
       这里有个顺序陷阱：stepCluster 里「复制」先于「leader 提交」，
       所以复制发生时 leader.commitIndex 还是旧值 —— follower 拿不到新提交点。
       解法：只有当 follower 在 leader 的 commitIndex 位置上的日志 term 匹配时，
       才把 commitIndex 推上去。下一拍心跳时自然就会追上。
       第一版只写了 `follower.commitIndex = min(follower, leader)` 且没校验 term，
       导致 follower 永远不应用已提交的日志、状态机里只有 leader 有值。 */
    if (leader.commitIndex > follower.commitIndex) {
      var ci = leader.commitIndex;
      if (follower.log[ci] && leader.log[ci] &&
        follower.log[ci].term === leader.log[ci].term) {
        follower.commitIndex = ci;
      }
    }
    applyCommitted(follower);

    return count;
  }

  /** leader 推进 commitIndex：某条日志被多数派持有时才算提交 */
  function advanceCommit(cluster, leader, ev) {
    for (var idx = leader.log.length - 1; idx > leader.commitIndex; idx--) {
      var holders = 0;
      cluster.nodes.forEach(function (nd) {
        if (!nd.alive) return;
        if (nd.log[idx] && nd.log[idx].term === leader.log[idx].term) holders++;
      });

      if (holders >= majority(cluster.n)) {
        var oldCommit = leader.commitIndex;
        leader.commitIndex = idx;
        applyCommitted(leader);

        if (idx > oldCommit) {
          ev.push({
            type: 'commit',
            node: leader.id,
            index: idx,
            text: '索引 ' + idx + ' 被 ' + holders + '/' + cluster.n +
              ' 持有，提交'
          });
        }
        break;
      }
    }
  }

  /** 把已提交的日志应用到状态机 */
  function applyCommitted(nd) {
    while (nd.lastApplied < nd.commitIndex) {
      nd.lastApplied++;
      var entry = nd.log[nd.lastApplied];
      if (entry && entry.cmd) {
        nd.kv[entry.cmd.key] = entry.cmd.value;
      }
    }
  }

  /**
   * 客户端写入：把命令追加到 leader 日志。
   * 若没有 leader，或 leader 联系不上多数派，写入失败 —— 这是 CAP 里的 C。
   */
  function clientWrite(cluster, key, value) {
    var leader = null;
    cluster.nodes.forEach(function (nd) {
      if (nd.alive && nd.role === ROLE.LEADER) leader = nd;
    });

    if (!leader) {
      return { ok: false, error: '没有 leader，写入被拒绝（避免脑裂写）' };
    }

    /* 检查 leader 能不能联系到多数派 —— 联系不上就不能提交，等于写不进 */
    var reachable = 1;
    cluster.nodes.forEach(function (nd) {
      if (!nd.alive || nd.id === leader.id) return;
      if (canTalk(cluster, leader.id, nd.id)) reachable++;
    });

    if (reachable < majority(cluster.n)) {
      return {
        ok: false,
        error: 'leader 只能联系到 ' + reachable + '/' + cluster.n +
          ' 个节点，达不到多数派 ' + majority(cluster.n) + '，写入无法提交'
      };
    }

    var idx = leader.log.length;
    leader.log.push({
      term: leader.term,
      index: idx,
      cmd: { key: key, value: value }
    });

    return {
      ok: true,
      leader: leader.id,
      index: idx,
      note: '已追加到节点 ' + leader.id + ' 的日志索引 ' + idx + '，等待多数派确认'
    };
  }

  /* ============================================================
     三、一致性模型
     ============================================================ */

  var CONSISTENCY_MODELS = [
    {
      id: 'linearizable',
      name: '线性一致（Linearizable）',
      desc: '任何读都能读到「最近一次已完成的写」。等价于所有操作有一个全局全序，' +
        '且与真实时间一致。',
      strict: 3
    },
    {
      id: 'sequential',
      name: '顺序一致（Sequential）',
      desc: '所有进程看到的操作顺序一致，但不要求与真实时间对齐 —— ' +
        '某个进程可能读到较旧的值。',
      strict: 2
    },
    {
      id: 'causal',
      name: '因果一致（Causal）',
      desc: '有因果关系的操作必须有序，无因果关系的可以乱序。' +
        '这是「因果+」的基础。',
      strict: 1
    },
    {
      id: 'eventual',
      name: '最终一致（Eventual）',
      desc: '只要不再有新写入，所有副本最终会收敛到同一个值。' +
        '中间过程随便乱。',
      strict: 0
    }
  ];

  /**
   * 判定一组读操作在某个模型下是否合法。
   *
   * @param {number} strictness 模型严格度（0-3）
   * @param {Array} history     [{ type:'write'|'read', key, value, time }]
   */
  function checkHistory(strictness, history) {
    var violations = [];
    var latestWrite = {};   /* key -> {value, time} */
    var writeOrder = [];    /* 按时间排序的写 */

    history.forEach(function (op) {
      if (op.type === 'write') {
        latestWrite[op.key] = { value: op.value, time: op.time };
        writeOrder.push(op);
      }
    });

    history.forEach(function (op) {
      if (op.type !== 'read') return;

      var latest = latestWrite[op.key];

      if (strictness >= 3) {
        /* 线性一致：读到的时间不能早于该值的写入时间 */
        if (latest && op.time > latest.time && op.value !== latest.value) {
          violations.push({
            op: op,
            reason: '线性一致要求读到最新值 ' + latest.value +
              '，实际读到 ' + op.value
          });
        }
      } else if (strictness >= 2) {
        /* 顺序一致：读到的值必须是某个「已发生」的写，不能凭空 */
        var existed = writeOrder.some(function (w) {
          return w.key === op.key && w.value === op.value && w.time <= op.time;
        });
        if (!existed && op.value !== undefined) {
          violations.push({
            op: op,
            reason: '顺序一致要求读到的值曾经被写入过'
          });
        }
      } else if (strictness >= 1) {
        /* 因果一致：只检查「自己写的自己读不到」这种因果倒置 */
        var ownWrites = history.filter(function (h) {
          return h.type === 'write' && h.key === op.key &&
            h.time < op.time && h.client === op.client;
        });
        ownWrites.forEach(function (w) {
          if (op.time > w.time && op.value !== w.value) {
            /* 除非中间有别的写覆盖 */
            var overwritten = history.some(function (h) {
              return h.type === 'write' && h.key === op.key &&
                h.time > w.time && h.time < op.time;
            });
            if (!overwritten) {
              violations.push({
                op: op,
                reason: '因果一致要求读到自己之前的写 ' + w.value +
                  '，实际读到 ' + op.value
              });
            }
          }
        });
      }
      /* strictness 0（最终一致）不做检查 */
    });

    return {
      strictness: strictness,
      legal: violations.length === 0,
      violations: violations
    };
  }

  /* ============================================================
     四、CAP 演示数据
     ============================================================ */

  /**
   * 分区场景：把集群切成两组，看两侧的行为。
   * 返回两侧各自的「能不能选主」「能不能写」。
   */
  function partitionScenario(cluster, groupA, groupB) {
    cluster.partitions = [groupA, groupB];

    var result = {
      groups: [],
      majoritySize: majority(cluster.n)
    };

    [groupA, groupB].forEach(function (group, gi) {
      var canElect = group.length >= majority(cluster.n);
      result.groups.push({
        index: gi,
        nodes: group,
        size: group.length,
        canElect: canElect,
        /** 这一侧能否接受写入（需要多数派） */
        canWrite: canElect,
        note: canElect
          ? group.length + ' 个节点 ≥ 多数派 ' + majority(cluster.n) + '，可以选主并接受写入'
          : group.length + ' 个节点 < 多数派 ' + majority(cluster.n) + '，选不出主，拒绝写入'
      });
    });

    return result;
  }

  /* ============================================================
     五、导出
     ============================================================ */

  global.DistAlgorithms = {
    ROLE: ROLE,
    createNode: createNode,
    createCluster: createCluster,
    canTalk: canTalk,
    majority: majority,
    stepCluster: stepCluster,
    lastLogIndex: lastLogIndex,
    lastLogTerm: lastLogTerm,
    replicateLog: replicateLog,
    applyCommitted: applyCommitted,
    clientWrite: clientWrite,

    CONSISTENCY_MODELS: CONSISTENCY_MODELS,
    checkHistory: checkHistory,

    partitionScenario: partitionScenario
  };

})(typeof window !== 'undefined' ? window : globalThis);

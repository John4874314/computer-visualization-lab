/**
 * 分布式系统可视化 —— 算法层测试套件
 * ============================================================
 * 验证：
 *   一、集群基础：多数派、连通性判定
 *   二、选主：单节点/多节点竞选收敛，不会选出两个 leader
 *   三、日志复制：leader 日志被同步，多数派提交
 *   四、分区与 CAP：少数派一侧选不出主、拒绝写入
 *   五、一致性模型：四种模型的判定器确实能区分历史
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ALGO_DIR = path.resolve(__dirname, '../../01-源码/js/algorithms');

let pass = 0, fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name + (detail ? '  →  ' + detail : ''));
    console.log('  ✗ ' + name + (detail ? '  →  ' + detail : ''));
  }
}
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}

const sb = {
  window: {}, console, Math, JSON, Array, Object, String, Number,
  isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp
};
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(
  fs.readFileSync(path.join(ALGO_DIR, 'cluster.js'), 'utf8'),
  sb, { filename: 'cluster.js' }
);
const D = sb.window.DistAlgorithms;

/* ============================================================
   一、集群基础
   ============================================================ */
section('一、集群基础');

(function () {
  check('3 节点多数派 = 2', D.majority(3) === 2, String(D.majority(3)));
  check('5 节点多数派 = 3', D.majority(5) === 3, String(D.majority(5)));
  check('4 节点多数派 = 3', D.majority(4) === 3, String(D.majority(4)));
  check('1 节点多数派 = 1', D.majority(1) === 1, String(D.majority(1)));

  const c = D.createCluster(3);
  check('创建 3 节点集群', c.nodes.length === 3);
  check('初始全是 follower',
    c.nodes.every(function (n) { return n.role === D.ROLE.FOLLOWER; }));
  check('初始 term 都是 0',
    c.nodes.every(function (n) { return n.term === 0; }));
  check('初始日志只有哨兵项',
    c.nodes.every(function (n) { return n.log.length === 1; }));
  check('节点 id 从 0 开始', c.nodes[0].id === 0 && c.nodes[2].id === 2);

  /* 选举超时错开，避免同时竞选 */
  var timeouts = c.nodes.map(function (n) { return n.electionTimer; });
  check('选举超时被错开（不是全相同）',
    new Set(timeouts).size > 1, timeouts.join(','));
})();

(function () {
  const c = D.createCluster(3);
  check('无分区时全连通', D.canTalk(c, 0, 1) && D.canTalk(c, 1, 2));
  check('自己和自己总能通', D.canTalk(c, 0, 0));

  c.partitions = [[0, 1], [2]];
  check('同分区内可通', D.canTalk(c, 0, 1) === true);
  check('跨分区不可通', D.canTalk(c, 0, 2) === false);
  check('跨分区反向也不可通', D.canTalk(c, 2, 0) === false);

  c.isolated[1] = true;
  check('被隔离的节点与谁都不可通', D.canTalk(c, 0, 1) === false);
})();

/* ============================================================
   二、选主
   ============================================================ */
section('二、选主');

(function () {
  /* 单节点集群：自己一票就是多数派 */
  const c = D.createCluster(1);
  for (var i = 0; i < 30; i++) D.stepCluster(c);
  check('单节点集群最终选出 leader',
    c.nodes[0].role === D.ROLE.LEADER, c.nodes[0].role);
  check('单节点 leader 的 term > 0', c.nodes[0].term > 0, String(c.nodes[0].term));
})();

(function () {
  /* 3 节点集群：跑够 tick 应当收敛到一个 leader */
  const c = D.createCluster(3);
  for (var i = 0; i < 60; i++) D.stepCluster(c);

  var leaders = c.nodes.filter(function (n) { return n.role === D.ROLE.LEADER; });
  check('3 节点集群选出恰好 1 个 leader', leaders.length === 1,
    leaders.length + ' 个');

  /* 同一 term 内不可能有两个 leader —— 这是 Raft 的安全性保证 */
  var terms = {};
  c.nodes.forEach(function (n) {
    if (n.role === D.ROLE.LEADER) {
      terms[n.term] = (terms[n.term] || 0) + 1;
    }
  });
  var maxSameTerm = Math.max.apply(null, Object.keys(terms).map(function (t) {
    return terms[t];
  }));
  check('同一 term 内最多一个 leader', maxSameTerm <= 1, JSON.stringify(terms));

  /* 所有节点最终认可同一个 leader 的 term */
  var maxTerm = Math.max.apply(null, c.nodes.map(function (n) { return n.term; }));
  check('leader 的 term 是集群里最高的',
    leaders[0].term === maxTerm, leaders[0].term + ' vs ' + maxTerm);
})();

(function () {
  /* 5 节点集群 */
  const c = D.createCluster(5);
  for (var i = 0; i < 80; i++) D.stepCluster(c);
  var leaders = c.nodes.filter(function (n) { return n.role === D.ROLE.LEADER; });
  check('5 节点集群选出恰好 1 个 leader', leaders.length === 1,
    leaders.length + ' 个');
})();

/* ============================================================
   三、日志复制
   ============================================================ */
section('三、日志复制');

(function () {
  const c = D.createCluster(3);
  /* 先选出 leader */
  for (var i = 0; i < 60; i++) D.stepCluster(c);
  var leader = c.nodes.filter(function (n) { return n.role === D.ROLE.LEADER; })[0];
  check('准备阶段：已有 leader', !!leader);

  /* 写入一条 */
  const w = D.clientWrite(c, 'x', 42);
  check('写入成功', w.ok === true, w.error || '');
  check('写入返回 leader id', w.leader === leader.id, String(w.leader));
  check('写入落在索引 1', w.index === 1, String(w.index));

  /* 推进几拍让日志复制 */
  for (var j = 0; j < 6; j++) D.stepCluster(c);

  /* 所有活着的节点都应当有这条日志 */
  var holders = c.nodes.filter(function (n) {
    return n.log[1] && n.log[1].cmd && n.log[1].cmd.key === 'x';
  });
  check('多数节点持有这条日志', holders.length >= 2,
    holders.length + '/' + c.nodes.length);

  /* leader 已提交 */
  check('leader 的 commitIndex >= 1', leader.commitIndex >= 1,
    String(leader.commitIndex));
  check('leader 的状态机已应用', leader.kv.x === 42, String(leader.kv.x));

  /* 回归断言：follower 也必须应用已提交的日志。
     这个 bug 是看截图发现的 —— 事件流说「5/5 持有，提交」，
     但状态机表里只有 leader 有值。根因是复制发生在提交之前，
     follower 拿不到新 commitIndex，且当时没校验 term。 */
  var applied = c.nodes.filter(function (n) { return n.kv.x === 42; });
  check('所有节点都应用了已提交的值（不只 leader）',
    applied.length === c.nodes.length,
    applied.length + '/' + c.nodes.length + ' 个节点有值');
  check('所有节点的 commitIndex 都 >= 1',
    c.nodes.every(function (n) { return n.commitIndex >= 1; }),
    c.nodes.map(function (n) { return n.id + ':' + n.commitIndex; }).join(' '));
})();

(function () {
  /* 没有 leader 时写入必须失败 */
  const c = D.createCluster(3);
  const w = D.clientWrite(c, 'y', 1);
  check('无 leader 时写入被拒绝', w.ok === false);
  check('拒绝原因提到 leader', /leader/.test(w.error), w.error);
})();

(function () {
  /* 空日志的节点与有日志的节点：复制应当补齐 */
  const a = D.createNode(0, 3);
  const b = D.createNode(1, 3);
  a.term = 2;
  a.log.push({ term: 1, index: 1, cmd: { key: 'k', value: 1 } });
  a.log.push({ term: 2, index: 2, cmd: { key: 'k', value: 2 } });

  const n = D.replicateLog(a, b);
  check('复制补齐 2 条日志', n === 2, String(n));
  check('follower 日志长度与 leader 一致', b.log.length === a.log.length,
    b.log.length + ' vs ' + a.log.length);
  check('日志内容一致',
    b.log[2].cmd.value === 2, JSON.stringify(b.log[2]));
})();

(function () {
  /* 冲突日志：follower 有 leader 没有的旧 term 项，应当被截断 */
  const a = D.createNode(0, 3);
  const b = D.createNode(1, 3);
  a.term = 3;
  a.log.push({ term: 1, index: 1, cmd: { key: 'k', value: 1 } });
  a.log.push({ term: 3, index: 2, cmd: { key: 'k', value: 3 } });

  b.log.push({ term: 1, index: 1, cmd: { key: 'k', value: 1 } });
  b.log.push({ term: 2, index: 2, cmd: { key: 'k', value: 99 } });  /* 冲突 */
  b.log.push({ term: 2, index: 3, cmd: { key: 'k', value: 98 } });  /* 多余 */

  D.replicateLog(a, b);
  check('冲突项被 leader 的版本覆盖', b.log[2].term === 3 && b.log[2].cmd.value === 3,
    JSON.stringify(b.log[2]));
  check('多余项被截断', b.log.length === a.log.length,
    b.log.length + ' vs ' + a.log.length);
})();

/* ============================================================
   四、分区与 CAP
   ============================================================ */
section('四、分区与 CAP');

(function () {
  const c = D.createCluster(5);

  /* 3 对 2 分区：多数派一侧能选主 */
  const r = D.partitionScenario(c, [0, 1, 2], [3, 4]);

  check('分区后两组', r.groups.length === 2);
  check('多数派大小 3', r.majoritySize === 3, String(r.majoritySize));

  const big = r.groups[0];
  const small = r.groups[1];

  check('3 节点一侧能选主', big.canElect === true);
  check('3 节点一侧能接受写入', big.canWrite === true);
  check('2 节点一侧不能选主', small.canElect === false);
  check('2 节点一侧不能写入', small.canWrite === false);
  check('少数派一侧的说明提到「选不出主」',
    /选不出主/.test(small.note), small.note);
})();

(function () {
  /* 2 对 2 对 1：没有一侧达到多数派 */
  const c = D.createCluster(5);
  const r = D.partitionScenario(c, [0, 1], [2, 3]);

  check('2 节点一侧不能选主', r.groups[0].canElect === false);
  check('另一侧 2 节点也不能选主', r.groups[1].canElect === false);
  check('整个集群无法选出 leader',
    !r.groups[0].canElect && !r.groups[1].canElect,
    '两侧都不足多数派');
})();

(function () {
  /* 分区后，少数派一侧的 leader 写入必须失败 */
  const c = D.createCluster(5);
  for (var i = 0; i < 100; i++) D.stepCluster(c);

  var leader = c.nodes.filter(function (n) { return n.role === D.ROLE.LEADER; })[0];
  check('分区前有 leader', !!leader);

  /* 把 leader 单独隔离到少数派一侧 */
  var others = c.nodes.filter(function (n) { return n.id !== leader.id; })
    .map(function (n) { return n.id; });
  c.partitions = [[leader.id], others];

  const w = D.clientWrite(c, 'z', 1);
  check('被隔离的 leader 写入失败', w.ok === false, w.error || '');
  check('失败原因提到无法联系多数派',
    /多数派/.test(w.error), w.error);
})();

(function () {
  const c = D.createCluster(3);
  /* 3 节点里孤立 2 个，剩 1 个也选不出主 */
  c.isolated[1] = true;
  c.isolated[2] = true;

  for (var i = 0; i < 40; i++) D.stepCluster(c);
  check('只剩 1 个节点时选不出 leader',
    c.nodes[0].role !== D.ROLE.LEADER, c.nodes[0].role);
})();

/* ============================================================
   五、一致性模型
   ============================================================ */
section('五、一致性模型');

(function () {
  check('四种一致性模型', D.CONSISTENCY_MODELS.length === 4);

  const ids = D.CONSISTENCY_MODELS.map(function (m) { return m.id; });
  check('模型 id 齐全',
    ids.join(',') === 'linearizable,sequential,causal,eventual', ids.join(','));

  /* 严格度递减 */
  var strict = D.CONSISTENCY_MODELS.map(function (m) { return m.strict; });
  check('严格度从 3 递减到 0',
    strict.join(',') === '3,2,1,0', strict.join(','));
})();

(function () {
  /* 线性一致：读到的必须是最近一次写 */
  const history = [
    { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
    { type: 'write', key: 'k', value: 'B', time: 2, client: 'c1' },
    { type: 'read', key: 'k', value: 'B', time: 3, client: 'c2' }
  ];
  const r = D.checkHistory(3, history);
  check('读到最新值时线性一致判定通过', r.legal === true,
    JSON.stringify(r.violations));
})();

(function () {
  /* 线性一致：读到旧值应当被判违规 */
  const history = [
    { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
    { type: 'write', key: 'k', value: 'B', time: 2, client: 'c1' },
    { type: 'read', key: 'k', value: 'A', time: 3, client: 'c2' }  /* 过期读 */
  ];
  const r = D.checkHistory(3, history);
  check('读到过期值时线性一致判定失败', r.legal === false);
  check('违规原因提到最新值', /最新值/.test(r.violations[0].reason),
    r.violations[0].reason);
})();

(function () {
  /* 最终一致：同样的过期读不算违规 */
  const history = [
    { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
    { type: 'write', key: 'k', value: 'B', time: 2, client: 'c1' },
    { type: 'read', key: 'k', value: 'A', time: 3, client: 'c2' }
  ];
  const r = D.checkHistory(0, history);
  check('最终一致允许过期读', r.legal === true);
})();

(function () {
  /* 因果一致：自己写的自己必须读到（没有中间写入时） */
  const bad = [
    { type: 'write', key: 'k', value: 'X', time: 1, client: 'me' },
    { type: 'read', key: 'k', value: 'Y', time: 2, client: 'me' }
  ];
  const r = D.checkHistory(1, bad);
  check('因果一致拒绝「自己写的读不到」', r.legal === false);
  check('违规原因提到「读到自己之前的写」',
    /读到自己之前的写/.test(r.violations[0].reason),
    r.violations[0].reason);

  /* 有中间写入覆盖时合法 */
  const ok = [
    { type: 'write', key: 'k', value: 'X', time: 1, client: 'me' },
    { type: 'write', key: 'k', value: 'Y', time: 2, client: 'other' },
    { type: 'read', key: 'k', value: 'Y', time: 3, client: 'me' }
  ];
  const r2 = D.checkHistory(1, ok);
  check('中间有覆盖写时因果一致通过', r2.legal === true,
    JSON.stringify(r2.violations));
})();

(function () {
  /* 顺序一致：读到的值必须曾经被写过 */
  const bad = [
    { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
    { type: 'read', key: 'k', value: 'GHOST', time: 2, client: 'c2' }
  ];
  const r = D.checkHistory(2, bad);
  check('顺序一致拒绝「读到从未写过的值」', r.legal === false);

  const ok = [
    { type: 'write', key: 'k', value: 'A', time: 1, client: 'c1' },
    { type: 'read', key: 'k', value: 'A', time: 2, client: 'c2' }
  ];
  check('顺序一致接受「读到写过的值」',
    D.checkHistory(2, ok).legal === true);
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(60));
console.log('测试结果：' + pass + ' 通过，' + fail + ' 失败');
console.log('='.repeat(60));

if (fail > 0) {
  console.log('\n失败项：');
  failures.forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });
  process.exit(1);
} else {
  console.log('\n全部通过 ✓');
  process.exit(0);
}

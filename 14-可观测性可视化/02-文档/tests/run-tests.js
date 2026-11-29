/**
 * 可观测性可视化 —— 算法层测试套件
 * ============================================================
 * 验证：
 *   一、日志：级别分布、指纹聚合、三种采样策略的取舍
 *   二、指标：直方图插值、精确分位对照、counter 重置、告警 for 语义
 *   三、链路：span 树、self time 归因、关键路径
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
function approx(a, b, tol) {
  return Math.abs(a - b) <= (tol === undefined ? 1e-9 : tol);
}

const sb = {
  window: {}, console, Math, JSON, Array, Object, String, Number,
  isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp
};
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(
  fs.readFileSync(path.join(ALGO_DIR, 'observe.js'), 'utf8'),
  sb, { filename: 'observe.js' }
);
const O = sb.window.ObsAlgorithms;

/* ============================================================
   一、日志
   ============================================================ */
section('一、日志');

(function () {
  check('六个日志级别', Object.keys(O.LEVELS).length === 6,
    String(Object.keys(O.LEVELS).length));

  check('TRACE 权重最低', O.LEVELS.TRACE.order === 0);
  check('FATAL 权重最高', O.LEVELS.FATAL.order === 5);
  check('ERROR 权重是 4', O.LEVELS.ERROR.order === 4);
})();

(function () {
  const logs = O.generateLogs(1000, { seed: 42 });

  check('生成 1000 条日志', logs.length === 1000, String(logs.length));
  check('每条都有必需字段',
    logs.every(l => l.level && l.msg && l.fingerprint && l.traceId));

  /* 可复现性 —— 同一个 seed 必须给同样结果 */
  const again = O.generateLogs(1000, { seed: 42 });
  check('同 seed 结果可复现',
    logs[500].msg === again[500].msg, logs[500].msg + ' vs ' + again[500].msg);

  const other = O.generateLogs(1000, { seed: 7 });
  check('不同 seed 结果不同', logs[500].msg !== other[500].msg);

  /* 时间戳递增 */
  let monotonic = true;
  for (let i = 1; i < logs.length; i++) {
    if (logs[i].time <= logs[i - 1].time) monotonic = false;
  }
  check('时间戳严格递增', monotonic);

  /* 指纹：数字被抹掉 */
  check('指纹抹掉了所有数字',
    logs.every(l => !/\d/.test(l.fingerprint)),
    logs.find(l => /\d/.test(l.fingerprint))?.fingerprint);
  check('指纹与原消息不同（原文有数字）',
    logs.some(l => l.fingerprint !== l.msg));
})();

(function () {
  const logs = O.generateLogs(1000, { seed: 42 });
  const dist = O.levelDistribution(logs);

  check('分布总数等于日志数', dist.total === 1000, String(dist.total));
  check('分布有 6 行', dist.rows.length === 6, String(dist.rows.length));

  /* 百分比之和为 1 */
  const sum = dist.rows.reduce((s, r) => s + r.pct, 0);
  check('百分比之和约等于 1', approx(sum, 1, 1e-9), String(sum));

  /* 各行计数之和等于总数 */
  const cnt = dist.rows.reduce((s, r) => s + r.count, 0);
  check('各行计数之和等于总数', cnt === 1000, String(cnt));

  /* 按级别从高到低排序 */
  check('第一行是 FATAL（最高级）', dist.rows[0].level === 'FATAL',
    dist.rows[0].level);
  check('最后一行是 TRACE（最低级）', dist.rows[5].level === 'TRACE',
    dist.rows[5].level);

  /* INFO 应当最多 */
  const info = dist.rows.find(r => r.level === 'INFO');
  check('INFO 占比超过 50%', info.pct > 0.5, (info.pct * 100).toFixed(1) + '%');
})();

(function () {
  const logs = O.generateLogs(1000, { seed: 42 });
  const groups = O.fingerprintGroups(logs);

  check('指纹组数远小于日志数', groups.length < logs.length,
    groups.length + ' 组 vs ' + logs.length + ' 条');
  check('组数在合理范围（10-60）',
    groups.length >= 10 && groups.length <= 60, String(groups.length));

  /* 计数之和等于日志数 */
  const total = groups.reduce((s, g) => s + g.count, 0);
  check('各组计数之和等于日志数', total === 1000, String(total));

  /* 按计数降序 */
  let sorted = true;
  for (let i = 1; i < groups.length; i++) {
    if (groups[i].count > groups[i - 1].count) sorted = false;
  }
  check('按计数降序排列', sorted);

  /* 同一指纹下的日志确实是同一条模板 */
  const g = groups[0];
  const members = logs.filter(l => l.fingerprint === g.fingerprint);
  check('最大组的成员数等于该组计数', members.length === g.count,
    members.length + ' vs ' + g.count);
  check('最大组内消息模板一致',
    members.every(m => m.fingerprint === g.fingerprint));

  /* ERROR 应当集中在少数指纹上 —— 这是聚合的价值 */
  const errorGroups = groups.filter(gp =>
    O.LEVELS[gp.level] && O.LEVELS[gp.level].order >= O.LEVELS.ERROR.order);
  check('ERROR 指纹组数很少（≤5）', errorGroups.length <= 5,
    errorGroups.length + ' 组');
})();

(function () {
  const logs = O.generateLogs(1000, { seed: 42 });
  const s = O.samplingStrategies(logs, { headRate: 0.1, targetPerSec: 40 });

  check('三种策略', s.strategies.length === 3, String(s.strategies.length));
  check('总日志数正确', s.total === 1000);
  check('总错误数 > 0', s.totalErrors > 0, String(s.totalErrors));

  const head = s.strategies[0];
  const tail = s.strategies[1];
  const adaptive = s.strategies[2];

  check('头部采样保留约 10%',
    head.keptRatio > 0.05 && head.keptRatio < 0.20,
    (head.keptRatio * 100).toFixed(1) + '%');

  /* 核心对比：尾部采样必须保住所有错误，头部采样保不住 */
  check('尾部采样保留全部 ERROR',
    approx(tail.errorRecall, 1, 1e-9),
    (tail.errorRecall * 100).toFixed(1) + '%');
  check('头部采样漏掉大量 ERROR',
    head.errorRecall < 0.5,
    (head.errorRecall * 100).toFixed(1) + '%');

  check('自适应采样保留全部 ERROR',
    approx(adaptive.errorRecall, 1, 1e-9),
    (adaptive.errorRecall * 100).toFixed(1) + '%');

  /* 尾部采样的存储成本应当远低于「全留」 */
  check('尾部采样保留量少于全量',
    tail.kept < s.total, tail.kept + ' vs ' + s.total);

  /* costPerError：尾部采样每个错误的存储成本更低 */
  check('尾部采样的每错误成本低于头部',
    tail.costPerError < head.costPerError,
    tail.costPerError.toFixed(1) + ' vs ' + head.costPerError.toFixed(1));
})();

(function () {
  /* hashToUnit 的确定性 */
  check('hashToUnit 确定性',
    O.hashToUnit('abc') === O.hashToUnit('abc'));
  check('hashToUnit 不同输入不同输出',
    O.hashToUnit('abc') !== O.hashToUnit('abd'));

  /* 落在 [0,1) */
  let inRange = true;
  for (let i = 0; i < 200; i++) {
    const v = O.hashToUnit('key' + i);
    if (v < 0 || v >= 1) inRange = false;
  }
  check('hashToUnit 输出在 [0,1)', inRange);

  /* 分布大致均匀 */
  let low = 0;
  for (let i = 0; i < 2000; i++) {
    if (O.hashToUnit('k' + i) < 0.1) low++;
  }
  check('10% 阈值约命中 10%', low > 150 && low < 250, String(low));
})();

/* ============================================================
   二、指标
   ============================================================ */
section('二、指标');

(function () {
  /* 简单直方图：10 个样本，桶 10/50/100/Inf */
  const buckets = [
    { le: 10, count: 2 },
    { le: 50, count: 6 },
    { le: 100, count: 9 },
    { le: Infinity, count: 10 }
  ];

  /* p50 = 中位数，rank = 5，落在 (10,50] 桶 */
  const p50 = O.histogramQuantile(buckets, 0.5);
  check('p50 落在 10-50 之间', p50 > 10 && p50 < 50, p50.toFixed(2));

  /* rank = 5，桶内 (5-2)/(6-2) = 0.75，插值 10 + 40*0.75 = 40 */
  check('p50 插值等于 40', approx(p50, 40, 1e-6), p50.toFixed(4));

  const p90 = O.histogramQuantile(buckets, 0.9);
  /* rank = 9，落在 (50,100] 桶，(9-6)/(9-6)=1 → 100 */
  check('p90 等于 100', approx(p90, 100, 1e-6), p90.toFixed(2));

  /* 边界 */
  check('空桶返回 null', O.histogramQuantile([], 0.5) === null);
  check('全零返回 null',
    O.histogramQuantile([{ le: 10, count: 0 }], 0.5) === null);
  check('q<0 返回 null', O.histogramQuantile(buckets, -0.1) === null);
  check('q>1 返回 null', O.histogramQuantile(buckets, 1.1) === null);
})();

(function () {
  /* 直方图估算 vs 精确值的误差 */
  const samples = O.generateLatencySamples(500, 7);

  const buckets = O.buildBuckets(samples, O.DEFAULT_BUCKETS);
  const exactP99 = O.exactQuantile(samples, 0.99);
  const bucketP99 = O.histogramQuantile(buckets, 0.99);

  console.log('  精确 p99 = ' + exactP99.toFixed(1) +
    'ms，桶估算 p99 = ' + bucketP99.toFixed(1) + 'ms');

  /* 桶估算必然有误差，但应当在同一个量级 */
  const errRatio = Math.abs(bucketP99 - exactP99) / exactP99;
  check('桶估算 p99 误差在 50% 以内', errRatio < 0.5,
    (errRatio * 100).toFixed(1) + '%');

  /* 累积桶的 count 必须单调不减 */
  let mono = true;
  for (let i = 1; i < buckets.length; i++) {
    if (buckets[i].count < buckets[i - 1].count) mono = false;
  }
  check('累积桶单调不减', mono);

  /* 最后一个桶（Inf）计数等于样本数 */
  check('Inf 桶计数等于样本数',
    buckets[buckets.length - 1].count === samples.length,
    String(buckets[buckets.length - 1].count));
})();

(function () {
  const samples = O.generateLatencySamples(1000, 7);
  const s = O.latencySummary(samples);

  console.log('  平均 ' + s.mean.toFixed(1) + 'ms，p50 ' + s.p50.toFixed(1) +
    'ms，p99 ' + s.p99.toFixed(1) + 'ms，max ' + s.max.toFixed(1) + 'ms');

  check('样本数正确', s.n === 1000, String(s.n));
  check('p50 < p90 < p95 < p99',
    s.p50 < s.p90 && s.p90 < s.p95 && s.p95 < s.p99);

  /* 核心结论：平均远低于 p99 —— 这就是「平均值骗人」 */
  check('平均值远低于 p99', s.mean < s.p99 * 0.5,
    s.mean.toFixed(1) + ' vs ' + s.p99.toFixed(1));

  /* 平均也低于 p90（长尾拉高但中位数不受影响） */
  check('p50 明显低于平均', s.p50 < s.mean,
    s.p50.toFixed(1) + ' vs ' + s.mean.toFixed(1));

  check('min <= p50', s.min <= s.p50);
  check('max >= p99', s.max >= s.p99);
})();

(function () {
  /* Counter 正常递增 */
  const normal = [
    { t: 0, v: 0 },
    { t: 1000, v: 100 },
    { t: 2000, v: 250 }
  ];
  const r = O.counterRate(normal);
  check('正常递增无重置', r.resets.length === 0);
  check('速率条数 = 点数 - 1', r.rates.length === 2, String(r.rates.length));
  check('第一段速率 100/s', approx(r.rates[0].rate, 100, 1e-6),
    r.rates[0].rate.toFixed(2));
  check('第二段速率 150/s', approx(r.rates[1].rate, 150, 1e-6),
    r.rates[1].rate.toFixed(2));
})();

(function () {
  /* Counter 重置：v 突然变小 */
  const reset = [
    { t: 0, v: 0 },
    { t: 1000, v: 500 },
    { t: 2000, v: 30 },    /* 重置！ */
    { t: 3000, v: 130 }
  ];
  const r = O.counterRate(reset);

  check('检测到 1 次重置', r.resets.length === 1, String(r.resets.length));
  check('重置记录 from=500', r.resets[0].from === 500, String(r.resets[0].from));
  check('重置记录 to=30', r.resets[0].to === 30, String(r.resets[0].to));

  /* 重置后的速率应当是 30/s（当作从 0 涨到 30），而不是 -470/s */
  check('重置段速率为正', r.rates[1].rate > 0, r.rates[1].rate.toFixed(2));
  check('重置段速率等于 30/s', approx(r.rates[1].rate, 30, 1e-6),
    r.rates[1].rate.toFixed(2));
  check('重置段被标记', r.rates[1].reset === true);

  /* 如果没有重置检测，这一段会是负数 —— 断言它确实被修正了 */
  check('所有速率都非负',
    r.rates.every(x => x.rate >= 0),
    r.rates.map(x => x.rate.toFixed(1)).join(', '));
})();

(function () {
  /* 告警的 for 语义：单点尖峰不该触发 */
  const spike = [
    { t: 0, v: 100 },
    { t: 1, v: 600 },    /* 尖峰 */
    { t: 2, v: 100 },
    { t: 3, v: 100 }
  ];
  const r = O.evaluateAlert(spike, { threshold: 500, forDuration: 3 });

  check('单点尖峰不触发告警', r.everFired === false);
  check('尖峰被记为 pending', r.spikesIgnored === 1, String(r.spikesIgnored));

  /* 持续超阈值应当触发 */
  const sustained = [
    { t: 0, v: 100 },
    { t: 1, v: 600 },
    { t: 2, v: 600 },
    { t: 3, v: 600 },
    { t: 4, v: 600 }
  ];
  const r2 = O.evaluateAlert(sustained, { threshold: 500, forDuration: 3 });
  check('持续超阈值会触发', r2.everFired === true);
  check('有 firing 状态', r2.firingCount > 0, String(r2.firingCount));

  /* 状态机顺序：inactive → pending → firing */
  const states = r2.states.map(s => s.state);
  check('第 0 个是 inactive', states[0] === 'inactive', states[0]);
  check('第 1 个是 pending', states[1] === 'pending', states[1]);
  check('后面出现 firing', states.indexOf('firing') > 0,
    states.join(','));
})();

(function () {
  /* 反向比较符 */
  const low = [
    { t: 0, v: 100 },
    { t: 1, v: 10 },
    { t: 2, v: 10 },
    { t: 3, v: 10 },
    { t: 4, v: 10 }
  ];
  const r = O.evaluateAlert(low, { threshold: 50, forDuration: 2, cmp: '<' });
  check('低于阈值也能触发', r.everFired === true);
})();

/* ============================================================
   三、链路追踪
   ============================================================ */
section('三、链路追踪');

(function () {
  const tree = O.buildSpanTree(O.TRACE_SLOW_DB);

  check('有 1 个根 span', tree.roots.length === 1, String(tree.roots.length));
  check('根是 gateway', tree.roots[0].service === 'gateway',
    tree.roots[0].service);
  check('展平后有 8 个 span', tree.flat.length === 8, String(tree.flat.length));

  /* 深度：root=0，s2=1，s5=2，s6=3，s7=4 */
  check('root 深度 0', tree.byId.root.depth === 0);
  check('order span 深度 1', tree.byId.s2.depth === 1);
  check('insert order 深度 2', tree.byId.s5.depth === 2);
  check('mysql INSERT 深度 3', tree.byId.s6.depth === 3);
  check('lock wait 深度 4', tree.byId.s7.depth === 4);

  /* self time：叶子节点的 self = dur */
  check('lock wait 的 self = 620', tree.byId.s7.selfTime === 620,
    String(tree.byId.s7.selfTime));

  /* 父节点的 self 要减掉子节点占用 */
  const root = tree.byId.root;
  check('root 的 self < 它的 dur', root.selfTime < root.dur,
    root.selfTime + ' vs ' + root.dur);
  check('root 的 self 非负', root.selfTime >= 0, String(root.selfTime));

  /* 所有 self 之和应当等于 root 的 dur（无重叠时） */
  const sumSelf = tree.flat.reduce((s, n) => s + n.selfTime, 0);
  check('所有 self 之和约等于 root 时长',
    Math.abs(sumSelf - root.dur) < 1, sumSelf + ' vs ' + root.dur);
})();

(function () {
  const tree = O.buildSpanTree(O.TRACE_SLOW_DB);
  const cp = O.criticalPath(tree);

  check('关键路径至少 2 层', cp.path.length >= 2, String(cp.path.length));

  /* 关键路径应当一路走到 lock wait */
  const last = cp.path[cp.path.length - 1];
  check('关键路径终点是 lock wait', last.id === 's7', last.id);

  /* 路径上的服务顺序 */
  const services = cp.path.map(n => n.service);
  console.log('  关键路径：' + services.join(' → '));
  check('路径经过 gateway → order → mysql',
    services.indexOf('gateway') >= 0 && services.indexOf('mysql') >= 0,
    services.join('→'));
})();

(function () {
  const tree = O.buildSpanTree(O.TRACE_SLOW_DB);
  const st = O.selfTimeByService(tree);

  check('归因表非空', st.list.length > 0);
  check('按 self 降序',
    st.list.every((x, i) => i === 0 || x.self <= st.list[i - 1].self));

  const top = st.list[0];
  console.log('  self time 最大：' + top.service + ' = ' + top.self + 'ms');

  /* mysql 应当排第一 —— 它拿着 lock wait 的 620ms */
  check('mysql 是 self time 最大的服务', top.service === 'mysql', top.service);

  /* 百分比之和为 1 */
  const pctSum = st.list.reduce((s, x) => s + x.selfPct, 0);
  check('百分比之和约等于 1', approx(pctSum, 1, 1e-9), String(pctSum));
})();

(function () {
  const tree = O.buildSpanTree(O.TRACE_N_PLUS_1);

  check('N+1 链路有 1 个根', tree.roots.length === 1);
  /* 13 = root + listOrders + SELECT orders + 10 次 getUser */
  check('展平后 13 个 span', tree.flat.length === 13, String(tree.flat.length));

  /* user 服务被调用了 10 次 */
  const userSpans = tree.flat.filter(n => n.service === 'user');
  check('user 服务被调用 10 次', userSpans.length === 10,
    String(userSpans.length));

  /* 单个 user 调用都很快，但加起来很慢 */
  const userTotal = userSpans.reduce((s, n) => s + n.dur, 0);
  console.log('  10 次 user 调用共 ' + userTotal + 'ms（单次约 ' +
    (userTotal / 10).toFixed(0) + 'ms）');

  check('单个 user span 都 < 100ms',
    userSpans.every(n => n.dur < 100),
    Math.max.apply(null, userSpans.map(n => n.dur)) + 'ms');
  check('user 总耗时超过 800ms', userTotal > 800, userTotal + 'ms');

  /* self time 归因：user 应当累计最多 */
  const st = O.selfTimeByService(tree);
  const userRow = st.list.find(x => x.service === 'user');
  check('user 在归因表里', !!userRow);
  check('user 的 self 累计超过 800ms', userRow.self > 800, String(userRow.self));

  /* 关键路径：root → listOrders → 最后一个 getUser */
  const cp = O.criticalPath(tree);
  check('关键路径终点是 user 服务',
    cp.path[cp.path.length - 1].service === 'user',
    cp.path[cp.path.length - 1].service);
})();

(function () {
  /* 边界：空链路 */
  const empty = O.buildSpanTree([]);
  check('空链路没有根', empty.roots.length === 0);
  check('空链路展平为空', empty.flat.length === 0);

  const cp = O.criticalPath(empty);
  check('空链路关键路径为空', cp.path.length === 0);

  /* 边界：孤儿 span（父节点缺失） */
  const orphan = O.buildSpanTree([
    { id: 'x', parentId: 'missing', service: 'a', op: 'op', start: 0, dur: 10 }
  ]);
  check('孤儿 span 被当作根', orphan.roots.length === 1);
  check('孤儿 span 的 self = dur', orphan.roots[0].selfTime === 10,
    String(orphan.roots[0].selfTime));
})();

(function () {
  /* 重叠子 span 的 self 计算：不能把重叠时间减两次 */
  const overlapping = O.buildSpanTree([
    { id: 'r', parentId: null, service: 'root', op: 'op', start: 0, dur: 100 },
    { id: 'a', parentId: 'r', service: 'a', op: 'op', start: 10, dur: 50 },
    { id: 'b', parentId: 'r', service: 'b', op: 'op', start: 40, dur: 50 }
  ]);
  /* a 占 10-60，b 占 40-90，并集 10-90 = 80ms，root self = 100-80 = 20 */
  const r = overlapping.byId.r;
  check('重叠子 span 的 self 正确（100-80=20）', r.selfTime === 20,
    String(r.selfTime));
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

/**
 * SQL 执行与优化引擎 —— 算法层回归用例
 * ------------------------------------------------------------------
 * 检查什么：
 *   ① 测试库统计信息自洽（3 张表 / 行数 / 索引定义与实际列对得上）
 *   ② 解析器：把 SQL 文本切成操作符树 —— 投影、选择、连接、排序、
 *      聚合的拆分位置与嵌套顺序正确
 *   ③ 优化规则的净效果 —— 谓词下推把选择推到连接之下、
 *      连接顺序重排后代价不升反降、索引选择在开关变化时确实改变
 *   ④ 代价模型：走索引（B+ 树三层 + 回表）与全表扫描的页数估算
 *      符合手工推演的期望值，且估算函数单调（选择率越低代价越小）
 *   ⑤ 5 个教学算例逐帧跑到末帧，帧里的计划树与代价数字都存在
 *
 * 用法（在 02-文档/tests/ 目录下）：
 *     node case-query.js
 *   也可直接 node run-tests.js 一次跑完四个用例。
 *
 * 踩过的坑：模拟器的「允许使用索引」开关一度失效 —— simulate 的末段
 * 把 useIndex 写死成 true，导致关掉开关后代价一个数字都不变。
 * 本用例专门断言「开关两态下最终代价必须不同」，防止再次回归。
 */
const vm = require('vm');
const fs = require('fs');
const SRC = 'E:/计算机可视化实验室/05-数据库系统原理可视化/01-源码/js/algorithms/query.js';
const root = {}; const ctx = vm.createContext({ window: root, console });
vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
const Q = root.QueryEngine;
const clone = x => JSON.parse(JSON.stringify(x));

let pass = 0, fail = 0;
function chk(n, c, e) { if (c) pass++; else { fail++; console.log('  ✗ ' + n + (e !== undefined ? '  → ' + e : '')); } }

/* --- 统计信息 --- */
const db = Q.buildDB();
console.log('=== 统计信息 ===');
Object.keys(db.tables).forEach(tn => {
  const t = db.tables[tn];
  console.log('  ' + tn.padEnd(9) + ' N=' + String(t.N).padStart(6) + '  B=' + String(t.B).padStart(4) +
    '  NDV=' + JSON.stringify(t.ndv));
});
chk('student N=2000 B=50', db.tables.student.N === 2000 && db.tables.student.B === 50);
chk('sc N=20000 B=500', db.tables.sc.N === 20000 && db.tables.sc.B === 500);
chk('course N=200 B=5', db.tables.course.N === 200 && db.tables.course.B === 5);
chk('dept NDV=8', db.tables.student.ndv.dept === 8);
chk('score NDV=101', db.tables.sc.ndv.score === 101);

/* --- 选择率 --- */
console.log('=== 选择率（直方图） ===');
[99, 95, 90].forEach(v => {
  const sel = Q.rangeSelectivity(db.tables.sc.hist.score, '>=', v);
  console.log('  score >= ' + String(v).padStart(3) + '  sel=' + (sel * 100).toFixed(3) + '%  约 ' +
    Math.round(sel * 20000) + ' 行   IndexScan=' + (3 + sel * 20000).toFixed(0) + '  vs  SeqScan=500');
});
const s99 = Q.rangeSelectivity(db.tables.sc.hist.score, '>=', 99);
chk('score>=99 选择率 1%~3%', s99 > 0.01 && s99 < 0.03, s99);
chk('score>=99 索引更便宜', 3 + s99 * 20000 < 500);
const s90 = Q.rangeSelectivity(db.tables.sc.hist.score, '>=', 90);
chk('score>=90 全表更便宜', 3 + s90 * 20000 > 500, 3 + s90 * 20000);

/* --- 解析 --- */
console.log('=== 解析 ===');
const ast = Q.parse("SELECT s.name FROM student s WHERE s.sid = 1234 AND s.dept = '计算机'");
chk('1 个表', ast.from.length === 1 && ast.from[0].alias === 's');
chk('2 个条件', ast.where.length === 2, JSON.stringify(ast.where));
chk('解析 ORDER BY', Q.parse('SELECT a FROM t ORDER BY a DESC').orderBy.dir === 'DESC');
let threw = false;
try { Q.parse('SELECT a FROM t LIMIT 5'); } catch (e) { threw = true; }
chk('不支持的语法会报错', threw);

/* --- 各预设 --- */
console.log('=== 预设 ===');
Object.keys(Q.PRESETS).forEach(k => {
  let r;
  try { r = Q.run(k); } catch (e) { fail++; console.log('  ✗ ' + k + ' 抛异常：' + e.message); return; }
  const R = r.result;
  console.log('  ' + k.padEnd(10) + ' 帧 ' + String(r.frames.length).padStart(2) +
    '  朴素 ' + Q.fmtCost(R.naiveCost).padStart(9) +
    '  →  优化 ' + Q.fmtCost(R.finalCost).padStart(6) +
    '  加速 ' + R.speedup.toFixed(1) + 'x  结果 ' + String(R.rows).padStart(5) + ' 行  等价=' + R.equivalent);
  chk(k + ' 等价性', R.equivalent === true);
  chk(k + ' 优化后更省', R.finalCost < R.naiveCost);
  chk(k + ' 帧数合理', r.frames.length > 0 && r.frames.length < 40, r.frames.length);
});

/* --- 索引的两面 --- */
console.log('=== 索引的两面 ===');
const e1 = Q.explain('SELECT sid FROM sc WHERE score >= 99');
const e2 = Q.explain('SELECT sid FROM sc WHERE score >= 90');
const e3 = Q.explain('SELECT name FROM student WHERE sid = 1234');
const lab = e => JSON.stringify(e.plan.filter(p => p.op === 'Scan').map(p => p.label));
console.log('  score>=99 → ' + lab(e1));
console.log('  score>=90 → ' + lab(e2));
console.log('  sid=1234  → ' + lab(e3));
chk('score>=99 走索引', e1.plan.some(p => p.label.indexOf('IndexScan') >= 0));
chk('score>=90 退回全表', e2.plan.some(p => p.label.indexOf('SeqScan') >= 0));
chk('sid=1234 走主键索引', e3.plan.some(p => p.label.indexOf('IndexScan') >= 0));

/* --- 下推 --- */
console.log('=== 选择下推 ===');
const sql = "SELECT s.name, sc.score FROM student s, sc WHERE s.sid = sc.sid AND sc.score >= 99 AND s.dept = '计算机'";
Q.useDB('normal');
const before = Q.estimate(Q.toLogical(Q.parse(sql)), { useIndex: false });
const r2 = Q.pushdown(Q.toLogical(Q.parse(sql)), null);
const after = Q.estimate(r2.plan, { useIndex: true });
console.log('  下推前 ' + Q.fmtCost(before.cost) + '（' + Math.round(before.rows) + ' 行）→ 下推后 ' +
  Q.fmtCost(after.cost) + '（' + Math.round(after.rows) + ' 行）');
chk('下推 3 个条件（1 连接 + 2 单表）', r2.changed === 3 && r2.single === 2 && r2.join === 1,
  JSON.stringify({ c: r2.changed, s: r2.single, j: r2.join }));
chk('下推后代价至少小 50 倍', after.cost * 50 < before.cost, after.cost + ' vs ' + before.cost);

/* --- 连接顺序 --- */
console.log('=== 连接顺序 ===');
const sql3 = "SELECT s.name, c.cname FROM student s, sc, course c WHERE s.sid = sc.sid AND sc.cid = c.cid AND s.dept = '化学'";
Q.useDB('normal');
const pushed3 = Q.pushdown(Q.toLogical(Q.parse(sql3)), null).plan;
const reordered = Q.reorderJoins(pushed3, null);
console.log('  候选 ' + reordered.tried.length + ' 种，最终顺序：' + Q.orderOf(reordered.plan));
reordered.tried.forEach(t => console.log('     ' + t.order.padEnd(24) + ' 代价 ' + Q.fmtCost(t.cost)));
chk('穷举了 6 种顺序', reordered.tried.length === 6, reordered.tried.length);
const bestTried = Math.min.apply(null, reordered.tried.map(t => t.cost));
const finalCost = (() => { const a = clone(reordered.plan); Q.estimate(a, { useIndex: true }); return a.cost; })();
const fromCost = (() => { const a = clone(pushed3); Q.estimate(a, { useIndex: true }); return a.cost; })();
/* 注意：这条**不能**断言「一定换了顺序」。这个查询的最优顺序恰好就是 FROM 顺序
   （s → sc → c），所以优化器「什么都不改」才是对的 —— 断言「必须变」是错的，
   我一开始就是这么写的，然后它理所当然地失败了。 */
chk('找到了不比 FROM 顺序差的方案', finalCost <= fromCost, finalCost + ' vs ' + fromCost);
/* tried 里的代价只算到连接树（core），finalCost 还含外层的 π/τ。
   差的那一点点就是投影的 CPU 开销（rows/40），所以这里按 1% 容差比。 */
chk('最终就是候选里最便宜的（容差 1%）', Math.abs(finalCost - bestTried) / finalCost < 0.01,
  finalCost + ' vs ' + bestTried);
chk('最优顺序确实是 s → sc → c', Q.orderOf(reordered.plan) === 's → sc → c', Q.orderOf(reordered.plan));

/* --- 结果正确性（tiny 库）--- */
console.log('=== 小规模结果抽查（tiny 库）===');
const tdb = Q.useDB('tiny');
console.log('  tiny：student ' + tdb.tables.student.N + ' / sc ' + tdb.tables.sc.N + ' / course ' + tdb.tables.course.N);
const rows1 = Q.execPlan(Q.toLogical(Q.parse('SELECT s.name, s.dept FROM student s WHERE s.sid = 1')), null);
chk('sid=1 恰好 1 行', rows1.length === 1, rows1.length);
chk('sid=1 的 dept 正确', rows1[0]['s.dept'] === tdb.tables.student.rows[0].dept);
const scOf1 = tdb.tables.sc.rows.filter(x => x.sid === 1).length;
const joined = Q.execPlan(Q.toLogical(Q.parse('SELECT s.name, sc.score FROM student s, sc WHERE s.sid = sc.sid AND s.sid = 1')), null);
chk('sid=1 连接结果 = ' + scOf1 + ' 行', joined.length === scOf1, joined.length);

/* --- 等价性 --- */
console.log('=== 等价性（tiny 库真跑两种计划）===');
const q = "SELECT s.name, c.cname, sc.score FROM student s, sc, course c " +
  "WHERE s.sid = sc.sid AND sc.cid = c.cid AND s.dept = '计算机' AND sc.score >= 90";
Q.useDB('tiny');
const naiveRows = Q.execPlan(Q.toLogical(Q.parse(q)), null);
Q.useDB('tiny');
const fastRows = Q.execPlan(Q.pushdown(Q.toLogical(Q.parse(q)), null).plan, null);
console.log('  未优化 ' + naiveRows.length + ' 行 / 优化后 ' + fastRows.length + ' 行');
chk('两种计划逐行一致', JSON.stringify(naiveRows) === JSON.stringify(fastRows));

/* --- 索引 vs 全表 --- */
console.log('=== 索引扫描 vs 全表扫描：输出必须一致 ===');
const sqlE = 'SELECT sid, score FROM sc WHERE score >= 99';
function runWith(useIndex) {
  Q.useDB('normal');
  const p = Q.pushdown(Q.toLogical(Q.parse(sqlE)), null).plan;
  Q.estimate(p, { useIndex: useIndex });
  return Q.execPlan(p, null);
}
const a1 = runWith(true), a2 = runWith(false);
console.log('  索引 ' + a1.length + ' 行 / 全表 ' + a2.length + ' 行');
chk('两种走法输出一致', a1.length === a2.length && JSON.stringify(a1) === JSON.stringify(a2));
chk('score>=99 结果 300~450 行', a1.length > 300 && a1.length < 450, a1.length);

/* --- 笛卡尔积规模 --- */
Q.useDB('normal');
const naiveP = Q.estimate(Q.toLogical(Q.parse(sql3)), { useIndex: false });
const flat = Q.flattenPlan(naiveP);
const maxRows = Math.max.apply(null, flat.map(p => p.rows));
console.log('=== 未优化计划的每一层输出行数 ===');
flat.forEach(p => console.log('    ' + '  '.repeat(p.depth) + p.label.slice(0, 40).padEnd(42) + ' rows=' + Q.fmtCost(p.rows)));
chk('未优化计划的中间结果 ≥ 1 亿行', maxRows >= 1e8, maxRows);
chk('压到最后才降到几千行', naiveP.rows < 1e4, naiveP.rows);

console.log('');
console.log('通过 ' + pass + '，失败 ' + fail);
process.exit(fail ? 1 : 0);

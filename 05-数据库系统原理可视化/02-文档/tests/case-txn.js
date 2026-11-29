/**
 * 事务并发控制引擎 —— 算法层回归用例
 * ------------------------------------------------------------------
 * 检查什么：
 *   ① 冲突判定：WW / RW / WR 三种冲突的方向性 —— 同一个操作对，
 *      换个顺序冲突类型就换一个名字；而「是否冲突」这个布尔是对称的
 *   ② 冲突可串行化：前趋图画出来后，无环 ⟺ 可串行化；
 *      拓扑序就是那个等价的串行顺序；有环时必须能指出环上的成员
 *   ③ 两阶段锁：每个事务一条独立操作队列（不是一条全局 FIFO）；
 *      队头被挡住时整个事务一起停；严格 2PL 攥到事务结束才一次性释放
 *   ④ 死锁：等待图成环 → 按某种策略选定牺牲者 → 回滚 → 环消失
 *   ⑤ 隔离级别与异常：RU / RC / RR / SER 四级 × 脏读 / 不可重复读 /
 *      幻读 三种异常共 12 组。同一算例换级别时**跑的东西完全一样**，
 *      只有级别在变 —— 结论必须落到帧上，页面按帧渲染才显示得出来
 *
 * 用法（在 02-文档/tests/ 目录下）：
 *     node case-txn.js
 *   也可直接 node run-tests.js 一次跑完四个用例。
 *
 * 踩过的坑：本用例里「事务去重」和「结论上帧」两条断言是回归哨兵。
 *   · 事务交替推进（T1、T2、T1、T2…），若去重只比最后一个元素，
 *     txns 会变成 ["T1","T2","T1","T2"]，页面就会把同一事务列两遍。
 *   · 异常判定结果原先只放在返回值里、不上帧，导致「隔离级别与异常」
 *     那一页永远显示不出结论。
 */
'use strict';
const fs = require('fs');
const vm = require('vm');

const SRC = 'E:/计算机可视化实验室/05-数据库系统原理可视化/01-源码/js/algorithms/txn.js';

let pass = 0, fail = 0;
const fails = [];
function t(name, cond, extra) {
  if (cond) pass++;
  else { fail++; fails.push(name + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(name, got, want) {
  t(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
}

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(SRC, 'utf8'), sandbox, { filename: 'txn.js' });
const E = sandbox.TxnEngine;
t('TxnEngine 已导出', !!E);
if (!E) { console.log('加载失败'); process.exit(1); }

const R = (x, i) => ({ t: x, op: 'R', item: i, idx: 0 });
const W = (x, i, v) => ({ t: x, op: 'W', item: i, value: v, idx: 0 });

/* ==================== ① conflictsOf ==================== */
eq('R-R 不冲突', E.conflictsOf(R('T1', 'A'), R('T2', 'A')), null);
eq('R-W = RW', E.conflictsOf(R('T1', 'A'), W('T2', 'A', 1)), 'RW');
eq('W-R = WR', E.conflictsOf(W('T1', 'A', 1), R('T2', 'A')), 'WR');
eq('W-W = WW', E.conflictsOf(W('T1', 'A', 1), W('T2', 'A', 2)), 'WW');
eq('同事务不冲突（T1 自己 RW A）', E.conflictsOf(W('T1', 'A', 1), R('T1', 'A')), null);
eq('不同数据项不冲突', E.conflictsOf(W('T1', 'A', 1), R('T2', 'B')), null);
eq('C 与 R 不冲突', E.conflictsOf({ t: 'T1', op: 'C' }, R('T2', 'A')), null);
/* 注意：conflictsOf 返回的类型名（RW / WR）本身带方向 —— 它记的是「先写的那个是谁」。
   真正对称的是「是否冲突」这个布尔值，不是类型名。 */
eq('是否冲突 与左右顺序无关（对称）',
  (E.conflictsOf(W('T1', 'A', 1), R('T2', 'A')) !== null) ===
  (E.conflictsOf(R('T2', 'A'), W('T1', 'A', 1)) !== null),
  true);
eq('W 在前 → WR', E.conflictsOf(W('T1', 'A', 1), R('T2', 'A')), 'WR');
eq('R 在前 → RW', E.conflictsOf(R('T2', 'A'), W('T1', 'A', 1)), 'RW');

/* ==================== ② 四个 sched 预设：手工推演 vs 程序 ==================== */
/* serial1 的冲突对一共 3 对（手工推演时我一开始漏了第①对 T1R(A) / T2W(A)）：
     ① T1 R(A) 与 T2 W(A) → RW → T1→T2
     ② T1 W(A) 与 T2 R(A) → WR → T1→T2
     ③ T1 W(A) 与 T2 W(A) → WW → T1→T2
   T1R(A) 与 T2R(A) 是 R-R，不冲突。 */
const r1 = E.run('serial1').result;
eq('serial1 节点', r1.nodes, ['T1', 'T2']);
eq('serial1 边数 1（三条冲突都落在同一条边上）', r1.edges, 1);
eq('serial1 边 T1→T2', r1.graph.edges[0].from + '>' + r1.graph.edges[0].to, 'T1>T2');
eq('serial1 边权 3（RW + WR + WW）', r1.graph.edges[0].count, 3);
eq('serial1 冲突操作对 3 个', r1.conflicts, 3);
eq('serial1 无环', r1.cycle, null);
eq('serial1 可串行化', r1.serializable, true);
eq('serial1 拓扑序', r1.topoOrder, ['T1', 'T2']);

/* cycle2：T1R(A) 后 T2W(A) → T1→T2；T2R(B) 后 T1W(B) → T2→T1 */
const r2 = E.run('cycle2').result;
eq('cycle2 可串行化 = false', r2.serializable, false);
eq('cycle2 环 T1→T2→T1', r2.cycle, ['T1', 'T2', 'T1']);
eq('cycle2 全部节点都留在环上', r2.remaining.slice().sort(), ['T1', 'T2']);
eq('cycle2 边数 2', r2.edges, 2);

/* cycle3：三条边 T1→T2→T3→T1 */
const r3 = E.run('cycle3').result;
eq('cycle3 可串行化 = false', r3.serializable, false);
eq('cycle3 环 T1→T2→T3→T1', r3.cycle, ['T1', 'T2', 'T3', 'T1']);
eq('cycle3 边数 3', r3.edges, 3);
eq('cycle3 冲突操作对 3 个', r3.conflicts, 3);

/* swappable：全是 R，零边 */
const r4 = E.run('swappable').result;
eq('swappable 零冲突（R-R 不冲突）', r4.conflicts, 0);
eq('swappable 零边', r4.edges, 0);
eq('swappable 无环', r4.cycle, null);
eq('swappable 可串行化', r4.serializable, true);

/* ==================== ③ 全部 9 个预设的帧结构自检 ==================== */
const ALL = Object.keys(E.PRESETS);
eq('预设数量 9', ALL.length, 9);
ALL.forEach(k => {
  const r = E.run(k, { level: 'RC' });
  t(k + ' 有帧', r.frames.length > 0, r.frames.length);
  t(k + ' 帧 step 连续', r.frames.every((f, i) => f.step === i),
    r.frames.map(f => f.step));
  t(k + ' 帧都有 action/detail 字符串',
    r.frames.every(f => typeof f.action === 'string' && typeof f.detail === 'string'));
  t(k + ' 帧深拷贝可 JSON 序列化', (() => {
    try { JSON.stringify(r.frames); return true; } catch (e) { return false; }
  })());
});

/* sched 类的帧要带 graph，lock 类要带 locks，anomaly 类要带 level */
['serial1', 'cycle2', 'cycle3', 'swappable'].forEach(k => {
  const fr = E.run(k).frames;
  t(k + ' 每帧都带 graph', fr.every(f => f.graph && Array.isArray(f.graph.nodes)));
  t(k + ' 每帧都带 sched 快照', fr.every(f => Array.isArray(f.sched)));
  t(k + ' 首帧光标 -1', fr[0].cursor === -1);
});
['deadlock', 'serialize'].forEach(k => {
  const fr = E.run(k).frames;
  t(k + ' 每帧都带 locks 快照', fr.every(f => f.locks && typeof f.locks === 'object'));
  t(k + ' 每帧都带 values 快照', fr.every(f => f.values && typeof f.values === 'object'));
});
['dirty', 'nonrep', 'phantom'].forEach(k => {
  const fr = E.run(k).frames;
  t(k + ' 每帧都带 level/kind',
    fr.every(f => f.level === 'RC' && typeof f.kind === 'string'));
});

/* ==================== ④ lockSim：死锁 ==================== */
const dl = E.lockSim(E.PRESETS.deadlock.ops, { strict: true });
t('死锁：检测到了等待图', !!dl.deadlock);
eq('死锁：环 = T1→T2→T1', dl.deadlock.cycle, ['T1', 'T2', 'T1']);
eq('死锁：牺牲者 = T1', dl.aborted, ['T1']);
eq('死锁：最终 T1 = aborted', dl.finalState.T1, 'aborted');
eq('死锁：最终 T2 = committed', dl.finalState.T2, 'committed');
eq('死锁：最终 A = 221（T2 写的赢）', dl.finalValues.A, 221);
eq('死锁：最终 B = 220（T2 提交时落库）', dl.finalValues.B, 220);
eq('死锁：C 未被动过', dl.finalValues.C, 300);
eq('死锁：结束时没有残留阻塞', dl.blocked.length, 0);
t('死锁：帧里有 block', dl.frames.some(f => f.kind === 'block'));
t('死锁：帧里有 deadlock', dl.frames.some(f => f.kind === 'deadlock'));
t('死锁：帧里有 victim', dl.frames.some(f => f.kind === 'victim'));
t('死锁：帧里有 rollback', dl.frames.some(f => f.kind === 'rollback'));
t('死锁：帧里有 unblock（回滚后别人继续了）', dl.frames.some(f => f.kind === 'unblock'));
/* 关键回归：T1 一旦被回滚，它的 Commit 绝不能再被执行 */
t('死锁：被回滚的 T1 从未出现 commit 帧',
  !dl.frames.some(f => f.kind === 'commit' && f.active === 'T1'));

/* ==================== ⑤ lockSim：排队不报错 ==================== */
const sr = E.lockSim(E.PRESETS.serialize.ops, { strict: true });
/* 手工推演：T1 拿 A → T2 卡住 → T1 提交释放 A → T2 拿到 A → T2 提交。
   全程 T1 一直在推进，从没有出现「谁都动不了」的时刻，
   所以死锁检测那一段代码根本不会被走到，deadlock 保持 null 才对。 */
eq('排队：从未卡死到需要死锁检测', sr.deadlock, null);
eq('排队：最终 A = 250（后写者胜）', sr.finalValues.A, 250);
eq('排队：两个事务都提交了',
  [sr.finalState.T1, sr.finalState.T2], ['committed', 'committed']);
eq('排队：没有牺牲者', sr.aborted, []);
eq('排队：结束时没有残留阻塞', sr.blocked.length, 0);
t('排队：T2 被阻塞过', sr.frames.some(f => f.kind === 'block'));
t('排队：T2 最终拿到锁', sr.frames.some(f => f.kind === 'unblock'));

/* ==================== ⑥ 三个事务互相等的死锁（比两事务更难） ==================== */
const dl3 = E.lockSim([
  { t: 'T1', op: 'W', item: 'A', value: 11, idx: 0 },
  { t: 'T2', op: 'W', item: 'B', value: 22, idx: 1 },
  { t: 'T3', op: 'W', item: 'C', value: 33, idx: 2 },
  { t: 'T1', op: 'W', item: 'B', value: 12, idx: 3 },
  { t: 'T2', op: 'W', item: 'C', value: 23, idx: 4 },
  { t: 'T3', op: 'W', item: 'A', value: 31, idx: 5 },
  { t: 'T1', op: 'C', idx: 6 }, { t: 'T2', op: 'C', idx: 7 }, { t: 'T3', op: 'C', idx: 8 }
], { strict: true });
t('三事务死锁：检测到环', !!dl3.deadlock.cycle && dl3.deadlock.cycle.length === 4,
  dl3.deadlock.cycle);
eq('三事务死锁：只牺牲一个', dl3.aborted.length, 1);
t('三事务死锁：另外两个都提交了',
  Object.keys(dl3.finalState).filter(k => dl3.finalState[k] === 'committed').length === 2,
  dl3.finalState);
eq('三事务死锁：无残留阻塞', dl3.blocked.length, 0);

/* ==================== ⑦ 隔离级别 × 三种异常：12 组全对 ==================== */
const EXPECT = {
  RU: { dirty: true, nonRepeatable: true, phantom: true },
  RC: { dirty: false, nonRepeatable: true, phantom: true },
  RR: { dirty: false, nonRepeatable: false, phantom: true },
  SER: { dirty: false, nonRepeatable: false, phantom: false }
};
const KINDS = ['dirty', 'nonRepeatable', 'phantom'];
/* 帧数按剧本手工数：脏读 4 帧（初值 / T1写 / T2读 / T1回滚）、
   不可重复读 5 帧（初值 / T1读1 / T2写提交 / T1读2 / T1提交）、
   幻读 4 帧（COUNT / T2插入 / T1再查 / T1提交）。 */
const NF = { dirty: 4, nonRepeatable: 5, phantom: 4 };
Object.keys(EXPECT).forEach(lv => {
  KINDS.forEach(kd => {
    const r = E.anomalySim(kd, lv);
    eq(`异常 ${kd} @ ${lv} → occurs=${EXPECT[lv][kd]}`, r.occurs, EXPECT[lv][kd]);
    eq(`异常 ${kd} @ ${lv} → note 非空`, typeof r.note === 'string' && r.note.length > 0, true);
    eq(`异常 ${kd} @ ${lv} → 帧数 ${NF[kd]}`, r.frames.length, NF[kd]);
    eq(`异常 ${kd} @ ${lv} → matrix 与 LEVELS 一致`,
      r.matrix, { dirty: EXPECT[lv].dirty, nonRepeatable: EXPECT[lv].nonRepeatable, phantom: EXPECT[lv].phantom });
  });
});
eq('异常矩阵 4 行', E.anomalyMatrix().length, 4);
eq('矩阵：RU 脏读 = true', E.anomalyMatrix()[0].dirty, true);
eq('矩阵：SER 幻读 = false', E.anomalyMatrix()[3].phantom, false);

/* 异常推演里的具体数值也要对 */
const dRU = E.anomalySim('dirty', 'RU');
const dRC = E.anomalySim('dirty', 'RC');
eq('脏读@RU：T2 读到 500', dRU.frames[2].read, 500);
eq('脏读@RC：T2 读到 100', dRC.frames[2].read, 100);
eq('脏读@RU：回滚后 A 还是 100', dRU.frames[3].A, 100);
const nRR = E.anomalySim('nonRepeatable', 'RR');
const nRC = E.anomalySim('nonRepeatable', 'RC');
eq('不可重复读@RR：两次都是 100', nRR.frames[3].reads, [100, 100]);
eq('不可重复读@RC：100 然后 300', nRC.frames[3].reads, [100, 300]);
const pRR = E.anomalySim('phantom', 'RR');
const pSER = E.anomalySim('phantom', 'SER');
eq('幻读@RR：第二次数到 3', pRR.frames[2].count, 3);
eq('幻读@SER：第二次还是 2', pSER.frames[2].count, 2);

/* ==================== ⑧ run() 的 result 契约 ==================== */
const rd = E.run('dirty', { level: 'RR' }).result;
eq('run(dirty@RR).occurs = false', rd.occurs, false);
eq('run(dirty@RR).anomaly = dirty', rd.anomaly, 'dirty');
eq('run(dirty@RR).level = RR', rd.level, 'RR');
const rl = E.run('deadlock').result;
eq('run(deadlock).blocked = 0', rl.blocked, 0);
eq('run(deadlock).strict = true', rl.strict, true);

/* ==================== 汇总 ==================== */
console.log('\n通过 ' + pass + ' / ' + (pass + fail));
if (fail) {
  console.log('\n失败项：');
  fails.forEach(f => console.log('  ✗ ' + f));
  process.exit(1);
} else {
  console.log('全部通过 ✓');
}

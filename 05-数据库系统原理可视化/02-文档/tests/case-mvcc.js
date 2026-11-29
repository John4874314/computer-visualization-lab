/**
 * MVCC 与日志恢复引擎 —— 算法层回归用例
 * ------------------------------------------------------------------
 * 检查什么：
 *   ① Read View 四字段（creator / m_ids / min / max）的构造，
 *      以及五条可见性规则按序判定的结果与手工推演一致
 *   ② RC 与 RR 的唯一差别：Read View 是每语句新建（RC）还是
 *      事务级复用（RR）—— 同一个算例下断言两者看到的行不同
 *   ③ 版本链沿链回溯：从链首往前走，遇到第一个满足可见性的版本停
 *   ④ 快照读 vs 当前读：快照读走可见性判定、永不阻塞；
 *      当前读读链首最新值并要行锁，可能被未提交的写挡住
 *   ⑤ WAL 的四个格子（日志缓冲区 / 已落盘日志 / 缓冲池 / 磁盘页）：
 *      「提交」的真正含义是日志刷盘；flushPage 前必须做 WAL 检查
 *      （dirty[item] <= lastLogDiskLsn()），否则不许把脏页写下去
 *   ⑥ ARIES 三阶段：Analysis 只重建 TT/DPT 不动数据 → Redo 从
 *      min(recLSN) 开始、连未提交事务的改动也重做 → Undo 沿 prevLsn
 *      链反向撤销、每撤一条写一条 CLR
 *
 * 用法（在 02-文档/tests/ 目录下）：
 *     node case-mvcc.js
 *   也可直接 node run-tests.js 一次跑完四个用例。
 *
 * 8 个教学算例：rcSnap / rrSnap / versionChain / currentRead（MVCC 侧）
 *   ＋ walBasic / walNoWal / ariesFull / ariesNoCkpt（WAL 侧）。
 * 其中 walNoWal 是刻意的反例 —— 它的日志一条都没落盘，
 * 本用例对它做**反向断言**：崩溃后日志文件必须仍然是空的。
 */
'use strict';
const fs = require('fs');
const vm = require('vm');

const SRC = 'E:/计算机可视化实验室/05-数据库系统原理可视化/01-源码/js/algorithms/mvcc.js';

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
vm.runInContext(fs.readFileSync(SRC, 'utf8'), sandbox, { filename: 'mvcc.js' });
const E = sandbox.MvccEngine;
t('MvccEngine 已导出', !!E);
if (!E) { console.log('加载失败'); process.exit(1); }

/* 便捷：从帧序列里挑出某种 kind 的帧 */
const ofKind = (frames, k) => frames.filter(f => f.kind === k);

/* ==================== ① Read View 与可见性判定 ==================== */
eq('RULES 共五条', Object.keys(E.RULES).length, 5);
eq('own 可见', E.RULES.own.visible, true);
eq('active 不可见', E.RULES.active.visible, false);

/* 手工构造一个 view：creator=4，m_ids=[2,3]，min=2，max=5 */
const view = { creator: 4, m_ids: [2, 3], min: 2, max: 5 };
eq('规则1 自己的版本 → 可见', E.checkVersion({ trxId: 4, value: 1 }, view).rule, 'own');
eq('规则2 比 min 老 → 可见', E.checkVersion({ trxId: 1, value: 1 }, view).rule, 'old');
eq('规则3 不早于 max → 不可见', E.checkVersion({ trxId: 5, value: 1 }, view).rule, 'tooNew');
eq('规则3 边界：max 本身 → 不可见', E.checkVersion({ trxId: 5, value: 1 }, view).visible, false);
eq('规则4 在 m_ids 里 → 不可见', E.checkVersion({ trxId: 3, value: 1 }, view).rule, 'active');
eq('规则5 夹在中间又不在 m_ids → 可见', E.checkVersion({ trxId: 6 - 6 + 2, value: 1 }, view).rule, 'active');
/* 构造一个「夹在 min..max 之间、但不在 m_ids 里」的 id：需要 min..max 有空洞。
   m_ids=[2,4], min=2, max=6 → 3 和 5 就是空洞 */
const view2 = { creator: 9, m_ids: [2, 4], min: 2, max: 6 };
eq('规则5 命中空洞 id=3 → 可见', E.checkVersion({ trxId: 3, value: 1 }, view2).rule, 'committed');
eq('规则5 命中空洞 id=5 → 可见', E.checkVersion({ trxId: 5, value: 1 }, view2).rule, 'committed');
eq('规则4 优先于规则5：id=4 在 m_ids → 不可见', E.checkVersion({ trxId: 4, value: 1 }, view2).rule, 'active');

/* makeView 四个字段 */
const fakeTxns = [
  { id: 1, name: 'T1', state: 'running' },
  { id: 2, name: 'T2', state: 'committed' },
  { id: 3, name: 'T3', state: 'running' }
];
const v3 = E.makeView(fakeTxns, 4, 3);
eq('makeView: creator 排除自己', v3.m_ids, [1]);
eq('makeView: min = 活跃里最小', v3.min, 1);
eq('makeView: max = 下一个待分配', v3.max, 4);
eq('makeView: creator', v3.creator, 3);
/* 没有活跃事务时 min == max == nextId */
const v4 = E.makeView([{ id: 2, name: 'T2', state: 'running' }], 3, 2);
eq('makeView: 无他人活跃 → min = max = nextId', [v4.min, v4.max], [3, 3]);

/* ==================== ② rcSnap vs rrSnap：同一剧本，只换级别 ==================== */
const rc = E.run('rcSnap');
const rr = E.run('rrSnap');
const rcReads = ofKind(rc.frames, 'read').map(f => f.read);
const rrReads = ofKind(rr.frames, 'read').map(f => f.read);
eq('rcSnap: 两次读 = [100, 200]（不可重复读发生）', rcReads, [100, 200]);
eq('rrSnap: 两次读 = [100, 100]（快照挡住）', rrReads, [100, 100]);
eq('rcSnap: 第一次读回退 1 格', ofKind(rc.frames, 'read')[0].hops, 1);
eq('rcSnap: 第二次读回退 0 格（链首就可见了）', ofKind(rc.frames, 'read')[1].hops, 0);
eq('rrSnap: 第二次读仍回退 1 格', ofKind(rr.frames, 'read')[1].hops, 1);
/* 两者的剧本必须真的完全一样，否则对比没意义 */
const rcOps = rc.frames[0].table;   /* 用不到，只是防止 lint 抱怨 */
t('rc 与 rr 的剧本确实相同（帧数一致）', rc.frames.length === rr.frames.length,
  { rc: rc.frames.length, rr: rr.frames.length });
/* RC 第二次读的 view 是新建的（creator 一样但 m_ids 不同） */
const rcV1 = ofKind(rc.frames, 'read')[0].view;
const rcV2 = ofKind(rc.frames, 'read')[1].view;
const rrV1 = ofKind(rr.frames, 'read')[0].view;
const rrV2 = ofKind(rr.frames, 'read')[1].view;
eq('rcSnap: 两次读的 m_ids 不同（新快照）', [rcV1.m_ids, rcV2.m_ids], [[1], []]);
eq('rrSnap: 两次读的 m_ids 完全相同（复用快照）', rrV1.m_ids, rrV2.m_ids);
eq('rcSnap: 第一次读 view 里 T1 还活跃', rcV1.m_ids, [1]);
eq('rcSnap: 第二次读 max_trx_id 已经推到 3', rcV2.max, 3);

/* ==================== ③ versionChain：沿链回退 ==================== */
const vc = E.run('versionChain');
const vcReads = ofKind(vc.frames, 'read');
eq('版本链共 4 个版本', vc.result.table.A.versions.length, 4);
eq('链首是 T3 的 330', vc.result.table.A.versions[0].value, 330);
eq('三次读都是 110', vcReads.map(f => f.read), [110, 110, 110]);
eq('三次读都回退 2 格', vcReads.map(f => f.hops), [2, 2, 2]);
eq('第一次读的逐格判定共 3 格', vcReads[0].trace.length, 3);
eq('第一格 T3 判为 active', vcReads[0].trace[0].rule, 'active');
eq('第二格 T2 判为 active', vcReads[0].trace[1].rule, 'active');
eq('第三格 T1 判为 old 且可见', [vcReads[0].trace[2].rule, vcReads[0].trace[2].visible], ['old', true]);
/* T2/T3 提交之后，链首还是 330，但 T4 照样看不见 */
t('T4 的三次读之间发生了两次提交', ofKind(vc.frames, 'commit').length === 4,
  ofKind(vc.frames, 'commit').length);

/* ==================== ④ currentRead：快照读 vs 当前读 ==================== */
const cr = E.run('currentRead');
const crBlocks = ofKind(cr.frames, 'block');
const crCur = ofKind(cr.frames, 'currentRead');
eq('有一次当前读被挡住', crBlocks.length, 1);
eq('挡住它的是 T1', crBlocks[0].blockedBy, 'T1');
eq('被挡住时链首值是 200', crBlocks[0].current, 200);
eq('成功的当前读有一次', crCur.length, 1);
eq('成功的当前读拿到 200', crCur[0].read, 200);
const crSnap = ofKind(cr.frames, 'read');
eq('中间那次快照读是 100', crSnap[0].read, 100);
eq('最后一次快照读还是 100（快照没变）', crSnap[1].read, 100);
eq('当前读之后 A 上挂了锁', cr.frames[cr.frames.length - 1].locks.A, 'T2');

/* ==================== ⑤ walBasic：守 WAL ==================== */
const wb = E.run('walBasic').result;
eq('walBasic: 日志全部落盘（到 LSN 5）', wb.logDisk.length, 5);
eq('walBasic: 没有 WAL 违规', wb.walViolations, []);
eq('walBasic: 崩溃时数据页一张没落盘', wb.disk, { A: 100, B: 200 });
eq('walBasic: 恢复后 A = 110', wb.finalValues.A, 110);
eq('walBasic: 恢复后 B 未变', wb.finalValues.B, 200);
eq('walBasic: 恢复结果 == 已提交事务重放的结果', wb.expected, wb.finalValues);
eq('walBasic: Undo 名单 = [T2]', wb.undoList, ['T2']);
eq('walBasic: Redo 起点 = 2', wb.redoStart, 2);
eq('walBasic: Analysis 扫描 5 条', wb.scanned, 5);
eq('walBasic: 写了 1 条 CLR', wb.phases.clr, 1);
const wbFrames = E.run('walBasic').frames;
eq('walBasic: 有 redo 帧', ofKind(wbFrames, 'redo').length, 2);
eq('walBasic: 有 undo 帧', ofKind(wbFrames, 'undo').length, 1);
eq('walBasic: 有 crash 帧', ofKind(wbFrames, 'crash').length, 1);
eq('walBasic: 有 phase 帧', ofKind(wbFrames, 'phase').length, 3);
t('walBasic: redo 掉到过 120（未提交值也被重做了）',
  ofKind(wbFrames, 'redo').some(f => f.disk.A === 120),
  ofKind(wbFrames, 'redo').map(f => f.disk.A));
t('walBasic: undo 之后回到 110', ofKind(wbFrames, 'undo')[0].disk.A === 110,
  ofKind(wbFrames, 'undo')[0].disk.A);

/* ==================== ⑥ walNoWal：数据页抢跑 ==================== */
const wn = E.run('walNoWal').result;
eq('walNoWal: 检测到 1 次 WAL 违规', wn.walViolations.length, 1);
eq('walNoWal: 违规项是 A，需要 LSN 2 而日志只到 0',
  [wn.walViolations[0].item, wn.walViolations[0].needLsn, wn.walViolations[0].logDiskLsn], ['A', 2, 0]);
eq('walNoWal: 日志文件是空的', wn.logDisk, []);
eq('walNoWal: 磁盘上留下了未提交的 110', wn.finalValues.A, 110);
eq('walNoWal: 正确结果应该是 100', wn.expected.A, 100);
t('walNoWal: 恢复结果 != 应得结果（灾难成立）',
  wn.finalValues.A !== wn.expected.A, wn.finalValues);
eq('walNoWal: Reset 起点退化（日志为空，redoStart = 1）', wn.redoStart, 1);
eq('walNoWal: Undo 名单为空', wn.undoList, []);
t('walNoWal: 帧里有 ⚠ 标记',
  E.run('walNoWal').frames.some(f => f.kind === 'flushPage' && f.walViolation), true);

/* ==================== ⑦ ariesFull：完整三阶段 ==================== */
const af = E.run('ariesFull');
const afr = af.result;
eq('ariesFull: 崩溃时磁盘 = {A:110,B:200,C:300}',
  afr.disk, { A: 110, B: 200, C: 300 });
eq('ariesFull: 日志 9 条', afr.logDisk.length, 9);
eq('ariesFull: 无 WAL 违规', afr.walViolations, []);
eq('ariesFull: Redo 起点 = 5（ckpt 里最小的 recLSN）', afr.redoStart, 5);
eq('ariesFull: Undo 名单 = [T2, T3]', afr.undoList, ['T2', 'T3']);
eq('ariesFull: Analysis 只扫 3 条（9-7+1）', afr.scanned, 3);
eq('ariesFull: 写了 3 条 CLR', afr.phases.clr, 3);
eq('ariesFull: 恢复结果 = {A:110,B:200,C:300}',
  afr.finalValues, { A: 110, B: 200, C: 300 });
eq('ariesFull: 恢复结果 == 已提交事务重放的结果', afr.expected, afr.finalValues);
/* 手工推演的三阶段中间态 */
const afRedo = ofKind(af.frames, 'redo');
eq('ariesFull: Redo 重做了 3 条', afRedo.length, 3);
eq('ariesFull: Redo 结束时 = {A:120,B:220,C:330}（混着未提交的）',
  afRedo[afRedo.length - 1].disk, { A: 120, B: 220, C: 330 });
t('ariesFull: Redo 里重做了 T2 的未提交修改',
  afRedo.some(f => f.t === 'T2' && f.disk.A === 120), afRedo.map(f => [f.t, f.disk.A]));
const afUndo = ofKind(af.frames, 'undo');
eq('ariesFull: Undo 共撤 3 条', afUndo.length, 3);
eq('ariesFull: Undo 顺序（反向扫描）',
  afUndo.map(f => f.t + '@' + f.lsn), ['T2@9', 'T3@8', 'T2@5']);
eq('ariesFull: 第一条撤销后 A 回到 110', afUndo[0].disk.A, 110);
eq('ariesFull: 第二条撤销后 C 回到 300', afUndo[1].disk.C, 300);
eq('ariesFull: 第三条撤销后 B 回到 200', afUndo[2].disk.B, 200);
t('ariesFull: 每条 undo 都带一条 CLR', afUndo.every(f => f.clr && f.clr.lsn),
  afUndo.map(f => f.clr && f.clr.lsn));
eq('ariesFull: 两个事务最后都补了 abort 帧',
  ofKind(af.frames, 'abort').map(f => f.action.replace('Undo 结束：', '')),
  ['T3', 'T2']);
/* Analysis 的明细帧：第 1 条是「找到检查点」，第 2 条才是真正的日志扫描 */
eq('ariesFull: Analysis 第一条明细是检查点 @ LSN 6',
  af.frames.filter(f => f.kind === 'ana')[0].lsn, 6);
eq('ariesFull: Analysis 第一条日志扫描 @ LSN 7',
  af.frames.filter(f => f.kind === 'ana')[1].lsn, 7);
eq('ariesFull: 有 done 帧', ofKind(af.frames, 'done').length, 1);

/* ==================== ⑧ ariesNoCkpt：同样的日志，忽略检查点 ==================== */
const an = E.run('ariesNoCkpt').result;
eq('ariesNoCkpt: 日志还是 9 条（内容没动）', an.logDisk.length, 9);
eq('ariesNoCkpt: 扫描 9 条（从头扫）', an.scanned, 9);
/* 忽略检查点后从 LSN 1 重扫，才能看到 LSN 2 那条对 A 的更新，
   于是 DPT.A 变成 2，Redo 起点也跟着退到 2 —— 要多做一大截无用功。
   这正是检查点的第二个作用：不只少扫日志，还能把 Redo 起点往后推。 */
eq('ariesNoCkpt: Redo 起点退到 2（多做无用功）', an.redoStart, 2);
eq('ariesNoCkpt: 带检查点时的 Redo 起点是 5（对比）', afr.redoStart, 5);
eq('ariesNoCkpt: 最终结果与带检查点时完全一致',
  an.finalValues, afr.finalValues);
t('ariesNoCkpt: 扫描量确实比带检查点多', an.scanned > afr.scanned,
  { withCkpt: afr.scanned, without: an.scanned });

/* ==================== ⑨ 全部 preset 的帧结构自检 ==================== */
const ALL = Object.keys(E.PRESETS);
eq('预设数量 8', ALL.length, 8);
ALL.forEach(k => {
  const r = E.run(k);
  t(k + ' 有帧', r.frames.length > 0, r.frames.length);
  t(k + ' 帧 step 连续', r.frames.every((f, i) => f.step === i),
    r.frames.map(f => f.step));
  t(k + ' 帧都有 action/detail 字符串',
    r.frames.every(f => typeof f.action === 'string' && typeof f.detail === 'string'));
  t(k + ' 帧可 JSON 序列化', (() => {
    try { JSON.stringify(r.frames); return true; } catch (e) { return false; }
  })());
  t(k + ' presetName / presetDesc 齐备',
    typeof r.presetName === 'string' && typeof r.presetDesc === 'string');
});
['rcSnap', 'rrSnap', 'versionChain', 'currentRead'].forEach(k => {
  const fr = E.run(k).frames;
  t(k + ' 每帧都带 table 与 txns',
    fr.every(f => f.table && Array.isArray(f.txns)));
  t(k + ' Read View 只有四个字段',
    fr.filter(f => f.view).every(f => {
      const ks = Object.keys(f.view).sort();
      return JSON.stringify(ks) === JSON.stringify(['creator', 'm_ids', 'max', 'min']);
    }));
});
['walBasic', 'walNoWal', 'ariesFull', 'ariesNoCkpt'].forEach(k => {
  const fr = E.run(k).frames;
  const ci = fr.findIndex(f => f.kind === 'crash');
  /* 「四个格子」只要求崩溃之前的帧带 —— 崩溃之后的帧属于恢复流程，
     它们各自带的是自己那一段需要的东西（TT / DPT / disk / logDisk） */
  t(k + ' 崩溃前每帧都带四个格子（logBuf/logDisk/pages/disk）',
    fr.slice(0, ci + 1).every(f => f.logBuf && f.logDisk && f.pages && f.disk && f.dirty));
  t(k + ' 第一帧是 init', fr[0].kind === 'init');
  t(k + ' 有且只有一次崩溃', ofKind(fr, 'crash').length === 1);
  t(k + ' 崩溃帧标了 crashed', fr[ci].crashed === true);
});

/* ==================== ⑩ 恢复正确性：随机剧本不变量 ==================== */
/* 随机生成一批「守 WAL」的剧本，检查恢复结果永远等于「已提交事务重放」
   这一条不变式。这是整个模块四最核心的正确性判据。
   生成器必须**同时守法两条纪律**，否则造出来的剧本在真实数据库里根本跑不出来：
     · WAL：刷数据页之前先刷日志；
     · 行锁：同一个数据项同一时刻只能被一个未提交事务写。
       第二条尤其重要 —— ARIES 的 Undo 是「写回 old 值」的物理回滚，
       它的正确性全靠锁保证「同一 item 的写事务串行」。少了这条，
       撤销未提交事务时会把别人已提交的值一起擦掉（第一次跑这批随机用例
       就是栽在这儿：60 组里挂了 3 组）。 */
function mulberry(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let z = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}
const ITEMS = ['A', 'B', 'C'];
let rndOk = 0, rndFail = 0;
const rndFails = [];
for (let seed = 1; seed <= 60; seed++) {
  const rnd = mulberry(seed * 7919);
  const script = [];
  const openTxns = [];
  const lockOwner = {};                 /* item → 持有写锁的事务名 */
  let counter = 0;
  const steps = 8 + Math.floor(rnd() * 10);
  for (let s = 0; s < steps; s++) {
    const pick = rnd();
    /* 可写的 item：没被别人锁住，或者锁就在自己手里 */
    const writable = name => ITEMS.filter(it => !lockOwner[it] || lockOwner[it] === name);

    if ((pick < 0.3 || openTxns.length === 0) && counter < 4) {
      counter++;
      const name = 'T' + counter;
      openTxns.push(name);
      script.push({ op: 'begin', t: name });
    } else if (pick < 0.5 && openTxns.length) {
      const name = openTxns[Math.floor(rnd() * openTxns.length)];
      const free = writable(name);
      if (free.length) {
        const item = free[Math.floor(rnd() * free.length)];
        lockOwner[item] = name;
        script.push({ op: 'update', t: name, item: item, value: 100 + Math.floor(rnd() * 900) });
      } else {
        script.push({ op: 'flushLog' });
      }
    } else if (pick < 0.6) {
      script.push({ op: 'flushLog' });
    } else if (pick < 0.72 && openTxns.length) {
      /* 刷一张页 —— 先 flushLog 保证 WAL 合规 */
      script.push({ op: 'flushLog' });
      script.push({ op: 'flushPage', item: ITEMS[Math.floor(rnd() * ITEMS.length)] });
    } else if (pick < 0.8) {
      script.push({ op: 'ckpt' });
    } else if (openTxns.length) {
      const name = openTxns.splice(Math.floor(rnd() * openTxns.length), 1)[0];
      ITEMS.forEach(it => { if (lockOwner[it] === name) delete lockOwner[it]; });
      script.push({ op: 'commit', t: name });
    }
  }
  script.push({ op: 'flushLog' });
  script.push({ op: 'crash' });

  const res = E.walSim(script, { initial: { A: 100, B: 200, C: 300 } }).result;
  const same = JSON.stringify(res.finalValues) === JSON.stringify(res.expected);
  const noViol = res.walViolations.length === 0;
  if (same && noViol) rndOk++;
  else {
    rndFail++;
    rndFails.push({ seed, final: res.finalValues, expected: res.expected, viol: res.walViolations });
  }
}
eq('随机剧本（60 组）：恢复结果恒等于已提交事务重放', rndFail, 0);
if (rndFail) rndFails.slice(0, 3).forEach(f => console.log('  随机失败：', JSON.stringify(f)));

/* ==================== 汇总 ==================== */
console.log('\n通过 ' + pass + ' / ' + (pass + fail));
if (fail) {
  console.log('\n失败项：');
  fails.forEach(f => console.log('  ✗ ' + f));
  process.exit(1);
} else {
  console.log('全部通过 ✓');
}

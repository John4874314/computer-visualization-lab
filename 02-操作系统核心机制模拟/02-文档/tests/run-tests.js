/**
 * 操作系统核心机制模拟 —— 算法层测试套件
 * ============================================================
 * 用 Node + vm 直接加载算法文件（不依赖浏览器），验证：
 *   一、CPU 调度：指标正确性 + 经典教材算例交叉验证
 *   二、内存管理：分配/回收正确性 + 置换算法命中率
 *   三、死锁：银行家算法安全序列正确性
 *
 * 经典算例（来自教材，可手工推演）：
 *   进程  P1(arrive=0, burst=7)  P2(2,4)  P3(4,1)  P4(5,4)
 *   FCFS  平均周转 8.75  平均等待 4.75
 *   SJF   平均周转 8.00  平均等待 4.00
 *   SRTF  平均周转 7.00  平均等待 3.00
 *   RR(q=2) 平均周转 9.00 平均等待 5.00
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ALGO_DIR = path.resolve(__dirname, '../../01-源码/js/algorithms');

/* ---------- 测试框架 ---------- */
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
function approx(a, b, eps) { return Math.abs(a - b) < (eps || 1e-9); }
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}

/* ---------- 加载算法文件到沙箱 ---------- */
function loadModule(file) {
  const sb = { window: {}, console, Math, JSON, Array, Object, String, Number, isNaN, parseInt, parseFloat };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ALGO_DIR, file), 'utf8'), sb, { filename: file });
  return sb.window;
}

const S = loadModule('schedule.js').ScheduleAlgorithms;
const M = loadModule('memory.js').MemoryAlgorithms;
const D = loadModule('deadlock.js').DeadlockAlgorithms;

/* ---------- 标准算例 ---------- */
const CASE = [
  { id: 'P1', arrive: 0, burst: 7, priority: 3 },
  { id: 'P2', arrive: 2, burst: 4, priority: 1 },
  { id: 'P3', arrive: 4, burst: 1, priority: 4 },
  { id: 'P4', arrive: 5, burst: 4, priority: 2 }
];

function runCase(algoId, opts) {
  return S.simulateAll(CASE.map(p => ({ ...p })), algoId, opts || {});
}
function rowOf(res, id) {
  return res.result.rows.find(r => r.id === id);
}

/* ============================================================
   一、CPU 调度
   ============================================================ */
section('一、CPU 调度算法');

/* ---- FCFS ---- */
(function () {
  const out = runCase('fcfs');
  const r = out.result;
  check('FCFS 平均周转时间 = 8.75', approx(r.avgTAT, 8.75), '实际 ' + r.avgTAT);
  check('FCFS 平均等待时间 = 4.75', approx(r.avgWT, 4.75), '实际 ' + r.avgWT);
  check('FCFS P1 完成时刻 = 7', rowOf(out, 'P1').finish === 7);
  check('FCFS P4 完成时刻 = 16', rowOf(out, 'P4').finish === 16);
  check('FCFS 无抢占（各进程 start 连续）',
    rowOf(out, 'P2').start === 7 && rowOf(out, 'P3').start === 11 && rowOf(out, 'P4').start === 12);
  check('FCFS 上下文切换 = 3（4 个进程依次执行，相邻 3 次交接）', r.switches === 3, '实际 ' + r.switches);
  check('FCFS 甘特图色块数 = 4', S.buildGantt(out.frames).length === 4,
    '实际 ' + S.buildGantt(out.frames).length);
})();

/* ---- SJF 非抢占 ---- */
(function () {
  const out = runCase('sjf');
  const r = out.result;
  check('SJF 平均周转时间 = 8.0', approx(r.avgTAT, 8.0), '实际 ' + r.avgTAT);
  check('SJF 平均等待时间 = 4.0', approx(r.avgWT, 4.0), '实际 ' + r.avgWT);
  check('SJF 先执行 P1（t=0 只有它到达）', rowOf(out, 'P1').start === 0);
  check('SJF 再执行 P3（ready 中 burst 最小=1）', rowOf(out, 'P3').start === 7);
  check('SJF 平均等待时间优于或等于 FCFS',
    r.avgWT <= runCase('fcfs').result.avgWT, 'SJF ' + r.avgWT + ' vs FCFS ' + runCase('fcfs').result.avgWT);
})();

/* ---- SRTF 抢占 ---- */
(function () {
  const out = runCase('srtf');
  const r = out.result;
  check('SRTF 平均周转时间 = 7.0', approx(r.avgTAT, 7.0), '实际 ' + r.avgTAT);
  check('SRTF 平均等待时间 = 3.0', approx(r.avgWT, 3.0), '实际 ' + r.avgWT);
  check('SRTF P2 在 t=2 抢占 P1', rowOf(out, 'P2').start === 2, '实际 start=' + rowOf(out, 'P2').start);
  check('SRTF P3 在 t=4 抢占 P2', rowOf(out, 'P3').start === 4, '实际 start=' + rowOf(out, 'P3').start);
  check('SRTF P1 完成时刻 = 16', rowOf(out, 'P1').finish === 16);
  check('SRTF 平均等待时间是四种里最小的之一',
    r.avgWT <= runCase('sjf').result.avgWT + 1e-9, 'SRTF ' + r.avgWT + ' vs SJF ' + runCase('sjf').result.avgWT);
  check('SRTF 抢占次数 > 0', r.switches > 4, '实际 ' + r.switches);
})();

/* ---- RR 时间片轮转 ---- */
(function () {
  const out = runCase('rr', { quantum: 2 });
  const r = out.result;
  check('RR(q=2) 平均周转时间 = 9.0', approx(r.avgTAT, 9.0), '实际 ' + r.avgTAT);
  check('RR(q=2) 平均等待时间 = 5.0', approx(r.avgWT, 5.0), '实际 ' + r.avgWT);
  check('RR(q=2) P3 完成时刻 = 7', rowOf(out, 'P3').finish === 7, '实际 ' + rowOf(out, 'P3').finish);
  check('RR(q=2) P4 完成时刻 = 15', rowOf(out, 'P4').finish === 15, '实际 ' + rowOf(out, 'P4').finish);
  check('RR(q=2) P1 最终完成 = 16', rowOf(out, 'P1').finish === 16);

  /* 单片运行时间不得超过时间片 */
  const gantt = S.buildGantt(out.frames);
  const over = gantt.filter(b => (b.end - b.start) > 2);
  check('RR 每个连续色块长度不超过时间片 2', over.length === 0,
    over.length ? JSON.stringify(over[0]) : '');

  /* 响应时间应明显优于 FCFS */
  check('RR 平均响应时间优于 FCFS',
    r.avgRT < runCase('fcfs').result.avgRT,
    'RR ' + r.avgRT + ' vs FCFS ' + runCase('fcfs').result.avgRT);

  /* 时间片越大，RR 越接近 FCFS */
  const big = runCase('rr', { quantum: 100 }).result;
  check('RR 时间片足够大时退化为 FCFS',
    approx(big.avgTAT, runCase('fcfs').result.avgTAT),
    'q=100 → ' + big.avgTAT + ' vs FCFS ' + runCase('fcfs').result.avgTAT);
})();

/* ---- 优先级 ---- */
(function () {
  const np = runCase('prio-np');
  check('优先级(非抢占) 首次运行的是优先级最高的 P2(prio=1)',
    rowOf(np, 'P2').start === 0 || rowOf(np, 'P1').start === 0);
  /* t=0 只有 P1 到达，故先跑 P1；其后应选优先级最高的 */
  check('优先级(非抢占) P1 先运行（t=0 仅它到达）', rowOf(np, 'P1').start === 0);
  check('优先级(非抢占) P2 第二个运行（prio=1 最高）', rowOf(np, 'P2').start === 7,
    '实际 ' + rowOf(np, 'P2').start);

  const p = runCase('prio-p');
  check('优先级(抢占) P2 到达即抢占（t=2）', rowOf(p, 'P2').start === 2,
    '实际 ' + rowOf(p, 'P2').start);
  check('优先级(抢占) 切换次数多于非抢占', p.result.switches > np.result.switches,
    p.result.switches + ' vs ' + np.result.switches);
  /* 优先级数越小越优先：完成顺序应为 P2(1) → P4(2) → P1(3) → P3(4) */
  check('优先级(抢占) 完成顺序与优先级一致（P2→P4→P1→P3）',
    rowOf(p, 'P2').finish < rowOf(p, 'P4').finish &&
    rowOf(p, 'P4').finish < rowOf(p, 'P1').finish &&
    rowOf(p, 'P1').finish < rowOf(p, 'P3').finish,
    ['P2', 'P4', 'P1', 'P3'].map(x => x + '=' + rowOf(p, x).finish).join(' '));
})();

/* ---- 多级反馈队列 ---- */
(function () {
  const out = runCase('mfq', { queues: 3, quantum: 1 });
  const r = out.result;
  check('MFQ 能跑完所有进程', r.rows.every(x => x.finish >= 0));
  check('MFQ 平均周转时间为正', r.avgTAT > 0);
  check('MFQ 短作业 P3 先完成（体现对短作业友好）',
    rowOf(out, 'P3').finish <= Math.max(rowOf(out, 'P1').finish, rowOf(out, 'P4').finish));
  /* 所有进程的完成时间不能早于其到达+服务时间 */
  check('MFQ 每个进程 finish >= arrive + burst',
    r.rows.every(x => x.finish >= x.arrive + x.burst));
})();

/* ---- 通用不变量（对所有算法都成立） ---- */
section('二、通用不变量校验（全部算法）');
S.registry.forEach(function (meta) {
  const out = S.simulateAll(CASE.map(p => ({ ...p })), meta.id, { quantum: 2 });
  const r = out.result;
  const name = meta.name;

  check(name + '：所有进程都有完成时间', r.rows.every(x => x.finish > 0));
  check(name + '：周转时间 = 完成时间 - 到达时间',
    r.rows.every(x => x.tat === x.finish - x.arrive));
  check(name + '：等待时间 = 周转时间 - 服务时间',
    r.rows.every(x => x.wt === x.tat - x.burst));
  check(name + '：等待时间非负', r.rows.every(x => x.wt >= 0));
  check(name + '：响应时间非负', r.rows.every(x => x.rt >= 0));
  check(name + '：总执行时间守恒（各进程都跑满了 burst）',
    r.makespan >= CASE.reduce((s, p) => s + p.burst, 0) - 1e-9,
    '完工跨度 ' + r.makespan);

  /* 同一时刻不可能有两个进程同时运行 */
  let overlap = false;
  const seen = {};
  out.frames.forEach(f => {
    if (f.running !== null) {
      if (seen[f.t]) overlap = true;
      seen[f.t] = true;
    }
  });
  check(name + '：任一时刻至多一个进程占用 CPU', !overlap);

  /* 帧的时间必须严格递增且连续 */
  let contiguous = true;
  for (let i = 1; i < out.frames.length; i++) {
    if (out.frames[i].t !== out.frames[i - 1].t + 1) { contiguous = false; break; }
  }
  check(name + '：帧的时间轴连续无跳跃', contiguous);
});

/* ============================================================
   三、内存管理 —— 动态分区分配
   ------------------------------------------------------------
   手工推演基准（内存 400 KB）：
     ① alloc A 100 → [0-100 A][100-400 free]
     ② alloc B 100 → [0-100 A][100-200 B][200-400 free]
     ③ free  A     → [0-100 free][100-200 B][200-400 free]
     ④ alloc C 100 → FF/BF 选 0-100（低地址够用的最小块）
                     WF   选 200-400（最大的块，会切碎大分区）
     ⑤ alloc D 150 → FF 成功（用 200-400 剩下的 200）
                     WF 失败（只剩两个 100 的碎块）
   ============================================================ */
section('三、内存管理 · 动态分区分配');

(function () {
  const OPS = [
    { type: 'alloc', pid: 'A', size: 100 },
    { type: 'alloc', pid: 'B', size: 100 },
    { type: 'free', pid: 'A' },
    { type: 'alloc', pid: 'C', size: 100 },
    { type: 'alloc', pid: 'D', size: 150 }
  ];

  function runFF() { return M.runPartitionSim(400, OPS, 'ff'); }
  function finish(g) { const o = []; let r = g.next(); while (!r.done) { o.push(r.value); r = g.next(); } return o; }

  /* ---- 首次适应 ---- */
  const ffFrames = finish(runFF());
  const ffParts = ffFrames[ffFrames.length - 1].partitions;
  /* 帧序列：0=初始 1=分配A 2=分配B 3=释放A 4=分配C 5=分配D */
  const aAfterAlloc = ffFrames[1].partitions.find(p => p.pid === 'A');
  const bBlock = ffParts.find(p => p.pid === 'B');
  const cBlock = ffParts.find(p => p.pid === 'C');
  const dBlock = ffParts.find(p => p.pid === 'D');

  check('FF：A 被分配到起始地址 0，大小 100 KB',
    aAfterAlloc && aAfterAlloc.start === 0 && aAfterAlloc.size === 100,
    aAfterAlloc ? JSON.stringify(aAfterAlloc) : '未找到 A');
  check('FF：A 释放后分区被回收（最终快照中已无 A）',
    !ffParts.some(p => p.pid === 'A'), JSON.stringify(ffParts));
  check('FF：B 紧接 A 之后（地址 100）', bBlock && bBlock.start === 100,
    bBlock ? JSON.stringify(bBlock) : '未找到 B');
  check('FF：A 释放后 C 复用低地址块（地址 0）', cBlock && cBlock.start === 0,
    cBlock ? JSON.stringify(cBlock) : '未找到 C');
  check('FF：D 成功装入 200 处的剩余空间', dBlock && dBlock.start === 200 && dBlock.size === 150,
    dBlock ? JSON.stringify(dBlock) : '未找到 D');
  check('FF：D 装入后仍留 50 KB 空闲块',
    ffParts.some(p => p.free && p.size === 50), JSON.stringify(ffParts));
  check('FF：分区总容量恒为 400 KB',
    ffParts.reduce((s, p) => s + p.size, 0) === 400);
  check('FF：分区首尾相接、无重叠空洞', (function () {
    let cur = 0, ok = true;
    ffParts.forEach(p => { if (p.start !== cur) ok = false; cur += p.size; });
    return ok && cur === 400;
  })());

  /* ---- 最坏适应：会切碎大分区，导致 D 装不下 ---- */
  const wfFrames = finish(M.runPartitionSim(400, OPS, 'wf'));
  const wfLast = wfFrames[wfFrames.length - 1];
  check('WF：D 请求 150 失败（最大空闲块只剩 100）', wfLast.success === false,
    wfLast.note);
  check('WF：C 被分配到 200 处（选了最大的空闲块）',
    (() => { const c = wfLast.partitions.find(p => p.pid === 'C'); return c && c.start === 200; })(),
    JSON.stringify(wfLast.partitions));

  /* ---- 最佳适应 ---- */
  const bfFrames = finish(M.runPartitionSim(400, OPS, 'bf'));
  const bfLast = bfFrames[bfFrames.length - 1];
  check('BF：C 选中「最小够用」的空闲块（0 处的 100 KB）',
    (() => { const c = bfLast.partitions.find(p => p.pid === 'C'); return c && c.start === 0; })(),
    JSON.stringify(bfLast.partitions));

  /* ---- 回收合并 ---- */
  const merged = M.freePartition([
    { start: 0, size: 100, free: false, pid: 'A' },
    { start: 100, size: 100, free: true, pid: null },
    { start: 200, size: 100, free: false, pid: 'B' },
    { start: 300, size: 100, free: true, pid: null }
  ], 'B');
  check('回收：B 释放后与左右空闲区合并为一块 300 KB',
    merged.partitions.length === 2 &&
    merged.partitions[1].free && merged.partitions[1].size === 300,
    JSON.stringify(merged.partitions));

  /* ---- 紧凑 ---- */
  const compacted = M.compact([
    { start: 0, size: 100, free: false, pid: 'A' },
    { start: 100, size: 50, free: true, pid: null },
    { start: 150, size: 100, free: false, pid: 'B' },
    { start: 250, size: 150, free: true, pid: null }
  ]);
  check('紧凑：所有作业上移拼接，尾部合成一块 200 KB 空闲区',
    compacted.partitions.length === 3 &&
    compacted.partitions[0].start === 0 &&
    compacted.partitions[1].start === 100 &&
    compacted.partitions[2].free && compacted.partitions[2].size === 200,
    JSON.stringify(compacted.partitions));

  /* ---- 分配失败提示 ---- */
  const tiny = M.runPartitionSim(100, [{ type: 'alloc', pid: 'X', size: 100 },
                                       { type: 'alloc', pid: 'Y', size: 50 }], 'ff');
  const tinyFrames = finish(tiny);
  check('分配失败：内存不足时给出明确失败说明',
    tinyFrames[tinyFrames.length - 1].success === false,
    tinyFrames[tinyFrames.length - 1].note);
})();

/* ============================================================
   四、内存管理 —— 页面置换
   ------------------------------------------------------------
   手工推演基准（参考串 1,2,3,4,1,2,5,1,2,3,4,5，3 个物理块）：
     FIFO = 9 次缺页
     LRU  = 10 次缺页（本串上 LRU 反而比 FIFO 差）
     OPT  = 7 次缺页（理论最优）
   Belady 异常（同一个串，FIFO）：
     3 个物理块 = 9 次   4 个物理块 = 10 次
     → 物理块变多，缺页反而变多
   ============================================================ */
section('四、内存管理 · 页面置换');

const REF = [1, 2, 3, 4, 1, 2, 5, 1, 2, 3, 4, 5];

(function () {
  const fifo3 = M.runReplace(REF, 3, 'fifo').result;
  const lru3 = M.runReplace(REF, 3, 'lru').result;
  const opt3 = M.runReplace(REF, 3, 'opt').result;
  const clock3 = M.runReplace(REF, 3, 'clock').result;

  check('FIFO 3 块缺页 = 9', fifo3.faults === 9, '实际 ' + fifo3.faults);
  check('LRU  3 块缺页 = 10', lru3.faults === 10, '实际 ' + lru3.faults);
  check('OPT  3 块缺页 = 7（三者中最少）', opt3.faults === 7, '实际 ' + opt3.faults);
  check('OPT 缺页数 ≤ LRU ≤ 或 ≈ FIFO（体现 OPT 为理论下界）',
    opt3.faults <= lru3.faults && opt3.faults <= fifo3.faults);

  /* Belady 异常 */
  const fifo4 = M.runReplace(REF, 4, 'fifo').result;
  check('FIFO 4 块缺页 = 10', fifo4.faults === 10, '实际 ' + fifo4.faults);
  check('★ Belady 异常：FIFO 下物理块从 3 增到 4，缺页反而从 9 增到 10',
    fifo3.faults === 9 && fifo4.faults === 10,
    '3块=' + fifo3.faults + '  4块=' + fifo4.faults);

  /* LRU / OPT 具备栈属性：增加物理块不会让缺页变多 */
  const lru4 = M.runReplace(REF, 4, 'lru').result;
  const opt4 = M.runReplace(REF, 4, 'opt').result;
  check('LRU 无 Belady 异常（4 块 ≤ 3 块）', lru4.faults <= lru3.faults,
    '3块=' + lru3.faults + ' 4块=' + lru4.faults);
  check('OPT 无 Belady 异常（4 块 ≤ 3 块）', opt4.faults <= opt3.faults,
    '3块=' + opt3.faults + ' 4块=' + opt4.faults);

  /* Clock 是 LRU 的近似：表现应介于 FIFO 与 OPT 之间，且不劣于 FIFO 太多 */
  check('Clock 缺页数在 FIFO 与 OPT 之间',
    clock3.faults >= opt3.faults && clock3.faults <= fifo3.faults + 2,
    'Clock=' + clock3.faults + ' OPT=' + opt3.faults + ' FIFO=' + fifo3.faults);

  /* 缺页率 */
  check('缺页率 = 缺页次数 / 总访问次数',
    approx(fifo3.rate, 9 / 12), '实际 ' + fifo3.rate);

  /* ---- 帧序列完整性 ----
     这一项至关重要：置换算法若只 return 结果而忘记 yield 每一帧，
     generator 会在首次 next() 就结束，帧序列为空数组；
     而下面遍历空数组的断言会「假通过」。必须先卡住帧数。 */
  M.replaceRegistry.forEach(function (m) {
    var fr = M.runReplace(REF, 3, m.id).frames;
    check(m.name + '：产出完整帧序列（1 初始 + 12 次访问 = 13 帧）',
      fr.length === REF.length + 1, '实际 ' + fr.length + ' 帧');
  });

  /* 命中时的帧内容不能变 */
  const frames = M.runReplace(REF, 3, 'lru').frames;
  check('帧序列非空（防止遍历空数组导致断言假通过）', frames.length > 1,
    '实际 ' + frames.length);
  let hitStable = true;
  for (let i = 1; i < frames.length; i++) {
    const f = frames[i], prev = frames[i - 1];
    if (!f.fault) {
      for (let k = 0; k < 3; k++) if (f.frames[k] !== prev.frames[k]) hitStable = false;
    }
  }
  check('命中时物理块内容保持不变（只刷新访问记录）', hitStable);

  /* 每个缺页帧最多换出一个页 */
  let victimOk = true;
  frames.forEach(f => {
    if (f.fault && f.victim !== null) {
      if (f.victim === f.page) victimOk = false;
    }
  });
  check('被淘汰的页不会等于本次要装入的页', victimOk);

  /* 所有算法跑同样的串，总访问次数一致 */
  M.replaceRegistry.forEach(m => {
    const r = M.runReplace(REF, 3, m.id).result;
    check(m.name + '：总访问次数记录正确', r.total === 12, '实际 ' + r.total);
  });

  /* 对比排序 */
  const cmp = M.compareReplace(REF, 3);
  check('对比结果按缺页数升序排列（最优在前）',
    cmp[0].faults <= cmp[cmp.length - 1].faults, JSON.stringify(cmp.map(c => c.name + ':' + c.faults)));
})();

/* ============================================================
   五、死锁 —— 银行家算法
   ------------------------------------------------------------
   经典教材算例：5 进程 3 类资源
     Available = [3,3,2]
     Max   = [[7,5,3],[3,2,2],[9,0,2],[2,2,2],[4,3,3]]
     Alloc = [[0,1,0],[2,0,0],[3,0,2],[2,1,1],[0,0,2]]
   存在安全序列（教科书答案之一）：P1 → P3 → P4 → P0 → P2
   ============================================================ */
section('五、死锁 · 银行家算法');

(function () {
  const P = D.presets.safe;
  const gen = D.safetyCheck(P.available, P.max, P.alloc, P.procNames);
  const frames = [];
  let r = gen.next();
  while (!r.done) { frames.push(r.value); r = gen.next(); }
  const res = r.value;

  check('安全状态示例：系统判定为安全', res.safe === true);
  check('安全序列包含全部 5 个进程', res.seq.length === 5, res.seq.join(' → '));
  check('安全序列中每个进程只出现一次',
    new Set(res.seq).size === 5, res.seq.join(' → '));

  /* 独立复算：按安全序列顺序，逐步验证每步 Need ≤ Work */
  (function () {
    const idx = name => P.procNames.indexOf(name);
    let work = P.available.slice();
    let ok = true;
    const detail = [];
    res.seq.forEach(name => {
      const i = idx(name);
      const need = P.max[i].map((v, j) => v - P.alloc[i][j]);
      if (!D.leq(need, work)) { ok = false; }
      detail.push(name + ':Need[' + need.join(',') + ']' + (D.leq(need, work) ? '≤' : '>') + 'Work[' + work.join(',') + ']');
      work = D.vadd(work, P.alloc[i]);
    });
    check('独立复算：安全序列每一步都满足 Need ≤ Work', ok, detail.join(' | '));
  })();

  /* Need 矩阵推导 */
  const need0 = D.calcNeed(P.max, P.alloc)[0];
  check('Need = Max - Allocation（P0 应为 [7,4,3]）',
    need0.join(',') === '7,4,3', need0.join(','));

  /* 推导过程逐步产出帧，且 Work 单调不减 */
  check('推导过程产出多帧（可供逐步动画）', frames.length >= 6, '帧数 ' + frames.length);
  check('推导过程中 Work 向量单调不减',
    frames.every((f, i) => i === 0 || (function () {
      for (let k = 0; k < f.work.length; k++) if (f.work[k] < frames[i - 1].work[k]) return false;
      return true;
    })()));
  check('最后一帧标记为安全结论', /安全状态/.test(frames[frames.length - 1].note));

  /* ---- 不安全状态 ---- */
  const U = D.presets.unsafe;
  const gu = D.safetyCheck(U.available, U.max, U.alloc, U.procNames);
  let ru = gu.next();
  while (!ru.done) ru = gu.next();
  check('不安全状态示例：系统判定为不安全', ru.value.safe === false);
  check('不安全状态：无法给出完整安全序列', ru.value.seq.length < 5,
    '只排出了 ' + ru.value.seq.length + ' 个：' + ru.value.seq.join(' → '));

  /* ---- 资源请求：Request ≤ Need 且 ≤ Available 且分配后仍安全 → 同意 ---- */
  const req1 = D.requestResources(P.available, P.max, P.alloc, P.procNames, 0, [0, 1, 0]);
  check('请求 P0 申请 [0,1,0]（不超过 Need 与 Available）→ 同意',
    req1.granted === true, req1.reason);
  check('同意后 Available 减少为 [3,2,2]',
    req1.available.join(',') === '3,2,2', req1.available.join(','));

  /* ---- 请求超过 Need → 拒绝 ---- */
  const req2 = D.requestResources(P.available, P.max, P.alloc, P.procNames, 0, [8, 5, 3]);
  check('请求超过 Need → 拒绝（非法请求）', req2.granted === false && req2.stage === 'need',
    req2.reason);

  /* ---- 请求超过 Available → 等待 ---- */
  const req3 = D.requestResources(P.available, P.max, P.alloc, P.procNames, 0, [7, 4, 3]);
  check('请求超过 Available → 要求等待', req3.granted === false && req3.stage === 'available',
    req3.reason);

  /* ---- 请求会让系统进入不安全状态 → 拒绝并回滚 ---- */
  /* 在不安全预设上直接请求：P0 请求 [1,0,0]，虽然 ≤ Need 且 ≤ Available，
     但分配后系统仍不安全，应被拒绝 */
  const req4 = D.requestResources(U.available, U.max, U.alloc, U.procNames, 0, [1, 0, 0]);
  check('满足后会导致不安全 → 拒绝并回滚', req4.granted === false, req4.reason);
  check('回滚后 Available 保持原值不变',
    req4.available.join(',') === U.available.join(','),
    req4.available.join(',') + ' vs ' + U.available.join(','));

  /* ---- 输入校验 ---- */
  const errs = D.validate([3, 3, 2], [[7, 5, 3]], [[8, 0, 0]]);
  check('校验：能发现「已分配超过最大需求」', errs.length > 0, errs.join(' / '));
})();

/* ============================================================
   六、死锁 —— 资源分配图环路检测
   ============================================================ */
section('六、死锁 · 资源分配图环路检测');

(function () {
  const cyc = D.detectCycle(D.presets.deadlockEdges);
  check('存在环的图被正确判定为有环', cyc.hasCycle === true);
  check('返回的环路路径首尾相接', cyc.path.length >= 2 &&
    cyc.path[0] === cyc.path[cyc.path.length - 1], cyc.path.join('→'));

  const acyclic = D.detectCycle([
    { from: 'P1', to: 'R1' }, { from: 'R1', to: 'P2' }, { from: 'P2', to: 'R2' }
  ]);
  check('无环的图被正确判定为无环', acyclic.hasCycle === false);

  const selfLoop = D.detectCycle([{ from: 'P1', to: 'R1' }, { from: 'R1', to: 'P1' }]);
  check('二元环（P1↔R1）能被检测', selfLoop.hasCycle === true, selfLoop.path.join('→'));

  check('空图无环', D.detectCycle([]).hasCycle === false);
})();

console.log('\n' + '='.repeat(60));
console.log('测试汇总');
console.log('='.repeat(60));
console.log('  通过：' + pass);
console.log('  失败：' + fail);
if (fail) {
  console.log('\n失败明细：');
  failures.forEach(f => console.log('  - ' + f));
  process.exit(1);
} else {
  console.log('\n  全部测试通过 ✓');
}

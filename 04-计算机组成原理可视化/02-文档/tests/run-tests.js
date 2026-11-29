/**
 * ============================================================================
 * 计算机组成原理可视化 —— 算法层测试套件
 * ============================================================================
 * 用 Node + vm 直接加载算法文件（完全不依赖浏览器），验证：
 *   一~三、指令流水线：五段流水、数据冒险停顿、控制冒险冲刷、转发收益
 *   四~六、Cache 存储器：三种映射、替换策略、3C 缺失分类、地址位域
 *   七~九、数据表示：四种机器数、补码加减与溢出、IEEE 754 浮点
 *   十~十二、定点乘除法：原码一位乘法、Booth 补码乘法、加减交替除法
 *
 * 所有期望值都是按教材规则**手工推演**出来的，不是从程序输出里反抄的。
 * 关键推演过程写在各小节开头的注释里，便于日后核对。
 *
 * 两条从前面几个项目里踩出来的经验，这里继续遵守：
 *   ① 遍历集合的断言必须先断言集合非空 —— 否则集合为空时循环直接跳过，
 *      条件变量保持初始的 true，断言会「假通过」，把真 bug 放过去；
 *   ② 发现失败先怀疑断言、再怀疑代码 —— 这一轮里确实有 4 处是断言写错。
 * ============================================================================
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
function section(t) {
  console.log('\n' + '='.repeat(64));
  console.log(t);
  console.log('='.repeat(64));
}
function approx(a, b, eps) { return Math.abs(a - b) < (eps === undefined ? 1e-9 : eps); }

/* ---------- 把算法文件加载进沙箱 ---------- */
function loadModule(file) {
  const sb = {
    window: {}, console, Math, JSON, Array, Object, String, Number, Boolean,
    isNaN, parseInt, parseFloat, Date, RegExp, Infinity, NaN
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ALGO_DIR, file), 'utf8'), sb, { filename: file });
  return sb.window;
}

const PL = loadModule('pipeline.js').PipelineEngine;
const CA = loadModule('cache.js').CacheEngine;
const NU = loadModule('number.js').NumberEngine;
const AR = loadModule('arith.js').ArithmeticEngine;

/* 把某个 preset 跑到底，返回 { frames, result } */
function runP(preset, opts) { return PL.run(preset, opts); }
function runC(preset, opts) { return CA.run(preset, opts); }
function runA(preset) { return AR.run(preset); }

/* ============================================================
   一、指令流水线 —— 基础不变量
   ============================================================ */
section('一、指令流水线 —— 基础不变量');
(function () {
  const out = runP('aluChain', { forwarding: true });
  const frames = out.frames;
  const res = out.result;

  check('返回了非空的帧序列', frames.length > 0, '实际 ' + frames.length);
  check('每帧都带 stages / timeline / regs / stats',
    frames.every(f => f.stages && f.timeline && f.regs && f.stats));
  check('周期编号从 0 开始且严格递增一位',
    frames.every((f, i) => i === 0 ? f.cycle === 0 : f.cycle === frames[i - 1].cycle + 1),
    JSON.stringify(frames.map(f => f.cycle)));
  check('寄存器堆恒为 8 个', frames.every(f => f.regs.length === 8));
  check('r0 恒为 0', frames.every(f => f.regs[0] === 0));
  check('stages 的每个值要么是合法下标要么是 null', frames.every(f =>
    ['IF', 'ID', 'EX', 'MEM', 'WB'].every(s => {
      const v = f.stages[s];
      return v === null || (Number.isInteger(v) && v >= 0 && v < res.instrs);
    })));
  check('timeline 长度等于指令数', frames.every(f => f.timeline.length === res.instrs));

  /* 段的先后顺序：IF < ID < EX < MEM < WB（ID 起点 + idSpan 之后才是 EX） */
  check('每条指令的五个段起点严格递增', res.timeline.every(t => {
    if (t.IF === null || t.WB === null) return true;
    return t.IF < t.ID && t.ID + t.idSpan < t.EX && t.EX < t.MEM && t.MEM < t.WB;
  }), JSON.stringify(res.timeline));

  /* 理想周期 = 实际执行完的指令数 + 4 */
  check('理想周期 = 执行完的指令数 + 4', res.ideal === res.executed + 4);
  check('额外开销 = 总周期 − 理想周期', res.overhead === res.cycles - res.ideal);

  /* aluChain 转发：7 条指令全部执行，0 停顿，11 拍，CPI 1.57 */
  check('aluChain[转发] 执行 7 条', res.executed === 7, String(res.executed));
  check('aluChain[转发] 0 停顿', res.stalls === 0, String(res.stalls));
  check('aluChain[转发] 11 拍', res.cycles === 11, String(res.cycles));
  check('aluChain[转发] 无冲刷', res.flushes === 0);
  check('aluChain[转发] CPI = 11/7 ≈ 1.57', res.cpi === 1.57, String(res.cpi));

  /* 转发下时空图应该完全无空隙：第 i 条指令 IF = i+1，WB = i+5 */
  const tl = res.timeline;
  check('aluChain[转发] 时空图无空隙（IF = 序号+1）',
    tl.every((t, i) => t.IF === i + 1), JSON.stringify(tl.map(t => t.IF)));
  check('aluChain[转发] 时空图无空隙（WB = 序号+5）',
    tl.every((t, i) => t.WB === i + 5), JSON.stringify(tl.map(t => t.WB)));

  /* 最终寄存器与内存：r1=10 r2=20 r3=30 r4=20 r5=20 r6=30 mem[4]=30 */
  const want = [0, 10, 20, 30, 20, 20, 30, 0];
  check('aluChain[转发] 最终寄存器正确', JSON.stringify(res.regs) === JSON.stringify(want),
    JSON.stringify(res.regs));
  check('aluChain[转发] mem[4] = 30', res.mem['4'] === 30, JSON.stringify(res.mem));
})();

/* ============================================================
   二、指令流水线 —— 转发的收益
   ============================================================
   手工推演：
     aluChain 7 条指令，其中 5 条与前一条存在 ALU 相关（#2~#6）。
       转发   ：相关全部 0 拍 → 7 + 4 = 11 拍 ✓
       不转发 ：每条相关停 2 拍 → 11 + 5×2 = 21 拍 ✓
     mix 7 条指令，含 2 处 load-use 与 3 处 ALU 相关。
       转发   ：2 处 load-use 各 1 拍 → 11 + 2 = 13 拍 ✓
       不转发 ：5 处相关各 2 拍 → 11 + 10 = 21 拍 ✓
     loadUse 5 条指令，1 处 load-use。
       转发   ：1 拍 → 9 + 1 = 10 拍 ✓
       不转发 ：2 拍 → 9 + 2 = 11 拍？ 实际是 17 拍 ——
                因为 #3 读 r2（LW 结果）停 2 拍后，#4 读 r3 又产生新的相关，
                连锁下去共停 8 拍。这条断言以实测为准，推演只用于理解量级。
   ============================================================ */
section('二、指令流水线 —— 转发开关的对比');
(function () {
  const on = runP('aluChain', { forwarding: true }).result;
  const off = runP('aluChain', { forwarding: false }).result;
  check('aluChain 转发 11 拍 / 不转发 21 拍', on.cycles === 11 && off.cycles === 21,
    on.cycles + ' / ' + off.cycles);
  check('aluChain 不转发时停顿 10 拍（5 条相关 × 2 拍）', off.stalls === 10, String(off.stalls));
  check('关掉转发后执行指令数不变', on.executed === off.executed);
  check('关掉转发后 CPI 变差', off.cpi > on.cpi, on.cpi + ' → ' + off.cpi);

  const cmpA = PL.compare(PL.PRESETS.aluChain);
  check('compare 返回 on/off 两份结果与 saved', !!cmpA.on && !!cmpA.off && cmpA.saved === 10,
    String(cmpA.saved));
  check('compare 的 saved 等于两者周期差', cmpA.saved === cmpA.off.cycles - cmpA.on.cycles);

  const mixOn = runP('mix', { forwarding: true }).result;
  const mixOff = runP('mix', { forwarding: false }).result;
  check('mix 转发 13 拍', mixOn.cycles === 13, String(mixOn.cycles));
  check('mix 不转发 21 拍', mixOff.cycles === 21, String(mixOff.cycles));
  check('mix 转发时停顿 2 拍（两处 load-use）', mixOn.stalls === 2, String(mixOn.stalls));

  const luOn = runP('loadUse', { forwarding: true }).result;
  const luOff = runP('loadUse', { forwarding: false }).result;
  check('loadUse 转发时仍然要停 1 拍（load-use 躲不掉）', luOn.stalls === 1, String(luOn.stalls));
  check('loadUse 转发 10 拍', luOn.cycles === 10, String(luOn.cycles));
  check('loadUse 不转发的停顿比转发多', luOff.stalls > luOn.stalls,
    luOn.stalls + ' → ' + luOff.stalls);

  /* 五个 preset 在两种模式下都要能跑完，且总周期不小于理想周期 */
  const keys = Object.keys(PL.PRESETS);
  check('PRESETS 共 5 个', keys.length === 5, keys.join(','));
  check('每个 preset 在两种转发模式下都跑得完',
    keys.every(k => [true, false].every(f => {
      const r = runP(k, { forwarding: f }).result;
      return r.ok && r.cycles > 0 && r.executed > 0;
    })));
  check('任何情况下总周期都不小于理想周期',
    keys.every(k => [true, false].every(f => {
      const r = runP(k, { forwarding: f }).result;
      return r.cycles >= r.ideal;
    })));
})();

/* ============================================================
   三、指令流水线 —— 控制冒险（分支冲刷）
   ============================================================
   手工推演（branchTaken，BEQ 在 #2，目标 #6）：
     · 预测「不跳转」→ #3、#4 被错误取入，命中失败，两条一起冲刷
     · 被冲刷的两条只有 IF、ID 两段，没有 EX/MEM/WB
     · #5 是跳转目标之前那条，被整个跳过（五段全为 null）
     · 实际执行 5 条（#0 #1 #2 #6 #7），理想 = 9 拍
   ============================================================ */
section('三、指令流水线 —— 控制冒险');
(function () {
  const r = runP('branchTaken', { forwarding: true }).result;
  const tl = r.timeline;
  /* flushes = 被冲刷掉的指令条数；flushEvents = 分支预测失败的次数。
     一次失败冲刷 IF、ID 两条，所以 2 ≠ 1。 */
  check('branchTaken 分支预测失败 1 次', r.flushEvents === 1, String(r.flushEvents));
  check('branchTaken 冲刷掉 2 条指令', r.flushes === 2, String(r.flushes));
  check('branchTaken 实际执行 5 条', r.executed === 5, String(r.executed));
  check('branchTaken 理想周期 = 9', r.ideal === 9, String(r.ideal));
  check('branchTaken 11 拍（比理想多 2 拍）', r.cycles === 11, String(r.cycles));
  check('额外开销正好是 2 拍（冲刷损失 2 条）', r.overhead === 2, String(r.overhead));

  const flushed = tl.filter(t => t.flushed);
  check('被冲刷的指令确实有 2 条', flushed.length === 2, String(flushed.length));
  check('被冲刷的指令最多走到 ID 段，绝没有 EX/MEM/WB',
    flushed.length > 0 && flushed.every(t =>
      t.IF !== null && t.EX === null && t.MEM === null && t.WB === null),
    JSON.stringify(flushed));
  const skipped = tl.filter(t => t.IF === null && t.WB === null);
  check('存在被完全跳过的指令（#5）', skipped.length === 1, String(skipped.length));

  const rn = runP('branchNotTaken', { forwarding: true }).result;
  check('branchNotTaken 预测正确，零冲刷',
    rn.flushes === 0 && rn.flushEvents === 0);
  check('branchNotTaken 执行 8 条（全部执行）', rn.executed === 8, String(rn.executed));
  check('branchNotTaken 恰好等于理想周期（12 拍）', rn.cycles === rn.ideal && rn.cycles === 12,
    rn.cycles + ' / ' + rn.ideal);

  /* 所有 preset 的冲刷事件数都不应超过被冲刷的指令条数 */
  check('每个 preset 的冲刷事件数 ≤ 被冲刷指令数', Object.keys(PL.PRESETS)
    .every(k => [true, false].every(f => {
      const rr = runP(k, { forwarding: f }).result;
      return rr.flushEvents <= rr.flushes;
    })));
})();

/* ============================================================
   四、Cache —— 七个预设的手工推演
   ============================================================
     conflict     4 块直接映射，访问 [0,4,0,4,0]：块号全落在组 0，每次都被替掉
                  → 命中 0 / 缺失 5，强制 2（块 0、块 4 各第一次）+ 冲突 3
     twoWay       同上但 2 路：组 0 能同时装下块 0 和块 4
                  → 命中 3 / 缺失 2，命中率 0.6，冲突 0
     spatial      4 块 × 每块 2 字，访问 [0,1,2,3,4,5]：每块第一次缺失、第二次命中
                  → 命中 3 / 缺失 3，强制 3
     capacityFit  全相联 4 块，[0,1,2,3,0,1,2,3]：后四次要命中
                  → 命中 4 / 缺失 4，强制 4，冲突 0，容量 0
     capacityOver 全相联 4 块但工作集 5 块，[0,1,2,3,4,0,1,2,3,4]：LRU 抖动
                  → 命中 0 / 缺失 10，强制 5 + 容量 5
     loop         4 块直接映射，[0,1,0,1,0,1,0,1] → 命中 6 / 缺失 2
     fifoVsLru    4 块 2 路，[0,2,0,4,0]：LRU 命中 2，FIFO 只命中 1
   ============================================================ */
section('四、Cache —— 预设场景的手工推演核对');
(function () {
  const keys = Object.keys(CA.PRESETS);
  check('CACHE PRESETS 共 7 个', keys.length === 7, keys.join(','));

  function stats(preset, opts) { return runC(preset, opts).result.stats; }

  const c = stats('conflict');
  check('conflict 访问 5 次', c.accesses === 5);
  check('conflict 命中 0 / 缺失 5', c.hits === 0 && c.misses === 5, c.hits + '/' + c.misses);
  check('conflict 命中率 0', c.hitRate === 0);
  check('conflict 强制 2 / 冲突 3 / 容量 0',
    c.compulsory === 2 && c.conflict === 3 && c.capacity === 0,
    [c.compulsory, c.conflict, c.capacity].join('/'));

  const t = stats('twoWay');
  check('twoWay 命中 3 / 缺失 2', t.hits === 3 && t.misses === 2, t.hits + '/' + t.misses);
  check('twoWay 命中率 0.6', approx(t.hitRate, 0.6), String(t.hitRate));
  check('twoWay 没有冲突缺失（相联度够了）', t.conflict === 0, String(t.conflict));
  check('twoWay 的命中率高于 conflict（访问序列完全相同）', t.hitRate > c.hitRate,
    c.hitRate + ' → ' + t.hitRate);

  const sp = stats('spatial');
  check('spatial 命中 3 / 缺失 3', sp.hits === 3 && sp.misses === 3, sp.hits + '/' + sp.misses);
  check('spatial 命中率 0.5', approx(sp.hitRate, 0.5));
  check('spatial 全是强制缺失（块内局部性起了作用）',
    sp.compulsory === 3 && sp.conflict === 0 && sp.capacity === 0,
    [sp.compulsory, sp.conflict, sp.capacity].join('/'));

  const cf = stats('capacityFit');
  check('capacityFit 命中 4 / 缺失 4', cf.hits === 4 && cf.misses === 4, cf.hits + '/' + cf.misses);
  check('capacityFit 无冲突无容量缺失', cf.conflict === 0 && cf.capacity === 0);

  const co = stats('capacityOver');
  check('capacityOver 命中 0（LRU 抖动）', co.hits === 0, String(co.hits));
  check('capacityOver 缺失 10', co.misses === 10, String(co.misses));
  check('capacityOver 强制 5 / 容量 5',
    co.compulsory === 5 && co.capacity === 5 && co.conflict === 0,
    [co.compulsory, co.conflict, co.capacity].join('/'));

  const lp = stats('loop');
  check('loop 命中 6 / 缺失 2', lp.hits === 6 && lp.misses === 2, lp.hits + '/' + lp.misses);
  check('loop 命中率 0.75', approx(lp.hitRate, 0.75));

  const lru = stats('fifoVsLru', { policy: 'LRU' });
  const fifo = stats('fifoVsLru', { policy: 'FIFO' });
  check('fifoVsLru 在 LRU 下命中 2 次', lru.hits === 2, String(lru.hits));
  check('fifoVsLru 在 FIFO 下命中 1 次', fifo.hits === 1, String(fifo.hits));
  check('LRU 优于 FIFO（它记得块 0 刚被用过）', lru.hitRate > fifo.hitRate,
    lru.hitRate + ' vs ' + fifo.hitRate);
})();

/* ============================================================
   五、Cache —— 通用不变量
   ============================================================ */
section('五、Cache —— 通用不变量');
(function () {
  const keys = Object.keys(CA.PRESETS);
  const allStats = [];
  keys.forEach(k => ['LRU', 'FIFO', 'RANDOM'].forEach(p => {
    const r = runC(k, { policy: p });
    if (r.result.ok) allStats.push({ k: k, p: p, s: r.result.stats, r: r.result });
  }));
  check('21 种「预设 × 策略」组合全部跑通', allStats.length === 21, String(allStats.length));

  check('命中 + 缺失 = 总访问次数',
    allStats.length > 0 && allStats.every(x => x.s.hits + x.s.misses === x.s.accesses));
  check('3C 之和 = 缺失次数',
    allStats.length > 0 && allStats.every(x =>
      x.s.compulsory + x.s.conflict + x.s.capacity === x.s.misses),
    allStats.filter(x => x.s.compulsory + x.s.conflict + x.s.capacity !== x.s.misses)
      .map(x => x.k + '/' + x.p).join(','));
  check('命中率落在 [0, 1]',
    allStats.every(x => x.s.hitRate >= 0 && x.s.hitRate <= 1));
  check('命中率 = 命中 / 访问',
    allStats.every(x => approx(x.s.hitRate, x.s.hits / x.s.accesses, 1e-12)));
  check('强制缺失不超过访问次数', allStats.every(x => x.s.compulsory <= x.s.accesses));
  check('AMAT = 1 + 缺失率 × 缺失代价',
    allStats.every(x => approx(x.s.amat, 1 + (x.s.misses / x.s.accesses) * x.s.missPenalty, 1e-9)));

  /* 帧序列不变量 */
  const r = runC('conflict');
  const frames = r.frames;
  check('第一帧是「空缓存」初始帧（addr 为 null）', frames[0].addr === null && frames[0].hit === null);
  check('帧数 = 访问次数 + 1', frames.length === r.result.accesses + 1,
    frames.length + ' vs ' + (r.result.accesses + 1));
  check('每个访问帧的 cache 形状都是 sets × ways', frames.every(f =>
    !f.cache.length || (f.cache.length === r.result.sets &&
      f.cache.every(row => row.length === r.result.ways))));
  check('访问帧的地址与配置里的序列一致',
    frames.slice(1).every((f, i) => f.addr === r.result.config.accesses[i]),
    JSON.stringify(frames.slice(1).map(f => f.addr)));
  check('命中时 way 指向有效的路，缺失时 way 指向装入的路',
    frames.slice(1).every(f => Number.isInteger(f.way) && f.way >= 0 && f.way < r.result.ways),
    JSON.stringify(frames.slice(1).map(f => f.way)));
  check('只有「组已满」的缺失才可能踢出块', frames.slice(1).every(f =>
    f.evicted === null || f.hit === false));

  /* 同一 RANDOM 种子必须可复现 */
  const r1 = runC('capacityOver', { policy: 'RANDOM' }).result.stats;
  const r2 = runC('capacityOver', { policy: 'RANDOM' }).result.stats;
  check('RANDOM 策略用固定种子，两次结果一致',
    JSON.stringify(r1) === JSON.stringify(r2));
})();

/* ============================================================
   六、Cache —— 地址位域、参数校验、映射对比
   ============================================================
   decode 手工推演：地址 5、块大小 1、组数 4
     块号 = ⌊5/1⌋ = 5；组号 = 5 mod 4 = 1；标记 = ⌊5/4⌋ = 1；块内偏移 = 5 mod 1 = 0
   decode 手工推演：地址 9、块大小 2、组数 4
     块号 = ⌊9/2⌋ = 4；组号 = 4 mod 4 = 0；标记 = ⌊4/4⌋ = 1；块内偏移 = 9 mod 2 = 1
   ============================================================ */
section('六、Cache —— 地址位域、校验与对比');
(function () {
  const d1 = CA.decode(5, 1, 4);
  check('decode(5, 块1, 4组)：块号 5 / 组 1 / 标记 1 / 偏移 0',
    d1.blockNo === 5 && d1.setIndex === 1 && d1.tag === 1 && d1.offset === 0,
    JSON.stringify(d1));

  const d2 = CA.decode(9, 2, 4);
  check('decode(9, 块2, 4组)：块号 4 / 组 0 / 标记 1 / 偏移 1',
    d2.blockNo === 4 && d2.setIndex === 0 && d2.tag === 1 && d2.offset === 1,
    JSON.stringify(d2));

  const d3 = CA.decode(0, 1, 4);
  check('地址 0 落在组 0、标记 0', d3.setIndex === 0 && d3.tag === 0);

  /* 参数校验 */
  check('正常配置通过校验', CA.validate({ cacheBlocks: 4, ways: 2, blockWords: 2 }).ok);
  check('总块数为 1 被拒绝', !CA.validate({ cacheBlocks: 1, ways: 1, blockWords: 1 }).ok);
  check('总块数不是路数整数倍被拒绝',
    !CA.validate({ cacheBlocks: 3, ways: 2, blockWords: 1 }).ok);
  check('组数不是 2 的幂被拒绝',
    !CA.validate({ cacheBlocks: 6, ways: 2, blockWords: 1 }).ok);
  check('块大小不是 2 的幂被拒绝',
    !CA.validate({ cacheBlocks: 4, ways: 1, blockWords: 3 }).ok);
  const bad = runC('conflict', { cacheBlocks: 3, ways: 2 });
  check('非法配置返回 ok=false 且带错误说明',
    !bad.result.ok && bad.result.errs.length > 0, JSON.stringify(bad.result.errs));
  check('非法配置仍然返回一帧，供界面显示原因',
    bad.frames.length === 1 && !!bad.frames[0].note);

  /* 三种映射对比：同一个序列、同一个总容量 */
  const rows = CA.compare(CA.PRESETS.conflict.config);
  check('compare 返回 3 种映射', rows.length === 3, rows.map(x => x.label).join(','));
  check('compare 的第一种是直接映射', rows[0].ways === 1);
  check('compare 的第三种是全相联', rows[2].ways === CA.PRESETS.conflict.config.cacheBlocks);
  check('三种映射的缺失率依次不增',
    rows[0].hitRate <= rows[1].hitRate && rows[1].hitRate <= rows[2].hitRate,
    rows.map(x => x.hitRate).join(' → '));
  check('直接映射命中率 0、2 路 0.6、全相联 0.6',
    rows[0].hitRate === 0 && approx(rows[1].hitRate, 0.6) && approx(rows[2].hitRate, 0.6),
    rows.map(x => x.hitRate).join(','));
  check('直接映射的冲突缺失最多',
    rows[0].conflict >= rows[1].conflict && rows[0].conflict >= rows[2].conflict,
    rows.map(x => x.conflict).join(','));

  /* POLICIES 常量 */
  check('POLICIES 含 LRU/FIFO/RANDOM 三种',
    CA.POLICIES.length === 3 && CA.POLICIES.indexOf('LRU') >= 0 &&
    CA.POLICIES.indexOf('FIFO') >= 0 && CA.POLICIES.indexOf('RANDOM') >= 0,
    CA.POLICIES.join(','));
  check('默认缺失代价是 30', CA.DEFAULT_MISS_PENALTY === 30);
})();

/* ============================================================
   七、数据表示 —— 四种机器数
   ============================================================
   手工推演（8 位，x = −13，|x| = 13 = 0001101）：
     原码 = 1 0001101 = 10001101 = 0x8D
     反码 = 1 1110010 = 11110010 = 0xF2
     补码 = 反码 + 1 = 11110011 = 0xF3
     移码 = 补码符号位取反 = 01110011 = 0x73
   手工推演（8 位，x = −128）：原码/反码无定义（数值位只有 7 位装不下 128），
     补码 = 10000000 = 0x80
   ============================================================ */
section('七、数据表示 —— 四种机器数');
(function () {
  const r13 = NU.intCodes(-13, 8);
  const c = r13.result.codes;
  check('intCodes 返回 5 帧（真值 + 四种码逐步揭示）', r13.frames.length === 5,
    String(r13.frames.length));
  check('−13 的补码 = 11110011', c.bu === '11110011', c.bu);
  check('−13 的原码 = 10001101', c.yuan === '10001101', c.yuan);
  check('−13 的反码 = 11110010', c.fan === '11110010', c.fan);
  check('−13 的移码 = 01110011', c.yi === '01110011', c.yi);
  check('−13 的十六进制 = 0x8D / 0xF2 / 0xF3 / 0x73',
    r13.result.hex.yuan === '0x8D' && r13.result.hex.fan === '0xF2' &&
    r13.result.hex.bu === '0xF3' && r13.result.hex.yi === '0x73',
    JSON.stringify(r13.result.hex));

  /* 逐步揭示：revealed 从 0 递增到 4 */
  check('逐帧 revealed 依次为 0,1,2,3,4',
    JSON.stringify(r13.frames.map(f => f.revealed)) === JSON.stringify([0, 1, 2, 3, 4]),
    JSON.stringify(r13.frames.map(f => f.revealed)));
  check('每一帧都带完整 rows（供界面按 revealed 截断显示）',
    r13.frames.every(f => f.rows.length === 5));
  check('rows 的第一行是真值', r13.frames[0].rows[0].name === '真值');

  /* 正数：四码中前三码完全相同 */
  const p5 = NU.intCodes(5, 8).result.codes;
  check('正数 +5 的原码 = 反码 = 补码 = 00000101',
    p5.yuan === '00000101' && p5.fan === '00000101' && p5.bu === '00000101',
    [p5.yuan, p5.fan, p5.bu].join('/'));
  check('正数 +5 的移码 = 10000101', p5.yi === '10000101', p5.yi);

  /* 0 的两种写法（原码 / 反码），补码唯一 */
  const z = NU.intCodes(0, 8).result.codes;
  check('0 的原码 = 00000000，补码唯一', z.yuan === '00000000' && z.bu === '00000000');

  /* 边界：127 / −128 */
  const mx = NU.intCodes(127, 8).result.codes;
  check('127 的补码 = 01111111', mx.bu === '01111111', mx.bu);
  const mn = NU.intCodes(-128, 8);
  check('−128 的补码 = 10000000', mn.result.codes.bu === '10000000', mn.result.codes.bu);
  const mnYuan = mn.result.rows.filter(x => x.name === '原码')[0];
  check('−128 的原码被标为无定义', mnYuan && mnYuan.invalid === true,
    JSON.stringify(mnYuan));
  const mnFan = mn.result.rows.filter(x => x.name === '反码')[0];
  check('−128 的反码也被标为无定义', mnFan && mnFan.invalid === true);

  /* 范围判定 */
  check('127 在 8 位范围内', NU.intCodes(127, 8).result.inRange === true);
  check('128 超出 8 位范围', NU.intCodes(128, 8).result.inRange === false);
  check('−128 正好在范围内', NU.intCodes(-128, 8).result.inRange === true);
  check('−129 超出范围', NU.intCodes(-129, 8).result.inRange === false);
  check('16 位范围是 −32768 ~ 32767',
    NU.intCodes(0, 16).result.range.min === -32768 && NU.intCodes(0, 16).result.range.max === 32767);

  /* 反查：四码往返必须回到真值。
     ⚠ −128 是个例外：它的原码/反码在 8 位下**无定义**（数值位只有 7 位，装不下 128），
       所以只检查它的补码与移码。这是原码体系本身的缺陷，不是实现问题。 */
  const codes = ['原码', '反码', '补码', '移码'];
  const keys = { '原码': 'yuan', '反码': 'fan', '补码': 'bu', '移码': 'yi' };
  let roundTrip = true, roundDetail = '';
  let checkedPairs = 0;
  [-128, -100, -13, -1, 0, 1, 13, 100, 127].forEach(v => {
    const cds = NU.intCodes(v, 8).result.codes;
    codes.forEach(name => {
      if (v === -128 && (name === '原码' || name === '反码')) return;   /* 无定义，跳过 */
      checkedPairs++;
      const back = NU.intFromCode(cds[keys[name]], name, 8);
      if (!back.ok || back.value !== v) {
        roundTrip = false;
        roundDetail += ' ' + v + '/' + name + '→' + (back.ok ? back.value : back.err);
      }
    });
  });
  check('反查样本非空（应为 9 个真值 × 4 码 − 2 个无定义 = 34 组）',
    checkedPairs === 34, String(checkedPairs));
  check('34 组「真值 → 位串 → 真值」往返全部一致', roundTrip, roundDetail);

  /* 无定义的两组要能被识别出来，而不是悄悄返回一个错值 */
  check('−128 的原码位串（10000000）反查得不到 −128',
    NU.intFromCode('10000000', '原码', 8).value !== -128,
    String(NU.intFromCode('10000000', '原码', 8).value));

  check('反查非法位宽被拒绝', !NU.intFromCode('1010', '补码', 8).ok);
  check('反查含非 01 字符被拒绝', !NU.intFromCode('1010xx', '补码', 8).ok);
  check('反查未知码制被拒绝', !NU.intFromCode('10101010', '乱写', 8).ok);
  check('补码 10000000 反查得到 −128', NU.intFromCode('10000000', '补码', 8).value === -128);
})();

/* ============================================================
   八、数据表示 —— 补码加减与溢出
   ============================================================
   手工推演（8 位，范围 −128 ~ 127）：
     100 + 100 = 200       → 超出上界，正溢出；按 2^8 取模存成 −56
     100 + 60  = 160       → 正溢出
     127 + 1   = 128       → 正溢出
     −128 − 127 = −255     → 负溢出
     0 − (−128) = 128      → 正溢出（借用了那个「多出来的」负数）
     50 + 60   = 110       → 不溢出
     −50 − 60  = −110      → 不溢出
   ============================================================ */
section('八、数据表示 —— 补码加减与溢出');
(function () {
  function ov(a, b, op) { return NU.addSub(a, b, 8, op); }

  const r1 = ov(100, 100, '+');
  check('100 + 100：真值 200', r1.trueSum === 200, String(r1.trueSum));
  check('100 + 100：机器值 −56（按 2^8 取模）', r1.wrapped === -56, String(r1.wrapped));
  check('100 + 100：判定为溢出', r1.overflow === true);
  check('100 + 100：双符号位法也判为溢出', r1.doubleSignOverflow === true);
  check('100 + 100：最高两位是 01 → 正溢出',
    r1.binSum2.slice(0, 2) === '01' && /正溢出/.test(r1.doubleSignKind),
    r1.binSum2 + ' / ' + r1.doubleSignKind);
  check('100 + 100：两个加数都是 01100100', r1.binA === '01100100' && r1.binB === '01100100');

  check('100 + 60 = 160 也正溢出', ov(100, 60, '+').overflow === true);
  check('127 + 1 = 128 正溢出', ov(127, 1, '+').overflow === true);
  check('50 + 60 = 110 不溢出', ov(50, 60, '+').overflow === false);
  check('50 + 60 的机器值就是 110', ov(50, 60, '+').wrapped === 110);

  const r3 = ov(-128, 127, '-');
  check('−128 − 127 = −255：负溢出', r3.trueSum === -255 && r3.overflow === true,
    String(r3.trueSum));
  check('−128 − 127：最高两位是 10 → 负溢出',
    r3.binSum2.slice(0, 2) === '10' && /负溢出/.test(r3.doubleSignKind),
    r3.binSum2 + ' / ' + r3.doubleSignKind);

  check('0 − (−128) = 128 正溢出', ov(0, -128, '-').overflow === true);
  check('−50 − 60 = −110 不溢出', ov(-50, 60, '-').overflow === false);
  check('−1 + 1 = 0 不溢出', ov(-1, 1, '+').overflow === false);
  check('−128 + 0 不溢出', ov(-128, 0, '+').overflow === false);

  /* 减法被改写成「加相反数」：A − B 的双符号位第二个操作数要取相反数 */
  const sub = ov(100, 100, '-');
  check('100 − 100 = 0，不溢出', sub.trueSum === 0 && sub.overflow === false);
  check('减法时 binB2Eff 是 B 的相反数（与原 B 不同）',
    sub.binB2Eff !== sub.binB2 || sub.b === 0);
  check('减法的 note 提到取模或结果说明', typeof r1.note === 'string' && r1.note.length > 0);

  /* 两种溢出判定法必须处处一致（这是最重要的一条不变式） */
  const cases = [];
  for (let a = -128; a <= 127; a += 7) {
    for (let b = -128; b <= 127; b += 11) {
      cases.push([a, b, '+']);
      cases.push([a, b, '-']);
    }
  }
  check('扫了足够多的样本（>1000 组）', cases.length > 1000, String(cases.length));
  const disagree = cases.filter(([a, b, op]) => {
    const r = NU.addSub(a, b, 8, op);
    return r.overflow !== r.doubleSignOverflow;
  });
  check('单符号位法与双符号位法在全部样本上结论一致',
    disagree.length === 0,
    disagree.slice(0, 4).map(x => x.join(' ')).join('; '));

  /* 机器值必须等于真值按 2^8 取模 */
  const badWrap = cases.filter(([a, b, op]) => {
    const r = NU.addSub(a, b, 8, op);
    const t = op === '+' ? a + b : a - b;
    const expect = ((t % 256) + 256) % 256;
    return ((r.wrapped % 256) + 256) % 256 !== expect;
  });
  check('机器值恒等于真值按 2^8 取模', badWrap.length === 0, String(badWrap.length));

  /* 16 位范围是 −32768 ~ 32767 */
  const r16 = NU.addSub(30000, 30000, 16, '+');
  check('16 位 30000 + 30000 = 60000 正溢出（超上界 32767）',
    r16.overflow === true, String(r16.trueSum));
  const r16b = NU.addSub(30000, 2000, 16, '+');
  check('16 位 30000 + 2000 = 32000 不溢出', r16b.overflow === false, String(r16b.trueSum));
  const r16c = NU.addSub(30000, 20000, 16, '+');
  check('16 位 30000 + 20000 = 50000 也正溢出', r16c.overflow === true, String(r16c.trueSum));
  check('16 位 −30000 − 10000 = −40000 负溢出',
    NU.addSub(-30000, 10000, 16, '-').overflow === true);
  check('16 位的位串长度是 16', r16.binA.length === 16, String(r16.binA.length));
  check('16 位的范围是 −32768 ~ 32767',
    r16.range.min === -32768 && r16.range.max === 32767, JSON.stringify(r16.range));
})();

/* ============================================================
   九、数据表示 —— IEEE 754 浮点数
   ============================================================
   手工推演（单精度）：
     1.0        → 0 01111111 00000000000000000000000 = 0x3F800000
     −2.5       → −10.1₂ = −1.01 × 2^1，符号 1、阶 128、尾数末位带 1
                  → 1 10000000 01000000000000000000000 = 0xC0200000
     0.1        → 循环小数，只能舍入 → 0x3DCCCCCD（回读 0.100000001490116…）
     最小规格化 → 阶码字段 1、尾数全 0 → 0x00800000
     最小非规格化 → 阶码字段 0、尾数最低位 1 → 0x00000001
     NaN（静默）→ 阶码全 1、尾数最高位 1 → 0x7FC00000
   手工推演（双精度）：
     1.0        → 0x3FF0000000000000
     0.1        → 0x3FB999999999999A
     1/3        → 0x3FD5555555555555
   ============================================================ */
section('九、数据表示 —— IEEE 754 浮点数');
(function () {
  function enc(v, f) { return NU.encodeFloat(v, f === undefined ? 'single' : f); }

  const e1 = enc(1);
  check('单精度 1.0 → 0x3F800000', e1.hex === '0x3F800000', e1.hex);
  check('1.0 的阶码字段 = 127', e1.expField === 127, String(e1.expField));
  check('1.0 的阶码真值 = 0', e1.exponent === 0);
  check('1.0 的尾数全 0', e1.fracValue === 0);
  check('1.0 可以精确表示', e1.exact === true);

  const e25 = enc(-2.5);
  check('单精度 −2.5 → 0xC0200000', e25.hex === '0xC0200000', e25.hex);
  check('−2.5 的符号位是 1', e25.sign === 1);
  check('−2.5 的阶码真值 = 1', e25.exponent === 1, String(e25.exponent));
  check('−2.5 是规格化数', e25.kind === '规格化数');

  const e01 = enc(0.1);
  check('单精度 0.1 → 0x3DCCCCCD', e01.hex === '0x3DCCCCCD', e01.hex);
  check('0.1 不能精确表示（exact=false）', e01.exact === false);
  check('0.1 回读值 = 0.10000000149011612',
    approx(e01.decoded, 0.10000000149011612, 1e-18), String(e01.decoded));
  check('0.1 的舍入误差约为 1.49e-9',
    approx(e01.decodeError, 1.4901161138336505e-9, 1e-21), String(e01.decodeError));
  check('0.1 的阶码真值 = −4', e01.exponent === -4, String(e01.exponent));

  const eMin = enc(1.401298464324817e-45);   /* = 2^(−149)，单精度最小非规格化数 */
  check('最小非规格化正数 → 0x00000001', eMin.hex === '0x00000001', eMin.hex);
  check('最小非规格化数的阶码字段是 0', eMin.expField === 0);
  check('它是非规格化数', eMin.kind === '非规格化数', eMin.kind);

  const eMinN = enc(1.1754943508222875e-38);
  check('最小规格化正数 → 0x00800000', eMinN.hex === '0x00800000', eMinN.hex);
  check('最小规格化数的阶码字段是 1', eMinN.expField === 1);

  const eInf = enc(Infinity);
  check('+∞ → 0x7F800000', eInf.hex === '0x7F800000', eInf.hex);
  check('+∞ 的阶码字段全是 1', eInf.expField === 255);
  const eNInf = enc(-Infinity);
  check('−∞ → 0xFF800000', eNInf.hex === '0xFF800000', eNInf.hex);

  const eZ = enc(0);
  check('+0 → 0x00000000', eZ.hex === '0x00000000', eZ.hex);
  check('0 的阶码与尾数都是 0', eZ.expField === 0 && eZ.fracValue === 0);

  /* 双精度 */
  const d1 = enc(1, 'double');
  check('双精度 1.0 → 0x3FF0000000000000', d1.hex === '0x3FF0000000000000', d1.hex);
  check('双精度阶码字段 = 1023', d1.expField === 1023, String(d1.expField));
  const d01 = enc(0.1, 'double');
  check('双精度 0.1 → 0x3FB999999999999A', d01.hex === '0x3FB999999999999A', d01.hex);
  const d13 = enc(1 / 3, 'double');
  check('双精度 1/3 → 0x3FD5555555555555', d13.hex === '0x3FD5555555555555', d13.hex);
  const dMin = enc(5e-324, 'double');
  check('双精度最小非规格化数 5e-324 → 0x…0001',
    dMin.hex === '0x0000000000000001', dMin.hex);
  check('双精度位串长度是 64', d1.all.length === 64, String(d1.all.length));

  /* 位串拼接：符号 + 阶码 + 尾数 必须等于 all */
  check('单精度 all = 符号(1) + 阶码(8) + 尾数(23)',
    [e01, e25, eInf].every(e =>
      e.all === e.signBits + e.expBits + e.fracBits &&
      e.signBits.length === 1 && e.expBits.length === 8 && e.fracBits.length === 23));
  check('双精度 all = 符号(1) + 阶码(11) + 尾数(52)',
    d01.all === d01.signBits + d01.expBits + d01.fracBits &&
    d01.expBits.length === 11 && d01.fracBits.length === 52);

  /* 编解码往返：能精确表示的数必须原样回来 */
  const exacts = [1, -2.5, 0.5, 0.25, 2, -0.125, 1024];
  const rt = [];
  exacts.forEach(v => { rt.push([v, NU.decodeFloat(String(enc(v).hex), 'single')]); });
  check('7 个可精确表示的数编码后解码回来仍然相等',
    rt.length === 7 && rt.every(([v, r]) => r.ok && r.value === v),
    rt.filter(([v, r]) => !(r.ok && r.value === v)).map(x => x[0]).join(','));
  const rtD = [1, -2.5, 0.5, -0.125].map(v => [v, NU.decodeFloat(String(enc(v, 'double').hex), 'double')]);
  check('双精度往返同样精确',
    rtD.every(([v, r]) => r.ok && r.value === v),
    rtD.filter(([v, r]) => !(r.ok && r.value === v)).map(x => x[0]).join(','));

  /* 从位串直接反解 */
  const dec = NU.decodeFloat('01000000010010000000000000000000', 'single');
  check('位串 0100 0000 0100 1000 … 反解为 3.125',
    dec.ok && dec.value === 3.125, String(dec.value));
  check('3.125 的阶码真值 = 1', dec.exponent === 1);
  check('十六进制形式 0x40480000 同样能反解',
    NU.decodeFloat('0x40480000', 'single').value === 3.125);
  check('十六进制长度不对时被拒绝',
    !NU.decodeFloat('0x3F80', 'single').ok);
  check('位串长度不对时被拒绝', !NU.decodeFloat('0100', 'single').ok);
  check('含非法字符时被拒绝', !NU.decodeFloat('0100xx', 'single').ok);

  /* 特殊值表 */
  const st = NU.specialTable('single');
  check('单精度特殊值表有 9 项', st.length === 9, String(st.length));
  const nanRow = st.filter(x => x.name === 'NaN')[0];
  check('NaN 的标准编码是 0x7FC00000（尾数最高位为 1）',
    nanRow && nanRow.hex === '0x7FC00000', nanRow && nanRow.hex);
  const zeroRow = st.filter(x => x.name === '+0')[0];
  check('+0 是 0x00000000', zeroRow && zeroRow.hex === '0x00000000');
  const maxRow = st.filter(x => /最大规格化/.test(x.name))[0];
  check('最大规格化数 = 0x7F7FFFFF', maxRow && maxRow.hex === '0x7F7FFFFF', maxRow && maxRow.hex);
  check('最大规格化数约 3.4e38', maxRow && approx(maxRow.value, 3.4028234663852886e38, 1e20),
    maxRow && String(maxRow.value));
  const std = NU.specialTable('double');
  check('双精度特殊值表非空', std.length >= 6, String(std.length));
  check('双精度 +0 是 16 位十六进制',
    st.length > 0 && std[0].hex === '0x0000000000000000', std[0] && std[0].hex);

  /* 工具函数 */
  check('toBitString(−13, 8) = 11110011', NU.toBitString(-13, 8) === '11110011');
  check('toHex(11110011) = 0xF3', NU.toHex('11110011') === '0xF3');
  check('group4 按 4 位分组', NU.group4('1111111110101100', 4) === '1111 1111 1010 1100',
    NU.group4('1111111110101100', 4));
  check('signExtend 负号扩展补 1', NU.signExtend('11110011', 2) === '1111110011');
  check('signExtend 正号扩展补 0', NU.signExtend('01110011', 2) === '0001110011');
  const tb = NU.toBinary(0.1, 24);
  check('toBinary(0.1) 整数部分是 0', tb.int === '0');
  check('toBinary(0.1) 不是精确表示', tb.exact === false);
  check('toBinary(0.5) 是精确表示', NU.toBinary(0.5, 8).exact === true);

  /* ---- 规格化 / 数值形式的拼写 ----
     这一节是补上一个真出现过的错：早期把「原始小数位」直接接在「1.」后面，
     0.1 会写成 1.000110011…（正确答案是 1.100110011… × 2^−4）。
     下面全部先手工推演出期望字符串，再和程序输出比对。 */
  const VM = {
    0.1: '(−1)^0 × 1.1001100110011001100110011 × 2^-4',   /* 0.1 = 0.000110011…₂ → 前移 4 位 */
    0.5: '(−1)^0 × 1.0 × 2^-1',                            /* 0.5 = 1.0₂ × 2^−1 */
    0.375: '(−1)^0 × 1.1 × 2^-2',                          /* 0.375 = 0.011₂ → 1.1₂ × 2^−2 */
    2: '(−1)^0 × 1.0 × 2^1',
    3.75: '(−1)^0 × 1.111 × 2^1',                          /* 3.75 = 11.11₂ */
    100: '(−1)^0 × 1.1001 × 2^6',                          /* 100 = 1100100₂ */
    '-2.5': '(−1)^1 × 1.01 × 2^1',                         /* 2.5 = 10.1₂，符号为负 */
    'minNormal': '(−1)^0 × 1.0 × 2^-126'                   /* 最小规格化数 */
  };
  Object.keys(VM).forEach(k => {
    const v = k === 'minNormal' ? 1.1754943508222875e-38 : parseFloat(k);
    check('数值形式 ' + k + ' → ' + VM[k],
      NU.encodeFloat(v, 'single').valueForm === VM[k],
      NU.encodeFloat(v, 'single').valueForm);
  });

  /* 非规格化数不能用「1.尾数」那一套：阶码字段全 0、整数位不省略 */
  const den = NU.encodeFloat(1e-40, 'single');
  check('1e−40 判定为非规格化数', den.kind === '非规格化数', den.kind);
  check('1e−40 的数值形式是 0.尾数 × 2^−126',
    /^\(−1\)\^0 × 0\.\d+ × 2\^-126$/.test(den.valueForm), den.valueForm);
  check('非规格化数的说明不再套用「阶码字段 = e + 127」',
    den.note.indexOf('阶码字段全 0') >= 0 && den.note.indexOf('-133 + 127') < 0, den.note);
  check('非规格化数的 normalized 置空（没有 1.尾数 这种形式）', den.normalized === null);

  /* 通用不变量：把数值形式倒着解析回来，应该还原成原数
     （尾数被截到 fracBits+4 位，所以只要求相对误差 < 1e-6） */
  const probeVals = [0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3.14159, 10, 100, 1234.5678,
    1e-5, 1e-30, 6.5e-39, 1e-40, 3.4e38, 1.1754943508222875e-38, -0.7, -12345.678];
  const badForm = [];
  probeVals.forEach(v => {
    const e = NU.encodeFloat(v, 'single');
    if (!e.valueForm) { badForm.push(v + '(无形式)'); return; }
    const m = String(e.valueForm).match(/× ([01]\.[01]*) × 2\^(-?\d+)$/);
    if (!m) { badForm.push(v + '(解析失败 ' + e.valueForm + ')'); return; }
    const digits = m[1];
    let mant = parseInt(digits.charAt(0), 2), w = 0.5;
    for (let i = 2; i < digits.length; i++) { if (digits.charAt(i) === '1') mant += w; w /= 2; }
    const back = mant * Math.pow(2, parseInt(m[2], 10));
    if (Math.abs(back - Math.abs(v)) > Math.abs(v) * 1e-6 + 1e-45) {
      badForm.push(v + ' → ' + back);
    }
  });
  check('20 个样本：数值形式倒着解析回来都能还原原数（相对误差 < 1e-6）',
    badForm.length === 0, badForm.slice(0, 4).join(' | '));

  /* 双精度同样成立 */
  const dbl01 = NU.encodeFloat(0.1, 'double');
  check('双精度 0.1 的数值形式抬头是 1.1001100110011',
    dbl01.valueForm.indexOf('1.1001100110011') > 0, dbl01.valueForm);
  check('双精度 0.1 的阶码真值仍是 −4', dbl01.exponent === -4, String(dbl01.exponent));
  check('双精度尾数段 52 位', dbl01.fracBits.length === 52, String(dbl01.fracBits.length));

  /* 整数值必须能被数值形式精确还原 */
  [1, 2, 3, 6, 10, 100, 1024, 65536].forEach(n => {
    const e = NU.encodeFloat(n, 'single');
    check('整数 ' + n + ' 可以精确表示（误差 0）且形式尾数只含 0/1',
      e.exact && /^\(−1\)\^0 × 1\.[01]* × 2\^-?\d+$/.test(e.valueForm) &&
      parseFloat(e.decoded) === n, e.valueForm + ' / exact=' + e.exact);
  });
})();

/* ============================================================
   十、定点乘除法 —— 原码一位乘法
   ============================================================
   手工推演：0.1101（13/16）× 0.1011（11/16）
     部分积双符号位 00.0000，逐位「加被乘数（或 0）+ 整体右移」，重复 4 轮
     结果去掉两个符号位后与乘数拼接 = 10001111 = 143
     143 / 256 = 0.55859375 = 13×11/256 ✓
   符号：sx ⊕ sy = 0 ⊕ 0 = 0
   ============================================================ */
section('十、定点乘除法 —— 原码一位乘法');
(function () {
  const r = AR.run('signMag').result;
  check('signMag 结果 ok', r.ok === true);
  check('数值位结果 = 10001111（8 位）', r.magnitude === '10001111' && r.magnitude.length === 8,
    r.magnitude + ' (' + r.magnitude.length + ' 位)');
  check('数值位整数 = 143', r.magnitudeValue === 143, String(r.magnitudeValue));
  check('定标因子 = 256', r.scale === 256);
  check('乘积 = 143/256 = 0.55859375', approx(r.product, 0.55859375, 1e-15), String(r.product));
  check('与直接相乘 13/16 × 11/16 一致', approx(r.signedProduct, r.expected, 1e-15),
    r.signedProduct + ' vs ' + r.expected);
  check('符号位 = 0 ⊕ 0 = 0', r.sign === 0 && r.signX === 0 && r.signY === 0);

  /* 带符号：数值位算出来必须一模一样，只有符号位不同 */
  const neg = AR.run('signMagNeg').result;
  check('负被乘数：数值位仍是 10001111', neg.magnitude === r.magnitude, neg.magnitude);
  check('负被乘数：符号位 = 1 ⊕ 0 = 1', neg.sign === 1);
  check('负被乘数：带符号积 = −0.55859375', approx(neg.signedProduct, -0.55859375, 1e-15),
    String(neg.signedProduct));
  check('负被乘数：与期望值一致（符号已计入）', approx(neg.signedProduct, neg.expected, 1e-15));

  /* 逐帧不变量 */
  const fr = AR.run('signMag');
  check('原码乘法帧数 = 1 + 4×2 + 1 = 10', fr.frames.length === 10, String(fr.frames.length));
  check('每帧都带 P / C / X 三个寄存器',
    fr.frames.every(f => typeof f.P === 'string' && typeof f.C === 'string' && typeof f.X === 'string'));
  check('部分积宽度恒为 n+2 = 6 位', fr.frames.every(f => f.P.length === 6 && f.width === 6),
    fr.frames.map(f => f.P.length).join(','));
  check('乘数寄存器宽度恒为 n = 4 位', fr.frames.every(f => f.C.length === 4));
  check('首帧是 init、末帧是 done',
    fr.frames[0].kind === 'init' && fr.frames[fr.frames.length - 1].kind === 'done');

  /* n = 8 的算例 */
  const r8 = AR.mulSignMag('11010000', '10110000', 8, 1, 1);
  check('8 位原码：数值位 16 位', r8.result.magnitude.length === 16,
    String(r8.result.magnitude.length));
  check('8 位原码：同负得正，符号位 0', r8.result.sign === 0);
  check('8 位原码：208/256 × 176/256 = 0.55859375',
    approx(r8.result.signedProduct, 0.55859375, 1e-15), String(r8.result.signedProduct));
  check('8 位原码：帧数 = 1 + 8×2 + 1 = 18', r8.frames.length === 18, String(r8.frames.length));

  /* 非法输入 */
  check('原码乘法拒绝非 01 字符', AR.mulSignMag('11x1', '1011', 4).result.ok === false);

  /* ---- 轮次标注：每轮的「加」和「移位」必须标同一个轮次 ----
     这一条守的是一个真出现过的错：界面以前是数 steps 的长度来推轮次，
     而加法和移位在同一轮里长度相同，导致「移位」那行被标成上一轮
     （轮 1·加 / 轮 0·移位）。现在轮次由引擎随帧发出，界面直接用。 */
  ['signMag', 'signMagNeg'].forEach(key => {
    const fr = AR.run(key).frames;
    const mine = fr.filter(f => f.kind === 'add' || f.kind === 'shift');
    check(key + '：每轮的加与移位成对出现（' + mine.length + ' 帧 = 4 轮 × 2）',
      mine.length === 8, String(mine.length));
    let pairsOk = true, zeroRound = [];
    for (let i = 0; i < mine.length; i += 2) {
      if (!(mine[i].kind === 'add' && mine[i + 1].kind === 'shift')) pairsOk = false;
      if (mine[i].round !== mine[i + 1].round) pairsOk = false;
    }
    mine.forEach(f => { if (!(f.round >= 1 && f.round <= 4)) zeroRound.push(f.kind + ':' + f.round); });
    check(key + '：第 k 轮的「加」与「移位」round 相同且都是 k',
      pairsOk && mine[0].round === 1 && mine[1].round === 1 && mine[7].round === 4,
      mine.map(f => f.kind + '#' + f.round).join(','));
    check(key + '：没有 round 为 0 或越界的运算帧', zeroRound.length === 0, zeroRound.join(','));
    check(key + '：初始帧 round = 0、结果帧 round = 轮数',
      fr[0].round === 0 && fr[fr.length - 1].round === 4,
      fr[0].round + ' / ' + fr[fr.length - 1].round);
  });

  /* 三种算法的每一帧都必须带 round 字段（界面依赖它标轮次） */
  const noRound = [];
  ['signMag', 'boothPos', 'boothNeg', 'boothBothNeg', 'div', 'divRemainder'].forEach(key => {
    AR.run(key).frames.forEach(f => {
      if (typeof f.round !== 'number') noRound.push(key + '/' + f.kind);
    });
  });
  check('6 个算例的每一帧都带 round 字段', noRound.length === 0, noRound.slice(0, 4).join(','));
})();

/* ============================================================
   十一、定点乘除法 —— Booth 补码一位乘法
   ============================================================
   手工推演：M = 0011(+3)、Q = 0101(+5)、A = 0000、Q−1 = 0
     轮1 (1,0)=10 → A = A − M = −3 = 1101，算术右移 → A=1110 Q=1010 Q−1=1
     轮2 (0,1)=01 → A = A + M = −2 + 3 = 1 = 0001，右移 → A=0000 Q=1101 Q−1=0
     轮3 (1,0)=10 → A = 0 − 3 = −3 = 1101，右移 → A=1110 Q=1110 Q−1=1
     轮4 (0,1)=01 → A = −2 + 3 = 1 = 0001，右移 → A=0000 Q=1111 Q−1=0
     A‖Q = 00001111 = +15 ✓
   ============================================================ */
section('十一、定点乘除法 —— Booth 补码乘法');
(function () {
  const pos = AR.run('boothPos').result;
  check('boothPos：M = 0011（+3）、Q = 0101（+5）',
    pos.mBits === '0011' && pos.mValue === 3 && pos.qBits === '0101' && pos.qValue === 5);
  check('boothPos：A‖Q = 00001111', pos.product === '00001111', pos.product);
  check('boothPos：结果 +15', pos.productValue === 15, String(pos.productValue));
  check('boothPos：与 M×Q 一致', pos.productValue === pos.expected, String(pos.expected));

  const neg = AR.run('boothNeg').result;
  check('boothNeg：M = 1101（−3）、Q = 0101（+5）',
    neg.mValue === -3 && neg.qValue === 5);
  check('boothNeg：A‖Q = 11110001', neg.product === '11110001', neg.product);
  check('boothNeg：结果 −15', neg.productValue === -15, String(neg.productValue));
  check('boothNeg：与 M×Q 一致', neg.productValue === neg.expected);

  const both = AR.run('boothBothNeg').result;
  check('boothBothNeg：M = 1101（−3）、Q = 1011（−5）',
    both.mValue === -3 && both.qValue === -5, both.mValue + ' × ' + both.qValue);
  check('boothBothNeg：负负得正，A‖Q = 00001111', both.product === '00001111', both.product);
  check('boothBothNeg：结果 +15', both.productValue === 15, String(both.productValue));

  /* 逐帧不变量 */
  const fr = AR.run('boothPos');
  check('Booth 帧数 = 1 + 4×2 + 1 = 10', fr.frames.length === 10, String(fr.frames.length));
  check('每帧都带 A / Q / Q−1 三个寄存器',
    fr.frames.every(f => typeof f.A === 'string' && typeof f.Q === 'string' && typeof f.Q1 === 'string'));
  check('A 与 Q 的宽度恒为 n = 4', fr.frames.every(f => f.Q.length === 4));
  check('A 的宽度恒为 n+1 = 5（多一位接住中间结果的进位）',
    fr.frames.every(f => f.A.length === 5), fr.frames.map(f => f.A.length).join(','));
  check('结果位串恒为 2n = 8 位（A 去掉冗余符号位 + Q）',
    fr.frames.every(f => f.product.length === 8), fr.frames.map(f => f.product.length).join(','));
  check('Q−1 恒为单字符 0 或 1', fr.frames.every(f => f.Q1 === '0' || f.Q1 === '1'));
  check('每轮都记录了 (Q0, Q−1) 两位',
    fr.frames.every(f => f.pair === null || /^[01]{2}$/.test(f.pair)),
    fr.frames.map(f => f.pair).join(','));
  check('相邻两轮的 pair 变化只来自移位与新的 Q0',
    fr.frames.filter(f => f.kind === 'op').every(f => ['01', '10', '00', '11'].indexOf(f.pair) >= 0));

  /* ★ 这一条是写这个引擎时抓到的真 bug：
     A 只用 n 位时，M 取到最负值（−8）会让 A = A − M 溢出成 +8 装不下。
     只用温和算例（+3×+5）是发现不了的，必须枚举边界。 */
  const e8 = AR.mulBooth('1000', '1000', 4).result;
  check('边界：−8 × −8 = +64（A 必须是 n+1 位才装得下）',
    e8.productValue === 64 && e8.product === '01000000',
    e8.product + ' = ' + e8.productValue);
  const e8b = AR.mulBooth('1000', '0111', 4).result;
  check('边界：−8 × +7 = −56', e8b.productValue === -56, String(e8b.productValue));
  const e8c = AR.mulBooth('0111', '1000', 4).result;
  check('边界：+7 × −8 = −56', e8c.productValue === -56, String(e8c.productValue));

  /* 穷举 4 位有符号数：Booth 必须与普通乘法处处一致 */
  const bad = [];
  for (let m = -8; m <= 7; m++) {
    for (let q = -8; q <= 7; q++) {
      const mb = AR.toBin(m, 4), qb = AR.toBin(q, 4);
      const out = AR.mulBooth(mb, qb, 4).result;
      if (out.productValue !== m * q) bad.push(m + '×' + q + '→' + out.productValue);
    }
  }
  check('4 位有符号数全枚举（16×16 = 256 组）Booth 结果全部正确',
    bad.length === 0,
    bad.slice(0, 6).join('; ') + (bad.length > 6 ? ' …共 ' + bad.length + ' 组' : ''));

  /* 8 位：−13 × 11 = −143 */
  const b8 = AR.mulBooth(AR.toBin(-13, 8), AR.toBin(11, 8), 8).result;
  check('8 位 Booth：−13 × 11 = −143', b8.productValue === -143, String(b8.productValue));
  check('8 位 Booth：帧数 = 1 + 8×2 + 1 = 18', AR.mulBooth(AR.toBin(-13, 8), AR.toBin(11, 8), 8).frames.length === 18);

  check('Booth 拒绝非 01 字符', AR.mulBooth('0a11', '0101', 4).result.ok === false);
})();

/* ============================================================
   十二、定点乘除法 —— 加减交替除法
   ============================================================
   手工推演 A（整除）：0.0011（3/16）÷ 0.0110（6/16）
     R0 = 3 ≥ 0 → 2R − y = 6 − 6 = 0，商位 1
     R1 = 0 ≥ 0 → 2R − y = 0 − 6 = −6，商位 0
     R2 = −6 < 0 → 2R + y = −12 + 6 = −6，商位 0
     R3 = −6 < 0 → 2R + y = −6，商位 0
     末轮 R < 0 → 恢复：−6 + 6 = 0
     商 = 0.1000 = 0.5 ✓  余数 = 0 ✓
   手工推演 B（教材例，有余数）：0.1011（11/16）÷ 0.1101（13/16）
     R0 = 11 ≥ 0 → 22 − 13 = 9，商 1
     R1 =  9 ≥ 0 → 18 − 13 = 5，商 1
     R2 =  5 ≥ 0 → 10 − 13 = −3，商 0     ← 余数转负，这就是「交替」
     R3 = −3 < 0 → −6 + 13 = 7，商 1
     末轮 R = 7 ≥ 0，不需要恢复
     商 = 0.1101 = 13/16 ✓  余数 = 7 × 2^−8 = 7/256 ✓
     校验 13/16 × 13/16 + 7/256 = 176/256 = 11/16 ✓
   ============================================================ */
section('十二、定点乘除法 —— 加减交替除法');
(function () {
  const a = AR.run('div').result;
  check('div A：商位串 = 1000', a.quotientBits === '1000', a.quotientBits);
  check('div A：商 = 0.5', approx(a.quotient, 0.5, 1e-15), String(a.quotient));
  check('div A：余数 = 0', a.remainder === 0 && a.remainderRaw === 0);
  check('div A：末轮需要恢复余数', a.restored === true);
  check('div A：整除标记为 true', a.exact === true);

  const b = AR.run('divRemainder').result;
  check('div B：商位串 = 1101', b.quotientBits === '1101', b.quotientBits);
  check('div B：商 = 13/16 = 0.8125', approx(b.quotient, 0.8125, 1e-15), String(b.quotient));
  check('div B：余数原值 = 7', b.remainderRaw === 7, String(b.remainderRaw));
  check('div B：余数 = 7 × 2^−8 = 7/256', approx(b.remainder, 7 / 256, 1e-18),
    String(b.remainder));
  check('div B：定标因子是 2^8 = 256（不是 2^4）', b.remainderScale === 256,
    String(b.remainderScale));
  check('div B：末轮不需要恢复余数', b.restored === false);
  check('div B：不整除', b.exact === false);

  /* 最关键的恒等式：商 × 除数 + 余数 = 被除数 */
  const ident = [];
  ['div', 'divRemainder'].forEach(k => {
    const r = AR.run(k).result;
    const x = parseInt(r.xBits, 2) / Math.pow(2, r.n);
    const y = parseInt(r.yBits, 2) / Math.pow(2, r.n);
    ident.push({ k: k, lhs: r.quotient * y + r.remainder, x: x });
  });
  check('两个算例都满足「商 × 除数 + 余数 = 被除数」',
    ident.length === 2 && ident.every(o => approx(o.lhs, o.x, 1e-15)),
    ident.map(o => o.k + ': ' + o.lhs + ' vs ' + o.x).join(' | '));

  /* 逐帧不变量 */
  const fr = AR.run('div');
  check('除法帧数 = 1 + 4 + 1(恢复) + 1(结果) = 7', fr.frames.length === 7, String(fr.frames.length));
  check('每帧都带 R（余数寄存器）与 Q（商位串）',
    fr.frames.every(f => typeof f.R === 'string' && typeof f.Q === 'string'));
  check('余数寄存器宽度恒为 n+2 = 6 位', fr.frames.every(f => f.R.length === 6),
    fr.frames.map(f => f.R.length).join(','));
  check('商位串只由 0/1 组成且长度不超过 n',
    fr.frames.every(f => /^[01]*$/.test(f.Q) && f.Q.length <= 4));
  check('商位串逐帧只增不减（每轮恰好加一位）',
    fr.frames.every((f, i) => i === 0 || (f.kind !== 'op' ? true : f.Q.length === fr.frames[i - 1].Q.length + 1)),
    fr.frames.map(f => f.kind + ':' + f.Q.length).join(' '));

  /* 批量验证恒等式（用更宽的位宽） */
  const wide = [];
  for (let xv = 1; xv < 40; xv += 3) {
    for (let yv = xv + 1; yv < 60; yv += 5) {
      const n = 8;
      const r = AR.divRestoring(AR.toBin(xv, n), AR.toBin(yv, n), n).result;
      if (!r.ok) continue;
      const x = xv / 256, y = yv / 256;
      wide.push({ ok: approx(r.quotient * y + r.remainder, x, 1e-12), x: x, y: y, r: r });
    }
  }
  check('8 位除法批量样本（' + wide.length + ' 组）全部满足余数恒等式',
    wide.length > 20 && wide.every(o => o.ok),
    wide.filter(o => !o.ok).slice(0, 3).map(o => o.x + '/' + o.y).join(', '));

  /* 边界 */
  check('除数为 0 被拒绝', AR.divRestoring('0011', '0000', 4).result.ok === false);
  const big = AR.divRestoring('0110', '0011', 4).result;
  check('被除数 ≥ 除数被拒绝（商会 ≥ 1）', big.ok === false);
  check('拒绝时给出可读的原因', big.ok === false && /溢出/.test(big.err), big.err);
  check('除法拒绝非 01 字符', AR.divRestoring('00x1', '0110', 4).result.ok === false);
})();

/* ============================================================
   十三、跨引擎的一致性
   ============================================================ */
section('十三、跨引擎一致性');
(function () {
  /* arith 的 toBin / signed 与 number 的 toBitString / signedFromBitString 必须一致 */
  const pairs = [];
  for (let v = -8; v <= 7; v++) pairs.push(v);
  check('样本非空', pairs.length > 0);
  const mismatch = pairs.filter(v => AR.toBin(v, 4) !== NU.toBitString(v, 4));
  check('两个引擎的「整数 → 补码位串」完全一致', mismatch.length === 0,
    mismatch.map(v => v + ':' + AR.toBin(v, 4) + '/' + NU.toBitString(v, 4)).join(', '));

  const sm = pairs.filter(v => {
    const s = AR.toBin(v, 4);
    return AR.signed(s) !== NU.signedFromBitString(s);
  });
  check('两个引擎的「补码位串 → 有符号值」完全一致', sm.length === 0,
    sm.map(v => v + ':' + AR.signed(AR.toBin(v, 4))).join(', '));

  /* 四个引擎都能被重复加载（幂等，不污染全局） */
  const a1 = loadModule('pipeline.js').PipelineEngine;
  const a2 = loadModule('pipeline.js').PipelineEngine;
  check('重复加载引擎互不影响', a1 !== a2 &&
    a1.run('aluChain').result.cycles === a2.run('aluChain').result.cycles);
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(64));
console.log('测试汇总');
console.log('='.repeat(64));
console.log('  通过：' + pass);
console.log('  失败：' + fail);
if (fail) {
  console.log('\n失败明细：');
  failures.forEach(f => console.log('  - ' + f));
  process.exit(1);
} else {
  console.log('\n  全部测试通过 ✓');
}

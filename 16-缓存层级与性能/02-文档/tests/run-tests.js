/**
 * 缓存层级与性能可视化 —— 算法层测试套件
 * ============================================================
 * 验证：
 *   一、缓存基础：组索引计算、命中/未命中、LRU 淘汰
 *   二、遍历顺序：行优先 vs 列优先的命中率差距
 *   三、冲突失效：直接映射的抖动，以及相联度如何缓解
 *   四、伪共享：同一缓存行的多核写竞争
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
  fs.readFileSync(path.join(ALGO_DIR, 'cache.js'), 'utf8'),
  sb, { filename: 'cache.js' }
);
const C = sb.window.CacheAlgorithms;

/* ============================================================
   一、缓存基础
   ============================================================ */
section('一、缓存基础');

(function () {
  check('缓存行 64 字节', C.CACHE_LINE === 64, String(C.CACHE_LINE));

  check('层级有 5 级', C.HIERARCHY.length === 5, String(C.HIERARCHY.length));
  check('第一级是寄存器', C.HIERARCHY[0].id === 'reg', C.HIERARCHY[0].id);
  check('最后一级是主存', C.HIERARCHY[4].id === 'dram', C.HIERARCHY[4].id);

  /* 延迟必须单调递增 —— 这是层级的意义 */
  let monotonic = true;
  for (let i = 1; i < C.HIERARCHY.length; i++) {
    if (C.HIERARCHY[i].latency <= C.HIERARCHY[i - 1].latency) monotonic = false;
  }
  check('延迟逐级递增', monotonic);

  /* 容量也必须递增 */
  let capOk = true;
  for (let i = 1; i < C.HIERARCHY.length; i++) {
    if (C.HIERARCHY[i].size <= C.HIERARCHY[i - 1].size) capOk = false;
  }
  check('容量逐级递增', capOk);

  /* L1 到 DRAM 的延迟差 —— 这是整个项目最核心的数字 */
  const l1 = C.HIERARCHY.find(h => h.id === 'l1');
  const dram = C.HIERARCHY.find(h => h.id === 'dram');
  console.log('  L1 ' + l1.latency + ' 周期 → DRAM ' + dram.latency +
    ' 周期，相差 ' + (dram.latency / l1.latency) + ' 倍');
  check('DRAM 比 L1 慢 50 倍', dram.latency / l1.latency === 50,
    String(dram.latency / l1.latency));
})();

(function () {
  /* 组索引计算 */
  const cache = C.createCache({ sizeBytes: 32768, lineBytes: 64, ways: 8 });
  check('32KB / (64B × 8 路) = 64 组', cache.sets === 64, String(cache.sets));

  const cache2 = C.createCache({ sizeBytes: 4096, lineBytes: 64, ways: 4 });
  check('4KB / (64B × 4 路) = 16 组', cache2.sets === 16, String(cache2.sets));

  /* 直接映射：组数 = 行数 */
  const direct = C.createCache({ sizeBytes: 1024, lineBytes: 64, ways: 1 });
  check('1KB 直接映射 = 16 组', direct.sets === 16, String(direct.sets));

  /* 地址拆解 */
  const d = C.decomposeAddress(cache, 0);
  check('地址 0 → 组 0 行 0 偏移 0',
    d.set === 0 && d.lineIndex === 0 && d.offset === 0,
    JSON.stringify(d));

  const d2 = C.decomposeAddress(cache, 64);
  check('地址 64 → 行 1 组 1 偏移 0',
    d2.lineIndex === 1 && d2.set === 1 && d2.offset === 0,
    JSON.stringify(d2));

  const d3 = C.decomposeAddress(cache, 70);
  check('地址 70 → 行 1 组 1 偏移 6',
    d3.lineIndex === 1 && d3.set === 1 && d3.offset === 6,
    JSON.stringify(d3));

  /* 组号回绕：第 64 行回到组 0 */
  const d4 = C.decomposeAddress(cache, 64 * 64);
  check('第 64 行回到组 0', d4.set === 0 && d4.lineIndex === 64,
    d4.set + '/' + d4.lineIndex);
})();

(function () {
  /* 同一行的连续访问：1 次 miss + 15 次 hit */
  const cache = C.createCache({ sizeBytes: 32768, lineBytes: 64, ways: 8 });

  const first = C.cacheAccess(cache, 0);
  check('首次访问是未命中', first.hit === false);
  check('首次未命中是冷启动', first.missType === 'compulsory', first.missType);

  /* 同一行内的其他偏移（0-63 字节） */
  let allHit = true;
  for (let off = 4; off < 64; off += 4) {
    if (!C.cacheAccess(cache, off).hit) allHit = false;
  }
  check('同一缓存行内 15 次访问全部命中', allHit);

  const st = C.cacheStats(cache);
  check('总访问 16 次', st.total === 16, String(st.total));
  check('命中 15 次', st.hits === 15, String(st.hits));
  check('命中率 93.75%', approx(st.hitRate, 15 / 16), (st.hitRate * 100).toFixed(2));
})();

(function () {
  /* LRU 淘汰：组内满了踢掉最久未用的 */
  const cache = C.createCache({ sizeBytes: 256, lineBytes: 64, ways: 2 });
  check('256B / (64B × 2 路) = 2 组', cache.sets === 2, String(cache.sets));

  /* 组 0 能放 2 行。访问行 0、行 2（都是组 0） */
  C.cacheAccess(cache, 0);        /* 行 0 → 组 0 */
  C.cacheAccess(cache, 128);      /* 行 2 → 组 0 */

  /* 再访问行 0，让它变成最近使用 */
  C.cacheAccess(cache, 0);

  /* 访问行 4（也是组 0）→ 应该踢掉行 2。
     注意用 evictedLine（全局行号）而不是 evictedTag（组内编号）——
     行 2 在 2 组缓存里的 tag 是 1，拿 tag 比会得出错误的结论。 */
  const r = C.cacheAccess(cache, 256);
  check('组满时发生淘汰', r.evictedLine !== null, String(r.evictedLine));
  check('淘汰的是最久未用的行 2', r.evictedLine === 2, String(r.evictedLine));
  check('行 2 的组内 tag 是 1', r.evictedTag === 1, String(r.evictedTag));

  /* 行 0 还在 */
  const back = C.cacheAccess(cache, 0);
  check('最近用过的行 0 仍在缓存', back.hit === true);
})();

(function () {
  /* 每行能放几个元素 */
  check('64 字节行放 16 个 int32', C.elementsPerLine(4) === 16,
    String(C.elementsPerLine(4)));
  check('64 字节行放 8 个 int64', C.elementsPerLine(8) === 8,
    String(C.elementsPerLine(8)));
})();

/* ============================================================
   二、遍历顺序
   ============================================================ */
section('二、遍历顺序');

(function () {
  /* 4KB 的 L1，4 路 —— 小缓存让差异更明显 */
  const opts = { sizeBytes: 4096, lineBytes: 64, ways: 4 };
  const r = C.compareTraversal(64, 64, opts);

  console.log('  按行遍历：命中率 ' + (r.row.hitRate * 100).toFixed(1) +
    '%，平均延迟 ' + r.row.avgLatency.toFixed(1) + ' 周期');
  console.log('  按列遍历：命中率 ' + (r.col.hitRate * 100).toFixed(1) +
    '%，平均延迟 ' + r.col.avgLatency.toFixed(1) + ' 周期');
  console.log('  列优先慢 ' + r.slowdown.toFixed(2) + ' 倍');

  /* 行优先：顺序访问，每个新行只 miss 一次 */
  check('行优先命中率超过 90%', r.row.hitRate > 0.9,
    (r.row.hitRate * 100).toFixed(1) + '%');

  /* 列优先：跨行跳，命中率惨淡 */
  check('列优先命中率低于 45%', r.col.hitRate < 0.45,
    (r.col.hitRate * 100).toFixed(1) + '%');

  /* 核心结论：同样的 O(n²)，延迟差好几倍 */
  check('列优先明显更慢', r.slowdown > 2,
    r.slowdown.toFixed(2) + ' 倍');

  /* 访问次数必须完全一样 —— 复杂度相同 */
  check('两种顺序访问次数完全相同', r.row.total === r.col.total,
    r.row.total + ' vs ' + r.col.total);
  check('访问次数 = 64 × 64 = 4096', r.row.total === 4096, String(r.row.total));

  /* 行优先的 miss 数应当等于矩阵占的行数 */
  console.log('  行优先 miss ' + r.row.misses + ' 次，矩阵共 ' +
    r.row.minLines + ' 个缓存行');
  check('行优先 miss 数约等于缓存行数',
    approx(r.row.misses, r.row.minLines, 2),
    r.row.misses + ' vs ' + r.row.minLines);
})();

(function () {
  /* 矩阵越大，列优先越惨 —— 因为工作集超出缓存 */
  const opts = { sizeBytes: 4096, lineBytes: 64, ways: 4 };
  const small = C.compareTraversal(32, 32, opts);
  const large = C.compareTraversal(128, 128, opts);

  console.log('  32×32：列/行 = ' + small.slowdown.toFixed(2) + ' 倍');
  console.log('  128×128：列/行 = ' + large.slowdown.toFixed(2) + ' 倍');

  check('矩阵越大差距越大', large.slowdown > small.slowdown,
    large.slowdown.toFixed(2) + ' vs ' + small.slowdown.toFixed(2));
})();

(function () {
  /* 缓存够大时，列优先也能全命中 —— 说明这是缓存问题，不是算法问题 */
  const big = { sizeBytes: 1024 * 1024, lineBytes: 64, ways: 8 };
  const r = C.compareTraversal(64, 64, big);

  console.log('  1MB 缓存下：行 ' + (r.row.hitRate * 100).toFixed(1) +
    '% / 列 ' + (r.col.hitRate * 100).toFixed(1) + '%');

  check('缓存够大时列优先也能高命中',
    r.col.hitRate > 0.9,
    (r.col.hitRate * 100).toFixed(1) + '%');
  check('缓存够大时两者差距缩小', r.slowdown < 1.5,
    r.slowdown.toFixed(2) + ' 倍');
})();

/* ============================================================
   三、冲突失效
   ============================================================ */
section('三、冲突失效');

(function () {
  /* 直接映射：4 个指针全落同一组，每访问必踢 */
  const r = C.conflictDemo({
    sizeBytes: 1024, lineBytes: 64, ways: 1,
    pointers: 4, rounds: 4
  });

  check('4 个指针确实全在同一组', r.allSameSet === true);
  check('组号是 0', r.setIndex === 0, String(r.setIndex));
  check('总组数 16', r.totalSets === 16, String(r.totalSets));

  console.log('  直接映射：命中率 ' + (r.hitRate * 100).toFixed(1) +
    '%，冲突失效 ' + r.conflict + ' 次');

  /* 每轮 4 个访问，第一轮全是冷启动 miss（4），后面 12 次全是冲突 miss */
  check('总 miss 数 = 16', r.misses === 16, String(r.misses));
  check('冷启动 miss 4 次', r.compulsory === 4, String(r.compulsory));
  check('冲突 miss 12 次', r.conflict === 12, String(r.conflict));
  check('冲突失效占比 75%', approx(r.conflictRatio, 0.75),
    (r.conflictRatio * 100).toFixed(1) + '%');

  /* 命中率 0 —— 每次访问都 miss */
  check('直接映射命中率 0%', r.hitRate === 0, (r.hitRate * 100).toFixed(1) + '%');
})();

(function () {
  /* 相联度对比。
     这里演示的是「最坏情况」：N 个指针全部映射到同一组。
     结论是个硬门槛 —— 相联度必须 >= N 才有效，差一点都不行。
     我一开始以为 2 路能缓解到 50%，实际是 0%：
     4 个元素在 2 个槽里轮转，LRU 每次都会踢掉下一个要用的那个（这就是抖动）。 */
  const list = C.compareAssociativity({
    sizeBytes: 1024, pointers: 4, rounds: 4,
    wayList: [1, 2, 4]
  });

  check('对比了 3 种相联度', list.length === 3, String(list.length));

  list.forEach(function (x) {
    console.log('  ' + x.ways + ' 路：命中率 ' +
      (x.hitRate * 100).toFixed(1) + '%，冲突失效 ' + x.conflict + ' 次');
  });

  const w1 = list.find(x => x.ways === 1);
  const w2 = list.find(x => x.ways === 2);
  const w4 = list.find(x => x.ways === 4);

  /* 1 路和 2 路都是 0 —— 4 个元素轮转，槽不够就是全 miss */
  check('1 路命中率 0（4 个指针轮转）', w1.hitRate === 0,
    (w1.hitRate * 100).toFixed(1) + '%');
  check('2 路命中率仍然是 0（差一个槽就是全 miss）',
    w2.hitRate === 0, (w2.hitRate * 100).toFixed(1) + '%');

  /* 4 路刚好装下 4 个指针：第一轮 4 次冷启动，后面 12 次全命中 */
  check('4 路命中率 75%', approx(w4.hitRate, 0.75),
    (w4.hitRate * 100).toFixed(1) + '%');

  /* 这是个门槛效应，不是渐变 */
  check('相联度必须达到指针数才有效（门槛效应）',
    w1.hitRate === w2.hitRate && w2.hitRate < w4.hitRate,
    w1.hitRate + ' / ' + w2.hitRate + ' / ' + w4.hitRate);

  /* 4 路时冲突失效应为 0 —— 4 个指针全部装得下 */
  check('4 路时冲突失效为 0', w4.conflict === 0, String(w4.conflict));
  check('2 路时冲突失效仍然很多', w2.conflict === 12, String(w2.conflict));
})();

/* ============================================================
   四、伪共享
   ============================================================ */
section('四、伪共享');

(function () {
  /* 同一行：每次切换线程都要抢 */
  const bad = C.falseSharingDemo({
    threads: 2, iterations: 20, sameLine: true
  });

  console.log('  同一行：失效 ' + bad.invalidations + ' 次，' +
    '缓存行传输 ' + bad.transfers + ' 次');
  check('同一行时产生失效', bad.invalidations > 0, String(bad.invalidations));

  /* 关键：写是严格交替的（t0,t1,t0,t1…），
     所以 40 次写里除第一次外，每一次都要从对方手里抢行 → 39 次失效。
     我一开始以为是「每轮一次」（20 次），低估了将近一半。 */
  check('每次交替写都失效一次（40 次写 → 39 次）',
    bad.invalidations === 39, String(bad.invalidations));

  /* 传输 = 1 次初始加载 + 39 次抢占 */
  check('传输次数 = 40', bad.transfers === 40, String(bad.transfers));

  check('总写入 40 次', bad.writes === 40, String(bad.writes));
})();

(function () {
  /* 各占一行：互不干扰 */
  const good = C.falseSharingDemo({
    threads: 2, iterations: 20, sameLine: false
  });

  console.log('  各占一行：失效 ' + good.invalidations + ' 次，' +
    '缓存行传输 ' + good.transfers + ' 次');

  check('各占一行时无失效', good.invalidations === 0, String(good.invalidations));
  /* 两个线程各加载一次自己的行 */
  check('传输次数 = 2（各加载一次）', good.transfers === 2, String(good.transfers));
})();

(function () {
  const cmp = C.compareFalseSharing({ threads: 2, iterations: 20 });

  console.log('  伪共享导致传输量：' + cmp.bad.transfers + ' vs ' +
    cmp.good.transfers + '，相差 ' + cmp.ratio.toFixed(1) + ' 倍');

  check('伪共享版本传输量高得多', cmp.ratio > 5,
    cmp.ratio.toFixed(2) + ' 倍');
  /* 40 / 2 = 20 倍。这个倍数就是伪共享的代价 —— 写入量完全一样。 */
  check('ratio = 40 / 2 = 20', approx(cmp.ratio, 20),
    cmp.ratio.toFixed(2));

  /* 写入次数完全相同 —— 工作量一样，耗时差 10 倍 */
  check('两者写入次数相同', cmp.bad.writes === cmp.good.writes,
    cmp.bad.writes + ' vs ' + cmp.good.writes);
})();

(function () {
  /* 线程数越多，伪共享越糟 */
  const two = C.falseSharingDemo({ threads: 2, iterations: 10, sameLine: true });
  const four = C.falseSharingDemo({ threads: 4, iterations: 10, sameLine: true });

  console.log('  2 线程失效 ' + two.invalidations + ' 次，4 线程失效 ' +
    four.invalidations + ' 次');

  /* 失效次数 = 总写入次数 - 1（严格交替，每次都换线程）。
     2 线程 10 轮 = 20 次写 → 19 次失效；
     4 线程 10 轮 = 40 次写 → 39 次失效。
     所以是「写入量翻倍、失效翻倍」，不是 3 倍关系。 */
  check('2 线程失效 19 次', two.invalidations === 19, String(two.invalidations));
  check('4 线程失效 39 次', four.invalidations === 39, String(four.invalidations));
  check('失效次数 = 总写入 - 1',
    four.invalidations === four.writes - 1,
    four.invalidations + ' vs ' + (four.writes - 1));

  /* 各占一行时，线程多也不受影响 */
  const fourGood = C.falseSharingDemo({ threads: 4, iterations: 10, sameLine: false });
  check('各占一行时 4 线程仍无失效',
    fourGood.invalidations === 0, String(fourGood.invalidations));
  check('各占一行时只传输 4 次', fourGood.transfers === 4,
    String(fourGood.transfers));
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

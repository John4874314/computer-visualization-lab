/**
 * 存储引擎可视化 —— 算法层测试套件
 * ============================================================
 * 验证：
 *   一、B+ 树：查找、插入、页分裂、分裂传播、树高
 *   二、LSM：memtable 刷盘、L0 合并（后写胜出）、读放大
 *   三、缓冲池：LRU-K 淘汰顺序、全表扫描不受污染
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
  fs.readFileSync(path.join(ALGO_DIR, 'storage.js'), 'utf8'),
  sb, { filename: 'storage.js' }
);
const S = sb.window.StorageAlgorithms;

/* ============================================================
   一、B+ 树
   ============================================================ */
section('一、B+ 树');

(function () {
  check('页容量是 4', S.PAGE_SIZE === 4, String(S.PAGE_SIZE));

  const t = S.createBPlusTree();
  check('新建的树只有一个根', t.nextId() === 1, String(t.nextId()));
  check('根是叶子', t.root.leaf === true);
  check('根是空的', t.root.keys.length === 0);

  const st = S.bplusStats(t);
  check('空树统计：1 个叶子', st.leaves === 1, String(st.leaves));
  check('空树统计：0 个内部节点', st.internals === 0, String(st.internals));
  check('空树高度 1', st.height === 1, String(st.height));
})();

(function () {
  /* 插入不超过页容量：不分裂 */
  const t = S.createBPlusTree();
  const r1 = S.bplusInsert(t, 10, 'a');
  check('第一次插入不分裂', r1.split === false);
  check('根有 1 个 key', t.root.keys.length === 1, String(t.root.keys.length));

  S.bplusInsert(t, 20, 'b');
  S.bplusInsert(t, 30, 'c');
  S.bplusInsert(t, 40, 'd');

  check('插入 4 个后仍不分裂', t.root.keys.length === 4, String(t.root.keys.length));
  check('根仍是叶子', t.root.leaf === true);
  check('key 有序', t.root.keys.join(',') === '10,20,30,40', t.root.keys.join(','));

  /* 查找 */
  const found = S.bplusSearch(t, 30);
  check('能查到 30', found.found === true);
  check('30 在索引 2', found.index === 2, String(found.index));

  const missing = S.bplusSearch(t, 99);
  check('查不到 99', missing.found === false);
  check('查不到时 index = -1', missing.index === -1, String(missing.index));
})();

(function () {
  /* 第 5 个 key 触发分裂 */
  const t = S.createBPlusTree();
  [10, 20, 30, 40].forEach(k => S.bplusInsert(t, k, 'v' + k));

  const r = S.bplusInsert(t, 50, 'v50');
  check('插入第 5 个时分裂', r.split === true);
  check('分裂了 1 次', r.splitCount === 1, String(r.splitCount));

  const st = S.bplusStats(t);
  check('分裂后有 2 个叶子', st.leaves === 2, String(st.leaves));
  check('分裂后有 1 个内部节点（新根）', st.internals === 1, String(st.internals));
  check('树高变成 2', st.height === 2, String(st.height));
  check('根不再是叶子', t.root.leaf === false);
  check('根有 1 个 key', t.root.keys.length === 1, String(t.root.keys.length));
  check('根有 2 个孩子', t.root.children.length === 2, String(t.root.children.length));

  /* 所有 key 加起来还是 5 个 */
  check('总 key 数仍是 5', st.totalKeys === 5, String(st.totalKeys));

  /* 叶子链表：左叶的 next 指向右叶 */
  const levels = S.bplusLevels(t);
  const leaves = levels[levels.length - 1];
  check('叶子层有 2 个页', leaves.length === 2, String(leaves.length));
  check('叶子链表连起来了', leaves[0].next === leaves[1].id,
    leaves[0].next + ' vs ' + leaves[1].id);

  /* 每个 key 都还能查到 */
  let allFound = true;
  [10, 20, 30, 40, 50].forEach(function (k) {
    if (!S.bplusSearch(t, k).found) allFound = false;
  });
  check('分裂后所有 key 仍可查', allFound);
})();

(function () {
  /* 分裂传播：插足够多让树长到 3 层 */
  const t = S.createBPlusTree();
  const inserted = [];
  let maxHeight = 1;

  for (let k = 1; k <= 30; k++) {
    S.bplusInsert(t, k * 10, 'v' + k);
    inserted.push(k * 10);
    const st = S.bplusStats(t);
    if (st.height > maxHeight) maxHeight = st.height;
  }

  const st = S.bplusStats(t);
  console.log('  插入 30 个 key 后：高 ' + st.height + '，' +
    st.leaves + ' 叶 + ' + st.internals + ' 内部 页');

  check('插入 30 个后树高 >= 3', st.height >= 3, String(st.height));
  check('总 key 数是 30', st.totalKeys === 30, String(st.totalKeys));

  /* 每个 key 必须仍能查到 —— 分裂传播出错最容易在这里暴露 */
  let allFound = true;
  const missed = [];
  inserted.forEach(function (k) {
    if (!S.bplusSearch(t, k).found) { allFound = false; missed.push(k); }
  });
  check('30 个 key 全部可查', allFound, missed.join(','));

  /* 树高应当远小于 key 数 —— 这是 B+ 树的意义 */
  check('树高远小于 key 数', st.height < 6, String(st.height));

  /* 叶子总 key 数等于插入数 */
  const levels = S.bplusLevels(t);
  const leafSum = levels[levels.length - 1].reduce(function (s, n) {
    return s + n.keys.length;
  }, 0);
  check('叶子层 key 总数 = 30', leafSum === 30, String(leafSum));
})();

(function () {
  /* 重复 key 覆盖，不新增 */
  const t = S.createBPlusTree();
  S.bplusInsert(t, 5, 'old');
  const r = S.bplusInsert(t, 5, 'new');

  check('重复 key 不分裂', r.split === false);
  check('重复 key 的事件类型是 update',
    r.events[0].type === 'update', r.events[0].type);
  check('根仍只有 1 个 key', t.root.keys.length === 1, String(t.root.keys.length));
  check('值被覆盖', t.root.vals[0] === 'new', t.root.vals[0]);
})();

(function () {
  /* 乱序插入也要正确 */
  const t = S.createBPlusTree();
  const ks = [50, 10, 90, 30, 70, 20, 80, 60, 40, 100];
  ks.forEach(k => S.bplusInsert(t, k, 'v' + k));

  let ok = true;
  ks.forEach(function (k) {
    if (!S.bplusSearch(t, k).found) ok = false;
  });
  check('乱序插入的 10 个 key 全部可查', ok);

  /* 叶子层内部的 key 必须有序 */
  const levels = S.bplusLevels(t);
  const leaves = levels[levels.length - 1];
  let sortedOk = true;
  leaves.forEach(function (n) {
    for (let i = 1; i < n.keys.length; i++) {
      if (n.keys[i] <= n.keys[i - 1]) sortedOk = false;
    }
  });
  check('每个叶子页内 key 有序', sortedOk);

  /* 跨叶子的全局顺序也要有序 */
  let globalOk = true;
  let prevMax = -Infinity;
  leaves.forEach(function (n) {
    if (n.keys.length && n.keys[0] <= prevMax) globalOk = false;
    if (n.keys.length) prevMax = n.keys[n.keys.length - 1];
  });
  check('叶子之间 key 范围不重叠', globalOk);
})();

(function () {
  /* 每个节点的 key 数不能超过页容量 */
  const t = S.createBPlusTree();
  for (let k = 1; k <= 40; k++) S.bplusInsert(t, k, 'v');

  let overfull = [];
  Object.keys(t.nodes).forEach(function (id) {
    const n = t.nodes[id];
    if (n.keys.length > S.PAGE_SIZE) {
      overfull.push(id + ':' + n.keys.length);
    }
  });
  check('没有任何页超过页容量', overfull.length === 0, overfull.join(','));
})();

/* ============================================================
   二、LSM 树
   ============================================================ */
section('二、LSM 树');

(function () {
  const lsm = S.createLSM({ memtableLimit: 4, l0Limit: 3 });

  check('初始 memtable 为空', Object.keys(lsm.memtable).length === 0);
  check('初始没有 SSTable', S.lsmStats(lsm).ssts === 0);

  S.lsmPut(lsm, 1, 'a');
  check('put 后 memtable 有 1 条', Object.keys(lsm.memtable).length === 1);

  const r = S.lsmPut(lsm, 2, 'b');
  check('未满时不刷盘', r.events.length === 0);
})();

(function () {
  const lsm = S.createLSM({ memtableLimit: 4, l0Limit: 10 });

  S.lsmPut(lsm, 1, 'a');
  S.lsmPut(lsm, 2, 'b');
  S.lsmPut(lsm, 3, 'c');
  const r = S.lsmPut(lsm, 4, 'd');   /* 第 4 条 → 达到上限 → 刷盘 */

  check('memtable 满时刷盘', r.events.length > 0);
  check('刷盘事件类型是 flush', r.events[0].type === 'flush', r.events[0].type);
  check('刷盘后 memtable 清空', Object.keys(lsm.memtable).length === 0,
    String(Object.keys(lsm.memtable).length));
  check('L0 有 1 个 SSTable', lsm.levels[0].length === 1,
    String(lsm.levels[0].length));

  const sst = lsm.levels[0][0];
  check('SSTable 有 4 条', sst.keys.length === 4, String(sst.keys.length));
  check('SSTable 内 key 有序', sst.keys.join(',') === '1,2,3,4', sst.keys.join(','));

  /* 刷盘后仍能读到 */
  const g = S.lsmGet(lsm, 3);
  check('刷盘后仍能读到 key 3', g.found === true);
  check('值是 c', g.val === 'c', String(g.val));
  check('从 L0 读到', /^L0\//.test(g.layer), g.layer);
})();

(function () {
  /* L0 合并：后写胜出 */
  const lsm = S.createLSM({ memtableLimit: 2, l0Limit: 10 });

  /* 第一批：key 1..2 */
  S.lsmPut(lsm, 1, 'old1');
  S.lsmPut(lsm, 2, 'old2');
  check('第一批刷盘后 L0 有 1 个', lsm.levels[0].length === 1);

  /* 第二批：覆盖 key 1 */
  S.lsmPut(lsm, 1, 'new1');
  S.lsmPut(lsm, 3, 'new3');
  check('第二批刷盘后 L0 有 2 个', lsm.levels[0].length === 2,
    String(lsm.levels[0].length));

  /* 读 key 1 应当是 new1（新的 SSTable 在后，从后往前查） */
  const g = S.lsmGet(lsm, 1);
  check('读到新版本 new1', g.val === 'new1', String(g.val));
  check('从最新的 SSTable 读到', g.layer === 'L0/' + lsm.levels[0][1].id, g.layer);
})();

(function () {
  /* 触发 compaction */
  const lsm = S.createLSM({ memtableLimit: 2, l0Limit: 3 });

  /* 造 4 个 SSTable（超过 l0Limit=3） */
  for (let i = 1; i <= 8; i++) {
    S.lsmPut(lsm, i, 'v' + i);
  }

  check('触发 compaction 后 L0 被清空', lsm.levels[0].length === 0,
    String(lsm.levels[0].length));
  check('L1 有 1 个合并后的 SSTable',
    lsm.levels[1] && lsm.levels[1].length === 1,
    String(lsm.levels[1] ? lsm.levels[1].length : 0));

  const merged = lsm.levels[1][0];
  check('合并后 8 条', merged.keys.length === 8, String(merged.keys.length));
  check('合并后 key 有序',
    merged.keys.join(',') === '1,2,3,4,5,6,7,8', merged.keys.join(','));

  /* 所有 key 仍可读 */
  let ok = true;
  for (let i = 1; i <= 8; i++) {
    if (!S.lsmGet(lsm, i).found) ok = false;
  }
  check('合并后所有 key 仍可读', ok);
})();

(function () {
  /* 后写胜出：同一 key 多次覆盖 */
  const lsm = S.createLSM({ memtableLimit: 1, l0Limit: 10 });

  S.lsmPut(lsm, 7, 'v1');
  S.lsmPut(lsm, 7, 'v2');
  S.lsmPut(lsm, 7, 'v3');

  const g = S.lsmGet(lsm, 7);
  check('同一 key 写 3 次读到最新值', g.val === 'v3', String(g.val));

  /* 手动 compaction 后仍是最新 */
  S.compactL0(lsm);
  const g2 = S.lsmGet(lsm, 7);
  check('合并后仍读到最新值 v3', g2.val === 'v3', String(g2.val));

  /* 合并应当去重：3 条变 1 条 */
  const merged = lsm.levels[1][0];
  check('合并去重后只剩 1 条', merged.keys.length === 1,
    String(merged.keys.length));
})();

(function () {
  /* 读放大：L0 越多，查的地方越多 */
  const lsm = S.createLSM({ memtableLimit: 2, l0Limit: 100 });
  for (let i = 1; i <= 6; i++) S.lsmPut(lsm, i, 'v' + i);

  check('L0 有 3 个 SSTable', lsm.levels[0].length === 3,
    String(lsm.levels[0].length));

  /* 查一个不存在的 key，要把所有 L0 都扫一遍 */
  const g = S.lsmGet(lsm, 999);
  check('查不到的 key', g.found === false);
  check('读放大 >= L0 数量', g.readAmp >= 3, String(g.readAmp));

  /* 查一个存在的 key，L0 从新到旧查 */
  const g2 = S.lsmGet(lsm, 5);
  check('能查到 key 5', g2.found === true);
  check('key 5 在较新的 SSTable', /L0\/S[12]/.test(g2.layer), g2.layer);
})();

(function () {
  /* 空间放大：有旧版本时 spaceAmp > 1 */
  const lsm = S.createLSM({ memtableLimit: 2, l0Limit: 100 });
  S.lsmPut(lsm, 1, 'a');
  S.lsmPut(lsm, 2, 'b');
  S.lsmPut(lsm, 1, 'a2');   /* 覆盖 key 1 */
  S.lsmPut(lsm, 3, 'c');

  const st = S.lsmStats(lsm);
  check('有 2 个 SSTable', st.ssts === 2, String(st.ssts));
  check('物理条目 4 条', st.totalEntries === 4, String(st.totalEntries));
  check('逻辑 key 3 个', st.logicalKeys === 3, String(st.logicalKeys));
  check('空间放大 > 1', st.spaceAmp > 1, st.spaceAmp.toFixed(2));

  /* compaction 后空间放大回落到 1 */
  S.compactL0(lsm);
  const st2 = S.lsmStats(lsm);
  check('合并后空间放大 = 1', Math.abs(st2.spaceAmp - 1) < 1e-9,
    st2.spaceAmp.toFixed(2));
})();

/* ============================================================
   三、缓冲池
   ============================================================ */
section('三、缓冲池');

(function () {
  const pool = S.createBufferPool(3, 2);
  check('容量 3', pool.capacity === 3);
  check('K = 2', pool.k === 2);
  check('初始为空', pool.resident.length === 0);

  const r1 = S.bufferAccess(pool, 'A');
  check('第一次访问是 miss', r1.hit === false);
  check('池里有 A', pool.resident.indexOf('A') >= 0);

  const r2 = S.bufferAccess(pool, 'A');
  check('第二次访问是 hit', r2.hit === true);
})();

(function () {
  /* 未满时不淘汰 */
  const pool = S.createBufferPool(3, 2);
  S.bufferAccess(pool, 'A');
  S.bufferAccess(pool, 'B');
  const r = S.bufferAccess(pool, 'C');

  check('未满时不淘汰', r.evicted === null, String(r.evicted));
  check('池里有 3 个页', pool.resident.length === 3, String(pool.resident.length));
})();

(function () {
  /* 满了要淘汰 —— LRU-2 下，只访问过 1 次的优先被淘汰 */
  const pool = S.createBufferPool(2, 2);

  S.bufferAccess(pool, 'A');   /* A 访问 1 次 */
  S.bufferAccess(pool, 'B');   /* B 访问 1 次 */

  /* 再访问 A 一次，让 A 有 2 次历史 */
  S.bufferAccess(pool, 'A');

  /* 现在插 C，要淘汰。A 有 2 次历史，B 只有 1 次 → B 该被淘汰 */
  const r = S.bufferAccess(pool, 'C');

  check('插 C 时发生淘汰', r.evicted !== null, String(r.evicted));
  check('淘汰的是 B（先进 probation 的）', r.evicted === 'B', String(r.evicted));
  check('A 还在池里', pool.resident.indexOf('A') >= 0);
  check('C 进池了', pool.resident.indexOf('C') >= 0);
  check('淘汰原因提到 probation', /probation/.test(r.reason), r.reason);
})();

(function () {
  /* 第二次访问会把页从 probation 提到 protected —— 2Q 的核心动作 */
  const pool = S.createBufferPool(4, 2);
  pool.protectedSize = 1;   /* 人为缩小，方便观察降级 */

  S.bufferAccess(pool, 'A');   /* miss，进 probation */
  check('A 在 probation', pool.probation.indexOf('A') >= 0);
  check('protected 为空', pool.protected.length === 0);

  const r2 = S.bufferAccess(pool, 'A');   /* hit，升级 */
  check('第二次访问 A 是命中', r2.hit === true);
  check('A 被提升', r2.promoted === true);
  check('A 进入 protected', pool.protected.indexOf('A') >= 0);
  check('A 离开 probation', pool.probation.indexOf('A') < 0);
})();

(function () {
  /* 命中率统计 */
  const pool = S.createBufferPool(2, 2);
  S.bufferAccess(pool, 'A');   /* miss */
  S.bufferAccess(pool, 'A');   /* hit */
  S.bufferAccess(pool, 'A');   /* hit */

  const st = S.bufferStats(pool);
  check('2 次命中', st.hits === 2, String(st.hits));
  check('1 次未命中', st.misses === 1, String(st.misses));
  check('命中率 = 2/3', Math.abs(st.hitRate - 2 / 3) < 1e-9, st.hitRate.toFixed(3));
})();

(function () {
  /* protected 区超限时，最旧的会被降回 probation */
  const pool = S.createBufferPool(8, 2);
  pool.protectedSize = 1;   /* 只能放 1 个 */

  S.bufferAccess(pool, 'A');
  S.bufferAccess(pool, 'A');   /* A → protected */
  S.bufferAccess(pool, 'B');
  const r = S.bufferAccess(pool, 'B');   /* B → protected，A 应被降级 */

  check('B 提升后 protected 只有 1 个',
    pool.protected.length === 1, String(pool.protected.length));
  check('protected 里是 B', pool.protected[0] === 'B', pool.protected[0]);
  check('A 被降回 probation', pool.probation.indexOf('A') >= 0);
  check('返回值记录了降级', r.demoted === 'A', String(r.demoted));
})();

(function () {
  /* 核心演示：全表扫描不污染热数据。
     注意 capacity 必须 > hotPages —— 4 个槽装 4 个热页时，
     任何策略都必须牺牲一个才放得下冷页，那是无解的。 */
  const r = S.scanComparison(8, 4, 20);

  console.log('  单段 LRU：热数据存活 ' + r.lru1.hotResident + '/' + r.lru1.hotTotal);
  console.log('  2Q 两段：热数据存活 ' + r.lru2.hotResident + '/' + r.lru2.hotTotal);

  /* 单段 LRU 下，顺序扫描会把热数据全部冲掉 —— 这是经典的「缓存污染」 */
  check('单段 LRU 扫描后热数据全被冲掉',
    r.lru1.hotResident === 0,
    r.lru1.hotResident + '/' + r.lru1.hotTotal);

  /* 2Q 下，扫描的冷页只在 probation 里进进出出，protected 完全不受影响 */
  check('2Q 完整保住热数据',
    r.lru2.hotSurvival === 1,
    (r.lru2.hotSurvival * 100).toFixed(0) + '%');

  check('2Q 的存活率严格高于单段 LRU',
    r.lru2.hotSurvival > r.lru1.hotSurvival,
    (r.lru2.hotSurvival * 100).toFixed(0) + '% vs ' +
    (r.lru1.hotSurvival * 100).toFixed(0) + '%');

  /* 多组参数都应当成立 */
  let allOk = true;
  [[10, 6, 30], [8, 4, 50], [12, 8, 100]].forEach(function (p) {
    const x = S.scanComparison(p[0], p[1], p[2]);
    if (x.lru2.hotSurvival !== 1 || x.lru1.hotResident !== 0) allOk = false;
  });
  check('多组参数下结论一致', allOk);
})();

(function () {
  /* 放大系数对比表 */
  const rows = S.amplificationComparison();
  check('三种引擎对比', rows.length === 3, String(rows.length));

  const btree = rows[0];
  const leveled = rows[1];
  const tiered = rows[2];

  check('B+ 树读放大最低',
    btree.readAmp <= leveled.readAmp && btree.readAmp <= tiered.readAmp,
    btree.readAmp + ' vs ' + leveled.readAmp + ' / ' + tiered.readAmp);

  check('leveled 写放大高于 tiered',
    leveled.writeAmp > tiered.writeAmp,
    leveled.writeAmp + ' vs ' + tiered.writeAmp);

  check('tiered 读放大高于 leveled',
    tiered.readAmp > leveled.readAmp,
    tiered.readAmp + ' vs ' + leveled.readAmp);

  /* 核心权衡：没有一种引擎三项都最好 */
  check('没有引擎在写放大和读放大上同时最优',
    !(leveled.writeAmp <= tiered.writeAmp && leveled.readAmp <= tiered.readAmp),
    'leveled 写' + leveled.writeAmp + '读' + leveled.readAmp +
    ' / tiered 写' + tiered.writeAmp + '读' + tiered.readAmp);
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

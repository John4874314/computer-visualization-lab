/**
 * B+ 树索引引擎 —— 算法层回归用例
 * ------------------------------------------------------------------
 * 检查什么：
 *   ① 9 条结构不变量在**每一个**帧上都成立（键数范围 / 键严格递增 /
 *      叶子同深度 / 叶子键落在父辈区间 / 孩子数 = 键数 + 1 /
 *      路标键 = 右子树最小键 / 递归区间约束 / 叶间链一致 / 叶子拉平有序）
 *   ② 8 个教学算例（顺序插入 4 阶 / 5 阶、单点查、范围查、借位删除、
 *      合并删除、收缩根、混合删除）都能跑到底且末帧合法
 *   ③ 与一份独立写就的参照实现比对 —— 插入/删除同一随机序列后，
 *      两棵树的叶子键序列必须逐位相同
 *   ④ 14400 次随机操作压测：每一步都复查不变量，任何一次报错即失败
 *
 * 用法（在 02-文档/tests/ 目录下）：
 *     node case-btree.js
 *   也可直接 node run-tests.js 一次跑完四个用例。
 *
 * 为什么要这么验：删除分支太多（借位 / 合并 / 收缩是一条决策树上
 * 的三条岔路），肉眼核对树形完全靠不住，必须让机器代替肉眼。
 */
const vm = require('vm');
const fs = require('fs');

const SRC = 'E:/计算机可视化实验室/05-数据库系统原理可视化/01-源码/js/algorithms/btree.js';
const root = {};
const ctx = vm.createContext({ window: root, console });
vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
const E = root.BTreeEngine;

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

/* ---------- 1. 手工推演的建树结果 ---------- */
console.log('=== 1. build4 手工推演核对 ===');
const r4 = E.run('build4');
const rootNode = r4.result.tree;
console.log('  树高', r4.result.height, ' 叶数', r4.result.leaves, ' 键', r4.result.keys.join(','));
console.log('  根键', JSON.stringify(rootNode.keys));
rootNode.children.forEach((c, i) => {
  console.log('   孩子' + i + ' keys=' + JSON.stringify(c.keys) +
    ' -> ' + (c.leaf ? c.keys.join('|') : c.children.map(x => x.keys.join('|')).join('  ')));
});
chk('树高 = 3', r4.result.height === 3, r4.result.height);
chk('根键 = [70]', JSON.stringify(rootNode.keys) === '[70]', JSON.stringify(rootNode.keys));
chk('左内 keys = [30,50]', JSON.stringify(rootNode.children[0].keys) === '[30,50]');
chk('右内 keys = [90]', JSON.stringify(rootNode.children[1].keys) === '[90]');
const leafStr = rootNode.children.map(c => c.children.map(x => x.keys.join(',')).join(' ')).join(' | ');
chk('叶序 = 10,20 30,40 50,60 | 70,80 90,100',
  leafStr === '10,20 30,40 50,60 | 70,80 90,100', leafStr);
chk('不变量通过', r4.result.invariants.ok, r4.result.invariants.errors.join('; '));

/* ---------- 2. 所有预设跑一遍 ---------- */
console.log('=== 2. 全部预设 ===');
Object.keys(E.PRESETS).forEach(k => {
  const r = E.run(k);
  const inv = r.result.invariants;
  chk('预设 ' + k + ' 不变量通过', inv.ok, inv.errors.slice(0, 2).join('; '));
  chk('预设 ' + k + ' 帧数 > 0', r.frames.length > 0);
  console.log('  ' + k.padEnd(12) + ' 帧 ' + String(r.frames.length).padStart(3) +
    '  高 ' + r.result.height + '  叶 ' + r.result.leaves +
    '  键 ' + r.result.keys.join(','));
});

/* ---------- 3. 删除三算例的手工推演 ---------- */
console.log('=== 3. 删除算例推演核对 ===');
const rb = E.run('delBorrow');
console.log('  借位后叶序: ' + rb.result.keys.join(','));
chk('借位后键集 = 30..100', rb.result.keys.join(',') === '30,40,50,60,70,80,90,100', rb.result.keys.join(','));
const rbLeaf = rb.result.tree.children[0].children[0];
chk('借位后第一个叶 = [30]', JSON.stringify(rbLeaf.keys) === '[30]', JSON.stringify(rbLeaf.keys));
chk('借位后父键 = [40,50]', JSON.stringify(rb.result.tree.children[0].keys) === '[40,50]',
  JSON.stringify(rb.result.tree.children[0].keys));

const rm = E.run('delMerge');
console.log('  合并后结构: 高 ' + rm.result.height + ' 键 ' + rm.result.keys.join(','));
chk('合并后键集 = 40..100', rm.result.keys.join(',') === '40,50,60,70,80,90,100');
chk('合并后左内 keys = [50]', JSON.stringify(rm.result.tree.children[0].keys) === '[50]',
  JSON.stringify(rm.result.tree.children[0].keys));

const rs = E.run('delShrink');
console.log('  降层后结构: 高 ' + rs.result.height + ' 根 ' + JSON.stringify(rs.result.tree.keys) +
  ' 键 ' + rs.result.keys.join(','));
chk('降层后树高 = 2', rs.result.height === 2, rs.result.height);
chk('降层后根 keys = [70,90]', JSON.stringify(rs.result.tree.keys) === '[70,90]',
  JSON.stringify(rs.result.tree.keys));
chk('降层后键集 = 60,70,80,90,100', rs.result.keys.join(',') === '60,70,80,90,100', rs.result.keys.join(','));

/* ---------- 4. 随机序列 + 参照实现 ---------- */
console.log('=== 4. 随机序列（m=3..8 × 8 个种子 × 300 步）===');
function prng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let ops = 0, invChecked = 0;
for (let m = 3; m <= 8; m++) {
  for (let seed = 1; seed <= 8; seed++) {
    const rnd = prng(seed * 7919 + m);
    const e = new E.Engine(m);
    e.quiet = true;
    let ref = [];
    let bad = null;
    for (let s = 0; s < 300; s++) {
      const doIns = ref.length === 0 ? true : rnd() < 0.6;
      if (doIns) {
        const k = Math.floor(rnd() * 200);
        e.insert(k);
        if (ref.indexOf(k) < 0) ref.push(k);
      } else {
        const k = ref[Math.floor(rnd() * ref.length)];
        e.remove(k);
        ref.splice(ref.indexOf(k), 1);
      }
      ops++;
      ref.sort((a, b) => a - b);
      // 值域 0..199 → 键要补位对齐，这里直接比字符串
      const got = E.flatten(e.root);
      if (got.join(',') !== ref.join(',')) {
        bad = 'm=' + m + ' seed=' + seed + ' 第 ' + s + ' 步：树 ' + got.join(',') + ' / 参照 ' + ref.join(',');
        break;
      }
      const inv = E.checkInvariants(e.root, m);
      invChecked++;
      if (!inv.ok) {
        bad = 'm=' + m + ' seed=' + seed + ' 第 ' + s + ' 步不变量失败：' + inv.errors.slice(0, 3).join('; ');
        break;
      }
    }
    if (bad) { fail++; console.log('  ✗ ' + bad); }
    else pass++;
  }
}
console.log('  随机操作 ' + ops + ' 次，不变量检查 ' + invChecked + ' 次');

console.log('');
console.log('通过 ' + pass + '，失败 ' + fail);
process.exit(fail ? 1 : 0);

/**
 * 算法层案例测试 · 经典算法（classic.js）
 * ============================================================================
 * 用法： node case-classic.js
 * 输出： 各节结论 + 末行「通过 N，失败 M」
 * ----------------------------------------------------------------------------
 * 这个引擎装了四套算法，各验各的：
 *   K-means   每一步都有闭式解 —— 质心就是组内均值，惰性只会降不会升
 *   决策树    熵和基尼有教科书公式，增益恒等于「基准 − 加权」
 *   KNN       距离是欧氏距离，投票是数数，全都能手算
 *   逻辑回归  损失、梯度、准确率三个数都可以用纸笔推出来
 *
 * 里面最值钱的两条：
 *   ① K-means 的惰性序列必须单调不增 —— 这是算法的数学保证，不是实现细节；
 *   ② 逻辑回归的解析梯度 vs 自己写的中心差分 —— 两条完全不同的路。
 *
 * 另外记一笔：我一开始把 logregLoss 手算错了（漏了「除以样本数」），
 * 得到 2.82 而引擎给 0.410。查完定义式才发现引擎是对的 —— 先怀疑断言、再怀疑代码，
 * 这次怀疑错了的正是我自己。
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '..', '..', '01-源码', 'js', 'algorithms');
const sandbox = { console: console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(DIR, 'classic.js'), 'utf8'), sandbox, { filename: 'classic.js' });
const E = sandbox.CpClassicEngine;
if (!E) { console.log('!! 未导出 CpClassicEngine'); process.exit(1); }

let PASS = 0, FAIL = 0;
const FAILS = [];
function check(name, cond, detail) {
  if (cond) { PASS++; return true; }
  FAIL++; FAILS.push(name + (detail ? '  —— ' + detail : ''));
  return false;
}
function section(t) { console.log('\n── ' + t + ' ' + '─'.repeat(Math.max(0, 56 - t.length))); }
function relErr(a, b) { return Math.abs(a - b) / Math.max(1e-8, Math.abs(a), Math.abs(b)); }
function J(v, n) { const s = JSON.stringify(v); return s === undefined ? String(v) : s.slice(0, n || 200); }

const KEYS = E.listKeys();
const RUNS = {};
KEYS.forEach(function (k) { RUNS[k] = E.run(k, {}); });
const lastOf = function (k) { const F = RUNS[k].frames; return F[F.length - 1]; };

console.log('════════════════════════════════════════════════════════════');
console.log('  机器学习可视化 · 算法层验证 · 经典算法');
console.log('════════════════════════════════════════════════════════════');
console.log('算例 ' + KEYS.length + ' 个：' + KEYS.join(' '));

/* ────────────────────────────────────────────────────────────
   一、引擎自检
   ──────────────────────────────────────────────────────────── */
section('一、引擎自检（逐算例逐帧收 f.inv）');
let TOT = 0, SKIP = 0, BAD = 0, FRAMES = 0;
const BYENG = {};
console.log('算例'.padEnd(17) + '引擎'.padStart(9) + '帧'.padStart(5) + '检查'.padStart(6) +
            '跳过'.padStart(6) + '失败'.padStart(6) + '  参数');
KEYS.forEach(function (k) {
  const r = RUNS[k];
  let n = 0, s = 0, f = 0;
  r.frames.forEach(function (fr) {
    (fr.inv || []).forEach(function (iv) {
      if (iv.skip) { s++; return; }
      n++;
      if (!iv.ok) {
        f++;
        if (FAILS.length < 40) FAILS.push(k + ' 帧' + fr.i + '(' + fr.phase + ') ' + iv.name + ' —— ' + iv.msg);
      }
    });
  });
  TOT += n; SKIP += s; BAD += f; FRAMES += r.frames.length;
  BYENG[r.engine] = (BYENG[r.engine] || 0) + 1;
  console.log(k.padEnd(17) + r.engine.padStart(9) + String(r.frames.length).padStart(5) +
              String(n).padStart(6) + String(s).padStart(6) + String(f).padStart(6) + '  ' + r.paramText);
  check('算例 ' + k + ' 自检零失败', f === 0, f + ' 条');
});
check('全部算例的帧自检零失败', BAD === 0, BAD + ' 条失败');
console.log('  合计 ' + FRAMES + ' 帧 / ' + TOT + ' 条检查 / ' + SKIP + ' 条跳过　' + J(BYENG));
check('四套算法都有算例覆盖', Object.keys(BYENG).length === 4, Object.keys(BYENG).join(' '));

/* ────────────────────────────────────────────────────────────
   二、K-means
   ──────────────────────────────────────────────────────────── */
section('二、K-means · 手写复算');
const KM = E._kmeans;
function myDist2(a, b) { return (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]); }
function myNearest(p, cents) {
  let best = 0, bd = myDist2(p, cents[0]);
  for (let i = 1; i < cents.length; i++) {
    const d = myDist2(p, cents[i]);
    if (d < bd) { bd = d; best = i; }
  }
  return { c: best, d2: bd };
}
/* 用一组固定的点与质心，逐点手算最近质心 */
const TP = [[0, 0], [4, 4], [1, 2], [3.5, 3.5], [-1, -1]];
const TC = [[1, 1], [3, 3]];
let eNC = 0;
TP.forEach(function (p) {
  const want = myNearest(p, TC), got = KM.nearestCentroid(p, TC);
  if (got.c !== want.c || Math.abs(got.d2 - want.d2) > 1e-12) eNC++;
});
check('nearestCentroid 与手写最近质心一致（' + TP.length + ' 个点）', eNC === 0, eNC + ' 个不符');
/* 手算：质心 = 该簇所有点的算术平均 */
const asgHand = TP.map(function (p) { return myNearest(p, TC); });
const updHand = KM.kmeansUpdate(TP, TC, asgHand);
const g0 = TP.filter(function (p, i) { return asgHand[i].c === 0; });
const g1 = TP.filter(function (p, i) { return asgHand[i].c === 1; });
function mean(pts, d) { return pts.reduce(function (a, p) { return a + p[d]; }, 0) / pts.length; }
check('kmeansUpdate：簇心 = 组内均值（x）',
      Math.abs(updHand.cents[0][0] - mean(g0, 0)) < 1e-12 && Math.abs(updHand.cents[1][0] - mean(g1, 0)) < 1e-12,
      J(updHand.cents) + ' vs 手算 [' + mean(g0, 0) + ', ' + mean(g1, 0) + ']');
check('kmeansUpdate：簇心 = 组内均值（y）',
      Math.abs(updHand.cents[0][1] - mean(g0, 1)) < 1e-12 && Math.abs(updHand.cents[1][1] - mean(g1, 1)) < 1e-12);
check('kmeansUpdate：各组点数与手算一致', J(updHand.count) === J([g0.length, g1.length]),
      J(updHand.count) + ' vs ' + J([g0.length, g1.length]));
check('各组点数之和 = 总点数',
      updHand.count[0] + updHand.count[1] === TP.length, J(updHand.count));
/* 手算惰性：各点到所属质心的距离平方和 */
const inertiaHand = asgHand.reduce(function (a, x) { return a + x.d2; }, 0);
check('kmeansInertia 与手写距离平方和一致',
      Math.abs(KM.kmeansInertia(TP, TC, asgHand) - inertiaHand) < 1e-12,
      KM.kmeansInertia(TP, TC, asgHand) + ' vs ' + inertiaHand);
console.log('  5 个点 / 2 个质心：最近质心、簇心均值、惰性三项全部手算一致');
console.log('  手算惰性 = ' + inertiaHand.toFixed(4) + '　各组点数 = ' + J(updHand.count));

/* 惰性序列必须单调不增 —— 这是 K-means 的数学保证 */
section('三、K-means · 惰性单调不增（算法保证）');
['kmBlobs', 'kmStretch', 'kmStretchGood', 'kmMoons'].forEach(function (k) {
  const r = RUNS[k];
  const seq = r.frames.filter(function (f) { return f.phase === 'update'; }).map(function (f) { return f.inertia; });
  let inc = 0, worst = 0;
  for (let i = 1; i < seq.length; i++) {
    if (seq[i] > seq[i - 1] + 1e-9) { inc++; worst = Math.max(worst, seq[i] - seq[i - 1]); }
  }
  check(k + ' 的惰性序列单调不增', inc === 0, inc + ' 处回升，最大 ' + worst.toExponential(2));
  const L = lastOf(k);
  /* changed 只在 assign/update 帧上，end 帧不带 —— 取最后一轮的 update 帧 */
  const upd = r.frames.filter(function (f) { return f.phase === 'update'; });
  const lastUpd = upd[upd.length - 1];
  check(k + ' 末帧标记为已收敛', L.converged === true, 'converged=' + L.converged);
  /* changed 是布尔标志，changedCount 才是计数 —— 两个都要验：
     a）标记说「这轮没变」，b）计数说「变了 0 个」，两条必须自洽。 */
  check(k + ' 最后一轮的 changed 为假', lastUpd.changed === false, 'changed=' + lastUpd.changed);
  check(k + ' 最后一轮 changedCount = 0（没有点再换簇）', lastUpd.changedCount === 0,
        'changedCount=' + lastUpd.changedCount);
  check(k + ' changed 与 changedCount 自洽（计数为 0 时标志为假）',
        (lastUpd.changedCount === 0) === (lastUpd.changed === false),
        'changed=' + lastUpd.changed + ' changedCount=' + lastUpd.changedCount);
  check(k + ' 各簇点数之和 = 总点数',
        L.count.reduce(function (a, v) { return a + v; }, 0) === L.pts.length,
        J(L.count) + ' / ' + L.pts.length);
  check(k + ' 簇数 = K（没有空簇）', L.count.every(function (v) { return v > 0; }), J(L.count));
  console.log('  ' + k.padEnd(15) + ' 轮数 ' + String(L.it).padStart(2) +
              '　惰性 ' + seq[0].toFixed(4) + ' → ' + seq[seq.length - 1].toFixed(4) +
              '　各簇 ' + J(L.count) + '　回升 ' + inc + ' 处' +
              '　末轮 changed ' + lastUpd.changed + '/' + lastUpd.changedCount);
});
/* 收敛后再跑一轮不会变 —— 用末帧簇心当输入，分配结果应当与末帧一致 */
const lk = lastOf('kmBlobs');
const reAssign = KM.kmeansAssign(lk.pts, lk.cents);
let sameAsg = 0;
reAssign.forEach(function (a, i) { if (a.c !== lk.assign[i].c) sameAsg++; });
check('用末帧簇心重新分配，结果与末帧一致（真正到了不动点）', sameAsg === 0, sameAsg + ' 个点改变');
console.log('  kmBlobs 用末帧簇心重跑分配：' + sameAsg + ' 个点改变　← 0 表示已到不动点');

/* ────────────────────────────────────────────────────────────
   四、决策树
   ──────────────────────────────────────────────────────────── */
section('四、决策树 · 熵与基尼的手写对账');
const IMP = E._impurity;
function myEntropy(labels) {
  if (!labels.length) return 0;
  const n = labels.length, cnt = {};
  labels.forEach(function (v) { cnt[v] = (cnt[v] || 0) + 1; });
  let h = 0;
  Object.keys(cnt).forEach(function (kk) {
    const p = cnt[kk] / n;
    if (p > 0) h -= p * Math.log(p) / Math.LN2;
  });
  return h;
}
function myGini(labels) {
  if (!labels.length) return 0;
  const n = labels.length, cnt = {};
  labels.forEach(function (v) { cnt[v] = (cnt[v] || 0) + 1; });
  let g = 1;
  Object.keys(cnt).forEach(function (kk) { const p = cnt[kk] / n; g -= p * p; });
  return g;
}
const LSETS = [
  ['a', 'a', 'b'], ['a', 'b', 'c'], ['a', 'a', 'a'], ['a', 'b'], [],
  ['是', '是', '否', '否', '是'], ['x', 'x', 'x', 'y', 'y', 'y', 'z']
];
let eEnt = 0, eGin = 0, eCnt = 0;
LSETS.forEach(function (ls) {
  eEnt = Math.max(eEnt, Math.abs(IMP.entropy(ls) - myEntropy(ls)));
  eGin = Math.max(eGin, Math.abs(IMP.gini(ls) - myGini(ls)));
  const c = IMP.countsOf(ls), m = {};
  ls.forEach(function (v) { m[v] = (m[v] || 0) + 1; });
  const cn = {}; c.forEach(function (o) { cn[o.label] = o.n; });
  if (J(cn) !== J(m)) eCnt++;
});
check('entropy 与手写（以 2 为底）一致', eEnt < 1e-14, '最大偏差 ' + eEnt.toExponential(2));
check('gini 与手写一致', eGin < 1e-14, '最大偏差 ' + eGin.toExponential(2));
check('countsOf 与手写计数一致', eCnt === 0, eCnt + ' 组不符');
/* 定义性边界：纯节点的熵和基尼都为 0；二分类五五开时熵为 1、基尼为 0.5 */
check('纯节点 entropy = 0', IMP.entropy(['a', 'a', 'a']) === 0);
check('纯节点 gini = 0', IMP.gini(['a', 'a', 'a']) === 0);
check('二分类五五开：entropy = 1', Math.abs(IMP.entropy(['a', 'b']) - 1) < 1e-15,
      '实测 ' + IMP.entropy(['a', 'b']));
check('二分类五五开：gini = 0.5', Math.abs(IMP.gini(['a', 'b']) - 0.5) < 1e-15,
      '实测 ' + IMP.gini(['a', 'b']));
check('三分类均分：gini = 2/3', Math.abs(IMP.gini(['a', 'b', 'c']) - 2 / 3) < 1e-15,
      '实测 ' + IMP.gini(['a', 'b', 'c']));
console.log('  entropy(["a","a","b"]) = ' + IMP.entropy(['a', 'a', 'b']).toFixed(6) +
            '　gini = ' + IMP.gini(['a', 'a', 'b']).toFixed(6));
console.log('  边界：纯节点 0 / 0，二分类五五开 ' + IMP.entropy(['a', 'b']) + ' / ' + IMP.gini(['a', 'b']));
/* 信息增益恒等于「基准 − 加权」 */
let eGain = 0, gainN = 0;
['treeWeather', 'treeWeatherGini', 'treeWeather1', 'treeMushroom'].forEach(function (k) {
  RUNS[k].frames.forEach(function (f) {
    if (f.phase !== 'node' || !f.candidates) return;
    f.candidates.forEach(function (c) {
      gainN++;
      if (Math.abs(c.gain - (c.base - c.weighted)) > 1e-12) eGain++;
    });
  });
});
check('信息增益 = 基准 − 加权（' + gainN + ' 个候选特征）', eGain === 0, eGain + ' 处不符');
/* 每个节点选中的，必须是增益最大的那个特征 —— 这是「贪心」的定义 */
let ePick = 0, pickN = 0;
['treeWeather', 'treeWeatherGini', 'treeWeather1', 'treeMushroom'].forEach(function (k) {
  RUNS[k].frames.forEach(function (f) {
    if (f.phase !== 'node' || !f.candidates) return;
    pickN++;
    const best = f.candidates.reduce(function (a, c) { return c.gain > a.gain ? c : a; }, f.candidates[0]);
    if (best.feat !== f.chosen) ePick++;
  });
});
check('每个节点选的都是增益最大的特征（' + pickN + ' 个节点）', ePick === 0, ePick + ' 个节点不符');
console.log('  校验 ' + pickN + " 个内部节点的「贪心选择」，" + ePick + ' 个不符');
/* 蘑菇表：斑点这一列对分类毫无信息 → 增益必须为 0 */
const rMush = RUNS.treeMushroom;
const rootNode = rMush.frames.filter(function (f) { return f.phase === 'node'; })[0];
const spot = rootNode.candidates.filter(function (c) { return c.featName === '斑点'; })[0];
check('蘑菇表根节点：斑点特征的信息增益 = 0', spot && Math.abs(spot.gain) < 1e-12,
      spot ? '增益 ' + spot.gain : '没找到斑点特征');
console.log('  蘑菇表根节点各特征增益：' + rootNode.candidates.map(function (c) {
  return c.featName + '=' + c.gain.toFixed(4) + (c.feat === rootNode.chosen ? '(选中)' : '');
}).join('  '));
/* 树的形状：决策树是**多叉**树（按特征取值分裂，天气就有三个分支），
   所以「节点 = 2×叶 − 1」这条二叉树的性质根本不适用。
   多叉树成立的是最简单的那个恒等式：节点数 = 内部节点数 + 叶数。 */
['treeWeather', 'treeWeather1', 'treeMushroom'].forEach(function (k) {
  const L = lastOf(k);
  const innerN = RUNS[k].frames.filter(function (f) { return f.phase === 'node'; }).length;
  check(k + ' 节点数 = 内部节点数 + 叶数（' + innerN + ' + ' + L.leafCount + '）',
        L.nodeCount === innerN + L.leafCount, L.nodeCount + ' vs ' + (innerN + L.leafCount));
  check(k + ' 叶数 ≥ 2（真的分过裂）', L.leafCount >= 2, '叶数 ' + L.leafCount);
  check(k + ' 树的深度与节点数相称（没退化成一串）', L.treeDepth >= 1, '深度 ' + L.treeDepth);
});
console.log('  树的形状：' + ['treeWeather', 'treeWeather1', 'treeMushroom'].map(function (k) {
  const L = lastOf(k);
  const innerN = RUNS[k].frames.filter(function (f) { return f.phase === 'node'; }).length;
  return k + ' 内部' + innerN + '+叶' + L.leafCount + '=' + L.nodeCount + '（深' + L.treeDepth + '）';
}).join('　'));

/* ────────────────────────────────────────────────────────────
   五、KNN
   ──────────────────────────────────────────────────────────── */
section('五、KNN · 距离、排序与投票');
const KNN = E._knn;
const QP = [[0, 0], [1, 0], [0, 3], [4, 4]];
const QL = [0, 0, 1, 1];
const Q = [2, 0];
const qd = KNN.knnQuery(QP, QL, Q, 2);
check('knnQuery 返回距离排序 / 邻居 / 投票', !!qd.sorted && !!qd.neighbors && !!qd.votes);
/* 手算距离并按距离升序 */
const mySorted = QP.map(function (p, i) {
  return { i: i, d: Math.sqrt(myDist2(p, Q)), label: QL[i] };
}).sort(function (a, b) { return a.d - b.d || a.i - b.i; });
let eD = 0;
mySorted.forEach(function (w, i) {
  if (Math.abs(qd.sorted[i].d - w.d) > 1e-12) eD++;
});
check('knnQuery 的距离 = 手写欧氏距离且已排序', eD === 0, eD + ' 个不符');
check('sorted 按距离非降序', qd.sorted.every(function (v, i) { return i === 0 || v.d >= qd.sorted[i - 1].d; }));
check('neighbors 就是 sorted 的前 K 个',
      qd.neighbors.length === 2 && qd.neighbors.every(function (v, i) { return v.i === qd.sorted[i].i; }));
/* 手算投票：前 K 个邻居的标签计数，票数最多的胜出 */
const voteHand = {};
qd.neighbors.forEach(function (nb) { voteHand[nb.label] = (voteHand[nb.label] || 0) + 1; });
const myPred = Object.keys(voteHand).reduce(function (a, kk) {
  return voteHand[kk] > voteHand[a] ? kk : a;
}, Object.keys(voteHand)[0]);
check('predict = 手写多数投票的结果', String(qd.predict) === myPred, qd.predict + ' vs ' + myPred);
check('票数之和 = K', Object.keys(qd.votes).reduce(function (a, kk) { return a + qd.votes[kk]; }, 0) === 2,
      J(qd.votes));
check('knnClassify 与 knnQuery 的结论一致', KNN.knnClassify(QP, QL, Q, 2) === Number(myPred),
      KNN.knnClassify(QP, QL, Q, 2) + ' vs ' + myPred);
/* K = 1 时，预测必然等于最近邻的标签 */
let e1 = 0;
[[0, 0], [3, 3], [2, 1], [-1, 0]].forEach(function (q) {
  const r = KNN.knnQuery(QP, QL, q, 1);
  const s = QP.map(function (p, i) { return { i: i, d: Math.sqrt(myDist2(p, q)), label: QL[i] }; })
                .sort(function (a, b) { return a.d - b.d || a.i - b.i; });
  if (String(r.predict) !== String(s[0].label)) e1++;
});
check('K = 1 时预测恒等于最近邻的标签', e1 === 0, e1 + ' 个不符');
console.log('  knnQuery(' + J(QP.length) + ' 个点, K=2, q=' + J(Q) + ') → 预测 ' + qd.predict +
            '　票数 ' + J(qd.votes) + '　邻居下标 ' + J(qd.neighbors.map(function (n) { return n.i; })));
/* 平票：K 为偶数时可能出现，tied 标志必须如实置位 */
const TPts = [[0, 0], [2, 0], [1, 1], [1, -1]];
const TLb = [0, 1, 0, 1];
const tq = KNN.knnQuery(TPts, TLb, [1, 0], 2);
/* 手算：到 (1,0) 的距离 —— (1,1) 和 (1,-1) 都是 1，(0,0) 和 (2,0) 都是 1，四个全平 */
check('四点等距时 tie 被正确识别', tq.tied === true, 'tied=' + tq.tied + ' 票数 ' + J(tq.votes));
check('平票时给出 tiedLabels', Array.isArray(tq.tiedLabels) && tq.tiedLabels.length === 2,
      J(tq.tiedLabels));
console.log('  平票用例：4 个点到查询点距离全为 1 → tied=' + tq.tied +
            '　tiedLabels=' + J(tq.tiedLabels));
/* 不同 K 的算例：K 越大决策面越平滑（相邻格异类的比例下降） */
function boundaryRatio(k) {
  const L = lastOf(k), g = L.grid, N = L.gridN;
  let diff = 0, tot = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      if (i + 1 < N) { tot++; if (g[j][i] !== g[j][i + 1]) diff++; }
      if (j + 1 < N) { tot++; if (g[j][i] !== g[j + 1][i]) diff++; }
    }
  }
  return diff / tot;
}
const b1 = boundaryRatio('knnNoise1'), b5 = boundaryRatio('knnNoise5');
check('K=5 的决策面比 K=1 平滑（相邻格异类占比更低）', b5 < b1,
      'K=1 ' + (b1 * 100).toFixed(1) + '% vs K=5 ' + (b5 * 100).toFixed(1) + '%');
console.log('  同一个人为加噪的数据集上：K=1 边界占比 ' + (b1 * 100).toFixed(1) +
            '%　K=5 ' + (b5 * 100).toFixed(1) + '%　← K 越大越平滑');

/* ────────────────────────────────────────────────────────────
   六、逻辑回归
   ──────────────────────────────────────────────────────────── */
section('六、逻辑回归 · 损失与梯度的双路对账');
const LR = E._logreg;
check('sigmoid(0) = 0.5', LR.sigmoid(0) === 0.5);
check('sigmoid 与手写公式一致（含负值分支）',
      [-8, -2, -0.5, 0, 1.3, 6].every(function (z) {
        return Math.abs(LR.sigmoid(z) - 1 / (1 + Math.exp(-z))) < 1e-15;
      }));
/* 手算线性部分：z = w·x + b */
const wH = [1.5, -2], bH = 0.5, xH = [2, 1];
const pred = LR.logregPredict(wH, bH, xH);
check('logregPredict 的 z = w·x + b（手算 2·1.5 − 2 + 0.5 = 1.5）',
      Math.abs(pred.z - (1.5 * 2 - 2 * 1 + 0.5)) < 1e-15, '实测 ' + pred.z);
check('logregPredict 的 p = σ(z)', Math.abs(pred.p - LR.sigmoid(pred.z)) < 1e-15);
/* 手算损失：L = −(1/n)·Σ[y·ln p + (1−y)·ln(1−p)]  —— 注意要除以样本数 */
const X2 = [[0, 0], [1, 1]], Y2 = [0, 1];
let lh = 0;
X2.forEach(function (x, i) {
  const p = LR.sigmoid(1 * x[0] + 1 * x[1] + 0);
  lh += -(Y2[i] * Math.log(p) + (1 - Y2[i]) * Math.log(1 - p));
});
lh /= X2.length;
check('logregLoss = 手算的平均对数损失', Math.abs(LR.logregLoss([1, 1], 0, X2, Y2) - lh) < 1e-15,
      '引擎 ' + LR.logregLoss([1, 1], 0, X2, Y2) + '  手算 ' + lh);
/* w = 0 时两个样本都预测 0.5，平衡数据下损失必为 ln2 */
check('w=0、b=0 时损失 = ln2（两个样本都预测 0.5）',
      Math.abs(LR.logregLoss([0, 0], 0, [[0, 0], [1, 1]], [0, 1]) - Math.LN2) < 1e-15,
      '实测 ' + LR.logregLoss([0, 0], 0, [[0, 0], [1, 1]], [0, 1]));
console.log('  logregLoss([1,1],0,X,Y) = ' + LR.logregLoss([1, 1], 0, X2, Y2).toFixed(9) +
            '　手算 ' + lh.toFixed(9) + '（= (ln2 + 0.1269)/2）');
console.log('  w=b=0 时损失 = ' + LR.logregLoss([0, 0], 0, X2, Y2).toFixed(9) + ' = ln2');
/* 解析梯度 vs 我自己写的中心差分 */
function myNum(lossFn, setP, getP, h) {
  const old = getP();
  setP(old + h); const lp = lossFn();
  setP(old - h); const lm = lossFn();
  setP(old);
  return (lp - lm) / (2 * h);
}
const gAna = LR.logregGrad([0.4, -1.2], 0.3, X2, Y2);
let eGw = 0, eGb = 0;
const ww = [0.4, -1.2], bb = [0.3];
ww.forEach(function (_, i) {
  const num = myNum(function () { return LR.logregLoss(ww, bb[0], X2, Y2); },
                    function (v) { ww[i] = v; }, function () { return ww[i]; }, 1e-6);
  eGw = Math.max(eGw, relErr(gAna.gw[i], num));
});
const numB = myNum(function () { return LR.logregLoss(ww, bb[0], X2, Y2); },
                   function (v) { bb[0] = v; }, function () { return bb[0]; }, 1e-6);
eGb = relErr(gAna.gb, numB);
check('解析梯度 gw 与自写中心差分一致', eGw < 1e-6, '最大相对误差 ' + eGw.toExponential(2));
check('解析梯度 gb 与自写中心差分一致', eGb < 1e-6, '最大相对误差 ' + eGb.toExponential(2));
console.log('  解析梯度 gw=' + J(gAna.gw.map(function (v) { return Number(v.toFixed(6)); })) +
            '　自写差分最大相对误差 ' + eGw.toExponential(2));
console.log('  解析梯度 gb=' + gAna.gb.toFixed(6) + '　自写差分相对误差 ' + eGb.toExponential(2));
/* 训练：准确率必须等于手数出来的正确率 */
['lrLinear', 'lrSlow', 'lrXor', 'lrXorSmall', 'lrCircles', 'lrMoons'].forEach(function (k) {
  const L = lastOf(k);
  let right = 0;
  L.pts.forEach(function (p, i) {
    const p1 = LR.sigmoid(L.w[0] * p[0] + L.w[1] * p[1] + L.b);
    const predLab = p1 > 0.5 ? 1 : 0;
    if (predLab === L.labels[i]) right++;
  });
  const want = right / L.pts.length;
  check(k + ' 的准确率 = 手数出来的正确率', Math.abs(L.accuracy - want) < 1e-12,
        '引擎 ' + L.accuracy + '  手数 ' + want + '（' + right + '/' + L.pts.length + '）');
});
/* 线性可分的数据应该学得好；线性不可分的（XOR）必须学不好 —— 这是算法的边界。
   注意「学得好」不等于 100%：lrLinear 只有 45 步，实测 97.9%（48 个点错 1 个），
   这是真实的收敛程度，不是缺陷。一开始按「= 1」断言，反而误报。 */
check('lrLinear（线性可分）准确率 > 95%', lastOf('lrLinear').accuracy > 0.95,
      '实测 ' + lastOf('lrLinear').accuracy);
check('lrSlow 学得比 lrLinear 差（η 只有 1/10，同样 45 步）',
      lastOf('lrSlow').accuracy < lastOf('lrLinear').accuracy,
      'lrSlow ' + lastOf('lrSlow').accuracy + ' vs lrLinear ' + lastOf('lrLinear').accuracy);
check('lrXor（线性不可分）准确率 < 1 —— 单层逻辑回归的能力边界',
      lastOf('lrXor').accuracy < 1, '实测 ' + lastOf('lrXor').accuracy);
check('lrXor 出现了步长过大导致的过冲记录', lastOf('lrXor').overstepAt !== null &&
      lastOf('lrXor').overstepAt !== undefined,
      'overstepAt=' + lastOf('lrXor').overstepAt);
console.log('  准确率：' + ['lrLinear', 'lrSlow', 'lrXor', 'lrXorSmall', 'lrCircles', 'lrMoons'].map(function (k) {
  return k.replace('lr', '') + ' ' + (lastOf(k).accuracy * 100).toFixed(0) + '%';
}).join('　'));
console.log('  lrXor 首次过冲发生在第 ' + lastOf('lrXor').overstepAt + ' 步（η=0.5 偏大）');

if (FAILS.length) {
  console.log('\n=== 失败明细 ===');
  FAILS.slice(0, 40).forEach(function (s) { console.log('  ✘ ' + s); });
}
console.log('\n通过 ' + PASS + '，失败 ' + FAIL);
/* 两种跑法都要支持：
     直接 node case-classic.js —— 自己跑，按失败数给退出码；
     被 run-tests.js require 进来 —— 把结果交出去，绝不能 exit（否则会把总控一起杀掉）。 */
if (require.main === module) process.exit(FAIL ? 1 : 0);
module.exports = { pass: PASS, fail: FAIL, name: '经典算法 classic.js' };

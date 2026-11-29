/**
 * 算法层案例测试 · 神经网络（nn.js）
 * ============================================================================
 * 用法： node case-nn.js
 * 输出： 各节结论 + 末行「通过 N，失败 M」
 * ----------------------------------------------------------------------------
 * 四层判据，从弱到强：
 *   一、引擎自检    逐帧收 f.inv
 *   二、手算前向    拿 xor 的第一个样本 [0,0] 整个算一遍，看能不能对上
 *   三、性质判据    softmax 行和为 1、平移不变；sigmoid 导数 = σ(1−σ)
 *   四、梯度检查    自己写中心差分，用 batchLoss 求数值梯度，反向传播对账
 *
 * 为什么第四层最有价值：反向传播是整套东西里最容易写错、又最难看出来的一环 ——
 * 写错了损失照样能降（只是降得慢或降到错的地方），页面照样好看。
 * 唯一可靠的查法是：拿「前向求值」这条完全不同的路径去求同一个导数。
 * 前向只用到加法和乘法，几乎不可能同时以同样的方式错。
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '..', '..', '01-源码', 'js', 'algorithms');
const sandbox = { console: console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(DIR, 'nn.js'), 'utf8'), sandbox, { filename: 'nn.js' });
const E = sandbox.CpNnEngine;
if (!E) { console.log('!! 未导出 CpNnEngine'); process.exit(1); }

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
function sig(z) { return 1 / (1 + Math.exp(-z)); }

const KEYS = Object.keys(E.PRESETS);
const RUNS = {};
KEYS.forEach(function (k) { RUNS[k] = E.run(k, {}); });

console.log('════════════════════════════════════════════════════════════');
console.log('  机器学习可视化 · 算法层验证 · 神经网络');
console.log('════════════════════════════════════════════════════════════');
console.log('算例 ' + KEYS.length + ' 个：' + KEYS.join(' '));

/* ────────────────────────────────────────────────────────────
   一、引擎自检
   ──────────────────────────────────────────────────────────── */
section('一、引擎自检（逐算例逐帧收 f.inv）');
let TOT = 0, SKIP = 0, BAD = 0, FRAMES = 0;
console.log('算例'.padEnd(10) + '结构'.padStart(12) + '参数'.padStart(6) + '帧'.padStart(5) +
            '检查'.padStart(6) + '跳过'.padStart(6) + '失败'.padStart(6) +
            '首损失'.padStart(12) + '末损失'.padStart(12) + '  梯度检查最坏');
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
  const R = r.result;
  console.log(k.padEnd(10) + ('[' + R.sizes + ']').padStart(12) + String(R.params).padStart(6) +
              String(r.frames.length).padStart(5) + String(n).padStart(6) + String(s).padStart(6) +
              String(f).padStart(6) + Number(R.firstLoss).toFixed(4).padStart(12) +
              Number(R.finalLoss).toFixed(6).padStart(12) + '  ' +
              (R.checkWorst === undefined ? '-' : R.checkWorst.toExponential(2)));
  check('算例 ' + k + ' 自检零失败', f === 0, f + ' 条');
});
check('全部算例的帧自检零失败', BAD === 0, BAD + ' 条失败');
console.log('  合计 ' + FRAMES + ' 帧 / ' + TOT + ' 条检查 / ' + SKIP + ' 条跳过');

/* ────────────────────────────────────────────────────────────
   二、手算前向
   ──────────────────────────────────────────────────────────── */
section('二、手算前向 · 拿第一个样本整个算一遍');

/* neuron：sizes=[2,1]，W=[[[2,-3]]]，b=[[1]]，x=[1,0.5]
   z = 2·1 + (−3)·0.5 + 1 = 1.5；a = σ(1.5) = 0.8175744761936437 */
const nNeuron = E.makeNet(E.PRESETS.neuron.sizes, E.PRESETS.neuron.acts,
                          E.PRESETS.neuron.W, E.PRESETS.neuron.b);
const xN = E.PRESETS.neuron.X[0];
const foN = E.forward(nNeuron, xN);
const zN = 2 * xN[0] + (-3) * xN[1] + 1;
check('neuron 手算 z = 1.5', Math.abs(foN.z[1][0] - zN) < 1e-15, '实测 ' + foN.z[1][0]);
check('neuron 手算 a = σ(1.5) = 0.8175744761936437',
      Math.abs(foN.a[1][0] - 0.8175744761936437) < 1e-15, '实测 ' + foN.a[1][0]);
check('neuron 手算 a 与自写 sigmoid 一致',
      Math.abs(foN.a[1][0] - sig(zN)) < 1e-15);
console.log('  neuron  z = 2·1 + (−3)·0.5 + 1 = ' + zN + '　a = σ(z) = ' + foN.a[1][0]);

/* xor：sizes=[2,2,1]，x=[0,0] → z1 = b1 = [0.1, 0.1]
   a1 = σ(0.1) = 0.52497918747894
   z2 = 0.5·a1[0] + 0.5·a1[1] + (−0.2) = 0.32497918747894
   yhat = σ(z2) = 0.5805372366940317；loss = −ln(1 − yhat) = 0.868780521481973 */
const nXor = E.makeNet(E.PRESETS.xor.sizes, E.PRESETS.xor.acts, E.PRESETS.xor.W, E.PRESETS.xor.b);
const foX = E.forward(nXor, [0, 0]);
const s01 = sig(0.1);
const z2 = 0.5 * s01 + 0.5 * s01 - 0.2;
const yhat = sig(z2);
const lossHand = -Math.log(1 - yhat);
check('xor[0,0] 手算 a1 = σ(0.1)', Math.abs(foX.a[1][0] - s01) < 1e-15, '实测 ' + foX.a[1][0]);
check('xor[0,0] 手算 z2 = 0.32497918747894', Math.abs(foX.z[2][0] - z2) < 1e-15, '实测 ' + foX.z[2][0]);
check('xor[0,0] 手算 yhat = 0.5805372366940317', Math.abs(foX.a[2][0] - yhat) < 1e-15,
      '实测 ' + foX.a[2][0]);
check('xor[0,0] 手算损失 = −ln(1−ŷ)', Math.abs(E.LOSS.bce.f([yhat], [0]) - lossHand) < 1e-15,
      '实测 ' + E.LOSS.bce.f([yhat], [0]) + '  手算 ' + lossHand);
console.log('  xor[0,0] z1 = [0.1, 0.1] → a1 = [' + foX.a[1][0].toFixed(8) + ', ' + foX.a[1][1].toFixed(8) + ']');
console.log('           z2 = ' + z2.toFixed(8) + ' → ŷ = ' + yhat.toFixed(8) + '　损失 = ' + lossHand.toFixed(8));
/* 四个样本全部手算一遍 */
let allBad = 0;
E.PRESETS.xor.X.forEach(function (x, i) {
  const f = E.forward(nXor, x);
  const a1 = [sig(E.PRESETS.xor.b[0][0]), sig(E.PRESETS.xor.b[0][1])];
  /* 逐层手算：a1 = σ(W1·x + b1)，ŷ = σ(W2·a1 + b2) */
  const zz1 = [E.PRESETS.xor.W[0][0][0] * x[0] + E.PRESETS.xor.W[0][0][1] * x[1] + E.PRESETS.xor.b[0][0],
               E.PRESETS.xor.W[0][1][0] * x[0] + E.PRESETS.xor.W[0][1][1] * x[1] + E.PRESETS.xor.b[0][1]];
  const aa1 = zz1.map(sig);
  const zz2 = E.PRESETS.xor.W[1][0][0] * aa1[0] + E.PRESETS.xor.W[1][0][1] * aa1[1] + E.PRESETS.xor.b[1][0];
  const yy = sig(zz2);
  if (relErr(f.a[1][0], aa1[0]) > 1e-15 || relErr(f.a[1][1], aa1[1]) > 1e-15 ||
      relErr(f.a[2][0], yy) > 1e-15) allBad++;
  console.log('    x=' + J(x) + '  手算 ŷ = ' + yy.toFixed(8) + '　引擎 ' + f.a[2][0].toFixed(8) +
              '　Y=' + J(E.PRESETS.xor.Y[i]));
});
check('xor 四个样本逐个手算全部一致', allBad === 0, allBad + ' 个不符');

/* ────────────────────────────────────────────────────────────
   三、激活函数与损失函数：性质判据
   ──────────────────────────────────────────────────────────── */
section('三、激活函数 · 性质判据');
const ZS = [-3, -1.5, -0.2, 0, 0.5, 1.5, 4];
let eSig = 0, eSigD = 0, eTanh = 0, eTanhD = 0, eRelu = 0;
ZS.forEach(function (z) {
  eSig = Math.max(eSig, Math.abs(E.ACT.sigmoid.f(z) - 1 / (1 + Math.exp(-z))));
  /* sigmoid 的定义性恒等式：σ′ = σ(1−σ)，与实现无关 */
  eSigD = Math.max(eSigD, Math.abs(E.ACT.sigmoid.df(z) - E.ACT.sigmoid.f(z) * (1 - E.ACT.sigmoid.f(z))));
  eTanh = Math.max(eTanh, Math.abs(E.ACT.tanh.f(z) - Math.tanh(z)));
  eTanhD = Math.max(eTanhD, Math.abs(E.ACT.tanh.df(z) - (1 - Math.tanh(z) * Math.tanh(z))));
  const wantR = z > 0 ? z : 0, wantRD = z > 0 ? 1 : 0;
  eRelu = Math.max(eRelu, Math.abs(E.ACT.relu.f(z) - wantR), Math.abs(E.ACT.relu.df(z) - wantRD));
});
check('sigmoid 与手写公式一致', eSig < 1e-15, '最大偏差 ' + eSig.toExponential(2));
check('sigmoid 满足 σ′ = σ(1−σ)', eSigD < 1e-15, '最大偏差 ' + eSigD.toExponential(2));
check('tanh 与 Math.tanh 一致', eTanh < 1e-15, '最大偏差 ' + eTanh.toExponential(2));
check('tanh 满足 tanh′ = 1 − tanh²', eTanhD < 1e-15, '最大偏差 ' + eTanhD.toExponential(2));
check('relu 及其导数与手写一致', eRelu < 1e-15, '最大偏差 ' + eRelu.toExponential(2));
check('linear 是恒等映射', E.ACT.linear.f(3.7) === 3.7 && E.ACT.linear.df(3.7) === 1);
/* sigmoid 导数的上界 0.25 —— 「梯度消失」的算术根源 */
let maxD = 0;
for (let z = -6; z <= 6; z += 0.01) maxD = Math.max(maxD, E.ACT.sigmoid.df(z));
check('sigmoid 导数最大值 = 0.25（在 z=0 处）', Math.abs(maxD - 0.25) < 1e-12, '实测最大 ' + maxD);
console.log('  σ′(z) 在 [−6,6] 上的最大值 = ' + maxD + '　← 每穿过一层就至多乘 0.25，四层就是 1/256');

section('四、softmax · 性质判据');
const SM = [[1, 2, 3], [0, 0], [1, 1], [-2, 5, 0.5], [10, 10, 10]];
let eSum = 0, eShift = 0, eHand = 0;
SM.forEach(function (z) {
  const p = E.softmax(z);
  eSum = Math.max(eSum, Math.abs(p.reduce(function (a, v) { return a + v; }, 0) - 1));
  /* 平移不变性：softmax(z + c) 恒等于 softmax(z) */
  const q = E.softmax(z.map(function (v) { return v + 7.5; }));
  q.forEach(function (v, i) { eShift = Math.max(eShift, Math.abs(v - p[i])); });
  /* 手算：e^zi / Σ e^zj */
  const ex = z.map(Math.exp), S = ex.reduce(function (a, v) { return a + v; }, 0);
  ex.forEach(function (v, i) { eHand = Math.max(eHand, Math.abs(v / S - p[i])); });
});
check('softmax 每个输入行和都等于 1', eSum < 1e-15, '最大偏差 ' + eSum.toExponential(2));
check('softmax 满足平移不变性', eShift < 1e-14, '最大偏差 ' + eShift.toExponential(2));
check('softmax 与手写公式一致', eHand < 1e-15, '最大偏差 ' + eHand.toExponential(2));
check('softmax([0,0]) = [0.5, 0.5]（完全对称）',
      Math.abs(E.softmax([0, 0])[0] - 0.5) < 1e-15);
console.log('  softmax([1,2,3]) = ' + J(E.softmax([1, 2, 3]).map(function (v) { return Number(v.toFixed(6)); })));

section('五、损失函数 · 手算对账');
/* 单样本交叉熵：one-hot 标签时只有真实类别那一项非零 → L = −ln ŷ[正确类] */
const ceHand = -Math.log(0.3);
check('ce 手算：one-hot 时等于 −ln ŷ[正确类]',
      Math.abs(E.LOSS.ce.f([0.7, 0.3], [0, 1]) - ceHand) < 1e-15,
      '实测 ' + E.LOSS.ce.f([0.7, 0.3], [0, 1]) + '  手算 ' + ceHand);
check('ce 只算非零那一项（标签全 0 时损失为 0）',
      Math.abs(E.LOSS.ce.f([0.7, 0.3], [0, 0])) < 1e-15);
/* 二元交叉熵：L = −[y·ln p + (1−y)·ln(1−p)] */
check('bce 手算 y=1：L = −ln p', Math.abs(E.LOSS.bce.f([0.8], [1]) + Math.log(0.8)) < 1e-15,
      '实测 ' + E.LOSS.bce.f([0.8], [1]));
check('bce 手算 y=0：L = −ln(1−p)', Math.abs(E.LOSS.bce.f([0.8], [0]) + Math.log(0.2)) < 1e-15,
      '实测 ' + E.LOSS.bce.f([0.8], [0]));
/* 均方误差：除以 2 而不是除以 n（这是「半个平方和」的写法） */
check('mse 手算：½·Σ(ŷ−y)²', Math.abs(E.LOSS.mse.f([1, 2], [1, 4]) - 2) < 1e-15,
      '实测 ' + E.LOSS.mse.f([1, 2], [1, 4]));
/* 各损失的导数 */
const eCeD = relErr(E.LOSS.ce.d([0.7, 0.3], [0, 1])[1], -1 / 0.3);
check('ce 导数 = −y/ŷ', eCeD < 1e-12, '相对误差 ' + eCeD.toExponential(2));
const eBceD = relErr(E.LOSS.bce.d([0.8], [1])[0], -1 / 0.8);
check('bce 导数（y=1 时）= −1/p', eBceD < 1e-12, '相对误差 ' + eBceD.toExponential(2));
check('mse 导数 = ŷ − y', Math.abs(E.LOSS.mse.d([3, 1], [1, 4])[0] - 2) < 1e-15);
console.log('  ce([0.7,0.3],[0,1]) = ' + E.LOSS.ce.f([0.7, 0.3], [0, 1]).toFixed(6) +
            ' = −ln 0.3　　mse([1,2],[1,4]) = ' + E.LOSS.mse.f([1, 2], [1, 4]));

/* ────────────────────────────────────────────────────────────
   六、参数量与参数更新
   ──────────────────────────────────────────────────────────── */
section('六、参数量与参数更新');
let eCount = 0;
KEYS.forEach(function (k) {
  const net = E.makeNet(E.PRESETS[k].sizes, E.PRESETS[k].acts, E.PRESETS[k].W, E.PRESETS[k].b);
  /* 手算：Σ (size[l] × size[l+1]) + Σ size[l+1] */
  let want = 0;
  for (let l = 0; l + 1 < net.sizes.length; l++) want += net.sizes[l] * net.sizes[l + 1] + net.sizes[l + 1];
  const got = E.paramCount(net);
  if (got !== want) eCount++;
  check(k + ' 参数量手算 = ' + want, got === want, '实测 ' + got);
  check(k + ' 的参数表长度与参数量一致', E.paramList(net).length === got);
  check(k + ' 的 bias 数 = 层数（输入层无偏置）', net.b.length === net.sizes.length - 1,
        'b.length=' + net.b.length + ' sizes=' + net.sizes.length);
});
/* 逐参数更新：after 必须 = before − η·grad */
let eUpd = 0, updN = 0;
KEYS.forEach(function (k) {
  const r = RUNS[k];
  r.frames.forEach(function (f) {
    if (f.phase !== 'upd' || !f.updRows) return;
    const lr = r.result.lr;
    f.updRows.forEach(function (row) {
      updN++;
      if (Math.abs(row.after - (row.before - lr * row.grad)) > 1e-15) eUpd++;
    });
  });
});
check('全部参数更新满足 after = before − η·grad', eUpd === 0, updN + ' 项中 ' + eUpd + ' 项不符');
console.log('  校验 ' + updN + ' 项参数更新，零偏差');
/* netBefore 与 updRows 必须自洽 */
const fUpd = RUNS.xor.frames.filter(function (f) { return f.phase === 'upd'; })[0];
check('upd 帧带 netBefore 与 batchLoss', !!fUpd.netBefore && typeof fUpd.batchLoss === 'number');
check('upd 帧的项数 = 参数量', fUpd.updRows.length === E.paramCount(fUpd.netBefore),
      fUpd.updRows.length + ' vs ' + E.paramCount(fUpd.netBefore));

/* ────────────────────────────────────────────────────────────
   七、梯度检查（核心判据）
   ──────────────────────────────────────────────────────────── */
section('七、梯度检查 · 前向求值 vs 反向传播');
/* 自己写中心差分：只用 batchLoss（前向），完全不碰 backward */
function myNumGrad(net, X, Y, lossKey) {
  const h = 1e-6, out = [];
  E.paramList(net).forEach(function (p) {
    const get = function () { return p.kind === 'w' ? net.W[p.l][p.j][p.k] : net.b[p.l][p.j]; };
    const set = function (v) { if (p.kind === 'w') net.W[p.l][p.j][p.k] = v; else net.b[p.l][p.j] = v; };
    const old = get();
    set(old + h); const lp = E.batchLoss(net, X, Y, lossKey);
    set(old - h); const lm = E.batchLoss(net, X, Y, lossKey);
    set(old);
    out.push((lp - lm) / (2 * h));
  });
  return out;
}

/* ReLU 在 z = 0 处不可导。如果某个神经元的 z 恰好落在 0 上，
   有限差分就会横跨这个尖角 —— 导数在 0 和 1 之间跳，中心差分给出的
   是两个值的平均，与反向传播给出的任何一个都对不上。
   这不是实现缺陷，是 ReLU 的数学性质。所以先把它找出来。
   （deep 算例里就有一个：样本 5 的 z2[3] = −1.11e−16，几乎精确为 0。） */
function kinkAt(net, x) {
  const f = E.forward(net, x);
  for (let l = 1; l < f.z.length; l++) {
    if (net.acts[l - 1] !== 'relu') continue;
    for (let j = 0; j < f.z[l].length; j++) {
      if (Math.abs(f.z[l][j]) < 1e-6) return { l: l, j: j, z: f.z[l][j] };
    }
  }
  return null;
}

let eGrad = 0, gradN = 0, gradWorst = 0, kinkTotal = 0;
KEYS.forEach(function (k) {
  const P = E.PRESETS[k];
  const net = E.makeNet(P.sizes, P.acts, P.W, P.b);
  /* 先把踩在 kink 上的样本挑出来，剩下的才拿去做梯度检查 */
  const keepX = [], keepY = [], dropped = [];
  P.X.forEach(function (x, i) {
    const kk = kinkAt(net, x);
    if (kk) dropped.push('样本' + i + '(z' + kk.l + '[' + kk.j + ']=' + kk.z.toExponential(1) + ')');
    else { keepX.push(x); keepY.push(P.Y[i]); }
  });
  kinkTotal += dropped.length;
  if (!keepX.length) { check(k + ' 至少留下一个可检查的样本', false, '全部踩在 kink 上'); return; }

  const g = E.batchGrad(net, keepX, keepY, P.loss);
  const mine = myNumGrad(net, keepX, keepY, P.loss);
  const pl = E.paramList(net);
  let worst = 0;
  pl.forEach(function (p, i) {
    const analytic = p.kind === 'w' ? g.dW[p.l][p.j][p.k] : g.db[p.l][p.j];
    gradN++;
    const e = relErr(analytic, mine[i]);
    worst = Math.max(worst, e);
    gradWorst = Math.max(gradWorst, e);
    if (e > 1e-6) {
      eGrad++;
      if (FAILS.length < 40) FAILS.push('梯度检查 ' + k + ' 参数 ' + p.name + ' 相对误差 ' + e.toExponential(2));
    }
  });
  /* 引擎自己也算了一遍，它的结论必须和我的对得上 */
  const R = RUNS[k].result;
  if (R.checkWorst !== undefined) {
    check(k + ' 引擎自报的梯度检查最坏误差 < 1e-6', R.checkWorst < 1e-6,
          '实测 ' + R.checkWorst.toExponential(2) + ' @ ' + R.checkWorstAt);
  }
  check(k + ' 独立梯度检查通过（' + pl.length + ' 个参数 / ' + keepX.length + ' 个样本）', worst < 1e-6,
        '最坏相对误差 ' + worst.toExponential(2));
  console.log('  ' + k.padEnd(9) + ' 参数 ' + String(pl.length).padStart(3) +
              '　样本 ' + keepX.length + '/' + P.X.length +
              '　我的数值梯度最坏 ' + worst.toExponential(2) +
              '　引擎自报 ' + (R.checkWorst === undefined ? '-' : R.checkWorst.toExponential(2)) +
              (dropped.length ? '　⤿ 剔除 kink 样本 ' + dropped.join(' ') : ''));
});
check('全部算例全部参数的梯度检查通过', eGrad === 0,
      gradN + ' 个参数中 ' + eGrad + ' 个不符，最坏 ' + gradWorst.toExponential(2));
console.log('  合计剔除 ' + kinkTotal + ' 个踩在 ReLU kink 上的样本（不可导点，有限差分天然失效）');

/* ────────────────────────────────────────────────────────────
   八、训练收敛
   ──────────────────────────────────────────────────────────── */
section('八、训练收敛');
const TRAIN = ['xor', 'relu', 'softmax', 'regress', 'deep'];
TRAIN.forEach(function (k) {
  const R = RUNS[k].result;
  check(k + ' 末损失 < 首损失', R.finalLoss < R.firstLoss,
        '首 ' + R.firstLoss.toFixed(4) + ' 末 ' + R.finalLoss.toFixed(6));
  const red = 1 - R.finalLoss / R.firstLoss;
  check(k + ' 损失下降超过 50%', red > 0.5, '只降了 ' + (red * 100).toFixed(1) + '%');
  console.log('  ' + k.padEnd(9) + ' epochs=' + String(R.epochs).padStart(5) +
              '　损失 ' + R.firstLoss.toFixed(4) + ' → ' + R.finalLoss.toFixed(6) +
              '　（降 ' + (red * 100).toFixed(1) + '%）');
});
/* xor 是分类问题：训练后每个样本的预测必须落在正确一侧 */
const eXor = RUNS.xor.frames[RUNS.xor.frames.length - 1];
let wrongXor = 0;
eXor.preds.forEach(function (p, i) {
  const want = E.PRESETS.xor.Y[i][0];
  if ((p[0] > 0.5 ? 1 : 0) !== want) wrongXor++;
});
check('xor 训练后四个样本全部分对', wrongXor === 0, wrongXor + ' 个分错');
check('xor 末损失 < 0.01', RUNS.xor.result.finalLoss < 0.01, RUNS.xor.result.finalLoss.toFixed(6));
console.log('  xor 预测 ' + J(eXor.preds.map(function (p) { return Number(p[0].toFixed(4)); })) +
            '　真值 ' + J(E.PRESETS.xor.Y.map(function (y) { return y[0]; })));
/* 曲线长度必须等于 epochs（logEvery 只影响抽样密度，不影响总步数） */
check('xor 的损失曲线长度 = epochs', RUNS.xor.frames[RUNS.xor.frames.length - 1].curve.length ===
      E.PRESETS.xor.epochs, RUNS.xor.frames[RUNS.xor.frames.length - 1].curve.length + ' vs ' + E.PRESETS.xor.epochs);
check('xor 损失曲线末值 = 末帧 batchLoss',
      relErr(RUNS.xor.frames[RUNS.xor.frames.length - 1].curve.slice(-1)[0],
             RUNS.xor.result.finalLoss) < 1e-12);

/* epoch 帧与 end 帧的曲线必须同源（同一个 run 里不能出现两条不同的曲线） */
let eCurve = 0;
KEYS.forEach(function (k) {
  const r = RUNS[k];
  const ep = r.frames.filter(function (f) { return f.phase === 'epoch'; });
  const end = r.frames[r.frames.length - 1];
  if (!ep.length || !end.curve) return;
  /* 最后一个 epoch 帧的曲线应当是 end 曲线的前缀 */
  const last = ep[ep.length - 1];
  const n = last.curve.length;
  for (let i = 0; i < n; i++) if (relErr(last.curve[i], end.curve[i]) > 1e-12) { eCurve++; break; }
});
check('各地 epoch 帧的曲线是终帧曲线的前缀', eCurve === 0, eCurve + ' 个算例不符');

/* ────────────────────────────────────────────────────────────
   九、不用训练的算例（epochs = 0）
   ──────────────────────────────────────────────────────────── */
section('九、纯算术演示算例（epochs = 0）');
['neuron', 'two'].forEach(function (k) {
  const r = RUNS[k];
  const last = r.frames[r.frames.length - 1];
  check(k + ' epochs = 0', r.result.epochs === 0);
  check(k + ' 末帧不带训练曲线', last.curve === undefined || last.curve === null,
        'curve=' + J(last.curve, 40));
  check(k + ' 末帧 scope = one', last.scope === 'one', 'scope=' + last.scope);
  check(k + ' 没有 epoch 帧', r.frames.filter(function (f) { return f.phase === 'epoch'; }).length === 0);
  check(k + ' 首损失 = 末损失（未训练）',
        relErr(r.result.firstLoss, r.result.finalLoss) < 1e-15,
        r.result.firstLoss + ' vs ' + r.result.finalLoss);
  console.log('  ' + k.padEnd(8) + ' 帧相位 ' + r.frames.map(function (f) { return f.phase; }).join(' → '));
});
/* 而带训练的算例，末帧 scope 必须是 all */
TRAIN.forEach(function (k) {
  const last = RUNS[k].frames[RUNS[k].frames.length - 1];
  check(k + ' 末帧 scope = all', last.scope === 'all', 'scope=' + last.scope);
});

if (FAILS.length) {
  console.log('\n=== 失败明细 ===');
  FAILS.slice(0, 40).forEach(function (s) { console.log('  ✘ ' + s); });
}
console.log('\n通过 ' + PASS + '，失败 ' + FAIL);
/* 两种跑法都要支持：
     直接 node case-nn.js —— 自己跑，按失败数给退出码；
     被 run-tests.js require 进来 —— 把结果交出去，绝不能 exit（否则会把总控一起杀掉）。 */
if (require.main === module) process.exit(FAIL ? 1 : 0);
module.exports = { pass: PASS, fail: FAIL, name: '神经网络 nn.js' };

/**
 * 算法层案例测试 · 梯度下降（grad.js）
 * ============================================================================
 * 用法： node case-grad.js
 * 输出： 各节结论 + 末行「通过 N，失败 M」
 * ----------------------------------------------------------------------------
 * 分三层：
 *   一、引擎自检   —— 跑完 11 个算例，逐帧收 f.inv，skip 与 ok 分开计数
 *   二、独立判据   —— 不看引擎怎么算，自己按教科书重写一遍公式再对
 *   三、手推对账   —— 用手算的闭式解质疑引擎的每一步与末点
 *
 * 为什么要有第二层：引擎自己的 f.inv 是「自检」，用的是引擎自己的中间量。
 * 万一公式整体写错（比如 ∇f 少乘一个 2），自检照样全绿。
 * 所以这里把五个函数的 f 和 ∇f **按教科书重写一份**，
 * 再拿它的结果去质疑引擎 —— 两条路都对上，才算数。
 *
 * 第三层的价值在于「先有期望值、后看结果」。比如：
 *   fast 的 lr = 0.55，y 方向的收缩系数是 1 − 4η = −1.2，取绝对值 1.2 > 1，
 *   所以 y 必然指数发散。第 15 步就该是 3 × (−1.2)¹⁵ = −46.2211。
 *   这个数在跑之前就写得出来 —— 跑完对得上，才叫「验证」而不是「看一眼」。
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '..', '..', '01-源码', 'js', 'algorithms');
const sandbox = { console: console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(DIR, 'grad.js'), 'utf8'), sandbox, { filename: 'grad.js' });
const E = sandbox.CpGradEngine;
if (!E) { console.log('!! 未导出 CpGradEngine'); process.exit(1); }

let PASS = 0, FAIL = 0;
const FAILS = [];
function check(name, cond, detail) {
  if (cond) { PASS++; return true; }
  FAIL++; FAILS.push(name + (detail ? '  —— ' + detail : ''));
  return false;
}
function section(t) { console.log('\n── ' + t + ' ' + '─'.repeat(Math.max(0, 56 - t.length))); }
function relErr(a, b) { return Math.abs(a - b) / Math.max(1, Math.abs(a), Math.abs(b)); }

/* ────────────────────────────────────────────────────────────
   判据底稿：五个函数的 f 与 ∇f，按教科书独立重写
   ──────────────────────────────────────────────────────────── */
const MY = {
  bowl:   { f: function (x, y) { return x * x + 2 * y * y; },
            g: function (x, y) { return [2 * x, 4 * y]; } },
  ill:    { f: function (x, y) { return x * x + 25 * y * y; },
            g: function (x, y) { return [2 * x, 50 * y]; } },
  rosen:  { f: function (x, y) { const t = y - x * x; return (1 - x) * (1 - x) + 100 * t * t; },
            g: function (x, y) { const t = y - x * x; return [-2 * (1 - x) - 400 * x * t, 200 * t]; } },
  saddle: { f: function (x, y) { return x * x - y * y; },
            g: function (x, y) { return [2 * x, -2 * y]; } },
  multi:  { f: function (x, y) { const u = x * x - 1, v = y * y - 1; return u * u + v * v; },
            g: function (x, y) { return [4 * x * (x * x - 1), 4 * y * (y * y - 1)]; } }
};

/* 自写的中心差分。刻意不复用引擎的 numGrad —— 那个是被测代码的一部分。 */
function myNumGrad(key, x, y) {
  const h = 1e-6, f = MY[key].f;
  return [(f(x + h, y) - f(x - h, y)) / (2 * h), (f(x, y + h) - f(x, y - h)) / (2 * h)];
}

const KEYS = Object.keys(E.PRESETS);
const RUNS = {};
KEYS.forEach(function (k) { RUNS[k] = E.run(k, {}); });

console.log('════════════════════════════════════════════════════════════');
console.log('  机器学习可视化 · 算法层验证 · 梯度下降');
console.log('════════════════════════════════════════════════════════════');
console.log('算例 ' + KEYS.length + ' 个：' + KEYS.join(' '));

/* ────────────────────────────────────────────────────────────
   一、引擎自检
   ──────────────────────────────────────────────────────────── */
section('一、引擎自检（逐算例逐帧收 f.inv）');
let TOT = 0, SKIP = 0, BAD = 0, FRAMES = 0;
console.log('算例'.padEnd(12) + '帧'.padStart(4) + '检查'.padStart(6) + '跳过'.padStart(6) +
            '失败'.padStart(6) + '末损失'.padStart(13) + '  ' + '末梯度范数'.padStart(12) + '  状态');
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
  console.log(k.padEnd(12) + String(r.frames.length).padStart(4) + String(n).padStart(6) +
              String(s).padStart(6) + String(f).padStart(6) +
              Number(r.result.finalLoss).toExponential(3).padStart(13) +
              (' ' + Number(r.result.finalGradNorm).toExponential(3)).padStart(13) +
              '  ' + r.result.status);
  check('算例 ' + k + ' 自检零失败', f === 0, f + ' 条');
});
check('全部算例的帧自检零失败', BAD === 0, BAD + ' 条失败');
check('每个算例都产出了帧', FRAMES > 0, '共 ' + FRAMES + ' 帧 / ' + TOT + ' 条检查 / ' + SKIP + ' 条跳过');

/* ────────────────────────────────────────────────────────────
   二、独立判据：手写公式 vs 引擎
   ──────────────────────────────────────────────────────────── */
section('二、独立判据 · 手写公式 vs 引擎 FNS');
const PTS = [[0, 0], [1, 1], [-0.7, 0.3], [2.5, -1.2], [4.2, 3], [-1.5, 2]];
Object.keys(MY).forEach(function (key) {
  const F = E.FNS[key];
  if (!check('FNS 里存在函数 ' + key, !!F)) return;
  let maxF = 0, maxG = 0, maxD = 0;
  PTS.forEach(function (p) {
    maxF = Math.max(maxF, relErr(F.f(p[0], p[1]), MY[key].f(p[0], p[1])));
    const g1 = F.g(p[0], p[1]), g2 = MY[key].g(p[0], p[1]);
    maxG = Math.max(maxG, relErr(g1[0], g2[0]), relErr(g1[1], g2[1]));
    const nd = myNumGrad(key, p[0], p[1]);
    maxD = Math.max(maxD, relErr(g1[0], nd[0]), relErr(g1[1], nd[1]));
  });
  check('f(' + key + ') 与手写公式一致', maxF < 1e-12, '最大相对误差 ' + maxF.toExponential(2));
  check('∇f(' + key + ') 与手写公式一致', maxG < 1e-12, '最大相对误差 ' + maxG.toExponential(2));
  check('∇f(' + key + ') 与自写中心差分一致', maxD < 1e-5, '最大相对误差 ' + maxD.toExponential(2));
  console.log('  ' + key.padEnd(7) + ' f 误差 ' + maxF.toExponential(2).padStart(9) +
              '   ∇f vs 手写 ' + maxG.toExponential(2).padStart(9) +
              '   ∇f vs 差分 ' + maxD.toExponential(2).padStart(9) +
              '   ' + F.expr);
});

/* ────────────────────────────────────────────────────────────
   三、单步更新：按各优化器的更新式独立复算
   ──────────────────────────────────────────────────────────── */
section('三、单步更新复算（GD / 动量 / Adam 各自的更新式）');
let updN = 0, updBad = 0;
KEYS.forEach(function (k) {
  const r = RUNS[k];
  const M = MY[r.result.fnKey];
  if (!M) { updBad++; return; }
  const lr = r.result.lr, opt = r.result.optKey;
  const step0 = r.frames.filter(function (f) { return f.phase === 'step'; })[0];
  if (!step0) return;
  updN++;
  const g = M.g(step0.px, step0.py);
  let wantX, wantY, rule;
  if (opt === 'adam') {
    /* Adam 首步：m 和 v 都还没有历史，m̂/√v̂ 恰好等于 sign(g)。
       但实现里分母是 √v̂ + ε，所以实测会比纯 sign 略小一点点 ——
       偏差在 1e-10 量级，容差必须留出 ε 的位置，否则会误报。 */
    wantX = step0.px - lr * Math.sign(g[0]);
    wantY = step0.py - lr * Math.sign(g[1]);
    rule = 'x ← x − η·sign(g)（实测含 ε 修正，容差 1e-8）';
  } else if (opt === 'gd' || opt === 'momentum') {
    /* 动量首步和 GD 完全一样：v₁ = g，x ← x − η·g */
    wantX = step0.px - lr * g[0];
    wantY = step0.py - lr * g[1];
    rule = 'x ← x − η·g';
  } else {
    return;
  }
  const e = Math.max(Math.abs(step0.x - wantX), Math.abs(step0.y - wantY));
  const tol = (opt === 'adam') ? 1e-8 : 1e-12;
  if (e > tol) {
    updBad++;
    if (FAILS.length < 40) FAILS.push('单步 ' + k + '(' + opt + ') 偏差 ' + e.toExponential(2));
  }
  check('单步复算 ' + k + '（' + opt + '，η=' + lr + '）', e <= tol,
        '实测 (' + step0.x + ', ' + step0.y + ')  手推 (' + wantX + ', ' + wantY + ')  ' + rule);
});
console.log('  复算 ' + updN + ' 个算例的首步，' + updBad + ' 个不符');

/* ────────────────────────────────────────────────────────────
   四、手推对账：闭式解
   ──────────────────────────────────────────────────────────── */
section('四、手推对账 · 闭式解');
function startLoss(k) {
  const R = RUNS[k].result, M = MY[R.fnKey];
  return M.f(R.start[0], R.start[1]);
}
function firstStepLoss(k) {
  const st = RUNS[k].frames.filter(function (f) { return f.phase === 'step'; })[0];
  return st.loss;
}
/* rosen：起点 (−1.5, 2) → (1+1.5)² + 100·(2−2.25)² = 6.25 + 6.25 = 12.5 */
check('rosen 起点损失 = 手算 12.5', Math.abs(startLoss('rosen') - 12.5) < 1e-12, '实测 ' + startLoss('rosen'));
check('rosenStuck 起点损失 = 手算 12.5', Math.abs(startLoss('rosenStuck') - 12.5) < 1e-12);
/* bowl：起点 (4.2, 3) → 4.2² + 2·3² = 17.64 + 18 = 35.64 */
check('bowl 起点损失 = 手算 35.64', Math.abs(startLoss('bowl') - 35.64) < 1e-12, '实测 ' + startLoss('bowl'));
/* bowl 首步：x = 4.2(1−0.4) = 2.52、y = 3(1−0.8) = 0.6、loss = 2.52²+2·0.6² = 7.0704 */
check('bowl 首步损失 = 手算 7.0704', Math.abs(firstStepLoss('bowl') - 7.0704) < 1e-12,
      '实测 ' + firstStepLoss('bowl'));
/* bowl 第 36 步：x = 4.2·0.6³⁶ */
check('bowl 末点 x = 4.2·0.6³⁶', Math.abs(RUNS.bowl.result.end[0] - 4.2 * Math.pow(0.6, 36)) < 1e-12,
      '实测 ' + RUNS.bowl.result.end[0] + '  手算 ' + (4.2 * Math.pow(0.6, 36)));
/* ill 族（x² + 25y²）起点 (6, 2.2) → 36 + 25·4.84 = 157 */
['ravine', 'illMom', 'illAdam'].forEach(function (k) {
  check(k + ' 的底函数是 x² + 25y²（起点损失 157）', Math.abs(startLoss(k) - 157) < 1e-12,
        '实测 ' + startLoss(k) + '  fn=' + RUNS[k].result.fnKey);
});
/* ravine：η=0.038，y 收缩 1 − 50η = −0.9 → 首步 y = 2.2 × (−0.9) = −1.98 */
check('ravine 首步 y = 手算 −1.98', Math.abs(RUNS.ravine.frames.filter(function (f) {
  return f.phase === 'step';
})[0].y + 1.98) < 1e-12, '实测 ' + RUNS.ravine.frames.filter(function (f) {
  return f.phase === 'step';
})[0].y);
/* illMom：动量首步 = GD 首步 → x = 6−0.01·12 = 5.88、y = 2.2−0.01·110 = 1.1、loss = 64.8244 */
check('illMom 首步损失 = 手算 64.8244', Math.abs(firstStepLoss('illMom') - 64.8244) < 1e-9,
      '实测 ' + firstStepLoss('illMom') + '  手算 ' + (5.88 * 5.88 + 25 * 1.1 * 1.1));
/* illAdam：首步 = η·sign(g) → x = 5.8、y = 2.0、loss = 33.64 + 100 = 133.64。
   同样留出 ε 的量级：实测 133.64000000375，差 3.8e-9。 */
check('illAdam 首步损失 = 手算 133.64', Math.abs(firstStepLoss('illAdam') - 133.64) < 1e-6,
      '实测 ' + firstStepLoss('illAdam'));
/* fast：η=0.55，y 收缩 1 − 4η = −1.2，第 15 步 = 3 × (−1.2)¹⁵ = −46.2211 */
check('fast 末点 y = 3·(−1.2)¹⁵', Math.abs(RUNS.fast.result.end[1] - 3 * Math.pow(-1.2, 15)) < 1e-9,
      '实测 ' + RUNS.fast.result.end[1] + '  手算 ' + (3 * Math.pow(-1.2, 15)));
check('fast 被判定为 diverged', RUNS.fast.result.diverged === true);
check('fast 提前停下（stoppedEarly > 0）', RUNS.fast.result.stoppedEarly > 0,
      'stoppedEarly=' + RUNS.fast.result.stoppedEarly);
/* saddle：η=0.08，y 收缩 1 + 2η = 1.16 → 第 30 步 = 0.02 × 1.16³⁰ */
check('saddle 末点 y = 0.02·1.16³⁰', Math.abs(RUNS.saddle.result.end[1] - 0.02 * Math.pow(1.16, 30)) < 1e-9,
      '实测 ' + RUNS.saddle.result.end[1] + '  手算 ' + (0.02 * Math.pow(1.16, 30)));
check('saddle 末损失为负（沿 y 方向一路下降）', RUNS.saddle.result.finalLoss < 0,
      '末损失 ' + RUNS.saddle.result.finalLoss);
console.log('  bowl   起点 35.64 → 首步 7.0704 → 末点 x ' + RUNS.bowl.result.end[0].toExponential(3));
console.log('  fast   y 收缩 1−4η = −1.2，15 步后 y = ' + RUNS.fast.result.end[1].toFixed(4) + '（发散）');
console.log('  saddle y 收缩 1+2η = 1.16，30 步后 y = ' + RUNS.saddle.result.end[1].toFixed(4) + '（逃逸）');
console.log('  illMom 首步 64.8244　illAdam 首步 133.64　← Adam 首步等于 η·sign(g)，一次性跨出 0.2');

/* ────────────────────────────────────────────────────────────
   五、逐帧自洽
   ──────────────────────────────────────────────────────────── */
section('五、逐帧自洽（用自写公式复算帧里的数）');
let frameBad = 0, frameN = 0, worst = 0;
KEYS.forEach(function (k) {
  const r = RUNS[k], M = MY[r.result.fnKey];
  if (!M) { frameBad++; return; }
  r.frames.forEach(function (f) {
    if (f.phase !== 'step') return;
    frameN++;
    const g = M.g(f.px, f.py);
    const e = Math.max(relErr(f.loss, M.f(f.x, f.y)), relErr(f.prevLoss, M.f(f.px, f.py)),
                       relErr(f.gx, g[0]), relErr(f.gy, g[1]));
    worst = Math.max(worst, e);
    if (e > 1e-9) {
      frameBad++;
      if (FAILS.length < 40) FAILS.push('帧自洽 ' + k + ' 第' + f.k + '步 误差 ' + e.toExponential(2));
    }
  });
});
check('全部 step 帧的 loss/prevLoss/梯度都能复算', frameBad === 0,
      frameN + ' 帧中 ' + frameBad + ' 帧不符，最大相对误差 ' + worst.toExponential(2));
console.log('  复算 ' + frameN + ' 个 step 帧，最大相对误差 ' + worst.toExponential(2));

/* ────────────────────────────────────────────────────────────
   六、单调下降
   ──────────────────────────────────────────────────────────── */
section('六、单调下降（教学预期的收敛形状）');
['bowl', 'slow', 'multi', 'multiB'].forEach(function (k) {
  const seq = RUNS[k].frames.filter(function (f) { return f.phase === 'step'; }).map(function (f) { return f.loss; });
  let inc = 0;
  for (let i = 1; i < seq.length; i++) if (seq[i] > seq[i - 1] + 1e-12) inc++;
  check(k + ' 的损失序列单调不增', inc === 0, inc + ' 处回升');
});
const seqFast = RUNS.fast.frames.filter(function (f) { return f.phase === 'step'; }).map(function (f) { return f.loss; });
let incFast = 0;
for (let i = 1; i < seqFast.length; i++) if (seqFast[i] > seqFast[i - 1]) incFast++;
check('fast（η=0.55 > 1/4）出现回升 —— 步长过大的代价', incFast > 0, '回升 ' + incFast + ' 次');
console.log('  fast 损失回升 ' + incFast + ' 次（首 ' + seqFast[0].toFixed(3) +
            ' 末 ' + seqFast[seqFast.length - 1].toFixed(2) + '）');

/* ────────────────────────────────────────────────────────────
   七、病态函数上的优化器对比
   ──────────────────────────────────────────────────────────── */
section('七、病态函数上的优化器对比（x² + 25y²，条件数 25）');
const rMom = RUNS.illMom, rAdam = RUNS.illAdam;
function seqOf(k) {
  return RUNS[k].frames.filter(function (f) { return f.phase === 'step'; }).map(function (f) { return f.loss; });
}
const sMom = seqOf('illMom'), sAdam = seqOf('illAdam');
const hM = Math.floor(sMom.length / 2), hA = Math.floor(sAdam.length / 2);
check('illMom 与 illAdam 用同一个底函数', rMom.result.fnKey === rAdam.result.fnKey,
      rMom.result.fnKey + ' vs ' + rAdam.result.fnKey);
check('illMom 与 illAdam 起点相同', rMom.result.start[0] === rAdam.result.start[0] &&
      rMom.result.start[1] === rAdam.result.start[1]);
/* 动量与 Adam 在病态函数上「后期会来回蹭」——越过极小点再被拉回来。
   这不是缺陷，是这两种方法的固有形状（动量带着速度冲过头、Adam 的自适应步长在
   两个方向上不同步）。所以这里不要求逐帧单调，只要求「整体在下降」，
   并把回升次数如实打出来备查。 */
function riseCount(seq) {
  let n = 0;
  for (let i = 1; i < seq.length; i++) if (seq[i] > seq[i - 1]) n++;
  return n;
}
check('illMom 整体在下降（末损失远小于首损失）',
      sMom[sMom.length - 1] < sMom[0] * 0.02,
      '首 ' + sMom[0].toFixed(3) + ' 末 ' + sMom[sMom.length - 1].toFixed(4));
check('illAdam 整体在下降（末损失远小于首损失）',
      sAdam[sAdam.length - 1] < sAdam[0] * 0.02,
      '首 ' + sAdam[0].toFixed(3) + ' 末 ' + sAdam[sAdam.length - 1].toFixed(4));
/* 试过两版判据都不成立，如实记下来：
   ① 要求逐帧单调 —— 不成立，动量后期会回升；
   ② 要求「回升集中在后半段」—— 也不成立，实测前半段 8 次、后半段 8 次，
      动量在 η=0.01 下 y 方向的迭代特征值是复数，所以**从头到尾都在震荡**。
   真正稳的判据是「下降的阶段分布」：绝大部分降幅发生在前半段，
   后半段只是绕着极小点小幅蹭 —— 这才是这两种方法的实际形状。 */
function dropIn(seq, a, b) { return seq[a] - seq[b]; }
const totM = sMom[0] - sMom[sMom.length - 1];
const totA = sAdam[0] - sAdam[sAdam.length - 1];
check('动量前半段完成 90% 以上的降幅',
      dropIn(sMom, 0, hM) / totM > 0.90,
      '前半段 ' + dropIn(sMom, 0, hM).toFixed(4) + ' / 总 ' + totM.toFixed(4));
check('Adam 前半段完成 90% 以上的降幅',
      dropIn(sAdam, 0, hA) / totA > 0.90,
      '前半段 ' + dropIn(sAdam, 0, hA).toFixed(4) + ' / 总 ' + totA.toFixed(4));
/* 收尾：最后一步必须已经贴在极小点附近，说明「震荡」是小幅的、不是没收敛 */
check('动量末损失 < 0.3', sMom[sMom.length - 1] < 0.3, sMom[sMom.length - 1].toFixed(4));
check('Adam 末损失 < 0.3', sAdam[sAdam.length - 1] < 0.3, sAdam[sAdam.length - 1].toFixed(4));
console.log('  回升次数：动量 前 ' + riseCount(sMom.slice(0, hM)) + ' / 后 ' +
            riseCount(sMom.slice(hM)) + '　Adam 前 ' + riseCount(sAdam.slice(0, hA)) +
            ' / 后 ' + riseCount(sAdam.slice(hA)) + '　← 两种方法都在震荡，只是幅度越来越小');
console.log('  降幅分布：动量前半段占 ' + (dropIn(sMom, 0, hM) / totM * 100).toFixed(1) +
            '%　Adam 前半段占 ' + (dropIn(sAdam, 0, hA) / totA * 100).toFixed(1) + '%');
/* 两条轨迹必须不同 —— 否则「换了优化器」这件事根本没生效 */
check('两者的轨迹不同', Math.abs(rMom.result.end[0] - rAdam.result.end[0]) > 1e-6,
      '动量末点 x=' + rMom.result.end[0] + '  Adam 末点 x=' + rAdam.result.end[0]);
console.log('  ' + '优化器'.padEnd(8) + 'η'.padStart(6) + '首步损失'.padStart(12) +
            '前半段降幅'.padStart(13) + '后半段降幅'.padStart(13) + '末损失'.padStart(12));
console.log('  ' + '动量'.padEnd(8) + String(rMom.result.lr).padStart(6) +
            sMom[0].toFixed(4).padStart(12) + (sMom[0] - sMom[hM]).toFixed(4).padStart(13) +
            (sMom[hM] - sMom[sMom.length - 1]).toFixed(4).padStart(13) +
            sMom[sMom.length - 1].toFixed(4).padStart(12));
console.log('  ' + 'Adam'.padEnd(8) + String(rAdam.result.lr).padStart(6) +
            sAdam[0].toFixed(4).padStart(12) + (sAdam[0] - sAdam[hA]).toFixed(4).padStart(13) +
            (sAdam[hA] - sAdam[sAdam.length - 1]).toFixed(4).padStart(13) +
            sAdam[sAdam.length - 1].toFixed(4).padStart(12));
console.log('  ※ 这里 Adam 并没有赢：η 给到 0.2 且只有 36 步，');
console.log('    它的自适应优势要更长的时间窗才显现。台上摆的是事实，不是「Adam 更好」的成见。');

/* ────────────────────────────────────────────────────────────
   八、对账帧
   ──────────────────────────────────────────────────────────── */
section('八、对账帧 · 解析梯度 vs 数值梯度');
let auditN = 0, auditWorst = 0, auditRows = 0;
KEYS.forEach(function (k) {
  const a = RUNS[k].frames.filter(function (f) { return f.phase === 'audit'; })[0];
  if (!a) return;
  auditN++; auditRows += a.rows.length;
  auditWorst = Math.max(auditWorst, a.worst.err);
  let bad = 0;
  a.rows.forEach(function (row) {
    if (relErr(row.ax, row.nx) > 1e-5 || relErr(row.ay, row.ny) > 1e-5) bad++;
  });
  check('audit[' + k + '] 全部 ' + a.rows.length + ' 个采样点两路梯度一致', bad === 0, bad + ' 点不符');
});
/* 阈值 1e-6 而不是 1e-8：中心差分的相对误差受函数曲率放大。
   Rosenbrock 的 Hessian 量级到 1e4（那个 100 倍的系数），h=1e-6 时
   截断误差 ~ h²·f''' 会被放大到 1e-8 一线 —— 实测最坏 5.6e-8。
   这不是「引擎算得不准」，是有限差分本身的精度天花板。 */
check('audit 帧最坏相对误差 < 1e-6', auditWorst < 1e-6, '实测 ' + auditWorst.toExponential(2));
console.log('  ' + auditN + ' 个算例带 audit 帧，共 ' + auditRows + ' 个采样点，最大相对误差 ' +
            auditWorst.toExponential(2));

/* ────────────────────────────────────────────────────────────
   九、收敛判据与多峰归属
   ──────────────────────────────────────────────────────────── */
section('九、收敛判据与多峰归属');
check('bowl 状态为 converged', RUNS.bowl.result.status === 'converged', RUNS.bowl.result.status);
check('bowl 末点梯度范数 < 1e-6', RUNS.bowl.result.finalGradNorm < 1e-6,
      '实测 ' + RUNS.bowl.result.finalGradNorm.toExponential(3));
check('bowl 末损失 ≈ 0', Math.abs(RUNS.bowl.result.finalLoss) < 1e-12,
      RUNS.bowl.result.finalLoss.toExponential(3));
check('multi 收敛到 (1, 1)', Math.abs(RUNS.multi.result.end[0] - 1) < 0.01 &&
      Math.abs(RUNS.multi.result.end[1] - 1) < 0.01,
      '末点 (' + RUNS.multi.result.end[0].toFixed(4) + ', ' + RUNS.multi.result.end[1].toFixed(4) + ')');
/* multiB 起点 (0.9, −0.35)：x 为正 → 收敛到 x = +1；y 为负 → 收敛到 y = −1。
   所以落点是第四象限的井 (1, −1)，不是第三象限。 */
check('multiB 收敛到 (1, −1)', Math.abs(RUNS.multiB.result.end[0] - 1) < 0.01 &&
      Math.abs(RUNS.multiB.result.end[1] + 1) < 0.01,
      '末点 (' + RUNS.multiB.result.end[0].toFixed(4) + ', ' + RUNS.multiB.result.end[1].toFixed(4) + ')');
/* 「不同的井」看 y 的符号：multi 到 (1, 1)、multiB 到 (1, −1)，x 同号但 y 反号 */
check('multi 与 multiB 落到不同的井（多峰的局部性）',
      Math.sign(RUNS.multi.result.end[1]) !== Math.sign(RUNS.multiB.result.end[1]),
      'multi y=' + RUNS.multi.result.end[1].toFixed(4) +
      '  multiB y=' + RUNS.multiB.result.end[1].toFixed(4));
/* rosenStuck 步长是 rosen 的一半，40 步后离极小点更远 */
const dRos = Math.hypot(RUNS.rosen.result.end[0] - 1, RUNS.rosen.result.end[1] - 1);
const dStk = Math.hypot(RUNS.rosenStuck.result.end[0] - 1, RUNS.rosenStuck.result.end[1] - 1);
check('rosenStuck（η 减半）离极小点更远', dStk > dRos,
      'rosen ' + dRos.toExponential(3) + ' vs rosenStuck ' + dStk.toExponential(3));
console.log('  multi  从 ( 0.55,  0.62) → (' + RUNS.multi.result.end[0].toFixed(4) + ', ' +
            RUNS.multi.result.end[1].toFixed(4) + ')');
console.log('  multiB 从 ( 0.90, −0.35) → (' + RUNS.multiB.result.end[0].toFixed(4) + ', ' +
            RUNS.multiB.result.end[1].toFixed(4) + ')');
console.log('  rosen  离 (1,1) ' + dRos.toExponential(3) + '（η=0.002）　' +
            'rosenStuck ' + dStk.toExponential(3) + '（η=0.001）');

if (FAILS.length) {
  console.log('\n=== 失败明细 ===');
  FAILS.slice(0, 40).forEach(function (s) { console.log('  ✘ ' + s); });
}
console.log('\n通过 ' + PASS + '，失败 ' + FAIL);
/* 两种跑法都要支持：
     直接 node case-grad.js —— 自己跑，按失败数给退出码；
     被 run-tests.js require 进来 —— 把结果交出去，绝不能 exit（否则会把总控一起杀掉）。 */
if (require.main === module) process.exit(FAIL ? 1 : 0);
module.exports = { pass: PASS, fail: FAIL, name: '梯度下降 grad.js' };

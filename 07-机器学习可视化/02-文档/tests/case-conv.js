/**
 * 算法层案例测试 · 卷积网络（conv.js）
 * ============================================================================
 * 用法： node case-conv.js
 * 输出： 各节结论 + 末行「通过 N，失败 M」
 * ----------------------------------------------------------------------------
 * 卷积是这一套里**最该被独立验算**的东西：它没有随机、没有迭代，
 * 一旦核定下来，输出就是一个完全确定的数。所以任何一处错，都会体现在数字上。
 *
 * 三层判据：
 *   一、引擎自检    逐帧收 f.inv
 *   二、定义式复算  用「滑窗、逐位相乘、求和」这九个字把输出重算一遍
 *   三、结构判据    尺寸公式、滑窗覆盖不漏不重、Sobel 横竖轴互为转置
 *
 * 第三层里的「转置」这条特别有用：输入画的是同心方块（上下左右都对称），
 * 横轴 Sobel 核与纵轴 Sobel 核互为转置，所以两个输出矩阵也必须互为转置。
 * 这条关系与实现无关，只要有一处索引写反，转置关系立刻破掉。
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '..', '..', '01-源码', 'js', 'algorithms');
const sandbox = { console: console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(DIR, 'conv.js'), 'utf8'), sandbox, { filename: 'conv.js' });
const E = sandbox.CpConvEngine;
if (!E) { console.log('!! 未导出 CpConvEngine'); process.exit(1); }

let PASS = 0, FAIL = 0;
const FAILS = [];
function check(name, cond, detail) {
  if (cond) { PASS++; return true; }
  FAIL++; FAILS.push(name + (detail ? '  —— ' + detail : ''));
  return false;
}
function section(t) { console.log('\n── ' + t + ' ' + '─'.repeat(Math.max(0, 56 - t.length))); }
function J(v, n) { const s = JSON.stringify(v); return s === undefined ? String(v) : s.slice(0, n || 160); }

const KEYS = Object.keys(E.PRESETS);
const RUNS = {};
KEYS.forEach(function (k) { RUNS[k] = E.run(k, {}); });

console.log('════════════════════════════════════════════════════════════');
console.log('  机器学习可视化 · 算法层验证 · 卷积网络');
console.log('════════════════════════════════════════════════════════════');
console.log('算例 ' + KEYS.length + ' 个：' + KEYS.join(' '));

/* ────────────────────────────────────────────────────────────
   一、引擎自检
   ──────────────────────────────────────────────────────────── */
section('一、引擎自检（逐算例逐帧收 f.inv）');
let TOT = 0, SKIP = 0, BAD = 0, FRAMES = 0;
console.log('算例'.padEnd(9) + '模式'.padStart(6) + '输入'.padStart(8) + '核'.padStart(6) +
            '步长'.padStart(5) + '填充'.padStart(5) + '空洞'.padStart(5) +
            '输出'.padStart(7) + '帧'.padStart(5) + '检查'.padStart(6) + '跳过'.padStart(6) +
            '失败'.padStart(6));
KEYS.forEach(function (k) {
  const r = RUNS[k], P = E.PRESETS[k];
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
  console.log(k.padEnd(9) + P.mode.padStart(6) +
              (P.C + '×' + P.H + '×' + P.W).padStart(8) +
              String(P.kernels ? P.kernels.length : 0).padStart(6) +
              String(P.stride).padStart(5) +
              String(P.pad === undefined ? '-' : P.pad).padStart(5) +
              String(P.dil === undefined ? '-' : P.dil).padStart(5) +
              (r.result.outH + '×' + r.result.outW).padStart(7) +
              String(r.frames.length).padStart(5) + String(n).padStart(6) +
              String(s).padStart(6) + String(f).padStart(6));
  check('算例 ' + k + ' 自检零失败', f === 0, f + ' 条');
});
check('全部算例的帧自检零失败', BAD === 0, BAD + ' 条失败');
console.log('  合计 ' + FRAMES + ' 帧 / ' + TOT + ' 条检查 / ' + SKIP + ' 条跳过');

/* ────────────────────────────────────────────────────────────
   二、尺寸公式
   ──────────────────────────────────────────────────────────── */
section('二、输出尺寸公式（独立按定义重算）');
/* 有效核边长 k′ = (k−1)·d + 1；输出 o = floor((H + 2p − k′)/s) + 1 */
function myOutSize(inSize, k, stride, pad, dil) {
  const eff = (k - 1) * (dil || 1) + 1;
  return Math.floor((inSize + 2 * (pad || 0) - eff) / (stride || 1)) + 1;
}
let szBad = 0;
KEYS.forEach(function (k) {
  const R = RUNS[k].result, P = E.PRESETS[k];
  /* 核的空间边长要取到「矩阵」那一层：
     PRESETS.kernels[i].d 是 [矩阵]（外面那层是输入通道），边长是 d[0].length。
     一开始写成 d.length，取到的是通道数（blur3 得到 1、twoch 得到 2），全错。 */
  const kk = P.mode === 'pool' ? P.pool : P.kernels[0].d[0].length;
  const dil = P.dil || 1, stride = P.stride, pad = P.pad || 0;
  const wantH = myOutSize(P.H, kk, stride, pad, dil);
  const wantW = myOutSize(P.W, kk, stride, pad, dil);
  if (R.outH !== wantH || R.outW !== wantW) {
    szBad++;
    if (FAILS.length < 40) FAILS.push('尺寸 ' + k + ' 实测 ' + R.outH + '×' + R.outW +
      ' 手算 ' + wantH + '×' + wantW);
  }
  check(k + ' 输出尺寸 = 手算 ' + wantH + '×' + wantW, R.outH === wantH && R.outW === wantW,
        '实测 ' + R.outH + '×' + R.outW);
  /* 引擎自己的 outSize 必须和手算一致 */
  const viaEngine = E.outSize(P.H, kk, stride, pad, dil);
  check(k + ' 引擎 outSize 与手算一致', viaEngine === wantH, viaEngine + ' vs ' + wantH);
  console.log('  ' + k.padEnd(9) + ' k=' + kk + ' d=' + dil + ' s=' + stride + ' p=' + pad +
              '  H=' + P.H + '  →  o=' + R.outH + '×' + R.outW +
              '　（k′=' + ((kk - 1) * dil + 1) + '）');
});
check('全部算例的输出尺寸都符合公式', szBad === 0, szBad + ' 个不符');
/* same 填充：输出必须与输入等大 */
check('padSame 的输出与输入等大（same 的定义）',
      RUNS.padSame.result.outH === E.PRESETS.padSame.H && RUNS.padSame.result.outW === E.PRESETS.padSame.W,
      RUNS.padSame.result.outH + '×' + RUNS.padSame.result.outW);
/* stride2 / dilate 的手算值 */
check('stride2 输出 3×3（(7−3)/2+1 = 3）', RUNS.stride2.result.outH === 3 && RUNS.stride2.result.outW === 3,
      RUNS.stride2.result.outH + '×' + RUNS.stride2.result.outW);
check('dilate 输出 3×3（有效核 5×5，7−5+1 = 3）',
      RUNS.dilate.result.outH === 3 && RUNS.dilate.result.outW === 3,
      RUNS.dilate.result.outH + '×' + RUNS.dilate.result.outW);
/* samePad 的填充量：k=3、s=1 时两边合计 2，单边 1 */
const sp = E.samePad(7, 3, 1, 1);
check('samePad(7,3,1,1) 两边合计 2', sp.total === 2, J(sp));
console.log('  samePad(7,3,1,1) = ' + J(sp) + '　← total 是两边加起来，单边要除以 2');

/* ────────────────────────────────────────────────────────────
   三、滑窗覆盖：不漏不重
   ──────────────────────────────────────────────────────────── */
section('三、滑窗覆盖（每个输出位置恰好被访问一次）');
/* 按「第几个核」分组：multik 有两个核，每个核都要独立走满 oH×oW 个位置。
   把它们混在一起数，会得出「位置重复了」的假警报。 */
let gIdx = 0, gPos = 0, gDup = 0, gMiss = 0, gWin = 0, gTotal = 0;
KEYS.forEach(function (k) {
  const f = RUNS[k];
  const sl = f.frames.filter(function (x) { return x.phase === 'slide' || x.phase === 'pool'; });
  const oH = f.result.outH, oW = f.result.outW;
  const groups = {};
  sl.forEach(function (x) {
    const g = (x.step.kernel === undefined) ? 0 : x.step.kernel;
    (groups[g] = groups[g] || []).push(x);
  });
  let idx = 0, pos = 0, dup = 0, miss = 0;
  Object.keys(groups).forEach(function (g) {
    const list = groups[g], seen = {};
    if (list.length !== oH * oW) miss += Math.abs(list.length - oH * oW);
    list.forEach(function (x) {
      const s = x.step, pad = x.pad || 0;
      gTotal++;
      /* ① 序号：index 从 1 起、按行优先计数 */
      if (s.index !== s.oi * oW + s.oj + 1) idx++;
      /* ② 总数：total 必须是输出格子总数 */
      if (s.total !== oH * oW) pos++;
      /* ③ 左上角坐标：top = oi·s − p（可能是负数，表示伸进补零区） */
      if (s.top !== s.oi * x.stride - pad || s.left !== s.oj * x.stride - pad) pos++;
      /* ④ 位置唯一 */
      const key = s.oi + ',' + s.oj;
      if (seen[key]) dup++; else seen[key] = 1;
    });
  });
  gIdx += idx; gPos += pos; gDup += dup; gMiss += miss; gWin += sl.length;
  check(k + ' 滑窗序号自洽（index = oi·oW + oj + 1）', idx === 0, idx + ' 处不符');
  check(k + ' 滑窗左上角坐标自洽（top = oi·s − p）', pos === 0, pos + ' 处不符');
  check(k + ' 每个核都走满 oH×oW 个位置', miss === 0,
        '核数 ' + Object.keys(groups).length + '，偏差 ' + miss);
  check(k + ' 滑窗位置无重复', dup === 0, dup + ' 处重复');
});
check('全部算例的滑窗序号都自洽', gIdx === 0, gIdx + ' 处不符');
check('全部算例的滑窗左上角坐标都自洽', gPos === 0, gPos + ' 处不符');
check('全部算例的滑窗都没有重复位置', gDup === 0, gDup + ' 处重复');
check('全部算例每个核都走满位置', gMiss === 0, gMiss + ' 处偏差');
console.log('  校验 ' + gWin + ' 个滑窗帧（' + gTotal + ' 次带序号校验），序号/坐标/唯一性全部通过');

/* ────────────────────────────────────────────────────────────
   四、定义式复算：滑窗 → 逐位相乘 → 求和
   ──────────────────────────────────────────────────────────── */
section('四、定义式复算（卷积与池化各走一遍）');
/* 帧里的 kernels 是 [{name, d}]，而 d 又是 [矩阵]（外面那层是输入通道），
   所以取真正的核矩阵要剥两层。写个兼容两种形状的小工具，免得踩错。 */
function kerMat(f, i) {
  const K0 = f.kernels[i];
  const d = (K0 && K0.d !== undefined) ? K0.d : K0;
  return Array.isArray(d[0]) && Array.isArray(d[0][0]) ? d[0] : d;
}
let eWin = 0, eProd = 0, eSum = 0, eOut = 0, winN = 0, noChan = 0, firstNoChan = '';
KEYS.forEach(function (k) {
  const run = RUNS[k];
  const f = run.frames[run.frames.length - 1];   /* 末帧带全部元信息 */
  const pad = f.pad || 0;
  const padGrid = f.padded;
  const isPool = f.mode === 'pool';
  const poolGrid = f.inp.d;
  run.frames.forEach(function (fr) {
    if (fr.phase !== 'slide' && fr.phase !== 'pool') return;
    const s = fr.step;
    if (isPool) {
      /* 池化：窗口直接在原图上取，不带空洞 */
      const r0 = s.top, c0 = s.left;
      const want = [];
      for (let a = 0; a < s.win.length; a++) {
        for (let b = 0; b < s.win[a].length; b++) {
          winN++;
          if (s.win[a][b] !== poolGrid[0][r0 + a][c0 + b]) eWin++;
          want.push(poolGrid[0][r0 + a][c0 + b]);
        }
      }
      const wantVal = f.poolMode === 'max' ? Math.max.apply(null, want)
                    : want.reduce(function (x, v) { return x + v; }, 0) / want.length;
      if (Math.abs(s.val - wantVal) > 1e-12) eSum++;
      return;
    }
    /* 卷积：逐通道、逐位取窗口并相乘 */
    if (!s.chan) {
      noChan++;
      if (!firstNoChan) firstNoChan = k + ' phase=' + fr.phase + ' step 键=' + Object.keys(s).join(',');
      return;
    }
    const dil = f.dil || 1;
    const r0 = s.top + pad, c0 = s.left + pad;
    let grand = 0;
    for (let c = 0; c < s.chan.length; c++) {
      const ch = s.chan[c];
      let part = 0;
      for (let a = 0; a < f.k; a++) {
        for (let b = 0; b < f.k; b++) {
          winN++;
          const wv = padGrid[c][r0 + a * dil][c0 + b * dil];
          if (ch.win[a][b] !== wv) eWin++;
          if (Math.abs(ch.prod[a][b] - ch.win[a][b] * ch.ker[a][b]) > 1e-12) eProd++;
          part += ch.prod[a][b];
        }
      }
      if (Math.abs(ch.sum - part) > 1e-9) eSum++;
      grand += part;
    }
    if (Math.abs(s.sum - grand) > 1e-9) eSum++;
  });
});
check('全部窗口取值都能从补零图上取到', eWin === 0, winN + ' 个取值中 ' + eWin + ' 个不符');
check('全部乘积满足 积 = 窗口值 × 核值', eProd === 0, eProd + ' 处不符');
check('全部求和满足 Σ积 = 本通道和 / 总输出', eSum === 0, eSum + ' 处不符');
check('没有无法复算的滑窗帧', noChan === 0, noChan + ' 帧缺 chan：' + firstNoChan);
console.log('  复算 ' + winN + ' 个窗口取值，逐位乘积与求和全部一致' +
            (noChan ? '（' + noChan + ' 帧跳过：' + firstNoChan + '）' : ''));

/* 卷积结果矩阵必须等于逐位置复算出来的矩阵 */
let eMap = 0, mapN = 0;
KEYS.forEach(function (k) {
  const run = RUNS[k];
  const f = run.frames[run.frames.length - 1];
  if (f.mode === 'pool') return;
  const pad = f.pad || 0, dil = f.dil || 1;
  const oH = run.result.outH, oW = run.result.outW;
  /* 末帧的 outMap 只对应最后一个核，所以多核时只复算那一个核。
     另外核的通道维度有两种形状：
       单通道核 —— kernels[oc].d = [矩阵]，长度 1
       多通道核 —— kernels[oc].d = [矩阵, 矩阵…]，长度 = 输入通道数
     一开始只取 d[0]，于是 twoch 拿错了核，误报 20 个格子。 */
  const kd = f.kernels[f.kernels.length - 1].d;
  const isNested = Array.isArray(kd[0]) && Array.isArray(kd[0][0]);
  const kerOf = function (c) {
    if (!isNested) return kd;
    return (kd.length === f.inp.C) ? kd[c] : kd[0];
  };
  let bad = 0, n = 0;
  for (let oi = 0; oi < oH; oi++) {
    for (let oj = 0; oj < oW; oj++) {
      n++;
      let sum = 0;
      for (let c = 0; c < f.inp.C; c++) {
        const ker = kerOf(c);
        for (let a = 0; a < f.k; a++) {
          for (let b = 0; b < f.k; b++) {
            const r = oi * f.stride - pad + a * dil, cc = oj * f.stride - pad + b * dil;
            let v = 0;
            if (r >= 0 && r < f.inp.H && cc >= 0 && cc < f.inp.W) v = f.inp.d[c][r][cc];
            sum += v * ker[a][b];
          }
        }
      }
      if (Math.abs(f.outMap[oi][oj] - sum) > 1e-9) bad++;
    }
  }
  mapN += n; eMap += bad;
  check('卷积结果矩阵 ' + k + ' = 逐位置按定义重算', bad === 0, n + ' 个格子中 ' + bad + ' 个不符');
});
check('全部卷积结果矩阵都等于定义式重算的结果', eMap === 0, eMap + ' 个不符');
console.log('  复算 ' + mapN + ' 个输出格子（从原图重新开始，越界补零）');

/* ────────────────────────────────────────────────────────────
   五、手算：同心方块与 3×3 全 1 核
   ──────────────────────────────────────────────────────────── */
section('五、手算 · 同心方块 × 全 1 核');
const rBlur = RUNS.blur3;
const pd = rBlur.frames[0].padded;
console.log('  输入（7×7 同心方块）：');
pd[0].forEach(function (row) { console.log('    ' + row.join(' ')); });
/* 左上角 3×3 之和，直接从数据里加，不依赖我对图案的记忆 */
const hand = pd[0][0][0] + pd[0][0][1] + pd[0][0][2] +
             pd[0][1][0] + pd[0][1][1] + pd[0][1][2] +
             pd[0][2][0] + pd[0][2][1] + pd[0][2][2];
check('blur3 输出 (0,0) = 左上 3×3 手算和 ' + hand,
      Math.abs(rBlur.frames[1].step.sum - hand) < 1e-12,
      '引擎 ' + rBlur.frames[1].step.sum);
check('blur3 输出 (0,0) 的手算值 = 35', hand === 35, '实测 ' + hand);
console.log('  左上 3×3 之和 = ' + hand + '　引擎 step.sum = ' + rBlur.frames[1].step.sum);
/* 均值模糊的「模糊」体现在：核全 1 时输出 = 窗口内像素之和，最大值必出现在
   全是 8 的中圈交界处，而中心内芯（全 1）处的输出一定最小 */
const endBlur = rBlur.frames[rBlur.frames.length - 1];
check('blur3 的输出值域 = [9, 44]',
      rBlur.result.outMin === 9 && rBlur.result.outMax === 44,
      '实测 [' + rBlur.result.outMin + ', ' + rBlur.result.outMax + ']');
console.log('  输出值域 [' + rBlur.result.outMin + ', ' + rBlur.result.outMax + ']' +
            '　（全 1 核不改变数值只求和，最小值 9 = 3×3 全是 1）');

/* ────────────────────────────────────────────────────────────
   六、结构判据：Sobel 横竖轴互为转置
   ──────────────────────────────────────────────────────────── */
section('六、结构判据 · 对称性与转置');
/* 中心（反）对称检查：把矩阵转 180°，看是否等于自身（或自身的相反数）。
   这类判据完全不用知道卷积怎么实现的 —— 只看输出满不满足一个必然的形状。 */
function centerSym(a, negate) {
  const n = a.length, m = a[0].length;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const v = a[i][j], w = a[n - 1 - i][m - 1 - j];
      if (Math.abs(negate ? v + w : v - w) > 1e-9) bad++;
    }
  }
  return bad;
}
const lastOf = function (k) {
  const F = RUNS[k].frames;
  return F[F.length - 1].outMap;
};
/* 拉普拉斯核与全 1 核都是中心对称的，输入同心方块也是中心对称的 →
   输出必然中心对称。 */
const badEdge = centerSym(lastOf('edge'), false);
const badBlur = centerSym(lastOf('blur3'), false);
check('edge（拉普拉斯核）的输出中心对称', badEdge === 0, badEdge + ' 个格子不满足');
check('blur3（全 1 核）的输出中心对称', badBlur === 0, badBlur + ' 个格子不满足');
console.log('  中心对称校验：edge ' + badEdge + ' 处不符，blur3 ' + badBlur + ' 处不符');

/* 用引擎的 conv2d（公开 API）配「sobelX 核的转置」再算一遍。
   如果索引里有一处横竖写反，这一步的结果就不会是原输出的转置。 */
const KX = kerMat(RUNS.sobelX.frames[RUNS.sobelX.frames.length - 1], 0);
const KY = [0, 1, 2].map(function (i) { return [0, 1, 2].map(function (j) { return KX[j][i]; }); });
let kT = true;
for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (KX[a][b] !== KY[b][a]) kT = false;
check('转置核确实是原核的转置', kT, J(KX) + ' → ' + J(KY));
const fSobel = RUNS.sobelX.frames[RUNS.sobelX.frames.length - 1];
const rfT = E.conv2d(fSobel.inp, [{ name: 'T', d: [KY] }], { stride: 1, pad: 0, dil: 1 });
const omT = rfT.outs[0].d;
/* Sobel 核是反对称的（核 = −核转置），配对称输入 → 输出必然中心反对称 */
const badAnti = centerSym(omT, true);
check('转置核的输出中心反对称（Sobel 核反对称 × 对称输入）', badAnti === 0, badAnti + ' 个格子不满足');
/* 核心判据：sobelX 的输出必须等于「转置核输出」的转置 */
const omX = fSobel.outMap;
let tBad = 0, tN = 0;
for (let i = 0; i < omX.length; i++) {
  for (let j = 0; j < omX[i].length; j++) {
    tN++;
    if (Math.abs(omX[i][j] - omT[j][i]) > 1e-9) tBad++;
  }
}
check('sobelX 的输出 = 转置核输出的转置（' + tN + ' 个格子）', tBad === 0, tBad + ' 个不符');
console.log('  Sobel 横轴核与它的转置分别跑一遍，' + tN + ' 个格子互为转置，' + tBad + ' 处不符');
console.log('  sobelX 输出：');
omX.forEach(function (row) { console.log('    ' + row.map(function (v) { return String(v).padStart(4); }).join('')); });
/* 拉普拉斯核的系数和为 0 —— 平坦区域响应必须为 0 */
const KL = E.PRESETS.edge.kernels[0].d[0];
const lSum = KL.reduce(function (a, row) { return a + row.reduce(function (x, v) { return x + v; }, 0); }, 0);
check('拉普拉斯核的系数和为 0（平坦区域响应为 0）', lSum === 0, '和为 ' + lSum);
/* 用一块纯色图喂拉普拉斯核：输出必须全为 0 */
const flat = E.zeros(1, 5, 5, 7);
const rf = E.conv2d({ C: 1, H: 5, W: 5, d: [flat[0]] }, [{ name: 'lap', d: [KL] }], { stride: 1, pad: 0, dil: 1 });
let flatMax = 0;
rf.outs[0].d.forEach(function (row) { row.forEach(function (v) { flatMax = Math.max(flatMax, Math.abs(v)); }); });
check('纯色图过拉普拉斯核，输出全为 0', flatMax < 1e-12, '最大绝对值 ' + flatMax);
console.log('  5×5 纯色图（全 7）过拉普拉斯核，输出最大绝对值 = ' + flatMax + '　← 平坦区不产生边缘');

/* ────────────────────────────────────────────────────────────
   七、池化的定义式复算
   ──────────────────────────────────────────────────────────── */
section('七、池化 · 手算对账');
let ePool = 0, poolN = 0;
['poolMax', 'poolAvg'].forEach(function (k) {
  const run = RUNS[k];
  const f = run.frames[run.frames.length - 1];
  const inp = f.inp.d[0], kk = E.PRESETS[k].pool, st = f.stride;
  const oH = run.result.outH, oW = run.result.outW;
  let bad = 0;
  for (let oi = 0; oi < oH; oi++) {
    for (let oj = 0; oj < oW; oj++) {
      poolN++;
      const win = [];
      for (let a = 0; a < kk; a++) for (let b = 0; b < kk; b++) win.push(inp[oi * st + a][oj * st + b]);
      const want = f.poolMode === 'max' ? Math.max.apply(null, win)
                 : win.reduce(function (x, v) { return x + v; }, 0) / win.length;
      if (Math.abs(f.outMap[oi][oj] - want) > 1e-12) { bad++; ePool++; }
    }
  }
  /* 池化的 result 不带 outMin/outMax（卷积才有），自己扫一遍 */
  let mn = Infinity, mx = -Infinity;
  f.outMap.forEach(function (row) {
    row.forEach(function (v) { mn = Math.min(mn, v); mx = Math.max(mx, v); });
  });
  check(k + ' 每个输出 = 窗口的' + (f.poolMode === 'max' ? '最大值' : '平均值'),
        bad === 0, oH * oW + ' 个格子中 ' + bad + ' 个不符');
  console.log('  ' + k.padEnd(9) + ' 窗口 ' + kk + '×' + kk + ' 步长 ' + st +
              '　输出 ' + oH + '×' + oW + '　值域 [' + mn + ', ' + mx + ']');
});
check('池化输出全部符合定义式（最大/平均）', ePool === 0, poolN + ' 个格子中 ' + ePool + ' 个不符');
/* 最大值池化的输出必然 ≥ 平均池化（同一窗口内最大值 ≥ 平均值） */
const emax = RUNS.poolMax.frames[RUNS.poolMax.frames.length - 1].outMap;
const eavg = RUNS.poolAvg.frames[RUNS.poolAvg.frames.length - 1].outMap;
let maxGEavg = true;
for (let i = 0; i < emax.length; i++) {
  for (let j = 0; j < emax[i].length; j++) if (emax[i][j] < eavg[i][j] - 1e-12) maxGEavg = false;
}
check('最大池化的每个输出 ≥ 平均池化（同一窗口）', maxGEavg);
console.log('  最大池化的每个格子都不小于平均池化 —— 这是「max ≥ mean」的直接体现');

/* ────────────────────────────────────────────────────────────
   八、多通道与多核
   ──────────────────────────────────────────────────────────── */
section('八、多通道与多核');
const rTwo = RUNS.twoch;
check('twoch 输入通道数 = 2', rTwo.result.inC === 2);
check('twoch 输出通道数 = 1（多通道被求和）', rTwo.result.outC === 1, '实测 ' + rTwo.result.outC);
/* 多通道：总和必须是各通道之和 */
const slTwo = rTwo.frames.filter(function (f) { return f.phase === 'slide'; })[0];
const sumOfChan = slTwo.step.chan.reduce(function (a, ch) { return a + ch.sum; }, 0);
check('twoch 的单步总和 = 两通道之和', Math.abs(slTwo.step.sum - sumOfChan) < 1e-9,
      slTwo.step.sum + ' vs ' + sumOfChan);
console.log('  twoch 单步：通道和 ' + J(slTwo.step.chan.map(function (c) { return Number(c.sum.toFixed(3)); })) +
            '　总和 ' + slTwo.step.sum.toFixed(4));
const rMulti = RUNS.multik;
check('multik 预设带 2 个核', E.PRESETS.multik.kernels.length === 2);
check('multik 的帧里记录了当前是第几个核',
      rMulti.frames.some(function (f) { return f.step && f.step.kernelName; }));
const kn = {};
rMulti.frames.forEach(function (f) {
  if (f.step && f.step.kernelName) kn[f.step.kernelName] = (kn[f.step.kernelName] || 0) + 1;
});
check('multik 的两个核都被走到过', Object.keys(kn).length === 2, Object.keys(kn).join(' / '));
console.log('  multik 各核被访问次数：' + J(kn));
Object.keys(kn).forEach(function (name) {
  check('multik 核「' + name + '」被访问 oH×oW 次', kn[name] === rMulti.result.outH * rMulti.result.outW,
        kn[name] + ' vs ' + rMulti.result.outH * rMulti.result.outW);
});

/* ────────────────────────────────────────────────────────────
   九、归一化与感受野
   ──────────────────────────────────────────────────────────── */
section('九、归一化与感受野');
/* normalize 不是「把矩阵归一化后返回矩阵」，而是一个**值→系数**的映射器：
     { min, max, flat, get(v) }   get(v) = (v − min) / (max − min)
   一开始我按 get(i,j) 调用，把行号当成了数值 —— 实测 get(0,0)=0、get(1,0)=0.1，
   看着像「引擎算错了」，其实是我用错了签名。看源码后才知道 get 只吃一个数。 */
const nRaw = E.normalize([[0, 5], [10, 2]]);
check('normalize 返回 {min, max, flat, get}',
      nRaw.min === 0 && nRaw.max === 10 && nRaw.flat === false && typeof nRaw.get === 'function',
      'min=' + nRaw.min + ' max=' + nRaw.max + ' flat=' + nRaw.flat);
check('归一化：min → 0', nRaw.get(0) === 0, '实测 ' + nRaw.get(0));
check('归一化：5 → 0.5（手算 5/10）', nRaw.get(5) === 0.5, '实测 ' + nRaw.get(5));
check('归一化：max → 1', nRaw.get(10) === 1, '实测 ' + nRaw.get(10));
check('归一化：2 → 0.2（手算）', Math.abs(nRaw.get(2) - 0.2) < 1e-15, '实测 ' + nRaw.get(2));
check('归一化保持序关系（2 < 5 < 10）', nRaw.get(2) < nRaw.get(5) && nRaw.get(5) < nRaw.get(10));
/* 边界情形：整个矩阵只有一个值时 mx === mn，除法会炸 —— 引擎必须兜住这种情况 */
const nFlat = E.normalize([[3, 3], [3, 3]]);
check('常量矩阵：flat = true 且 get 恒返回 0.5', nFlat.flat === true && nFlat.get(3) === 0.5,
      'flat=' + nFlat.flat + ' get(3)=' + nFlat.get(3));
console.log('  normalize([[0,5],[10,2]]) → get: 0→' + nRaw.get(0) + ' 5→' + nRaw.get(5) +
            ' 10→' + nRaw.get(10) + ' 2→' + nRaw.get(2));
console.log('  常量矩阵走 flat 分支：get 恒返回 0.5（避免除零）');
/* 感受野：逐层累加 rf = rf + (k−1)·jump，jump 逐层乘上步长 */
const rfOut = E.receptiveField([{ k: 3, s: 1 }, { k: 3, s: 1 }, { k: 3, s: 1 }]);
check('三层 3×3 卷积的感受野 = 7', rfOut.rf === 7, J(rfOut));
const rfOut2 = E.receptiveField([{ k: 3, s: 1 }, { k: 3, s: 2 }]);
check('两层（k3s1 + k3s2）感受野 = 5', rfOut2.rf === 5, J(rfOut2));
const rfHand = 1 + (3 - 1) * 1 + (3 - 1) * 1 + (3 - 1) * 1;
check('手算：1 + 2 + 2 + 2 = 7', rfHand === rfOut.rf, rfHand + ' vs ' + rfOut.rf);
console.log('  receptiveField(三层 3×3) = ' + rfOut.rf + '　jump=' + rfOut.jump +
            '　逐层 ' + J(rfOut.track.map(function (t) { return t.rf; })));

if (FAILS.length) {
  console.log('\n=== 失败明细 ===');
  FAILS.slice(0, 40).forEach(function (s) { console.log('  ✘ ' + s); });
}
console.log('\n通过 ' + PASS + '，失败 ' + FAIL);
/* 两种跑法都要支持：
     直接 node case-conv.js —— 自己跑，按失败数给退出码；
     被 run-tests.js require 进来 —— 把结果交出去，绝不能 exit（否则会把总控一起杀掉）。 */
if (require.main === module) process.exit(FAIL ? 1 : 0);
module.exports = { pass: PASS, fail: FAIL, name: '卷积网络 conv.js' };

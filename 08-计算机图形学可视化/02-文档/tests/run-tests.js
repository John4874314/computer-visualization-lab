/**
 * 计算机图形学可视化 —— 算法层测试套件
 * ============================================================
 * 用 Node + vm 直接加载算法文件（不依赖浏览器），验证：
 *   一、几何基础：边函数、有向面积、绕向规整、重心坐标
 *   二、光栅化：覆盖面积收敛、绕向无关性、左上规则不重叠
 *   三、贝塞尔：两种求值方式一致性、端点插值、自适应细分单调性
 *   四、光照：Lambert 定律、高光幂次、Blinn 与 Phong 的差异
 *   五、深度缓冲：顺序无关性、遮挡计数、越界保护
 *
 * 关键定量结论（可手工推演）：
 *   直角三角形 (8,6)-(40,6)-(8,30) 面积 = 32×24/2 = 384
 *   中心采样下覆盖像素数应落在 384 附近，误差 < 3%
 *   10×10 正方形由两个三角形拼成，总覆盖必须恰好 100，重叠必须为 0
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
  const sb = {
    window: {}, console, Math, JSON, Array, Object, String, Number,
    isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ALGO_DIR, file), 'utf8'), sb, { filename: file });
  return sb.window;
}

const R = loadModule('raster.js').RasterAlgorithms;
const B = loadModule('bezier.js').BezierAlgorithms;
const L = loadModule('light.js').LightAlgorithms;

/* ============================================================
   一、几何基础
   ============================================================ */
section('一、几何基础');

(function () {
  /* 边函数：左侧为正 */
  const e = R.edgeFn(0, 0, 10, 0, 5, 5);
  check('边函数：点在边左侧为正', e === 50, '得到 ' + e);

  const e2 = R.edgeFn(0, 0, 10, 0, 5, -5);
  check('边函数：点在边右侧为负', e2 === -50, '得到 ' + e2);

  const e3 = R.edgeFn(0, 0, 10, 0, 5, 0);
  check('边函数：点在边上为零', e3 === 0, '得到 ' + e3);

  /* 有向面积 */
  const sa = R.signedArea({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 });
  check('有向面积：逆时针为 50', sa === 50, '得到 ' + sa);

  const sa2 = R.signedArea({ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 });
  check('有向面积：顺时针为 -50', sa2 === -50, '得到 ' + sa2);

  /* 面积恒非负 */
  check('面积函数恒非负', R.area({ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 }) === 50);

  /* 绕向规整 */
  const reversed = R.normalizeWinding(
    { x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 }
  );
  check('绕向规整后面积为正', R.signedArea(reversed[0], reversed[1], reversed[2]) > 0);

  const already = R.normalizeWinding(
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }
  );
  check('绕向正确时保持不变',
    already[0].x === 0 && already[1].x === 10 && already[2].y === 10);

  /* 重心坐标 */
  const bary = R.barycentric(
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, 0, 0
  );
  check('重心坐标：顶点处为 (1,0,0)',
    approx(bary.l0, 1) && approx(bary.l1, 0) && approx(bary.l2, 0),
    JSON.stringify(bary));

  const baryC = R.barycentric(
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, 10 / 3, 10 / 3
  );
  check('重心坐标：重心处三者均为 1/3',
    approx(baryC.l0, 1 / 3, 1e-9) && approx(baryC.l1, 1 / 3, 1e-9) && approx(baryC.l2, 1 / 3, 1e-9));

  const barySum = baryC.l0 + baryC.l1 + baryC.l2;
  check('重心坐标：三者之和恒为 1', approx(barySum, 1, 1e-12), '和 = ' + barySum);

  /* 退化三角形 */
  const deg = R.barycentric(
    { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 10 }, 3, 3
  );
  check('退化三角形：标记 degenerate', deg.degenerate === true);
})();

/* ---------- 包围盒 ---------- */
(function () {
  const bb = R.boundingBox(
    { x: 8, y: 6 }, { x: 40, y: 6 }, { x: 8, y: 30 }, 48, 36
  );
  check('包围盒：x 范围 8..40', bb.x0 === 8 && bb.x1 === 40, JSON.stringify(bb));
  check('包围盒：y 范围 6..30', bb.y0 === 6 && bb.y1 === 30);

  const clipped = R.boundingBox(
    { x: -10, y: -10 }, { x: 100, y: 5 }, { x: 5, y: 100 }, 48, 36
  );
  check('包围盒：越界坐标被裁剪到网格内',
    clipped.x0 === 0 && clipped.y0 === 0 && clipped.x1 === 47 && clipped.y1 === 35,
    JSON.stringify(clipped));
})();

/* ============================================================
   二、光栅化
   ============================================================ */
section('二、光栅化');

(function () {
  /* 直角三角形面积 384 */
  const p0 = { x: 8, y: 6 }, p1 = { x: 40, y: 6 }, p2 = { x: 8, y: 30 };
  check('三角形面积 = 384', R.area(p0, p1, p2) === 384);

  const res = R.rasterizeAll(p0, p1, p2, { w: 48, h: 36 });
  check('单采样：覆盖像素数落在 384 附近（±3%）',
    Math.abs(res.result.covered - 384) / 384 < 0.03,
    '实际 ' + res.result.covered);

  check('单采样：覆盖率之和等于覆盖像素数',
    res.result.covSum === res.result.covered,
    res.result.covSum + ' vs ' + res.result.covered);

  /* 绕向无关性：顶点顺序打乱，结果必须一致 */
  const rev = R.rasterizeAll(p0, p2, p1, { w: 48, h: 36 });
  check('绕向无关：逆序顶点得到相同覆盖数',
    rev.result.covered === res.result.covered,
    rev.result.covered + ' vs ' + res.result.covered);

  /* 全在网格外的三角形 */
  const outside = R.rasterizeAll(
    { x: -50, y: -50 }, { x: -10, y: -50 }, { x: -50, y: -10 }, { w: 48, h: 36 }
  );
  check('完全越界的三角形：一个像素都不覆盖', outside.result.covered === 0);

  /* 零面积三角形 */
  const zero = R.rasterizeAll(
    { x: 5, y: 5 }, { x: 10, y: 10 }, { x: 15, y: 15 }, { w: 48, h: 36 }
  );
  check('退化三角形（三点共线）：覆盖为 0', zero.result.covered === 0,
    '得到 ' + zero.result.covered);
})();

/* ---------- 多重采样 ---------- */
(function () {
  const p0 = { x: 6, y: 28 }, p1 = { x: 44, y: 8 }, p2 = { x: 42, y: 14 };
  const theory = R.area(p0, p1, p2);

  const s1 = R.rasterizeAll(p0, p1, p2, { w: 48, h: 36 });
  const s4 = R.rasterizeAll(p0, p1, p2, {
    w: 48, h: 36, samples: R.sampleOffsets(4)
  });

  check('4×4 采样：误差小于单采样',
    s4.result.error < s1.result.error,
    'AA ' + (s4.result.error * 100).toFixed(2) + '% vs 单采样 ' + (s1.result.error * 100).toFixed(2) + '%');

  check('4×4 采样：覆盖面积和更接近理论面积',
    Math.abs(s4.result.covSum - theory) < Math.abs(s1.result.covSum - theory),
    s4.result.covSum.toFixed(2) + ' vs ' + s1.result.covSum.toFixed(2) + '（理论 ' + theory.toFixed(2) + '）');

  /* 子采样点应全部落在 [0,1) 内，且数量为 n² */
  const off2 = R.sampleOffsets(2);
  check('2×2 采样点数量为 4', off2.length === 4);
  const off4 = R.sampleOffsets(4);
  check('4×4 采样点数量为 16', off4.length === 16);
  check('采样点全部落在像素内 [0,1)',
    off4.every(s => s.x >= 0 && s.x < 1 && s.y >= 0 && s.y < 1));

  /* 覆盖率必须是 0..1 */
  const cov = R.coverageAt(p0, p1, p2, 10, 20, off4);
  check('覆盖率落在 [0,1]', cov >= 0 && cov <= 1, '得到 ' + cov);

  /* 颜色混合 */
  const blendHalf = R.blend([255, 255, 255], [0, 0, 0], 0.5);
  check('混合：黑与白各半得中灰',
    blendHalf[0] === 128 || blendHalf[0] === 127,
    JSON.stringify(blendHalf));

  const blendNone = R.blend([255, 255, 255], [0, 0, 0], 0);
  check('混合：覆盖率 0 时保持背景色', blendNone[0] === 255);

  const blendFull = R.blend([255, 255, 255], [0, 0, 0], 1);
  check('混合：覆盖率 1 时完全取前景色', blendFull[0] === 0);
})();

/* ---------- 左上规则：共享边不重叠 ---------- */
(function () {
  /* 10×10 正方形拆成两个三角形，公共边是主对角线 */
  const T1 = { p0: { x: 0, y: 0 }, p1: { x: 10, y: 0 }, p2: { x: 10, y: 10 } };
  const T2 = { p0: { x: 0, y: 0 }, p1: { x: 10, y: 10 }, p2: { x: 0, y: 10 } };

  const r1 = R.rasterizeAll(T1.p0, T1.p1, T1.p2, { w: 12, h: 12 });
  const r2 = R.rasterizeAll(T2.p0, T2.p1, T2.p2, { w: 12, h: 12 });

  /* 收集两个三角形各自覆盖的像素集合 */
  const set1 = new Set(r1.frames.map(f => f.x + ',' + f.y));
  const set2 = new Set(r2.frames.map(f => f.x + ',' + f.y));

  let inter = 0;
  set1.forEach(k => { if (set2.has(k)) inter++; });

  const union = new Set([...set1, ...set2]);

  check('左上规则：两个三角形拼成的正方形恰好覆盖 100 像素',
    union.size === 100,
    '并集 ' + union.size);
  check('左上规则：共享边上没有任何像素被画两次',
    inter === 0,
    '重叠 ' + inter + ' 个');

  /* 若关掉左上规则，公共边上的像素会被两边都收下 */
  const diagPixels = [];
  for (let i = 0; i < 10; i++) diagPixels.push([i, i]);

  let noRuleDup = 0;
  diagPixels.forEach(([x, y]) => {
    if (R.isInside(T1.p0, T1.p1, T1.p2, x + 0.5, y + 0.5, false) &&
        R.isInside(T2.p0, T2.p1, T2.p2, x + 0.5, y + 0.5, false)) {
      noRuleDup++;
    }
  });

  check('关掉左上规则后，对角线上的像素会被两个三角形重复判定',
    noRuleDup === 10,
    '重复 ' + noRuleDup + ' 个');
})();

/* ---------- 帧序列完整性 ---------- */
(function () {
  const p0 = { x: 8, y: 6 }, p1 = { x: 40, y: 6 }, p2 = { x: 8, y: 30 };

  /* 手动推 generator */
  const gen = R.rasterizeTriangle(p0, p1, p2, { w: 48, h: 36 });
  const msgs = [];
  let r = gen.next();
  while (!r.done) {
    msgs.push(r.value);
    r = gen.next();
  }

  check('generator 能独立推进并产出帧', msgs.length > 0, '共 ' + msgs.length + ' 帧');
  check('每帧都带 x / y / cov 字段',
    msgs.every(m => typeof m.x === 'number' && typeof m.y === 'number' && typeof m.cov === 'number'));
  /* skipEmpty 跳过空像素后，frame 编号会有跳跃，所以只要求严格递增 */
  check('帧序号严格递增（skipEmpty 允许跳号）',
    msgs.every((m, i) => i === 0 || m.frame > msgs[i - 1].frame),
    '首帧 ' + msgs[0].frame + '，末帧 ' + msgs[msgs.length - 1].frame);
  check('所有帧的覆盖率都 > 0（skipEmpty 默认开）',
    msgs.every(m => m.cov > 0));

  /* 关掉 skipEmpty 后帧序号应当是连续的 0..n-1 */
  const genFull = R.rasterizeTriangle(p0, p1, p2, { w: 48, h: 36, skipEmpty: false });
  const full = [];
  let r2 = genFull.next();
  while (!r2.done) { full.push(r2.value); r2 = genFull.next(); }
  check('关掉 skipEmpty 后帧序号连续且包含空像素',
    full.length > msgs.length && full.every((m, i) => m.frame === i && m.frame === m.frame),
    '全量 ' + full.length + ' 帧 vs 跳过 ' + msgs.length + ' 帧');
  check('关掉 skipEmpty 后能观察到覆盖率为 0 的帧',
    full.some(m => m.cov === 0));
})();

/* ============================================================
   三、贝塞尔曲线
   ============================================================ */
section('三、贝塞尔曲线');

(function () {
  /* 端点插值：t=0 取首控制点，t=1 取末控制点 */
  const cubic = [
    { x: 0, y: 0 }, { x: 30, y: 60 }, { x: 70, y: -20 }, { x: 100, y: 40 }
  ];

  const at0 = B.deCasteljau(cubic, 0).point;
  check('de Casteljau：t=0 落在首控制点',
    approx(at0.x, 0) && approx(at0.y, 0), JSON.stringify(at0));

  const at1 = B.deCasteljau(cubic, 1).point;
  check('de Casteljau：t=1 落在末控制点',
    approx(at1.x, 100) && approx(at1.y, 40), JSON.stringify(at1));

  /* 两种求值方式一致 —— 这是最重要的一条交叉验证 */
  let maxDiff = 0;
  for (let i = 0; i <= 100; i++) {
    const t = i / 100;
    const dc = B.deCasteljau(cubic, t).point;
    const bp = B.bernsteinPoint(cubic, t);
    maxDiff = Math.max(maxDiff, Math.abs(dc.x - bp.x), Math.abs(dc.y - bp.y));
  }
  check('de Casteljau 与 Bernstein 在 101 个采样点上一致',
    maxDiff < 1e-10,
    '最大偏差 ' + maxDiff.toExponential(2));

  /* 高阶曲线也要一致 */
  const quintic = [
    { x: 0, y: 0 }, { x: 10, y: 50 }, { x: 30, y: -30 },
    { x: 60, y: 80 }, { x: 80, y: -10 }, { x: 100, y: 30 }
  ];
  let maxDiff5 = 0;
  for (let i = 0; i <= 50; i++) {
    const t = i / 50;
    const dc = B.deCasteljau(quintic, t).point;
    const bp = B.bernsteinPoint(quintic, t);
    maxDiff5 = Math.max(maxDiff5, Math.abs(dc.x - bp.x), Math.abs(dc.y - bp.y));
  }
  check('五次曲线：两种求值方式同样一致',
    maxDiff5 < 1e-9,
    '最大偏差 ' + maxDiff5.toExponential(2));

  /* Bernstein 基函数之和恒为 1（单位分解性质） */
  let sumOk = true;
  for (let n = 1; n <= 6; n++) {
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      let s = 0;
      for (let k = 0; k <= n; k++) s += B.bernstein(k, n, t);
      if (!approx(s, 1, 1e-9)) { sumOk = false; }
    }
  }
  check('Bernstein 基函数之和恒为 1（所有阶 1..6）', sumOk);

  /* 二项式系数 */
  check('二项式系数 C(4,2) = 6', B.binomial(4, 2) === 6);
  check('二项式系数 C(6,3) = 20', B.binomial(6, 3) === 20);
  check('二项式系数 C(5,0) = 1', B.binomial(5, 0) === 1);

  /* 共线控制点 → 曲线是直线 */
  const line = [
    { x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }, { x: 30, y: 30 }
  ];
  const mid = B.deCasteljau(line, 0.37).point;
  check('共线控制点：曲线退化为直线（y = x）',
    approx(mid.x, mid.y, 1e-9), JSON.stringify(mid));

  /* 插值层结构 */
  const dc = B.deCasteljau(cubic, 0.5);
  check('de Casteljau 层数 = 控制点数（4 点 → 4 层）',
    dc.levels.length === 4, '得到 ' + dc.levels.length);
  check('第 0 层就是原始控制点',
    dc.levels[0].length === 4 && dc.levels[0][0].x === 0);
  check('最后一层只剩一个点', dc.levels[3].length === 1);

  /* 层内点数递减 */
  let decOk = true;
  for (let i = 1; i < dc.levels.length; i++) {
    if (dc.levels[i].length !== dc.levels[i - 1].length - 1) decOk = false;
  }
  check('插值层每层点数减一', decOk);
})();

/* ---------- 曲线分割 ---------- */
(function () {
  const cubic = [
    { x: 0, y: 0 }, { x: 30, y: 60 }, { x: 70, y: -20 }, { x: 100, y: 40 }
  ];

  const halves = B.splitAt(cubic, 0.5);
  check('分割：左段含 4 个控制点', halves.left.length === 4);
  check('分割：右段含 4 个控制点', halves.right.length === 4);
  check('分割：左段起点等于原起点',
    approx(halves.left[0].x, 0) && approx(halves.left[0].y, 0));
  check('分割：右段终点等于原终点',
    approx(halves.right[3].x, 100) && approx(halves.right[3].y, 40));

  /* 左段在 t=1 与右段在 t=0 应当重合于分割点 */
  const leftEnd = B.deCasteljau(halves.left, 1).point;
  const rightStart = B.deCasteljau(halves.right, 0).point;
  check('分割：左段终点与右段起点重合',
    approx(leftEnd.x, rightStart.x, 1e-9) && approx(leftEnd.y, rightStart.y, 1e-9),
    JSON.stringify(leftEnd) + ' vs ' + JSON.stringify(rightStart));

  /* 分割点应等于原曲线在该 t 处的点 */
  const origin = B.deCasteljau(cubic, 0.5).point;
  check('分割：接缝点落在原曲线上',
    approx(leftEnd.x, origin.x, 1e-9) && approx(leftEnd.y, origin.y, 1e-9));
})();

/* ---------- 自适应细分 ---------- */
(function () {
  const flatCurve = [
    { x: 20, y: 80 }, { x: 110, y: 74 }, { x: 190, y: 86 }, { x: 280, y: 80 }
  ];
  const loopy = [
    { x: 60, y: 120 }, { x: 300, y: 20 }, { x: 10, y: 20 }, { x: 250, y: 120 }
  ];

  const fFlat = B.flatten(flatCurve, 0.25);
  const fLoop = B.flatten(loopy, 0.25);

  check('自适应细分：弯曲的曲线需要更多线段',
    fLoop.segments > fFlat.segments,
    '环 ' + fLoop.segments + ' 段 vs 平 ' + fFlat.segments + ' 段');

  /* 容差越小，线段越多 */
  const tight = B.flatten(loopy, 0.05);
  const loose = B.flatten(loopy, 2.0);
  check('自适应细分：容差变小则线段数增加',
    tight.segments > loose.segments,
    '0.05px → ' + tight.segments + ' 段，2.0px → ' + loose.segments + ' 段');

  /* 细分后的折线必须贴合真实曲线 */
  let maxDev = 0;
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    const real = B.deCasteljau(loopy, t).point;
    /* 找折线上离它最近的线段 */
    let best = Infinity;
    for (let j = 1; j < fLoop.points.length; j++) {
      best = Math.min(best, B.distPointSeg(real, fLoop.points[j - 1], fLoop.points[j]));
    }
    maxDev = Math.max(maxDev, best);
  }
  check('自适应细分：折线偏离真实曲线小于容差的两倍',
    maxDev < 0.5,
    '最大偏离 ' + maxDev.toFixed(4) + ' px');

  /* 折线首末点必须与控制点首末点重合 */
  check('扁平化：折线起点等于曲线起点',
    approx(fLoop.points[0].x, 60) && approx(fLoop.points[0].y, 120));
  check('扁平化：折线终点等于曲线终点',
    approx(fLoop.points[fLoop.points.length - 1].x, 250) &&
    approx(fLoop.points[fLoop.points.length - 1].y, 120));

  /* 线段数 = 点数 - 1 */
  check('扁平化：线段数等于点数减一',
    fLoop.segments === fLoop.points.length - 1);

  /* 递归深度有限 */
  check('扁平化：递归深度不超过 18（有上限保护）',
    fLoop.depth <= 18, '深度 ' + fLoop.depth);
})();

/* ---------- 曲线几何量 ---------- */
(function () {
  /* 一条直线：长度应等于端点距离 */
  const line = [
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }
  ];
  const pts = B.sampleUniform(line, 30);
  check('直线长度 = 30', approx(B.polylineLength(pts), 30, 1e-9),
    '得到 ' + B.polylineLength(pts));

  check('均匀采样返回 steps+1 个点', pts.length === 31);

  /* 包围盒 */
  const bb = B.polylineBBox(pts);
  check('包围盒：x 从 0 到 30', approx(bb.x0, 0, 1e-9) && approx(bb.x1, 30, 1e-9));

  /* 切线：直线段切线恒定 */
  const ang = B.tangentAt(line, 0.5);
  check('直线切线角为 0（沿 x 轴）', approx(ang, 0, 1e-3), '得到 ' + ang);

  /* 点到线段距离 */
  check('点到线段距离：垂足在段内',
    approx(B.distPointSeg({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 3, 1e-9));
  check('点到线段距离：垂足在段外（退化为端点距离）',
    approx(B.distPointSeg({ x: 15, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 5, 1e-9));
  check('点到线段距离：零长度线段',
    approx(B.distPointSeg({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 }), 5, 1e-9));
})();

/* ============================================================
   四、光照模型
   ============================================================ */
section('四、光照模型');

(function () {
  /* 向量基础 */
  const n = L.normalize(L.vec(3, 4, 0));
  check('向量归一化：长度变为 1', approx(L.length(n), 1, 1e-12));
  check('向量归一化：(3,4,0) → (0.6,0.8,0)',
    approx(n.x, 0.6, 1e-12) && approx(n.y, 0.8, 1e-12));

  const cr = L.cross(L.vec(1, 0, 0), L.vec(0, 1, 0));
  check('叉积：x̂ × ŷ = ẑ',
    approx(cr.x, 0) && approx(cr.y, 0) && approx(cr.z, 1));

  check('点积：正交向量为 0',
    approx(L.dot(L.vec(1, 0, 0), L.vec(0, 1, 0)), 0));

  /* 零向量归一化要安全返回，不能产生 NaN */
  const zero = L.normalize(L.vec(0, 0, 0));
  check('归一化零向量返回 (0,0,0)，不产生 NaN',
    zero.x === 0 && zero.y === 0 && zero.z === 0);
})();

/* ---------- Lambert 余弦定律 ---------- */
(function () {
  const N = L.vec(0, 0, 1);
  const base = [1, 1, 1];
  const opts = { ka: 0, kd: 0.75, ks: 0, shininess: 32, ambient: 0 };

  /* 光正对法线：漫反射最大 */
  const full = L.phong(N, L.vec(0, 0, 1), L.vec(0, 0, 1), base, opts);
  check('N·L = 1：漫反射达到 kd = 0.75',
    approx(full.diffuse[0], 0.75, 1e-9), '得到 ' + full.diffuse[0]);

  /* 光与法线成 60°：cos60 = 0.5，漫反射减半 */
  const sixty = L.phong(N, L.normalize(L.vec(Math.sin(Math.PI / 3), 0, Math.cos(Math.PI / 3))),
    L.vec(0, 0, 1), base, opts);
  check('N·L = 0.5：漫反射为 0.375',
    approx(sixty.diffuse[0], 0.375, 1e-9), '得到 ' + sixty.diffuse[0]);

  /* 光在背面：漫反射为 0 */
  const back = L.phong(N, L.vec(0, 0, -1), L.vec(0, 0, 1), base, opts);
  check('N·L < 0：漫反射被截断为 0',
    back.diffuse[0] === 0, '得到 ' + back.diffuse[0]);

  /* 环境光与方向无关 */
  const ambOpts = { ka: 0, kd: 0, ks: 0, ambient: 0.2 };
  const a1 = L.phong(N, L.vec(0, 0, 1), L.vec(0, 0, 1), base, ambOpts);
  const a2 = L.phong(N, L.vec(1, 0, 0), L.vec(0, 0, 1), base, ambOpts);
  check('环境光与光源方向无关',
    approx(a1.ambient[0], 0.2) && approx(a2.ambient[0], 0.2));
})();

/* ---------- 高光幂次 ---------- */
(function () {
  const N = L.vec(0, 0, 1);
  const V = L.vec(0, 0, 1);
  const base = [1, 1, 1];

  /* 光、法线、视线共线时，反射向量与视线重合，高光最强 */
  const peak = L.phong(N, L.vec(0, 0, 1), V, base,
    { ka: 0, kd: 0, ks: 0.6, shininess: 32, ambient: 0 });
  check('R·V = 1：高光等于 ks = 0.6',
    approx(peak.specular[0], 0.6, 1e-9), '得到 ' + peak.specular[0]);

  /* 指数越大，偏离一次后的衰减越剧烈 */
  function specAt(shin, angle) {
    const Ld = L.normalize(L.vec(Math.sin(angle), 0, Math.cos(angle)));
    return L.phong(N, Ld, V, base,
      { ka: 0, kd: 0, ks: 1, shininess: shin, ambient: 0 }).specular[0];
  }

  const low = specAt(8, 0.3);
  const high = specAt(64, 0.3);
  check('高光指数越大，同一偏角下高光越弱',
    high < low,
    'shin=8 → ' + low.toFixed(4) + '，shin=64 → ' + high.toFixed(4));

  /* 高光指数翻倍，衰减更强 */
  const s32 = specAt(32, 0.5);
  const s64 = specAt(64, 0.5);
  check('偏角 0.5 rad 处，指数 64 的高光低于指数 32',
    s64 < s32);
})();

/* ---------- Blinn-Phong 与 Phong ---------- */
(function () {
  const N = L.vec(0, 0, 1);
  const V = L.vec(0, 0, 1);
  const base = [0.6, 0.4, 0.9];
  const opts = { ka: 0.15, kd: 0.75, ks: 0.55, shininess: 32, ambient: 0.18 };

  /* 两者在光线正对时应当几乎一致 */
  const p = L.phong(N, L.vec(0, 0, 1), V, base, opts);
  const b = L.blinnPhong(N, L.vec(0, 0, 1), V, base, opts);
  check('光线正对时，Blinn 与 Phong 的高光一致',
    approx(p.specular[0], b.specular[0], 1e-9),
    p.specular[0] + ' vs ' + b.specular[0]);

  /* 掠射角下两者出现差异 —— 这正是选择模型的意义 */
  const graze = L.normalize(L.vec(0.85, 0.15, 0.5));
  const p2 = L.phong(N, graze, V, base, opts);
  const b2 = L.blinnPhong(N, graze, V, base, opts);
  const diff = Math.abs(p2.specular[0] - b2.specular[0]);
  check('掠射角下 Blinn 与 Phong 的高光出现差异',
    diff > 1e-6,
    '差值 ' + diff.toExponential(2));

  /* 两者都必须在 [0,1] 内 */
  check('Phong 输出颜色被钳制在 [0,1]',
    p.color.every(c => c >= 0 && c <= 1));
  check('Blinn 输出颜色被钳制在 [0,1]',
    b2.color.every(c => c >= 0 && c <= 1));

  /* 极端参数也不能溢出 */
  const extreme = L.phong(N, L.vec(0, 0, 1), V, [1, 1, 1],
    { ka: 1, kd: 1, ks: 1, shininess: 1, ambient: 1 });
  check('极端参数下颜色仍被钳制在 1 以内',
    extreme.color.every(c => c <= 1), JSON.stringify(extreme.color));
})();

/* ---------- 球面渲染 ---------- */
(function () {
  const res = L.renderSphere({ w: 120, h: 120, cx: 60, cy: 60, r: 52 });
  const expect = Math.PI * 52 * 52;
  check('球面渲染：像素数接近 πr²（±2%）',
    Math.abs(res.insideCount - expect) / expect < 0.02,
    '实际 ' + res.insideCount + '，理论 ' + Math.round(expect));

  /* 圆外必须返回 null */
  check('球外像素返回 null', L.shadeSphereAt(0, 0, { cx: 60, cy: 60, r: 52 }) === null);

  /* 球心法线应正对镜头 */
  const center = L.shadeSphereAt(59, 59, { cx: 60, cy: 60, r: 52 });
  check('球心像素法线接近 (0,0,1)',
    center && Math.abs(center.normal.z) > 0.9,
    center ? center.normal.z.toFixed(4) : 'null');

  /* 光照不均匀：左上角应比右下角亮（默认光源在左上） */
  const tl = L.shadeSphereAt(30, 40, { cx: 60, cy: 60, r: 52 });
  const br = L.shadeSphereAt(90, 85, { cx: 60, cy: 60, r: 52 });
  const sumTL = tl ? tl.color[0] + tl.color[1] + tl.color[2] : 0;
  const sumBR = br ? br.color[0] + br.color[1] + br.color[2] : 0;
  check('默认光源在左上前方：左上比右下亮',
    sumTL > sumBR,
    '左上 ' + sumTL.toFixed(3) + ' vs 右下 ' + sumBR.toFixed(3));
})();

/* ============================================================
   五、深度缓冲
   ============================================================ */
section('五、深度缓冲');

(function () {
  const buf = L.createDepthBuffer(8, 8);
  check('深度缓冲：初始深度为无穷远',
    buf.depth.every(d => d === Infinity));
  check('深度缓冲：初始颜色为空',
    buf.color.every(c => c === null));

  /* 写入一个像素 */
  const w1 = L.depthTest(buf, 3, 3, 0.5, [1, 0, 0]);
  check('深度测试：空缓冲写入成功', w1.passed === true);
  check('深度测试：写入后深度被更新', buf.depth[3 * 8 + 3] === 0.5);

  /* 更远的被拒绝 */
  const w2 = L.depthTest(buf, 3, 3, 0.8, [0, 1, 0]);
  check('深度测试：更远的像素被拒绝', w2.passed === false);
  check('深度测试：被拒绝时颜色不变',
    buf.color[3 * 8 + 3][0] === 1 && buf.color[3 * 8 + 3][1] === 0);

  /* 更近的覆盖 */
  const w3 = L.depthTest(buf, 3, 3, 0.2, [0, 0, 1]);
  check('深度测试：更近的像素覆盖成功', w3.passed === true);
  check('深度测试：覆盖后颜色更新为蓝色',
    buf.color[3 * 8 + 3][2] === 1);

  /* 越界保护 */
  const oob = L.depthTest(buf, -1, 3, 0.1, [1, 1, 1]);
  check('深度测试：越界坐标被拒绝且标记 outOfBounds',
    oob.passed === false && oob.outOfBounds === true);

  const oob2 = L.depthTest(buf, 100, 100, 0.1, [1, 1, 1]);
  check('深度测试：超上界坐标同样被拒绝', oob2.passed === false);
})();

/* ---------- 顺序无关性（核心结论） ---------- */
(function () {
  /* 两个重叠三角形，一个近一个远 */
  const A = {
    p0: { x: 2, y: 1 }, p1: { x: 20, y: 2 }, p2: { x: 6, y: 18 },
    z: 0.8, color: [1, 0, 0]
  };
  const B = {
    p0: { x: 10, y: 0 }, p1: { x: 22, y: 16 }, p2: { x: 1, y: 12 },
    z: 0.3, color: [0, 0, 1]
  };

  const W = 24, H = 20;

  function drawOrder(first, second) {
    const buf = L.createDepthBuffer(W, H);
    let passF = 0, passS = 0, failS = 0;

    [first, second].forEach((tri, idx) => {
      const px = L.rasterizeSimple(tri, W, H);
      px.forEach(pt => {
        const d = L.depthTest(buf, pt.x, pt.y, tri.z, tri.color);
        if (d.passed) {
          if (idx === 0) passF++; else passS++;
        } else if (idx === 1) {
          failS++;
        }
      });
    });

    return { buf: buf, passF: passF, passS: passS, failS: failS };
  }

  const farFirst = drawOrder(A, B);
  const nearFirst = drawOrder(B, A);

  /* 最终颜色缓冲必须完全一致 */
  let identical = true;
  for (let i = 0; i < W * H; i++) {
    const c1 = farFirst.buf.color[i];
    const c2 = nearFirst.buf.color[i];
    if (c1 === null && c2 === null) continue;
    if (!c1 || !c2) { identical = false; break; }
    if (c1[0] !== c2[0] || c1[1] !== c2[1] || c1[2] !== c2[2]) {
      identical = false;
      break;
    }
  }
  check('深度缓冲：两种绘制顺序得到完全相同的画面', identical);

  /* 最终深度缓冲也必须一致 */
  let depthSame = true;
  for (let i = 0; i < W * H; i++) {
    if (farFirst.buf.depth[i] !== nearFirst.buf.depth[i]) { depthSame = false; break; }
  }
  check('深度缓冲：两种顺序的深度值也完全一致', depthSame);

  /* 先画近的，远的必然大量被拒 */
  check('先近后远：后画的远三角形被拒绝的像素数 > 0',
    nearFirst.failS > 0, '被拒 ' + nearFirst.failS + ' 个');

  /* 先画远的，近的全部通过 */
  check('先远后近：后画的近三角形全部通过',
    farFirst.failS === 0, '被拒 ' + farFirst.failS + ' 个');

  /* 两种顺序下，最终「被近处三角形占据的像素数」必须相同 ——
     这才是顺序无关性真正的作用对象 */
  function countOwned(buf, want) {
    let n = 0;
    for (let i = 0; i < buf.color.length; i++) {
      const c = buf.color[i];
      if (!c) continue;
      if (c[0] === want[0] && c[1] === want[1] && c[2] === want[2]) n++;
    }
    return n;
  }

  const farB = countOwned(farFirst.buf, [0, 0, 1]);
  const nearB = countOwned(nearFirst.buf, [0, 0, 1]);
  check('最终画面里近处三角形占据的像素数，与绘制顺序无关',
    farB === nearB,
    '先远后近 ' + farB + ' vs 先近后远 ' + nearB);

  const farA = countOwned(farFirst.buf, [1, 0, 0]);
  const nearA = countOwned(nearFirst.buf, [1, 0, 0]);
  check('最终画面里远处三角形占据的像素数，也与顺序无关',
    farA === nearA,
    '先远后近 ' + farA + ' vs 先近后远 ' + nearA);
})();

/* ---------- depthDemo ---------- */
(function () {
  /* 先远后近：B 更近，全部通过，A 被 B 覆盖掉一部分 */
  const d = L.depthDemo({ w: 64, h: 48 });
  check('depthDemo：A 全部通过（它是第一个画的）', d.passA > 0);
  check('depthDemo：B 全部通过（它更近）',
    d.passB > 0 && d.failB === 0,
    '通过 ' + d.passB + '，被拒 ' + d.failB);
  check('depthDemo：B 确实覆盖掉了 A 的一部分像素（遮挡发生）',
    d.coveredA > 0, '覆盖 ' + d.coveredA + ' 个');
  check('depthDemo：B 的测试总数等于通过数加被拒数',
    d.passB + d.failB === d.overlap);

  /* 先近后远：A 更远，应当被大面积拒绝 */
  const d2 = L.depthDemo({ w: 64, h: 48, order: 'near-first' });
  check('depthDemo（先近后远）：后画的 A 被拒绝的像素数 > 0',
    d2.failA > 0, '被拒 ' + d2.failA + ' 个');

  /* 两种顺序下，最终画面里 B 占据的像素数必须相同 */
  let b1 = 0, b2 = 0;
  for (let i = 0; i < d.buf.color.length; i++) {
    const c = d.buf.color[i];
    if (c && c[2] === 0.94) b1++;
    const c2 = d2.buf.color[i];
    if (c2 && c2[2] === 0.94) b2++;
  }
  check('depthDemo：两种绘制顺序下，最终 B 占据的像素数相同',
    b1 === b2, '先远后近 ' + b1 + ' vs 先近后远 ' + b2);
})();

/* ---------- 简化光栅化器 ---------- */
(function () {
  const T1 = { p0: { x: 0, y: 0 }, p1: { x: 10, y: 0 }, p2: { x: 10, y: 10 } };
  const px1 = L.rasterizeSimple(T1, 12, 12);

  /* 数学面积 50，但像素中心采样必然有偏差：
     斜边 y=x 上的像素中心恰好落在内侧，会多收一排，得到 55。
     这是光栅化的固有误差，不是 bug —— 用它反过来验证采样方式确实是「像素中心」。 */
  check('rasterizeSimple：像素中心采样得到 55 格（面积 50 + 半行偏差）',
    px1.length === 55, '得到 ' + px1.length);

  check('rasterizeSimple：覆盖数与数学面积的偏差在 15% 以内',
    Math.abs(px1.length - 50) / 50 < 0.15,
    '偏差 ' + ((px1.length - 50) / 50 * 100).toFixed(1) + '%');

  /* 逆序顶点应得到相同的像素集合 */
  const T2 = { p0: { x: 0, y: 0 }, p1: { x: 10, y: 10 }, p2: { x: 10, y: 0 } };
  const px2 = L.rasterizeSimple(T2, 12, 12);
  check('rasterizeSimple：顶点逆序后覆盖数不变', px2.length === px1.length,
    px2.length + ' vs ' + px1.length);

  /* 完全相同的一组坐标，只是顺序不同 */
  const s1 = new Set(px1.map(p => p.x + ',' + p.y));
  const s2 = new Set(px2.map(p => p.x + ',' + p.y));
  let same = s1.size === s2.size;
  if (same) { s1.forEach(k => { if (!s2.has(k)) same = false; }); }
  check('rasterizeSimple：顶点逆序后覆盖的像素集合完全相同', same);

  /* 越界三角形不崩 */
  const T3 = { p0: { x: -50, y: -50 }, p1: { x: -10, y: -50 }, p2: { x: -50, y: -10 } };
  const px3 = L.rasterizeSimple(T3, 12, 12);
  check('rasterizeSimple：完全越界返回空数组', px3.length === 0);
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(60));
console.log('测试结果：' + pass + ' 通过，' + fail + ' 失败');
console.log('='.repeat(60));

if (fail > 0) {
  console.log('\n失败项：');
  failures.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  process.exit(1);
} else {
  console.log('\n全部通过 ✓');
  process.exit(0);
}

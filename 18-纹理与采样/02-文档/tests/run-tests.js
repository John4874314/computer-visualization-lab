/**
 * 纹理与采样可视化 —— 测试套件
 * ============================================================
 * 验证：
 *   一、纹理工具：棋盘生成、texel 取值、边界 clamp
 *   二、三种采样：最近邻、双线性、三线性的正确性
 *   三、mipmap：链的层数、每层平均、LOD 计算
 *   四、WRAP 模式与 UV 映射
 *   五、质量指标：三种过滤的粗糙度对比（核心结论）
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
  isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp,
  Uint8ClampedArray
};
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(
  fs.readFileSync(path.join(ALGO_DIR, 'texture.js'), 'utf8'),
  sb, { filename: 'texture.js' }
);
const T = sb.window.TextureAlgorithms;

/* 标准测试纹理：64×64、8×8 棋格 */
const TEX = T.makeCheckerboard(64, 8, [255, 255, 255], [0, 0, 0]);

/* ============================================================
   一、纹理工具
   ============================================================ */
section('一、纹理工具');

(function () {
  check('纹理是 64×64', TEX.width === 64 && TEX.height === 64,
    TEX.width + '×' + TEX.height);
  check('数据长度 = 64×64×4', TEX.data.length === 64 * 64 * 4,
    String(TEX.data.length));

  /* 第一个棋格（左上）应当是白色 */
  const c0 = T.texel(TEX, 0, 0);
  check('左上角是白色', c0[0] === 255 && c0[1] === 255 && c0[2] === 255,
    JSON.stringify(c0));

  /* 棋格大小 64/8 = 8，所以 (8,0) 是第二个格子（黑色） */
  const c1 = T.texel(TEX, 8, 0);
  check('第二格是黑色', c1[0] === 0 && c1[1] === 0 && c1[2] === 0,
    JSON.stringify(c1));

  const c2 = T.texel(TEX, 16, 0);
  check('第三格又是白色', c2[0] === 255, JSON.stringify(c2));
})();

(function () {
  /* 边界 clamp：越界取边上 */
  const cl = T.texel(TEX, -5, 0);
  check('x 负越界取第 0 列', cl[0] === 255, JSON.stringify(cl));

  const cr = T.texel(TEX, 999, 0);
  const edge = T.texel(TEX, 63, 0);
  check('x 超界取最后一列', cr[0] === edge[0],
    cr[0] + ' vs ' + edge[0]);

  const cd = T.texel(TEX, 0, 999);
  const edgeD = T.texel(TEX, 0, 63);
  check('y 超界取最后一行', cd[0] === edgeD[0],
    cd[0] + ' vs ' + edgeD[0]);
})();

/* ============================================================
   二、三种采样
   ============================================================ */
section('二、三种采样');

(function () {
  /* 最近邻：格子中心取到的是纯色 */
  const c = T.sampleNearest(TEX, 0.5, 0.5);   /* UV 中心 */
  /* UV 0.5 → x = 32 → 第 4 格（32/8=4），(4,4) 和为 8 偶 → 白 */
  check('最近邻取到纯色（非白即黑）',
    (c[0] === 255 && c[1] === 255) || (c[0] === 0 && c[1] === 0),
    JSON.stringify(c));
})();

(function () {
  /* 双线性：在格子边界上应当得到一个中间值 */
  /* 边界在 u = 8/64 = 0.125 */
  const c = T.sampleBilinear(TEX, 0.125, 0.0625);

  console.log('  双线性在黑白边界上取到: ' + JSON.stringify(c.slice(0, 3)));

  /* 中间值应当在 0 和 255 之间 —— 这就是「糊」的来源 */
  check('双线性在边界上产生中间值',
    c[0] > 0 && c[0] < 255,
    String(c[0]));
})();

(function () {
  /* 纯色区域上，三种采样应当一致 */
  const white = T.makeCheckerboard(16, 1, [120, 130, 140], [120, 130, 140]);
  const n = T.sampleNearest(white, 0.5, 0.5);
  const b = T.sampleBilinear(white, 0.5, 0.5);

  check('纯色纹理上最近邻 = 双线性',
    n[0] === b[0] && n[1] === b[1] && n[2] === b[2],
    JSON.stringify(n) + ' vs ' + JSON.stringify(b));
  check('纯色值正确', n[0] === 120 && n[1] === 130 && n[2] === 140,
    JSON.stringify(n.slice(0, 3)));
})();

/* ============================================================
   三、mipmap
   ============================================================ */
section('三、mipmap');

(function () {
  const chain = T.buildMipChain(TEX);

  console.log('  mip 链层数: ' + chain.length);
  chain.forEach(function (t, i) {
    console.log('    第 ' + i + ' 层: ' + t.width + '×' + t.height);
  });

  /* 64 → 32 → 16 → 8 → 4 → 2 → 1，共 7 层 */
  check('链有 7 层', chain.length === 7, String(chain.length));
  check('第 0 层是 64×64', chain[0].width === 64, String(chain[0].width));
  check('第 1 层是 32×32', chain[1].width === 32, String(chain[1].width));
  check('最后一层是 1×1', chain[6].width === 1, String(chain[6].width));

  /* 每层是上一层的一半 */
  let ok = true;
  for (let i = 1; i < chain.length; i++) {
    if (chain[i].width !== Math.max(1, chain[i - 1].width >> 1)) ok = false;
  }
  check('每层边长是上层一半', ok);
})();

(function () {
  /* mip 的总数据量 ≈ 原来的 4/3 */
  const chain = T.buildMipChain(TEX);
  let total = 0;
  chain.forEach(function (t) { total += t.width * t.height; });
  const base = 64 * 64;
  const ratio = total / base;

  console.log('  mip 链总像素 ' + total + '，原图 ' + base +
    '，倍数 ' + ratio.toFixed(3));

  /* 1 + 1/4 + 1/16 + ... = 4/3 ≈ 1.333 */
  check('总数据量约 1.33 倍', approx(ratio, 4 / 3, 0.01),
    ratio.toFixed(3));
})();

(function () {
  /* 顶层应当是原图的平均色 */
  const chain = T.buildMipChain(TEX);
  const top = chain[chain.length - 1];
  check('顶层只有 1 个像素', top.width === 1 && top.height === 1);

  /* 棋盘的均值 = 黑白各半 = 127 左右 */
  const v = top.data[0];
  console.log('  顶层颜色: ' + v);
  check('顶层接近黑白均值', approx(v, 127, 2), String(v));
})();

(function () {
  /* LOD 计算：屏幕 1 像素对应纹理 4 texel → LOD 2 */
  const lod = T.computeLod(1 / 100, 0, 0, 1 / 100, 400, 400);
  /* 1/100 * 400 = 4 texel → log2(4) = 2 */
  check('1 像素对应 4 texel → LOD 2', approx(lod, 2, 1e-9), lod.toFixed(3));

  const lod0 = T.computeLod(1 / 400, 0, 0, 1 / 400, 400, 400);
  check('1 像素对应 1 texel → LOD 0', approx(lod0, 0, 1e-9), lod0.toFixed(3));

  const lod3 = T.computeLod(1 / 50, 0, 0, 1 / 50, 400, 400);
  /* 8 texel → 3 */
  check('1 像素对应 8 texel → LOD 3', approx(lod3, 3, 1e-9), lod3.toFixed(3));
})();

(function () {
  /* LOD 取 X/Y 两个方向的较大者（宁可糊也不闪烁） */
  const lx = T.computeLod(1 / 100, 0, 0, 1 / 400, 400, 400);
  /* X 方向 4 texel → 2；Y 方向 1 texel → 0。应当取 2 */
  check('LOD 取两个方向的较大者', approx(lx, 2, 1e-9), lx.toFixed(3));
})();

(function () {
  /* 三线性在 LOD 为整数时应当等于该层双线性 */
  const chain = T.buildMipChain(TEX);
  const tri = T.sampleTrilinear(chain, 0.3, 0.3, 1.0);
  const bi = T.sampleBilinear(chain[1], 0.3, 0.3);

  check('LOD=1.0 时三线性等于第 1 层双线性',
    tri[0] === bi[0] && tri[1] === bi[1],
    JSON.stringify(tri.slice(0, 3)) + ' vs ' + JSON.stringify(bi.slice(0, 3)));
})();

(function () {
  /* 三线性在两层之间插值 */
  const chain = T.buildMipChain(TEX);
  const t0 = T.sampleTrilinear(chain, 0.37, 0.37, 1.0);
  const t1 = T.sampleTrilinear(chain, 0.37, 0.37, 2.0);
  const tMid = T.sampleTrilinear(chain, 0.37, 0.37, 1.5);

  /* 中间值应当介于两层之间 */
  const between = (tMid[0] >= Math.min(t0[0], t1[0]) &&
                   tMid[0] <= Math.max(t0[0], t1[0]));
  console.log('  LOD 1.0=' + t0[0] + ', 1.5=' + tMid[0] + ', 2.0=' + t1[0]);
  check('LOD 1.5 的结果介于 1.0 和 2.0 之间', between,
    t0[0] + ' / ' + tMid[0] + ' / ' + t1[0]);
})();

/* ============================================================
   四、WRAP 与 UV
   ============================================================ */
section('四、WRAP 与 UV');

(function () {
  /* repeat */
  const r = T.applyWrap(1.25, -0.25, 'repeat');
  check('repeat: 1.25 → 0.25', approx(r.u, 0.25), r.u.toFixed(3));
  check('repeat: -0.25 → 0.75', approx(r.v, 0.75), r.v.toFixed(3));

  /* clamp */
  const cl = T.applyWrap(1.25, -0.25, 'clamp');
  check('clamp: 1.25 → 1', cl.u === 1, String(cl.u));
  check('clamp: -0.25 → 0', cl.v === 0, String(cl.v));

  /* mirror */
  const mi = T.applyWrap(1.25, 2.25, 'mirror');
  /* 1.25 → 小数 0.25，整数部分 1（奇）→ 1-0.25 = 0.75 */
  check('mirror: 1.25 → 0.75', approx(mi.u, 0.75), mi.u.toFixed(3));
  check('mirror: 2.25 → 0.25', approx(mi.v, 0.25), mi.v.toFixed(3));
})();

(function () {
  /* 球面映射：中心点 → UV 中心 */
  const c = T.uvForMode('sphere', 0.5, 0.5);
  check('球面中心 → UV (0.5, 0.5)',
    approx(c.u, 0.5) && approx(c.v, 0.5),
    JSON.stringify(c));
  check('球面中心 z = 1', approx(c.z, 1), String(c.z));

  /* 圆外返回 null */
  const out = T.uvForMode('sphere', 0.02, 0.02);
  check('球面圆外返回 null', out === null, String(out));

  /* 右边缘 */
  const edge = T.uvForMode('sphere', 0.99, 0.5);
  check('球面右边缘 u > 0.5', edge && edge.u > 0.5,
    edge ? edge.u.toFixed(3) : 'null');
})();

(function () {
  /* 平面模式：UV 就是屏幕坐标 */
  const p = T.uvForMode('plane', 0.3, 0.7);
  check('平面模式 UV = 屏幕坐标',
    approx(p.u, 0.3) && approx(p.v, 0.7),
    JSON.stringify(p));
})();

/* ============================================================
   五、质量指标（核心结论）
   ============================================================ */
section('五、质量指标');

/* 高频纹理：128×128 棋格放在 256 纹理里 —— 每格只有 2 texel。
   只有高频纹理才能在缩小时产生真正的混叠，才测得出 mip 的价值。 */
const HITEX = T.makeCheckerboard(256, 128, [255, 255, 255], [0, 0, 0]);

(function () {
  /* 放大场景：8×8 棋格（每格 32 texel）放大到 256 */
  const small = T.makeCheckerboard(8, 8, [80, 200, 255], [20, 90, 160]);
  const results = T.compareFilters(small, {
    width: 256, height: 256, mode: 'plane', scale: 1
  });

  console.log('  放大（8 → 256，32 倍）：');
  results.forEach(function (r) {
    console.log('    ' + r.filter.padEnd(10) + ' 粗糙度 ' +
      r.roughness.toFixed(2));
  });

  const near = results.find(r => r.filter === 'nearest');
  const bi = results.find(r => r.filter === 'bilinear');

  /* 最近邻保留硬边界 → 相邻像素差大 */
  check('放大时最近邻粗糙度更高（更锐利）',
    near.roughness > bi.roughness,
    near.roughness.toFixed(1) + ' vs ' + bi.roughness.toFixed(1));

  /* 双线性把边界抹成渐变 → 粗糙度低，但代价是糊 */
  check('双线性放大后更平滑', bi.roughness < near.roughness,
    bi.roughness.toFixed(1) + ' < ' + near.roughness.toFixed(1));
})();

(function () {
  /* 采样成本：1 : 4 : 8 */
  const results = T.compareFilters(HITEX, {
    width: 64, height: 64, mode: 'plane', scale: 1
  });

  const near = results.find(r => r.filter === 'nearest');
  const bi = results.find(r => r.filter === 'bilinear');
  const tri = results.find(r => r.filter === 'trilinear');

  const n = 64 * 64;
  check('最近邻每像素 1 次采样', near.samples === n, String(near.samples));
  check('双线性每像素 4 次采样', bi.samples === n * 4, String(bi.samples));
  check('三线性每像素 8 次采样', tri.samples === n * 8, String(tri.samples));

  console.log('  采样成本比 1 : ' + (bi.samples / near.samples) +
    ' : ' + (tri.samples / near.samples));
  check('三线性成本是最近邻 8 倍',
    tri.samples / near.samples === 8, String(tri.samples / near.samples));
})();

(function () {
  /* 核心：缩小到非 2 的幂尺寸，与超采样真值比较 */
  const r = T.compareMinification(HITEX, { width: 48, height: 48, ss: 6 });

  console.log('  缩小 256 → 48（非整比）：');
  r.results.forEach(function (x) {
    console.log('    ' + x.label.padEnd(18) + ' 误差 ' + x.error.toFixed(1));
  });

  const near = r.results.find(x => x.filter === 'nearest');
  const bi = r.results.find(x => x.filter === 'bilinear');
  const tri = r.results.find(x => x.filter === 'trilinear');

  /* 最近邻缩小时几乎全是混叠 —— 误差接近最大值 */
  check('最近邻缩小后误差极大（混叠）',
    near.error > 100,
    near.error.toFixed(1));

  /* 双线性靠 4 点平均压了一部分噪声，但仍不够 */
  check('双线性比最近邻好不少',
    bi.error < near.error / 2,
    bi.error.toFixed(1) + ' < ' + (near.error / 2).toFixed(1));

  /* 三线性最好 —— 它采的是合适尺度的 mip 层 */
  check('三线性误差最小',
    tri.error < bi.error,
    tri.error.toFixed(1) + ' < ' + bi.error.toFixed(1));

  /* 关键倍数 */
  const ratio = near.error / tri.error;
  console.log('  最近邻误差是三线性的 ' + ratio.toFixed(1) + ' 倍');
  check('三线性比最近邻好 20 倍以上', ratio > 20,
    ratio.toFixed(1) + ' 倍');
})();

(function () {
  /* 整幂次缩小：盒式滤波对棋格恰好平均成中灰，误差会「意外地」小
     —— 这本身是个值得讲的现象，但不适合当演示参数 */
  const r = T.compareMinification(HITEX, { width: 32, height: 32, ss: 6 });

  const near = r.results.find(x => x.filter === 'nearest');
  const bi = r.results.find(x => x.filter === 'bilinear');

  console.log('  缩小 256 → 32（整比 8:1）：最近邻 ' +
    near.error.toFixed(1) + '，双线性 ' + bi.error.toFixed(1));

  check('整比缩小时双线性误差极低（巧合）',
    bi.error < 1, bi.error.toFixed(2));
})();

(function () {
  /* 更狠的缩小：24 */
  const r = T.compareMinification(HITEX, { width: 24, height: 24, ss: 6 });

  const near = r.results.find(x => x.filter === 'nearest');
  const tri = r.results.find(x => x.filter === 'trilinear');

  console.log('  缩小 256 → 24：最近邻 ' + near.error.toFixed(1) +
    '，三线性 ' + tri.error.toFixed(1));

  check('缩得更狠时最近邻误差仍接近上限',
    near.error > 120, near.error.toFixed(1));
  check('三线性误差仍保持在个位数',
    tri.error < 10, tri.error.toFixed(1));
})();

(function () {
  /* mip 链结构与空间开销 */
  const chain = T.buildMipChain(HITEX);

  console.log('  mip 链：' + chain.map(function (t) {
    return t.width;
  }).join(' → '));

  check('256 纹理的链有 9 层', chain.length === 9, String(chain.length));
  check('最后是 1×1', chain[8].width === 1, String(chain[8].width));

  let total = 0;
  chain.forEach(function (t) { total += t.width * t.height; });
  const overhead = total / (256 * 256);

  console.log('  空间开销 ' + overhead.toFixed(3) + ' 倍');
  check('空间开销约 1.33 倍',
    approx(overhead, 4 / 3, 0.01), overhead.toFixed(3));
})();

(function () {
  /* LOD 与实际缩小比的对应 */
  const img = T.renderTextured(HITEX, {
    width: 48, height: 48, mode: 'plane', filter: 'trilinear'
  });

  const avgLod = img.stats.sumLod / img.stats.count;
  console.log('  256 → 48 的平均 LOD: ' + avgLod.toFixed(2));

  /* log2(256/48) = log2(5.333) ≈ 2.42 */
  check('LOD 约等于 log2(缩小比)',
    approx(avgLod, Math.log2(256 / 48), 0.05),
    avgLod.toFixed(2) + ' vs ' + Math.log2(256 / 48).toFixed(2));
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

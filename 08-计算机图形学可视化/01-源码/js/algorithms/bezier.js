/**
 * 计算机图形学可视化 —— 贝塞尔曲线与曲线细分引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 同时实现 de Casteljau 与 Bernstein 两种求值方式，并把它们并列展示：
 *    de Casteljau 是「反复线性插值」的几何过程，画面极其直观；
 *    Bernstein 是代数形式，两者数值必须一致 —— 这是一条硬测试。
 *
 * 2. 阶数任意（2~8），因为 de Casteljau 天然支持任意阶，
 *    而教材里的高阶 Bernstein 公式很难手算，正好体现几何方法的优势。
 *
 * 3. 曲线细分用「自适应扁平化」：按控制点到弦的最大距离决定再分多少次，
 *    这是 Skia / Cairo 真实使用的策略，比固定采样次数更省也更准。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、de Casteljau 求值（几何法）
     ============================================================ */

  /**
   * 一次线性插值
   */
  function lerp(a, b, t) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  /**
   * de Casteljau 单点求值，并返回完整的插值层。
   *
   * 返回：
   *   point   曲线上的点
   *   levels  每一层的点集 —— levels[0] 是原始控制点，
   *           levels[k] 是第 k 次插值后的点集，最后只剩一个点。
   *           前端逐层画线，就是这个算法的全部秘密。
   */
  function deCasteljau(pts, t) {
    if (!pts || pts.length === 0) {
      return { point: { x: 0, y: 0 }, levels: [] };
    }

    var levels = [pts.map(function (p) { return { x: p.x, y: p.y }; })];
    var cur = levels[0];

    while (cur.length > 1) {
      var next = [];
      for (var i = 0; i < cur.length - 1; i++) {
        next.push(lerp(cur[i], cur[i + 1], t));
      }
      levels.push(next);
      cur = next;
    }

    return { point: cur[0], levels: levels };
  }

  /* ============================================================
     二、Bernstein 求值（代数法）
     ============================================================ */

  function binomial(n, k) {
    if (k < 0 || k > n) return 0;
    if (k === 0 || k === n) return 1;
    var r = 1;
    for (var i = 1; i <= k; i++) {
      r = r * (n - k + i) / i;
    }
    return Math.round(r);
  }

  /**
   * Bernstein 基函数 B(i, n, t)
   */
  function bernstein(i, n, t) {
    return binomial(n, i) * Math.pow(t, i) * Math.pow(1 - t, n - i);
  }

  /**
   * 用 Bernstein 基函数求曲线上的点。
   * 与 deCasteljau 必须得到相同结果，用来交叉验证。
   */
  function bernsteinPoint(pts, t) {
    var n = pts.length - 1;
    var x = 0, y = 0;
    for (var i = 0; i <= n; i++) {
      var b = bernstein(i, n, t);
      x += b * pts[i].x;
      y += b * pts[i].y;
    }
    return { x: x, y: y };
  }

  /* ============================================================
     三、曲线采样
     ============================================================ */

  /**
   * 均匀采样 steps 段，返回 steps+1 个点。
   */
  function sampleUniform(pts, steps) {
    steps = Math.max(1, steps | 0);
    var out = [];
    for (var i = 0; i <= steps; i++) {
      out.push(deCasteljau(pts, i / steps).point);
    }
    return out;
  }

  /** 点与线段的最短距离 */
  function distPointSeg(p, a, b) {
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    var len2 = dx * dx + dy * dy;
    if (len2 < 1e-12) {
      return Math.hypot(p.x - a.x, p.y - a.y);
    }
    var t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  /**
   * 自适应细分（扁平化）。
   *
   * 策略与 Skia 一致：递归细分，直到「控制点到弦的最大距离」小于容差。
   * 容差用像素单位，0.25px 肉眼已完全看不出折线。
   *
   * 返回：
   *   points    扁平化后的折线点
   *   depth     实际递归层数
   *   segments  线段数
   */
  function flatten(pts, tolerance) {
    tolerance = tolerance || 0.25;
    var out = [pts[0]];
    var maxDepth = 0;

    function recurse(sub, depth) {
      maxDepth = Math.max(maxDepth, depth);

      /* 只剩两个点，就是一条直线段 */
      if (sub.length <= 2) {
        out.push(sub[sub.length - 1]);
        return;
      }

      /* 求所有中间控制点到首末弦的最大距离 */
      var a = sub[0];
      var b = sub[sub.length - 1];
      var maxDist = 0;
      for (var i = 1; i < sub.length - 1; i++) {
        maxDist = Math.max(maxDist, distPointSeg(sub[i], a, b));
      }

      /* 够平了，用弦代替曲线 */
      if (maxDist <= tolerance || depth > 18) {
        out.push(b);
        return;
      }

      /* 在 t=0.5 处一分为二（de Casteljau 的副产品） */
      var halves = splitAt(sub, 0.5);
      recurse(halves.left, depth + 1);
      recurse(halves.right, depth + 1);
    }

    recurse(pts, 0);

    return {
      points: out,
      depth: maxDepth,
      segments: out.length - 1
    };
  }

  /**
   * 在 t 处把曲线一分为二，返回左右两段控制点。
   * 直接取 de Casteljau 的插值层：左段 = 每层第一个点，右段 = 每层最后一个点。
   */
  function splitAt(pts, t) {
    var levels = deCasteljau(pts, t).levels;
    var left = [];
    var right = [];
    for (var i = 0; i < levels.length; i++) {
      left.push(levels[i][0]);
      right.push(levels[i][levels[i].length - 1]);
    }
    right.reverse();
    return { left: left, right: right };
  }

  /* ============================================================
     四、曲线的几何量
     ============================================================ */

  /** 折线总长 */
  function polylineLength(points) {
    var len = 0;
    for (var i = 1; i < points.length; i++) {
      len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return len;
  }

  /** 折线包围盒 */
  function polylineBBox(points) {
    if (!points.length) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (var i = 0; i < points.length; i++) {
      x0 = Math.min(x0, points[i].x);
      y0 = Math.min(y0, points[i].y);
      x1 = Math.max(x1, points[i].x);
      y1 = Math.max(y1, points[i].y);
    }
    return { x0: x0, y0: y0, x1: x1, y1: y1 };
  }

  /**
   * 曲线上每点的切线角（弧度），用于画箭头。
   */
  function tangentAt(pts, t) {
    var eps = 1e-4;
    var t0 = Math.max(0, t - eps);
    var t1 = Math.min(1, t + eps);
    var p0 = deCasteljau(pts, t0).point;
    var p1 = deCasteljau(pts, t1).point;
    return Math.atan2(p1.y - p0.y, p1.x - p0.x);
  }

  /* ============================================================
     五、教学用曲线
     ============================================================ */

  var PRESETS = [
    {
      id: 'quad',
      name: '二次贝塞尔（一条拱）',
      pts: [
        { x: 20, y: 110 },
        { x: 140, y: 10 },
        { x: 260, y: 110 }
      ]
    },
    {
      id: 'cubic',
      name: '三次贝塞尔（S 形）',
      pts: [
        { x: 20, y: 100 },
        { x: 110, y: 10 },
        { x: 190, y: 150 },
        { x: 280, y: 60 }
      ]
    },
    {
      id: 'loop',
      name: '三次贝塞尔（自交成环）',
      pts: [
        { x: 60, y: 120 },
        { x: 300, y: 20 },
        { x: 10, y: 20 },
        { x: 250, y: 120 }
      ]
    },
    {
      id: 'quartic',
      name: '四次贝塞尔（三个波峰）',
      pts: [
        { x: 20, y: 100 },
        { x: 90, y: -10 },
        { x: 160, y: 150 },
        { x: 230, y: -10 },
        { x: 290, y: 100 }
      ]
    },
    {
      id: 'flat',
      name: '近乎直线的三次贝塞尔',
      pts: [
        { x: 20, y: 80 },
        { x: 110, y: 74 },
        { x: 190, y: 86 },
        { x: 280, y: 80 }
      ]
    }
  ];

  global.BezierAlgorithms = {
    lerp: lerp,
    deCasteljau: deCasteljau,
    bernstein: bernstein,
    binomial: binomial,
    bernsteinPoint: bernsteinPoint,
    sampleUniform: sampleUniform,
    splitAt: splitAt,
    flatten: flatten,
    distPointSeg: distPointSeg,
    polylineLength: polylineLength,
    polylineBBox: polylineBBox,
    tangentAt: tangentAt,
    PRESETS: PRESETS
  };

})(typeof window !== 'undefined' ? window : globalThis);

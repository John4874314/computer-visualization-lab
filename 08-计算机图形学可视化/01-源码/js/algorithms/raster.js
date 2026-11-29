/**
 * 计算机图形学可视化 —— 光栅化算法引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 用「边函数」（edge function）判定像素内外，这是现代 GPU 的真实做法：
 *    三角形三条边各算一个有向面积，三个面积同号即在三角形内部。
 *    相比逐边求交，它没有分支、没有除法，且对退化三角形天然安全。
 *
 * 2. 全部过程用 generator 逐像素产出，与渲染层彻底解耦：
 *    既能脱离浏览器跑测试，也天然支持暂停 / 单步 / 调速。
 *
 * 3. 覆盖判定用像素中心（x+0.5, y+0.5），并实现「左上规则」：
 *    恰好落在边上的像素只归属其中一侧，相邻三角形拼合时既不重叠也不留缝。
 *
 * 4. 多重采样（MSAA）按子采样点计覆盖比例，覆盖率 = 内部采样数 / 总采样数，
 *    颜色按覆盖率与背景做线性混合 —— 这就是抗锯齿的本质。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、基础几何
     ============================================================ */

  /**
   * 边函数：点 p 在有向边 a→b 的哪一侧。
   * 返回值等于三角形 (a, b, p) 的有向面积的两倍。
   * > 0 表示 p 在边 a→b 的左侧（按本文件统一的绕向）。
   */
  function edgeFn(ax, ay, bx, by, px, py) {
    return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  }

  /** 三角形有向面积（带符号）。绕向不一致时用它把顶点顺序规整过来。 */
  function signedArea(p0, p1, p2) {
    return edgeFn(p0.x, p0.y, p1.x, p1.y, p2.x, p2.y) / 2;
  }

  /** 三角形面积（恒为非负） */
  function area(p0, p1, p2) {
    return Math.abs(signedArea(p0, p1, p2));
  }

  /**
   * 把顶点顺序统一成正绕向（signedArea > 0）。
   * 这样后面「三个边函数都 >= 0 即在内部」的判断才成立，
   * 否则用户随手画的三角形会整个翻转成空白。
   */
  function normalizeWinding(p0, p1, p2) {
    if (signedArea(p0, p1, p2) >= 0) {
      return [p0, p1, p2];
    }
    return [p0, p2, p1];
  }

  /** 三角形包围盒，裁剪到 [0, w) × [0, h) 的像素网格内 */
  function boundingBox(p0, p1, p2, w, h) {
    var xs = [p0.x, p1.x, p2.x];
    var ys = [p0.y, p1.y, p2.y];
    var x0 = Math.max(0, Math.floor(Math.min.apply(null, xs)));
    var y0 = Math.max(0, Math.floor(Math.min.apply(null, ys)));
    var x1 = Math.min(w - 1, Math.ceil(Math.max.apply(null, xs)));
    var y1 = Math.min(h - 1, Math.ceil(Math.max.apply(null, ys)));
    return { x0: x0, y0: y0, x1: x1, y1: y1 };
  }

  /**
   * 重心坐标：p 相对于三角形三个顶点的权重，三者之和恒为 1。
   * 它同时是「内部判定」和「属性插值」的工具 —— 颜色、深度、纹理坐标
   * 都靠这套权重在三角形内平滑过渡。
   */
  function barycentric(p0, p1, p2, px, py) {
    var a = edgeFn(p1.x, p1.y, p2.x, p2.y, px, py);
    var b = edgeFn(p2.x, p2.y, p0.x, p0.y, px, py);
    var c = edgeFn(p0.x, p0.y, p1.x, p1.y, px, py);
    var sum = a + b + c;
    if (Math.abs(sum) < 1e-12) {
      return { l0: 1 / 3, l1: 1 / 3, l2: 1 / 3, degenerate: true };
    }
    return { l0: a / sum, l1: b / sum, l2: c / sum, degenerate: false };
  }

  /**
   * 左上规则：判断一条边是否属于「填充侧」。
   * 像素中心恰好落在边上时（边函数 == 0），只有填充侧的三角形收下这个像素，
   * 另一侧跳过。少了这一步，两个共享边的三角形会在公共边上重复绘制，
   * 半透明混合时出现一条明显的深色接缝。
   */
  function isTopLeft(dx, dy) {
    return dy > 0 || (dy === 0 && dx < 0);
  }

  /* ============================================================
     二、多重采样的子采样点
     ============================================================ */

  /**
   * 生成 n×n 的规则子采样偏移，坐标为像素内的相对位置 [0, 1)。
   * n=2 得到 4 个采样点（4×MSAA），n=4 得到 16 个（16×MSAA）。
   */
  function sampleOffsets(n) {
    if (n < 1) n = 1;
    var pts = [];
    var step = 1 / n;
    for (var j = 0; j < n; j++) {
      for (var i = 0; i < n; i++) {
        pts.push({ x: (i + 0.5) * step, y: (j + 0.5) * step });
      }
    }
    return pts;
  }

  /**
   * 单像素覆盖测试。
   * 返回 0..1 的覆盖率：单采样时非 0 即 1，多重采样时是内部采样点的占比。
   */
  function coverageAt(p0, p1, p2, px, py, samples) {
    if (!samples || samples.length <= 1) {
      return isInside(p0, p1, p2, px + 0.5, py + 0.5, true) ? 1 : 0;
    }
    var hit = 0;
    for (var i = 0; i < samples.length; i++) {
      if (isInside(p0, p1, p2, px + samples[i].x, py + samples[i].y, false)) {
        hit++;
      }
    }
    return hit / samples.length;
  }

  /**
   * 内部判定。
   * useTopLeft 为 false 时用于子采样点：子采样点几乎不会精确落在边上，
   * 此时把所有 >= 0 都算作内部，能让覆盖率统计更平滑。
   */
  function isInside(p0, p1, p2, px, py, useTopLeft) {
    var e0 = edgeFn(p0.x, p0.y, p1.x, p1.y, px, py);
    var e1 = edgeFn(p1.x, p1.y, p2.x, p2.y, px, py);
    var e2 = edgeFn(p2.x, p2.y, p0.x, p0.y, px, py);

    if (e0 < 0 || e1 < 0 || e2 < 0) return false;

    if (!useTopLeft) return true;

    /* 落在边上的像素按左上规则只归属一侧 */
    if (e0 === 0 && !isTopLeft(p1.x - p0.x, p1.y - p0.y)) return false;
    if (e1 === 0 && !isTopLeft(p2.x - p1.x, p2.y - p1.y)) return false;
    if (e2 === 0 && !isTopLeft(p0.x - p2.x, p0.y - p2.y)) return false;

    return true;
  }

  /* ============================================================
     三、光栅化主过程（逐帧产出）
     ============================================================ */

  /**
   * 逐像素光栅化一个三角形。
   *
   * opts:
   *   w, h      像素网格尺寸
   *   samples   子采样点数组（由 sampleOffsets 生成），省略则为单采样
   *   skipEmpty 是否跳过覆盖率为 0 的像素（默认 true，性能更好，但看不到「测试过」的像素）
   *
   * 每一帧产出一个像素的处理结果：
   *   { frame, total, x, y, cov, inside, skipped }
   */
  function* rasterizeTriangle(p0, p1, p2, opts) {
    opts = opts || {};
    var w = opts.w || 48;
    var h = opts.h || 36;
    var samples = opts.samples || null;
    var skipEmpty = opts.skipEmpty !== false;
    var multi = !!(samples && samples.length > 1);

    var tri = normalizeWinding(p0, p1, p2);
    var a = tri[0], b = tri[1], c = tri[2];

    var bb = boundingBox(a, b, c, w, h);

    /* 先把要测试的像素坐标全部列出来，方便前端画进度条 */
    var coords = [];
    for (var y = bb.y0; y <= bb.y1; y++) {
      for (var x = bb.x0; x <= bb.x1; x++) {
        coords.push({ x: x, y: y });
      }
    }

    var total = coords.length;
    var covered = 0;
    var tested = 0;

    for (var i = 0; i < total; i++) {
      var px = coords[i].x;
      var py = coords[i].y;

      /* 像素中心坐标 */
      var cx = px + 0.5;
      var cy = py + 0.5;

      var inside = isInside(a, b, c, cx, cy, true);
      var cov = 0;

      if (multi) {
        /* 多重采样：覆盖率决定这个像素与背景的混合比例 */
        cov = coverageAt(a, b, c, px, py, samples);
        inside = cov > 0;
      } else {
        cov = inside ? 1 : 0;
      }

      tested++;

      if (cov > 0) {
        covered++;
      } else if (skipEmpty) {
        continue;
      }

      var bary = barycentric(a, b, c, cx, cy);

      yield {
        frame: i,
        total: total,
        x: px,
        y: py,
        cov: cov,
        inside: inside,
        covered: covered,
        tested: tested,
        bary: bary,
        /* 覆盖率为 0 的帧也带上，前端可以用浅色标出「测过但没中」 */
        skipped: cov === 0
      };
    }
  }

  /** 把生成器跑到结束，收集全部帧 + 统计结果 */
  function rasterizeAll(p0, p1, p2, opts) {
    var frames = [];
    var gen = rasterizeTriangle(p0, p1, p2, opts);
    var r = gen.next();
    while (!r.done) {
      frames.push(r.value);
      r = gen.next();
    }
    return {
      frames: frames,
      result: stats(p0, p1, p2, frames, opts || {})
    };
  }

  /** 统计：覆盖像素数、理论面积、误差、包围盒大小 */
  function stats(p0, p1, p2, frames, opts) {
    var covered = 0;
    var covSum = 0;
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].cov > 0) covered++;
      covSum += frames[i].cov;
    }
    var theory = area(p0, p1, p2);
    var w = opts.w || 48;
    var h = opts.h || 36;
    var bb = boundingBox(p0, p1, p2, w, h);

    return {
      covered: covered,
      /* 覆盖率之和 ≈ 三角形真实面积（像素面积单位），这是光栅化正确性的核心指标 */
      covSum: covSum,
      theory: theory,
      error: theory > 0 ? Math.abs(covSum - theory) / theory : 0,
      bbox: bb,
      bboxCount: (bb.x1 - bb.x0 + 1) * (bb.y1 - bb.y0 + 1),
      tested: frames.length
    };
  }

  /** 覆盖率与背景色混合，得到该像素最终颜色 */
  function blend(bg, fg, cov) {
    if (cov <= 0) return bg.slice();
    if (cov >= 1) return fg.slice();
    return [
      Math.round(bg[0] + (fg[0] - bg[0]) * cov),
      Math.round(bg[1] + (fg[1] - bg[1]) * cov),
      Math.round(bg[2] + (fg[2] - bg[2]) * cov)
    ];
  }

  /** 把 [r,g,b] 转成 CSS 颜色 */
  function rgb(c) {
    return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
  }

  /* ============================================================
     四、示例三角形
     ============================================================ */

  /**
   * 一组教学用三角形，从「刚好贴合像素网格」到「完全歪斜」，
   * 用来对比光栅化误差与锯齿形态。
   */
  var PRESETS = [
    {
      id: 'axis',
      name: '贴齐网格的直角三角形',
      p0: { x: 8, y: 6 },
      p1: { x: 40, y: 6 },
      p2: { x: 8, y: 30 }
    },
    {
      id: 'thin',
      name: '细长三角形（锯齿最明显）',
      p0: { x: 6, y: 28 },
      p1: { x: 44, y: 8 },
      p2: { x: 42, y: 14 }
    },
    {
      id: 'blunt',
      name: '钝角三角形',
      p0: { x: 10, y: 10 },
      p1: { x: 38, y: 12 },
      p2: { x: 16, y: 30 }
    },
    {
      id: 'edge',
      name: '斜边压着像素中心（考验左上规则）',
      p0: { x: 4, y: 4 },
      p1: { x: 28, y: 4 },
      p2: { x: 4, y: 28 }
    }
  ];

  global.RasterAlgorithms = {
    edgeFn: edgeFn,
    signedArea: signedArea,
    area: area,
    normalizeWinding: normalizeWinding,
    boundingBox: boundingBox,
    barycentric: barycentric,
    isTopLeft: isTopLeft,
    isInside: isInside,
    sampleOffsets: sampleOffsets,
    coverageAt: coverageAt,
    rasterizeTriangle: rasterizeTriangle,
    rasterizeAll: rasterizeAll,
    stats: stats,
    blend: blend,
    rgb: rgb,
    PRESETS: PRESETS
  };

})(typeof window !== 'undefined' ? window : globalThis);

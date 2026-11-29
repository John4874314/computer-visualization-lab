/**
 * 计算机图形学可视化 —— 光照模型与深度缓冲引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 光照部分做三件事：Phong 光照、法线插值（Gouraud / Phong 着色对比）、
 *    以及 Blinn-Phong 与 Phong 高光项差异。全部数值可手算验证。
 *
 * 2. 深度缓冲（Z-buffer）单独成模块：
 *    逐像素测试深度、更新色缓冲，并统计「通过 / 被遮挡」的像素数。
 *    这正是显卡每帧做的事，看一遍覆盖统计就懂了为什么它 O(1) 判遮挡。
 *
 * 3. 向量运算全部用纯函数，不依赖任何库，方便在 Node 沙箱里直接跑测试。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、向量运算（三维）
     ============================================================ */

  function vec(x, y, z) { return { x: x, y: y, z: z }; }

  function sub(a, b) { return vec(a.x - b.x, a.y - b.y, a.z - b.z); }
  function add(a, b) { return vec(a.x + b.x, a.y + b.y, a.z + b.z); }
  function scale(a, s) { return vec(a.x * s, a.y * s, a.z * s); }

  function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }

  function cross(a, b) {
    return vec(
      a.y * b.z - a.z * b.y,
      a.z * b.x - a.x * b.z,
      a.x * b.y - a.y * b.x
    );
  }

  function length(a) { return Math.sqrt(dot(a, a)); }

  function normalize(a) {
    var l = length(a);
    if (l < 1e-12) return vec(0, 0, 0);
    return scale(a, 1 / l);
  }

  function lerp3(a, b, t) { return add(a, scale(sub(b, a), t)); }

  function clamp01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }

  /* ============================================================
     二、光照模型
     ============================================================ */

  /**
   * Phong 光照。
   *
   * 输入：
   *   N         单位法线
   *   L         入射光方向（从表面指向光源，已归一化）
   *   V         视线方向（从表面指向眼睛，已归一化）
   *   baseColor [r,g,b]，0..1
   *   opts      { ka, kd, ks, shininess, lightColor, ambient }
   *
   * 输出：
   *   ambient / diffuse / specular 三项分量，以及合成后的 color。
   *   把三项分开返回，是为了在页面上能分别关掉某一项看效果 ——
   *   「只留高光」那一帧最能说明镜面反射是什么。
   */
  function phong(N, L, V, baseColor, opts) {
    opts = opts || {};
    var ka = opts.ka != null ? opts.ka : 0.15;
    var kd = opts.kd != null ? opts.kd : 0.75;
    var ks = opts.ks != null ? opts.ks : 0.55;
    var shininess = opts.shininess != null ? opts.shininess : 32;
    var lightColor = opts.lightColor || [1, 1, 1];
    var ambient = opts.ambient != null ? opts.ambient : 0.18;

    /* 环境光：假装到处都是均匀的散射光 */
    var amb = [
      baseColor[0] * ambient * lightColor[0],
      baseColor[1] * ambient * lightColor[1],
      baseColor[2] * ambient * lightColor[2]
    ];

    /* 漫反射：Lambert 余弦定律，法线与光线夹角越小越亮 */
    var ndl = Math.max(0, dot(N, L));
    var dif = [
      baseColor[0] * kd * ndl * lightColor[0],
      baseColor[1] * kd * ndl * lightColor[1],
      baseColor[2] * kd * ndl * lightColor[2]
    ];

    /* 镜面反射：反射向量 R 与视线 V 的夹角决定高光强度 */
    var spec = [0, 0, 0];
    if (ndl > 0) {
      var R = sub(scale(N, 2 * dot(N, L)), L);
      var rv = Math.max(0, dot(R, V));
      var s = ks * Math.pow(rv, shininess);
      spec = [
        s * lightColor[0],
        s * lightColor[1],
        s * lightColor[2]
      ];
    }

    var color = [
      clamp01(amb[0] + dif[0] + spec[0]),
      clamp01(amb[1] + dif[1] + spec[1]),
      clamp01(amb[2] + dif[2] + spec[2])
    ];

    return { ambient: amb, diffuse: dif, specular: spec, color: color };
  }

  /**
   * Blinn-Phong：用「半程向量 H = normalize(L + V)」代替反射向量。
   * 它少算一次反射，且在掠射角下高光更柔和、更接近真实观察。
   */
  function blinnPhong(N, L, V, baseColor, opts) {
    opts = opts || {};
    var ka = opts.ka != null ? opts.ka : 0.15;
    var kd = opts.kd != null ? opts.kd : 0.75;
    var ks = opts.ks != null ? opts.ks : 0.55;
    var shininess = opts.shininess != null ? opts.shininess : 32;
    var lightColor = opts.lightColor || [1, 1, 1];
    var ambient = opts.ambient != null ? opts.ambient : 0.18;

    var amb = [
      baseColor[0] * ambient * lightColor[0],
      baseColor[1] * ambient * lightColor[1],
      baseColor[2] * ambient * lightColor[2]
    ];

    var ndl = Math.max(0, dot(N, L));
    var dif = [
      baseColor[0] * kd * ndl * lightColor[0],
      baseColor[1] * kd * ndl * lightColor[1],
      baseColor[2] * kd * ndl * lightColor[2]
    ];

    var spec = [0, 0, 0];
    if (ndl > 0) {
      var H = normalize(add(L, V));
      var ndh = Math.max(0, dot(N, H));
      var s = ks * Math.pow(ndh, shininess);
      spec = [s * lightColor[0], s * lightColor[1], s * lightColor[2]];
    }

    var color = [
      clamp01(amb[0] + dif[0] + spec[0]),
      clamp01(amb[1] + dif[1] + spec[1]),
      clamp01(amb[2] + dif[2] + spec[2])
    ];

    return { ambient: amb, diffuse: dif, specular: spec, color: color };
  }

  /**
   * 球面参数化：把球面的 (u,v) 映射成三维点与法线。
   * 法线就是归一化后的位置向量 —— 球心在原点的球，这是最简洁的例子。
   */
  function spherePoint(theta, phi, radius) {
    var st = Math.sin(theta), ct = Math.cos(theta);
    var sp = Math.sin(phi), cp = Math.cos(phi);
    var n = vec(st * cp, ct, st * sp);
    return { pos: scale(n, radius), normal: n };
  }

  /**
   * 渲染一张光照球（逐像素，供页面与测试共用）。
   *
   * 输入是屏幕像素 (px, py)，反推球面上的点：
   * 球在屏幕上的投影是圆，圆内每个像素对应球面上的一个可见点。
   */
  function shadeSphereAt(px, py, opt) {
    opt = opt || {};
    var cx = opt.cx != null ? opt.cx : 60;
    var cy = opt.cy != null ? opt.cy : 60;
    var r = opt.r != null ? opt.r : 52;
    var baseColor = opt.baseColor || [0.36, 0.55, 0.96];
    var lightDir = normalize(opt.lightDir || vec(-0.6, 0.7, 1));
    var viewDir = vec(0, 0, 1);

    /* 转到以球心为原点的归一化坐标 */
    var nx = (px + 0.5 - cx) / r;
    var ny = -(py + 0.5 - cy) / r;
    var d2 = nx * nx + ny * ny;

    if (d2 > 1) {
      /* 圆外：没有球面，不画 */
      return null;
    }

    var nz = Math.sqrt(Math.max(0, 1 - d2));
    var N = normalize(vec(nx, ny, nz));

    var fn = opt.model === 'blinn' ? blinnPhong : phong;
    var res = fn(N, lightDir, viewDir, baseColor, opt);

    return {
      normal: N,
      ambient: res.ambient,
      diffuse: res.diffuse,
      specular: res.specular,
      color: res.color
    };
  }

  /**
   * 整球渲染，返回逐像素结果。
   * 返回 count 便于测试：圆内像素数应约等于 πr²。
   */
  function renderSphere(opt) {
    opt = opt || {};
    var w = opt.w || 120;
    var h = opt.h || 120;
    var px = [];
    var insideCount = 0;

    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var s = shadeSphereAt(x, y, opt);
        if (s) {
          insideCount++;
          px.push({ x: x, y: y, color: s.color, normal: s.normal });
        }
      }
    }

    return { pixels: px, insideCount: insideCount, w: w, h: h };
  }

  /* ============================================================
     三、深度缓冲
     ============================================================ */

  /**
   * 深度缓冲。
   * 约定：深度值越小越近（与 OpenGL 的默认「近平面为 0」一致）。
   */
  function createDepthBuffer(w, h) {
    var depth = new Array(w * h);
    var color = new Array(w * h);
    for (var i = 0; i < w * h; i++) {
      depth[i] = Infinity;
      color[i] = null;
    }
    return { w: w, h: h, depth: depth, color: color };
  }

  /**
   * 向深度缓冲写入一个像素。
   *
   * 返回：
   *   { passed, oldDepth, newDepth }
   *   passed 为 false 表示这个像素被更近的东西挡住了。
   */
  function depthTest(buf, x, y, z, col) {
    if (x < 0 || y < 0 || x >= buf.w || y >= buf.h) {
      return { passed: false, outOfBounds: true };
    }
    var i = y * buf.w + x;
    var old = buf.depth[i];

    if (z >= old) {
      /* 更远或同样远，被遮挡 —— 这就是「画家算法」做不到、Z-buffer 一句话解决的事 */
      return { passed: false, oldDepth: old, newDepth: old, outOfBounds: false };
    }

    buf.depth[i] = z;
    buf.color[i] = col;
    return { passed: true, oldDepth: old, newDepth: z, outOfBounds: false };
  }

  /**
   * 用两个三角形演示遮挡关系。
   *
   * 三角形 A 在后面（z 大），三角形 B 在前面（z 小），两者在屏幕上重叠。
   * 默认按 A → B 的顺序写入（先远后近，最常见的做法）。
   *
   * 统计口径：
   *   passA    A 通过的像素（第一个画，必然全部通过）
   *   passB    B 通过的像素
   *   failB    B 被拒绝的像素 —— 先远后近时应为 0，因为 B 更近
   *   coveredA B 覆盖掉的「原本属于 A」的像素数 —— 这才是遮挡的量化形式
   *   overlap  B 的测试总数
   */
  function depthDemo(opt) {
    opt = opt || {};
    var w = opt.w || 64;
    var h = opt.h || 48;

    /* 允许调用方交换顺序，用于演示「先近后远」 */
    var order = opt.order === 'near-first' ? 'near-first' : 'far-first';

    var A = {
      p0: { x: 8, y: 6, z: 0.8 },
      p1: { x: 56, y: 8, z: 0.8 },
      p2: { x: 22, y: 42, z: 0.8 },
      color: [0.96, 0.62, 0.28]
    };
    var B = {
      p0: { x: 30, y: 2, z: 0.3 },
      p1: { x: 60, y: 40, z: 0.3 },
      p2: { x: 12, y: 30, z: 0.3 },
      color: [0.32, 0.68, 0.94]
    };

    var buf = createDepthBuffer(w, h);
    var passA = 0, passB = 0, failB = 0, failA = 0;

    /* 记录每个像素当前归属哪个三角形，用来数「被覆盖」 */
    var owner = new Array(w * h);
    var coveredA = 0;

    var seq = order === 'far-first' ? [A, B] : [B, A];

    for (var s = 0; s < seq.length; s++) {
      var tri = seq[s];
      var isA = (tri === A);
      var res = rasterizeSimple(tri, w, h);

      for (var i = 0; i < res.length; i++) {
        var r = res[i];
        var idx = r.y * w + r.x;
        var prev = owner[idx];

        var d = depthTest(buf, r.x, r.y, tri.p0.z, tri.color);
        if (d.passed) {
          if (isA) passA++; else passB++;
          /* 如果这个像素原本属于 A，现在被 B 抢走了，算一次遮挡 */
          if (!isA && prev === 'A') coveredA++;
          owner[idx] = isA ? 'A' : 'B';
        } else {
          if (isA) failA++; else failB++;
        }
      }
    }

    return {
      buf: buf,
      order: order,
      passA: passA,
      passB: passB,
      failA: failA,
      failB: failB,
      coveredA: coveredA,
      overlap: order === 'far-first' ? passB + failB : passA + failA
    };
  }

  /**
   * 简化版三角形填充（不含多重采样与左上规则），
   * 仅用于深度演示，避免这里再依赖 raster.js。
   */
  function rasterizeSimple(tri, w, h) {
    var out = [];
    var p0 = tri.p0, p1 = tri.p1, p2 = tri.p2;

    var x0 = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x)));
    var y0 = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y)));
    var x1 = Math.min(w - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
    var y1 = Math.min(h - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));

    function edge(ax, ay, bx, by, px, py) {
      return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    }

    /* 统一绕向，否则整片三角形会被判成外部 */
    var sa = edge(p0.x, p0.y, p1.x, p1.y, p2.x, p2.y);
    if (sa < 0) {
      var tmp = p1; p1 = p2; p2 = tmp;
    }

    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        var cx = x + 0.5, cy = y + 0.5;
        var e0 = edge(p0.x, p0.y, p1.x, p1.y, cx, cy);
        var e1 = edge(p1.x, p1.y, p2.x, p2.y, cx, cy);
        var e2 = edge(p2.x, p2.y, p0.x, p0.y, cx, cy);
        if (e0 >= 0 && e1 >= 0 && e2 >= 0) {
          out.push({ x: x, y: y });
        }
      }
    }
    return out;
  }

  global.LightAlgorithms = {
    vec: vec,
    sub: sub,
    add: add,
    scale: scale,
    dot: dot,
    cross: cross,
    length: length,
    normalize: normalize,
    lerp3: lerp3,
    clamp01: clamp01,
    phong: phong,
    blinnPhong: blinnPhong,
    spherePoint: spherePoint,
    shadeSphereAt: shadeSphereAt,
    renderSphere: renderSphere,
    createDepthBuffer: createDepthBuffer,
    depthTest: depthTest,
    depthDemo: depthDemo,
    rasterizeSimple: rasterizeSimple
  };

})(typeof window !== 'undefined' ? window : globalThis);

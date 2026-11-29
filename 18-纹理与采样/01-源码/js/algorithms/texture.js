/**
 * 纹理与采样可视化 —— 纹理映射引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 纹理是图形学里「装得下最多细节」的地方。核心矛盾只有一条：
 *   **屏幕上的一个像素，落在纹理上的位置通常是分数（非整数）。**
 * 于是必须做「采样」——而采样的方式，决定了一切。
 *
 * 三个模块正好对应采样的三个层次：
 *   1. 采样：最近邻 vs 双线性，放大时的差别
 *   2. 金字塔：mipmap 为什么能解决缩小失真，代价是什么
 *   3. 映射：UV 坐标怎么投上去，透视校正为什么必须做
 *
 * 全部真算：本文件会真的生成像素缓冲，页面直接拿来画。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、纹理工具
     ============================================================ */

  /**
   * 创建一个程序化纹理（棋盘 + 色块）。
   *
   * 用棋子而不是噪声，是因为棋盘的高频细节最能暴露采样问题：
   * 最近邻会出锯齿、双线性会糊、缩小不做 mipmap 会闪烁。
   */
  function makeCheckerboard(size, cells, colorA, colorB, withIndex) {
    size = size || 256;
    cells = cells || 8;
    colorA = colorA || [74, 222, 128];
    colorB = colorB || [22, 163, 74];

    var data = new Uint8ClampedArray(size * size * 4);
    var cellSize = size / cells;

    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var cx = Math.floor(x / cellSize);
        var cy = Math.floor(y / cellSize);
        var odd = (cx + cy) % 2 === 0;
        var c = odd ? colorA : colorB;

        /* 可选：在每个棋格中心画一个数字，用来验证映射方向 */
        if (withIndex && cx % 2 === 0 && cy % 2 === 0) {
          /* 简单画个十字，代替数字 */
          var dx = x - (cx + 0.5) * cellSize;
          var dy = y - (cy + 0.5) * cellSize;
          if (Math.abs(dx) < 1.2 || Math.abs(dy) < 1.2) {
            c = [255, 255, 255];
          }
        }

        var i = (y * size + x) * 4;
        data[i] = c[0];
        data[i + 1] = c[1];
        data[i + 2] = c[2];
        data[i + 3] = 255;
      }
    }

    return { width: size, height: size, data: data };
  }

  /** 取纹理像素（整数坐标，自动 clamp） */
  function texel(tex, x, y) {
    var w = tex.width, h = tex.height;
    /* 边界处理：clamp to edge（越界取边上那一个） */
    if (x < 0) x = 0; else if (x >= w) x = w - 1;
    if (y < 0) y = 0; else if (y >= h) y = h - 1;

    var i = ((y | 0) * w + (x | 0)) * 4;
    return [tex.data[i], tex.data[i + 1], tex.data[i + 2], tex.data[i + 3]];
  }

  /* ============================================================
     二、三种采样方式
     ============================================================ */

  /**
   * 最近邻（nearest）：直接取最近的那个 texel。
   *
   * 优点：快、不糊、像素艺术必备。
   * 缺点：放大时出方块锯齿，缩小时闪烁（因为只采一个点，会漏掉整片区域）。
   */
  function sampleNearest(tex, u, v) {
    var x = Math.floor(u * tex.width);
    var y = Math.floor(v * tex.height);
    return texel(tex, x, y);
  }

  /**
   * 双线性（bilinear）：取周围 4 个 texel，按距离加权平均。
   *
   * 优点：放大时平滑。
   * 缺点：缩小时依然会闪烁（4 个点采样不到整片区域），而且边缘会发糊。
   */
  function sampleBilinear(tex, u, v) {
    /* 像素中心的约定：texel(i) 的中心在 (i+0.5)/w */
    var px = u * tex.width - 0.5;
    var py = v * tex.height - 0.5;

    var x0 = Math.floor(px);
    var y0 = Math.floor(py);
    var fx = px - x0;
    var fy = py - y0;

    var c00 = texel(tex, x0, y0);
    var c10 = texel(tex, x0 + 1, y0);
    var c01 = texel(tex, x0, y0 + 1);
    var c11 = texel(tex, x0 + 1, y0 + 1);

    var out = [0, 0, 0, 255];
    for (var k = 0; k < 3; k++) {
      var top = c00[k] * (1 - fx) + c10[k] * fx;
      var bot = c01[k] * (1 - fx) + c11[k] * fx;
      out[k] = Math.round(top * (1 - fy) + bot * fy);
    }
    return out;
  }

  /**
   * 三线性（trilinear）：在相邻两层 mipmap 上各做一次双线性，
   * 再按「层间小数」做一次线性插值。
   *
   * 这是解决「缩小时闪烁」的标准做法。
   */
  function sampleTrilinear(chain, u, v, lod) {
    if (!chain || !chain.length) return [0, 0, 0, 255];

    var maxLod = chain.length - 1;
    if (lod < 0) lod = 0;
    if (lod > maxLod) lod = maxLod;

    var l0 = Math.floor(lod);
    var l1 = Math.min(l0 + 1, maxLod);
    var f = lod - l0;

    var c0 = sampleBilinear(chain[l0], u, v);
    var c1 = sampleBilinear(chain[l1], u, v);

    var out = [0, 0, 0, 255];
    for (var k = 0; k < 3; k++) {
      out[k] = Math.round(c0[k] * (1 - f) + c1[k] * f);
    }
    return out;
  }

  /* ============================================================
     三、Mipmap 金字塔
     ============================================================ */

  /**
   * 生成 mipmap 链。
   *
   * 每层是上一层的 1/2 边长（2×2 盒式滤波取平均）。
   * 一直生成到 1×1。
   */
  function buildMipChain(tex) {
    var chain = [tex];
    var cur = tex;

    while (cur.width > 1 || cur.height > 1) {
      var nw = Math.max(1, cur.width >> 1);
      var nh = Math.max(1, cur.height >> 1);
      var nd = new Uint8ClampedArray(nw * nh * 4);

      for (var y = 0; y < nh; y++) {
        for (var x = 0; x < nw; x++) {
          var acc = [0, 0, 0, 0];
          var cnt = 0;
          /* 2×2 盒式：每层由上一层 4 个像素平均 */
          for (var dy = 0; dy < 2; dy++) {
            for (var dx = 0; dx < 2; dx++) {
              var sx = Math.min(x * 2 + dx, cur.width - 1);
              var sy = Math.min(y * 2 + dy, cur.height - 1);
              var si = (sy * cur.width + sx) * 4;
              for (var k = 0; k < 4; k++) acc[k] += cur.data[si + k];
              cnt++;
            }
          }
          var di = (y * nw + x) * 4;
          for (var k2 = 0; k2 < 4; k2++) {
            nd[di + k2] = Math.round(acc[k2] / cnt);
          }
        }
      }

      cur = { width: nw, height: nh, data: nd };
      chain.push(cur);
    }

    return chain;
  }

  /**
   * 根据 UV 的变化率估算应有的 LOD。
   *
   * 原理：屏幕上多长的距离，对应纹理上多长的距离？
   * 如果屏幕上 1 个像素对应纹理上 4 个 texel，那应该用 mip 2（1/4 大小）。
   *
   * 用最大边长比而不是平均，避免斜向拉伸时选到过大的层（那会糊得过分）。
   */
  function computeLod(du_dx, dv_dx, du_dy, dv_dy, texWidth, texHeight) {
    /* 屏幕上两个方向各自对应的纹理距离 */
    var lenX = Math.sqrt(
      (du_dx * texWidth) * (du_dx * texWidth) +
      (dv_dx * texHeight) * (dv_dx * texHeight)
    );
    var lenY = Math.sqrt(
      (du_dy * texWidth) * (du_dy * texWidth) +
      (dv_dy * texHeight) * (dv_dy * texHeight)
    );

    /* 取较大者 —— 宁可糊一点也不闪烁 */
    var rho = Math.max(lenX, lenY);
    if (rho <= 0) return 0;

    return Math.log2(rho);
  }

  /* ============================================================
     四、UV 映射
     ============================================================ */

  /**
   * 把平面 UV（0-1 的方形）映射到目标区域。
   *
   * mode:
   *   'plane'   —— 平面投影（UV 直接铺满）
   *   'sphere'  —— 球面参数化（经纬度），极点会挤压
   *   'cylinder'—— 柱面
   *   'tile'    —— 重复平铺（UV 超过 1，观察 wrap 模式）
   */
  function uvForMode(mode, sx, sy, opts) {
    opts = opts || {};
    var scale = opts.scale || 1;

    /* sx, sy 是 0-1 的归一化屏幕坐标 */
    if (mode === 'tile') {
      /* 平铺：UV 直接乘以重复次数 */
      return { u: sx * scale, v: sy * scale };
    }

    if (mode === 'sphere') {
      /* 球面：用极角 theta / 方位角 phi
         这里把屏幕上的圆盘当作正交投影的球面 */
      var cx = sx * 2 - 1;
      var cy = sy * 2 - 1;
      var r2 = cx * cx + cy * cy;
      if (r2 > 1) return null;   /* 圆外不画 */
      var cz = Math.sqrt(1 - r2);

      /* 球面坐标 */
      var phi = Math.atan2(cx, cz);           /* 经度 -pi/2 .. pi/2 */
      var theta = Math.asin(Math.max(-1, Math.min(1, cy)));  /* 纬度 */

      return {
        u: 0.5 + phi / Math.PI,
        v: 0.5 - theta / Math.PI,
        z: cz
      };
    }

    if (mode === 'cylinder') {
      var cx2 = sx * 2 - 1;
      var cy2 = sy * 2 - 1;
      if (cx2 * cx2 > 1) return null;
      var cz2 = Math.sqrt(Math.max(0, 1 - cx2 * cx2));
      var a = Math.atan2(cx2, cz2);
      return {
        u: 0.5 + a / Math.PI,
        v: sy,
        z: cz2
      };
    }

    /* 平面：UV 就是屏幕坐标 */
    return { u: sx, v: sy, z: 1 };
  }

  /* ============================================================
     五、WRAP 模式
     ============================================================ */

  /**
   * 纹理坐标超出 [0,1] 时的处理。
   *
   *   repeat     —— 取小数部分，平铺（最常用）
   *   clamp      —— 钉在边缘（越界全是边上的颜色）
   *   mirror     —— 镜像重复（平铺但每个奇数块翻转）
   */
  function applyWrap(u, v, mode) {
    function wrap1(t) {
      if (mode === 'clamp') {
        return t < 0 ? 0 : (t > 1 ? 1 : t);
      }
      if (mode === 'mirror') {
        var m = t - Math.floor(t);
        /* 奇数段翻转 */
        return (Math.floor(t) % 2 === 0) ? m : (1 - m);
      }
      /* repeat */
      return t - Math.floor(t);
    }
    return { u: wrap1(u), v: wrap1(v) };
  }

  /* ============================================================
     六、渲染一帧
     ============================================================ */

  /**
   * 渲染一张纹理到目标缓冲区。
   *
   * @param {object} tex      纹理
   * @param {object} opts
   *   width, height   目标尺寸
   *   mode            'plane' | 'sphere' | 'cylinder' | 'tile'
   *   filter          'nearest' | 'bilinear' | 'trilinear'
   *   wrap            'repeat' | 'clamp' | 'mirror'
   *   scale           平铺次数
   *   forceLod        强制某一层（用于演示 mip 层级）
   *   mipChain        预先算好的链（可选）
   */
  function renderTextured(tex, opts) {
    opts = opts || {};
    var W = opts.width || 256;
    var H = opts.height || 256;
    var mode = opts.mode || 'plane';
    var filter = opts.filter || 'bilinear';
    var wrapMode = opts.wrap || 'repeat';
    var scale = opts.scale || 1;
    var forceLod = (opts.forceLod === undefined || opts.forceLod === null)
      ? null : opts.forceLod;

    var chain = opts.mipChain || null;
    /* 需要 mip 才建链，省时间 */
    if (filter === 'trilinear' && !chain) {
      chain = buildMipChain(tex);
    }

    var out = new Uint8ClampedArray(W * H * 4);
    var stats = { samples: 0, minLod: Infinity, maxLod: -Infinity, sumLod: 0, count: 0 };

    for (var py = 0; py < H; py++) {
      for (var px = 0; px < W; px++) {
        var di = (py * W + px) * 4;

        /* 屏幕归一化坐标（取像素中心） */
        var sx = (px + 0.5) / W;
        var sy = (py + 0.5) / H;

        var uv = uvForMode(mode, sx, sy, { scale: scale });
        if (!uv) {
          /* 圆外：画成透明 */
          out[di] = 240; out[di + 1] = 240; out[di + 2] = 244; out[di + 3] = 255;
          continue;
        }

        var w = applyWrap(uv.u, uv.v, wrapMode);
        var u = w.u, v = w.v;

        var c;
        if (filter === 'nearest') {
          c = sampleNearest(tex, u, v);
          stats.samples += 1;
        } else if (filter === 'bilinear') {
          c = sampleBilinear(tex, u, v);
          stats.samples += 4;
        } else {
          /* 三线性：先算 LOD */
          var lod;
          if (forceLod !== null) {
            lod = forceLod;
          } else {
            /* 用相邻一个像素的 UV 差估算变化率 */
            var du = 1 / W, dv = 1 / H;
            lod = computeLod(
              du * (mode === 'plane' ? 1 : 0.5), 0,
              0, dv * (mode === 'plane' ? 1 : 0.5),
              tex.width, tex.height
            );
          }
          c = sampleTrilinear(chain, u, v, lod);
          stats.samples += 8;

          stats.minLod = Math.min(stats.minLod, lod);
          stats.maxLod = Math.max(stats.maxLod, lod);
          stats.sumLod += lod;
          stats.count++;
        }

        out[di] = c[0];
        out[di + 1] = c[1];
        out[di + 2] = c[2];
        out[di + 3] = c[3];
      }
    }

    return {
      width: W,
      height: H,
      data: out,
      stats: stats,
      chainLength: chain ? chain.length : 0,
      /** 理论数据量比：mip 链总字节 / 原始字节 */
      mipOverhead: chain
        ? chain.reduce(function (s, t) { return s + t.width * t.height; }, 0) /
          (tex.width * tex.height)
        : 1
    };
  }

  /* ============================================================
     七、质量指标：如何量化「锯齿」和「闪烁」
     ============================================================ */

  /**
   * 相邻像素的色差总和 —— 用来量化锯齿/噪声。
   *
   * 值越大说明画面越「跳」，也就是锯齿或闪烁越严重。
   * 这是判断采样质量最直接的数字。
   */
  function roughness(img) {
    var W = img.width, H = img.height, d = img.data;
    var sum = 0, n = 0;

    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W - 1; x++) {
        var i = (y * W + x) * 4;
        var j = i + 4;
        sum += Math.abs(d[i] - d[j]) +
               Math.abs(d[i + 1] - d[j + 1]) +
               Math.abs(d[i + 2] - d[j + 2]);
        n++;
      }
    }
    return n ? sum / n : 0;
  }

  /**
   * 对比三种过滤在同一个场景下的粗糙度。
   * 这是本项目最核心的一组数字。
   */
  function compareFilters(tex, opts) {
    opts = opts || {};
    var chain = buildMipChain(tex);

    var results = [];
    ['nearest', 'bilinear', 'trilinear'].forEach(function (f) {
      var img = renderTextured(tex, {
        width: opts.width || 200,
        height: opts.height || 200,
        mode: opts.mode || 'plane',
        filter: f,
        wrap: opts.wrap || 'repeat',
        scale: opts.scale || 1,
        mipChain: chain
      });
      results.push({
        filter: f,
        roughness: roughness(img),
        samples: img.stats.samples,
        img: img
      });
    });

    return results;
  }

  /* ============================================================
     七点五、超采样参考图与误差度量
     ============================================================ */

  /**
   * 渲染一张「超采样参考图」作为真值。
   *
   * 做法：在每个输出像素内部取 ss×ss 个样本，**在原图上**做双线性采样，
   * 然后求平均。ss=8 就是每像素 64 个样本，已经非常接近理想结果。
   *
   * 注意：不能用 mip 层来生成真值 —— 那样参考图本身就带了模糊，
   * 拿它当基准会反过来惩罚做了正确滤波的方法。
   *
   * 这就是各种「抗锯齿真值」的标准做法 —— 先算对，再拿它衡量近似方法。
   */
  function renderSupersampled(tex, opts, ss) {
    opts = opts || {};
    ss = ss || 8;

    var W = opts.width || 128;
    var H = opts.height || 128;
    var mode = opts.mode || 'plane';
    var wrapMode = opts.wrap || 'repeat';
    var scale = opts.scale || 1;

    var out = new Uint8ClampedArray(W * H * 4);

    for (var py = 0; py < H; py++) {
      for (var px = 0; px < W; px++) {
        var acc = [0, 0, 0, 0];
        var cnt = 0;

        for (var sy2 = 0; sy2 < ss; sy2++) {
          for (var sx2 = 0; sx2 < ss; sx2++) {
            var fx = (px + (sx2 + 0.5) / ss) / W;
            var fy = (py + (sy2 + 0.5) / ss) / H;

            var uv = uvForMode(mode, fx, fy, { scale: scale });
            if (!uv) continue;

            var w = applyWrap(uv.u, uv.v, wrapMode);

            /* 关键：用第 0 层（原图）采样，不掺 mip。
               真值的定义就是「像素覆盖范围内原图的平均」，
               掺了 mip 就不是真值了 —— 第一版就是这么错的，
               导致三线性看起来比双线性还差。 */
            var c = sampleBilinear(tex, w.u, w.v);

            acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2];
            cnt++;
          }
        }

        var di = (py * W + px) * 4;
        if (cnt === 0) {
          out[di] = 240; out[di + 1] = 240; out[di + 2] = 244; out[di + 3] = 255;
        } else {
          out[di] = Math.round(acc[0] / cnt);
          out[di + 1] = Math.round(acc[1] / cnt);
          out[di + 2] = Math.round(acc[2] / cnt);
          out[di + 3] = 255;
        }
      }
    }

    return { width: W, height: H, data: out };
  }

  /**
   * 两张图之间的平均绝对误差（0-255 尺度）。
   *
   * 这是衡量「近似方法偏离真值多远」的标准指标。
   */
  function errorVsReference(img, ref) {
    if (!img || !ref) return 0;
    if (img.width !== ref.width || img.height !== ref.height) return 0;

    var n = img.width * img.height;
    var sum = 0;

    for (var i = 0; i < n; i++) {
      var j = i * 4;
      sum += Math.abs(img.data[j] - ref.data[j]) +
             Math.abs(img.data[j + 1] - ref.data[j + 1]) +
             Math.abs(img.data[j + 2] - ref.data[j + 2]);
    }

    return sum / (n * 3);
  }

  /**
   * 缩小场景的完整对比 —— 本项目的核心结论就在这里。
   *
   * 三种做法，都缩到同一个尺寸：
   *   1. 最近邻，不用 mip
   *   2. 双线性，不用 mip
   *   3. 三线性，用 mip
   *
   * 然后各自与「超采样真值」比较误差。
   * 结论会是：缩得越厉害，不用 mip 的误差越大；用了 mip 误差保持在低位。
   */
  function compareMinification(tex, opts) {
    opts = opts || {};
    var W = opts.width || 64;
    var H = opts.height || 64;
    var ss = opts.ss || 8;

    var chain = buildMipChain(tex);

    /* 真值 */
    var ref = renderSupersampled(tex, {
      width: W, height: H,
      mode: opts.mode || 'plane',
      wrap: opts.wrap || 'repeat',
      scale: opts.scale || 1
    }, ss);

    var out = [];

    [
      { filter: 'nearest', useMip: false, label: '最近邻（无 mip）' },
      { filter: 'bilinear', useMip: false, label: '双线性（无 mip）' },
      { filter: 'trilinear', useMip: true, label: '三线性（有 mip）' }
    ].forEach(function (cfg) {
      var img;
      if (cfg.useMip) {
        img = renderTextured(tex, {
          width: W, height: H,
          mode: opts.mode || 'plane',
          filter: 'trilinear',
          wrap: opts.wrap || 'repeat',
          scale: opts.scale || 1,
          mipChain: chain
        });
      } else {
        img = renderTextured(tex, {
          width: W, height: H,
          mode: opts.mode || 'plane',
          filter: cfg.filter,
          wrap: opts.wrap || 'repeat',
          scale: opts.scale || 1,
          /* 故意不给 mipChain，模拟「没开 mipmap」 */
          FORCE_NO_MIP: true
        });
      }

      out.push({
        filter: cfg.filter,
        label: cfg.label,
        useMip: cfg.useMip,
        error: errorVsReference(img, ref),
        roughness: roughness(img),
        img: img
      });
    });

    return { reference: ref, results: out };
  }

  /* ============================================================
     八、导出
     ============================================================ */

  global.TextureAlgorithms = {
    makeCheckerboard: makeCheckerboard,
    texel: texel,

    sampleNearest: sampleNearest,
    sampleBilinear: sampleBilinear,
    sampleTrilinear: sampleTrilinear,

    buildMipChain: buildMipChain,
    computeLod: computeLod,

    uvForMode: uvForMode,
    applyWrap: applyWrap,

    renderTextured: renderTextured,
    roughness: roughness,
    compareFilters: compareFilters,

    renderSupersampled: renderSupersampled,
    errorVsReference: errorVsReference,
    compareMinification: compareMinification
  };

})(typeof window !== 'undefined' ? window : globalThis);

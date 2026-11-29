/**
 * 计算机图形学可视化 —— 深度缓冲页面
 * ============================================================
 * 绘制内容：
 *   颜色缓冲 / 深度缓冲伪彩色 / 左右并排对照
 *
 * 伪彩色映射用「近亮远暗」的蓝紫色阶，
 * 这样一眼就能看出哪块区域由哪个三角形占据。
 */
(function (global) {
  'use strict';

  var L = global.LightAlgorithms;

  var state = {
    order: 'far-first',
    zNear: 0.30,
    zFar: 0.80,
    view: 'color'
  };

  var cv, ctx;

  /* 逻辑网格 80×55 */
  var GW = 80, GH = 55;
  var CELL = 6;

  function init() {
    cv = document.getElementById('depthCanvas');
    ctx = cv.getContext('2d');

    document.getElementById('depthOrder').addEventListener('change', function () {
      state.order = this.value;
      draw();
    });

    document.getElementById('zNear').addEventListener('input', function () {
      state.zNear = Number(this.value) / 100;
      document.getElementById('zNearVal').textContent = state.zNear.toFixed(2);
      draw();
    });

    document.getElementById('zFar').addEventListener('input', function () {
      state.zFar = Number(this.value) / 100;
      document.getElementById('zFarVal').textContent = state.zFar.toFixed(2);
      draw();
    });

    document.getElementById('depthView').addEventListener('change', function () {
      state.view = this.value;
      draw();
    });

    document.getElementById('btnDepthRun').addEventListener('click', draw);

    draw();
  }

  /* ============================================================
     场景
     ============================================================ */

  function buildScene() {
    /* 两个三角形在屏幕空间重叠，深度不同 */
    var A = {
      name: 'A',
      p0: { x: 0.14, y: 0.10 },
      p1: { x: 0.92, y: 0.16 },
      p2: { x: 0.36, y: 0.90 },
      z: Math.max(state.zNear, state.zFar),
      color: [0.96, 0.62, 0.28]
    };
    var B = {
      name: 'B',
      p0: { x: 0.50, y: 0.04 },
      p1: { x: 0.96, y: 0.82 },
      p2: { x: 0.20, y: 0.62 },
      z: Math.min(state.zNear, state.zFar),
      color: [0.32, 0.68, 0.94]
    };

    /* 归一化坐标转像素坐标 */
    function toPx(t) {
      return {
        p0: { x: t.p0.x * GW, y: t.p0.y * GH },
        p1: { x: t.p1.x * GW, y: t.p1.y * GH },
        p2: { x: t.p2.x * GW, y: t.p2.y * GH },
        z: t.z,
        color: t.color,
        name: t.name
      };
    }

    return { A: toPx(A), B: toPx(B) };
  }

  /* ============================================================
     绘制
     ============================================================ */

  function draw() {
    if (!ctx) return;

    var scene = buildScene();
    var order = state.order === 'far-first' ? [scene.A, scene.B] : [scene.B, scene.A];

    var buf = L.createDepthBuffer(GW, GH);
    var passA = 0, passB = 0, failB = 0;

    order.forEach(function (tri) {
      var px = L.rasterizeSimple(tri, GW, GH);
      px.forEach(function (pt) {
        var d = L.depthTest(buf, pt.x, pt.y, tri.z, tri.color);
        if (d.passed) {
          if (tri.name === 'A') passA++; else passB++;
        } else if (tri.name === 'B') {
          failB++;
        }
      });
    });

    render(buf);

    document.getElementById('stPassA').textContent = passA;
    document.getElementById('stPassB').textContent = passB;
    document.getElementById('stFailB').textContent = failB;
    document.getElementById('stOverlap').textContent = passB + failB;

    var hint = document.getElementById('depthHint');
    hint.textContent = state.order === 'far-first' ? 'A → B（先远后近）' : 'B → A（先近后远）';

    var v = document.getElementById('depthVerdict');
    if (state.order === 'far-first') {
      v.className = 'verdict ok';
      v.innerHTML = '先画远的 A，再画近的 B。B 的 <strong>' + passB +
        '</strong> 个像素全部通过深度测试，A 被完整覆盖。这是最常见的绘制顺序。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = '先画近的 B，再画远的 A。A 有 <strong>' + failB +
        '</strong> 个像素因为深度更远被丢弃 —— 最终画面与上一种顺序<strong>完全一致</strong>。这就是 Z-buffer 的价值。';
    }
  }

  function render(buf) {
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    var cell = W / GW;
    var cellH = H / GH;

    if (state.view === 'both') {
      /* 左右并排：左颜色，右深度 */
      var halfW = W / 2;
      drawBuffer(0, 0, halfW, H, cell, cellH, 'color');
      drawBuffer(halfW, 0, halfW, H, cell, cellH, 'depth');

      ctx.save();
      ctx.font = 'bold 12px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#1f2937';
      ctx.textAlign = 'center';
      ctx.fillText('颜色缓冲', halfW * 0.5, 22);
      ctx.fillText('深度缓冲（近=亮）', halfW * 1.5, 22);
      ctx.restore();
      return;
    }

    drawBuffer(0, 0, W, H, cell, cellH, state.view);

    /* 边框 */
    ctx.strokeStyle = '#e3e8ef';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, W - 1, H - 1);

    function drawBuffer(ox, oy, regionW, regionH, cw, ch, mode) {
      var scale = regionW / W;
      for (var y = 0; y < GH; y++) {
        for (var x = 0; x < GW; x++) {
          var i = y * GW + x;
          var col = buf.color[i];
          if (!col) continue;

          var rr, gg, bb;
          if (mode === 'color') {
            rr = Math.round(col[0] * 255);
            gg = Math.round(col[1] * 255);
            bb = Math.round(col[2] * 255);
          } else {
            /* 深度伪彩色：近（小 z）亮，远（大 z）暗 */
            var z = buf.depth[i];
            var t = Math.max(0, Math.min(1, z));
            var rgbv = depthColor(t);
            rr = rgbv[0]; gg = rgbv[1]; bb = rgbv[2];
          }

          ctx.fillStyle = 'rgb(' + rr + ',' + gg + ',' + bb + ')';
          ctx.fillRect(ox + x * cw, oy + y * ch, cw, ch);
        }
      }
    }
  }

  /**
   * 深度 → 伪彩色。
   * 近处用亮青，远处用深靛，中间走一档紫 —— 和项目主色一致。
   */
  function depthColor(t) {
    /* t=0 近 → 亮青；t=1 远 → 深靛 */
    var stops = [
      { t: 0, c: [34, 211, 238] },
      { t: 0.5, c: [139, 92, 246] },
      { t: 1, c: [49, 46, 129] }
    ];

    for (var i = 0; i < stops.length - 1; i++) {
      var a = stops[i], b = stops[i + 1];
      if (t >= a.t && t <= b.t) {
        var k = (t - a.t) / (b.t - a.t);
        return [
          Math.round(a.c[0] + (b.c[0] - a.c[0]) * k),
          Math.round(a.c[1] + (b.c[1] - a.c[1]) * k),
          Math.round(a.c[2] + (b.c[2] - a.c[2]) * k)
        ];
      }
    }
    return stops[stops.length - 1].c;
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.depth = {
    init: init,
    onShow: function () { if (ctx) draw(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

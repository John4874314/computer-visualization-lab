/**
 * 计算机图形学可视化 —— 光照页面
 * ============================================================
 * 绘制内容：
 *   左半：完整的 Phong / Blinn-Phong 光照球
 *   右半：三项分量拆解（环境光 / 漫反射 / 镜面高光各一个球）
 *   底部：光源方位指示
 *
 * 逐像素用 ImageData 写入，这是 Canvas 上做软渲染的唯一正路 ——
 * 一个像素一个 fillRect 会慢到无法交互。
 */
(function (global) {
  'use strict';

  var L = global.LightAlgorithms;

  var state = {
    model: 'phong',
    baseColor: [0.36, 0.55, 0.96],
    shininess: 32,
    ks: 0.55,
    az: 45,
    /* 与视线夹角：0° 正对镜头（像头灯），85° 几乎侧掠（像日落） */
    tilt: 35,
    showAmb: true,
    showDif: true,
    showSpec: true
  };

  var cv, ctx, img, imgData;

  /* 逻辑球渲染尺寸：画布 960×420，正好 2 倍 */
  var BW = 480, BH = 210;

  var MATERIALS = [
    { name: '天蓝', c: [0.36, 0.55, 0.96] },
    { name: '琥珀', c: [0.96, 0.62, 0.28] },
    { name: '翠绿', c: [0.22, 0.78, 0.55] },
    { name: '紫罗兰', c: [0.58, 0.42, 0.94] },
    { name: '珊瑚', c: [0.94, 0.42, 0.52] },
    { name: '银灰', c: [0.72, 0.75, 0.80] }
  ];

  function init() {
    cv = document.getElementById('lightCanvas');
    ctx = cv.getContext('2d');

    /* 建一张离屏 ImageData，逐像素写 */
    img = ctx.createImageData(cv.width, cv.height);
    imgData = img.data;

    /* 材质色块 */
    var row = document.getElementById('matRow');
    MATERIALS.forEach(function (m, i) {
      var d = document.createElement('div');
      d.className = 'swatch' + (i === 0 ? ' on' : '');
      d.style.background = L.clamp01(1) && 'rgb(' +
        Math.round(m.c[0] * 255) + ',' + Math.round(m.c[1] * 255) + ',' + Math.round(m.c[2] * 255) + ')';
      d.title = m.name;
      d.addEventListener('click', function () {
        state.baseColor = m.c;
        Array.prototype.forEach.call(row.children, function (x) { x.classList.remove('on'); });
        d.classList.add('on');
        draw();
      });
      row.appendChild(d);
    });

    document.getElementById('lightModel').addEventListener('change', function () {
      state.model = this.value;
      draw();
    });

    document.getElementById('shinRange').addEventListener('input', function () {
      state.shininess = Number(this.value);
      document.getElementById('shinVal').textContent = state.shininess;
      draw();
    });

    document.getElementById('ksRange').addEventListener('input', function () {
      state.ks = Number(this.value) / 100;
      document.getElementById('ksVal').textContent = state.ks.toFixed(2);
      draw();
    });

    document.getElementById('lightAz').addEventListener('input', function () {
      state.az = Number(this.value);
      document.getElementById('lightAzVal').textContent = azName(state.az);
      draw();
    });

    document.getElementById('lightEl').addEventListener('input', function () {
      state.tilt = Number(this.value);
      document.getElementById('lightElVal').textContent = state.tilt + '°';
      draw();
    });

    ['showAmb', 'showDif', 'showSpec'].forEach(function (id) {
      document.getElementById(id).addEventListener('change', function () {
        state[id] = this.checked;
        draw();
      });
    });

    draw();
  }

  /**
   * 方位角转中文名。
   * 约定：az=0 光在右侧，az=45 右上，az=90 正上方（与 lightDir 的 cos/sin 一致）。
   */
  function azName(deg) {
    var names = ['右', '右上', '上', '左上', '左', '左下', '下', '右下'];
    var d = ((deg % 360) + 360) % 360;
    var idx = Math.round(d / 45) % 8;
    return names[idx];
  }

  /* ============================================================
     光源方向
     ============================================================ */

  /**
   * 光源方向 —— 用「绕视轴的球坐标」，保证光源永远落在可见半球内。
   *
   * 相机看向 +z。光源从 +z 出发：
   *   先绕 z 轴转 az（方位角，决定光从左还是从右来）
   *   再偏离视轴 tilt 度（0° 像头灯正打，85° 像落日侧掠）
   *
   * 为什么不用 (cos(el)cos(az), sin(el), cos(el)sin(az))：
   * 那个式子里 az 一转进 90°~270°，z 分量就变成负数，
   * 光源跑到球背面，N·L 恒为负，整颗球只剩环境光 —— 看起来是一团死黑。
   */
  function lightDir() {
    var az = state.az * Math.PI / 180;
    var tilt = state.tilt * Math.PI / 180;

    /* 世界坐标 y 轴向上；az=0 右、az=90 上、az=180 左。
       L 是「从表面指向光源」的方向，所以 y 分量为正即光源在上方。 */
    var dx = Math.sin(tilt) * Math.cos(az);
    var dy = Math.sin(tilt) * Math.sin(az);
    var dz = Math.cos(tilt);

    return L.normalize(L.vec(dx, dy, dz));
  }

  /* ============================================================
     绘制
     ============================================================ */

  function draw() {
    if (!ctx) return;

    var W = cv.width, H = cv.height;

    /* 白底 */
    imgData.fill(255);

    var dir = lightDir();

    /* 逻辑画布 480×210。主球占左三分之一，右侧三个分量球均分剩余空间 */
    var mainR = 72;
    var mainCx = 100, mainCy = 92;
    drawBall(mainCx, mainCy, mainR, dir, W, null);

    var smallR = 40;
    var baseY = 92;
    var xs = [248, 330, 412];
    var titles = ['环境光', '漫反射', '镜面高光'];
    var modes = ['amb', 'dif', 'spec'];

    for (var i = 0; i < 3; i++) {
      drawBall(xs[i], baseY, smallR, dir, W, modes[i]);
    }

    ctx.putImageData(img, 0, 0);

    /* 叠加文字标签（ImageData 写不了字，再画一层）。
       注意：球的坐标是逻辑坐标，标签必须乘以同一套缩放因子，
       否则文字会飘到左边去 —— 这正是第一版标签挤在球心上的原因。 */
    var sx = cv.width / BW;
    var sy = cv.height / BH;

    ctx.save();
    ctx.textAlign = 'center';

    ctx.font = 'bold 13px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#1f2937';
    ctx.fillText(state.model === 'blinn' ? 'Blinn-Phong' : 'Phong',
      mainCx * sx, (mainCy + mainR + 24) * sy);

    ctx.font = '11px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#6b7280';
    ctx.fillText('完整光照', mainCx * sx, (mainCy + mainR + 42) * sy);

    for (var t = 0; t < 3; t++) {
      ctx.font = 'bold 11.5px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#374151';
      ctx.fillText(titles[t], xs[t] * sx, (baseY + smallR + 24) * sy);
    }

    /* 光源指示 */
    drawLightIndicator(ctx, W, H, dir);
    ctx.restore();

    updateStats(dir);
  }

  /**
   * 画一个球。
   * part 为 null 时画完整光照，否则只画对应分量。
   */
  function drawBall(cx, cy, r, lightDir, W, part) {
    var baseColor = state.baseColor;

    /* 这里遍历的是逻辑像素，需要映射到 ImageData 坐标。
       画布是 BW×BH 的逻辑尺寸，实际 ImageData 是 cv.width×cv.height，
       所以用 sx/sy 的缩放因子。 */
    var sx = cv.width / BW;
    var sy = cv.height / BH;

    for (var py = 0; py < BH; py++) {
      for (var px = 0; px < BW; px++) {
        /* 只处理这个球包围盒内的像素，省掉大量无效计算 */
        if (px < cx - r - 1 || px > cx + r + 1) continue;
        if (py < cy - r - 1 || py > cy + r + 1) continue;

        var nx = (px + 0.5 - cx) / r;
        var ny = -(py + 0.5 - cy) / r;
        var d2 = nx * nx + ny * ny;
        if (d2 > 1) continue;

        var nz = Math.sqrt(Math.max(0, 1 - d2));
        var N = L.normalize(L.vec(nx, ny, nz));
        var V = L.vec(0, 0, 1);

        var fn = state.model === 'blinn' ? L.blinnPhong : L.phong;
        var res = fn(N, lightDir, V, baseColor, {
          ka: 0.15,
          kd: 0.75,
          ks: state.ks,
          shininess: state.shininess,
          ambient: 0.18,
          lightColor: [1, 1, 1]
        });

        var col;
        if (!part) {
          /* 完整光照：三项按开关取舍 */
          col = [
            (state.showAmb ? res.ambient[0] : 0) + (state.showDif ? res.diffuse[0] : 0) + (state.showSpec ? res.specular[0] : 0),
            (state.showAmb ? res.ambient[1] : 0) + (state.showDif ? res.diffuse[1] : 0) + (state.showSpec ? res.specular[1] : 0),
            (state.showAmb ? res.ambient[2] : 0) + (state.showDif ? res.diffuse[2] : 0) + (state.showSpec ? res.specular[2] : 0)
          ];
          /* 分量全关时别直接黑掉，留一个极淡的轮廓 */
          if (!state.showAmb && !state.showDif && !state.showSpec) {
            col = [0.94, 0.96, 0.99];
          }
        } else if (part === 'amb') {
          col = res.ambient;
        } else if (part === 'dif') {
          col = res.diffuse;
        } else {
          /* 高光单独看时加一点底，否则大部分区域全黑看不出球 */
          col = [
            res.specular[0] + 0.06,
            res.specular[1] + 0.06,
            res.specular[2] + 0.06
          ];
        }

        /* 映射到 ImageData 像素 */
        var ix = Math.round(px * sx);
        var iy = Math.round(py * sy);
        var ex = Math.round((px + 1) * sx);
        var ey = Math.round((py + 1) * sy);

        var rgbv = [
          Math.round(L.clamp01(col[0]) * 255),
          Math.round(L.clamp01(col[1]) * 255),
          Math.round(L.clamp01(col[2]) * 255)
        ];

        for (var yy = iy; yy < ey; yy++) {
          for (var xx = ix; xx < ex; xx++) {
            var idx = (yy * cv.width + xx) * 4;
            imgData[idx] = rgbv[0];
            imgData[idx + 1] = rgbv[1];
            imgData[idx + 2] = rgbv[2];
            imgData[idx + 3] = 255;
          }
        }
      }
    }
  }

  function drawLightIndicator(c, W, H, dir) {
    /* 右下角一个小罗盘 */
    var cx = W - 70, cy = H - 66, r = 30;

    c.save();
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fillStyle = 'rgba(241,245,249,.9)';
    c.fill();
    c.strokeStyle = '#d5dbe4';
    c.lineWidth = 1;
    c.stroke();

    /* 光方向箭头（屏幕 y 向下，取负） */
    var ex = cx + dir.x * r * 0.82;
    var ey = cy - dir.y * r * 0.82;

    c.beginPath();
    c.moveTo(cx, cy);
    c.lineTo(ex, ey);
    c.strokeStyle = '#f59e0b';
    c.lineWidth = 2.5;
    c.lineCap = 'round';
    c.stroke();

    c.beginPath();
    c.arc(ex, ey, 4, 0, Math.PI * 2);
    c.fillStyle = '#f59e0b';
    c.fill();

    c.beginPath();
    c.arc(cx, cy, 2.5, 0, Math.PI * 2);
    c.fillStyle = '#94a3b8';
    c.fill();

    c.font = '10px sans-serif';
    c.fillStyle = '#6b7280';
    c.textAlign = 'center';
    c.fillText('光源', cx, cy + r + 13);
    c.restore();
  }

  function updateStats(dir) {
    var N = L.vec(0, 0, 1);
    var V = L.vec(0, 0, 1);
    var fn = state.model === 'blinn' ? L.blinnPhong : L.phong;
    var res = fn(N, dir, V, state.baseColor, {
      ka: 0.15, kd: 0.75, ks: state.ks,
      shininess: state.shininess, ambient: 0.18
    });

    function fmt(a) {
      return a.map(function (v) { return v.toFixed(2); }).join(', ');
    }

    document.getElementById('stAmb').textContent = fmt(res.ambient);
    document.getElementById('stDif').textContent = fmt(res.diffuse);
    document.getElementById('stSpec').textContent = fmt(res.specular);
    document.getElementById('stNormal').textContent = '(0, 0, 1)';

    document.getElementById('lightHint').textContent =
      (state.model === 'blinn' ? 'Blinn-Phong' : 'Phong') + ' · 高光指数 ' + state.shininess;
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.light = {
    init: init,
    onShow: function () { if (ctx) draw(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 纹理与采样 —— 过滤与放大页面
 */
(function (global) {
  'use strict';

  var T = global.TextureAlgorithms;

  var SIZES = [64, 256, 512, 1024];
  var FREQ = [8, 64, 128];

  var state = {
    freqIdx: 1,
    sizeIdx: 1,
    tex: null,
    chain: null
  };

  /** 把像素缓冲画到 canvas 上 */
  function blit(canvas, img) {
    canvas.width = img.width;
    canvas.height = img.height;
    var ctx = canvas.getContext('2d');
    var imageData = ctx.createImageData(img.width, img.height);
    imageData.data.set(img.data);
    ctx.putImageData(imageData, 0, 0);
  }

  function makeCanvas(cls) {
    var c = document.createElement('canvas');
    c.className = cls || '';
    return c;
  }

  function init() {
    document.getElementById('freqSelect').addEventListener('change', function () {
      state.freqIdx = FREQ.indexOf(Number(this.value));
      if (state.freqIdx < 0) state.freqIdx = 1;
      rebuildTex();
    });

    document.getElementById('sizeRange').addEventListener('input', function () {
      state.sizeIdx = Number(this.value);
      document.getElementById('sizeVal').textContent = SIZES[state.sizeIdx];
      renderAll();
    });

    document.getElementById('btnRenderFilter').addEventListener('click', renderAll);

    rebuildTex();
  }

  function rebuildTex() {
    var cells = FREQ[state.freqIdx];
    state.tex = T.makeCheckerboard(256, cells, [255, 255, 255], [14, 14, 18]);
    state.chain = T.buildMipChain(state.tex);
    renderAll();
  }

  function renderAll() {
    renderUp();
    renderZoom();
    renderCost();
    renderDown();
  }

  /* ---------- 放大：三种过滤 ---------- */
  function renderUp() {
    var box = document.getElementById('upGrid');
    box.innerHTML = '';

    var size = SIZES[state.sizeIdx];
    var specs = [
      { filter: 'nearest', label: '最近邻', cls: 'bad' },
      { filter: 'bilinear', label: '双线性', cls: 'good' },
      { filter: 'trilinear', label: '三线性（含 mip）', cls: 'best' }
    ];

    specs.forEach(function (spec) {
      var img = T.renderTextured(state.tex, {
        width: size, height: size, mode: 'plane',
        filter: spec.filter, mipChain: state.chain
      });

      var wrap = document.createElement('div');
      wrap.className = 'img-box ' + spec.cls;

      var c = makeCanvas();
      blit(c, img);
      wrap.appendChild(c);

      var lb = document.createElement('div');
      lb.className = 'ib-label';
      lb.textContent = spec.label;
      wrap.appendChild(lb);

      var m = document.createElement('div');
      m.className = 'ib-metric';
      var samples = spec.filter === 'nearest' ? 1 : (spec.filter === 'bilinear' ? 4 : 8);
      m.textContent = samples + ' 次采样/像素';
      wrap.appendChild(m);

      box.appendChild(wrap);
    });

    var v = document.getElementById('upVerdict');
    if (state.freqIdx === 0) {
      v.className = 'verdict info';
      v.innerHTML = '低频纹理（每格 32 texel）放大 <strong>' +
        (size / 8) + ' 倍</strong>：<br>' +
        '最近邻的格子边界是<strong>陡峭</strong>的，双线性把它抹成渐变。<br>' +
        '这不是「谁更对」—— 像素艺术要最近邻，照片要双线性。';
    } else {
      v.className = 'verdict warn';
      v.innerHTML = '高频纹理放大 <strong>' + (size / 4) + ' 倍</strong>：<br>' +
        '看局部放大那一栏 —— 最近邻的方块边界清晰可见，' +
        '双线性是平滑过渡，三线性基本和双线性一样' +
        '（放大时 LOD ≈ 0，mip 不起作用）。';
    }
  }

  /* ---------- 局部放大 ---------- */
  function renderZoom() {
    var box = document.getElementById('zoomWrap');
    box.innerHTML = '';

    var size = SIZES[state.sizeIdx];
    /* 从中心取一个 24×24 的小块 */
    var crop = 24;
    var startX = Math.floor(size / 2 - crop / 2);
    var startY = Math.floor(size / 2 - crop / 2);

    [['nearest', '最近邻'], ['bilinear', '双线性']].forEach(function (pair) {
      var img = T.renderTextured(state.tex, {
        width: size, height: size, mode: 'plane',
        filter: pair[0], mipChain: state.chain
      });

      /* 裁一块出来，放大到 240 */
      var ZOOM = 240;
      var zoomed = {
        width: ZOOM, height: ZOOM,
        data: new Uint8ClampedArray(ZOOM * ZOOM * 4)
      };
      var scale = ZOOM / crop;

      for (var y = 0; y < ZOOM; y++) {
        for (var x = 0; x < ZOOM; x++) {
          var sx = startX + Math.floor(x / scale);
          var sy = startY + Math.floor(y / scale);
          if (sx < 0) sx = 0;
          if (sy < 0) sy = 0;
          if (sx >= size) sx = size - 1;
          if (sy >= size) sy = size - 1;

          var si = (sy * size + sx) * 4;
          var di = (y * ZOOM + x) * 4;
          zoomed.data[di] = img.data[si];
          zoomed.data[di + 1] = img.data[si + 1];
          zoomed.data[di + 2] = img.data[si + 2];
          zoomed.data[di + 3] = 255;
        }
      }

      var panel = document.createElement('div');
      panel.className = 'zoom-panel';

      var c = makeCanvas();
      blit(c, zoomed);
      panel.appendChild(c);

      var lb = document.createElement('div');
      lb.className = 'zp-label';
      lb.textContent = pair[1] + '（放大 ' + Math.round(scale) + '×）';
      panel.appendChild(lb);

      box.appendChild(panel);
    });
  }

  /* ---------- 采样成本 ---------- */
  function renderCost() {
    var box = document.getElementById('costBox');
    var size = SIZES[state.sizeIdx];
    var n = size * size;

    var rows = [
      { name: '最近邻', mult: 1, color: '#dc2626' },
      { name: '双线性', mult: 4, color: '#0284c7' },
      { name: '三线性', mult: 8, color: '#be185d' }
    ];

    var html = '';
    rows.forEach(function (r) {
      var total = n * r.mult;
      var w = (r.mult / 8) * 100;
      html += '<div class="cost-row">' +
        '<span class="cr-name">' + r.name + '</span>' +
        '<span class="cr-track"><span class="cr-fill" style="width:' +
        w.toFixed(1) + '%;background:' + r.color + '"></span></span>' +
        '<span class="cr-val">' + total.toLocaleString() + '</span>' +
        '</div>';
    });

    box.innerHTML = html;

    var v = document.getElementById('costVerdict');
    v.className = 'verdict info';
    v.innerHTML = '输出 <strong>' + size + '×' + size + '</strong>（' +
      n.toLocaleString() + ' 像素）：<br>' +
      '最近邻采 <strong>' + n.toLocaleString() + '</strong> 次，' +
      '双线性 <strong>' + (n * 4).toLocaleString() + '</strong> 次，' +
      '三线性 <strong>' + (n * 8).toLocaleString() + '</strong> 次。<br>' +
      '这就是为什么低端设备宁可关掉三线性 —— <strong>8 倍带宽</strong>换的只是消除闪烁。';
  }

  /* ---------- 缩小对比 ---------- */
  function renderDown() {
    var box = document.getElementById('downGrid');
    box.innerHTML = '';

    /* 固定缩到 48×48（非整比，最能暴露差异） */
    var W = 48;
    var r = T.compareMinification(state.tex, { width: W, height: W, ss: 6 });

    var specs = [
      { key: 'nearest', label: '最近邻（无 mip）', cls: 'bad' },
      { key: 'bilinear', label: '双线性（无 mip）', cls: 'good' },
      { key: 'trilinear', label: '三线性（有 mip）', cls: 'best' }
    ];

    var best = Math.min.apply(null, r.results.map(function (x) { return x.error; }));
    if (best < 0.01) best = 0.01;

    specs.forEach(function (spec) {
      var item = r.results.find(function (x) { return x.filter === spec.key; });

      var wrap = document.createElement('div');
      wrap.className = 'img-box ' + spec.cls;

      var c = makeCanvas();
      blit(c, item.img);
      /* 缩小图本身很小，用 CSS 放大到看得见 */
      c.style.width = '100%';
      c.style.maxWidth = '150px';
      wrap.appendChild(c);

      var lb = document.createElement('div');
      lb.className = 'ib-label';
      lb.textContent = spec.label;
      wrap.appendChild(lb);

      var m = document.createElement('div');
      m.className = 'ib-metric big';
      m.style.color = spec.key === 'trilinear' ? '#15803d'
        : (spec.key === 'bilinear' ? '#92400e' : '#991b1b');
      m.textContent = '误差 ' + item.error.toFixed(1);
      wrap.appendChild(m);

      box.appendChild(wrap);
    });

    document.getElementById('downHint').textContent =
      '256 → ' + W + '（缩小 ' + (256 / W).toFixed(1) + ' 倍）';

    /* 误差表 */
    var body = document.getElementById('errBody');
    var html = '';
    r.results.forEach(function (x) {
      var ratio = x.error / best;
      var cls = x.error === best ? 'ok' : (ratio > 10 ? 'bad' : 'warn');
      html += '<tr>' +
        '<td class="txt">' + x.label + '</td>' +
        '<td class="num"><span class="tag ' + cls + '">' +
        x.error.toFixed(1) + '</span></td>' +
        '<td class="num" style="font-weight:700">' +
        (ratio < 1.01 ? '1×（最好）' : ratio.toFixed(1) + '×') + '</td>' +
        '<td class="txt" style="font-size:11px">' +
        (x.useMip ? '采合适尺度的层' :
          (x.filter === 'nearest' ? '只采 1 个点，整片区域漏掉' : '4 点平均，压了一部分')) +
        '</td>' +
        '</tr>';
    });
    body.innerHTML = html;

    var worst = r.results.find(function (x) { return x.filter === 'nearest'; });
    var tri = r.results.find(function (x) { return x.filter === 'trilinear'; });

    document.getElementById('downVerdict').className = 'verdict warn';
    document.getElementById('downVerdict').innerHTML =
      '高频纹理缩小时，一个屏幕像素覆盖 <strong>' +
      Math.round(Math.pow(256 / W, 2)) + '</strong> 个 texel。<br>' +
      '最近邻只采其中 1 个 → 漏掉其余 ' +
      (Math.round(Math.pow(256 / W, 2)) - 1) + ' 个 → 出现<strong>摩尔纹</strong>，且随视角变化 → <strong>闪烁</strong>。<br>' +
      '三线性选合适的 mip 层 → 误差 <strong>' + tri.error.toFixed(1) +
      '</strong>，比最近邻好 <strong>' +
      (worst.error / tri.error).toFixed(1) + ' 倍</strong>。';

    /* 整比巧合 */
    var lucky = T.compareMinification(state.tex, { width: 32, height: 32, ss: 6 });
    var luckyBi = lucky.results.find(function (x) { return x.filter === 'bilinear'; });
    var luckyNear = lucky.results.find(function (x) { return x.filter === 'nearest'; });

    var lv = document.getElementById('luckyVerdict');
    lv.className = 'verdict info';
    lv.innerHTML = '缩到 <strong>32×32</strong>（整 8 倍）时：<br>' +
      '最近邻误差 <strong>' + luckyNear.error.toFixed(1) + '</strong>，' +
      '双线性 <strong>' + luckyBi.error.toFixed(1) + '</strong>。<br>' +
      '因为 8×8 个 texel 正好一个像素，<strong>采样格与纹理格完全重合</strong>，一点不漏。<br>' +
      '<span style="font-size:11px">我第一次测试就是用 32/16/8 这些尺寸，' +
      '三种方法误差全是 0，看起来「mip 完全没用」。</span>';
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.filter = {
    init: init,
    onShow: function () { renderAll(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

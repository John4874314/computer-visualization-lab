/**
 * 纹理与采样 —— UV 映射页面
 */
(function (global) {
  'use strict';

  var T = global.TextureAlgorithms;

  var TILES = [1, 2, 3, 4];

  var state = {
    tex: null,
    shape: 'plane',
    wrap: 'repeat',
    tileIdx: 0
  };

  function blit(canvas, img) {
    canvas.width = img.width;
    canvas.height = img.height;
    var ctx = canvas.getContext('2d');
    var imageData = ctx.createImageData(img.width, img.height);
    imageData.data.set(img.data);
    ctx.putImageData(imageData, 0, 0);
  }

  function init() {
    /* 用带十字标记的纹理，方便看清方向和翻转 */
    state.tex = T.makeCheckerboard(256, 8, [255, 214, 102], [190, 24, 93], true);

    document.getElementById('shapeSelect').addEventListener('change', function () {
      state.shape = this.value;
      render();
    });

    document.getElementById('wrapSelect').addEventListener('change', function () {
      state.wrap = this.value;
      render();
    });

    document.getElementById('tileRange').addEventListener('input', function () {
      state.tileIdx = Number(this.value);
      document.getElementById('tileVal').textContent = TILES[state.tileIdx];
      render();
    });

    document.getElementById('btnApplyMap').addEventListener('click', render);

    render();
  }

  function render() {
    renderMain();
    renderWrapCompare();
    renderPole();
  }

  /* ---------- 主映射 ---------- */
  function renderMain() {
    var canvas = document.getElementById('mapCanvas');
    var scale = TILES[state.tileIdx];

    var mode = state.shape;
    /* 平铺用 tile 模式 */
    if (scale > 1 && mode === 'plane') mode = 'tile';

    var img = T.renderTextured(state.tex, {
      width: 420, height: 420,
      mode: mode,
      filter: 'bilinear',
      wrap: state.wrap,
      scale: scale
    });

    blit(canvas, img);

    document.getElementById('mapHint').textContent =
      shapeName(state.shape) + ' · ' + state.wrap + ' · ' + scale + '×';

    var note = document.getElementById('mapNote');
    var lines = [];

    lines.push('几何：<b>' + shapeName(state.shape) + '</b>');
    lines.push('WRAP：<b>' + state.wrap + '</b>');
    lines.push('平铺：<b>' + scale + '</b> 次');

    if (state.shape === 'sphere') {
      lines.push('球面用经纬度参数化，两极会被挤压');
    }
    if (scale > 1) {
      lines.push('UV 超过 1 时由 WRAP 模式决定怎么处理');
    }

    note.innerHTML = lines.join('<br>');
  }

  function shapeName(s) {
    if (s === 'plane') return '平面';
    if (s === 'sphere') return '球面';
    return '柱面';
  }

  /* ---------- WRAP 对比 ---------- */
  function renderWrapCompare() {
    var box = document.getElementById('wrapGrid');
    box.innerHTML = '';

    var scale = TILES[state.tileIdx] || 3;
    if (scale < 2) scale = 3;   /* 对比时必须放大平铺次数，否则看不出差别 */

    [
      { mode: 'repeat', label: 'repeat（平铺）' },
      { mode: 'clamp', label: 'clamp（钉边缘）' },
      { mode: 'mirror', label: 'mirror（镜像）' }
    ].forEach(function (spec) {
      var img = T.renderTextured(state.tex, {
        width: 180, height: 180,
        mode: 'tile', filter: 'nearest',
        wrap: spec.mode, scale: scale
      });

      var wrap = document.createElement('div');
      wrap.className = 'img-box';
      wrap.style.maxWidth = '180px';

      var c = document.createElement('canvas');
      blit(c, img);
      c.style.width = '100%';
      wrap.appendChild(c);

      var lb = document.createElement('div');
      lb.className = 'ib-label';
      lb.textContent = spec.label;
      wrap.appendChild(lb);

      box.appendChild(wrap);
    });

    var v = document.getElementById('wrapVerdict');
    v.className = 'verdict warn';
    v.innerHTML = '平铺 ' + scale + ' 次时三种模式的差别最清楚：<br>' +
      '<strong>repeat</strong> —— 每块都从左上角重新开始，接缝处会「跳」。<br>' +
      '<strong>clamp</strong> —— 超出部分全是最边上的那一列/行，' +
      '所以外围变成<strong>条纹拉伸</strong>。<br>' +
      '<strong>mirror</strong> —— 相邻块翻转，接缝处<strong>连续</strong>，' +
      '所以看起来更自然（常用于无缝贴图）。';
  }

  /* ---------- 球面极点 ---------- */
  function renderPole() {
    var v = document.getElementById('poleVerdict');

    if (state.shape !== 'sphere') {
      v.className = 'verdict info';
      v.innerHTML = '把上面的几何切成「球面」，可以看到两极的挤压。<br>' +
        '现在显示的是' + shapeName(state.shape) + '，没有这个问题。';
      return;
    }

    v.className = 'verdict bad';
    v.innerHTML = '<strong>两极正在发生挤压。</strong><br>' +
      '整条纬线塌缩成一个点，所以纹理在顶点处被压成一条线。<br>' +
      '这是<strong>参数化本身的问题</strong>，不是实现错误 —— ' +
      '经纬度映射必然有极点。<br>' +
      '<span style="font-size:11px">工业界的解法：cubemap（六面投影）、' +
      '或改用三维程序化纹理。</span>';
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.map = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 纹理与采样 —— Mipmap 页面
 */
(function (global) {
  'use strict';

  var T = global.TextureAlgorithms;

  var SCALES = [1, 2, 4, 8, 16, 32];

  var state = {
    tex: null,
    chain: null,
    activeLod: 2,
    lodScaleIdx: 2,
    forceLod: 0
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
    /* 高频纹理最能体现 mip 的作用 */
    /* 128 格 = 每格 2 texel，高频到几乎极限 —— 缩小时最容易暴露混叠 */
    state.tex = T.makeCheckerboard(256, 128, [255, 255, 255], [14, 14, 18]);
    state.chain = T.buildMipChain(state.tex);

    document.getElementById('lodScaleRange').addEventListener('input', function () {
      state.lodScaleIdx = Number(this.value);
      document.getElementById('lodScaleVal').textContent = SCALES[state.lodScaleIdx];
      renderLodCalc();
    });

    document.getElementById('forceLodRange').addEventListener('input', function () {
      state.forceLod = Number(this.value);
      document.getElementById('forceLodVal').textContent = state.forceLod;
      renderForce();
    });

    renderChain();
    renderMem();
    renderLodCalc();
    renderCompare();
    renderForce();
  }

  /* ---------- mip 链 ---------- */
  function renderChain() {
    var box = document.getElementById('mipChain');
    box.innerHTML = '';

    state.chain.forEach(function (t, i) {
      var level = document.createElement('div');
      level.className = 'mip-level' + (i === state.activeLod ? ' active' : '');

      var c = document.createElement('canvas');
      blit(c, t);
      /* 尺寸按层数递减，最小 24px 以免看不见 */
      var w = Math.max(24, 130 >> (i * 0.55));
      c.style.width = w + 'px';
      c.style.height = w + 'px';
      level.appendChild(c);

      var lb = document.createElement('div');
      lb.className = 'ml-label';
      lb.textContent = 'L' + i + ' · ' + t.width;
      level.appendChild(lb);

      level.addEventListener('click', function () {
        state.activeLod = i;
        renderChain();
      });

      box.appendChild(level);
    });

    document.getElementById('mipVerdict').className = 'verdict info';
    document.getElementById('mipVerdict').innerHTML =
      '纹理 256×256，共 <strong>' + state.chain.length + '</strong> 层。<br>' +
      '每层面积是上层的 1/4，所以整条链只多占 <strong>33%</strong> 内存。<br>' +
      '<span style="font-size:11px">点任意一层可以看到它的尺寸与用途。</span>';
  }

  /* ---------- 内存开销 ---------- */
  function renderMem() {
    var base = state.tex.width * state.tex.height;
    var total = 0;
    state.chain.forEach(function (t) { total += t.width * t.height; });

    document.getElementById('memBase').textContent =
      (base * 4 / 1024).toFixed(0) + ' KB';
    document.getElementById('memTotal').textContent =
      (total * 4 / 1024).toFixed(0) + ' KB';
    document.getElementById('memRatio').textContent =
      (total / base).toFixed(3) + '×';
    document.getElementById('memLevels').textContent = state.chain.length;

    var v = document.getElementById('memVerdict');
    v.className = 'verdict warn';
    v.innerHTML = '原始 <strong>' + base.toLocaleString() + '</strong> 像素，' +
      '含 mip 共 <strong>' + total.toLocaleString() + '</strong> 像素。<br>' +
      '比值 <strong>' + (total / base).toFixed(3) + '×</strong>。<br>' +
      '这是等比级数：1 + 1/4 + 1/16 + … = <strong>4/3</strong>。<br>' +
      '<span style="font-size:11px">用 33% 内存换掉几乎全部缩小混叠 —— ' +
      '图形学里性价比最高的一笔交易之一。</span>';
  }

  /* ---------- LOD 计算演示 ---------- */
  function renderLodCalc() {
    var scale = SCALES[state.lodScaleIdx];
    var lod = Math.log2(scale);

    var box = document.getElementById('lodCalc');
    var w = 256 / scale;

    box.innerHTML =
      '<div>缩小 <strong>' + scale + '×</strong>：256 → ' +
      Math.round(w) + '</div>' +
      '<div style="margin-top:4px">' +
      '<span style="color:#94a3b8">LOD</span> = log₂(' + scale + ') = ' +
      '<strong style="color:#be185d">' + lod.toFixed(2) + '</strong></div>' +
      '<div style="margin-top:4px;color:var(--text-mute);font-size:10px">' +
      '也就是「用第 ' + lod.toFixed(1) + ' 层」</div>';

    var v = document.getElementById('lodVerdict');
    v.className = 'verdict info';

    if (Number.isInteger(lod)) {
      v.innerHTML = '整比缩小：LOD 正好是整数 <strong>' + lod +
        '</strong>，所以只用到第 ' + lod + ' 层，不涉及层间插值。';
    } else {
      var lo = Math.floor(lod);
      var hi = Math.ceil(lod);
      var f = lod - lo;
      v.innerHTML = '非整比：LOD = <strong>' + lod.toFixed(2) + '</strong>，' +
        '落在第 ' + lo + ' 层和第 ' + hi + ' 层之间。<br>' +
        '三线性就是：<strong>第 ' + lo + ' 层 × ' + (1 - f).toFixed(2) +
        ' + 第 ' + hi + ' 层 × ' + f.toFixed(2) + '</strong>。';
    }
  }

  /* ---------- 用 mip vs 不用 mip ---------- */
  function renderCompare() {
    var box = document.getElementById('mipCompare');
    box.innerHTML = '';

    /* 24 而不是 32：32 正好是 2 的幂，会和 2 的幂大小的棋格对齐，
       双线性恰好平均成中灰，两张图看起来一模一样（粗糙度都是 0）。
       24 是非整比，混叠就藏不住了。 */
    var W = 24;
    var noMip = T.renderTextured(state.tex, {
      width: W, height: W, mode: 'plane', filter: 'bilinear'
    });
    var withMip = T.renderTextured(state.tex, {
      width: W, height: W, mode: 'plane', filter: 'trilinear',
      mipChain: state.chain
    });

    /* 用粗糙度量化差别 */
    var roughNo = T.roughness(noMip);
    var roughMip = T.roughness(withMip);

    [
      { img: noMip, label: '不用 mip（双线性）', cls: 'bad' },
      { img: withMip, label: '用 mip（三线性）', cls: 'best' }
    ].forEach(function (spec) {
      var wrap = document.createElement('div');
      wrap.className = 'img-box ' + spec.cls;

      var c = document.createElement('canvas');
      blit(c, spec.img);
      c.style.width = '100%';
      c.style.maxWidth = '200px';
      wrap.appendChild(c);

      var lb = document.createElement('div');
      lb.className = 'ib-label';
      lb.textContent = spec.label;
      wrap.appendChild(lb);

      var mt = document.createElement('div');
      mt.className = 'ib-metric big';
      var rv = spec.img === noMip ? roughNo : roughMip;
      mt.style.color = rv > 50 ? '#991b1b' : '#15803d';
      mt.textContent = '粗糙度 ' + rv.toFixed(1);
      wrap.appendChild(mt);

      box.appendChild(wrap);
    });

    var v = document.getElementById('mipCompareVerdict');
    v.className = 'verdict warn';
    v.innerHTML = '缩到 <strong>24×24</strong>（约 1/10.7）时：<br>' +
      '不用 mip 的双线性只能「4 点平均」，高频纹理会<strong>变成摩尔纹</strong>（规律的干涉条纹）' +
      '（粗糙度 ' + roughNo.toFixed(1) + '）—— ' +
      '而且换个视角条纹图案就会变，这就是<strong>闪烁</strong>。<br>' +
      '用 mip 后采的是接近 L3.4 的层，细节已被预先平均好，' +
      '结果是一块<strong>稳定的灰</strong>（粗糙度 ' + roughMip.toFixed(1) + '）。<br>' +
      '<span style="font-size:11px">注意：缩到 32 时两者会<strong>看起来一样</strong>，' +
      '因为 32 正好和 2 的幂棋格对齐 —— 这是「巧合」，不是「mip 没用」。</span>';
  }

  /* ---------- 强制某一层 ---------- */
  function renderForce() {
    var box = document.getElementById('forceGrid');
    box.innerHTML = '';

    /* 60 而不是 64：64 会和 2 的幂棋格对齐，看不出混叠 */
    var W = 60;
    var lod = state.forceLod;

    var img = T.renderTextured(state.tex, {
      width: W, height: W, mode: 'plane', filter: 'trilinear',
      mipChain: state.chain, forceLod: lod
    });

    var wrap = document.createElement('div');
    wrap.className = 'img-box';
    wrap.style.maxWidth = '240px';

    var c = document.createElement('canvas');
    blit(c, img);
    c.style.width = '100%';
    c.style.maxWidth = '220px';
    wrap.appendChild(c);

    var lb = document.createElement('div');
    lb.className = 'ib-label';
    lb.textContent = '强制 LOD ' + lod + '（' +
      state.chain[lod].width + '×' + state.chain[lod].height + '）';
    wrap.appendChild(lb);

    box.appendChild(wrap);

    document.getElementById('forceHint').textContent =
      '层 ' + lod + ' / ' + (state.chain.length - 1);

    var v = document.getElementById('forceVerdict');
    var correctLod = Math.log2(256 / W);

    if (lod < correctLod - 0.5) {
      v.className = 'verdict bad';
      v.innerHTML = '强制 LOD <strong>' + lod + '</strong> 太小 —— ' +
        '用了比需要更清晰的层。<br>' +
        '看起来「更锐利」，但实际是<strong>混叠</strong>：' +
        '像素之间的细节被丢掉又随机采样，换视角就会闪。<br>' +
        '<span style="font-size:11px">正确值应该是 LOD ≈ ' +
        correctLod.toFixed(1) + '。</span>';
    } else if (lod > correctLod + 0.5) {
      v.className = 'verdict warn';
      v.innerHTML = '强制 LOD <strong>' + lod + '</strong> 太大 —— ' +
        '用了比需要更模糊的层。<br>' +
        '不会闪烁，但纹理<strong>糊成一片</strong>，白丢了细节。<br>' +
        '<span style="font-size:11px">正确值应该是 LOD ≈ ' +
        correctLod.toFixed(1) + '。</span>';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = 'LOD <strong>' + lod + '</strong> 正好接近正确值 ' +
        correctLod.toFixed(1) + ' —— 清晰度与稳定性兼顾。';
    }
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.mip = {
    init: init,
    onShow: function () {
      renderChain();
      renderMem();
      renderLodCalc();
      renderCompare();
      renderForce();
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);

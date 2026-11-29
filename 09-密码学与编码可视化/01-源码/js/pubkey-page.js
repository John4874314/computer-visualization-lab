/**
 * 密码学与编码可视化 —— 公钥页面
 * ============================================================
 * 三块内容：
 *   1. RSA 密钥参数与加密解密链路（画成流程）
 *   2. 快速幂逐步展开（每一轮平方 + 按需相乘）
 *   3. 离散对数的穷举成本曲线
 */
(function (global) {
  'use strict';

  var P = global.PublicKeyAlgorithms;

  var state = {
    rsaId: 'small',
    msg: 65,
    dhId: 'tiny',
    rsa: null,
    dh: null
  };

  var rsaCanvas, rsaCtx, dhCanvas, dhCtx;

  function init() {
    rsaCanvas = document.getElementById('rsaCanvas');
    rsaCtx = rsaCanvas.getContext('2d');
    dhCanvas = document.getElementById('dhCanvas');
    dhCtx = dhCanvas.getContext('2d');

    var rs = document.getElementById('rsaPreset');
    P.RSA_PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      rs.appendChild(o);
    });
    rs.value = state.rsaId;
    rs.addEventListener('change', function () {
      state.rsaId = rs.value;
      var p = findRsa(rs.value);
      state.msg = p.msg;
      document.getElementById('rsaMsg').value = p.msg;
      recompute();
    });

    document.getElementById('rsaMsg').addEventListener('input', function () {
      state.msg = Number(this.value) || 0;
      recompute();
    });

    var ds = document.getElementById('dhPreset');
    P.DH_PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      ds.appendChild(o);
    });
    ds.value = state.dhId;
    ds.addEventListener('change', function () {
      state.dhId = ds.value;
      recompute();
    });

    recompute();
  }

  function findRsa(id) {
    for (var i = 0; i < P.RSA_PRESETS.length; i++) {
      if (P.RSA_PRESETS[i].id === id) return P.RSA_PRESETS[i];
    }
    return P.RSA_PRESETS[0];
  }

  function findDh(id) {
    for (var i = 0; i < P.DH_PRESETS.length; i++) {
      if (P.DH_PRESETS[i].id === id) return P.DH_PRESETS[i];
    }
    return P.DH_PRESETS[0];
  }

  /* ============================================================
     计算
     ============================================================ */

  function recompute() {
    var rp = findRsa(state.rsaId);

    /* 明文必须小于 n；超了就夹住 */
    var keys;
    try {
      keys = P.rsaKeygen(rp.p, rp.q, rp.e);
    } catch (e) {
      document.getElementById('rsaVerdict').textContent = '参数无效：' + e.message;
      return;
    }

    if (state.msg >= keys.n) {
      state.msg = keys.n - 1;
      document.getElementById('rsaMsg').value = state.msg;
    }

    var cipher = P.rsaEncrypt(state.msg, keys.publicKey);
    var back = P.rsaDecrypt(cipher, keys.privateKey);

    state.rsa = {
      keys: keys,
      msg: state.msg,
      cipher: cipher,
      back: back,
      ok: back === state.msg
    };

    renderRsa();

    /* DH */
    var dp = findDh(state.dhId);
    var dh = P.diffieHellman(dp.p, dp.g, dp.a, dp.b);
    state.dh = { params: dp, res: dh };

    var crack = P.solveDiscreteLog(dp.g, dh.alicePublic, dp.p);
    state.dh.crack = crack;

    renderDh();
  }

  /* ============================================================
     RSA 渲染
     ============================================================ */

  function renderRsa() {
    var r = state.rsa;
    var k = r.keys;

    document.getElementById('rsaP').textContent = k.p;
    document.getElementById('rsaQ').textContent = k.q;
    document.getElementById('rsaN').textContent = k.n;
    document.getElementById('rsaPhi').textContent = k.phi;
    document.getElementById('rsaE').textContent = k.e;
    document.getElementById('rsaD').textContent = k.d;

    document.getElementById('rsaHint').textContent = 'n = ' + k.n + ' · φ = ' + k.phi;

    var v = document.getElementById('rsaVerdict');
    if (r.ok) {
      v.className = 'verdict ok';
      v.innerHTML = 'm = <strong>' + r.msg + '</strong> → c = ' + r.msg + '^' + k.e +
        ' mod ' + k.n + ' = <strong>' + r.cipher + '</strong> → c^' + k.d +
        ' mod ' + k.n + ' = <strong>' + r.back + '</strong> ✓ 解密回原文';
    } else {
      v.className = 'verdict danger';
      v.innerHTML = '解密结果 ' + r.back + ' 与原文 ' + r.msg + ' 不一致 —— 参数有问题！';
    }

    drawRsaChain();
    renderModPowSteps();
  }

  /** 画一条加密解密链路：明文 → 加密 → 密文 → 解密 → 明文 */
  function drawRsaChain() {
    if (!rsaCtx) return;

    var W = rsaCanvas.width, Hh = rsaCanvas.height;
    rsaCtx.clearRect(0, 0, W, Hh);
    rsaCtx.fillStyle = '#ffffff';
    rsaCtx.fillRect(0, 0, W, Hh);

    var r = state.rsa;
    var k = r.keys;

    var nodes = [
      { label: '明文 m', value: String(r.msg), color: '#3b56d4', bg: '#eef1fe' },
      { label: '加密', value: 'm^e mod n', color: '#d97706', bg: '#fef3c7' },
      { label: '密文 c', value: String(r.cipher), color: '#c026d3', bg: '#fae8ff' },
      { label: '解密', value: 'c^d mod n', color: '#d97706', bg: '#fef3c7' },
      { label: '还原 m', value: String(r.back), color: '#047857', bg: '#d1fae5' }
    ];

    var n = nodes.length;
    var boxW = 148, boxH = 86;
    var gap = (W - n * boxW) / (n + 1);
    var y = Hh / 2 - boxH / 2;

    nodes.forEach(function (nd, i) {
      var x = gap + i * (boxW + gap);

      /* 圆角矩形 */
      roundRect(rsaCtx, x, y, boxW, boxH, 10);
      rsaCtx.fillStyle = nd.bg;
      rsaCtx.fill();
      rsaCtx.strokeStyle = nd.color;
      rsaCtx.lineWidth = 2;
      rsaCtx.stroke();

      rsaCtx.fillStyle = nd.color;
      rsaCtx.font = 'bold 12px "PingFang SC", sans-serif';
      rsaCtx.textAlign = 'center';
      rsaCtx.fillText(nd.label, x + boxW / 2, y + 24);

      rsaCtx.fillStyle = '#1f2937';
      rsaCtx.font = 'bold 17px "Cascadia Code", Consolas, monospace';
      rsaCtx.fillText(nd.value, x + boxW / 2, y + 50);

      rsaCtx.fillStyle = '#6b7280';
      rsaCtx.font = '10.5px "PingFang SC", sans-serif';
      rsaCtx.fillText(i === 0 || i === 4 ? '公开' : (i === 1 || i === 3 ? '' : '公开信道'),
        x + boxW / 2, y + 72);

      /* 箭头 */
      if (i < n - 1) {
        var ax = x + boxW + 4;
        var ay = y + boxH / 2;
        var bx = x + boxW + gap - 4;

        rsaCtx.beginPath();
        rsaCtx.moveTo(ax, ay);
        rsaCtx.lineTo(bx, ay);
        rsaCtx.strokeStyle = '#cbd5e1';
        rsaCtx.lineWidth = 2;
        rsaCtx.stroke();

        rsaCtx.beginPath();
        rsaCtx.moveTo(bx, ay);
        rsaCtx.lineTo(bx - 8, ay - 5);
        rsaCtx.lineTo(bx - 8, ay + 5);
        rsaCtx.closePath();
        rsaCtx.fillStyle = '#cbd5e1';
        rsaCtx.fill();
      }
    });

    /* 顶部标注：谁用哪把钥匙 */
    rsaCtx.fillStyle = '#6b7280';
    rsaCtx.font = '11px "PingFang SC", sans-serif';
    rsaCtx.textAlign = 'center';
    rsaCtx.fillText('加密用公钥 (e, n)，解密用私钥 (d, n)', W / 2, 22);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /** 快速幂逐步：把指数的二进制展开摊开 */
  function renderModPowSteps() {
    var r = state.rsa;
    var k = r.keys;

    var gen = P.modPowFrames(r.msg, k.e, k.n);
    var steps = [];
    var it = gen.next();
    while (!it.done) {
      steps.push(it.value);
      it = gen.next();
    }

    var el = document.getElementById('modpowSteps');
    var html = '';

    /* 表头 */
    html += '<div class="bytes-row" style="font-size:11px;color:var(--text-mute);padding:0 0 2px">';
    ['轮', '指数剩余', '当前位', '底数', '乘了吗', '结果'].forEach(function (t) {
      html += '<div style="flex:1;text-align:center">' + t + '</div>';
    });
    html += '</div>';

    steps.forEach(function (s, i) {
      html += '<div class="bytes-row">';
      html += cell(i + 1);
      html += cell(s.expLeft);
      html += cell(s.bit, s.bit === 1 ? 'changed' : '');
      html += cell(s.base);
      html += cell(s.multiplied ? '是' : '—', s.multiplied ? 'changed' : '');
      html += cell(s.resultAfter);
      html += '</div>';
    });

    el.innerHTML = html;

    function cell(v, extra) {
      return '<div class="byte-cell ' + (extra || '') + '">' + v + '</div>';
    }
  }

  /* ============================================================
     DH 渲染
     ============================================================ */

  function renderDh() {
    var d = state.dh;
    var res = d.res;
    var dp = d.params;

    document.getElementById('dhA').textContent = res.alicePublic;
    document.getElementById('dhB').textContent = res.bobPublic;
    document.getElementById('dhSA').textContent = res.sharedAlice;
    document.getElementById('dhSB').textContent = res.sharedBob;

    var v = document.getElementById('dhVerdict');
    if (res.match) {
      v.className = 'verdict ok';
      v.innerHTML = '两边算出的共享密钥相同：<strong>' + res.sharedAlice + '</strong>。' +
        '中间人只看到 p=' + dp.p + ', g=' + dp.g +
        ', A=' + res.alicePublic + ', B=' + res.bobPublic + '。';
    } else {
      v.className = 'verdict danger';
      v.innerHTML = '两边算出的密钥不同，参数有问题！';
    }

    var crack = d.crack;
    document.getElementById('dhHint').textContent =
      crack.found ? ('穷举 ' + crack.tried + ' 次找到 a=' + crack.x) : ('搜了 ' + crack.tried + ' 次未找到');

    drawDhCurve();
  }

  /**
   * 画「穷举成本」曲线：横轴是 p 的量级，纵轴是期望尝试次数。
   * 用对数纵轴，因为增长是指数的。
   */
  function drawDhCurve() {
    if (!dhCtx) return;

    var W = dhCanvas.width, Hh = dhCanvas.height;
    dhCtx.clearRect(0, 0, W, Hh);
    dhCtx.fillStyle = '#ffffff';
    dhCtx.fillRect(0, 0, W, Hh);

    var padL = 62, padB = 34, padT = 18, padR = 16;
    var plotW = W - padL - padR;
    var plotH = Hh - padT - padB;

    /* 横轴：p 的位数 2..20；纵轴：log10(尝试次数) */
    var points = [];
    for (var bits = 2; bits <= 20; bits++) {
      /* 平均要试 p/2 次，p ≈ 10^(bits*0.301) */
      var logTries = (bits * 0.301) - 0.301;
      points.push({ bits: bits, log: logTries });
    }

    var maxLog = 6;

    /* 网格 */
    dhCtx.strokeStyle = '#f1f5f9';
    dhCtx.lineWidth = 1;
    for (var g = 0; g <= 6; g++) {
      var gy = padT + plotH - plotH * g / 6;
      dhCtx.beginPath();
      dhCtx.moveTo(padL, gy);
      dhCtx.lineTo(W - padR, gy);
      dhCtx.stroke();
    }

    /* 曲线 */
    dhCtx.beginPath();
    points.forEach(function (pt, i) {
      var x = padL + plotW * (pt.bits - 2) / 18;
      var y = padT + plotH - plotH * Math.min(pt.log, maxLog) / maxLog;
      if (i === 0) dhCtx.moveTo(x, y);
      else dhCtx.lineTo(x, y);
    });
    dhCtx.strokeStyle = '#c026d3';
    dhCtx.lineWidth = 3;
    dhCtx.lineJoin = 'round';
    dhCtx.stroke();

    /* 当前参数所在位置 */
    var dp = state.dh.params;
    var curBits = String(dp.p).length * 3.32; /* 十进制位数 → 大约的二进制位数 */
    var curLog = curBits * 0.301 - 0.301;
    var cx = padL + plotW * Math.max(0, Math.min(1, (curBits - 2) / 18));
    var cy = padT + plotH - plotH * Math.min(curLog, maxLog) / maxLog;

    dhCtx.beginPath();
    dhCtx.arc(cx, cy, 7, 0, Math.PI * 2);
    dhCtx.fillStyle = '#ef4444';
    dhCtx.fill();
    dhCtx.strokeStyle = '#fff';
    dhCtx.lineWidth = 2.5;
    dhCtx.stroke();

    dhCtx.fillStyle = '#991b1b';
    dhCtx.font = 'bold 11px "PingFang SC", sans-serif';
    dhCtx.textAlign = 'center';
    dhCtx.fillText('当前 p=' + dp.p, cx, cy - 14);

    /* 坐标轴 */
    dhCtx.fillStyle = '#545d6b';
    dhCtx.font = '11px "PingFang SC", sans-serif';
    dhCtx.textAlign = 'center';
    for (var t = 2; t <= 20; t += 3) {
      var tx = padL + plotW * (t - 2) / 18;
      dhCtx.fillText(t, tx, padT + plotH + 18);
    }
    dhCtx.fillText('p 的二进制位数', padL + plotW / 2, Hh - 4);

    dhCtx.textAlign = 'right';
    for (var e = 0; e <= 6; e++) {
      var ey = padT + plotH - plotH * e / 6;
      dhCtx.fillText('10^' + e, padL - 8, ey + 4);
    }

    dhCtx.save();
    dhCtx.translate(14, padT + plotH / 2);
    dhCtx.rotate(-Math.PI / 2);
    dhCtx.textAlign = 'center';
    dhCtx.fillText('期望尝试次数', 0, 0);
    dhCtx.restore();
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.pubkey = {
    init: init,
    onShow: function () {
      if (rsaCtx) { drawRsaChain(); drawDhCurve(); }
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);

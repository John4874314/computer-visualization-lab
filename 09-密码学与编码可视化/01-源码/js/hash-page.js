/**
 * 密码学与编码可视化 —— 哈希页面
 * ============================================================
 * 这个页面的核心是「雪崩效应」的可视化：
 *   上半：摘要逐字节显示，翻转的 bit 标红
 *   下半：完整雪崩测试的直方图
 */
(function (global) {
  'use strict';

  var H = global.HashAlgorithms;

  var state = {
    presetId: 'hello',
    algo: 'sha256',
    text: 'hello',
    flipBit: 0,
    crcFrame: 0,
    crcFrames: [],
    avalanche: null
  };

  var avCanvas, avCtx;

  function init() {
    avCanvas = document.getElementById('avCanvas');
    avCtx = avCanvas.getContext('2d');

    var sel = document.getElementById('hashPreset');
    H.PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      sel.appendChild(o);
    });
    sel.value = state.presetId;
    sel.addEventListener('change', function () {
      state.presetId = sel.value;
      var p = findPreset(sel.value);
      document.getElementById('hashInput').value = p.text;
      state.text = p.text;
      resetAll();
    });

    document.getElementById('hashInput').addEventListener('input', function () {
      state.text = this.value;
      resetAll();
    });

    document.getElementById('hashAlgo').addEventListener('change', function () {
      state.algo = this.value;
      resetAll();
    });

    document.getElementById('flipRange').addEventListener('input', function () {
      /* 滑块上限随输入长度变化，但只取前 8 个 bit 更方便观察 */
      state.flipBit = Number(this.value);
      document.getElementById('flipIdx').textContent = state.flipBit;
      render();
    });

    document.getElementById('markFlip').addEventListener('change', render);

    document.getElementById('btnAvalanche').addEventListener('click', runAvalanche);

    document.getElementById('btnCrcStep').addEventListener('click', crcStep);
    document.getElementById('btnCrcReset').addEventListener('click', function () {
      state.crcFrame = 0;
      render();
    });

    resetAll();
  }

  function findPreset(id) {
    for (var i = 0; i < H.PRESETS.length; i++) {
      if (H.PRESETS[i].id === id) return H.PRESETS[i];
    }
    return H.PRESETS[0];
  }

  /* ============================================================
     计算
     ============================================================ */

  function hashFn() {
    if (state.algo === 'sha256') return H.sha256;
    if (state.algo === 'crc32') {
      return function (bytes) {
        var v = H.crc32(bytes);
        return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
      };
    }
    return function (bytes) {
      var v = H.fletcher16(bytes);
      return [(v >>> 8) & 0xff, v & 0xff];
    };
  }

  function digestBits() {
    return state.algo === 'sha256' ? 256 : (state.algo === 'crc32' ? 32 : 16);
  }

  function resetAll() {
    var bytes = H.utf8Bytes(state.text);

    /* 滑块上限：min(字节数×8, 32)，最多试 32 个 bit 位置 */
    var maxBit = Math.max(0, Math.min(bytes.length * 8, 32) - 1);
    var slider = document.getElementById('flipRange');
    slider.max = Math.max(0, maxBit);
    if (state.flipBit > maxBit) state.flipBit = 0;
    slider.value = state.flipBit;
    document.getElementById('flipIdx').textContent = state.flipBit;

    document.getElementById('hashLen').textContent = bytes.length + ' 字节';
    document.getElementById('stTotalBits').textContent = digestBits();

    state.avalanche = null;
    state.crcFrame = 0;
    state.crcFrames = [];

    if (state.algo === 'crc32') {
      state.crcFrames = collect(H.crc32Frames(bytes));
    }

    document.getElementById('avHint').textContent = '未运行';
    render();
  }

  function collect(gen) {
    var out = [];
    var r = gen.next();
    while (!r.done) {
      out.push(r.value);
      r = gen.next();
    }
    return out;
  }

  /* ============================================================
     绘制
     ============================================================ */

  function render() {
    var bytes = H.utf8Bytes(state.text);
    var fn = hashFn();
    var dig = fn(bytes);

    document.getElementById('hashHint').textContent =
      (state.algo === 'sha256' ? 'SHA-256 · 256 bit' :
        state.algo === 'crc32' ? 'CRC-32 · 32 bit' : 'Fletcher-16 · 16 bit');

    /* 主体摘要 */
    var out = document.getElementById('hashOut');
    out.innerHTML = dig.map(function (b) {
      return '<span class="pair">' + H.toHex([b]) + '</span>';
    }).join('');

    /* 翻转一位后的对比 */
    var diffBox = document.getElementById('hashDiff');
    if (bytes.length === 0) {
      diffBox.innerHTML = '<span style="color:var(--text-mute)">输入为空，无法翻转 bit</span>';
      document.getElementById('stFlipBits').textContent = '0';
      document.getElementById('stRatio').textContent = '0%';
      drawAvalanche();
      return;
    }

    var flipped = H.flipBit(bytes, state.flipBit);
    var dig2 = fn(flipped);
    var dist = H.hammingDistance(dig, dig2);
    var total = dig.length * 8;

    var mark = document.getElementById('markFlip').checked;
    var html = '';
    for (var i = 0; i < dig.length; i++) {
      var a = dig[i], b = dig2[i];
      if (a === b) {
        html += '<span class="pair same">' + H.toHex([a]) + '</span> ';
      } else if (mark) {
        /* 逐 bit 标出哪些位变了 */
        for (var bit = 7; bit >= 0; bit--) {
          var ba = (a >> bit) & 1, bb = (b >> bit) & 1;
          if (ba !== bb) {
            html += '<span class="pair flip">' + (bb ? '1' : '0') + '</span>';
          } else {
            html += '<span class="pair same">' + ba + '</span>';
          }
        }
        html += ' ';
      } else {
        html += '<span class="pair flip">' + H.toHex([b]) + '</span> ';
      }
    }
    diffBox.innerHTML = html;

    document.getElementById('stFlipBits').textContent = dist;
    var ratio = dist / total;
    var rEl = document.getElementById('stRatio');
    rEl.textContent = (ratio * 100).toFixed(1) + '%';

    /* 期望 50%；偏离太远标红 */
    if (state.algo === 'sha256') {
      rEl.className = 'v small ' + (Math.abs(ratio - 0.5) < 0.15 ? 'ok' : 'warn');
    } else {
      rEl.className = 'v small danger';
    }

    updateVerdict(ratio, dist, total);
    drawAvalanche();
  }

  function updateVerdict(ratio, dist, total) {
    var v = document.getElementById('hashVerdict');

    if (state.algo === 'sha256') {
      var pct = (ratio * 100).toFixed(1);
      if (Math.abs(ratio - 0.5) < 0.15) {
        v.className = 'verdict ok';
        v.innerHTML = '翻转 1 个输入 bit，输出有 <strong>' + dist + ' / ' + total +
          '</strong> 个 bit 变了（' + pct + '%）。接近 50%，符合密码学哈希的雪崩判据。';
      } else {
        v.className = 'verdict warn';
        v.innerHTML = '这次变化了 <strong>' + pct + '%</strong>，偏离 50% 较多。' +
          '单个样本有波动，点「跑完整雪崩测试」看整体分布更可靠。';
      }
    } else {
      v.className = 'verdict danger';
      v.innerHTML = '<strong>' + (state.algo === 'crc32' ? 'CRC-32' : 'Fletcher-16') +
        '</strong> 只变了 <strong>' + dist + ' / ' + total + '</strong> 个 bit（' +
        (ratio * 100).toFixed(1) + '%）。' +
        '它是线性的校验和，不是密码学哈希 —— 用来查传输错误够用，抵抗攻击远远不够。';
    }
  }

  /* ---------- 雪崩直方图 ---------- */

  function runAvalanche() {
    var bytes = H.utf8Bytes(state.text);
    if (bytes.length === 0) return;

    var fn = hashFn();
    /* 只取前 32 个 bit 位置，避免页面卡住 */
    var res = H.avalanche(fn, bytes, Math.min(bytes.length * 8, 32));
    state.avalanche = res;

    document.getElementById('avHint').textContent =
      res.samples + ' 次 · 均值 ' + res.mean.toFixed(1) + ' bit · σ = ' + res.stddev.toFixed(2);

    drawAvalanche(res);
  }

  function drawAvalanche(res) {
    if (!avCtx) return;

    var W = avCanvas.width, Hh = avCanvas.height;
    avCtx.clearRect(0, 0, W, Hh);
    avCtx.fillStyle = '#ffffff';
    avCtx.fillRect(0, 0, W, Hh);

    var total = digestBits();
    var padL = 46, padB = 34, padT = 18, padR = 16;
    var plotW = W - padL - padR;
    var plotH = Hh - padT - padB;

    /* 直方图分箱：每箱覆盖总 bit 的 1/20 */
    var bins = 20;
    var counts = new Array(bins).fill(0);

    if (res && res.distances.length) {
      res.distances.forEach(function (d) {
        var idx = Math.min(bins - 1, Math.floor(d / total * bins));
        counts[idx]++;
      });
    }

    var maxCount = Math.max(1, Math.max.apply(null, counts));

    /* 网格与纵轴 */
    avCtx.strokeStyle = '#f1f5f9';
    avCtx.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var gy = padT + plotH - (plotH * g / 4);
      avCtx.beginPath();
      avCtx.moveTo(padL, gy);
      avCtx.lineTo(W - padR, gy);
      avCtx.stroke();
    }

    /* 柱子 */
    var bw = plotW / bins;
    for (var i = 0; i < bins; i++) {
      if (counts[i] === 0) continue;
      var bh = plotH * (counts[i] / maxCount);
      var bx = padL + i * bw;
      var by = padT + plotH - bh;

      avCtx.fillStyle = '#3b56d4';
      avCtx.fillRect(bx + 2, by, bw - 4, bh);
    }

    /* 50% 期望线 */
    var expectX = padL + plotW * 0.5;
    avCtx.strokeStyle = '#10b981';
    avCtx.lineWidth = 2;
    avCtx.setLineDash([6, 5]);
    avCtx.beginPath();
    avCtx.moveTo(expectX, padT);
    avCtx.lineTo(expectX, padT + plotH);
    avCtx.stroke();
    avCtx.setLineDash([]);

    avCtx.fillStyle = '#047857';
    avCtx.font = 'bold 11px "PingFang SC", sans-serif';
    avCtx.textAlign = 'center';
    avCtx.fillText('50%', expectX, padT - 5);

    /* 横轴标签 */
    avCtx.fillStyle = '#545d6b';
    avCtx.font = '11px "PingFang SC", sans-serif';
    avCtx.textAlign = 'center';
    for (var t = 0; t <= 4; t++) {
      var v = total * t / 4;
      avCtx.fillText(Math.round(v), padL + plotW * t / 4, padT + plotH + 20);
    }
    avCtx.fillText('翻转的 bit 数', padL + plotW / 2, Hh - 4);

    /* 纵轴标题 */
    avCtx.save();
    avCtx.translate(14, padT + plotH / 2);
    avCtx.rotate(-Math.PI / 2);
    avCtx.textAlign = 'center';
    avCtx.fillText('样本数', 0, 0);
    avCtx.restore();

    /* 空状态提示 */
    if (!res) {
      avCtx.fillStyle = '#6b7280';
      avCtx.font = '13px "PingFang SC", sans-serif';
      avCtx.textAlign = 'center';
      avCtx.fillText('点「跑完整雪崩测试」生成分布', W / 2, padT + plotH / 2);
    }
  }

  /* ---------- CRC 逐字节 ---------- */

  function crcStep() {
    if (state.algo !== 'crc32') {
      document.getElementById('hashHint').textContent = '先切换到 CRC-32';
      return;
    }
    if (!state.crcFrames.length) return;

    if (state.crcFrame < state.crcFrames.length) {
      state.crcFrame++;
    }
    var pct = state.crcFrame / state.crcFrames.length * 100;
    document.getElementById('crcProgress').style.width = pct + '%';

    if (state.crcFrame >= state.crcFrames.length) {
      var last = state.crcFrames[state.crcFrames.length - 1];
      document.getElementById('hashHint').textContent =
        'CRC 完成 · 0x' + (last.final >>> 0).toString(16).padStart(8, '0');
    }
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.hash = {
    init: init,
    onShow: function () { if (avCtx) drawAvalanche(state.avalanche); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

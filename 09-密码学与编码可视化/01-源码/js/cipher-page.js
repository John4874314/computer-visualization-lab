/**
 * 密码学与编码可视化 —— 对称加密页面
 * ============================================================
 * 三件事：
 *   1. 凯撒 / 维吉尼亚的逐字母加密与暴力破解
 *   2. AES 逐帧状态矩阵（40 帧）
 *   3. 频率对比 —— 证明单表替换为什么不够
 */
(function (global) {
  'use strict';

  var C = global.CipherAlgorithms;

  var state = {
    algo: 'caesar',
    textId: 'alice',
    key: 3,
    aesFrame: 0,
    aesFrames: [],
    playing: false,
    timer: null
  };

  var freqCanvas, freqCtx;

  function init() {
    freqCanvas = document.getElementById('freqCanvas');
    freqCtx = freqCanvas.getContext('2d');

    var tsel = document.getElementById('cipherText');
    C.TEXT_PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      tsel.appendChild(o);
    });
    tsel.value = state.textId;
    tsel.addEventListener('change', function () {
      state.textId = tsel.value;
      render();
    });

    document.getElementById('cipherAlgo').addEventListener('change', function () {
      state.algo = this.value;
      syncControls();
      render();
    });

    document.getElementById('keyRange').addEventListener('input', function () {
      state.key = Number(this.value);
      render();
    });

    document.getElementById('btnAesRun').addEventListener('click', toggleAes);
    document.getElementById('btnAesStep').addEventListener('click', aesStep);
    document.getElementById('btnAesReset').addEventListener('click', function () {
      stopAes();
      state.aesFrame = 0;
      render();
    });

    syncControls();
    render();
  }

  function syncControls() {
    var isAes = state.algo === 'aes';
    document.getElementById('aesCtl').style.display = isAes ? '' : 'none';
    document.getElementById('aesStateCard').style.display = isAes ? '' : 'none';

    /* 凯撒用位移滑块，维吉尼亚用固定密钥演示 */
    var keyField = document.getElementById('keyField');
    if (state.algo === 'caesar') {
      keyField.style.display = '';
      document.getElementById('keyRange').min = 1;
      document.getElementById('keyRange').max = 25;
      if (state.key > 25) state.key = 3;
      document.getElementById('keyRange').value = state.key;
      document.getElementById('keyVal').textContent = '位移 ' + state.key;
    } else if (state.algo === 'vigenere') {
      keyField.style.display = 'none';
    } else {
      keyField.style.display = 'none';
    }
  }

  function currentText() {
    for (var i = 0; i < C.TEXT_PRESETS.length; i++) {
      if (C.TEXT_PRESETS[i].id === state.textId) return C.TEXT_PRESETS[i].text;
    }
    return C.TEXT_PRESETS[0].text;
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    var plain = currentText();
    var cipher = '';

    if (state.algo === 'caesar') {
      cipher = C.caesar(plain, state.key);
      document.getElementById('cipherHint').textContent = '凯撒 · 位移 ' + state.key;
    } else if (state.algo === 'vigenere') {
      cipher = C.vigenere(plain, 'KEY');
      document.getElementById('cipherHint').textContent = '维吉尼亚 · 密钥 KEY';
    } else {
      cipher = aesCipherText(plain);
      document.getElementById('cipherHint').textContent = 'AES-128 · 逐块加密';
    }

    document.getElementById('plainText').textContent = plain;
    /* 注意：这里必须用 cipherOut 而不是 cipherText ——
       cipherText 是那个 <select> 的 id，早期版本两处重名，
       导致密文被写进了下拉框、而密文区一直是破折号。 */
    document.getElementById('cipherOut').textContent =
      state.algo === 'aes' ? cipher : (cipher || '（无字母，未变化）');

    drawFreq(plain, cipher);
    renderBruteForce(plain);

    if (state.algo === 'aes') renderAesState();
  }

  /**
   * AES 逐块加密整段文本。
   * 文本先 UTF-8 编码，再补齐到 16 字节的整数倍。
   */
  function aesCipherText(text) {
    var bytes = utf8(text);
    /* 补齐到 16 的倍数，用 0 填充 */
    while (bytes.length % 16 !== 0) bytes.push(0);

    var blocks = [];
    for (var i = 0; i < bytes.length; i += 16) blocks.push(bytes.slice(i, i + 16));

    var key = C.AES_TEST.key;
    var out = [];
    blocks.forEach(function (b) {
      out = out.concat(C.encryptBlock(b, key));
    });
    return out.map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ');
  }

  function utf8(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var cp = str.codePointAt(i);
      if (cp > 0xffff) i++;
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
    return out;
  }

  /* ---------- 频率对比 ---------- */

  function drawFreq(plain, cipher) {
    if (!freqCtx) return;

    var fp = C.letterFrequency(plain);
    var fc = C.letterFrequency(cipher);

    var W = freqCanvas.width, Hh = freqCanvas.height;
    freqCtx.clearRect(0, 0, W, Hh);
    freqCtx.fillStyle = '#ffffff';
    freqCtx.fillRect(0, 0, W, Hh);

    var padL = 40, padB = 32, padT = 16, padR = 12;
    var plotW = W - padL - padR;
    var plotH = Hh - padT - padB;

    var maxF = 0.01;
    for (var i = 0; i < 26; i++) {
      maxF = Math.max(maxF, fp.freq[i], fc.freq[i]);
    }
    maxF *= 1.15;

    var bw = plotW / 26;

    /* 网格 */
    freqCtx.strokeStyle = '#f1f5f9';
    freqCtx.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var gy = padT + plotH - plotH * g / 4;
      freqCtx.beginPath();
      freqCtx.moveTo(padL, gy);
      freqCtx.lineTo(W - padR, gy);
      freqCtx.stroke();
    }

    /* 两组柱子并排 */
    for (var k = 0; k < 26; k++) {
      var x0 = padL + k * bw;

      var hp = plotH * (fp.freq[k] / maxF);
      freqCtx.fillStyle = '#3b56d4';
      freqCtx.fillRect(x0 + 1, padT + plotH - hp, bw / 2 - 2, hp);

      var hc = plotH * (fc.freq[k] / maxF);
      freqCtx.fillStyle = '#ef4444';
      freqCtx.fillRect(x0 + bw / 2, padT + plotH - hc, bw / 2 - 2, hc);
    }

    /* 字母标签 */
    freqCtx.fillStyle = '#545d6b';
    freqCtx.font = '10px "PingFang SC", sans-serif';
    freqCtx.textAlign = 'center';
    for (var L = 0; L < 26; L++) {
      freqCtx.fillText(String.fromCharCode(65 + L), padL + (L + 0.5) * bw, padT + plotH + 16);
    }

    /* 纵轴百分比 */
    freqCtx.textAlign = 'right';
    for (var t = 0; t <= 4; t++) {
      var pct = maxF * t / 4 * 100;
      freqCtx.fillText(pct.toFixed(0) + '%', padL - 6, padT + plotH - plotH * t / 4 + 4);
    }

    /* 相关性：两组频率的皮尔逊系数 */
    var corr = pearson(fp.freq, fc.freq);
    var hint = document.getElementById('freqHint');
    hint.textContent = '相关系数 ' + corr.toFixed(3);

    updateFreqBox(corr);
  }

  function pearson(a, b) {
    var n = a.length;
    var ma = 0, mb = 0;
    for (var i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;

    var num = 0, da = 0, db = 0;
    for (var j = 0; j < n; j++) {
      var x = a[j] - ma, y = b[j] - mb;
      num += x * y; da += x * x; db += y * y;
    }
    if (da === 0 || db === 0) return 0;
    return num / Math.sqrt(da * db);
  }

  function updateFreqBox(corr) {
    var box = document.getElementById('freqBox');
    var level, cls, text;

    if (corr > 0.85) {
      level = '形状几乎不变';
      cls = 'danger';
      text = '密文的字母频率曲线和明文<strong>几乎完全重合</strong>。' +
        '这说明它只是把字母整体挪了位置 —— 对照频率表就能反推密钥。';
    } else if (corr > 0.4) {
      level = '部分被压平';
      cls = 'warn';
      text = '相关度中等。多表替换让部分字母不再固定映射，' +
        '但密钥重复仍会留下周期性的痕迹。';
    } else {
      level = '结构已被打散';
      cls = 'ok';
      text = '相关度很低，看不出明文的统计结构。' +
        '这正是分组密码和流密码要达到的效果。';
    }

    box.innerHTML =
      '<div style="font-size:12px;color:var(--text-dim);margin-bottom:8px">' +
      '明文与密文的字母频率相关系数</div>' +
      '<div style="font-family:var(--mono);font-size:26px;font-weight:700;color:' +
      (cls === 'danger' ? '#be123c' : cls === 'warn' ? '#b45309' : '#047857') +
      ';line-height:1.1">' + corr.toFixed(3) + '</div>' +
      '<div style="font-size:13px;font-weight:600;margin-top:6px">' + level + '</div>' +
      '<div style="font-size:12px;color:var(--text-dim);margin-top:6px;line-height:1.55">' +
      text + '</div>';
  }

  /* ---------- 凯撒暴力破解 ---------- */

  function renderBruteForce(plain) {
    var body = document.getElementById('bruteBody');
    if (state.algo === 'aes') {
      body.innerHTML = '<tr><td colspan="2" class="txt" style="color:var(--text-mute)">' +
        'AES 没有「试 26 次」这种破解方式 —— 密钥空间是 2^128</td></tr>';
      return;
    }

    var cipher = state.algo === 'caesar'
      ? C.caesar(plain, state.key)
      : C.vigenere(plain, 'KEY');

    /* 对凯撒密文穷举 26 种位移；维吉尼亚的暴力破解不适用，改为展示原文对照 */
    var rows = '';
    var all = C.caesarBruteForce(cipher);
    /* 按「像不像英文」排序：用字母频率相关度打分 */
    var scored = all.map(function (r) {
      var f = C.letterFrequency(r.text);
      var score = scoreEnglish(f.freq);
      return { shift: r.shift, text: r.text, score: score };
    });
    scored.sort(function (a, b) { return b.score - a.score; });

    scored.slice(0, 6).forEach(function (r, i) {
      var isCorrect = state.algo === 'caesar' && r.shift === state.key;
      rows += '<tr' + (isCorrect ? ' style="background:#d1fae5"' : '') + '>' +
        '<td class="num">' + r.shift + '</td>' +
        '<td class="txt" style="font-family:var(--mono);font-size:11.5px">' +
        escapeHtml(r.text.slice(0, 46)) + (r.text.length > 46 ? '…' : '') +
        (isCorrect ? ' <span class="badge green">正确</span>' : '') +
        '</td></tr>';
    });

    body.innerHTML = rows;
  }

  /**
   * 用英文字母频率给候选明文打分：与标准英语分布的卡方越小越好。
   * 这把「哪个看起来像人话」变成了可计算的量。
   */
  function scoreEnglish(freq) {
    var english = [
      .0817, .0149, .0278, .0425, .1270, .0223, .0202, .0609, .0697, .0015, .0077, .0402, .0241,
      .0675, .0751, .0193, .0009, .0599, .0633, .0906, .0276, .0098, .0236, .0015, .0197, .0007
    ];
    var chi = 0;
    for (var i = 0; i < 26; i++) {
      var d = freq[i] - english[i];
      chi += d * d / (english[i] + 1e-9);
    }
    return -chi;
  }

  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* ============================================================
     AES 逐帧
     ============================================================ */

  function ensureAesFrames() {
    if (state.aesFrames.length) return;
    var res = C.encryptBlockFrames(C.AES_TEST.plain, C.AES_TEST.key);
    state.aesFrames = res.frames;
  }

  function renderAesState() {
    ensureAesFrames();

    var el = document.getElementById('aesState');
    var frame = state.aesFrames[Math.min(state.aesFrame, state.aesFrames.length - 1)];
    var prev = state.aesFrame > 0 ? state.aesFrames[state.aesFrame - 1] : null;

    var html = '';
    for (var r = 0; r < 4; r++) {
      html += '<div class="bytes-row">';
      for (var c = 0; c < 4; c++) {
        var idx = c * 4 + r;
        var v = frame.state[idx];
        var changed = prev && prev.state[idx] !== v;
        var cls = 'byte-cell' + (changed ? ' changed' : '');
        html += '<div class="' + cls + '">' + v.toString(16).padStart(2, '0') + '</div>';
      }
      html += '</div>';
    }
    el.innerHTML = html;

    document.getElementById('aesFrame').textContent =
      (state.aesFrame + 1) + ' / ' + state.aesFrames.length;
    document.getElementById('aesPhase').textContent =
      '第 ' + frame.round + ' 轮 · ' + frame.phase;
    document.getElementById('aesStateHint').textContent =
      '第 ' + frame.round + ' 轮 · ' + frame.phase;
  }

  function aesStep() {
    ensureAesFrames();
    if (state.aesFrame < state.aesFrames.length - 1) {
      state.aesFrame++;
      renderAesState();
    } else {
      stopAes();
    }
  }

  function toggleAes() {
    if (state.playing) { stopAes(); return; }
    state.playing = true;
    document.getElementById('btnAesRun').textContent = '暂停';
    state.timer = setInterval(function () {
      if (state.aesFrame >= state.aesFrames.length - 1) {
        stopAes();
        return;
      }
      aesStep();
    }, 260);
  }

  function stopAes() {
    state.playing = false;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    var b = document.getElementById('btnAesRun');
    if (b) b.textContent = '自动播放';
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.cipher = {
    init: init,
    onShow: function () { if (freqCtx) render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

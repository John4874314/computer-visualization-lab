/**
 * 密码学与编码可视化 —— 编码页面
 * ============================================================
 * 四块内容：
 *   1. 逐字符的字节对照表（UTF-8 那一列是基础）
 *   2. Base64 / URL 的编码片段
 *   3. Huffman 码表与压缩率
 *   4. Huffman 树
 */
(function (global) {
  'use strict';

  var E = global.EncodingAlgorithms;

  var state = {
    presetId: 'abc',
    mode: 'base64',
    text: 'abc',
    huffId: 'abracadabra',
    huff: null
  };

  var huffCanvas, huffCtx;

  function init() {
    huffCanvas = document.getElementById('huffCanvas');
    huffCtx = huffCanvas.getContext('2d');

    var ps = document.getElementById('encPreset');
    E.PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      ps.appendChild(o);
    });
    ps.value = state.presetId;
    ps.addEventListener('change', function () {
      state.presetId = ps.value;
      var p = findPreset(ps.value);
      state.text = p.text;
      document.getElementById('encInput').value = p.text;
      render();
    });

    document.getElementById('encInput').addEventListener('input', function () {
      state.text = this.value;
      render();
    });

    document.getElementById('encMode').addEventListener('change', function () {
      state.mode = this.value;
      /* 切到 Huffman 模式时，把 Huffman 预设文本灌进输入框，
         保证「输入」「编码结果」「码表」三处说的是同一段文本。 */
      if (state.mode === 'huffman') {
        var hp = findHuff(state.huffId);
        state.text = hp.text;
        document.getElementById('encInput').value = hp.text;
        document.getElementById('encPreset').value = '';
        renderHuffman();
      }
      render();
    });

    var hs = document.getElementById('huffPreset');
    E.HUFFMAN_PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      hs.appendChild(o);
    });
    hs.value = state.huffId;
    hs.addEventListener('change', function () {
      state.huffId = hs.value;
      /* Huffman 预设要把文本同步进输入框：
         否则「输入」区显示 abc、「编码结果」却是 abracadabra 的码字，两边对不上。
         切到 Huffman 模式时也是同一份数据。 */
      var hp = findHuff(hs.value);
      state.text = hp.text;
      state.presetId = '';
      document.getElementById('encInput').value = hp.text;
      document.getElementById('encPreset').value = '';
      renderHuffman();
      render();
    });

    render();
    renderHuffman();
  }

  function findPreset(id) {
    for (var i = 0; i < E.PRESETS.length; i++) {
      if (E.PRESETS[i].id === id) return E.PRESETS[i];
    }
    return E.PRESETS[0];
  }

  function findHuff(id) {
    for (var i = 0; i < E.HUFFMAN_PRESETS.length; i++) {
      if (E.HUFFMAN_PRESETS[i].id === id) return E.HUFFMAN_PRESETS[i];
    }
    return E.HUFFMAN_PRESETS[0];
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    var text = state.text;
    var bytes = toBytes(text);

    /* 输入按字符拆开 */
    var inChars = document.getElementById('encInChars');
    var chars = [];
    for (var i = 0; i < text.length; i++) {
      var cp = text.codePointAt(i);
      var ch = String.fromCodePoint(cp);
      if (cp > 0xffff) i++;
      chars.push(ch);
    }
    inChars.textContent = chars.length
      ? chars.map(function (c) { return c === ' ' ? '␣' : c; }).join(' ')
      : '（空）';

    /* 字节对照表 */
    var body = document.getElementById('byteBody');
    var rows = '';

    if (state.mode === 'base64') {
      var b64 = E.base64Encode(bytes);
      document.getElementById('encOut').textContent = b64 || '（空）';
      document.getElementById('encHint').textContent =
        'Base64 · ' + bytes.length + ' 字节 → ' + b64.length + ' 字符';
      document.getElementById('byteHint').textContent = '每 3 字节一组';

      /* 逐组给出 Base64 片段 */
      var gen = E.base64Frames(bytes);
      var frames = [];
      var r = gen.next();
      while (!r.done) { frames.push(r.value); r = gen.next(); }

      frames.forEach(function (f) {
        var hexBytes = f.bytes.filter(function (b) { return b !== null; })
          .map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ');
        rows += '<tr>' +
          '<td class="txt">组 ' + (f.group + 1) + '</td>' +
          '<td class="num">—</td>' +
          '<td>' + hexBytes + '</td>' +
          '<td class="num">' + f.bytes.filter(function (b) { return b !== null; }).length + '</td>' +
          '<td>' + escapeHtml(f.piece) + '</td>' +
          '</tr>';
      });
    } else if (state.mode === 'url') {
      var u = E.urlFrames(text);
      document.getElementById('encOut').textContent = u.encoded || '（空）';
      document.getElementById('encHint').textContent = 'URL 编码 · ' + u.encoded.length + ' 字符';
      document.getElementById('byteHint').textContent = '逐字符';

      u.frames.forEach(function (f) {
        var hexBytes = f.bytes.map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ');
        rows += '<tr>' +
          '<td class="txt">' + escapeHtml(f.char) + '</td>' +
          '<td class="num">U+' + f.codePoint.toString(16).toUpperCase() + '</td>' +
          '<td>' + hexBytes + '</td>' +
          '<td class="num">' + f.bytes.length + '</td>' +
          '<td>' + escapeHtml(f.piece) + '</td>' +
          '</tr>';
      });
    } else if (state.mode === 'huffman') {
      /* Huffman 模式：不按字节走，改为展示每个字符的码字 */
      var hp = findHuff(state.huffId);
      var tree = E.buildHuffman(hp.text);
      document.getElementById('encOut').textContent = hp.text.split('').map(function (ch) {
        return tree.codes[ch] || '';
      }).join(' ');
      document.getElementById('encHint').textContent =
        'Huffman · ' + hp.text.length + ' 字符 → ' + tree.encodedBits + ' bit';
      document.getElementById('byteHint').textContent = '逐字符码字';

      var uf2 = E.utf8Frames(text);
      uf2.forEach(function (f) {
        var code = tree.codes[f.char];
        rows += '<tr>' +
          '<td class="txt">' + escapeHtml(f.char) + '</td>' +
          '<td class="num">' + f.hex + '</td>' +
          '<td>' + f.bytes.map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ') + '</td>' +
          '<td class="num">' + f.byteCount + '</td>' +
          '<td style="font-family:var(--mono);font-weight:600;color:var(--brand-dark)">' +
          (code ? code : '<span style="color:var(--text-mute)">不在字典</span>') +
          '</td></tr>';
      });
    } else {
      var uf = E.utf8Frames(text);
      document.getElementById('encOut').textContent = bytes.length
        ? bytes.map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ')
        : '（空）';
      document.getElementById('encHint').textContent = 'UTF-8 · ' + bytes.length + ' 字节';
      document.getElementById('byteHint').textContent = '逐字符';

      uf.forEach(function (f) {
        var hexBytes = f.bytes.map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ');
        rows += '<tr>' +
          '<td class="txt">' + escapeHtml(f.char) + '</td>' +
          '<td class="num">' + f.hex + '</td>' +
          '<td>' + hexBytes + '</td>' +
          '<td class="num">' + f.byteCount + '</td>' +
          '<td style="font-size:10.5px">' + escapeHtml(f.pattern) + '</td>' +
          '</tr>';
      });
    }

    body.innerHTML = rows || '<tr><td colspan="5" class="txt" style="color:var(--text-mute)">输入为空</td></tr>';

    /* 无论什么模式都把 Huffman 树重画一次，防止切标签后空白 */
    drawHuffmanTree();
  }

  function toBytes(str) {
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

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /* ============================================================
     Huffman
     ============================================================ */

  function renderHuffman() {
    var p = findHuff(state.huffId);
    var h = E.buildHuffman(p.text);
    state.huff = h;

    if (!h) return;

    document.getElementById('hOrig').textContent = h.originalBits + ' bit';
    document.getElementById('hEnc').textContent = h.encodedBits + ' bit';
    document.getElementById('hRatio').textContent = (h.ratio * 100).toFixed(0) + '%';
    document.getElementById('hUnique').textContent = h.uniqueCount + ' / ' + h.symbolCount;

    var body = document.getElementById('huffCodes');
    var rows = '';

    /* 按码长升序，短的在前 —— 一眼看出高频短码 */
    var entries = Object.keys(h.codes).map(function (ch) {
      return {
        ch: ch,
        code: h.codes[ch],
        freq: h.freqMap[ch],
        len: h.codes[ch].length
      };
    });
    entries.sort(function (a, b) {
      if (a.len !== b.len) return a.len - b.len;
      return b.freq - a.freq;
    });

    entries.forEach(function (e) {
      rows += '<tr>' +
        '<td class="txt" style="font-weight:700">' +
        escapeHtml(e.ch === ' ' ? '␣' : e.ch) + '</td>' +
        '<td class="num">' + e.freq + '</td>' +
        '<td style="font-family:var(--mono);color:var(--brand-dark);font-weight:600">' +
        e.code + '</td>' +
        '<td class="num">' + e.len + '</td>' +
        '</tr>';
    });

    body.innerHTML = rows;

    document.getElementById('huffHint').textContent =
      p.text.length + ' 字符 · ' + h.uniqueCount + ' 种 · ' +
      (h.ratio * 100).toFixed(0) + '%';

    drawHuffmanTree();
  }

  /**
   * 递归布局：先算每个叶子的深度与子树宽度，再按层画。
   * 布局用「先序遍历分配横坐标」，这样同层节点不会重叠。
   */
  function drawHuffmanTree() {
    if (!huffCtx || !state.huff) return;

    var W = huffCanvas.width, Hh = huffCanvas.height;
    huffCtx.clearRect(0, 0, W, Hh);
    huffCtx.fillStyle = '#ffffff';
    huffCtx.fillRect(0, 0, W, Hh);

    var root = state.huff.tree;

    /* 先求最大深度 */
    function depth(node) {
      if (!node) return 0;
      return 1 + Math.max(depth(node.left), depth(node.right));
    }
    var maxDepth = Math.max(1, depth(root));

    /* 分配坐标：x 按叶子顺序，y 按深度 */
    var leafX = 0;
    var nodes = [];
    var edges = [];

    function layout(node, d) {
      if (!node) return;

      if (!node.left && !node.right) {
        node._x = leafX++;
      } else {
        layout(node.left, d + 1);
        layout(node.right, d + 1);
        /* 父节点在两个孩子中间 */
        var lx = node.left ? node.left._x : node._x;
        var rx = node.right ? node.right._x : lx;
        node._x = (lx + rx) / 2;
      }
      node._d = d;
      nodes.push(node);
    }
    layout(root, 0);

    var totalLeaves = Math.max(1, leafX);
    var padX = 50, padY = 40;
    var plotW = W - padX * 2;
    var plotH = Hh - padY * 2;

    function pos(node) {
      var x = totalLeaves === 1
        ? W / 2
        : padX + plotW * (node._x / (totalLeaves - 1));
      var y = padY + plotH * (node._d / Math.max(1, maxDepth - 1));
      return { x: x, y: y };
    }

    /* 先画边（用曲线，避免交叉处显得乱） */
    nodes.forEach(function (n) {
      if (!n.left) return;
      var p = pos(n);

      [n.left, n.right].forEach(function (child, i) {
        if (!child) return;
        var cp = pos(child);

        huffCtx.beginPath();
        huffCtx.moveTo(p.x, p.y);
        /* 三次贝塞尔，控制点拉在中间高度 */
        var midY = (p.y + cp.y) / 2;
        huffCtx.bezierCurveTo(p.x, midY, cp.x, midY, cp.x, cp.y);
        huffCtx.strokeStyle = '#cbd5e1';
        huffCtx.lineWidth = 1.6;
        huffCtx.stroke();

        /* 边上的 0 / 1 */
        huffCtx.fillStyle = '#6b7280';
        huffCtx.font = 'bold 11px "Cascadia Code", Consolas, monospace';
        huffCtx.textAlign = 'center';
        huffCtx.fillText(i === 0 ? '0' : '1', (p.x + cp.x) / 2, midY + 4);
      });
    });

    /* 再画节点 */
    nodes.forEach(function (n) {
      var p = pos(n);
      var isLeaf = !n.left && !n.right;
      var r = isLeaf ? 17 : 15;

      huffCtx.beginPath();
      huffCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
      huffCtx.fillStyle = isLeaf ? '#d97706' : '#3b56d4';
      huffCtx.fill();
      huffCtx.strokeStyle = '#fff';
      huffCtx.lineWidth = 2;
      huffCtx.stroke();

      huffCtx.fillStyle = '#fff';
      huffCtx.textAlign = 'center';
      huffCtx.textBaseline = 'middle';

      if (isLeaf) {
        huffCtx.font = 'bold 13px "Cascadia Code", Consolas, monospace';
        huffCtx.fillText(n.char === ' ' ? '␣' : n.char, p.x, p.y);

        /* 叶子下方标频率 */
        huffCtx.fillStyle = '#92400e';
        huffCtx.font = '10px "PingFang SC", sans-serif';
        huffCtx.textBaseline = 'top';
        huffCtx.fillText('×' + n.freq, p.x, p.y + r + 4);
      } else {
        huffCtx.font = 'bold 11px "PingFang SC", sans-serif';
        huffCtx.fillText(String(n.freq), p.x, p.y);
        huffCtx.textBaseline = 'top';
      }
    });

    huffCtx.textBaseline = 'alphabetic';
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.encoding = {
    init: init,
    onShow: function () { drawHuffmanTree(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

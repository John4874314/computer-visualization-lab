/**
 * 密码学与编码可视化 —— 编码引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 四种编码，各有各的「为什么」：
 *    Base64  —— 把二进制塞进只允许 ASCII 的通道（每 3 字节变 4 字符）
 *    UTF-8   —— 把 Unicode 码点变成字节流（变长，ASCII 兼容）
 *    URL     —— 把任意字节塞进 URL 路径（不允许的字符转 %XX）
 *    Huffman —— 按频率分配变长码，高频用短码（无损压缩）
 *
 * 2. Base64 和 Huffman 都按「分组/逐符号」产出中间量，
 *    前端可以一格一格看 6 bit 是怎么切出来的、码字是怎么拼出来的。
 *
 * 3. Huffman 的压缩率是真算的：用码长加权求和，和原始 8 bit/符号对比。
 *    不是「看起来压缩了」，而是给出对任意输入都成立的比值。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、Base64
     ============================================================ */

  var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  /**
   * Base64 编码，逐组产出中间量。
   *
   * 核心：把 3 个字节（24 bit）切成 4 个 6 bit，每个 6 bit 查表得一个字符。
   * 3 字节变 4 字符，体积变为 4/3 —— 这就是「为什么 Base64 涨 33%」。
   */
  function* base64Frames(bytes) {
    var out = '';

    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;

      /* 拼成 24 bit，再切 4 段 */
      var triple = (b0 << 16) | (b1 << 8) | b2;
      var idx = [
        (triple >>> 18) & 0x3f,
        (triple >>> 12) & 0x3f,
        (triple >>> 6) & 0x3f,
        triple & 0x3f
      ];

      var chars = idx.map(function (k) { return B64_CHARS[k]; });

      /* 不足 3 字节时补 '='。
         1 字节 → 只有前 2 个 6bit 组有效 → chars[0] chars[1] + '=='
         2 字节 → 前 3 个 6bit 组有效      → chars[0..2] + '='
         这里第一版把 pad 的数量和「保留几个字符」搞反了，导致 "ab" 变成 "YW="。 */
      var pad = 0;
      if (i + 1 >= bytes.length) pad = 2;      /* 只剩 1 字节 */
      else if (i + 2 >= bytes.length) pad = 1; /* 只剩 2 字节 */

      var piece;
      if (pad === 2) {
        piece = chars[0] + chars[1] + '==';
      } else if (pad === 1) {
        piece = chars[0] + chars[1] + chars[2] + '=';
      } else {
        piece = chars.join('');
      }

      out += piece;

      yield {
        group: i / 3,
        bytes: [b0, b1, i + 1 < bytes.length ? b1 : null, i + 2 < bytes.length ? b2 : null],
        triple: triple,
        indices: idx,
        chars: chars,
        pad: pad,
        piece: piece,
        soFar: out
      };
    }

    return out;
  }

  function base64Encode(bytes) {
    var gen = base64Frames(bytes);
    var r = gen.next();
    while (!r.done) r = gen.next();
    return r.value;
  }

  function base64Decode(str) {
    var clean = str.replace(/=+$/, '');
    var bits = 0, bitCount = 0;
    var out = [];

    for (var i = 0; i < clean.length; i++) {
      var k = B64_CHARS.indexOf(clean[i]);
      if (k < 0) continue;
      bits = (bits << 6) | k;
      bitCount += 6;
      if (bitCount >= 8) {
        bitCount -= 8;
        out.push((bits >>> bitCount) & 0xff);
      }
    }
    return out;
  }

  /* ============================================================
     二、UTF-8
     ============================================================ */

  /**
   * 码点 → UTF-8 字节序列，并标出每个字节的用途（前缀、续字节）。
   *
   * 变长编码的关键：首字节的高位 1 的个数表示总长度。
   *   0xxxxxxx          → 1 字节（0-127，ASCII 兼容）
   *   110xxxxx 10xxxxxx → 2 字节（128-2047）
   *   1110xxxx 10xxxxxx 10xxxxxx → 3 字节（2048-65535）
   *   11110xxx + 3 个 10xxxxxx   → 4 字节（65536+）
   */
  function utf8Frames(str) {
    var frames = [];

    for (var i = 0; i < str.length; i++) {
      var cp = str.codePointAt(i);
      if (cp > 0xffff) i++; /* 代理对占两个 code unit */

      var bytes = [];
      var pattern = '';

      if (cp < 0x80) {
        bytes = [cp];
        pattern = '0xxxxxxx';
      } else if (cp < 0x800) {
        bytes = [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
        pattern = '110xxxxx 10xxxxxx';
      } else if (cp < 0x10000) {
        bytes = [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
        pattern = '1110xxxx 10xxxxxx 10xxxxxx';
      } else {
        bytes = [
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        ];
        pattern = '11110xxx 10xxxxxx 10xxxxxx 10xxxxxx';
      }

      frames.push({
        char: String.fromCodePoint(cp),
        codePoint: cp,
        hex: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
        bytes: bytes,
        byteCount: bytes.length,
        pattern: pattern
      });
    }

    return frames;
  }

  /* ============================================================
     三、URL 编码
     ============================================================ */

  /** RFC 3986 的非保留字符：不需要编码 */
  var URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~';

  /**
   * 逐字节判断：保留字符原样，其余转 %XX。
   * 注意是对 **字节** 编码，不是对字符 —— 所以中文会先 UTF-8 再 %XX。
   */
  function urlFrames(str) {
    var bytes = (function () {
      /* 复用 hash.js 的思路，这里内联一份避免跨文件依赖 */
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
    })();

    var frames = [];
    var out = '';

    /* 先按字符分组，再逐字符给字节，这样前端能对齐「字符 → 若干 %XX」 */
    var byteIdx = 0;
    for (var ci = 0; ci < str.length; ci++) {
      var cp2 = str.codePointAt(ci);
      var ch = String.fromCodePoint(cp2);
      if (cp2 > 0xffff) ci++;

      var need = cp2 < 0x80 ? 1 : (cp2 < 0x800 ? 2 : (cp2 < 0x10000 ? 3 : 4));
      var chBytes = bytes.slice(byteIdx, byteIdx + need);
      byteIdx += need;

      var parts = [];
      for (var bi = 0; bi < chBytes.length; bi++) {
        var b = chBytes[bi];
        var chr = String.fromCharCode(b);
        if (URL_SAFE.indexOf(chr) >= 0) {
          parts.push({ byte: b, kept: true, text: chr });
        } else {
          var hex = '%' + b.toString(16).toUpperCase().padStart(2, '0');
          parts.push({ byte: b, kept: false, text: hex });
        }
      }

      var piece = parts.map(function (p) { return p.text; }).join('');
      out += piece;

      frames.push({ char: ch, codePoint: cp2, bytes: chBytes, parts: parts, piece: piece });
    }

    return { frames: frames, encoded: out };
  }

  /* ============================================================
     四、Huffman 编码
     ============================================================ */

  /**
   * 建树：
   * 1. 统计每个符号的频率
   * 2. 每次取频率最小的两个节点合并，新节点频率为两者之和
   * 3. 直到只剩一个根节点
   *
   * 高频符号必然更靠近根 → 码更短。这就是「变长编码」的来源。
   */
  function buildHuffman(str) {
    if (!str.length) return null;

    /* 统计频率 */
    var freqMap = {};
    for (var i = 0; i < str.length; i++) {
      var c = str[i];
      freqMap[c] = (freqMap[c] || 0) + 1;
    }

    /* 初始叶子节点。id 用递增数保证排序稳定（频率相同的按出现顺序） */
    var nodes = [];
    var id = 0;
    Object.keys(freqMap).forEach(function (ch) {
      nodes.push({
        id: 'n' + (id++),
        char: ch,
        freq: freqMap[ch],
        left: null,
        right: null
      });
    });

    var merges = [];

    /* 只剩一个不同字符时，直接给它一个 1 bit 码 */
    if (nodes.length === 1) {
      var only = nodes[0];
      return {
        tree: only,
        codes: (function () { var o = {}; o[only.char] = '0'; return o; })(),
        merges: [],
        freqMap: freqMap,
        originalBits: str.length * 8,
        encodedBits: str.length * 1,
        ratio: 1 / 8,
        symbolCount: 1,
        uniqueCount: 1
      };
    }

    while (nodes.length > 1) {
      /* 按频率升序，频率相同按 id */
      nodes.sort(function (a, b) {
        if (a.freq !== b.freq) return a.freq - b.freq;
        return a.id < b.id ? -1 : 1;
      });

      var a = nodes.shift();
      var b = nodes.shift();

      var parent = {
        id: 'n' + (id++),
        char: null,
        freq: a.freq + b.freq,
        left: a,
        right: b
      };

      merges.push({
        left: { id: a.id, char: a.char, freq: a.freq },
        right: { id: b.id, char: b.char, freq: b.freq },
        parent: { id: parent.id, freq: parent.freq }
      });

      nodes.push(parent);
    }

    var root = nodes[0];

    /* 从根往下走，左 0 右 1 */
    var codes = {};
    var depths = {};

    (function walk(node, prefix, depth) {
      if (!node.left && !node.right) {
        codes[node.char] = prefix || '0';
        depths[node.char] = depth;
        return;
      }
      if (node.left) walk(node.left, prefix + '0', depth + 1);
      if (node.right) walk(node.right, prefix + '1', depth + 1);
    })(root, '', 0);

    /* 压缩率：用码长加权 */
    var encodedBits = 0;
    Object.keys(codes).forEach(function (ch) {
      encodedBits += freqMap[ch] * codes[ch].length;
    });

    var originalBits = str.length * 8;

    return {
      tree: root,
      codes: codes,
      depths: depths,
      merges: merges,
      freqMap: freqMap,
      originalBits: originalBits,
      encodedBits: encodedBits,
      ratio: encodedBits / originalBits,
      symbolCount: str.length,
      uniqueCount: Object.keys(codes).length
    };
  }

  /* ============================================================
     五、示例
     ============================================================ */

  var PRESETS = [
    { id: 'abc', name: '"abc"（三字节整组）', text: 'abc' },
    { id: 'ab', name: '"ab"（要补一个 =）', text: 'ab' },
    { id: 'a', name: '"a"（要补两个 ==）', text: 'a' },
    { id: 'zh', name: '中文「你好」', text: '你好' },
    { id: 'mix', name: '中英混合 + 符号', text: 'Hi 密码学!' },
    { id: 'url', name: '含空格与斜杠的路径', text: 'a b/c?d=1&e=2' }
  ];

  var HUFFMAN_PRESETS = [
    { id: 'abracadabra', name: 'abracadabra（经典例子）', text: 'abracadabra' },
    { id: 'skewed', name: '频率极不均匀（压缩率最好）', text: 'aaaaaaaaaaabbbbbccde' },
    { id: 'uniform', name: '频率均匀（压不动）', text: 'abcdefghijklmnop' },
    { id: 'english', name: '英文短句', text: 'the quick brown fox jumps over the lazy dog' }
  ];

  global.EncodingAlgorithms = {
    B64_CHARS: B64_CHARS,
    base64Frames: base64Frames,
    base64Encode: base64Encode,
    base64Decode: base64Decode,
    utf8Frames: utf8Frames,
    URL_SAFE: URL_SAFE,
    urlFrames: urlFrames,
    buildHuffman: buildHuffman,
    PRESETS: PRESETS,
    HUFFMAN_PRESETS: HUFFMAN_PRESETS
  };

})(typeof window !== 'undefined' ? window : globalThis);

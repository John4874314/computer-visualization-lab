/**
 * 密码学与编码可视化 —— 对称加密引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 三个层次递进：凯撒（替换）→ 维吉尼亚（多表替换）→ AES（分组密码）。
 *    每一步都解决上一步的一个具体弱点，这是密码学史的真实脉络。
 *
 * 2. AES 是完整实现（S 盒、密钥扩展、10 轮），不是示意：
 *    测试用 FIPS-197 附录 B/C 的标准向量对账。
 *    轮状态逐轮产出，前端可以单步看每一轮对 16 个字节做了什么。
 *
 * 3. 「为什么替换密码不够」用频率分析量化：
 *    对足够长的英文文本，字母频率曲线和原文几乎一样，
 *    而 AES 输出应当是均匀分布 —— 这个对比是本页的核心。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、凯撒密码
     ============================================================ */

  /**
   * 只处理 A-Z / a-z，其它字符原样保留。
   * shift 可正可负，内部取模。
   */
  function caesar(text, shift) {
    var s = ((shift % 26) + 26) % 26;
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 65 && c <= 90) {
        out += String.fromCharCode(((c - 65 + s) % 26) + 65);
      } else if (c >= 97 && c <= 122) {
        out += String.fromCharCode(((c - 97 + s) % 26) + 97);
      } else {
        out += text[i];
      }
    }
    return out;
  }

  /** 暴力破解：26 种位移全试一遍 */
  function caesarBruteForce(text) {
    var out = [];
    for (var k = 0; k < 26; k++) {
      out.push({ shift: k, text: caesar(text, k) });
    }
    return out;
  }

  /* ============================================================
     二、维吉尼亚密码
     ============================================================ */

  /**
   * 多表替换：每个字母用不同的位移，位移由密钥字母给出。
   * 这让单一字母不再固定映射到同一个密文字母 —— 频率分析失效。
   */
  function vigenere(text, key, decrypt) {
    if (!key) return text;
    var k = key.toUpperCase().replace(/[^A-Z]/g, '');
    if (!k) return text;

    var out = '';
    var ki = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      var base, off;
      if (c >= 65 && c <= 90) { base = 65; off = c - 65; }
      else if (c >= 97 && c <= 122) { base = 97; off = c - 97; }
      else { out += text[i]; continue; }

      var shift = k.charCodeAt(ki % k.length) - 65;
      ki++;
      var v = decrypt ? (off - shift + 26) % 26 : (off + shift) % 26;
      out += String.fromCharCode(base + v);
    }
    return out;
  }

  /* ============================================================
     三、AES-128（完整实现）
     ============================================================ */

  /** S 盒（FIPS-197 表 4） */
  var SBOX = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
  ];

  /** 逆 S 盒，解密用 */
  var INV_SBOX = (function () {
    var inv = new Array(256);
    for (var i = 0; i < 256; i++) inv[SBOX[i]] = i;
    return inv;
  })();

  /** 轮常量 */
  var RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

  /** GF(2^8) 上的乘法，用于列混合 */
  function gmul(a, b) {
    var p = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      var hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1b;
      b >>= 1;
    }
    return p & 0xff;
  }

  /**
   * 密钥扩展：16 字节主密钥 → 11 组轮密钥（每组 16 字节，共 176 字节）
   * 返回每一轮的中间量，便于可视化「为什么密钥能一轮轮派生」。
   */
  function expandKey(keyBytes) {
    if (keyBytes.length !== 16) throw new Error('AES-128 需要 16 字节密钥');

    /* 44 个 32 位字 */
    var w = new Array(44);
    var steps = [];

    for (var i = 0; i < 4; i++) {
      w[i] = ((keyBytes[i * 4] << 24) | (keyBytes[i * 4 + 1] << 16) |
        (keyBytes[i * 4 + 2] << 8) | keyBytes[i * 4 + 3]) >>> 0;
    }

    for (var j = 4; j < 44; j++) {
      var temp = w[j - 1];
      var info = { index: j, rotWord: null, subWord: null, rcon: null };

      if (j % 4 === 0) {
        /* RotWord → SubWord → XOR Rcon */
        var rotated = ((temp << 8) | (temp >>> 24)) >>> 0;
        info.rotWord = rotated;

        var subbed = ((SBOX[(rotated >>> 24) & 0xff] << 24) |
          (SBOX[(rotated >>> 16) & 0xff] << 16) |
          (SBOX[(rotated >>> 8) & 0xff] << 8) |
          SBOX[rotated & 0xff]) >>> 0;
        info.subWord = subbed;

        var rcon = RCON[j / 4 - 1] << 24;
        info.rcon = rcon >>> 0;
        temp = (subbed ^ rcon) >>> 0;
      }

      w[j] = (w[j - 4] ^ temp) >>> 0;
      info.word = w[j];
      steps.push(info);
    }

    return { w: w, steps: steps };
  }

  /** 从 44 个字里取出第 round 组（round = 0..10）16 字节轮密钥 */
  function roundKey(w, round) {
    var out = [];
    for (var i = 0; i < 4; i++) {
      var word = w[round * 4 + i];
      out.push((word >>> 24) & 0xff, (word >>> 16) & 0xff, (word >>> 8) & 0xff, word & 0xff);
    }
    return out;
  }

  /** AES 状态是列优先的 4×4 字节矩阵，这里用 16 字节一维数组表示 */
  function addRoundKey(state, rk) {
    var out = new Array(16);
    for (var i = 0; i < 16; i++) out[i] = state[i] ^ rk[i];
    return out;
  }

  /**
   * SubBytes：逐字节查 S 盒。
   * 这是整个 AES 里唯一的非线性操作 —— 没有它，AES 就是纯线性变换，
   * 可以用高斯消元直接解出密钥。
   */
  function subBytes(state, inverse) {
    var box = inverse ? INV_SBOX : SBOX;
    var out = new Array(16);
    for (var i = 0; i < 16; i++) out[i] = box[state[i]];
    return out;
  }

  /**
   * ShiftRows：第 r 行循环左移 r 个字节。
   * 它把同一列的数据打散到不同列，配合 MixColumns 实现「扩散」。
   */
  function shiftRows(state, inverse) {
    var out = new Array(16);
    for (var r = 0; r < 4; r++) {
      for (var c = 0; c < 4; c++) {
        /* 状态下标：col*4 + row */
        var src = inverse ? ((c - r + 8) % 4) * 4 + r : ((c + r) % 4) * 4 + r;
        out[c * 4 + r] = state[src];
      }
    }
    return out;
  }

  /**
   * MixColumns：每一列乘一个固定矩阵（GF(2^8) 上）。
   * 一个字节的变化会扩散到整列的四个字节 —— 这是「雪崩」的来源。
   */
  function mixColumns(state, inverse) {
    var out = new Array(16);
    var m = inverse
      ? [0x0e, 0x0b, 0x0d, 0x09]
      : [0x02, 0x03, 0x01, 0x01];

    for (var c = 0; c < 4; c++) {
      var a0 = state[c * 4], a1 = state[c * 4 + 1],
        a2 = state[c * 4 + 2], a3 = state[c * 4 + 3];
      var s = [a0, a1, a2, a3];

      for (var r = 0; r < 4; r++) {
        /* 逆变换用转置矩阵 */
        var v = 0;
        for (var k = 0; k < 4; k++) {
          var coef = inverse
            ? [
              [0x0e, 0x0b, 0x0d, 0x09],
              [0x09, 0x0e, 0x0b, 0x0d],
              [0x0d, 0x09, 0x0e, 0x0b],
              [0x0b, 0x0d, 0x09, 0x0e]
            ][r][k]
            : [
              [0x02, 0x03, 0x01, 0x01],
              [0x01, 0x02, 0x03, 0x01],
              [0x01, 0x01, 0x02, 0x03],
              [0x03, 0x01, 0x01, 0x02]
            ][r][k];
          v ^= gmul(s[k], coef);
        }
        out[c * 4 + r] = v;
      }
    }
    return out;
  }

  /**
   * 加密一个 16 字节分组，逐轮产出状态。
   * 标准结构：AddRoundKey → 9 轮(SubBytes, ShiftRows, MixColumns, AddRoundKey) → 末轮(无 MixColumns)
   */
  function encryptBlockFrames(plain, keyBytes) {
    var ks = expandKey(keyBytes);
    var w = ks.w;
    var state = addRoundKey(plain, roundKey(w, 0));
    var frames = [{ round: 0, phase: 'AddRoundKey', state: state.slice() }];

    for (var round = 1; round <= 10; round++) {
      state = subBytes(state, false);
      frames.push({ round: round, phase: 'SubBytes', state: state.slice() });

      state = shiftRows(state, false);
      frames.push({ round: round, phase: 'ShiftRows', state: state.slice() });

      if (round !== 10) {
        state = mixColumns(state, false);
        frames.push({ round: round, phase: 'MixColumns', state: state.slice() });
      }

      state = addRoundKey(state, roundKey(w, round));
      frames.push({ round: round, phase: 'AddRoundKey', state: state.slice() });
    }

    return { frames: frames, cipher: state, expanded: ks };
  }

  /** 解密一个 16 字节分组 */
  function decryptBlock(cipher, keyBytes) {
    var ks = expandKey(keyBytes);
    var w = ks.w;

    var state = addRoundKey(cipher, roundKey(w, 10));

    for (var round = 9; round >= 0; round--) {
      state = shiftRows(state, true);
      state = subBytes(state, true);
      state = addRoundKey(state, roundKey(w, round));
      if (round !== 0) {
        state = mixColumns(state, true);
      }
    }

    return state;
  }

  /** 一次跑完：加密 + 解密回原文，便于测试 */
  function encryptBlock(plain, keyBytes) {
    return encryptBlockFrames(plain, keyBytes).cipher;
  }

  /* ============================================================
     四、分组模式（ECB 与 CBC）
     ============================================================ */

  /**
   * ECB：每块独立加密。
   * 致命问题：相同的明文块得到相同的密文块，图像的宏观结构一览无余。
   * 这就是著名的「ECB 企鹅」现象 —— 本项目用色块图直接演示。
   */
  function encryptECB(blocks, keyBytes) {
    return blocks.map(function (b) { return encryptBlock(b, keyBytes); });
  }

  /**
   * CBC：每块先与上一块密文异或，再加密。
   * 相同的明文块会因为前一块不同而产生完全不同的密文 —— 结构被隐藏。
   */
  function encryptCBC(blocks, keyBytes, iv) {
    var out = [];
    var prev = iv.slice();
    for (var i = 0; i < blocks.length; i++) {
      var xored = new Array(16);
      for (var j = 0; j < 16; j++) xored[j] = blocks[i][j] ^ prev[j];
      var enc = encryptBlock(xored, keyBytes);
      out.push(enc);
      prev = enc;
    }
    return out;
  }

  /* ============================================================
     五、频率分析（证明替换密码不够）
     ============================================================ */

  /**
   * 统计 26 个字母的频率，返回归一化的数组（和为 1）。
   * 非字母字符被忽略 —— 因为替换密码本身也忽略它们。
   */
  function letterFrequency(text) {
    var counts = new Array(26).fill(0);
    var total = 0;
    var up = text.toUpperCase();
    for (var i = 0; i < up.length; i++) {
      var c = up.charCodeAt(i);
      if (c >= 65 && c <= 90) {
        counts[c - 65]++;
        total++;
      }
    }
    if (total === 0) return { freq: counts, total: 0 };
    return {
      freq: counts.map(function (n) { return n / total; }),
      counts: counts,
      total: total
    };
  }

  /**
   * 字节分布的「均匀程度」：用卡方统计量度量。
   * 越小越接近均匀。AES 密文的卡方值应接近 255（自由度），
   * 而普通文本远大于它。
   */
  function byteChiSquare(bytes) {
    var counts = new Array(256).fill(0);
    for (var i = 0; i < bytes.length; i++) counts[bytes[i]]++;

    var expected = bytes.length / 256;
    var chi = 0;
    for (var b = 0; b < 256; b++) {
      chi += Math.pow(counts[b] - expected, 2) / expected;
    }
    return { chi: chi, expected: expected, counts: counts };
  }

  /* ============================================================
     六、示例
     ============================================================ */

  /** FIPS-197 附录 B 的标准向量 */
  var AES_TEST = {
    key: [
      0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6,
      0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c
    ],
    plain: [
      0x32, 0x43, 0xf6, 0xa8, 0x88, 0x5a, 0x30, 0x8d,
      0x31, 0x31, 0x98, 0xa2, 0xe0, 0x37, 0x07, 0x34
    ],
    cipher: [
      0x39, 0x25, 0x84, 0x1d, 0x02, 0xdc, 0x09, 0xfb,
      0xdc, 0x11, 0x85, 0x97, 0x19, 0x6a, 0x0b, 0x32
    ]
  };

  var TEXT_PRESETS = [
    {
      id: 'alice',
      name: '英文短句',
      text: 'The quick brown fox jumps over the lazy dog and runs away into the forest'
    },
    {
      id: 'long',
      name: '英文长段（频率更明显）',
      text: 'It was the best of times, it was the worst of times, it was the age of wisdom, ' +
        'it was the age of foolishness, it was the epoch of belief, it was the epoch of ' +
        'incredulity, it was the season of light, it was the season of darkness.'
    },
    {
      id: 'zh',
      name: '中文（频率分析不适用）',
      text: '密码学可视化实验室'
    }
  ];

  global.CipherAlgorithms = {
    caesar: caesar,
    caesarBruteForce: caesarBruteForce,
    vigenere: vigenere,
    SBOX: SBOX,
    INV_SBOX: INV_SBOX,
    RCON: RCON,
    gmul: gmul,
    expandKey: expandKey,
    roundKey: roundKey,
    addRoundKey: addRoundKey,
    subBytes: subBytes,
    shiftRows: shiftRows,
    mixColumns: mixColumns,
    encryptBlock: encryptBlock,
    encryptBlockFrames: encryptBlockFrames,
    decryptBlock: decryptBlock,
    encryptECB: encryptECB,
    encryptCBC: encryptCBC,
    letterFrequency: letterFrequency,
    byteChiSquare: byteChiSquare,
    AES_TEST: AES_TEST,
    TEXT_PRESETS: TEXT_PRESETS
  };

})(typeof window !== 'undefined' ? window : globalThis);

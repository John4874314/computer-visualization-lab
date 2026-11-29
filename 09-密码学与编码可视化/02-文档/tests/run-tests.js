/**
 * 密码学与编码可视化 —— 算法层测试套件
 * ============================================================
 * 用 Node + vm 直接加载算法文件（不依赖浏览器），验证：
 *   一、哈希：SHA-256 对照 Node 内置 crypto、CRC-32 标准向量、雪崩统计
 *   二、对称加密：凯撒/维吉尼亚可逆、AES-128 FIPS-197 向量、ECB vs CBC
 *   三、公钥：RSA 教科书数值、模幂、DH 一致性、离散对数穷举
 *   四、编码：Base64 对照 Buffer、UTF-8 码点、URL、Huffman 最优性
 *
 * 关键定量结论：
 *   SHA-256 与 crypto 逐字节一致（含空串、中文、长文本）
 *   CRC32("123456789") = 0xcbf43926
 *   AES-128 FIPS-197：明文 3243f6a8... + 密钥 2b7e1516... → 3925841d...
 *   RSA：p=61,q=53,e=17 → n=3233, d=2753, 65^17 mod 3233 = 2790
 *   Base64 与 Buffer.toString('base64') 一致（含各种 padding 情况）
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ALGO_DIR = path.resolve(__dirname, '../../01-源码/js/algorithms');

/* ---------- 测试框架 ---------- */
let pass = 0, fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name + (detail ? '  →  ' + detail : ''));
    console.log('  ✗ ' + name + (detail ? '  →  ' + detail : ''));
  }
}
function approx(a, b, eps) { return Math.abs(a - b) < (eps || 1e-9); }
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}

/* ---------- 加载算法文件 ---------- */
function loadModule(file) {
  const sb = {
    window: {}, console, Math, JSON, Array, Object, String, Number,
    isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ALGO_DIR, file), 'utf8'), sb, { filename: file });
  return sb.window;
}

const H = loadModule('hash.js').HashAlgorithms;
const C = loadModule('cipher.js').CipherAlgorithms;
const P = loadModule('pubkey.js').PublicKeyAlgorithms;
const E = loadModule('encoding.js').EncodingAlgorithms;

/* ============================================================
   一、哈希
   ============================================================ */
section('一、哈希与校验');

(function () {
  /* 位操作基础 */
  check('popcount(0b1011) = 3', H.popcount(0b1011) === 3);
  check('popcount(0) = 0', H.popcount(0) === 0);
  check('popcount(0xFFFFFFFF) = 32', H.popcount(0xFFFFFFFF) === 32);

  const a = H.utf8Bytes('A');
  const b = H.utf8Bytes('A');
  check('相同字节数组汉明距离为 0', H.hammingDistance(a, b) === 0);

  const c = H.flipBit(a, 7);
  check('翻转最低位后距离为 1', H.hammingDistance(a, c) === 1);
  check('翻转的是 bit 7（最低位）', c[0] === (0x41 ^ 1));

  /* UTF-8 编码 */
  check('"A" 编成 1 字节', H.utf8Bytes('A').length === 1);
  check('"é" 编成 2 字节', H.utf8Bytes('é').length === 2);
  check('"你" 编成 3 字节', H.utf8Bytes('你').length === 3);
  check('emoji 编成 4 字节', H.utf8Bytes('😀').length === 4);

  check('UTF-8 与 Buffer 一致（中文）',
    H.toHex(H.utf8Bytes('密码学')) === Buffer.from('密码学', 'utf8').toString('hex'));
})();

/* ---------- SHA-256 对账 ---------- */
(function () {
  const cases = [
    '',
    'abc',
    'hello',
    'The quick brown fox jumps over the lazy dog',
    '密码学可视化',
    'a'.repeat(200),
    'A longer piece of text that spans more than one 64-byte block to exercise padding.'
  ];

  let allMatch = true;
  cases.forEach(function (s) {
    const mine = H.toHex(H.sha256(H.utf8Bytes(s)));
    const real = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
    if (mine !== real) allMatch = false;
  });
  check('SHA-256 与 Node crypto 在 7 个输入上完全一致', allMatch);

  /* 空串的标准值 */
  check('SHA-256("") = e3b0c442...',
    H.toHex(H.sha256([])).startsWith('e3b0c442'),
    H.toHex(H.sha256([])).slice(0, 16));

  /* 摘要长度 */
  check('SHA-256 输出 32 字节', H.sha256(H.utf8Bytes('x')).length === 32);

  /* 填充 */
  const padded = H.pad256([]);
  check('空输入的填充长度是 64 的倍数', padded.length % 64 === 0, '得到 ' + padded.length);
  check('空输入填充后是 1 个块', padded.length === 64);

  const padded2 = H.pad256(new Array(56).fill(0));
  check('56 字节输入需要 2 个块', padded2.length === 128, '得到 ' + padded2.length);

  /* K 常量表 */
  check('K 常量表有 64 个', H.K256.length === 64);
  check('K[0] = 0x428a2f98', H.K256[0] === 0x428a2f98);
  check('K[63] = 0xc67178f2', H.K256[63] === 0xc67178f2);
  check('初始哈希值 8 个', H.H256.length === 8);
  check('H[0] = 0x6a09e667', H.H256[0] === 0x6a09e667);

  /* 消息扩展 */
  const chunk = new Array(64).fill(0);
  const w = H.expandMessage(chunk);
  check('消息扩展产出 64 个字', w.length === 64);
  check('全零块扩展后仍全零', w.every(function (x) { return x === 0; }));

  /* 帧数量：单块 64 轮 */
  const frames = H.sha256AllFrames(H.utf8Bytes('abc'));
  check('单块输入产出 64 轮帧', frames.frames.length === 64, '得到 ' + frames.frames.length);
  check('块数为 1', frames.blocks === 1);
  check('帧里带 round 编号', frames.frames[0].round === 0 && frames.frames[63].round === 63);
})();

/* ---------- CRC-32 ---------- */
(function () {
  /* 标准校验值：CRC32("123456789") = 0xCBF43926 */
  const v = H.crc32(H.utf8Bytes('123456789'));
  check('CRC32("123456789") = 0xcbf43926',
    (v >>> 0) === 0xcbf43926, '得到 0x' + (v >>> 0).toString(16));

  check('CRC32("") = 0', H.crc32([]) === 0);

  /* 表本身 */
  check('CRC 表有 256 项', H.CRC_TABLE.length === 256);
  check('表首项 = 0x00000000', H.CRC_TABLE[0] === 0);
  check('表第 1 项 = 0x77073096', (H.CRC_TABLE[1] >>> 0) === 0x77073096);

  /* 逐字节帧 */
  const gen = H.crc32Frames(H.utf8Bytes('abc'));
  const frames = [];
  let r = gen.next();
  while (!r.done) { frames.push(r.value); r = gen.next(); }
  check('3 字节输入产出 4 帧（含终帧）', frames.length === 4, '得到 ' + frames.length);
  check('终帧带 final', frames[3].done === true);
  check('终帧值与直接计算一致',
    frames[3].final === H.crc32(H.utf8Bytes('abc')));

  /* 单 bit 改动 */
  const orig = H.utf8Bytes('message');
  const mod = H.flipBit(orig, 0);
  check('改一位后 CRC 必定变化', H.crc32(orig) !== H.crc32(mod));
})();

/* ---------- Fletcher ---------- */
(function () {
  check('Fletcher16 输出 16 位', H.fletcher16(H.utf8Bytes('abc')) < 65536);
  check('Fletcher16("") = 0', H.fletcher16([]) === 0);

  /* Fletcher 能捕捉换位，简单求和不能 */
  const ab = H.utf8Bytes('AB');
  const ba = H.utf8Bytes('BA');
  check('简单求和对 "AB" 与 "BA" 相同（认不出换位）',
    H.simpleSum(ab) === H.simpleSum(ba));
  check('Fletcher16 对 "AB" 与 "BA" 不同（能捕捉换位）',
    H.fletcher16(ab) !== H.fletcher16(ba),
    H.fletcher16(ab) + ' vs ' + H.fletcher16(ba));
})();

/* ---------- 雪崩效应 ---------- */
(function () {
  const input = H.utf8Bytes('avalanche');
  const res = H.avalanche(H.sha256, input, 16);

  check('雪崩测试产出 16 个样本', res.samples === 16);
  check('输出总 bit 为 256', res.totalBits === 256);

  /* SHA-256 的平均翻转为 128 左右，允许 ±25 的宽容差 */
  check('SHA-256 平均翻转接近 128（±25）',
    Math.abs(res.mean - 128) < 25, '均值 ' + res.mean.toFixed(1));
  check('SHA-256 变化比例在 40%~60%',
    res.ratio > 0.4 && res.ratio < 0.6, '比例 ' + (res.ratio * 100).toFixed(1) + '%');

  /* CRC 的雪崩明显更弱 */
  const crcFn = function (bytes) {
    const v = H.crc32(bytes);
    return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
  };
  const crcRes = H.avalanche(crcFn, input, 16);
  check('CRC-32 的变化比例明显低于 SHA-256',
    crcRes.ratio < res.ratio, 'CRC ' + (crcRes.ratio * 100).toFixed(1) + '% vs SHA ' +
    (res.ratio * 100).toFixed(1) + '%');
})();

/* ============================================================
   二、对称加密
   ============================================================ */
section('二、对称加密');

(function () {
  /* 凯撒 */
  check('凯撒 "abc" 位移 3 → "def"', C.caesar('abc', 3) === 'def');
  check('凯撒解密往回 3 → "abc"', C.caesar('def', -3) === 'abc');
  check('凯撒保持大小写', C.caesar('AbC', 1) === 'BcD');
  check('凯撒不动非字母', C.caesar('a1 b!', 1) === 'b1 c!');
  check('凯撒位移 26 等价于 0', C.caesar('abc', 26) === 'abc');
  check('凯撒负位移等价正移位', C.caesar('abc', -23) === C.caesar('abc', 3));

  /* 暴力破解 */
  const brutes = C.caesarBruteForce('def');
  check('暴力破解返回 26 种', brutes.length === 26);
  check('其中一种是原文 "abc"',
    brutes.some(function (b) { return b.text === 'abc'; }));

  /* 维吉尼亚 */
  const vig = C.vigenere('attackatdawn', 'LEMON');
  check('维吉尼亚 "attackatdawn" + LEMON = "lxfopvefrnhr"',
    vig === 'lxfopvefrnhr', '得到 ' + vig);
  check('维吉尼亚可解回原文',
    C.vigenere(vig, 'LEMON', true) === 'attackatdawn');
  check('维吉尼亚忽略非字母', C.vigenere('a b', 'K') === C.vigenere('ab', 'K').slice(0, 1) +
    ' ' + C.vigenere('ab', 'K').slice(1));
})();

/* ---------- AES S 盒与 GF 乘法 ---------- */
(function () {
  check('S 盒有 256 项', C.SBOX.length === 256);
  check('S[0] = 0x63', C.SBOX[0] === 0x63);
  check('S[1] = 0x7c', C.SBOX[1] === 0x7c);
  check('S[255] = 0x16', C.SBOX[255] === 0x16);

  /* S 盒是双射：逆 S 盒能还原 */
  let bijective = true;
  for (let i = 0; i < 256; i++) {
    if (C.INV_SBOX[C.SBOX[i]] !== i) { bijective = false; break; }
  }
  check('S 盒与逆 S 盒互为反函数（双射）', bijective);

  /* GF(2^8) 乘法 */
  check('gmul(0x57, 0x83) = 0xc1',
    C.gmul(0x57, 0x83) === 0xc1, '得到 0x' + C.gmul(0x57, 0x83).toString(16));
  check('gmul(x, 1) = x', C.gmul(0x9d, 1) === 0x9d);
  check('gmul(x, 0) = 0', C.gmul(0x9d, 0) === 0);
  check('gmul(2, 0x80) = 0x1b（溢出时约简）',
    C.gmul(2, 0x80) === 0x1b, '得到 0x' + C.gmul(2, 0x80).toString(16));
})();

/* ---------- AES FIPS-197 向量 ---------- */
(function () {
  const T = C.AES_TEST;
  const hex = function (arr) {
    return arr.map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  };

  const enc = C.encryptBlock(T.plain, T.key);
  check('AES-128 加密对照 FIPS-197 附录 B',
    hex(enc) === hex(T.cipher), hex(enc));

  const dec = C.decryptBlock(T.cipher, T.key);
  check('AES-128 解密回原文',
    hex(dec) === hex(T.plain), hex(dec));

  /* 密钥扩展：第 10 轮密钥 */
  const ks = C.expandKey(T.key);
  check('密钥扩展产出 44 个字', ks.w.length === 44);
  check('第 10 轮密钥对照 FIPS-197 附录 A',
    hex(C.roundKey(ks.w, 10)) === 'd014f9a8c9ee2589e13f0cc8b6630ca6',
    hex(C.roundKey(ks.w, 10)));

  /* 轮帧结构 */
  const fr = C.encryptBlockFrames(T.plain, T.key);
  check('加密帧数为 40（1 + 9×4 + 3）', fr.frames.length === 40, '得到 ' + fr.frames.length);
  check('首帧是初始 AddRoundKey', fr.frames[0].phase === 'AddRoundKey' && fr.frames[0].round === 0);
  check('末帧是第 10 轮 AddRoundKey',
    fr.frames[39].phase === 'AddRoundKey' && fr.frames[39].round === 10);
  check('第 10 轮没有 MixColumns',
    !fr.frames.some(function (f) { return f.round === 10 && f.phase === 'MixColumns'; }));

  /* 单步步骤 */
  check('SubBytes 后每个字节都变了（S 盒无不动点？）',
    (function () {
      const st = new Array(16).fill(0);
      const sb = C.subBytes(st, false);
      /* 实际上 S[0]=0x63 != 0，所以全 0 状态全变 */
      return sb.every(function (v) { return v !== 0; });
    })());

  /* ShiftRows：第 r 行左移 r */
  const st = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const shifted = C.shiftRows(st, false);
  check('ShiftRows 第 0 行不动', shifted[0] === 0 && shifted[4] === 4 &&
    shifted[8] === 8 && shifted[12] === 12);
  /* 列优先：下标 col*4 + row。第 1 行（row=1）左移 1 列 */
  check('ShiftRows 第 1 行移了 1 位',
    shifted[1] !== st[1] || shifted[5] !== st[5]);
})();

/* ---------- AES 雪崩 ---------- */
(function () {
  const T = C.AES_TEST;
  const base = C.encryptBlock(T.plain, T.key);

  /* 改明文 1 位 */
  const modPlain = T.plain.slice();
  modPlain[0] ^= 0x01;
  const mod = C.encryptBlock(modPlain, T.key);

  let changed = 0;
  for (let i = 0; i < 16; i++) {
    let x = base[i] ^ mod[i];
    while (x) { changed += x & 1; x >>= 1; }
  }
  check('AES 改明文 1 位 → 密文变化超过 40 bit',
    changed > 40, '变了 ' + changed + ' / 128');

  /* 改密钥 1 位 */
  const modKey = T.key.slice();
  modKey[0] ^= 0x01;
  const modK = C.encryptBlock(T.plain, modKey);
  let changedK = 0;
  for (let i = 0; i < 16; i++) {
    let x = base[i] ^ modK[i];
    while (x) { changedK += x & 1; x >>= 1; }
  }
  check('AES 改密钥 1 位 → 密文变化超过 40 bit',
    changedK > 40, '变了 ' + changedK + ' / 128');
})();

/* ---------- ECB vs CBC ---------- */
(function () {
  const key = C.AES_TEST.key;
  /* 两个相同的明文块 */
  const block = new Array(16).fill(0x42);
  const blocks = [block, block, block];

  const ecb = C.encryptECB(blocks, key);
  check('ECB：相同明文块产生相同密文块',
    ecb[0].join() === ecb[1].join() && ecb[1].join() === ecb[2].join(),
    '这是 ECB 的结构泄漏');

  const iv = new Array(16).fill(0x11);
  const cbc = C.encryptCBC(blocks, key, iv);
  check('CBC：相同明文块产生不同密文块',
    cbc[0].join() !== cbc[1].join() && cbc[1].join() !== cbc[2].join(),
    '链式异或把结构隐藏了');
})();

/* ---------- 频率分析 ---------- */
(function () {
  const text = 'aaaabbbbccde';
  const f = C.letterFrequency(text);
  check('频率总和为 1', approx(f.freq.reduce(function (a, b) { return a + b; }, 0), 1, 1e-9));
  check('a 的频率最高', f.counts[0] === 4);
  check('非字母被忽略',
    C.letterFrequency('a1b2c3').total === 3);

  const empty = C.letterFrequency('12345');
  check('无字母时 total = 0', empty.total === 0);

  /* 字节卡方：均匀分布应当低 */
  const uniform = [];
  for (let i = 0; i < 2560; i++) uniform.push(i % 256);
  const chiU = C.byteChiSquare(uniform);
  check('均匀分布卡方值很低（< 20）', chiU.chi < 20, 'chi = ' + chiU.chi.toFixed(2));

  const skewed = new Array(2560).fill(7);
  const chiS = C.byteChiSquare(skewed);
  check('极端偏斜分布卡方值极高', chiS.chi > 1000, 'chi = ' + chiS.chi.toFixed(0));
})();

/* ============================================================
   三、公钥
   ============================================================ */
section('三、公钥密码');

(function () {
  /* 数论基础 */
  check('gcd(48, 18) = 6', P.gcd(48, 18) === 6);
  check('gcd(17, 3120) = 1', P.gcd(17, 3120) === 1);

  const eg = P.extendedGcd(240, 46);
  check('扩展欧几里得满足 ax + by = gcd',
    240 * eg.x + 46 * eg.y === eg.g, eg.g);

  check('模逆元 17^-1 mod 3120 = 2753', P.modInverse(17, 3120) === 2753);
  check('模逆元验证 17×2753 mod 3120 = 1', (17 * 2753) % 3120 === 1);

  /* 快速幂 */
  check('modPow(2, 10, 1000) = 24', P.modPow(2, 10, 1000) === 24);
  check('modPow(2, 100, 1000) = 376', P.modPow(2, 100, 1000) === 376);
  check('modPow(3, 0, 7) = 1', P.modPow(3, 0, 7) === 1);
  check('modPow(0, 5, 7) = 0', P.modPow(0, 5, 7) === 0);

  /* 素性 */
  check('2 是素数', P.isPrime(2) === true);
  check('17 是素数', P.isPrime(17) === true);
  check('15 不是素数', P.isPrime(15) === false);
  check('1 不是素数', P.isPrime(1) === false);
  check('0 不是素数', P.isPrime(0) === false);
  check('61 是素数', P.isPrime(61) === true);

  const primes = P.primesInRange(10, 30);
  check('10~30 之间有 6 个素数（11,13,17,19,23,29）',
    primes.length === 6, primes.join(','));
})();

/* ---------- RSA 教科书数值 ---------- */
(function () {
  const k = P.rsaKeygen(61, 53, 17);

  check('n = 61 × 53 = 3233', k.n === 3233);
  check('φ(n) = 60 × 52 = 3120', k.phi === 3120);
  check('d = 2753（教科书值）', k.d === 2753, '得到 ' + k.d);
  check('e·d ≡ 1 (mod φ)', (k.e * k.d) % k.phi === 1);

  const c = P.rsaEncrypt(65, k.publicKey);
  check('65^17 mod 3233 = 2790（教科书值）', c === 2790, '得到 ' + c);

  const m = P.rsaDecrypt(c, k.privateKey);
  check('解密回 65', m === 65, '得到 ' + m);

  /* 往返测试多个明文 */
  let roundtrip = true;
  for (let msg = 0; msg < 50; msg++) {
    const cc = P.rsaEncrypt(msg, k.publicKey);
    if (P.rsaDecrypt(cc, k.privateKey) !== msg) { roundtrip = false; break; }
  }
  check('0~49 全部能正确往返', roundtrip);

  /* 非法参数 */
  let threw = false;
  try { P.rsaKeygen(61, 61, 17); } catch (e) { threw = true; }
  check('p === q 时抛错（n 是平方数，易分解）', threw);

  threw = false;
  try { P.rsaKeygen(60, 53, 17); } catch (e) { threw = true; }
  check('p 不是素数时抛错', threw);
})();

/* ---------- 快速幂逐帧 ---------- */
(function () {
  const gen = P.modPowFrames(65, 17, 3233);
  const steps = [];
  let r = gen.next();
  while (!r.done) { steps.push(r.value); r = gen.next(); }

  check('快速幂帧数 = 指数二进制位数（17 → 5 位）',
    steps.length === 5, '得到 ' + steps.length);

  const final = steps[steps.length - 1].resultAfter;
  check('末帧结果等于 modPow 结果', final === P.modPow(65, 17, 3233));
})();

/* ---------- Diffie-Hellman ---------- */
(function () {
  const res = P.diffieHellman(23, 5, 6, 15);

  check('p=23 g=5 a=6 → A = 8', res.alicePublic === 8, '得到 ' + res.alicePublic);
  check('p=23 g=5 b=15 → B = 19', res.bobPublic === 19, '得到 ' + res.bobPublic);
  check('两边共享密钥一致', res.match === true);
  check('共享密钥 = 2', res.sharedAlice === 2, '得到 ' + res.sharedAlice);

  /* 换一组 */
  const res2 = P.diffieHellman(1009, 11, 123, 456);
  check('第二组参数也一致', res2.match === true);

  /* 非素数应当报错 */
  let threw = false;
  try { P.diffieHellman(24, 5, 3, 4); } catch (e) { threw = true; }
  check('p 不是素数时抛错', threw);
})();

/* ---------- 离散对数穷举 ---------- */
(function () {
  const crack = P.solveDiscreteLog(5, 8, 23);
  check('从 A=8 反推出 a=6', crack.found && crack.x === 6);

  /* 找不到的情况 */
  const no = P.solveDiscreteLog(5, 999, 23, 10);
  check('目标不在范围内时返回 found=false', no.found === false);
  check('限制次数生效', no.tried === 10);
})();

/* ============================================================
   四、编码
   ============================================================ */
section('四、编码');

(function () {
  function b64(s) {
    return E.base64Encode(Array.from(Buffer.from(s, 'utf8')));
  }

  /* Base64 对照 Buffer */
  const cases = ['', 'a', 'ab', 'abc', 'hello', '你好', 'Hi 密码学!', '0123456789'];
  let allMatch = true;
  cases.forEach(function (s) {
    const mine = b64(s);
    const real = Buffer.from(s, 'utf8').toString('base64');
    if (mine !== real) allMatch = false;
  });
  check('Base64 与 Buffer 在 8 个输入上一致（含各种 padding）', allMatch);

  check('"abc" → "YWJj"', b64('abc') === 'YWJj');
  check('"ab" → "YWI="（补 1 个等号）', b64('ab') === 'YWI=');
  check('"a" → "YQ=="（补 2 个等号）', b64('a') === 'YQ==');
  check('"hello" → "aGVsbG8="', b64('hello') === 'aGVsbG8=');

  /* 解码回环 */
  let roundtrip = true;
  cases.forEach(function (s) {
    const dec = Buffer.from(E.base64Decode(b64(s))).toString('utf8');
    if (dec !== s) roundtrip = false;
  });
  check('Base64 解码回环全通', roundtrip);

  /* 体积增长 */
  const long = 'x'.repeat(300);
  const enc = b64(long);
  check('Base64 体积约为原始 4/3',
    Math.abs(enc.length - 400) <= 4, '300 字节 → ' + enc.length + ' 字符');

  /* 字符表 */
  check('Base64 字母表 64 个字符', E.B64_CHARS.length === 64);
  check('第 0 个是 A', E.B64_CHARS[0] === 'A');
  check('第 63 个是 /', E.B64_CHARS[63] === '/');
})();

/* ---------- UTF-8 ---------- */
(function () {
  function bytesOf(ch) {
    const f = E.utf8Frames(ch)[0];
    return f.bytes.map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ');
  }

  check('"A" → 41', bytesOf('A') === '41');
  check('"é" → c3 a9', bytesOf('é') === 'c3 a9');
  check('"你" → e4 bd a0', bytesOf('你') === 'e4 bd a0');
  check('"😀" → f0 9f 98 80', bytesOf('😀') === 'f0 9f 98 80');

  /* 码点 */
  const frames = E.utf8Frames('Aé你');
  check('三字符产出三帧', frames.length === 3);
  check('码点编号正确', frames[0].codePoint === 65 && frames[2].codePoint === 0x4f60);
  check('hex 标签格式 U+XXXX', frames[0].hex === 'U+0041', frames[0].hex);

  /* 字节数与 Buffer 一致 */
  const s = '混合 abc 与 😀';
  const mine = E.utf8Frames(s).reduce(function (n, f) { return n + f.byteCount; }, 0);
  check('UTF-8 总字节数与 Buffer 一致',
    mine === Buffer.byteLength(s, 'utf8'), mine + ' vs ' + Buffer.byteLength(s, 'utf8'));
})();

/* ---------- URL 编码 ---------- */
(function () {
  const r = E.urlFrames('a b');
  check('空格变成 %20', r.encoded === 'a%20b', r.encoded);

  const r2 = E.urlFrames('a/b');
  /* 注意：这里用的是「路径片段 / query 参数值」语义（等价 encodeURIComponent），
     `/` 属于保留字符，作为参数值时必须编码成 %2F。
     只有 encodeURI（整条 URL 语义）才保留 `/`。
     第一版断言写成了「保持原样」，是我把两种语义搞混了。 */
  check('斜杠在参数值语义下编码成 %2F',
    r2.encoded === 'a%2Fb', r2.encoded);
  check('与 encodeURIComponent 对斜杠的处理一致',
    r2.encoded === encodeURIComponent('a/b'));

  const r3 = E.urlFrames('你');
  check('中文先 UTF-8 再转 %XX', r3.encoded === '%E4%BD%A0', r3.encoded);

  const r4 = E.urlFrames('aA1-_.~');
  check('非保留字符全部原样保留', r4.encoded === 'aA1-_.~', r4.encoded);

  /* 与内置 encodeURIComponent 对照（后者不转 !'()* 等，这里只比对基础字符） */
  check('空格与中文与 encodeURIComponent 一致',
    E.urlFrames('a b你').encoded === encodeURIComponent('a b你'));
})();

/* ---------- Huffman ---------- */
(function () {
  const h = E.buildHuffman('abracadabra');

  check('abracadabra 有 11 个符号', h.symbolCount === 11);
  check('abracadabra 有 5 种字符', h.uniqueCount === 5, '得到 ' + h.uniqueCount);

  /* 经典结果：a=0，其余三个 3 bit 码 + 一个 3 bit */
  check('最高频的 a 拿到最短码（1 bit）', h.codes['a'].length === 1,
    'a → ' + h.codes['a']);
  check('其余字符码长都为 3', ['b', 'c', 'd', 'r'].every(function (ch) {
    return h.codes[ch].length === 3;
  }));

  /* 原始 88 bit，压缩后 23 bit */
  check('原始位数 = 11 × 8 = 88', h.originalBits === 88);
  check('压缩后 23 bit（5×1 + 2+1+1+1 各 3）', h.encodedBits === 23,
    '得到 ' + h.encodedBits);
  check('压缩率约 26%', approx(h.ratio, 23 / 88, 1e-9));

  /* 前缀码性质：没有任何码是另一个码的前缀 */
  const codes = Object.keys(h.codes).map(function (k) { return h.codes[k]; });
  let prefixFree = true;
  for (let i = 0; i < codes.length; i++) {
    for (let j = 0; j < codes.length; j++) {
      if (i === j) continue;
      if (codes[j].indexOf(codes[i]) === 0) { prefixFree = false; }
    }
  }
  check('码表满足前缀码性质（无歧义解码）', prefixFree);

  /* 单一字符：退化为 1 bit 码 */
  const single = E.buildHuffman('aaaa');
  check('单一字符时码长为 1', single.codes['a'] === '0');
  check('单一字符压缩率 1/8', single.ratio === 1 / 8);

  /* 均匀频率压不动 */
  const uniform = E.buildHuffman('abcdefgh');
  check('8 种字符均匀分布时每字符 3 bit',
    Object.keys(uniform.codes).every(function (k) { return uniform.codes[k].length === 3; }));
  check('均匀分布压缩率 3/8',
    approx(uniform.ratio, 3 / 8, 1e-9), uniform.ratio.toFixed(3));

  /* 频率极不均匀时压得最狠 */
  const skewed = E.buildHuffman('aaaaaaaaaaabbbbbccde');
  check('极不均匀分布压缩率低于 40%',
    skewed.ratio < 0.4, (skewed.ratio * 100).toFixed(1) + '%');

  /* 空串 */
  check('空串返回 null', E.buildHuffman('') === null);

  /* 合并次数 */
  check('5 种字符需要 4 次合并', h.merges.length === 4, '得到 ' + h.merges.length);
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(60));
console.log('测试结果：' + pass + ' 通过，' + fail + ' 失败');
console.log('='.repeat(60));

if (fail > 0) {
  console.log('\n失败项：');
  failures.forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });
  process.exit(1);
} else {
  console.log('\n全部通过 ✓');
  process.exit(0);
}

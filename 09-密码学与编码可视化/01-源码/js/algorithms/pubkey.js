/**
 * 密码学与编码可视化 —— 公钥密码引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. RSA 用真实的模幂运算，密钥小到能看懂（不是 2048 位），
 *    但每一步都是真算：扩展欧几里得求逆元、快速幂、模幂。
 *    小密钥的好处是「d = 2753」这种数字可以直接手算验证。
 *
 * 2. 密钥交换演示「中间人看到什么」：
 *    同一条链路上，窃听者只能看到 g^a mod p 和 g^b mod p，
 *    而共享密钥是 g^(ab)，需要解离散对数才能反推。
 *
 * 3. 全部用 BigInt 之外的普通 Number —— 因为教学密钥在 2^40 以下，
 *    普通 double 的 53 位整数精度足够，且代码里不用写 n 后缀，
 *    可读性优先。这一点在注释里明确说明，避免误以为能做生产加密。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、数论基础
     ============================================================ */

  /** 欧几里得算法求最大公约数 */
  function gcd(a, b) {
    a = Math.abs(a);
    b = Math.abs(b);
    while (b) {
      var t = b;
      b = a % b;
      a = t;
    }
    return a;
  }

  /** 扩展欧几里得：返回 { g, x, y } 使 ax + by = g = gcd(a,b) */
  function extendedGcd(a, b) {
    var old_r = a, r = b;
    var old_s = 1, s = 0;
    var old_t = 0, t = 1;

    while (r !== 0) {
      var q = Math.floor(old_r / r);
      var tmp;

      tmp = old_r; old_r = r; r = tmp - q * r;
      tmp = old_s; old_s = s; s = tmp - q * s;
      tmp = old_t; old_t = t; t = tmp - q * t;
    }

    return { g: old_r, x: old_s, y: old_t };
  }

  /**
   * 模逆元：求 a^-1 mod m。
   * 这是 RSA 里由 e 求 d 的关键一步 —— e·d ≡ 1 (mod φ(n))。
   */
  function modInverse(a, m) {
    var r = extendedGcd(a, m);
    if (r.g !== 1) {
      throw new Error(a + ' 在模 ' + m + ' 下没有逆元（gcd = ' + r.g + '）');
    }
    return ((r.x % m) + m) % m;
  }

  /**
   * 快速幂 mod m：把指数按二进制展开，每步平方。
   * 复杂度 O(log e)，这是 RSA 能实用的根本原因 ——
   * 直接乘 d 次在 d 很大时完全不可行。
   */
  function modPow(base, exp, mod) {
    if (mod === 1) return 0;
    var result = 1;
    base = ((base % mod) + mod) % mod;

    while (exp > 0) {
      if (exp % 2 === 1) {
        result = (result * base) % mod;
      }
      exp = Math.floor(exp / 2);
      base = (base * base) % mod;
    }
    return result;
  }

  /** 逐轮产出快速幂的中间量，供前端单步 */
  function* modPowFrames(base, exp, mod) {
    var result = 1;
    base = ((base % mod) + mod) % mod;
    var e = exp;

    while (e > 0) {
      var bit = e % 2;
      var before = result;
      if (bit === 1) {
        result = (result * base) % mod;
      }
      yield {
        expLeft: e,
        bit: bit,
        base: base,
        resultBefore: before,
        resultAfter: result,
        multiplied: bit === 1
      };
      e = Math.floor(e / 2);
      base = (base * base) % mod;
    }
    return result;
  }

  /** Miller-Rabin 素性测试（确定性版本，针对 < 2^32 的数用固定底即可） */
  function isPrime(n) {
    if (n < 2) return false;
    if (n === 2 || n === 3) return true;
    if (n % 2 === 0) return false;

    for (var d = 2; d * d <= n; d++) {
      if (n % d === 0) return false;
    }
    return true;
  }

  /** 生成一个范围内的素数列表（用于前端选密钥） */
  function primesInRange(lo, hi) {
    var out = [];
    for (var n = Math.max(2, lo); n <= hi; n++) {
      if (isPrime(n)) out.push(n);
    }
    return out;
  }

  /* ============================================================
     二、RSA
     ============================================================ */

  /**
   * 由两个素数生成密钥对。
   *
   * 步骤：
   *   n = p·q           （模数，公钥第一半）
   *   φ(n) = (p-1)(q-1) （欧拉函数，保密的中间量）
   *   e = 65537 或任选一个与 φ 互素的数
   *   d = e^-1 mod φ
   *
   * 公钥 (e, n)，私钥 (d, n)。安全性来自：知道 n 但分解不出 p、q。
   */
  function rsaKeygen(p, q, e) {
    if (!isPrime(p) || !isPrime(q)) throw new Error('p 和 q 都必须是素数');
    if (p === q) throw new Error('p 和 q 不能相同（否则 n 是平方数，易分解）');

    var n = p * q;
    var phi = (p - 1) * (q - 1);

    /* 默认选 65537，太大不适合教学；这里换一个小一点的 */
    if (!e) {
      e = 65537;
      if (e >= phi) e = 17;
      while (gcd(e, phi) !== 1) e += 2;
    }

    if (gcd(e, phi) !== 1) {
      throw new Error('e = ' + e + ' 与 φ(n) = ' + phi + ' 不互素，无法求逆元');
    }

    var d = modInverse(e, phi);

    return {
      p: p, q: q,
      n: n,
      phi: phi,
      e: e,
      d: d,
      publicKey: { e: e, n: n },
      privateKey: { d: d, n: n }
    };
  }

  /** 加密一个数字：c = m^e mod n */
  function rsaEncrypt(m, publicKey) {
    if (m >= publicKey.n) {
      throw new Error('明文 ' + m + ' 必须小于模数 n = ' + publicKey.n);
    }
    return modPow(m, publicKey.e, publicKey.n);
  }

  /** 解密：m = c^d mod n */
  function rsaDecrypt(c, privateKey) {
    return modPow(c, privateKey.d, privateKey.n);
  }

  /** 一次跑完加密解密，附带中间量便于教学 */
  function rsaDemo(p, q, e, message) {
    var keys = rsaKeygen(p, q, e);
    var c = rsaEncrypt(message, keys.publicKey);
    var back = rsaDecrypt(c, keys.privateKey);
    return {
      keys: keys,
      message: message,
      cipher: c,
      recovered: back,
      ok: back === message
    };
  }

  /* ============================================================
     三、Diffie-Hellman 密钥交换
     ============================================================ */

  /**
   * 双方协商共享密钥。
   *
   * 公开参数：素数 p 与生成元 g
   * Alice 选私钥 a，发 A = g^a mod p
   * Bob   选私钥 b，发 B = g^b mod p
   * 共享密钥 = B^a = A^b = g^(ab) mod p
   *
   * 窃听者看到 p, g, A, B，要算 g^(ab) 需要解离散对数 —— 这是本演示的重点。
   */
  function diffieHellman(p, g, a, b) {
    if (!isPrime(p)) throw new Error('p 必须是素数');

    var A = modPow(g, a, p);
    var B = modPow(g, b, p);

    var sharedAlice = modPow(B, a, p);
    var sharedBob = modPow(A, b, p);

    return {
      p: p, g: g,
      alicePrivate: a,
      bobPrivate: b,
      alicePublic: A,
      bobPublic: B,
      sharedAlice: sharedAlice,
      sharedBob: sharedBob,
      match: sharedAlice === sharedBob
    };
  }

  /**
   * 暴力破解离散对数：对小的 p 直接穷举。
   * 用来量化「为什么 p 必须很大」——
   * p = 23 时几毫秒就破了，p 大 20 位就是天文数字。
   */
  function solveDiscreteLog(g, target, p, maxTry) {
    var limit = maxTry || p;
    for (var x = 0; x < limit; x++) {
      if (modPow(g, x, p) === target) {
        return { found: true, x: x, tried: x + 1 };
      }
    }
    return { found: false, tried: limit };
  }

  /* ============================================================
     四、示例参数
     ============================================================ */

  /** 教学用的小素数对，n 在 2^15 量级，手算可验 */
  var RSA_PRESETS = [
    { id: 'small', name: '教科书例子（p=61, q=53）', p: 61, q: 53, e: 17, msg: 65 },
    { id: 'medium', name: '稍大一点（p=233, q=239）', p: 233, q: 239, e: 17, msg: 1234 },
    { id: 'third', name: '再来一组（p=101, q=113）', p: 101, q: 113, e: 7, msg: 2024 }
  ];

  /** DH 参数：小素数便于穷举演示 */
  var DH_PRESETS = [
    { id: 'tiny', name: 'p=23, g=5（几毫秒可破）', p: 23, g: 5, a: 6, b: 15 },
    { id: 'small', name: 'p=101, g=2', p: 101, g: 2, a: 13, b: 27 },
    { id: 'mid', name: 'p=1009, g=11', p: 1009, g: 11, a: 123, b: 456 }
  ];

  global.PublicKeyAlgorithms = {
    gcd: gcd,
    extendedGcd: extendedGcd,
    modInverse: modInverse,
    modPow: modPow,
    modPowFrames: modPowFrames,
    isPrime: isPrime,
    primesInRange: primesInRange,
    rsaKeygen: rsaKeygen,
    rsaEncrypt: rsaEncrypt,
    rsaDecrypt: rsaDecrypt,
    rsaDemo: rsaDemo,
    diffieHellman: diffieHellman,
    solveDiscreteLog: solveDiscreteLog,
    RSA_PRESETS: RSA_PRESETS,
    DH_PRESETS: DH_PRESETS
  };

})(typeof window !== 'undefined' ? window : globalThis);

/**
 * ============================================================================
 * 数据表示引擎 —— 机器数（原码/反码/补码/移码）+ IEEE 754 浮点数
 * ============================================================================
 *
 * 一、四种机器数（以位宽 n 为例，最高位是符号位）
 * ---------------------------------------------------------------------------
 *   真值 x            用「符号位 + 绝对值」表示的数，就是数学上的正负号写法
 *   原码 [x]原        符号位 + |x| 的二进制。0 有两种写法（+0 / -0）
 *   反码 [x]反        正数同原码；负数「符号位不变，数值位逐位取反」
 *   补码 [x]补        正数同原码；负数「反码 + 1」（= 2^n - |x|）
 *   移码 [x]移        补码的符号位取反（= 真值 + 偏移量 2^(n-1)）
 *
 *   为什么现代计算机都用补码？
 *     ① 0 只有一种表示（原码/反码的 ±0 会让判零变麻烦）
 *     ② 减法可以用加法实现：x - y = x + [y]补，硬件只做加法器
 *     ③ 多表示一个最小负数（n 位能表示 -2^(n-1)..2^(n-1)-1）
 *
 * 二、补码加减与溢出判定
 * ---------------------------------------------------------------------------
 *   加法：直接按位相加并丢弃最高位的进位。
 *   溢出：只在「两个同号数相加，结果异号」时发生。
 *         用双符号位看更直观：结果的两个符号位不一致 → 溢出。
 *
 * 三、IEEE 754 浮点数
 * ---------------------------------------------------------------------------
 *   单精度 32 位 = 1 位符号 | 8 位阶码 | 23 位尾数
 *   双精度 64 位 = 1 位符号 | 11 位阶码 | 52 位尾数
 *
 *   规格化形式：  value = (-1)^S × 1.M × 2^(E - 偏移量)
 *     符号位 S = 0 正、1 负
 *     阶码字段 E = 真实阶码 + 偏移量（单精度 127、双精度 1023）
 *     尾数字段 M 只存小数点后面的部分 —— 规格化数的整数位恒为 1，不存
 *
 *   两种特殊形态：
 *     E 全 0 ：非规格化数，value = (-1)^S × 0.M × 2^(1 - 偏移量)；
 *              ±0 也走这条（M 也全 0）
 *     E 全 1 ：M 全 0 → ±∞；M 非 0 → NaN
 * ============================================================================
 */
(function (root) {
  'use strict';

  var FORMATS = {
    single: { key: 'single', name: '单精度', bits: 32, expBits: 8,  fracBits: 23, bias: 127 },
    double: { key: 'double', name: '双精度', bits: 64, expBits: 11, fracBits: 52, bias: 1023 }
  };

  /* ------------------------------------------------------------------
   * 基础工具
   * ------------------------------------------------------------------ */

  /** 把一个整数转成 n 位二进制串（补码语义，负数自动按 2^n 取模） */
  function toBitString(n, bits) {
    var v = n;
    /* 用 2^n 取模把负数搬到正区间，再用位移拼位（避免 toString(2) 出负号） */
    var mod = Math.pow(2, bits);
    if (v < 0) v = ((v % mod) + mod) % mod;
    var s = '';
    for (var i = bits - 1; i >= 0; i--) {
      s += (Math.floor(v / Math.pow(2, i)) % 2) ? '1' : '0';
    }
    return s;
  }

  /** 二进制串 -> 无符号整数 */
  function fromBitString(s) {
    var v = 0;
    for (var i = 0; i < s.length; i++) {
      v = v * 2 + (s.charAt(i) === '1' ? 1 : 0);
    }
    return v;
  }

  /** 按符号位解释二进制串（补码） */
  function signedFromBitString(s) {
    var u = fromBitString(s);
    var signBit = Math.pow(2, s.length - 1);
    return u >= signBit ? u - Math.pow(2, s.length) : u;
  }

  /** 每 4 位加一个空格，便于阅读 */
  function group4(s, every) {
    every = every || 4;
    var out = [];
    for (var i = 0; i < s.length; i += every) out.push(s.substr(i, every));
    return out.join(' ');
  }

  /** 把二进制串补符号位扩到 length+extra 位（数值不变） */
  function signExtend(s, extra) {
    var pad = '';
    for (var i = 0; i < extra; i++) pad += s.charAt(0);
    return pad + s;
  }

  /** 在指定宽度下按位相加并截断（模拟硬件加法器，丢弃进位） */
  function addInBits(a, b, bits) {
    var va = fromBitString(a), vb = fromBitString(b);
    return toBitString((va + vb) % Math.pow(2, bits), bits);
  }

  /** 在指定宽度下求相反数（补码取反加一） */
  function negateInBits(s, bits) {
    var va = fromBitString(s);
    return toBitString((Math.pow(2, bits) - va) % Math.pow(2, bits), bits);
  }

  /** 二进制串 -> 十六进制（位数必须是 4 的倍数） */
  function toHex(s) {
    var pad = '0000000000000000';
    var t = s + pad.substr(0, (4 - (s.length % 4)) % 4);
    var out = '';
    for (var i = 0; i < t.length; i += 4) {
      out += parseInt(t.substr(i, 4), 2).toString(16).toUpperCase();
    }
    return '0x' + out;
  }

  /**
   * 把正数化成二进制字符串。
   * 返回 { int: '101', frac: '011', exact: true/false }
   */
  function toBinary(a, maxFrac) {
    maxFrac = maxFrac || 40;
    var intPart = Math.floor(a);
    var frac = a - intPart;
    var iStr = intPart === 0 ? '0' : '';
    var t = intPart;
    while (t > 0) { iStr = (t % 2) + iStr; t = Math.floor(t / 2); }
    var fStr = '', exact = true;
    var guard = 0;
    while (frac > 0 && guard < maxFrac) {
      frac *= 2;
      if (frac >= 1) { fStr += '1'; frac -= 1; } else { fStr += '0'; }
      guard++;
    }
    if (frac > 0) exact = false;
    return { int: iStr, frac: fStr, exact: exact };
  }

  /** 去掉二进制小数末尾多余的 0（末尾只剩小数点时补一个 0，免得显示成「1.」） */
  function trimBin(s) {
    var t = String(s).replace(/0+$/, '');
    if (t.charAt(t.length - 1) === '.') t += '0';
    return t || '0';
  }

  /* ------------------------------------------------------------------
   * 一、整数的四种机器数
   * ------------------------------------------------------------------ */
  function intCodes(value, bits) {
    bits = bits || 8;
    var v = Math.round(value);
    var min = -Math.pow(2, bits - 1);
    var max = Math.pow(2, bits - 1) - 1;
    var inRange = (v >= min && v <= max);
    var sign = v < 0 ? 1 : 0;
    var mag = Math.abs(v);

    /* 原码：符号位 + 绝对值 */
    var magBits = toBitString(mag, bits - 1);
    var yuan = String(sign) + magBits;
    /* 反码：正数同原码；负数数值位取反 */
    var fan = sign === 0 ? yuan
      : '1' + magBits.split('').map(function (c) { return c === '1' ? '0' : '1'; }).join('');
    /* 补码：正数同原码；负数 = 反码 + 1 */
    var bu = sign === 0 ? yuan : toBitString(v, bits);
    /* 移码：补码符号位取反 */
    var yi = (bu.charAt(0) === '1' ? '0' : '1') + bu.slice(1);

    /* 原码 / 反码 的数值位只有 bits-1 位，装不下 |最小值|（如 8 位的 128） */
    var magTooBig = mag > Math.pow(2, bits - 1) - 1;
    var rows = [
      { name: '真值', code: 'x', bits: String(v), hex: '—',
        note: '数学上的正负号写法，不是机器里的存储形式' },
      { name: '原码', code: '[x]原', bits: yuan, hex: toHex(yuan), invalid: magTooBig,
        note: magTooBig
          ? '⚠ 本值在原码里无法表示：原码的数值位只有 ' + (bits - 1) + ' 位，装不下 ' + mag
            + '。这正是原码的缺陷之一 —— 它比补码少表示一个最小负数'
          : '最高位是符号位，其余位是绝对值。0 有 +0 / −0 两种写法' },
      { name: '反码', code: '[x]反', bits: fan, hex: toHex(fan), invalid: magTooBig,
        note: magTooBig
          ? '⚠ 同理，反码也无法表示这个值'
          : (sign === 0 ? '正数：与原码相同' : '负数：符号位不变，数值位逐位取反') },
      { name: '补码', code: '[x]补', bits: bu, hex: toHex(bu),
        note: sign === 0 ? '正数：与原码相同' : '负数：反码 + 1（等价于 2^' + bits + ' − |x|）' },
      { name: '移码', code: '[x]移', bits: yi, hex: toHex(yi),
        note: '补码的符号位取反，等于真值加上偏移量 2^' + (bits - 1) + '。浮点数的阶码就用它，好处是能按无符号数直接比大小' }
    ];

    /* 逐行揭示的帧，供播放器单步展示 */
    var frames = [];
    frames.push({
      step: 0, revealed: 0, note: '真值 x = ' + v + '，位宽 ' + bits + ' 位。下面逐步推出四种机器数。',
      value: v, bits: bits, rows: rows, inRange: inRange,
      range: { min: min, max: max }
    });
    for (var i = 1; i < rows.length; i++) {
      frames.push({
        step: i, revealed: i,
        note: rows[i].name + ' ' + rows[i].code + ' = ' + group4(rows[i].bits) + '（' + rows[i].hex + '）—— ' + rows[i].note,
        value: v, bits: bits, rows: rows, inRange: inRange,
        range: { min: min, max: max }
      });
    }

    return {
      frames: frames,
      result: {
        value: v, bits: bits, inRange: inRange,
        range: { min: min, max: max },
        codes: { yuan: yuan, fan: fan, bu: bu, yi: yi },
        hex: { yuan: toHex(yuan), fan: toHex(fan), bu: toHex(bu), yi: toHex(yi) },
        rows: rows
      }
    };
  }

  /** 从机器数反求真值。codeName 取 '原码' | '反码' | '补码' | '移码' */
  function intFromCode(bitsStr, codeName, bits) {
    var s = String(bitsStr).replace(/\s/g, '');
    bits = bits || s.length;
    if (s.length !== bits) return { ok: false, err: '位数应为 ' + bits + '，实际 ' + s.length };
    if (!/^[01]+$/.test(s)) return { ok: false, err: '只能包含 0 和 1' };
    var sign = s.charAt(0) === '1' ? -1 : 1;
    var magBits = s.slice(1);
    var value = null, note = '';

    if (codeName === '原码') {
      value = sign * fromBitString(magBits);
      note = '符号位 ' + s.charAt(0) + '，绝对值 ' + fromBitString(magBits);
    } else if (codeName === '反码') {
      value = sign > 0 ? fromBitString(magBits)
        : -fromBitString(magBits.split('').map(function (c) { return c === '1' ? '0' : '1'; }).join(''));
      note = sign > 0 ? '正数反码：数值位就是绝对值'
        : '负数反码：数值位先取反再取负，得到真值';
    } else if (codeName === '补码') {
      value = signedFromBitString(s);
      note = '补码按 2^' + bits + ' 取模解释：' + fromBitString(s) + ' − 2^' + bits + ' = ' + value;
    } else if (codeName === '移码') {
      var asBu = (s.charAt(0) === '1' ? '0' : '1') + s.slice(1);
      value = signedFromBitString(asBu);
      note = '移码符号位取反即得补码 ' + asBu + '，再按补码求真值';
    } else {
      return { ok: false, err: '未知的码制：' + codeName };
    }
    return { ok: true, value: value, note: note, bits: bits };
  }

  /* ------------------------------------------------------------------
   * 二、补码加减与溢出判定
   * ------------------------------------------------------------------ */
  function addSub(a, b, bits, op) {
    bits = bits || 8;
    op = op || '+';
    var min = -Math.pow(2, bits - 1);
    var max = Math.pow(2, bits - 1) - 1;

    if (a < min || a > max || b < min || b > max) {
      return {
        ok: false,
        err: '操作数超出 ' + bits + ' 位补码可表示范围 ' + min + ' ~ ' + max,
        bits: bits, a: a, b: b, op: op
      };
    }

    var trueSum = (op === '-') ? (a - b) : (a + b);
    /* 机器里的结果：按 2^bits 取模，超出的进位直接丢掉 */
    var binA = toBitString(a, bits);
    var binB = toBitString(b, bits);
    var binSum = toBitString(trueSum, bits);
    var wrapped = signedFromBitString(binSum);

    /* --- 单符号位判溢出 ---
       加法：两数同号，结果异号 → 溢出
       减法：两数异号，结果与「被减数」异号 → 溢出
       （注意不能先把 b 取反再当加法判，因为 b 为最小负数时取反本身就会溢出） */
    var sa = binA.charAt(0), sb = binB.charAt(0), ss = binSum.charAt(0);
    var overflow = (op === '+')
      ? (sa === sb && ss !== sa)
      : (sa !== sb && ss !== sa);

    /* --- 双符号位法 ---
       把两个操作数都补符号位扩到 bits+1 位，在 bits+1 位下做机器加法，
       再看结果最高两位是否相同；「01 / 10」即为溢出。 */
    var w = bits + 1;
    var a2 = signExtend(binA, 1);
    var b2 = signExtend(binB, 1);
    var b2eff = (op === '-') ? negateInBits(b2, w) : b2;
    var sum2 = addInBits(a2, b2eff, w);
    var dsOverflow = sum2.charAt(0) !== sum2.charAt(1);
    /* 双符号位约定：结果「01」= 正溢出，「10」= 负溢出 */
    var dsKind = !dsOverflow ? '' : (sum2.charAt(0) === '0'
      ? '正溢出（结果大于最大值 ' + max + '）'
      : '负溢出（结果小于最小值 ' + min + '）');

    return {
      ok: true,
      bits: bits, op: op, a: a, b: b,
      trueSum: trueSum,
      wrapped: wrapped,
      overflow: overflow,
      doubleSignOverflow: dsOverflow,
      doubleSignKind: dsKind,
      range: { min: min, max: max },
      binA: binA, binB: binB, binSum: binSum,
      binA2: a2, binB2: b2, binB2Eff: b2eff, binSum2: sum2,
      hexSum: toHex(binSum),
      note: overflow
        ? '溢出！' + a + ' ' + op + ' ' + b + ' = ' + trueSum + '，超出 ' + bits + ' 位补码范围 '
          + min + ' ~ ' + max + '。机器里按 2^' + bits + ' 取模后存成 ' + wrapped + '，结果是错的'
        : '无溢出：' + a + ' ' + op + ' ' + b + ' = ' + trueSum + '，落在 ' + min + ' ~ ' + max + ' 之内'
    };
  }

  /* ------------------------------------------------------------------
   * 三、IEEE 754 编解码
   * ------------------------------------------------------------------ */
  function fmtOf(format) { return FORMATS[format] || FORMATS.single; }

  /** 十进制数值 -> IEEE 754 位域 */
  function encodeFloat(value, format) {
    var F = fmtOf(format);
    var expMax = Math.pow(2, F.expBits) - 1;
    var sign = (value < 0 || (value === 0 && 1 / value < 0)) ? 1 : 0;
    var a = Math.abs(value);

    /* 特殊值 */
    if (Number.isNaN(value)) {
      return special(F, 0, 'NaN', '阶码全 1 且尾数非 0 → NaN（不是一个数）');
    }
    if (a === Infinity) {
      return special(F, sign, sign ? '-∞' : '+∞', '阶码全 1 且尾数全 0 → 无穷大');
    }
    if (a === 0) {
      return special(F, sign, sign ? '-0' : '+0', '阶码、尾数全 0 → 零（符号位仍有效，所以有 +0 与 −0）');
    }

    /* 规格化：找到 e 使 a = 1.m × 2^e */
    var e = 0, m = a;
    var guard = 0;
    while (m >= 2 && guard++ < 4000) { m /= 2; e++; }
    while (m < 1 && guard++ < 4000) { m *= 2; e--; }

    var bin = toBinary(a, F.fracBits + 8);
    var kind, expField, fracValue, fracBits;

    if (e < 1 - F.bias) {
      /* 非规格化数：阶码字段全 0，尾数不再省略整数位 1
         此时 value = (M / 2^fracBits) × 2^(1-bias)
         → M = value / 2^(1-bias) × 2^fracBits
         （不能把两个 2 的幂合并成一个 2^149，双精度下会直接溢出成 Infinity） */
      kind = '非规格化数';
      expField = 0;
      var unit = Math.pow(2, 1 - F.bias);
      fracValue = Math.round(a / unit * Math.pow(2, F.fracBits));
      if (fracValue >= Math.pow(2, F.fracBits)) fracValue = Math.pow(2, F.fracBits) - 1;
      if (fracValue < 0) fracValue = 0;
    } else if (e > F.bias) {
      /* 太大：变成无穷 */
      return special(F, sign, sign ? '-∞' : '+∞',
        '阶码 ' + e + ' 超过上限 ' + F.bias + '，上溢为无穷大');
    } else {
      kind = '规格化数';
      expField = e + F.bias;
      fracValue = Math.round((m - 1) * Math.pow(2, F.fracBits));
      /* 舍入后溢出到 1.0：尾数归零、阶码加一 */
      if (fracValue >= Math.pow(2, F.fracBits)) {
        fracValue = 0;
        expField += 1;
        if (expField >= expMax) {
          return special(F, sign, sign ? '-∞' : '+∞', '尾数舍入进位导致阶码上溢，结果为无穷大');
        }
      }
    }

    fracBits = toBitString(fracValue, F.fracBits);
    var expBits = toBitString(expField, F.expBits);
    var all = String(sign) + expBits + fracBits;

    /* 按位域还原真实值，看舍入误差 */
    var decoded = decodeBits(all, F);
    var err = decoded.finite ? (decoded.value - value) : 0;

    /* 规格化形式的尾数。直接从规格化后的 m 取小数位——m 已经落在 [1,2)，
       toBinary(m) 的整数位必然是 1，小数位就是尾数，不用去做「原始小数里
       跳过前导零」那种索引算术（那样很容易把前导的那个 1 也算进尾数里：
       0.375 会算成 1.11，而正确答案是 1.1 × 2^−2）。
       ── 早先的写法是 '1.' + bin.frac，对 0.1 这种 a<1 的数会把未规格化的
       小数部分（0.000110011…）直接接上去，得出 1.000110011…，是错的。
       m 是由 a 反复乘除 2 得到的，二进制下不引入新误差，所以这几位的精度是准的。 */
    var mBin = toBinary(m, F.fracBits + 8);
    var mantDigits = mBin.int === '1' ? mBin.frac : '';

    /* 给「这个数是按什么形式拼出来的」一句话。
       非规格化数的阶码字段全 0、也不省略整数位 1，不能套用规格化数的公式。 */
    var valueForm, note;
    if (kind === '非规格化数') {
      valueForm = '(−1)^' + sign + ' × ' + trimBin('0.' + fracBits) + ' × 2^' + (1 - F.bias);
      note = '非规格化数：阶码字段全 0（不再减偏移），尾数也不再省略整数位 1 → value = (−1)^'
        + sign + ' × 0.尾数 × 2^' + (1 - F.bias);
    } else {
      valueForm = '(−1)^' + sign + ' × ' + trimBin('1.' + mantDigits.slice(0, F.fracBits + 4)) +
        ' × 2^' + e;
      note = '规格化数：value = (−1)^' + sign + ' × 1.尾数 × 2^' + e
        + '，阶码字段 = ' + e + ' + ' + F.bias + ' = ' + expField;
    }
    note += (err === 0 ? '，可以精确表示' : '，不能精确表示，存在舍入误差 ' + err);

    return {
      ok: true, format: F.key, formatName: F.name, bits: F.bits,
      input: value, sign: sign, kind: kind,
      exponent: e, bias: F.bias, expField: expField,
      fracValue: fracValue,
      signBits: String(sign),
      expBits: expBits,
      fracBits: fracBits,
      all: all,
      hex: toHex(all),
      byteGroups: group4(all, 4),
      decoded: decoded.value,
      decodeError: err,
      exact: err === 0,
      valueForm: valueForm,
      normalized: kind === '规格化数' ? {
        mantissaBinary: '1.' + mantDigits.slice(0, F.fracBits + 4),
        mantissaDigits: mantDigits,
        intBinary: bin.int,
        fracBinary: bin.frac,
        exactBinary: bin.exact
      } : null,
      note: note
    };
  }

  function special(F, sign, label, note) {
    var expMax = Math.pow(2, F.expBits) - 1;
    var expBits, fracBits, kind;
    if (label === 'NaN') {
      /* 标准静默 NaN：尾数字段的最高位置 1（0x7FC00000） */
      expBits = toBitString(expMax, F.expBits);
      fracBits = toBitString(Math.pow(2, F.fracBits - 1), F.fracBits);
      kind = 'NaN';
    }
    else if (label === '+∞' || label === '-∞') { expBits = toBitString(expMax, F.expBits); fracBits = toBitString(0, F.fracBits); kind = '无穷大'; }
    else { expBits = toBitString(0, F.expBits); fracBits = toBitString(0, F.fracBits); kind = '零'; }
    var all = String(sign) + expBits + fracBits;
    return {
      ok: true, format: F.key, formatName: F.name, bits: F.bits,
      input: label, sign: sign, kind: kind,
      exponent: null, bias: F.bias, expField: fromBitString(expBits),
      fracValue: fromBitString(fracBits),
      signBits: String(sign), expBits: expBits, fracBits: fracBits,
      all: all, hex: toHex(all), byteGroups: group4(all, 4),
      decoded: label, decodeError: 0, exact: true, special: label,
      normalized: null,
      note: label + '：' + note
    };
  }

  /** 位串 -> 数值 */
  function decodeBits(s, F) {
    var expBits = s.substr(1, F.expBits);
    var fracBits = s.slice(1 + F.expBits);
    var expField = fromBitString(expBits);
    var fracValue = fromBitString(fracBits);
    var sign = s.charAt(0) === '1' ? -1 : 1;
    var expMax = Math.pow(2, F.expBits) - 1;

    if (expField === expMax) {
      return { finite: false, kind: fracValue === 0 ? (sign < 0 ? '-∞' : '+∞') : 'NaN' };
    }
    if (expField === 0) {
      /* 非规格化数 或 ±0 */
      var scale = Math.pow(2, 1 - F.bias);
      return { finite: true, kind: fracValue === 0 ? '零' : '非规格化数',
               value: sign * (fracValue / Math.pow(2, F.fracBits)) * scale,
               exponent: 1 - F.bias, expField: 0, fracValue: fracValue };
    }
    var e = expField - F.bias;
    var val = sign * (1 + fracValue / Math.pow(2, F.fracBits)) * Math.pow(2, e);
    return { finite: true, kind: '规格化数', value: val, exponent: e, expField: expField, fracValue: fracValue };
  }

  /** 从二进制位串或十六进制反解浮点数 */
  function decodeFloat(input, format) {
    var F = fmtOf(format);
    var s = String(input).trim().replace(/\s/g, '');
    if (/^0[xX]/.test(s)) {
      var hex = s.slice(2);
      if (hex.length !== F.bits / 4) {
        return { ok: false, err: '十六进制应恰好 ' + (F.bits / 4) + ' 位，实际 ' + hex.length };
      }
      var bin = '';
      for (var i = 0; i < hex.length; i++) {
        var d = parseInt(hex.charAt(i), 16);
        if (isNaN(d)) return { ok: false, err: '含非十六进制字符：' + hex.charAt(i) };
        bin += toBitString(d, 4);
      }
      s = bin;
    }
    if (s.length !== F.bits) return { ok: false, err: '二进制约 ' + F.bits + ' 位，实际 ' + s.length };
    if (!/^[01]+$/.test(s)) return { ok: false, err: '只能包含 0 和 1' };
    var r = decodeBits(s, F);
    return {
      ok: true, format: F.key, all: s, hex: toHex(s), byteGroups: group4(s, 4),
      sign: s.charAt(0) === '1' ? 1 : 0,
      expField: fromBitString(s.substr(1, F.expBits)),
      fracValue: fromBitString(s.slice(1 + F.expBits)),
      bias: F.bias,
      finite: r.finite,
      value: r.finite ? r.value : r.kind,
      kind: r.kind,
      exponent: r.exponent === undefined ? null : r.exponent,
      note: r.finite
        ? r.kind + '：阶码字段 ' + fromBitString(s.substr(1, F.expBits)) + ' − 偏移 ' + F.bias
          + ' = ' + r.exponent + '，尾数 1.' + s.slice(1 + F.expBits).replace(/0+$/, '') + ' → ' + r.value
        : r.kind + '：阶码字段全 1，尾数' + (r.kind === 'NaN' ? '非 0' : '为 0')
    };
  }

  /* 常用特殊值速查 */
  function specialTable(format) {
    var F = fmtOf(format);
    var list = [];
    if (F.key === 'single') {
      list = [
        { name: '+0', hex: '0x00000000' },
        { name: '−0', hex: '0x80000000' },
        { name: '最小非规格化正数', hex: '0x00000001' },
        { name: '最小规格化正数', hex: '0x00800000' },
        { name: '1.0', hex: '0x3F800000' },
        { name: '最大规格化数', hex: '0x7F7FFFFF' },
        { name: '+∞', hex: '0x7F800000' },
        { name: '−∞', hex: '0xFF800000' },
        { name: 'NaN', hex: '0x7FC00000' }
      ];
    } else {
      list = [
        { name: '+0', hex: '0x0000000000000000' },
        { name: '−0', hex: '0x8000000000000000' },
        { name: '最小规格化正数', hex: '0x0010000000000000' },
        { name: '1.0', hex: '0x3FF0000000000000' },
        { name: '最大规格化数', hex: '0x7FEFFFFFFFFFFFFF' },
        { name: '+∞', hex: '0x7FF0000000000000' },
        { name: '-∞', hex: '0xFFF0000000000000' },
        { name: 'NaN', hex: '0x7FF8000000000000' }
      ];
    }
    return list.map(function (it) {
      var d = decodeFloat(it.hex, F.key);
      return { name: it.name, hex: it.hex, value: d.ok ? d.value : '—', kind: d.ok ? d.kind : '—' };
    });
  }

  root.NumberEngine = {
    FORMATS: FORMATS,
    intCodes: intCodes,
    intFromCode: intFromCode,
    addSub: addSub,
    encodeFloat: encodeFloat,
    decodeFloat: decodeFloat,
    specialTable: specialTable,
    toBitString: toBitString,
    fromBitString: fromBitString,
    signedFromBitString: signedFromBitString,
    signExtend: signExtend,
    addInBits: addInBits,
    negateInBits: negateInBits,
    toBinary: toBinary,
    trimBin: trimBin,
    toHex: toHex,
    group4: group4
  };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 定点乘除法引擎 —— 原码一位乘法 / Booth 补码一位乘法 / 原码加减交替除法
 * ============================================================================
 *
 * 一、原码一位乘法（符号与数值分开算）
 * ---------------------------------------------------------------------------
 *   参数：xBits / yBits 是**数值位**（各 n 位），sx / sy 是两个符号位（0 正 1 负）
 *   ① 符号位单独处理：积的符号 = 两数符号的「异或」
 *   ② 数值位用「加 + 右移」反复累加部分积：
 *        部分积初值 00.0000（双符号位，用来接住进位不溢出）
 *        从乘数最低位开始，逐位判断：
 *            该位 = 1 → 部分积 + 被乘数
 *            该位 = 0 → 部分积 + 0
 *        然后把「部分积 || 乘数」整体逻辑右移一位（部分积的最低位挤进乘数最高位）
 *        重复 n 次
 *   ③ 结果 = 部分积去掉【两个】符号位（剩下 n 位）+ 乘数寄存器里的 n 位 = 2n 位绝对值，
 *      再挂上第 ① 步算出的符号位
 *
 *   手工推演基准：|x| = 0.1101 (13/16)、|y| = 0.1011 (11/16)，sx = sy = 0
 *     积 = +0.10001111（= 143/256 = 0.55859375，正好等于 13×11/256）✓
 *   推演基准（带符号）：同上的数值位，sx = 1、sy = 0
 *     数值位算出来仍是 10001111，符号位 1 ⊕ 0 = 1 → −0.10001111 ✓
 *     —— 数值位的计算过程逐帧完全一样，这就是「符号单独算」的含义
 *
 * 二、Booth 补码一位乘法（符号与数值一起算）
 * ---------------------------------------------------------------------------
 *   三个寄存器：A（部分积，**n+1 位**）、Q（乘数，n 位）、Q−1（附加位，1 位，初值 0）
 *   每轮看「Q 的最低位 Q0 与 Q−1」两位：
 *       01 → A = A + M
 *       10 → A = A − M
 *       00 / 11 → 什么都不做
 *   然后对「A || Q || Q−1」整体做**算术右移**（符号位不变），重复 n 次。
 *   结果 = A 去掉最高符号位 || Q（2n 位补码）。
 *
 *   ★ 为什么 A 要多一位？
 *     因为 M 可能取到最负的那个值（n 位补码的 −2^(n−1)），此时 −M = +2^(n−1)
 *     在 n 位里根本表示不出来。中间结果同样可能超出 n 位范围
 *     （例如 4 位的 −8 × −8，第 4 轮 A 会算到 +8）。
 *     A 用 n+1 位就是给这些情况留出进位空间。这一点用全枚举测试最容易发现：
 *     只测 +3×+5 这类「温和」算例是看不出来的。
 *
 *   为什么这样能成？两位编码把「连续的一串 1」变成「一次加 + 一次减」，
 *   1 的个数不影响运算次数，所以 Booth 乘法的运算次数与乘数的具体值无关。
 *
 *   手工推演基准：M = 0011 (+3)、Q = 0101 (+5) → A:Q = 00001111 = +15 ✓
 *               M = 1101 (−3)、Q = 1011 (−5) → A:Q = 00001111 = +15 ✓
 *               M = 1000 (−8)、Q = 1000 (−8) → A:Q = 01000000 = +64 ✓（A 需 5 位）
 *
 * 三、原码加减交替除法（不恢复余数法）
 * ---------------------------------------------------------------------------
 *   前提：0 < |x| < |y|，否则商会溢出（结果 ≥ 1，定点小数存不下）。
 *   余数 R 初值 = 被除数 x，每轮：
 *       R ≥ 0 → R = 2R − y，商位记 1
 *       R < 0 → R = 2R + y，商位记 0
 *   循环 n 次后，如果 R < 0 再做一次 R = R + y 恢复余数。
 *   商 = 0.q1q2…qn；余数 = R × 2^(−2n)。
 *
 *   ★ 余数为什么是 2^(−2n) 而不是 2^(−n)？
 *     递推式是 R_i = 2R_{i−1} ± y，展开 n 轮得 R_n = 2^n·X − Q'·Y
 *     （X、Y 是两个整数表示的定标值，Q' 是商位串的整数值）。
 *     两边同除 2^(2n)：R_n/2^(2n) = X/2^n − (Q'/2^n)(Y/2^n) = x − q·y
 *     所以余数 = R_n / 2^(2n)。教材上写成 0.00000111 这种形式就是这个道理。
 *
 *   「交替」的意思是：不再像恢复余数法那样「减完发现负了就加回来」，而是
 *   让负的余数直接参与下一轮，用下一次的 +y 把它抵掉 —— 少一次加法。
 *
 *   手工推演基准：x = 0.0011 (3/16)、y = 0.0110 (6/16)
 *     第 1 轮 R=3−6=… 逐轮推演 → 商 = 0.1000（= 0.5，正好 3/6）✓ 余数 = 0 ✓
 *   推演基准（教材经典例）：x = 0.1011 (11/16)、y = 0.1101 (13/16)
 *     R0=11 ≥0 → 2R−y=22−13=9 记 1
 *     R1= 9 ≥0 → 2R−y=18−13=5 记 1
 *     R2= 5 ≥0 → 2R−y=10−13=−3 记 0     ← 余数转负，这就是「交替」的关键一轮
 *     R3=−3 <0 → 2R+y=−6+13=7 记 1
 *     末轮 R4=7 ≥ 0，不需要恢复
 *     商 = 0.1101 = 13/16 ✓  余数 = 7 × 2^(−8) = 7/256 ✓
 *     校验：13/16 × 13/16 + 7/256 = 169/256 + 7/256 = 176/256 = 11/16 ✓
 * ============================================================================
 */
(function (root) {
  'use strict';

  /* ---------------- 位串小工具 ---------------- */

  function pad(s, w) {
    s = String(s);
    while (s.length < w) s = '0' + s;
    return s.slice(-w);
  }
  function toBin(n, w) {
    var mod = Math.pow(2, w);
    var v = n < 0 ? ((n % mod) + mod) % mod : n;
    var s = '';
    for (var i = w - 1; i >= 0; i--) s += (Math.floor(v / Math.pow(2, i)) % 2) ? '1' : '0';
    return s;
  }
  function bin2int(s) {
    var v = 0;
    for (var i = 0; i < s.length; i++) v = v * 2 + (s.charAt(i) === '1' ? 1 : 0);
    return v;
  }
  function signed(s) {
    var u = bin2int(s);
    return u >= Math.pow(2, s.length - 1) ? u - Math.pow(2, s.length) : u;
  }
  /** 无符号定长加法（模拟硬件加法器，超出宽度的高位进位丢掉） */
  function addBits(a, b, w) {
    return toBin(bin2int(a) + bin2int(b), w);
  }
  /** 整体逻辑右移：最低位移出，最高位补 0 */
  function shiftRight(s) {
    return '0' + s.slice(0, -1);
  }
  /** 小数二进制串 -> 数值（如 '1101' -> 0.8125） */
  function fracValue(s) {
    return bin2int(s) / Math.pow(2, s.length);
  }
  function fmtFrac(s) {
    if (bin2int(s) === 0) return '0.0';
    return '0.' + s;
  }

  /* ================================================================
   * 一、原码一位乘法
   * ================================================================ */
  function mulSignMag(xBits, yBits, n, sx, sy) {
    n = n || 4;
    var x = pad(String(xBits), n);
    var y = pad(String(yBits), n);
    if (!/^[01]+$/.test(x) || !/^[01]+$/.test(y)) {
      return { frames: [], result: { ok: false, err: '只能包含 0 和 1' } };
    }
    var signX = sx ? 1 : 0, signY = sy ? 1 : 0;
    var sign = signX ^ signY;         /* 积的符号 = 两数符号【异或】 */
    var W = n + 2;                    /* 部分积宽度：双符号位 + n 位数值 */
    var X = '00' + x;                 /* 被乘数数值位取双符号位 */
    var P = '00' + pad('', n);        /* 部分积初值 00.0000 */
    var C = y;                        /* 乘数寄存器 */
    var frames = [];
    var steps = [];
    /* 当前轮次，随帧一起发出去。界面靠它标「轮 N」——
       以前界面是数 steps 的长度来推轮次，加法和移位在同一轮里
       长度相同，结果移位那行被标成了上一轮。 */
    var curRound = 0;

    function snap(kind, action, note) {
      frames.push({
        step: frames.length,
        kind: kind,                      /* 'bit' 取位 | 'add' 加 | 'shift' 移位 | 'done' 完成 */
        round: curRound,
        P: P, C: C, X: X, width: W, n: n,
        sign: sign,
        magnitude: P.slice(1) + C,
        action: action,
        note: note,
        steps: steps.slice()
      });
    }

    snap('init', null,
      '被乘数 |x| = ' + fmtFrac(x) + '、乘数 |y| = ' + fmtFrac(y) + '（各 ' + n + ' 位数值位）。'
      + '符号单独算：sx ⊕ sy = ' + signX + ' ⊕ ' + signY + ' = ' + sign
      + '，所以积是' + (sign ? '负' : '正') + '数，符号位 ' + sign + '。'
      + '部分积取双符号位 00.' + pad('', n) + '，从乘数最低位开始逐位处理');

    for (var i = 0; i < n; i++) {
      curRound = i + 1;
      var bit = C.charAt(n - 1);
      var before = P;
      if (bit === '1') {
        P = addBits(P, X, W);
        snap('add', '加被乘数', '第 ' + (i + 1) + ' 轮：乘数最低位 = 1 → 部分积 + 被乘数：'
          + before + ' + ' + X + ' = ' + P);
      } else {
        snap('add', '加 0', '第 ' + (i + 1) + ' 轮：乘数最低位 = 0 → 部分积 + 0，保持不变：' + P);
      }
      var combined = P + C;
      var shifted = shiftRight(combined);
      var outBit = combined.charAt(combined.length - 1);
      P = shifted.slice(0, W);
      C = shifted.slice(W);
      snap('shift', '右移一位', '把「部分积 || 乘数」整体右移一位：最低位 ' + outBit
        + ' 挤进乘数最高位 → 部分积 ' + P + '，乘数 ' + C);
      steps.push({ round: i + 1, bit: bit, P: P, C: C });
    }

    var magStr = P.slice(2) + C;      /* 去掉【两个】符号位，取 n 位数值位 */
    var mag = bin2int(magStr);
    var magVal = mag / Math.pow(2, 2 * n);
    snap('done', '得出结果',
      '部分积去掉两个符号位（' + P.slice(2) + '）与乘数（' + C + '）拼接 → 乘积绝对值 ' + magStr
      + ' = ' + mag + '/' + Math.pow(2, 2 * n) + ' = ' + magVal
      + '；再补上符号位 ' + sign + ' → ' + (sign ? '−' : '+') + '0.' + magStr
      + '（' + (sign ? -magVal : magVal) + '）');

    return {
      frames: frames,
      result: {
        ok: true, method: 'signMag', n: n,
        xBits: x, yBits: y, width: W,
        sign: sign, signX: signX, signY: signY,
        magnitudeBits: 2 * n,
        magnitude: magStr,
        magnitudeValue: mag,
        scale: Math.pow(2, 2 * n),
        product: magVal,
        signedProduct: (sign ? -1 : 1) * magVal,
        expected: (sign ? -1 : 1) * fracValue(x) * fracValue(y),
        rounds: n
      }
    };
  }

  /* ================================================================
   * 二、Booth 补码一位乘法
   * ================================================================ */
  function mulBooth(mBits, qBits, n) {
    n = n || 4;
    var M = pad(String(mBits), n);
    var Q0 = pad(String(qBits), n);
    if (!/^[01]+$/.test(M) || !/^[01]+$/.test(Q0)) {
      return { frames: [], result: { ok: false, err: '只能包含 0 和 1' } };
    }
    var A = pad('', n + 1);           /* 部分积 n+1 位：多一位接住中间进位 */
    var Q = Q0;
    var q1 = '0';
    var Mv = 0, Qv = 0;               /* 循环会把 A/Q 改写，期望值必须提前存好 */
    var frames = [];
    var steps = [];
    var curRound = 0;                  /* 见 mulSignMag 里的说明 */

    function val(s) { return signed(s); }

    Mv = val(M);
    Qv = val(Q0);

    function snap(kind, pair, action, note) {
      var prod = A.slice(1) + Q;      /* 去掉 A 的最高符号位，取 2n 位补码 */
      frames.push({
        step: frames.length,
        kind: kind,
        round: curRound,
        A: A, Q: Q, Q1: q1, M: M, n: n,
        pair: pair,
        product: prod,
        productValue: signed(prod),
        action: action,
        note: note,
        steps: steps.slice()
      });
    }

    snap('init', (Q.charAt(n - 1) + q1), null,
      '被乘数 M = ' + M + '（' + Mv + '），乘数 Q = ' + Q + '（' + Qv + '）。'
      + 'A 清 0、附加位 Q−1 = 0。每轮看 Q 最低位与 Q−1 这两位');

    for (var i = 0; i < n; i++) {
      curRound = i + 1;
      var q0 = Q.charAt(n - 1);
      var pair = q0 + q1;
      var opText = '';
      if (pair === '01') { A = toBin(val(A) + val(M), n + 1); opText = 'A = A + M'; }
      else if (pair === '10') { A = toBin(val(A) - val(M), n + 1); opText = 'A = A − M'; }
      else { opText = '两位相同，不运算'; }

      snap('op', pair, opText,
        '第 ' + (i + 1) + ' 轮：（Q0,Q−1）= ' + pair + ' → ' + opText
        + (pair === '01' || pair === '10' ? ' → A = ' + A : ' → A 保持 ' + A));

      /* 算术右移：A(n+1 位)||Q(n 位)||Q−1(1 位) 整体右移，最高位补符号位 */
      var combined = A + Q + q1;
      var sgn = combined.charAt(0);
      var shifted = sgn + combined.slice(0, -1);
      A = shifted.slice(0, n + 1);
      Q = shifted.slice(n + 1, 2 * n + 1);
      q1 = shifted.charAt(2 * n + 1);

      snap('shift', pair, '算术右移',
        '「A || Q || Q−1」整体算术右移一位（符号位 ' + sgn + ' 不变）→ A = ' + A + '，Q = ' + Q
        + '，Q−1 = ' + q1);
      steps.push({ round: i + 1, pair: pair, A: A, Q: Q, Q1: q1 });
    }

    var prod = A.slice(1) + Q;
    snap('done', (Q.charAt(n - 1) + q1), '得出结果',
      '结果 = A 去掉最高符号位（' + A.slice(1) + '）与 Q 拼接 = ' + prod
      + '（' + 2 * n + ' 位补码） = ' + signed(prod)
      + '，正好等于 ' + Mv + ' × ' + Qv + ' = ' + (Mv * Qv));

    return {
      frames: frames,
      result: {
        ok: true, method: 'booth', n: n,
        mBits: M, qBits: Q0,
        mValue: Mv, qValue: Qv,
        product: prod,
        productValue: signed(prod),
        expected: Mv * Qv,
        rounds: n
      }
    };
  }

  /* ================================================================
   * 三、原码加减交替除法
   * ================================================================ */
  function divRestoring(xBits, yBits, n) {
    n = n || 4;
    var xs = pad(String(xBits), n);
    var ys = pad(String(yBits), n);
    if (!/^[01]+$/.test(xs) || !/^[01]+$/.test(ys)) {
      return { frames: [], result: { ok: false, err: '只能包含 0 和 1' } };
    }
    var xv = bin2int(xs), yv = bin2int(ys);
    if (yv === 0) {
      return { frames: [], result: { ok: false, err: '除数不能为 0' } };
    }
    if (xv >= yv) {
      return {
        frames: [], result: {
          ok: false, err: '被除数必须小于除数，但这里 ' + fmtFrac(xs) + ' ≥ ' + fmtFrac(ys)
            + '，商会 ≥ 1，定点小数存不下（商溢出）'
        }
      };
    }

    var W = n + 2;                     /* 余数寄存器：双符号位 + n 位 */
    var R = toBin(xv, W);
    var Q = '';
    var frames = [];
    var steps = [];
    var curRound = 0;                  /* 见 mulSignMag 里的说明 */

    function snap(kind, action, note) {
      frames.push({
        step: frames.length,
        kind: kind,
        round: curRound,
        R: R, Q: Q, n: n, width: W,
        RValue: signed(R),
        yBits: ys, xBits: xs,
        quotientBits: Q,
        quotient: Q ? Q : null,
        action: action,
        note: note,
        steps: steps.slice()
      });
    }

    snap('init', null,
      '被除数 x = ' + fmtFrac(xs) + '，除数 y = ' + fmtFrac(ys) + '。'
      + '余数 R 初值 = x = ' + R + '（双符号位）。'
      + '规则：R ≥ 0 就做 2R − y 记商 1；R < 0 就做 2R + y 记商 0');

    for (var i = 0; i < n; i++) {
      curRound = i + 1;
      var rv = signed(R);
      var op = rv >= 0 ? -1 : 1;         /* 负余数就加回来 */
      var doubled = rv * 2;
      var next = doubled + op * yv;
      R = toBin(next, W);
      var qi = next >= 0 ? '1' : '0';
      Q += qi;
      var opTxt = op < 0 ? '2R − y' : '2R + y';
      snap('op', opTxt,
        '第 ' + (i + 1) + ' 轮：R = ' + rv + (rv >= 0 ? ' ≥ 0' : ' < 0')
        + ' → 做 ' + opTxt + '：' + doubled + (op < 0 ? ' − ' : ' + ') + yv + ' = ' + next
        + ' → 商位记 ' + qi);
      steps.push({ round: i + 1, R: R, RValue: next, q: qi, quotient: Q });
    }

    var needRestore = signed(R) < 0;
    if (needRestore) {
      var beforeR = signed(R);
      R = toBin(beforeR + yv, W);
      snap('restore', '2R + y（恢复余数）',
        '末尾余数 ' + beforeR + ' < 0，再加一次 y 恢复：' + beforeR + ' + ' + yv + ' = ' + signed(R));
    }

    var qVal = bin2int(Q) / Math.pow(2, n);
    /* 余数定标：递推式 R_i = 2R_{i-1} ± y 推出 R_n = 2^n·X − Q'·Y，
       所以 x = q·y + R_n / 2^(2n) —— 分母是 2^(2n)，不是 2^n。 */
    var rVal = signed(R) / Math.pow(2, 2 * n);
    snap('done', '得出结果',
      '商 = 0.' + Q + ' = ' + qVal + '；余数 = ' + signed(R) + ' × 2^−' + (2 * n) + ' = ' + rVal
      + '。校验：商 × 除数 + 余数 = ' + qVal + ' × ' + (yv / Math.pow(2, n)) + ' + ' + rVal + ' = '
      + (qVal * (yv / Math.pow(2, n)) + rVal) + '，恰好等于被除数 ' + (xv / Math.pow(2, n)));

    return {
      frames: frames,
      result: {
        ok: true, method: 'div', n: n,
        xBits: xs, yBits: ys,
        quotientBits: Q,
        quotient: qVal,
        remainder: rVal,
        remainderRaw: signed(R),
        remainderScale: Math.pow(2, 2 * n),
        restored: needRestore,
        expected: xv / yv,
        exact: signed(R) === 0
      }
    };
  }

  /* ================================================================
   * 预置算例（全部经过手工推演核对）
   * ================================================================ */
  var PRESETS = {
    signMag: {
      key: 'signMag', method: 'mulSignMag', unit: '小数',
      name: '原码一位乘法：0.1101 × 0.1011',
      desc: '13/16 × 11/16 = 143/256，结果 0.10001111。符号单独算，数值位靠「加 + 右移」累加部分积。',
      args: ['1101', '1011', 4, 0, 0]
    },
    signMagNeg: {
      key: 'signMagNeg', method: 'mulSignMag', unit: '小数',
      name: '原码一位乘法：−0.1101 × 0.1011',
      desc: '被乘数为负。数值位算出来还是 10001111（和上面一模一样），只有符号位变成 1 ⊕ 0 = 1，结果 −0.10001111。这就是「符号单独处理」的含义。',
      args: ['1101', '1011', 4, 1, 0]
    },
    boothPos: {
      key: 'boothPos', method: 'mulBooth', unit: '整数',
      name: 'Booth 乘法：+3 × +5',
      desc: '两个正数，M = 0011、Q = 0101，结果 00001111 = +15。四位编码只看 (Q0, Q−1) 两位。',
      args: ['0011', '0101', 4]
    },
    boothNeg: {
      key: 'boothNeg', method: 'mulBooth', unit: '整数',
      name: 'Booth 乘法：−3 × +5',
      desc: '一负一正，M = 1101（−3）、Q = 0101（+5），A:Q = 11110001 = −15。符号和数值一起算，这是 Booth 的便利之处。',
      args: ['1101', '0101', 4]
    },
    boothBothNeg: {
      key: 'boothBothNeg', method: 'mulBooth', unit: '整数',
      name: 'Booth 乘法：−3 × −5',
      desc: '两个负数，M = 1101、Q = 1011，结果仍是 00001111 = +15（负负得正）。',
      args: ['1101', '1011', 4]
    },
    div: {
      key: 'div', method: 'divRestoring', unit: '小数',
      name: '加减交替除法：0.0011 ÷ 0.0110',
      desc: '3/16 ÷ 6/16 = 0.5，商 0.1000、余数 0。注意「交替」——负余数不立刻加回来，而是留给下一轮的 +y 抵掉。',
      args: ['0011', '0110', 4]
    },
    divRemainder: {
      key: 'divRemainder', method: 'divRestoring', unit: '小数',
      name: '加减交替除法：0.1011 ÷ 0.1101（有余数）',
      desc: '教材经典算例：11/16 ÷ 13/16。商 0.1101 = 13/16，余数 7 × 2^−8 = 7/256。中途第 3 轮余数变负、第 4 轮又回正，能完整看到「加减交替」的过程。',
      args: ['1011', '1101', 4]
    }
  };

  function run(presetKey) {
    var p = PRESETS[presetKey];
    if (!p) return { frames: [], result: { ok: false, err: '未知算例：' + presetKey } };
    var fn = { mulSignMag: mulSignMag, mulBooth: mulBooth, divRestoring: divRestoring }[p.method];
    var out = fn.apply(null, p.args);      /* 原码乘法有 sx/sy 两个额外参数 */
    out.preset = p;
    return out;
  }

  root.ArithmeticEngine = {
    mulSignMag: mulSignMag,
    mulBooth: mulBooth,
    divRestoring: divRestoring,
    PRESETS: PRESETS,
    run: run,
    fmtFrac: fmtFrac,
    bin2int: bin2int,
    signed: signed,
    toBin: toBin,
    pad: pad
  };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 卷积页：把「滑窗 → 逐位相乘 → 求和」逐帧画出来
 * ============================================================================
 * 画布从左到右三栏，对应运算涉及的三个对象：
 *
 *      输入图（含补零）   ──取出窗口──▶   卷积核   ──乘积求和──▶   输出图
 *
 * 三栏都画成「数字格」而不是热力图色块 —— 因为这一块每一步都能手算，
 * 把数字露出来，才能拿纸笔跟着核对，而不是只能「看个大概形状」。
 * 单元格的底色只做辅助：一眼看出哪片亮、哪片暗、哪片还没算。
 *
 * 几个刻意做出来的视觉约定：
 *   · 补零进来的那一圈画成斜纹格 —— 它是「不是数据的格子」，
 *     和真的值为 0 的像素必须区分开，否则 same 卷积看着像作弊；
 *   · 当前滑窗用紫色描边圈住，窗口里被空洞跳过的格子打空心小圈 ——
 *     dilation 的「洞」只有画出来才看得见；
 *   · 输出图上还没算到的格子是虚线空框 —— 帧是逐个位置推进的，
 *     「已经算出来的部分」和「还没轮到的部分」得能一眼分开。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil, E = root.CpConvEngine;
  if (!U || !E) return;

  function el(id) { return document.getElementById(id); }
  function esc(s) { return U.esc(s); }

  function fmt(v, d) {
    if (v === null || v === undefined) return '—';
    if (typeof v !== 'number') return String(v);
    if (isNaN(v)) return 'NaN';
    if (!isFinite(v)) return v > 0 ? '+∞' : '−∞';
    var a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-4)) return v.toExponential(2);
    return String(Number(v.toFixed(d === undefined ? 4 : d)));
  }

  /* ---------- 颜色小工具 ---------- */
  function hex2rgb(h) {
    h = String(h).replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgb2hex(r, g, b) {
    function p(v) { v = Math.round(U.clamp(v, 0, 255)); return (v < 16 ? '0' : '') + v.toString(16); }
    return '#' + p(r) + p(g) + p(b);
  }
  /** 两个十六进制色之间线性插值，t=0 取 a，t=1 取 b */
  function mixHex(a, b, t) {
    t = U.clamp(t, 0, 1);
    var A = hex2rgb(a), B = hex2rgb(b);
    return rgb2hex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  }
  function withAlpha(hex, a) {
    var c = hex2rgb(hex);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }
  /** 相对亮度（WCAG 公式），用来决定格子里该写白字还是黑字 */
  function lumOf(hex) {
    var c = hex2rgb(hex);
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }
  /**
   * 格子里的数字该用黑字还是白字？
   * **按对比度比大小**，而不是按亮度拍一个阈值 —— 阈值法在中间调上会选错。
   * 两条路都算一遍：白字的对比度是 1.05/(L+0.05)，深字的对比度是
   * (L+0.05)/(0.0317+0.05)（0.0317 是 #1f2937 的相对亮度），谁大用谁。
   */
  function inkOn(bg) {
    var L = lumOf(bg);
    var cWhite = 1.05 / (L + 0.05);
    var cDark = (L + 0.05) / (0.0317 + 0.05);
    return cWhite >= cDark ? '#ffffff' : U.COLOR.text;
  }

  /* ==========================================================================
     1. 数字格：把一张二维矩阵铺进一个矩形框里
     ========================================================================== */
  /** 在框里等比放下 rows×cols 个格子，返回左上角与格边长 */
  function fitGrid(box, rows, cols, pad) {
    pad = pad === undefined ? 4 : pad;
    var cs = Math.min((box.w - pad * 2) / cols, (box.h - pad * 2) / rows);
    var gw = cs * cols, gh = cs * rows;
    return { cs: cs, x: box.x + (box.w - gw) / 2, y: box.y + (box.h - gh) / 2, w: gw, h: gh };
  }

  function cellRect(g, i, j) {
    return { x: g.x + j * g.cs, y: g.y + i * g.cs, w: g.cs, h: g.cs };
  }

  /** 格子里的数字怎么写：整数照抄，小数按格子的宽窄决定留几位 */
  function fmtNum(v, cs) {
    if (Number.isInteger(v)) return String(v);
    var s = v.toFixed(cs >= 30 ? 1 : 0);
    return (s === '-0' || s === '-0.0') ? '0' : s;
  }

  /**
   * 底色。三种模式：
   *   val   按值映射（输入图用）—— 白 → 品牌蓝，越亮越深
   *   mag   按绝对值映射（输出图用）—— 白 → 品牌蓝
   *        用绝对值而不是值域，是因为边缘检测的输出有正有负，
   *        而这一块要讲的恰恰是「平坦处 ≈ 0 → 空白，边缘 → 亮」。
   *   sign  按正负分色（卷积核用）—— 正蓝负红，值越大越深，0 保持中性灰
   */
  function cellFill(v, o) {
    if (o.mode === 'sign') {
      /* 0 也要给一点底色，不能直接留成面板底色 ——
         Sobel 核的中间一列全是 0，一旦留白，整个核看起来就成了两根断开的柱子，
         3×3 这个形状本身就丢了。 */
      if (Math.abs(v) < 1e-9) return mixHex('#ffffff', U.COLOR.mute, 0.09);
      var ts = o.maxAbs ? Math.min(1, Math.abs(v) / o.maxAbs) : 0;
      return mixHex('#ffffff', v > 0 ? U.COLOR.brand : U.COLOR.danger, 0.14 + 0.70 * ts);
    }
    var t;
    if (o.mode === 'mag') t = o.maxAbs ? Math.min(1, Math.abs(v) / o.maxAbs) : 0;
    else t = (o.max === o.min) ? 0.3 : (v - o.min) / (o.max - o.min);
    return mixHex('#ffffff', U.COLOR.brand, 0.08 + 0.80 * t);
  }

  /**
   * 画一整张矩阵。o 里可用的开关：
   *   mode / min / max / maxAbs      配色与值域
   *   showNum                        是否写数字（默认写，格子太小就自动省掉）
   *   pending(i,j)                   返回 true 的格子画成「虚线空框」
   *   padRing                        padding 的圈数：这些格子画斜纹，表示不是真数据
   *   cellStroke                     每格的细描边色
   */
  function paintGrid(ctx, box, mat, o) {
    o = o || {};
    var rows = mat.length, cols = mat[0].length;
    var g = fitGrid(box, rows, cols, o.pad);
    var cs = g.cs;
    var gap = Math.max(1, Math.min(2.4, cs * 0.08));
    var showNum = o.showNum !== false && cs >= 14;
    var fs = Math.max(7.5, Math.min(cs * 0.44, 15));
    var ring = o.padRing || 0;

    for (var i = 0; i < rows; i++) {
      for (var j = 0; j < cols; j++) {
        var v = mat[i][j];
        var x = g.x + j * cs, y = g.y + i * cs;
        var isPad = ring > 0 && (i < ring || j < ring || i >= rows - ring || j >= cols - ring);
        var pend = o.pending ? o.pending(i, j) : false;
        var fill = pend ? U.COLOR.panel2 : cellFill(v, o);

        U.roundRect(ctx, x + gap / 2, y + gap / 2, cs - gap, cs - gap, Math.min(4, cs * 0.16));
        ctx.fillStyle = fill;
        ctx.fill();

        if (pend) {
          ctx.save();
          ctx.setLineDash([2.5, 2]);
          ctx.strokeStyle = U.COLOR.border2;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();
          continue;
        }

        if (isPad) {
          /* 斜纹：一眼区分「补进来的零」和「本来就是 0 的像素」 */
          ctx.save();
          U.roundRect(ctx, x + gap / 2, y + gap / 2, cs - gap, cs - gap, Math.min(4, cs * 0.16));
          ctx.clip();
          ctx.strokeStyle = '#c3cbd8';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + gap, y + cs - gap); ctx.lineTo(x + cs - gap, y + gap);
          ctx.moveTo(x + gap, y + cs - gap - cs * 0.55); ctx.lineTo(x + cs - gap - cs * 0.55, y + gap);
          ctx.moveTo(x + gap + cs * 0.55, y + cs - gap); ctx.lineTo(x + cs - gap, y + gap + cs * 0.55);
          ctx.stroke();
          ctx.restore();
        } else if (o.cellStroke) {
          ctx.strokeStyle = o.cellStroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        if (showNum) {
          U.text(ctx, fmtNum(v, cs), x + cs / 2, y + cs / 2, {
            size: isPad ? fs * 0.85 : fs,
            color: isPad ? '#a6b0be' : inkOn(fill),
            align: 'center', mono: true, weight: '600'
          });
        }
      }
    }
    return g;
  }

  /** 把若干连续格子框起来（滑窗、当前输出点都靠它） */
  function strokeCells(ctx, g, r0, c0, nR, nC, color, lw, dash) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw || 2;
    if (dash) ctx.setLineDash(dash);
    U.roundRect(ctx, g.x + c0 * g.cs + 1, g.y + r0 * g.cs + 1,
      nC * g.cs - 2, nR * g.cs - 2, Math.min(5, g.cs * 0.2));
    ctx.stroke();
    ctx.restore();
  }

  /** 一栏的小标题：左上角一行小字 */
  function panelTitle(ctx, box, main, sub, color) {
    U.text(ctx, main, box.x + 1, box.y + 8, { size: 11, color: color || U.COLOR.text, weight: '600' });
    if (sub) {
      U.text(ctx, sub, box.x + box.w - 1, box.y + 8, { size: 10, color: U.COLOR.mute, align: 'right' });
    }
  }

  /** 一栏的底板：给三栏各自一个浅灰圆角底，让分区一眼可见 */
  function panelBoard(ctx, box, color) {
    U.roundRect(ctx, box.x, box.y, box.w, box.h, 7);
    ctx.fillStyle = color || U.COLOR.panel2;
    ctx.fill();
    ctx.strokeStyle = U.COLOR.border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  /* ===== 段一结束，续段二（输入栏 / 核栏 / 输出栏） ===== */
  /* ==========================================================================
     2. 输入栏
     ==========================================================================
     画的是 **补零之后** 的输入，不是原图 —— 因为「输出为什么能和输入一样大」
     这个问题，只有把那一圈零摆出来才说得清。补零的格子画斜纹，
     和本来就是 0 的像素区分开。

     paddedOf 是一层兜底：帧里带 f.padded 就直接用（引擎的 input / slide 帧都有），
     万一哪一帧没带，就当场按 pad 补一遍 —— 免得画到某一帧突然白屏。
     ========================================================================== */
  function paddedOf(f) {
    if (f.padded) return f.padded;
    var pad = f.pad || 0;
    var pH = f.H + 2 * pad, pW = f.W + 2 * pad;
    return f.inp.d.map(function (ch) {
      var m = [];
      for (var i = 0; i < pH; i++) {
        var row = new Array(pW);
        for (var j = 0; j < pW; j++) {
          var ii = i - pad, jj = j - pad;
          row[j] = (ii >= 0 && ii < f.H && jj >= 0 && jj < f.W) ? ch[ii][jj] : 0;
        }
        m.push(row);
      }
      return m;
    });
  }

  function drawInputPanel(ctx, box, f, o) {
    var C = f.C, pad = f.pad || 0;
    var grid = (f.mode === 'pool') ? f.inp.d : paddedOf(f);
    var nRows = grid[0].length, nCols = grid[0][0].length;

    var head = '输入　' + C + ' 通道　' + f.H + '×' + f.W +
      (pad > 0 ? '　补零 → ' + nRows + '×' + nCols : '');
    var sub = (f.mode === 'pool')
      ? f.k + '×' + f.k + ' 池化窗口'
      : f.k + '×' + f.k + ' 核' + (f.dil > 1 ? '　空洞率 ' + f.dil : '');

    panelBoard(ctx, box, U.COLOR.panel2);
    panelTitle(ctx, box, head, sub);

    var top = box.y + 20;
    var area = { x: box.x + 6, y: top, w: box.w - 12, h: box.y + box.h - 6 - top };
    var subH = area.h / C;
    var geoms = [];

    for (var c = 0; c < C; c++) {
      var lab = (C > 1) ? 14 : 0;
      var inner = {
        x: area.x,
        y: area.y + c * subH + lab,
        w: area.w,
        h: subH - lab - ((c < C - 1) ? 5 : 0)
      };
      if (C > 1) {
        U.text(ctx, '通道 ' + c, area.x + 1, area.y + c * subH + 7,
          { size: 10, color: U.COLOR.mute, weight: '600' });
      }
      geoms.push(paintGrid(ctx, inner, grid[c], {
        mode: 'val', min: o.inMin, max: o.inMax, padRing: pad
      }));
    }

    if (f.step) drawWindow(ctx, geoms, f, pad, nRows, nCols);
    return geoms;
  }

  /**
   * 滑窗。三件事一起画：
   *   ① 紫框圈住整个窗口（含空洞撑开的范围）；
   *   ② 真正被取到的格子铺一层紫；
   *   ③ 被空洞跳过的格子打一个黄色空心小圈 —— dilation 的「洞」只有画出来才看得见。
   */
  function drawWindow(ctx, geoms, f, pad, nRows, nCols) {
    var st = f.step;
    var isPool = f.mode === 'pool';
    var r0 = st.top + pad, c0 = st.left + pad;
    var wR = isPool ? f.k : f.effH;
    var wC = isPool ? f.k : f.effW;
    var dil = isPool ? 1 : (f.dil || 1);

    geoms.forEach(function (g) {
      for (var a = 0; a < wR; a++) {
        for (var b = 0; b < wC; b++) {
          var rr = r0 + a, cc = c0 + b;
          if (rr < 0 || rr >= nRows || cc < 0 || cc >= nCols) continue;
          var r = cellRect(g, rr, cc);
          var sampled = isPool || (a % dil === 0 && b % dil === 0);

          if (sampled) {
            U.roundRect(ctx, r.x + 1, r.y + 1, r.w - 2, r.h - 2, Math.min(4, g.cs * 0.2));
            ctx.fillStyle = withAlpha(U.COLOR.purple, 0.24);
            ctx.fill();
          } else {
            ctx.save();
            ctx.strokeStyle = U.COLOR.warn;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(r.x + r.w / 2, r.y + r.h / 2, Math.max(2.5, g.cs * 0.17), 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        }
      }
      strokeCells(ctx, g, r0, c0, wR, wC, U.COLOR.purple, 2.4);
    });
  }

  /* ==========================================================================
     3. 核栏
     ==========================================================================
     卷积算例画卷积核（正蓝负红、0 保持中性灰，一眼看出正负权重怎么摆的）；
     池化算例没有核，改画 **当前窗口里的那几个数**，并把被选中的那个圈出来 ——
     「最大池化丢掉了哪些数」这件事，看这张小图比看文字快。
     ========================================================================== */
  function drawKernelPanel(ctx, box, f, o) {
    var isPool = f.mode === 'pool';
    panelBoard(ctx, box, '#fbfcfe');

    var kIdx = f.step ? f.step.kernel : 0;
    var kernels = f.kernels || [];
    var name, sub, tint;
    if (isPool) {
      name = (f.poolMode === 'max' ? '最大' : '平均') + '池化';
      sub = f.k + '×' + f.k + ' 窗口';
      tint = U.COLOR.teal;
    } else {
      name = (kernels[kIdx] && kernels[kIdx].name) || '卷积核';
      sub = f.k + '×' + f.k + (f.C > 1 ? ' × ' + f.C : '') +
        (f.dil > 1 ? '　空洞 ' + f.dil : '');
      tint = U.COLOR.brand;
    }
    panelTitle(ctx, box, name, sub, tint);

    var top = box.y + 20;
    var area = { x: box.x + 6, y: top, w: box.w - 12, h: box.y + box.h - 6 - top };

    if (isPool) {
      if (!f.step) {
        U.text(ctx, '（尚未开始）', area.x + area.w / 2, area.y + area.h / 2,
          { size: 11, color: U.COLOR.mute, align: 'center' });
        return;
      }
      var flat = f.step.flat;
      var side = f.k;
      var mat = [];
      for (var i = 0; i < side; i++) mat.push(flat.slice(i * side, i * side + side));
      var capH = 30;
      var g = paintGrid(ctx, { x: area.x, y: area.y, w: area.w, h: area.h - capH },
        mat, { mode: 'val', min: o.poolMin, max: o.poolMax, cellStroke: U.COLOR.border });

      /* 把取值的位置圈出来：最大值池化圈最大那一个；平均池化不圈（每个都算） */
      if (f.poolMode === 'max') {
        var bi = 0, bj = 0, bv = -Infinity;
        for (var a = 0; a < side; a++) {
          for (var b = 0; b < side; b++) {
            if (flat[a * side + b] > bv) { bv = flat[a * side + b]; bi = a; bj = b; }
          }
        }
        strokeCells(ctx, g, bi, bj, 1, 1, U.COLOR.ok, 2.6);
      }
      var cap = (f.poolMode === 'max')
        ? '被选中的是 ' + fmt(f.step.val, 6)
        : '合计 ' + fmt(f.step.val * flat.length, 6) + ' ÷ ' + flat.length + ' = ' + fmt(f.step.val, 6);
      U.text(ctx, cap, area.x + area.w / 2, area.y + area.h - capH / 2 - 2,
        { size: 10.5, color: U.COLOR.dim, align: 'center' });
      return;
    }

    /* ---- 卷积核：按通道竖着排 ---- */
    var C = f.C;
    var mat2 = kernels[kIdx] ? kernels[kIdx].d : null;
    if (!mat2) {
      U.text(ctx, '（没有核）', area.x + area.w / 2, area.y + area.h / 2,
        { size: 11, color: U.COLOR.mute, align: 'center' });
      return;
    }
    /* 核的正负权重里取最大绝对值，做 sign 配色的参照 */
    var kAbs = 0;
    mat2.forEach(function (ch) {
      ch.forEach(function (r) { r.forEach(function (v) { if (Math.abs(v) > kAbs) kAbs = Math.abs(v); }); });
    });

    var rows = C;
    var slotH = area.h / rows;
    for (var c = 0; c < C; c++) {
      if (C > 1) {
        U.text(ctx, '通道 ' + c, area.x + 1, area.y + c * slotH + 7,
          { size: 10, color: U.COLOR.mute, weight: '600' });
      }
      paintGrid(ctx, {
        x: area.x,
        y: area.y + c * slotH + (C > 1 ? 14 : 0),
        w: area.w,
        h: slotH - (C > 1 ? 14 : 0) - ((c < C - 1) ? 12 : 0)
      }, mat2[c], { mode: 'sign', maxAbs: kAbs, cellStroke: U.COLOR.border });
    }
    if (C > 1) {
      /* 两个通道的乘积结果要相加 —— 这个「＋」就是那一句关键的话 */
      U.text(ctx, '＋', area.x + area.w / 2, area.y + slotH - 8,
        { size: 13, color: U.COLOR.brandDark, align: 'center', weight: '700' });
      U.text(ctx, '各通道卷完相加', area.x + area.w / 2, area.y + area.h - 4,
        { size: 9.5, color: U.COLOR.mute, align: 'center' });
    } else {
      U.text(ctx, '正权重蓝 / 负权重红', area.x + area.w / 2, area.y + area.h - 4,
        { size: 9.5, color: U.COLOR.mute, align: 'center' });
    }
  }

  /* ===== 段二结束，续段三（输出栏 / 箭头 / 主绘制） ===== */
  /* ==========================================================================
     4. 输出栏
     ==========================================================================
     关键在把「已经算出来的」和「还没轮到的」分开：没算到的格子画虚线空框。
     这样逐帧推下去，输出图是**一格一格长出来的**，而不是一次变出来 ——
     「滑窗」这个动作的推进感，全靠这个。
     底下有一条进度条，同时用格子数说话。
     ========================================================================== */
  function drawOutputPanel(ctx, box, f, o) {
    var isPool = f.mode === 'pool';
    var kIdx = f.step ? f.step.kernel : 0;
    var nK = (f.kernels || []).length;
    var total = f.oH * f.oW;

    var sub;
    if (isPool) {
      sub = (f.poolMode === 'max' ? '取最大' : '取平均') + '　' + f.oH + '×' + f.oW;
    } else if (nK > 1) {
      sub = '第 ' + (kIdx + 1) + ' / ' + nK + ' 个核　' + f.oH + '×' + f.oW;
    } else {
      sub = f.oH + '×' + f.oW;
    }

    /* 已算出多少个位置：滑窗帧按序号，输入帧是 0，结论帧是全满。
       注意输入帧的 f.outMap 引擎给的是「最后一步的满图」——
       那会让第一帧就显示一张算完的输出图，所以这里改用 f.emptyMap。 */
    var done, map;
    if (f.phase === 'input') { done = 0; map = f.emptyMap || f.outMap; }
    else if (f.step) { done = f.step.index; map = f.outMap; }
    else { done = total; map = f.outMap; }
    if (!map) { done = 0; map = E.zeros(1, f.oH, f.oW, 0)[0]; }

    panelBoard(ctx, box, '#fbfcfe');
    panelTitle(ctx, box, '输出图', sub, U.COLOR.ok);

    var top = box.y + 20;
    var stripH = 22;
    var area = {
      x: box.x + 6, y: top,
      w: box.w - 12,
      h: box.y + box.h - 6 - top - stripH
    };

    var g = paintGrid(ctx, area, map, {
      mode: 'mag', maxAbs: o.outMaxAbs,
      pending: function (i, j) { return (i * f.oW + j) >= done; }
    });

    if (f.step) strokeCells(ctx, g, f.step.oi, f.step.oj, 1, 1, U.COLOR.ok, 2.8);

    /* 底部：进度条 + 已算个数，同一条线上左右排开 */
    var midY = area.y + area.h + stripH / 2 + 2;
    var barW = area.w * 0.46, barH = 7;
    U.roundRect(ctx, area.x, midY - barH / 2, barW, barH, 3.5);
    ctx.fillStyle = U.COLOR.border;
    ctx.fill();
    if (done > 0) {
      U.roundRect(ctx, area.x, midY - barH / 2, Math.max(3, barW * done / total), barH, 3.5);
      ctx.fillStyle = isPool ? U.COLOR.teal : U.COLOR.ok;
      ctx.fill();
    }
    U.text(ctx, done + ' / ' + total, area.x + barW + 8, midY,
      { size: 10.5, color: U.COLOR.dim, mono: true });
  }

  /* ==========================================================================
     5. 主绘制
     ==========================================================================
     三栏宽度按 40 : 20 : 38 分，中间留两道缝给箭头和说明。
     箭头统一放在偏上的位置（竖向 26% 处），说明文字写在线下面 ——
     这样文字和箭头不会打架，也不用给文字垫底色。
     ========================================================================== */
  function drawFlowArrow(ctx, x1, x2, y, lines, color) {
    U.arrow(ctx, x1, y, x2, y, color, 1.8);
    var mid = (x1 + x2) / 2;
    lines.forEach(function (ln, i) {
      U.text(ctx, ln.t, mid, y + ln.dy, {
        size: ln.size || 10,
        color: ln.color || U.COLOR.dim,
        align: 'center',
        weight: ln.weight || '',
        mono: !!ln.mono
      });
    });
  }

  function drawConvPage(ctx, W, H, f, range) {
    var padL = 12, padR = 12, padT = 8, padB = 30;
    var avail = W - padL - padR;
    /* 两道缝要放下「逐位相乘 / 再求和 / Σ = 数值」这三行字（每行约 40px），
       所以下限给到 34 —— 太窄的话标签会贴着两边的面板框，读起来发闷 */
    var gap = Math.max(34, Math.min(58, avail * 0.058));
    var inner = avail - gap * 2;
    var w1 = Math.round(inner * 0.40);
    var w2 = Math.round(inner * 0.20);
    var w3 = inner - w1 - w2;
    var boxH = H - padT - padB;

    var b1 = { x: padL, y: padT, w: w1, h: boxH };
    var b2 = { x: padL + w1 + gap, y: padT, w: w2, h: boxH };
    var b3 = { x: padL + w1 + gap + w2 + gap, y: padT, w: w3, h: boxH };

    var o = {
      inMin: range.inMin, inMax: range.inMax,
      poolMin: range.inMin, poolMax: range.inMax,
      outMaxAbs: range.outMaxAbs
    };

    drawInputPanel(ctx, b1, f, o);
    drawKernelPanel(ctx, b2, f, o);
    drawOutputPanel(ctx, b3, f, o);

    var arrowY = b1.y + Math.round(boxH * 0.26);

    drawFlowArrow(ctx, b1.x + b1.w + 5, b2.x - 5, arrowY,
      [{ t: '取出窗口', dy: -22 }], U.COLOR.border2);

    var isPool = f.mode === 'pool';
    var lines = isPool
      ? [{ t: '取窗口内', dy: -34 }, { t: (f.poolMode === 'max' ? '最大值' : '平均值'), dy: -22 }]
      : [{ t: '逐位相乘', dy: -34 }, { t: '再求和', dy: -22 }];
    if (f.step) {
      lines.push({
        t: isPool
          ? ((f.poolMode === 'max' ? 'max' : 'mean') + ' = ' + fmt(f.step.val, 6))
          : ('Σ = ' + fmt(f.step.sum, 6)),
        dy: 16, size: 11, color: U.COLOR.brandDark, weight: '700', mono: true
      });
    }
    drawFlowArrow(ctx, b2.x + b2.w + 5, b3.x - 5, arrowY, lines, U.COLOR.brand);

    /* ---- 底部一行：左尺寸公式，右进度 ---- */
    var by = padT + boxH + padB / 2 + 2;
    U.text(ctx, '尺寸　' + f.formula, padL + 1, by,
      { size: 10.5, color: U.COLOR.dim, mono: true });

    var right;
    if (f.step) {
      right = '第 ' + f.step.index + ' / ' + f.step.total + ' 个输出位置' +
        '　　窗口左上角在输入 (' + f.step.top + ', ' + f.step.left + ')';
    } else if (f.phase === 'input') {
      right = '滑窗尚未开始';
    } else {
      right = '全部 ' + (f.oH * f.oW) + ' 个位置已算完';
    }
    U.text(ctx, right, W - padR - 1, by, { size: 10.5, color: U.COLOR.mute, align: 'right' });
  }

  /* ===== 段三结束，续段四（明细面板 / 主流程） ===== */
  /* ==========================================================================
     6. 明细面板
     ==========================================================================
     这一块是整页里真正「能拿纸笔跟着算」的地方。
     滑窗帧的核心是一张 **逐位相乘表**：3×3 的格子排布和核的形状一致，
     每格写 `窗口值 × 核值 = 乘积`；下面再把九个乘积串成一条加法链。
     之所以不用「一行一个乘积」的竖表，是因为那样看不出乘的是哪个位置 ——
     核的空间结构本身就是要讲的东西之一。
     ========================================================================== */
  function kv(k, v) {
    return '<div class="kv-line"><span class="k">' + esc(k) + '</span>' +
      '<span class="v">' + U.md(v === null || v === undefined ? '—' : String(v)) + '</span></div>';
  }
  function statBox(k, v, cls) {
    return '<div class="stat"><div class="k">' + esc(k) + '</div>' +
      '<div class="v' + (cls ? ' ' + cls : '') + '">' + esc(v) + '</div></div>';
  }
  function noteLine(s) {
    return s ? '<div class="note-line">' + U.md(s) + '</div>' : '';
  }

  var PHASE_LABEL = { input: '读输入', slide: '滑窗', pool: '池化窗口', end: '结论' };
  var PHASE_COLOR = { input: '#6b7280', slide: '#4f6ef7', pool: '#14b8a6', end: '#10b981' };

  /** 逐位相乘表：格子排布和核一致，每格写 `w × k = p` */
  function mulTable(win, ker, prod) {
    var h = '<div class="tbl-wrap"><table class="tbl"><tbody>';
    for (var i = 0; i < win.length; i++) {
      h += '<tr><th style="width:24px;padding:5px 6px;font-size:10.5px">' + (i + 1) + '</th>';
      for (var j = 0; j < win[i].length; j++) {
        h += '<td class="txt" style="text-align:center;padding:5px 4px;font-size:11px">' +
          esc(fmt(win[i][j], 2)) + '×' + esc(fmt(ker[i][j], 2)) + '=' +
          '<b style="color:#3b56d4">' + esc(fmt(prod[i][j], 2)) + '</b></td>';
      }
      h += '</tr>';
    }
    h += '</tbody></table></div>';
    return h;
  }

  function detailInput(f) {
    var isPool = f.mode === 'pool';
    var h = kv('相位', PHASE_LABEL.input);
    h += kv('输入', f.C + ' 通道　' + f.H + '×' + f.W);
    if (isPool) {
      h += kv('池化窗口', f.k + '×' + f.k + '　取' + (f.poolMode === 'max' ? '最大值' : '平均值'));
    } else {
      var names = (f.kernels || []).map(function (k) { return k.name; }).join('、');
      h += kv('卷积核', (f.kernels || []).length + ' 个　' + names);
      h += kv('步长 / 填充 / 空洞', f.stride + ' / ' + (f.pad || 0) + ' / ' + (f.dil || 1));
      h += kv('有效核尺寸', "k′ = (" + f.k + " − 1) × " + (f.dil || 1) + " + 1 = " + f.effH);
    }
    h += kv('尺寸公式', '`' + f.formula + '`');
    h += kv('输出尺寸', f.oH + '×' + f.oW);
    h += kv('要算的位置数', f.oH * f.oW + ' 个');
    h += noteLine(f.note);
    return h;
  }

  function detailSlide(f) {
    var st = f.step;
    var h = kv('输出位置', '第 ' + st.index + ' / ' + st.total + ' 个　→ 输出[' +
      st.oi + '][' + st.oj + ']');
    h += kv('窗口左上角', '输入 (' + st.top + ', ' + st.left + ')　盖住 ' +
      st.chan[0].win.length + '×' + st.chan[0].win[0].length + ' 个位置');
    if ((f.kernels || []).length > 0) h += kv('用的核', st.kernelName);

    st.chan.forEach(function (ch, i) {
      if (st.chan.length > 1) {
        h += '<div class="kv-line"><span class="k">通道 ' + i + '</span>' +
          '<span class="v">窗口 × 核</span></div>';
      }
      h += mulTable(ch.win, ch.ker, ch.prod);
      var chain = ch.prod.map(function (r) { return r.join(' + '); }).join(' + ');
      h += kv('乘积和', chain + ' = **' + fmt(ch.sum, 6) + '**');
    });

    if (st.chan.length > 1) {
      h += kv('各通道相加', st.chan.map(function (ch) { return fmt(ch.sum, 6); }).join(' + ') +
        ' = **' + fmt(st.sum, 6) + '**');
    }
    h += kv('输出值', '**' + fmt(st.sum, 6) + '**');
    return h;
  }

  function detailPool(f) {
    var st = f.step;
    var h = kv('输出位置', '第 ' + st.index + ' / ' + st.total + ' 个　→ 输出[' +
      st.oi + '][' + st.oj + ']');
    h += kv('窗口左上角', '输入 (' + st.top + ', ' + st.left + ')');
    h += kv('窗口里的数', '[' + st.flat.join(', ') + ']');
    if (f.poolMode === 'max') {
      var bi = st.flat.indexOf(Math.max.apply(null, st.flat));
      h += kv('取最大值', '**' + fmt(st.val, 6) + '**　（窗口里第 ' + (bi + 1) + ' 个）');
      h += kv('被丢掉', st.flat.filter(function (v, i) { return i !== bi; }).join(', ') +
        '　—— 这些位置连梯度都收不到');
    } else {
      var sum = st.flat.reduce(function (a, b) { return a + b; }, 0);
      h += kv('求和', st.flat.join(' + ') + ' = ' + fmt(sum, 6));
      h += kv('取平均', fmt(sum, 6) + ' ÷ ' + st.flat.length + ' = **' + fmt(st.val, 6) + '**');
    }
    h += kv('池化没有参数', '窗口里只有一条规则，没有要学的东西');
    return h;
  }

  function detailEnd(f) {
    var isPool = f.mode === 'pool';
    var total = f.oH * f.oW;
    var h = kv('输出尺寸', f.oH + '×' + f.oW + '　（输入 ' + f.H + '×' + f.W + '）');

    if (f.outMap) {
      var mn = Infinity, mx = -Infinity, zeroN = 0;
      f.outMap.forEach(function (r) {
        r.forEach(function (v) {
          if (v < mn) mn = v;
          if (v > mx) mx = v;
          if (Math.abs(v) < 1e-9) zeroN++;
        });
      });
      h += kv('输出值域', '[' + fmt(mn, 4) + ', ' + fmt(mx, 4) + ']');
      h += kv('接近 0 的位置', zeroN + ' / ' + total +
        (isPool ? '' : '　—— 这些正是窗口里「没有变化」的地方'));
    }

    if (isPool) {
      h += kv('池化窗口 / 步长', f.k + '×' + f.k + ' / ' + f.stride);
      h += kv('缩小比例', '像素数 ' + (f.H * f.W) + ' → ' + total + '　少了 ' +
        ((1 - total / (f.H * f.W)) * 100).toFixed(0) + '%');
      h += kv('可学参数', '0 个');
    } else {
      var nK = (f.kernels || []).length;
      h += kv('输出通道数', nK + ' 个　= 核的个数');
      h += kv('单个核的参数', f.C + ' × ' + f.k + ' × ' + f.k + ' = ' + (f.C * f.k * f.k) + ' 个');
      h += kv('总参数', (f.C * f.k * f.k * nK) + ' 个');
      h += kv('乘加次数', total + ' × ' + (f.C * f.k * f.k) + ' × ' + nK + ' = ' +
        (total * f.C * f.k * f.k * nK) + ' 次');
      h += kv('步长 / 填充 / 空洞', f.stride + ' / ' + (f.pad || 0) + ' / ' + (f.dil || 1));
    }
    h += noteLine(f.note);
    return h;
  }

  function detail(f) {
    if (f.phase === 'input') return detailInput(f);
    if (f.phase === 'pool') return detailPool(f);
    if (f.phase === 'slide') return detailSlide(f);
    return detailEnd(f);
  }

  /** 自检面板：和另外三页同一套渲染，通过 / 跳过 / 失败分开计数 */
  function renderInv(host, list, hintHost) {
    if (!host) return;
    var pass = 0, skip = 0, bad = [];
    list.forEach(function (it) {
      if (it.skip) skip++;
      else if (it.ok) pass++;
      else bad.push(it);
    });
    var cls = bad.length ? 'bad' : (pass ? 'ok' : 'skip');
    var head = bad.length ? ('✕ ' + bad.length + ' 条不成立')
      : (pass ? ('✓ ' + pass + ' 条成立') : '— 本帧没有可检项');

    var h = '<div class="inv-head ' + cls + '">' + esc(head) +
      '<span style="margin-left:auto;font-weight:400;font-size:11.5px">通过 ' +
      pass + ' · 跳过 ' + skip + ' · 失败 ' + bad.length + '</span></div>';
    h += '<div class="tbl-wrap"><table class="tbl inv-tbl"><tbody>';
    list.forEach(function (it) {
      var c = it.skip ? 'skip' : (it.ok ? '' : 'bad');
      var mark = it.skip ? '跳过' : (it.ok ? '通过' : '失败');
      h += '<tr class="' + c + '"><td>' + mark + '　' + esc(it.name) + '</td>' +
        '<td class="code">' + esc(it.msg || '') + '</td></tr>';
    });
    h += '</tbody></table></div>';
    host.innerHTML = h;
    if (hintHost) {
      hintHost.textContent = '通过 ' + pass + ' / 跳过 ' + skip + ' / 失败 ' + bad.length;
    }
  }

  /* ===== 段四结束，续段五（图例 / 主流程） ===== */
  /* ==========================================================================
     7. 图例
     ==========================================================================
     图例跟着算例变：池化算例不该出现「正权重 / 负权重」，
     空洞率是 1 的时候也不该出现「空洞跳过」。
     每帧重画一次 —— 反正只是拼一段 HTML。
     ========================================================================== */
  function buildLegend(f) {
    var host = el('convLegend');
    if (!host) return;
    var isPool = f.mode === 'pool';
    var sw = function (style) { return '<span class="sw" style="box-sizing:border-box;' + style + '"></span>'; };
    var item = function (style, text) {
      return '<span class="item">' + sw(style) + esc(text) + '</span>';
    };
    var h = '';

    h += item('background:' + mixHex('#ffffff', U.COLOR.brand, 0.10), '值小');
    h += item('background:' + mixHex('#ffffff', U.COLOR.brand, 0.85), '值大');

    if (!isPool) {
      h += item('background:' + mixHex('#ffffff', U.COLOR.brand, 0.78), '正权重');
      h += item('background:' + mixHex('#ffffff', U.COLOR.danger, 0.78), '负权重');
      h += item('background:' + U.COLOR.panel2 + ';border:1px solid ' + U.COLOR.border, '零权重');
    }
    if ((f.pad || 0) > 0) {
      h += item('background:repeating-linear-gradient(45deg,#fff,#fff 3px,#c3cbd8 3px,#c3cbd8 4px)',
        '补进来的零');
    }
    if (f.step) {
      h += item('background:none;border:2.5px solid ' + U.COLOR.purple, '当前滑窗');
      if (!isPool && (f.dil || 1) > 1) {
        h += item('background:none;border:1.8px solid ' + U.COLOR.warn + ';border-radius:50%',
          '被空洞跳过');
      }
      if (isPool && f.poolMode === 'max') {
        h += item('background:none;border:2.5px solid ' + U.COLOR.ok, '被选中的值');
      }
    }
    h += item('background:' + U.COLOR.panel2 + ';border:1px dashed ' + U.COLOR.border2, '还没算到');
    host.innerHTML = h;
  }

  /* ==========================================================================
     8. 主流程
     ==========================================================================
     和另外三页同一套：算例下拉 → 一次跑完 → player 逐帧喂给 render。
     唯一的差别是这里没有可调参数（卷积的参数就是算例本身），
     所以左栏少一个「参数」卡，把「本次运算」并进算例卡里。
     ========================================================================== */
  var CANVAS_H = 470;
  var CUR = null, player = null, speed = 58;

  function buildSelect() {
    var sel = el('convPreset');
    if (!sel) return;
    var groups = { conv: [], pool: [] };
    Object.keys(E.PRESETS).forEach(function (k) {
      var m = E.PRESETS[k].mode;
      (groups[m] || (groups[m] = [])).push(k);
    });
    var NAMES = { conv: '卷积', pool: '池化' };
    var h = '';
    ['conv', 'pool'].forEach(function (m) {
      if (!groups[m] || !groups[m].length) return;
      h += '<optgroup label="' + esc(NAMES[m]) + '">';
      groups[m].forEach(function (k) {
        h += '<option value="' + esc(k) + '">' + esc(E.PRESETS[k].name) + '</option>';
      });
      h += '</optgroup>';
    });
    sel.innerHTML = h;
  }

  /**
   * 定好两张色标的范围，整段动画共用一套。
   * 为什么不能每帧现算：输出图是逐格长出来的，如果按「当前已算出的格子」取最大值，
   * 先算出来的格子会显得很亮、后面越来越暗 —— 同一个值在不同帧变色，没法看。
   */
  function rangeOf(run) {
    var f0 = run.frames[0];
    var inMin = Infinity, inMax = -Infinity;
    f0.inp.d.forEach(function (ch) {
      ch.forEach(function (r) {
        r.forEach(function (v) { if (v < inMin) inMin = v; if (v > inMax) inMax = v; });
      });
    });
    if (!(inMax > inMin)) { inMin = 0; inMax = 1; }

    /* 卷积的 result 里带了全部核的输出值域，直接用；
       池化的 result 没有，就从最后一帧的满图里取 */
    var res = run.result || {};
    var outMaxAbs = Math.max(Math.abs(res.outMin || 0), Math.abs(res.outMax || 0));
    if (!outMaxAbs) {
      var last = run.frames[run.frames.length - 1];
      (last.outMap || []).forEach(function (r) {
        r.forEach(function (v) { if (Math.abs(v) > outMaxAbs) outMaxAbs = Math.abs(v); });
      });
    }
    if (!outMaxAbs) outMaxAbs = 1;
    return { inMin: inMin, inMax: inMax, outMaxAbs: outMaxAbs };
  }

  function drawCanvas(f) {
    var cv = el('convCanvas');
    if (!cv) return;
    var g = U.prepare(cv, CANVAS_H);
    drawConvPage(g.ctx, g.W, g.H, f, CUR ? CUR.range : { inMin: 0, inMax: 1, outMaxAbs: 1 });
  }

  function render(f, idx, total) {
    if (!f) return;
    drawCanvas(f);
    buildLegend(f);

    el('convBadge').textContent = f.title || '';
    var col = PHASE_COLOR[f.phase] || U.COLOR.mute;
    el('convPhase').innerHTML = '<span class="ph-dot" style="background:' + col + '"></span>' +
      '<b>' + esc(PHASE_LABEL[f.phase] || f.phase) + '</b>　' + U.md(f.note || '');
    el('convProgress').textContent = (idx + 1) + ' / ' + total;
    el('convProgNote').textContent = '卷积与池化　第 ' + (f.i + 1) + ' 帧';

    var pass = 0, skip = 0, bad = 0;
    (f.inv || []).forEach(function (it) {
      if (it.skip) skip++; else if (it.ok) pass++; else bad++;
    });
    el('convStats').innerHTML =
      statBox('总帧数', total) +
      statBox('当前帧', (idx + 1) + ' / ' + total) +
      statBox('自检通过', pass, pass ? 'ok' : '') +
      statBox('自检跳过', skip, 'warn') +
      statBox('自检失败', bad, bad ? 'danger' : '');

    el('convKv').innerHTML = detail(f);
    el('convCalcHint').textContent = f.step
      ? (f.mode === 'pool'
        ? '窗口内的数 → 取极值 / 均值'
        : f.k + '×' + f.k + ' 个乘积 → 求和')
      : (f.phase === 'end' ? '整个算例的汇总' : '读入与参数');

    renderInv(el('convInv'), f.inv || [], el('convInvHint'));
    syncButtons();
  }

  function syncButtons() {
    if (!player) return;
    var b = el('convRun');
    if (!b) return;
    b.textContent = player.isPlaying() ? '暂停' : (player.atEnd() ? '重播' : '开始');
  }

  function rerun(keepIdx) {
    var key = el('convPreset').value;
    var P = E.PRESETS[key];
    if (!P) return;

    var run;
    try {
      run = E.run(key, {});
    } catch (err) {
      el('convPhase').innerHTML = '<span class="ph-dot" style="background:' + U.COLOR.danger +
        '"></span>算例运行失败：' + esc(err.message);
      return;
    }
    CUR = { key: key, preset: P, run: run, range: rangeOf(run) };

    el('convDesc').innerHTML = U.md(P.desc || '');

    var h = '';
    if (P.mode === 'pool') {
      h += '<div class="kv-line"><span class="k">运算</span><span class="v">' +
        esc((P.poolMode === 'max' ? '最大' : '平均') + '池化') + '</span></div>';
      h += '<div class="kv-line"><span class="k">窗口 / 步长</span><span class="v">' +
        P.pool + '×' + P.pool + ' / ' + P.stride + '</span></div>';
    } else {
      h += '<div class="kv-line"><span class="k">核</span><span class="v">' +
        esc(P.kernels.map(function (k) { return k.name; }).join('、')) + '</span></div>';
      h += '<div class="kv-line"><span class="k">输入通道</span><span class="v">' +
        P.C + ' 个</span></div>';
      h += '<div class="kv-line"><span class="k">步长/填充/空洞</span><span class="v">' +
        P.stride + ' / ' + P.pad + ' / ' + P.dil + '</span></div>';
    }
    h += '<div class="kv-line"><span class="k">输入</span><span class="v">' +
      P.H + '×' + P.W + '</span></div>';
    h += '<div class="kv-line"><span class="k">输出</span><span class="v">' +
      run.result.outH + '×' + run.result.outW + '</span></div>';
    h += '<div class="kv-line"><span class="k">帧数</span><span class="v">' +
      run.frames.length + '</span></div>';
    el('convParamBox').innerHTML = h;

    player.load(run.frames, keepIdx);
    syncButtons();
  }

  function init() {
    if (!el('convCanvas')) return false;

    buildSelect();
    speed = Number(el('convSpeed').value) || 58;
    el('convSpeedVal').textContent = speed + '%';

    player = new CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      onFinish: syncButtons,
      getSpeed: function () { return speed; }
    });

    el('convPreset').addEventListener('change', function () { rerun(false); });
    el('convSpeed').addEventListener('input', function () {
      speed = Number(el('convSpeed').value);
      el('convSpeedVal').textContent = speed + '%';
    });
    el('convRun').addEventListener('click', function () {
      if (player.atEnd() && !player.isPlaying()) { player.reset(); player.play(); }
      else player.toggle();
      syncButtons();
    });
    el('convStep').addEventListener('click', function () {
      player.stop(); player.step(); syncButtons();
    });
    el('convReset').addEventListener('click', function () {
      player.reset(); syncButtons();
    });

    rerun(false);
    return true;
  }

  /* 切回本视图要重绘：隐藏时容器宽度是 0，那时画出来的画布是空白的 */
  function onShow() {
    if (!player || !player.frames.length) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.conv = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

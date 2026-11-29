/**
 * ============================================================================
 * 引擎③：卷积与池化
 * ============================================================================
 * 卷积这个词很容易吓到人，但它的运算本体只有一句话：
 *   **拿一个小窗口在图上滑，每滑到一个位置，就把窗口里的数和核里的数
 *     逐位相乘、再全部加起来，得到输出的一个点。**
 * 没有别的东西了。所谓「特征提取」「边缘检测」「模糊」，全都是这句话
 * 配上不同的核。
 *
 * 这一块要把六个容易含混的点钉死：
 *   ① 输出尺寸到底怎么算 —— `floor((H + 2p − k') / s) + 1`，
 *      其中 k' 是**空洞之后**的有效核尺寸 k' = (k−1)·d + 1。
 *      少算一个 1、或者忘了 dilation 会把 k 撑大，是这里最常见的错。
 *   ② 「相关」和「卷积」的区别 —— 深度学习里的「卷积」其实是互相关
 *      （不翻转核）。真正的数学卷积要把核旋转 180°。因为核是学出来的，
 *      翻不翻只是记号问题，但这件事得说明白。
 *   ③ 逐元素乘积的和，必须等于按朴素四重循环单独算出来的结果。
 *   ④ 池化不是卷积：它不开窗求和，而是取窗口里的极值或平均。
 *   ⑤ 多通道：每个通道各自卷完再相加；多核：每个核各自产出一张图。
 *   ⑥ 感受野：输出上一个点，究竟"看到"了输入的哪一片。
 *
 * 帧的相位依次为：
 *   input   输入图与核
 *   slide   滑窗逐位置（每个输出位置一帧）
 *   pool    池化逐位置
 *   end     结论
 * ============================================================================
 */
(function (root) {
  'use strict';

  /* ==========================================================================
     0. 基础工具
     ========================================================================== */

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  function fmt(v, d) {
    if (v === null || v === undefined) return '—';
    if (typeof v !== 'number') return String(v);
    if (isNaN(v)) return 'NaN';
    if (!isFinite(v)) return v > 0 ? '+∞' : '−∞';
    var a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-4)) return v.toExponential(1);
    return String(Number(v.toFixed(d === undefined ? 3 : d)));
  }

  /** 造一个 C×H×W 的三维数组，全填 fill */
  function zeros(C, H, W, fill) {
    var out = [];
    for (var c = 0; c < C; c++) {
      var m = [];
      for (var h = 0; h < H; h++) {
        var row = new Array(W);
        for (var w = 0; w < W; w++) row[w] = fill === undefined ? 0 : fill;
        m.push(row);
      }
      out.push(m);
    }
    return out;
  }

  /** 把「按行写的字符串」变成二维矩阵，纯为了在算例里写起来整齐 */
  function M(str) {
    return str.trim().split('\n').map(function (line) {
      return line.trim().split(/\s+/).map(Number);
    });
  }

  /* ==========================================================================
     1. 尺寸公式
     ==========================================================================
     这是卷积里最容易记错、也最该背下来的一条：

        有效核尺寸  k' = (k − 1) · d + 1        ← d 是空洞率，d=1 时 k' = k
        输出边长    o  = floor((H + 2p − k') / s) + 1

     两个常见的错：忘了 +1（得到的是「窗口能滑几步」，不是「有几个位置」）；
     以及忘了 dilation 会把核撑大（d=2 的 3×3 核实际跨 5 个像素）。
     step = floor((H + 2p − k') / s) 就是「能滑几步」，
     而位置数是「步数 + 1」，因为起点本身算一个位置。
     ========================================================================== */
  function outSize(inSize, k, stride, pad, dil) {
    var eff = (k - 1) * (dil || 1) + 1;
    var usable = inSize + 2 * (pad || 0) - eff;
    if (usable < 0) return 0;
    return Math.floor(usable / (stride || 1)) + 1;
  }

  /**
   * 反向问题：要让输出保持「same」（输出边长 = ceil(输入边长 / 步长)），
   * 两边各需要补多少？
   *   总补零数 total = (out − 1)·s + k′ − H
   * total 是**两边加起来**的数，单边要除以 2；除不尽时左右差一
   * （这里让左边少、右边多，和大多数框架的处理一致）。
   * 早先这里直接把 total 当单边返回，于是 7 输入 / 3 核算出「每边补 2」——
   * 补完之后输出变成 9，不是 7。这类「差一」是卷积里最经典的坑。
   */
  function samePad(inSize, k, stride, dil) {
    var eff = (k - 1) * (dil || 1) + 1;
    var s = stride || 1;
    var out = Math.ceil(inSize / s);
    var total = Math.max(0, (out - 1) * s + eff - inSize);
    var left = Math.floor(total / 2);
    return { total: total, left: left, right: total - left };
  }

  /* ==========================================================================
     2. 卷积本体
     ==========================================================================
     统一的数据形状：
       input    { C, H, W, d }             d[c][h][w]
       kernels  [ { name, d } ]            kernel.d[ci][kh][kw]
       输出     每输入通道 × 每核 → 一张特征图；通道上**先各自卷、再相加**
                （这一条是多通道卷积最关键的一句：不是拼起来，是加和）

     逐步记录：每一步都留下「窗口值、核值、逐元素乘积、和」，
     页面就是照着这些记录逐帧画的。记录里同时带上「朴素四重循环算出的
     独立结果」，好让自检能拿两条完全不同的路径对账。
     ========================================================================== */
  function conv2d(inp, kernels, opts) {
    opts = opts || {};
    var stride = opts.stride || 1;
    var pad = opts.pad === undefined ? 0 : opts.pad;
    var dil = opts.dil || 1;

    var C = inp.C, H = inp.H, W = inp.W;
    var kH = kernels[0].d[0].length;
    var kW = kernels[0].d[0][0].length;
    var effH = (kH - 1) * dil + 1;
    var effW = (kW - 1) * dil + 1;
    var oH = outSize(H, kH, stride, pad, dil);
    var oW = outSize(W, kW, stride, pad, dil);

    /* padding 之后的输入（补零）。画面上要把这一圈零也显示出来，
       否则「输出怎么会和输入一样大」这件事说不清。 */
    var pH = H + 2 * pad, pW = W + 2 * pad;
    function at(c, h, w) {
      var hh = h - pad, ww = w - pad;
      if (hh < 0 || hh >= H || ww < 0 || ww >= W) return 0;
      return inp.d[c][hh][ww];
    }

    var steps = [];
    var outs = [];

    for (var ki = 0; ki < kernels.length; ki++) {
      var ker = kernels[ki].d;
      var outMap = zeros(1, oH, oW, 0)[0];

      for (var oi = 0; oi < oH; oi++) {
        for (var oj = 0; oj < oW; oj++) {
          /* 逐通道收集窗口与乘积 */
          var chan = [];
          var total = 0;
          for (var ci = 0; ci < C; ci++) {
            var win = [], kerV = [], prod = [], subSum = 0;
            for (var kh = 0; kh < kH; kh++) {
              var wr = [], kr = [], pr = [];
              for (var kw = 0; kw < kW; kw++) {
                var ih = oi * stride - pad + kh * dil;
                var iw = oj * stride - pad + kw * dil;
                var v = at(ci, ih + pad, iw + pad);
                var kv = ker[ci][kh][kw];
                wr.push(v); kr.push(kv); pr.push(v * kv);
                subSum += v * kv;
              }
              win.push(wr); kerV.push(kr); prod.push(pr);
            }
            chan.push({ c: ci, win: win, ker: kerV, prod: prod, sum: subSum });
            total += subSum;
          }
          outMap[oi][oj] = total;

          /* 朴素独立复算：直接把窗口和核按四重循环加一遍。
             这一条不追求效率，只求「换一种写法」，
             好和上面的累加结果对账。 */
          var naive = 0;
          for (var nc = 0; nc < C; nc++) {
            for (var nh = 0; nh < kH; nh++) {
              for (var nw = 0; nw < kW; nw++) {
                var yy = oi * stride - pad + nh * dil;
                var xx = oj * stride - pad + nw * dil;
                var vv = (yy < 0 || yy >= H || xx < 0 || xx >= W) ? 0 : inp.d[nc][yy][xx];
                naive += vv * ker[nc][nh][nw];
              }
            }
          }

          steps.push({
            kernel: ki, kernelName: kernels[ki].name,
            oi: oi, oj: oj,
            index: oi * oW + oj + 1, total: oH * oW,
            top: oi * stride - pad, left: oj * stride - pad,
            chan: chan, sum: total, naive: naive,
            outMap: clone(outMap)
          });
        }
      }
      outs.push({ name: kernels[ki].name, H: oH, W: oW, d: outMap });
    }

    return {
      stride: stride, pad: pad, dil: dil,
      kH: kH, kW: kW, effH: effH, effW: effW,
      oH: oH, oW: oW, pH: pH, pW: pW,
      steps: steps, outs: outs,
      padded: (function () {
        var p = zeros(C, pH, pW, 0);
        for (var c = 0; c < C; c++) {
          for (var h = 0; h < H; h++) {
            for (var w = 0; w < W; w++) p[c][h + pad][w + pad] = inp.d[c][h][w];
          }
        }
        return p;
      })()
    };
  }

  /* ==========================================================================
     3. 池化
     ==========================================================================
     池化和卷积经常被摆在一起讲，但它们的思路正相反：
       卷积  开一个窗口，和核逐位相乘再求和 —— **窗口里有参数**；
       池化  开一个窗口，直接取最大值或平均值   —— **窗口里没有参数**。
     池化没有可学的东西，它只负责「把图缩小」。
     ========================================================================== */
  function pool2d(inp, k, stride, mode) {
    var H = inp.H, W = inp.W;
    var s = stride || k;
    var oH = outSize(H, k, s, 0, 1);
    var oW = outSize(W, k, s, 0, 1);
    var outMap = zeros(1, oH, oW, 0)[0];
    var steps = [];

    for (var oi = 0; oi < oH; oi++) {
      for (var oj = 0; oj < oW; oj++) {
        var win = [], flat = [];
        for (var kh = 0; kh < k; kh++) {
          var row = [];
          for (var kw = 0; kw < k; kw++) {
            var ih = oi * s + kh, iw = oj * s + kw;
            var v = (ih < H && iw < W) ? inp.d[0][ih][iw] : 0;
            row.push(v);
            flat.push(v);
          }
          win.push(row);
        }
        var val;
        if (mode === 'max') {
          val = Math.max.apply(null, flat);
        } else {
          val = flat.reduce(function (a, b) { return a + b; }, 0) / flat.length;
        }
        outMap[oi][oj] = val;

        steps.push({
          oi: oi, oj: oj,
          index: oi * oW + oj + 1, total: oH * oW,
          top: oi * s, left: oj * s,
          win: win, flat: flat, val: val,
          /* 独立复算：最大值直接扫一遍，平均直接加一遍 —— 不调 Math.max/数组方法 */
          naive: (function () {
            var best = -Infinity, sum = 0;
            for (var z = 0; z < flat.length; z++) {
              if (flat[z] > best) best = flat[z];
              sum += flat[z];
            }
            return mode === 'max' ? best : sum / flat.length;
          })(),
          outMap: clone(outMap)
        });
      }
    }

    return { k: k, s: s, oH: oH, oW: oW, steps: steps, d: outMap, mode: mode };
  }

  /* ==========================================================================
     4. 感受野
     ==========================================================================
     「输出上的一个点看到了输入的哪一片」—— 这是理解深网络的第一把钥匙。
     逐层往回推的公式：
        r_out = r_in + (k − 1) · jump_in        感受野边长
        jump_out = jump_in · stride             相邻输出点之间跨多少输入
     两个量都要往回带，少了 jump 就会把「点与点之间隔多远」算错。
     这里从最后一层往回滚，用来在画面上标出「这一个输出点牵动了输入的一片」。
     ========================================================================== */
  function receptiveField(layers) {
    /* layers 形如 [{k, s}, ...]，从输入往输出排 */
    var r = 1, jump = 1;
    var track = [];
    for (var i = 0; i < layers.length; i++) {
      r = r + (layers[i].k - 1) * jump;
      jump = jump * (layers[i].s || 1);
      track.push({ layer: i + 1, k: layers[i].k, s: layers[i].s || 1, rf: r, jump: jump });
    }
    return { rf: r, jump: jump, track: track };
  }

  /* ==========================================================================
     5. 归一化（画热力图用）
     ==========================================================================
     把矩阵线性映射到 0~1，供页面着色。
     注意 min === max 时要直接返回全 0.5，否则会除出 NaN —— 一片纯色的
     输入（比如 padding 那一圈零）正好会踩到这种情况。
     ========================================================================== */
  function normalize(mat) {
    var mn = Infinity, mx = -Infinity;
    mat.forEach(function (row) {
      row.forEach(function (v) {
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      });
    });
    if (!(mx > mn)) return { min: mn, max: mx, flat: true, get: function () { return 0.5; } };
    return {
      min: mn, max: mx, flat: false,
      get: function (v) { return (v - mn) / (mx - mn); }
    };
  }

  /* ====== 段一结束，续段二（checkFrame / PRESETS / run / 导出） ====== */

  /* ==========================================================================
     6. 逐帧自检
     ==========================================================================
     卷积这块的判据有一个天然优势：**朴素算法几乎不需要动脑子**。
     四重循环老老实实按定义加一遍，谁都写得对。所以「用它去核对
     一个写得很快的累加实现」是一条真正独立的路径。
     唯一要小心的是别把朴素版也写成同一套索引 —— 那就成了自己验自己。
     ========================================================================== */
  function checkFrame(f, ctx) {
    var rows = [];
    function add(name, ok, msg, skip) {
      rows.push({ name: name, ok: !!ok, msg: msg || '', skip: !!skip });
    }

    var H = f.H, W = f.W, k = f.k, s = f.stride, pad = f.pad, dil = f.dil || 1;

    /* ---- ① 输出尺寸公式 ---- */
    if (f.mode === 'pool') {
      var wantP = Math.floor((H - k) / s) + 1;
      add('池化输出边长 = floor((H − k) / s) + 1', f.oH === wantP,
        '输入 ' + H + '、窗口 ' + k + '、步长 ' + s + ' → ' +
        'floor((' + H + ' − ' + k + ') / ' + s + ') + 1 = ' + wantP +
        '，实际输出 ' + f.oH + '×' + f.oW);
      add('有效核尺寸（池化没有空洞这一步）', true,
        '池化不做空洞扩张，窗口边长就是 ' + k, true);
    } else {
      var eff = (k - 1) * dil + 1;
      add('有效核尺寸 k′ = (k − 1)·d + 1', f.effH === eff && f.effW === eff,
        '(' + k + ' − 1) × ' + dil + ' + 1 = ' + eff + '，实际 ' + f.effH + '×' + f.effW);
      var want = Math.floor((H + 2 * pad - eff) / s) + 1;
      add('输出边长 = floor((H + 2p − k′) / s) + 1', f.oH === want,
        'floor((' + H + ' + 2×' + pad + ' − ' + eff + ') / ' + s + ') + 1 = ' +
        want + '，实际输出 ' + f.oH + '×' + f.oW);
      add('padding 之后输入边长 = H + 2p', f.pH === H + 2 * pad,
        H + ' + 2×' + pad + ' = ' + f.pH);
    }

    /* ---- ② 通道数与核的匹配 ---- */
    var C = f.inp.C;
    if (f.mode === 'pool') {
      add('每个核的通道数 = 输入通道数', false, '池化窗口里没有核，谈不上通道匹配', true);
    } else {
      var allMatch = f.kernels.every(function (kk) { return kk.d.length === C; });
      add('每个核的通道数 = 输入通道数', allMatch,
        '输入 ' + C + ' 个通道，' + f.kernels.length + ' 个核，每个核 ' +
        f.kernels[0].d.length + ' 个通道');
    }

    /* ---- ③ 逐步核对 ---- */
    var st = f.step;
    if (st) {
      if (f.mode === 'pool') {
        /* 池化：取极值 / 平均 —— 帧里的值必须等于朴素扫一遍的结果 */
        add(f.poolMode === 'max' ? '池化值 = 窗口内最大值' : '池化值 = 窗口内平均值',
          Math.abs(st.val - st.naive) < 1e-12,
          '窗口 ' + st.win.length + '×' + st.win[0].length + '，' +
          (f.poolMode === 'max'
            ? '最大 ' + fmt(st.naive, 6)
            : '合计 ' + fmt(st.naive * st.flat.length, 6) + ' ÷ ' + st.flat.length +
              ' = ' + fmt(st.naive, 6)) +
          '，帧里的输出 ' + fmt(st.val, 6));

        var inRangeP = st.top >= 0 && st.left >= 0 &&
          st.top + st.win.length <= H && st.left + st.win[0].length <= W;
        add('窗口完整落在输入范围内', inRangeP,
          '窗口左上角 (' + st.top + ', ' + st.left + ')，右下角 (' +
          (st.top + st.win.length - 1) + ', ' + (st.left + st.win[0].length - 1) +
          ')，输入 ' + H + '×' + W);
      } else {
        /* 卷积：逐元素乘积必须对得上，然后总和必须等于朴素复算 */
        var prodBad = 0, prodMsg = '';
        st.chan.forEach(function (ch) {
          for (var a = 0; a < ch.win.length; a++) {
            for (var b = 0; b < ch.win[a].length; b++) {
              var want2 = ch.win[a][b] * ch.ker[a][b];
              if (Math.abs(want2 - ch.prod[a][b]) > 1e-12) {
                prodBad++;
                if (!prodMsg) {
                  prodMsg = '通道 ' + ch.c + ' 第 (' + a + ',' + b + ') 位：' +
                    fmt(ch.win[a][b], 4) + ' × ' + fmt(ch.ker[a][b], 4) + ' = ' +
                    fmt(want2, 6) + '，帧里记的是 ' + fmt(ch.prod[a][b], 6);
                }
              }
            }
          }
        });
        add('逐元素乘积 = 窗口值 × 核值', prodBad === 0,
          prodBad ? prodMsg : '核对 ' + (st.chan.length * st.chan[0].win.length * st.chan[0].win[0].length) + ' 个乘积，全部一致');

        var chanSum = 0;
        st.chan.forEach(function (ch) { chanSum += ch.sum; });
        add('输出值 = 各通道的乘积之和再相加', Math.abs(chanSum - st.sum) < 1e-12,
          C === 1
            ? '单通道，和就是 ' + fmt(chanSum, 6)
            : st.chan.map(function (ch) { return '通道' + ch.c + ' ' + fmt(ch.sum, 6); }).join('　+　') +
              ' = ' + fmt(chanSum, 6) + '，帧里记的是 ' + fmt(st.sum, 6));

        add('与朴素四重循环算出的结果一致', Math.abs(st.sum - st.naive) < 1e-12,
          '按定义逐位相乘累加得到 ' + fmt(st.naive, 8) + '，' +
          '帧里的值 ' + fmt(st.sum, 8) + '，差 ' +
          Math.abs(st.sum - st.naive).toExponential(1));

        /* 窗口越界是 padding 的必经之路，但它必须只落在补零区 */
        var over = st.top < -pad || st.left < -pad ||
          st.top + f.effH > H + pad || st.left + f.effW > W + pad;
        add('滑窗没有滑出「补零后」的范围', !over,
          '窗口跨输入的第 ' + st.top + '~' + (st.top + f.effH - 1) + ' 行，' +
          'padding = ' + pad + '，补零后有效范围是 ' + (-pad) + '~' + (H + pad - 1));
      }

      add('这是第几个输出位置', st.index >= 1 && st.index <= st.total,
        '第 ' + st.index + ' / ' + st.total + ' 个（输出图上第 ' +
        st.oi + ' 行第 ' + st.oj + ' 列）');
    }

    /* ---- ④ 输出图的尺寸 ---- */
    if (f.outMap) {
      add('输出图的行列数与算出的尺寸一致',
        f.outMap.length === f.oH && f.outMap[0].length === f.oW,
        '输出图 ' + f.outMap.length + '×' + f.outMap[0].length +
        '，公式给出 ' + f.oH + '×' + f.oW);
    }

    return rows;
  }

  /* ==========================================================================
     7. 算例
     ==========================================================================
     输入统一用一张 7×7 的「同心方块」灰度图：外圈 2、中圈 8、内芯 1。
     选它是因为它同时含有三种结构：**竖直边、水平边、角点**。
     不同的核在这三种结构上的反应差别很大，一眼就能看出这个核「在找什么」。
     ========================================================================== */
  var IMG = M(
    '2 2 2 2 2 2 2\n' +
    '2 8 8 8 8 8 2\n' +
    '2 8 1 1 1 8 2\n' +
    '2 8 1 1 1 8 2\n' +
    '2 8 1 1 1 8 2\n' +
    '2 8 8 8 8 8 2\n' +
    '2 2 2 2 2 2 2'
  );

  /* 第二个通道：一条对角线条纹，用来看多通道是怎么相加的 */
  var IMG2 = M(
    '0 9 0 0 0 0 0\n' +
    '0 0 9 0 0 0 0\n' +
    '0 0 0 9 0 0 0\n' +
    '0 0 0 0 9 0 0\n' +
    '0 0 0 0 0 9 0\n' +
    '0 0 0 0 0 0 9\n' +
    '0 0 0 0 0 0 0'
  );

  function K(name, str) {
    return { name: name, d: [M(str)] };
  }

  var K_BLUR = K('均值模糊', '1 1 1\n1 1 1\n1 1 1');
  var K_LAP = K('拉普拉斯', '0 1 0\n1 -4 1\n0 1 0');
  var K_SOBELX = K('Sobel 横轴', '-1 0 1\n-2 0 2\n-1 0 1');
  var K_SOBELY = K('Sobel 纵轴', '-1 -2 -1\n0 0 0\n1 2 1');
  var K_SHARP = K('锐化', '0 -1 0\n-1 5 -1\n0 -1 0');

  var PRESETS = {
    blur3: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_BLUR],
      stride: 1, pad: 0, dil: 1,
      name: '均值模糊 · 卷积的最小例子',
      desc: '核是 9 个 1 组成的。逐位相乘再求和，等于「把窗口里 9 个数加起来」；' +
            '通常还会再除以 9 取平均 —— 这里没除，所以输出整体比输入亮，' +
            '但**图案的形状完全没变**。\n\n' +
            '这就是「模糊」的全部：每个新像素都是它周围一圈旧像素的平均。' +
            '它不关心边缘在哪，对谁都一视同仁。'
    },
    edge: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_LAP],
      stride: 1, pad: 0, dil: 1,
      name: '拉普拉斯 · 只留下「变化」',
      desc: '核的四个正权重压在上下左右、中间是一个 −4。' +
            '如果窗口里 5 个位置的灰度**一样**，正负正好抵消，输出 0；' +
            '只有在灰度**发生变化**的地方 —— 也就是边缘 —— 才会剩下非零值。\n\n' +
            '所以这张输出图里，平坦区域全黑，只有轮廓亮着。' +
            '这就是「边缘检测」的全部原理：**不看绝对值，只看变化**。'
    },
    sobelX: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_SOBELX],
      stride: 1, pad: 0, dil: 1,
      name: 'Sobel 横轴 · 有方向地看',
      desc: '和拉普拉斯不同，这个核**左右不对称**：左边一列全是负的、右边一列全正。' +
            '所以它对「**从左到右**发生的变化」特别敏感，' +
            '而对水平边几乎无感（同一个 kh 行里左右的值一样，正负抵消）。\n\n' +
            '转 90° 就得到 Sobel 纵轴，它对水平边敏感。' +
            '两个核一起用，就能同时拿到两个方向的梯度 —— ' +
            '这正是「一个有方向的核，只能看见一个方向的变化」。'
    },
    sharpen: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_SHARP],
      stride: 1, pad: 0, dil: 1,
      name: '锐化 · 把边缘再放大一点',
      desc: '这个核 = 单位核 + 拉普拉斯核。\n\n' +
            '单位核 `[[0,0,0],[0,1,0],[0,0,0]]` 是「原样输出」，' +
            '加上一个边缘核之后，平坦区域保持原值，' +
            '而边缘处的差值被**再放大一次** —— 视觉上就是变锐了。\n\n' +
            '「在原图上叠一点它的边缘」这个思路，' +
            '和后来图像生成里的「残差」是同一个想法。'
    },
    stride2: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_SOBELX],
      stride: 2, pad: 0, dil: 1,
      name: '步长 2 · 一边卷一边缩小',
      desc: '同一个核，只把步长从 1 改成 2。窗口每次挪两格，' +
            '落到窗口之间的那些输入像素就**完全没被看到**。\n\n' +
            '输出从 5×5 变成 3×3 —— 尺寸公式里除以 s 就是这么来的：' +
            '`floor((7 − 3) / 2) + 1 = 3`。\n\n' +
            '这是最原始的下采样手段。代价也很直白：' +
            '被跳过的那一列/一行里的边缘，可能就再也找不回来了。'
    },
    padSame: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_SOBELX],
      stride: 1, pad: 1, dil: 1,
      name: '填充 1 · 让输出保持原尺寸',
      desc: '在输入四周补一圈 0，输入就从 7×7 变成 9×9，' +
            '于是 `floor((7 + 2 − 3) / 1) + 1 = 7` —— 输出**和输入一样大**。\n\n' +
            '这就是所谓的 same 卷积。它的意义不只是「尺寸好看」：' +
            '没有 padding 时，输入最外圈的像素被窗口覆盖的次数最少' +
            '（角落那格只参与 1 次），而在中心要参与 9 次。' +
            '补零让边缘像素也有机会被公平地处理。\n\n' +
            '代价是补进去的零会在边缘引入一圈「假的暗边」—— ' +
            '看输出图最外圈，数值明显和内侧不一样。'
    },
    dilate: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_SOBELX],
      stride: 1, pad: 0, dil: 2,
      name: '空洞卷积 · 不缩小也能看更大',
      desc: '还是那个 3×3 的核，但取值时**每隔一格才取一个**。' +
            '有效跨度从 3 变成 `(3−1)×2 + 1 = 5`。\n\n' +
            '好处是：感受野变大了一圈，但参数还是 9 个，' +
            '而且**分辨率一点没丢**（不需要先池化再上采样）。\n\n' +
            '看窗口里那些没被取到的位置 —— 它们在这次运算里被完全跳过了。' +
            '扩张率一调大，中间的空洞就跟着变大。'
    },
    poolMax: {
      mode: 'pool', H: 7, W: 7, C: 1, d: [IMG], pool: 2,
      stride: 2, poolMode: 'max',
      name: '最大池化 · 只留最强的那一个',
      desc: '池化和卷积是两回事：**池化窗口里没有参数**。' +
            '它只是把窗口里最大的那个值留下来。\n\n' +
            '7×7 用 2×2 窗口、步长 2 池化 → `floor((7−2)/2) + 1 = 3`，得到 3×3。\n\n' +
            '为什么取最大值而不是平均？因为卷积层输出的「大值」意味着' +
            '某个特征在这里被强烈激活了。最大池化相当于问：' +
            '**「这个特征在这块区域里出现过吗？」** —— ' +
            '出现过就行，具体在哪儿不重要。' +
            '这就带来一点点平移不变性：特征挪动一两格，池化后的输出不变。'
    },
    poolAvg: {
      mode: 'pool', H: 7, W: 7, C: 1, d: [IMG], pool: 2,
      stride: 2, poolMode: 'avg',
      name: '平均池化 · 留下整体的强度',
      desc: '同样大小的窗口，改成取平均。\n\n' +
            '差别在语义上：最大池化问的是「这个特征有没有出现」，' +
            '平均池化问的是「这块区域整体有多强」。\n\n' +
            '对比着看这两张 3×3 的输出：最大值那张更「尖锐」，' +
            '几个角点被特别突出；平均那张更「平缓」，' +
            '因为每个窗口里那些接近 0 的背景值也被一起平均了进去。'
    },
    twoch: {
      mode: 'conv', H: 7, W: 7, C: 2, d: [IMG, IMG2],
      /* 两个输入通道，所以核也必须是两个通道 —— 这是「形状要对得上」最直白的一处 */
      kernels: [{
        name: '双通道拉普拉斯',
        d: [M('0 1 0\n1 -4 1\n0 1 0'), M('0 1 0\n1 -4 1\n0 1 0')]
      }],
      stride: 1, pad: 0, dil: 1,
      name: '两个输入通道 · 各自卷完再相加',
      desc: '输入有两个通道（同心方块 + 对角线条纹），核也有两个通道。\n\n' +
            '**关键在最后那一步**：不是把两个通道的结果拼起来，' +
            '而是**逐个通道各卷一遍、再把结果相加**，得到同一张输出图。\n\n' +
            '为什么这样设计？因为「同一个特征可能以不同形式出现在不同通道里」。' +
            '相加意味着：只要任一通道里出现了这个边缘，输出就有响应。\n\n' +
            '所以一个 3×3 核若有 2 个输入通道，它的参数其实是 3×3×2 = 18 个，' +
            '而不是 9 个。'
    },
    multik: {
      mode: 'conv', H: 7, W: 7, C: 1, d: [IMG], kernels: [K_SOBELX, K_SOBELY],
      stride: 1, pad: 0, dil: 1,
      name: '两个核 · 输出两张特征图',
      desc: '同一个输入，配上两个不同的核，就得到两张不同的输出图 —— ' +
            '这正是卷积层「输出通道数 = 核的个数」的由来。\n\n' +
            '横轴核对竖边响应强，纵轴核对横边响应强。' +
            '把两张图并排看，就能直观理解' +
            '**「每一个输出通道，代表一种被寻找的模式」**。\n\n' +
            '真实网络里，这几十上百个核**不是人手设计的，是学出来的**。' +
            '人设计这些核只能找到边缘、模糊这类低级特征；' +
            '而学习出来的核，最后会组合出眼睛、轮子这些高级结构。'
    }
  };

  /* ==========================================================================
     8. 调度：一次算完，把整个过程摊成一串帧
     ========================================================================== */
  function run(key, opts) {
    opts = opts || {};
    var P = PRESETS[key];
    if (!P) throw new Error('没有这个算例：' + key);

    var stride = (opts.stride === undefined || opts.stride === null) ? P.stride : Number(opts.stride);
    var pad = (opts.pad === undefined || opts.pad === null) ? P.pad : Number(opts.pad);
    var dil = (opts.dil === undefined || opts.dil === null) ? P.dil : Number(opts.dil);

    var inp = { C: P.C, H: P.H, W: P.W, d: P.d };
    var kernels = P.kernels;

    var frames = [];
    var ctx = {};

    function push(f) {
      f.key = key;
      f.mode = P.mode;
      f.H = P.H; f.W = P.W; f.C = P.C;
      f.inp = clone(inp);
      f.kernels = kernels;
      f.stride = stride; f.pad = pad; f.dil = dil;
      f.i = frames.length;
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
      return frames[frames.length - 1];
    }

    if (P.mode === 'pool') {
      var pr = pool2d(inp, P.pool, stride, P.poolMode);

      push({
        phase: 'input',
        title: '第 1 步：输入与池化窗口',
        badge: P.H + '×' + P.W + '　' + P.pool + '×' + P.pool + ' 窗口 · 步长 ' + stride +
          '　→ ' + pr.oH + '×' + pr.oW,
        k: P.pool, poolMode: P.poolMode,
        oH: pr.oH, oW: pr.oW, pH: P.H, pW: P.W,
        outMap: pr.d,
        formula: 'floor((' + P.H + ' − ' + P.pool + ') / ' + stride + ') + 1 = ' + pr.oH,
        note: '池化没有可学的参数 —— 窗口里放的就是「取最大」或「取平均」这一条规则。\n\n' +
          '**最大池化**把窗口里最大的那个值留下来：' +
          '卷积输出里的「大值」代表某个特征在这里被强烈激活，' +
          '所以留下最大值相当于问「这个特征在这块区域出现过吗」。\n\n' +
          '**平均池化**则是问「这块区域整体有多强」。' +
          '两者的取舍，是一个「要极值还是要整体」的选择。\n\n' +
          '尺寸公式和卷积一样，只是窗口里没有核、也没有 padding 这一说。'
      });

      pr.steps.forEach(function (st) {
        push({
          phase: 'pool',
          title: '第 ' + (st.index + 1) + ' 步：窗口滑到第 ' + st.oi + ' 行第 ' + st.oj + ' 列',
          badge: (P.poolMode === 'max' ? '取最大' : '取平均') +
            '(窗口) = ' + fmt(st.val, 6),
          k: P.pool, poolMode: P.poolMode,
          oH: pr.oH, oW: pr.oW, pH: P.H, pW: P.W,
          step: st,
          outMap: st.outMap,
          formula: 'floor((' + P.H + ' − ' + P.pool + ') / ' + stride + ') + 1 = ' + pr.oH,
          note: '窗口左上角在输入的 (' + st.top + ', ' + st.left + ') 位置，' +
            '盖住 ' + P.pool + '×' + P.pool + ' = ' + st.flat.length + ' 个数：' +
            '`[' + st.flat.join(', ') + ']`。\n\n' +
            (P.poolMode === 'max'
              ? '其中最大的是 **' + fmt(st.val, 6) + '** —— 它成为输出的这个点。' +
                '其余 ' + (st.flat.length - 1) + ' 个数**被直接丢掉**，' +
                '它们连梯度都收不到。'
              : '把它们加起来除以 ' + st.flat.length + '，得到 **' + fmt(st.val, 6) + '**。' +
                '和最大池化不同，这里每个数都参与了，' +
                '所以每个位置都能收到一份梯度。')
        });
      });

      push({
        phase: 'end',
        title: '结论：池化的结果',
        badge: P.H + '×' + P.W + ' → ' + pr.oH + '×' + pr.oW + '　缩小了 ' +
          ((1 - pr.oH * pr.oW / (P.H * P.W)) * 100).toFixed(0) + '%',
        k: P.pool, poolMode: P.poolMode,
        oH: pr.oH, oW: pr.oW, pH: P.H, pW: P.W,
        outMap: pr.d,
        formula: 'floor((' + P.H + ' − ' + P.pool + ') / ' + stride + ') + 1 = ' + pr.oH,
        note: '从 ' + P.H + '×' + P.W + ' 变成 ' + pr.oH + '×' + pr.oW + '：' +
          '像素数从 ' + (P.H * P.W) + ' 降到 ' + (pr.oH * pr.oW) + '，' +
          '少了 ' + ((1 - pr.oH * pr.oW / (P.H * P.W)) * 100).toFixed(0) + '%。\n\n' +
          '池化在整个网络里的作用是**降维 + 给一点平移容忍**：\n' +
          '后面的层要处理的数据量小了一个量级；同时因为取的是窗口内的代表值，' +
          '特征在窗口内挪一两格，输出几乎不变。\n\n' +
          '不过近些年的网络越来越多地用「步长卷积」代替池化 —— ' +
          '反正下采样这件事，卷着卷着就顺便做了，' +
          '还省掉一次「取最大」这个不可导的操作（严格说最大池化的梯度' +
          '只回传给最大值那一个位置）。'
      });

      return {
        frames: frames,
        result: {
          key: key, mode: 'pool', k: P.pool, stride: stride,
          inH: P.H, inW: P.W, outH: pr.oH, outW: pr.oW,
          mode2: P.poolMode,
          frameCount: frames.length
        }
      };
    }

    /* ---------- 卷积 ---------- */
    var res = conv2d(inp, kernels, { stride: stride, pad: pad, dil: dil });
    var formula = 'floor((' + P.H + ' + 2×' + pad + ' − ' + res.effH + ') / ' +
      stride + ') + 1 = ' + res.oH;

    push({
      phase: 'input',
      title: '第 1 步：输入图与卷积核',
      badge: P.C + ' 通道　' + P.H + '×' + P.W + '　核 ' + res.kH + '×' + res.kW +
        (dil > 1 ? '（空洞 ' + dil + '，实际跨 ' + res.effH + '）' : '') +
        '　→ ' + res.oH + '×' + res.oW,
      k: res.kH, oH: res.oH, oW: res.oW, pH: res.pH, pW: res.pW,
      effH: res.effH, effW: res.effW,
      padded: res.padded,
      outMap: res.steps.length ? res.steps[res.steps.length - 1].outMap : null,
      emptyMap: zeros(1, res.oH, res.oW, 0)[0],
      formula: formula,
      note: '卷积的运算本体只有一句话：**拿一个小窗口在图上滑，' +
        '每滑到一个位置，就把窗口里的数和核里的数逐位相乘、再全部加起来。**\n\n' +
        '这张输入图是 7×7 的「同心方块」，里面同时有竖直边、水平边和角点。' +
        '不同类型的核在这三种结构上的反应差别很大，' +
        '所以用同一张图能一眼看出每个核「在找什么」。\n\n' +
        '尺寸公式：`' + formula + '`\n\n' +
        '注意**有效核尺寸**：`k′ = (k − 1)·d + 1`。空洞率 d = 1 时它等于 k；' +
        'd = 2 时 3×3 的核实际跨 5 个像素 —— 这一步忘了算，输出尺寸就会错。\n\n' +
        '还有一个常被忽略的细节：深度学习里说的「卷积」其实是**互相关**' +
        '（滑窗时不翻转核）。数学上真正的卷积要把核旋转 180°，' +
        '但对学出来的核来说，翻不翻只是记号问题 —— ' +
        '反正它能学到翻转后的那个样子。'
    });

    res.steps.forEach(function (st) {
      push({
        phase: 'slide',
        title: '第 ' + (st.index + 1) + ' 步：窗口滑到第 ' + st.oi + ' 行第 ' + st.oj + ' 列',
        badge: '输出[' + st.oi + '][' + st.oj + '] = ' + fmt(st.sum, 6) +
          '（第 ' + st.index + ' / ' + st.total + ' 个位置）',
        k: res.kH, oH: res.oH, oW: res.oW, pH: res.pH, pW: res.pW,
        effH: res.effH, effW: res.effW,
        padded: res.padded,
        step: st,
        outMap: st.outMap,
        formula: formula,
        note: stepNote(st, res, P)
      });
    });

    push({
      phase: 'end',
      title: '结论：这个核在找什么',
      badge: P.H + '×' + P.W + ' → ' + res.oH + '×' + res.oW +
        '　共 ' + (res.oH * res.oW) + ' 个输出位置',
      k: res.kH, oH: res.oH, oW: res.oW, pH: res.pH, pW: res.pW,
      effH: res.effH, effW: res.effW,
      /* padded 必须一路带到底：页面在结论帧上也要把「补零后的输入」画出来。
         早先这一帧漏了这个字段，页面画到最后一帧时直接读 undefined[0] 抛错 ——
         而逐帧推演时前面几十帧都正常，只有走到结尾才炸，属于最容易漏掉的那种。 */
      padded: res.padded,
      outMap: res.steps.length ? res.steps[res.steps.length - 1].outMap : null,
      formula: formula,
      note: endNote(key, res, P, kernels)
    });

    return {
      frames: frames,
      result: {
        key: key, mode: 'conv',
        kH: res.kH, kW: res.kW, effH: res.effH, effW: res.effW,
        stride: stride, pad: pad, dil: dil,
        inH: P.H, inW: P.W, inC: P.C,
        outH: res.oH, outW: res.oW, outC: kernels.length,
        kernels: kernels.map(function (x) { return x.name; }),
        frameCount: frames.length,
        outMin: (function () {
          var mn = Infinity;
          res.outs.forEach(function (o) {
            o.d.forEach(function (r) { r.forEach(function (v) { if (v < mn) mn = v; }); });
          });
          return mn;
        })(),
        outMax: (function () {
          var mx = -Infinity;
          res.outs.forEach(function (o) {
            o.d.forEach(function (r) { r.forEach(function (v) { if (v > mx) mx = v; }); });
          });
          return mx;
        })()
      }
    };
  }

  /* ==========================================================================
     9. 帧文案
     ========================================================================== */
  function stepNote(st, res, P) {
    var parts = [];
    parts.push('窗口左上角对在输入的第 ' + st.top + ' 行第 ' + st.left + ' 列。');

    if (st.chan.length === 1) {
      var ch = st.chan[0];
      parts.push('窗口里的值：`' + ch.win.map(function (r) { return r.join(' '); }).join(' / ') + '`');
      parts.push('核里的值：`' + ch.ker.map(function (r) { return r.join(' '); }).join(' / ') + '`');
      parts.push('逐位相乘得到 `' + ch.prod.map(function (r) { return r.join(' '); }).join(' / ') +
        '`，九个数加起来 = **' + fmt(st.sum, 6) + '**。');
    } else {
      st.chan.forEach(function (ch, i) {
        parts.push('**通道 ' + i + '**：窗口 `' +
          ch.win.map(function (r) { return r.join(' '); }).join(' / ') + '`，' +
          '乘积之和 = ' + fmt(ch.sum, 6) + '。');
      });
      parts.push('两个通道的结果**相加**：' +
        st.chan.map(function (ch) { return fmt(ch.sum, 6); }).join(' + ') +
        ' = **' + fmt(st.sum, 6) + '**。注意是相加不是拼接 —— ' +
        '这是多通道卷积最容易记错的一步。');
    }

    if (res.pad > 0) {
      var touched = 0;
      st.chan.forEach(function (ch) {
        ch.win.forEach(function (r) { r.forEach(function (v) { if (v === 0) touched++; }); });
      });
      if (touched) {
        parts.push('窗口里有 ' + touched + ' 个位置落在补零区（值恒为 0），' +
          '它们在求和里贡献 0，但**占了位置** —— 这就是 padding 的作用。');
      }
    }
    return parts.join(' ');
  }

  function endNote(key, res, P, kernels) {
    var oTot = res.oH * res.oW;
    var head = '这个算例一共算了 ' + oTot + ' 个输出位置，输出图 ' +
      res.oH + '×' + res.oW + '。';

    var mn = Infinity, mx = -Infinity, zeroN = 0;
    res.outs[0].d.forEach(function (r) {
      r.forEach(function (v) {
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        if (Math.abs(v) < 1e-9) zeroN++;
      });
    });
    var stat = '输出值域 [' + fmt(mn, 4) + ', ' + fmt(mx, 4) + ']，' +
      '其中 ' + zeroN + ' / ' + oTot + ' 个位置接近 0。';

    if (key === 'edge' || key === 'sobelX') {
      return head + '\n\n' + stat + '\n\n' +
        '那些接近 0 的位置，正是窗口里**灰度没有变化**的地方 —— ' +
        '正负权重互相抵消了。非零的地方就是边缘。\n\n' +
        '所以「边缘检测」不需要任何先验知识：**只要让核的正负权重在平坦处抵消、' +
        '在变化处不抵消，剩下的自然就是边缘**。' +
        '拉普拉斯对各个方向的边缘一视同仁，Sobel 则只认一个方向。\n\n' +
        '真实网络里这些核是学出来的。人只能设计出这类低级核；' +
        '而让网络自己去学，它能一层层组合出更抽象的东西 —— ' +
        '第二层的核看到的已经不再是像素，而是第一层的「边缘」了。';
    }
    if (key === 'padSame') {
      return head + '\n\n' + stat + '\n\n' +
        '这一圈 padding 让输出保持了和输入一样的尺寸，但也带来一个副作用：' +
        '输出最外圈的值普遍偏小。因为那里有一半甚至更多的窗口位置' +
        '落在补进去的零上，求和时被拉低了。\n\n' +
        '这个现象在真实网络里会表现为「边界响应弱」。' +
        '更讲究的做法是**镜像填充**或**复制填充**（用边缘像素往外延），' +
        '而不是补零 —— 这样边缘处就不会凭空多出一圈假的暗边。';
    }
    if (key === 'stride2' || key === 'dilate') {
      return head + '\n\n' + stat + '\n\n' +
        (key === 'stride2'
          ? '步长 2 让输出直接小了一半。它是最原始的下采样：' +
            '省了计算量，但也让窗口之间那些像素完全没被看到。' +
            '如果那里恰好有一条边缘，它就丢了。'
          : '空洞卷积走了另一条路：参数没多、分辨率没丢，' +
            '但感受野被撑大了。它在语义分割这类任务里特别有用 —— ' +
            '那些任务既要看清大范围的上下文，又不能把像素搞糊。') +
        '\n\n两种做法都在回答同一个问题：' +
        '**「怎么在不算太多、又不丢太多信息的前提下，看到更大的范围？」**';
    }
    if (key === 'multik') {
      return head + '\n\n' + stat + '\n\n' +
        '两个核各算了一遍，得到两张 ' + res.oH + '×' + res.oW + ' 的特征图。' +
        '注意它们**共用同一张输入**，只是核不同 —— ' +
        '这就是「输出通道数 = 核的个数」。\n\n' +
        '比对两张图：横轴核对竖直边响应强，纵轴核对水平边响应强，' +
        '把它们放在一起，就能同时抓住两个方向的结构。\n\n' +
        '再往上加核、加层，每一层都在做同一件事：' +
        '**把上一层的输出当作新的「图」，用一组核去找新的模式**。' +
        '这就是卷积网络的整个骨架。';
    }
    if (key === 'twoch') {
      return head + '\n\n' + stat + '\n\n' +
        '输入有两个通道，所以每个位置都要算两遍、再相加。' +
        '这意味着这个 3×3 的核其实有 **18 个参数**（3×3×2），不是一个 3×3 的平面。\n\n' +
        '这一条在真实网络里会被不断地重复：' +
        '如果一个卷积层有 64 个输入通道、128 个输出通道，' +
        '那么它是 **128 个核，每个核是 3×3×64 = 576 个参数** —— ' +
        '光这一层就有七万多个参数，而不是你以为的一千多个。';
    }
    return head + '\n\n' + stat + '\n\n' +
      '核一旦定下来，整个运算就完全确定了 —— ' +
      '没有随机、没有训练、没有任何需要「调」的东西。' +
      '这也正是卷积层容易被误解的地方：\n\n' +
      '**「卷积」是一种结构，不是一个核。**' +
      '结构规定了「怎么算」（滑窗、逐位相乘、求和），' +
      '而核里的那些数字，才是需要学的东西。';
  }

  root.CpConvEngine = {
    run: run,
    checkFrame: checkFrame,
    PRESETS: PRESETS,
    conv2d: conv2d,
    pool2d: pool2d,
    outSize: outSize,
    samePad: samePad,
    receptiveField: receptiveField,
    normalize: normalize,
    zeros: zeros,
    M: M,
    fmt: fmt
  };

})(typeof window !== 'undefined' ? window : this);

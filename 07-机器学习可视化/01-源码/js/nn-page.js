/**
 * ============================================================================
 * 神经网络页：网络结构 + 激活值流动 + 权重强度
 * ============================================================================
 * 一屏里要同时说清三件事，所以用三种视觉通道分开编码，互不干扰：
 *   · 圆的大小/位置  → 是哪个神经元（结构，固定不变）
 *   · 圆的颜色深浅  → 该神经元的激活值（当前样本下的输出，随帧变化）
 *   · 连线的颜色/粗细 → 权重（正蓝负红，越粗绝对值越大）
 * 当前正在处理的那一层会加一圈外框 —— 「前向走到第几层了」靠它体现。
 *
 * 激活值这里**现算**：页面拿帧里的 net 和选中的那个样本，直接调 forward。
 * 这样切换样本时整张图的数值会跟着变，能看出同一个网络对四个 XOR 输入
 * 给出的是完全不同的一套内部状态。帧自带的 layersA 只用于明细面板。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil, L = root.CpLayout, E = root.CpNnEngine;
  if (!U || !E) return;

  function el(id) { return document.getElementById(id); }
  function esc(s) { return U.esc(s); }
  function fmt(v, d) { return E.fmt(v, d === undefined ? 3 : d); }
  function clamp01(v) { return Math.max(0, Math.min(1, v)); }

  function toRGB(hex) {
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function mixHex(h0, h1, t, a) {
    var a0 = toRGB(h0), a1 = toRGB(h1);
    return 'rgba(' +
      Math.round(a0[0] + (a1[0] - a0[0]) * t) + ',' +
      Math.round(a0[1] + (a1[1] - a0[1]) * t) + ',' +
      Math.round(a0[2] + (a1[2] - a0[2]) * t) + ',' + (a === undefined ? 1 : a) + ')';
  }
  function withAlpha(hex, a) { return mixHex(hex, hex, 0, a); }

  /**
   * 把半透明色合成到白底上，再算相对亮度。
   * 为什么必须合成：激活值圆的填充是 rgba(...)，不合成的话算的是「原始色」，
   * 而用户看到的其实是它压在白底上的结果，两者亮度差得很远。
   */
  function lumOverWhite(rgba, bg) {
    var m = /rgba?\(([^)]+)\)/.exec(String(rgba));
    if (!m) return 1;
    var p = m[1].split(',').map(Number);
    var a = p.length > 3 ? p[3] : 1;
    var b = toRGB(bg || '#ffffff');
    function lin(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    var R = p[0] * a + b[0] * (1 - a);
    var G = p[1] * a + b[1] * (1 - a);
    var B = p[2] * a + b[2] * (1 - a);
    return 0.2126 * lin(R) + 0.7152 * lin(G) + 0.0722 * lin(B);
  }

  /**
   * 圆里那个数字该写白字还是黑字？**按对比度比大小**，不是按亮度拍一个阈值。
   * 起因：激活值接近 1 时填充是橙色 #f59e0b，白字压上去对比度只有 2.15 ——
   * 那个数字基本看不清。改成两条路的对比度直接比，谁大用谁，
   * 结果是蓝底用白字（4.28）、橙底用深字（5.98），两边都过线。
   */
  function inkOn(rgba, bg) {
    var L = lumOverWhite(rgba, bg);
    var cWhite = 1.05 / (L + 0.05);
    var cDark = (L + 0.05) / (0.0317 + 0.05);   /* 0.0317 是 #1f2937 的相对亮度 */
    return cWhite >= cDark ? '#ffffff' : U.COLOR.text;
  }

  var LAYER_NAME = function (l, n) {
    if (l === 0) return '输入层';
    if (l === n - 1) return '输出层';
    return '隐藏层 ' + l;
  };

  /** 按层摆放神经元。每层内部上下均分，层与层左右均分 */
  function layoutNet(sizes, W, H, top, bot) {
    top = top === undefined ? 54 : top;
    bot = bot === undefined ? 62 : bot;
    var nL = sizes.length;
    var padX = 86;
    var ih = H - top - bot;
    var pos = [];
    for (var l = 0; l < nL; l++) {
      var x = nL === 1 ? W / 2 : padX + (W - padX * 2) * l / (nL - 1);
      var n = sizes[l];
      var gap = ih / Math.max(1, n);
      var row = [];
      for (var j = 0; j < n; j++) row.push({ x: x, y: top + gap * (j + 0.5) });
      pos.push(row);
    }
    var maxGap = ih / Math.max(1, Math.max.apply(null, sizes));
    return { pos: pos, R: Math.max(11, Math.min(20, maxGap / 2 - 7)) };
  }

  function drawNetPage(ctx, W, H, f, opt) {
    var net = f.net;
    var sizes = f.sizes || net.sizes;
    var nL = sizes.length;

    /* 当前样本的一条前向记录（现算，不依赖帧里那一份） */
    var sx = opt.sampleX || f.X[0];
    var fw = E.forward(net, sx);
    var A = fw.a, Z = fw.z;

    var lay = layoutNet(sizes, W, H, 56, 74);
    var pos = lay.pos, R = lay.R;

    /* ---- 当前处理到第几层：前向从 0 往上数，反向从顶往下数 ---- */
    var hiLayer = -1;
    if (f.phase === 'fwd' && f.upto !== undefined) hiLayer = f.upto;
    if (f.phase === 'bwd' && f.upto !== undefined) hiLayer = f.upto;

    /* ---- 连线：先画线，后画圆，圆才能盖住线头 ---- */
    for (var l = 0; l + 1 < nL; l++) {
      for (var j = 0; j < sizes[l + 1]; j++) {
        for (var k = 0; k < sizes[l]; k++) {
          var w = net.W[l][j][k];
          var a = Math.min(0.9, Math.abs(w) * 0.45 + 0.14);
          var col = w >= 0 ? withAlpha(U.COLOR.brand, a) : withAlpha(U.COLOR.danger, a);
          var lw = Math.min(4.4, 0.8 + Math.abs(w) * 2.0);
          U.line(ctx, pos[l][k].x, pos[l][k].y, pos[l + 1][j].x, pos[l + 1][j].y, col, lw);
        }
      }
    }

    /* ---- 神经元 ---- */
    for (var l2 = 0; l2 < nL; l2++) {
      var isHi = (l2 === hiLayer);
      var dim = hiLayer >= 0 && !isHi;

      for (var j2 = 0; j2 < sizes[l2]; j2++) {
        var p = pos[l2][j2];
        var av = clamp01(A[l2][j2]);
        var fill = mixHex(U.COLOR.brand, U.COLOR.warn, av, dim ? 0.30 : 1);

        if (isHi) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(p.x, p.y, R + 4, 0, Math.PI * 2);
          ctx.strokeStyle = withAlpha(U.COLOR.purple, 0.55);
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.restore();
        }

        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = isHi ? U.COLOR.purple : 'rgba(255,255,255,0.92)';
        ctx.stroke();
        ctx.restore();

        U.textIn(ctx, fmt(av, 2), p.x - R, p.y, R * 2,
          { size: R > 16 ? 10.5 : 9.5, mono: true, color: inkOn(fill),
            weight: '700' });

        /* 偏置写在圆右侧 —— 它是「没有输入时这个神经元的倾向」。
           注意 net.b 是按「目标层」index 的：net.b[l] 是第 l+1 层的偏置，
           输入层（l2 === 0）没有偏置。这里早先写成了 net.b[l2]，
           于是遍历到输出层时 net.b[1] 是 undefined，直接抛错。 */
        if (l2 > 0 && net.b[l2 - 1]) {
          U.text(ctx, 'b=' + fmt(net.b[l2 - 1][j2], 2), p.x + R + 5, p.y,
            { size: 9, mono: true, color: dim ? 'rgba(107,114,128,0.5)' : U.COLOR.mute });
        }
      }
    }

    /* ---- 层名与激活函数 ---- */
    for (var l3 = 0; l3 < nL; l3++) {
      var cx = pos[l3][0].x;
      U.text(ctx, LAYER_NAME(l3, nL), cx, 26,
        { size: 11, weight: '700', align: 'center',
          color: (l3 === hiLayer) ? U.COLOR.purple : U.COLOR.text });
      if (l3 > 0) {
        U.text(ctx, (f.acts[l3 - 1] || '线性') + '　+ 偏置', cx, 42,
          { size: 9.5, mono: true, align: 'center', color: U.COLOR.dim });
      } else {
        U.text(ctx, '原始输入', cx, 42,
          { size: 9.5, mono: true, align: 'center', color: U.COLOR.dim });
      }
      /* 层号 */
      U.text(ctx, '第 ' + l3 + ' 层', cx, H - 68,
        { size: 9.5, mono: true, align: 'center', color: U.COLOR.mute });
    }

    /* ---- 输入标签：这个样本进来的是什么 ---- */
    for (var j3 = 0; j3 < sizes[0]; j3++) {
      var p0 = pos[0][j3];
      U.text(ctx, 'x' + (j3 + 1) + ' = ' + fmt(sx[j3], 3), p0.x - R - 8, p0.y,
        { size: 9.5, mono: true, align: 'right', color: U.COLOR.text });
    }

    /* ---- 输出：这个样本的真实标签 vs 预测 ---- */
    var yi = opt.sampleIdx || 0;
    var yv = f.Y[yi];
    var outA = A[nL - 1];
    U.text(ctx,
      '真实标签 ' + (Array.isArray(yv) ? yv.map(function (v) { return fmt(v, 2); }).join(', ')
                                       : fmt(yv, 3)) +
      '　→　网络输出 ' + outA.map(function (v) { return fmt(v, 4); }).join(', '),
      W - 16, H - 56, { size: 11, mono: true, align: 'right',
                        weight: '600', color: U.COLOR.text });

    /* ---- 训练曲线（有就画） ---- */
    var curve = f.curve;
    if (curve && curve.length > 1) {
      var x0 = 16, x1 = W - 16, yTop = H - 46, yBot = H - 16;
      var mn = Infinity, mx = -Infinity;
      curve.forEach(function (v) { if (v < mn) mn = v; if (v > mx) mx = v; });
      if (!(mx > mn)) { mx = mn + 1e-9; }
      U.line(ctx, x0, yTop, x0, yBot, U.COLOR.border2, 1);
      for (var s = 1; s < curve.length; s++) {
        var t0 = (s - 1) / (curve.length - 1), t1 = s / (curve.length - 1);
        U.line(ctx, x0 + (x1 - x0) * t0, yBot - (yBot - yTop) * (curve[s - 1] - mn) / (mx - mn),
                    x0 + (x1 - x0) * t1, yBot - (yBot - yTop) * (curve[s] - mn) / (mx - mn),
               U.COLOR.brand, 1.8);
      }
      U.text(ctx, '损失曲线　' + curve.length + ' 轮　' +
                  fmt(mn, 5) + ' ~ ' + fmt(mx, 5),
        x0 + 4, yTop - 7, { size: 9.5, color: U.COLOR.mute });
    }
  }

  /* ===== 段一结束，续段二（明细面板 / 主流程 / 注册） ===== */
  /* ==========================================================================
     段二：明细面板 / 主流程 / 注册
     ========================================================================== */
  function kv(k, v) {
    return '<div class="kv-line"><span class="k">' + esc(k) + '</span>' +
           '<span class="v">' + U.md(v === null || v === undefined ? '—' : String(v)) + '</span></div>';
  }
  function statBox(k, v, cls) {
    return '<div class="stat"><div class="k">' + esc(k) + '</div>' +
           '<div class="v' + (cls ? ' ' + cls : '') + '">' + esc(v) + '</div></div>';
  }
  function th(cols) {
    return '<thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') +
           '</tr></thead>';
  }

  var PHASE_LABEL = {
    net: '搭建网络', fwd: '前向传播', loss: '计算损失', bwd: '反向传播',
    grads: '逐参数梯度', check: '梯度检查', upd: '更新参数', epoch: '整轮训练', end: '收尾'
  };
  var PHASE_COLOR = {
    net: U.COLOR.mute, fwd: U.COLOR.brand, loss: U.COLOR.cyan, bwd: U.COLOR.purple,
    grads: U.COLOR.teal, check: U.COLOR.ok, upd: U.COLOR.warn, epoch: U.COLOR.dim, end: U.COLOR.ok
  };

  function detail(f) {
    var out = '<div class="kv-list" style="padding:0 0 10px">' +
      kv('损失函数', f.lossName) +
      kv('学习率 η', f.lr) +
      kv('训练轮数', f.epochs) +
      kv('本帧范围', f.scope === 'one' ? '单个样本（第 ' + 1 + ' 个）' : '整批全部样本') +
      '</div>';

    if (f.phase === 'net') {
      out += '<div class="tbl-wrap"><table class="tbl code-tbl">' +
             th(['层', '激活函数', '表达式']) + '<tbody>';
      (f.actInfo || []).forEach(function (a) {
        out += '<tr><td class="name">第 ' + a.layer + ' 层</td><td class="code">' + esc(a.name) +
               '</td><td class="note">' + esc(a.expr) + '</td></tr>';
      });
      out += '</tbody></table></div>';
      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl">' +
             th(['参数', '作用', '初始值']) + '<tbody>';
      (f.params || []).forEach(function (p) {
        out += '<tr><td class="name">' + esc(p.name) + '</td><td class="code">' +
               esc(p.from) + ' → ' + esc(p.to) + '</td><td class="code">' + fmt(p.val, 4) +
               '</td></tr>';
      });
      out += '</tbody></table></div>';
      return out;
    }

    if (f.phase === 'fwd') {
      out += '<div class="kv-list" style="padding:0 0 8px">' +
             kv('正在算第 ' + f.upto + ' 层', 'z = W·a + b　→　a = ' +
                ((f.actInfo && f.actInfo[f.upto - 1]) ? f.actInfo[f.upto - 1].name : '')) +
             '</div>';
      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl">' +
             th(['神经元', '偏置 b', '加权求和（每个 w×a）', 'z', '激活后 a']) + '<tbody>';
      (f.layerRows || []).forEach(function (r) {
        var terms = r.terms.map(function (t) {
          return fmt(t.w, 3) + '×' + fmt(t.a, 3) + '=' + fmt(t.prod, 3);
        }).join('　');
        out += '<tr><td class="name">z' + f.upto + '[' + r.j + ']</td>' +
               '<td class="code">' + fmt(r.b, 4) + '</td>' +
               '<td class="note">' + esc(terms) + '</td>' +
               '<td class="code">' + fmt(r.z, 5) + '</td>' +
               '<td class="code">' + fmt(r.a, 5) + '</td></tr>';
      });
      out += '</tbody></table></div>';
      return out;
    }

    if (f.phase === 'loss') {
      out += '<div class="kv-list" style="padding:0 0 10px">' +
             kv('网络输出 ŷ', '[' + f.yhat.map(function (v) { return fmt(v, 6); }).join(', ') + ']') +
             kv('真实标签 y', '[' + f.yTrue.map(function (v) { return fmt(v, 3); }).join(', ') + ']') +
             kv('损失 L', fmt(f.lossVal, 8)) +
             '</div>';
      var y0 = f.yTrue[0], p0 = f.yhat[0];
      out += '<div class="note-line" style="margin:0 14px 0">' +
             (y0 >= 0.5
               ? '真实类是 1，所以只有 <code>−ln(ŷ)</code> 这一项有效：' +
                 '−ln(' + fmt(p0, 6) + ') = ' + fmt(-Math.log(Math.max(p0, 1e-12)), 6)
               : '真实类是 0，所以只有 <code>−ln(1−ŷ)</code> 这一项有效：' +
                 '−ln(' + fmt(1 - p0, 6) + ') = ' + fmt(-Math.log(Math.max(1 - p0, 1e-12)), 6)) +
             '。模型的输出越接近真实类，损失越小。</div>';
      return out;
    }

    if (f.phase === 'bwd') {
      out += '<div class="kv-list" style="padding:0 0 8px">' +
             kv('正在倒推第 ' + f.upto + ' 层', 'δ 沿着「权重」往回传，再乘上本层的激活导数') +
             '</div>';
      out += '<div class="tbl-wrap"><table class="tbl code-tbl">' +
             th(['层', '该层 δ']) + '<tbody>';
      (f.delta || []).forEach(function (d, l) {
        if (!d) return;
        out += '<tr><td class="name">第 ' + l + ' 层</td><td class="code">[' +
               d.map(function (v) { return fmt(v, 6); }).join(', ') + ']</td></tr>';
      });
      out += '</tbody></table></div>';
      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl">' +
             th(['神经元', 'z', 'a', '激活导数', 'δ', '来自上层的贡献']) + '<tbody>';
      (f.dRows || []).forEach(function (r) {
        var contrib = (r.contrib || []).map(function (c) {
          return c.w + '×' + fmt(c.delta, 5);
        }).join('　');
        out += '<tr><td class="name">第 ' + f.upto + ' 层 [' + r.i + ']</td>' +
               '<td class="code">' + fmt(r.z, 5) + '</td>' +
               '<td class="code">' + fmt(r.a, 5) + '</td>' +
               '<td class="code">' + (r.df === null ? '—' : fmt(r.df, 5)) + '</td>' +
               '<td class="code">' + fmt(r.delta, 6) + '</td>' +
               '<td class="note">' + esc(contrib) + '</td></tr>';
      });
      out += '</tbody></table></div>';
      return out;
    }

    if (f.phase === 'grads') {
      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl">' +
             th(['参数', '当前值', '梯度 ∂L/∂p']) + '<tbody>';
      (f.gradRows || []).forEach(function (r) {
        out += '<tr><td class="name">' + esc(r.name) + '</td><td class="code">' +
               fmt(r.val, 5) + '</td><td class="code">' + fmt(r.grad, 8) + '</td></tr>';
      });
      out += '</tbody></table></div>';
      return out;
    }

    if (f.phase === 'check') {
      out += '<div class="kv-list" style="padding:0 0 8px">' +
             kv('对账方式', '解析 δ 反推 vs 对损失做中心差分，两条独立路径') +
             kv('最大相对误差', f.worst ? f.worst.err.toExponential(3) : '—') +
             kv('误差最大处', f.worst ? f.worst.name : '—') +
             '</div>';
      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl">' +
             th(['参数', '解析梯度', '数值梯度', '相对误差']) + '<tbody>';
      (f.checkRows || []).forEach(function (r) {
        out += '<tr><td class="name">' + esc(r.name) + '</td>' +
               '<td class="code">' + fmt(r.ana, 8) + '</td>' +
               '<td class="code">' + fmt(r.num, 8) + '</td>' +
               '<td class="code">' + Number(r.err).toExponential(2) + '</td></tr>';
      });
      out += '</tbody></table></div>';
      return out;
    }

    if (f.phase === 'upd') {
      out += '<div class="kv-list" style="padding:0 0 8px">' +
             kv('更新式', 'p ← p − η × 批梯度') +
             kv('整批损失（更新前）', fmt(f.batchLoss, 8)) +
             '</div>';
      out += '<div class="tbl-wrap scroll-y"><table class="tbl code-tbl">' +
             th(['参数', '更新前', '批梯度', '更新后', '变化']) + '<tbody>';
      (f.updRows || []).forEach(function (r) {
        var d = r.after - r.before;
        out += '<tr><td class="name">' + esc(r.name) + '</td>' +
               '<td class="code">' + fmt(r.before, 5) + '</td>' +
               '<td class="code">' + fmt(r.grad, 8) + '</td>' +
               '<td class="code">' + fmt(r.after, 5) + '</td>' +
               '<td class="code">' + (d >= 0 ? '+' : '') + fmt(d, 6) + '</td></tr>';
      });
      out += '</tbody></table></div>';
      return out;
    }

    if (f.phase === 'epoch' || f.phase === 'end') {
      /* 单神经元 / 手算演示这类算例的 epochs = 0：根本没有训练这一步，
         所以 end 帧里没有 batchLoss / curve / preds。
         这里要显式说清楚「这个算例不训练」，而不是留一格「—」让人以为数据丢了。 */
      if (f.batchLoss === undefined || f.batchLoss === null) {
        out += '<div class="kv-list" style="padding:0 0 10px">' +
               kv('训练', '**这个算例不做训练**　只有一次前向 + 一次反向') +
               kv('逐参数梯度', '见「逐参数梯度」那一帧') +
               '</div>';
        return out;
      }
      out += '<div class="kv-list" style="padding:0 0 10px">' +
             kv('整批损失', fmt(f.batchLoss, 8));
      if (f.phase === 'epoch') out += kv('已完成轮数', f.ep);
      out += '</div>';
      out += '<div class="tbl-wrap"><table class="tbl code-tbl">' +
             th(['样本', '输入', '真实标签', '网络输出']) + '<tbody>';
      (f.preds || []).forEach(function (p, i) {
        out += '<tr><td class="name">' + (i + 1) + '</td>' +
               '<td class="code">[' + f.X[i].map(function (v) { return fmt(v, 2); }).join(', ') +
               ']</td>' +
               '<td class="code">' + (Array.isArray(f.Y[i]) ? f.Y[i].join(',') : f.Y[i]) + '</td>' +
               '<td class="code">' + p.map(function (v) { return fmt(v, 6); }).join(', ') +
               '</td></tr>';
      });
      out += '</tbody></table></div>';
      if (f.phase === 'end') {
        var ok = 0;
        (f.preds || []).forEach(function (p, i) {
          var want = Array.isArray(f.Y[i]) ? f.Y[i][0] : f.Y[i];
          var got = p[0] >= 0.5 ? 1 : 0;
          if (Number(want) === got) ok++;
        });
        out += '<div class="kv-list" style="padding:10px 0 0">' +
               kv('预测正确', ok + ' / ' + (f.preds || []).length) + '</div>';
      }
      return out;
    }
    return out;
  }

  function renderInv(host, list, hintHost) {
    if (!host) return;
    var pass = 0, skip = 0, bad = [];
    list.forEach(function (it) {
      if (it.skip) skip++; else if (it.ok) pass++; else bad.push(it);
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
    if (hintHost) hintHost.textContent = '通过 ' + pass + ' / 跳过 ' + skip + ' / 失败 ' + bad.length;
  }

  var player = null, speed = 58, sampleIdx = 0;

  function rerun(keepIdx) {
    var key = el('nnPreset').value;
    var P = E.PRESETS[key];
    if (!P) return;
    var run;
    try {
      run = E.run(key, {});
    } catch (err) {
      el('nnPhase').innerHTML = '<span class="ph-dot" style="background:' + U.COLOR.danger +
        '"></span>算例运行失败：' + esc(err.message);
      return;
    }
    var f0 = run.frames[0];
    el('nnDesc').innerHTML = U.md(P.desc || P.note || '');
    el('nnShapeBox').innerHTML =
      kv('网络结构', f0.sizes.join(' → ')) +
      kv('激活函数', f0.acts.map(function (a) {
        return (E.ACT[a] && E.ACT[a].name) || a;
      }).join(' → ')) +
      kv('损失函数', f0.lossName) +
      kv('参数量', E.paramCount(f0.net));

    /* 样本下拉：换了算例就重建，并挑一个「真实类为 1」的样本作默认 ——
       全 0 的样本看不出激活值的变化 */
    sampleIdx = 0;
    el('nnSample').innerHTML = f0.X.map(function (x, i) {
      var y = f0.Y[i];
      return '<option value="' + i + '">样本 ' + (i + 1) + '：[' +
             x.map(function (v) { return fmt(v, 2); }).join(', ') + ']　标签 ' +
             (Array.isArray(y) ? y.join(',') : y) + '</option>';
    }).join('');
    el('nnSampleHint').textContent = '共 ' + f0.X.length + ' 个样本';

    player.load(run.frames, keepIdx);
    syncButtons();
  }

  function draw() {
    var cv = el('nnCanvas');
    if (!cv) return;
    var g = U.prepare(cv, 468);
    var f = player.cur();
    if (!f || !f.net) return;
    drawNetPage(g.ctx, g.W, g.H, f, {
      sampleX: f.X[sampleIdx] || f.X[0],
      sampleIdx: Math.min(sampleIdx, f.X.length - 1)
    });
  }

  /* ==========================================================================
     图例
     ==========================================================================
     神经网络图上一共有五种视觉元素，每一种都容易被误读，所以都列出来：
       · 圆点的颜色：蓝→橙是激活值从小到大的**连续**映射，不是「两类」；
       · 连线的颜色：蓝正红负，**线宽**才是权重的绝对值；
       · 紫圈：当前相位正在处理的那一层。
     不列当前用不到的项 —— 比如没在训练阶段就不会有损失曲线。
     ========================================================================== */
  function buildLegend(f) {
    var host = el('nnLegend');
    if (!host) return;
    var box = function (style, text) {
      return '<span class="item"><span class="sw" style="box-sizing:border-box;' +
        style + '"></span>' + esc(text) + '</span>';
    };
    var h = '';
    h += box('background:' + mixHex(U.COLOR.brand, U.COLOR.warn, 0.02, 1), '激活值 ≈ 0');
    h += box('background:' + mixHex(U.COLOR.brand, U.COLOR.warn, 0.98, 1), '激活值 ≈ 1');
    h += box('background:' + withAlpha(U.COLOR.brand, 0.85), '正权重');
    h += box('background:' + withAlpha(U.COLOR.danger, 0.85), '负权重');
    h += box('background:none;border:2.4px solid ' + U.COLOR.purple, '当前层');
    h += box('background:none;border:1.6px dashed ' + U.COLOR.border2, '偏置 b（写在圆右侧）');
    if (f.curve && f.curve.length) {
      h += box('background:' + U.COLOR.brand, '损失曲线（每轮一个点）');
    }
    host.innerHTML = h;
  }

  function render(f, idx, total) {
    if (!f) return;
    draw();
    buildLegend(f);

    el('nnBadge').textContent = PHASE_LABEL[f.phase] || f.phase;
    el('nnPhase').innerHTML = '<span class="ph-dot" style="background:' +
      (PHASE_COLOR[f.phase] || U.COLOR.mute) + '"></span>' + U.md(f.note || '');
    el('nnProgress').textContent = (idx + 1) + ' / ' + total;
    el('nnProgNote').textContent = f.title || f.badge || '';
    el('nnPredHint').textContent = '当前查看样本 ' + (sampleIdx + 1);

    var pass = 0, skip = 0, bad = 0;
    (f.inv || []).forEach(function (it) {
      if (it.skip) skip++; else if (it.ok) pass++; else bad++;
    });
    var lossTxt = (f.batchLoss !== undefined && f.batchLoss !== null)
      ? fmt(f.batchLoss, 6)
      : ((f.lossVal !== undefined && f.lossVal !== null) ? fmt(f.lossVal, 6) : '—');
    el('nnStats').innerHTML =
      statBox('总帧数', total) +
      statBox('当前帧', (idx + 1) + ' / ' + total) +
      statBox('当前损失', lossTxt) +
      statBox('自检通过', pass, pass ? 'ok' : '') +
      statBox('自检跳过', skip, 'warn') +
      statBox('自检失败', bad, bad ? 'danger' : '');

    el('nnKv').innerHTML = detail(f);
    renderInv(el('nnInv'), f.inv || [], el('nnInvHint'));
    syncButtons();
  }

  function syncButtons() {
    if (!player) return;
    var b = el('nnRun');
    if (!b) return;
    b.textContent = player.isPlaying() ? '暂停' : (player.atEnd() ? '重播' : '开始');
  }

  function init() {
    if (!el('nnCanvas')) return false;

    el('nnPreset').innerHTML = Object.keys(E.PRESETS).map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(E.PRESETS[k].name) + '</option>';
    }).join('');

    speed = Number(el('nnSpeed').value) || 58;
    el('nnSpeedVal').textContent = speed + '%';

    player = new CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      onFinish: syncButtons,
      getSpeed: function () { return speed; }
    });

    el('nnPreset').addEventListener('change', function () { rerun(false); });
    el('nnSample').addEventListener('change', function () {
      sampleIdx = Number(el('nnSample').value) || 0;
      draw();
      if (player.cur()) el('nnPredHint').textContent = '当前查看样本 ' + (sampleIdx + 1);
    });
    el('nnSpeed').addEventListener('input', function () {
      speed = Number(el('nnSpeed').value);
      el('nnSpeedVal').textContent = speed + '%';
    });
    el('nnRun').addEventListener('click', function () {
      if (player.atEnd() && !player.isPlaying()) { player.reset(); player.play(); }
      else player.toggle();
      syncButtons();
    });
    el('nnStep').addEventListener('click', function () {
      player.stop(); player.step(); syncButtons();
    });
    el('nnReset').addEventListener('click', function () {
      player.reset(); syncButtons();
    });

    rerun(false);
    return true;
  }

  function onShow() {
    if (!player || !player.frames.length) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.nn = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

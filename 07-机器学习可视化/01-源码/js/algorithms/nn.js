/**
 * ============================================================================
 * 引擎②：神经网络与反向传播
 * ============================================================================
 * 这一块要把三件事讲透：
 *   ① 前向传播：一层一层地「先线性组合、再非线性挤压」，最后得到一个预测；
 *   ② 反向传播：所谓「反向」，不是把所有计算反过来做一遍，而是**链式法则的
 *      一次高效组织** —— 从输出层往回走，每层只需要用到下一层已经算好的 δ，
 *      于是代价和一次前向基本相同。若真的对每个参数单独求导，
 *      参数一多就完全不可行。
 *   ③ 梯度检查：反向传播这东西「看起来能跑、损失也在降」不代表它对。
 *      唯一靠得住的验证是拿**数值梯度**逐个参数对一遍 ——
 *      把某个权重挪动 ±h、看损失变了多少，全程不碰反向传播那套公式。
 *
 * 网络表示（用的是最朴素的数组，没有矩阵库）：
 *   sizes = [2, 3, 1]          每层神经元个数，含输入层
 *   acts  = ['relu', 'sigmoid'] 第 l 层的激活函数（作用在第 l 层的 z 上）
 *   W[l][j][k]                 第 l 层第 k 个神经元 → 第 l+1 层第 j 个神经元的权重
 *   b[l][j]                    第 l+1 层第 j 个神经元的偏置
 * 也就是：z[l+1][j] = Σ_k W[l][j][k] · a[l][k] + b[l][j]
 *
 * 帧的相位依次为：
 *   net    网络结构与全部初始参数
 *   fwd    逐层前向（每层一帧）
 *   loss   损失值
 *   bwd    逐层反向（每层一帧，从后往前走）
 *   grads  每个参数的解析梯度汇总
 *   check  梯度检查：解析值逐个对数值值
 *   upd    参数更新
 *   epoch  训练曲线（每若干轮一帧）
 *   end    结论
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
    return String(Number(v.toFixed(d === undefined ? 4 : d)));
  }

  /** 数值稳定版的 Sigmoid：z 很负时直接算 e^{-z} 会溢出，
      所以按符号分支走两条等价的路。 */
  function sig(z) {
    if (z >= 0) { var e = Math.exp(-z); return 1 / (1 + e); }
    var e2 = Math.exp(z);
    return e2 / (1 + e2);
  }

  /** Softmax：先减去最大值再取指数。
      这一步在数学上完全不影响结果（分子分母同乘 e^{-max}），
      但不做的话 z 稍大一点 e^z 就变成 Infinity，整个输出就废了。 */
  function softmax(z) {
    var mx = -Infinity;
    for (var i = 0; i < z.length; i++) if (z[i] > mx) mx = z[i];
    var es = new Array(z.length), sum = 0;
    for (var j = 0; j < z.length; j++) { es[j] = Math.exp(z[j] - mx); sum += es[j]; }
    var out = new Array(z.length);
    for (var k = 0; k < z.length; k++) out[k] = es[k] / sum;
    return out;
  }

  /* ==========================================================================
     1. 激活函数
     ==========================================================================
     每个激活给三样：函数 f、导数 df、以及一句「它解决了什么 / 又带来了什么」。
     导数都是手推的闭式 —— 后面既要被反向传播用，也要被梯度检查审。
     ========================================================================== */
  var ACT = {
    sigmoid: {
      key: 'sigmoid', name: 'Sigmoid',
      expr: 'σ(z) = 1 / (1 + e⁻ᶻ)',
      dexpr: "σ'(z) = σ(z)·(1 − σ(z))",
      f: sig,
      df: function (z) { var s = sig(z); return s * (1 - s); },
      range: '输出 (0, 1)',
      note: '把任意实数压进 (0,1)。它的导数最大只有 **0.25**（在 z=0 处），' +
            '而反向传播每穿过一层就要乘上一个 σ′ —— 层数一多，' +
            '梯度按 0.25 的幂次衰减。这就是「梯度消失」的算术根源。'
    },

    relu: {
      key: 'relu', name: 'ReLU',
      expr: 'ReLU(z) = max(0, z)',
      dexpr: "ReLU'(z) = 1 (z>0) 或 0 (z<0)",
      f: function (z) { return z > 0 ? z : 0; },
      df: function (z) { return z > 0 ? 1 : 0; },
      range: '输出 [0, +∞)',
      note: '正半轴原样放行、负半轴直接归零。导数非 0 即 1，**不衰减** —— ' +
            '这是深网络能训起来的关键。代价是 z < 0 的神经元梯度恒为 0，' +
            '一旦落进去可能永远出不来（俗称「神经元死了」）。'
    },

    tanh: {
      key: 'tanh', name: 'Tanh',
      expr: 'tanh(z) = (eᶻ − e⁻ᶻ) / (eᶻ + e⁻ᶻ)',
      dexpr: "tanh'(z) = 1 − tanh²(z)",
      f: function (z) { return Math.tanh(z); },
      df: function (z) { var t = Math.tanh(z); return 1 - t * t; },
      range: '输出 (−1, 1)',
      note: 'Sigmoid 的零中心版本，导数最大到 1（比 Sigmoid 的 0.25 好不少），' +
            '但两端同样会饱和到 0。'
    },

    linear: {
      key: 'linear', name: '线性（恒等）',
      expr: 'f(z) = z',
      dexpr: "f'(z) = 1",
      f: function (z) { return z; },
      df: function () { return 1; },
      range: '输出 (−∞, +∞)',
      note: '回归任务的输出层用它。导数恒为 1，梯度原样往回传。'
    },

    softmax: {
      key: 'softmax', name: 'Softmax',
      expr: 'softmax(z)ᵢ = e^{zᵢ} / Σⱼ e^{zⱼ}',
      dexpr: '（向量函数，没有逐元素的导数）',
      f: null, df: null,
      range: '输出和为 1 的正向量',
      note: '把一组实数变成一组和为 1 的正数，可以当成概率用。' +
            '它是**唯一一个不能逐元素求导**的激活：一个分量的变化会影响所有分量，' +
            '所以输出层的 δ 必须整体推导 —— 好在和交叉熵配在一起时，' +
            '结果会化简成极简的 `δ = ŷ − y`。'
    }
  };

  /* ==========================================================================
     2. 损失函数
     ==========================================================================
     f(ŷ, y) 给损失值，d(ŷ, y) 给 ∂L/∂ŷ（一个向量，长度等于输出层神经元数）。
     注意 d 是「对输出**值**的偏导」，不是对 z 的偏导 —— 中间还差一个激活的导数，
     那一步交给反向传播去乘。

     ─── 交叉熵为什么必须分成两个 ───
     这是一个很容易踩的坑，而且踩了不容易发现：
       · `L = −Σᵢ yᵢ·ln ŷᵢ`            配合 **softmax + one-hot 标签**用
       · `L = −Σᵢ[yᵢ·ln ŷᵢ + (1−yᵢ)·ln(1−ŷᵢ)]`  配合 **sigmoid + 0/1 标签**用
     两者的区别在 y=0 的那一项上：softmax 版本里 y=0 意味着「这个类别不是答案」，
     那一项理应为 0；但 sigmoid 版本的输出只有一个分量，y=0 意味着
     「**答案是 0**」，这时 (1−y)·ln(1−ŷ) = ln(1−ŷ) 恰恰是最重要的一项。

     把 sigmoid 的标签塞进 softmax 版本会怎样？负样本的损失恒等于 0、
     梯度也恒等于 0 —— 网络只学正样本。而且**梯度检查抓不到这个错**：
     解析梯度和数值梯度会一起基于同一个错掉的损失函数，两边照样对得上。
     只有「损失 = −ln(真实类概率)」这类不依赖导数的判据才照得出来。
     ========================================================================== */
  var LOSS = {
    ce: {
      key: 'ce', name: '分类交叉熵', short: 'CE',
      expr: 'L = −Σᵢ yᵢ·ln ŷᵢ',
      pairs: 'softmax',
      f: function (yhat, y) {
        var s = 0;
        for (var i = 0; i < y.length; i++) {
          if (y[i] !== 0) s += y[i] * Math.log(Math.max(yhat[i], 1e-12));
        }
        return -s;
      },
      d: function (yhat, y) {
        var g = new Array(y.length);
        for (var i = 0; i < y.length; i++) g[i] = -y[i] / Math.max(yhat[i], 1e-12);
        return g;
      },
      note: '衡量「真实分布和预测分布差多远」。标签是 one-hot，' +
            '所以和式里**只有真实类别那一项非零**，它实际在算 ' +
            '`−ln(模型给正确类别的概率)` —— 预测得越对越自信，损失越小。'
    },

    bce: {
      key: 'bce', name: '二元交叉熵', short: 'BCE',
      expr: 'L = −Σᵢ [ yᵢ·ln ŷᵢ + (1−yᵢ)·ln(1−ŷᵢ) ]',
      pairs: 'sigmoid',
      f: function (yhat, y) {
        var s = 0;
        for (var i = 0; i < y.length; i++) {
          s += y[i] * Math.log(Math.max(yhat[i], 1e-12)) +
               (1 - y[i]) * Math.log(Math.max(1 - yhat[i], 1e-12));
        }
        return -s;
      },
      d: function (yhat, y) {
        var g = new Array(y.length);
        for (var i = 0; i < y.length; i++) {
          g[i] = -y[i] / Math.max(yhat[i], 1e-12) +
                 (1 - y[i]) / Math.max(1 - yhat[i], 1e-12);
        }
        return g;
      },
      note: '标签是 0/1、输出是 Sigmoid 概率时用它。两个分支各管一头：' +
            'y=1 时算 `−ln ŷ`，y=0 时算 `−ln(1−ŷ)` —— ' +
            '合起来就是「**−ln(模型给真实类别的概率)**」。' +
            '想让它配 softmax 是不行的：那样会退化成另一套公式（见上面 CE）。'
    },

    mse: {
      key: 'mse', name: '均方误差', expr: 'L = ½·Σᵢ (ŷᵢ − yᵢ)²',
      f: function (yhat, y) {
        var s = 0;
        for (var i = 0; i < y.length; i++) { var d = yhat[i] - y[i]; s += d * d; }
        return s / 2;
      },
      d: function (yhat, y) {
        var g = new Array(y.length);
        for (var i = 0; i < y.length; i++) g[i] = yhat[i] - y[i];
        return g;
      },
      note: '回归任务用。前面的 ½ 是刻意的：求导之后正好把平方的 2 约掉，' +
            '∂L/∂ŷ = ŷ − y，写起来最干净。'
    }
  };

  /* ==========================================================================
     3. 网络：构造与前向
     ========================================================================== */

  /** 从 sizes/acts 建一个全零网络骨架（权重由算例显式提供） */
  function makeNet(sizes, acts, W, b) {
    return { sizes: sizes.slice(), acts: acts.slice(), W: clone(W), b: clone(b) };
  }

  /** 参数总数：Σ(W 的元素个数 + b 的元素个数) */
  function paramCount(net) {
    var n = 0;
    net.W.forEach(function (M) { M.forEach(function (row) { n += row.length; }); });
    net.b.forEach(function (v) { n += v.length; });
    return n;
  }

  /** 按 (层, 行, 列) 的顺序把所有参数摊成一维，方便页面逐行列出来 */
  function paramList(net) {
    var out = [];
    for (var l = 0; l < net.W.length; l++) {
      for (var j = 0; j < net.W[l].length; j++) {
        for (var k = 0; k < net.W[l][j].length; k++) {
          out.push({
            kind: 'w', l: l, j: j, k: k,
            name: 'W' + (l + 1) + '[' + j + ',' + k + ']',
            from: 'a' + l + '[' + k + ']', to: 'z' + (l + 1) + '[' + j + ']',
            val: net.W[l][j][k]
          });
        }
      }
    }
    for (var l2 = 0; l2 < net.b.length; l2++) {
      for (var j2 = 0; j2 < net.b[l2].length; j2++) {
        out.push({
          kind: 'b', l: l2, j: j2, k: -1,
          name: 'b' + (l2 + 1) + '[' + j2 + ']',
          from: '1', to: 'z' + (l2 + 1) + '[' + j2 + ']',
          val: net.b[l2][j2]
        });
      }
    }
    return out;
  }

  /**
   * 前向传播。返回每一层的 z 和 a。
   *   z[l]  第 l 层的「线性组合结果」（输入层 z[0] 无意义）
   *   a[l]  第 l 层的「激活值」（a[0] 就是输入 x）
   * Softmax 是向量函数，单独走一条路。
   */
  function forward(net, x) {
    var a = [x.slice()];
    var z = [null];
    for (var l = 0; l < net.W.length; l++) {
      var nl = net.W[l].length;
      var zl = new Array(nl);
      for (var j = 0; j < nl; j++) {
        var s = net.b[l][j];
        var row = net.W[l][j];
        for (var k = 0; k < row.length; k++) s += row[k] * a[l][k];
        zl[j] = s;
      }
      var actKey = net.acts[l];
      var al;
      if (actKey === 'softmax') {
        al = softmax(zl);
      } else {
        var fn = ACT[actKey].f;
        al = zl.map(fn);
      }
      z.push(zl);
      a.push(al);
    }
    return { a: a, z: z };
  }

  /** 只看损失，不算梯度 —— 数值梯度要用它反复调用 */
  function lossOf(net, x, y, lossKey) {
    var c = forward(net, x);
    return LOSS[lossKey].f(c.a[c.a.length - 1], y);
  }

  /* ==========================================================================
     4. 反向传播
     ==========================================================================
     整个算法的骨架只有两行：
       输出层：  δ_L = ∂L/∂a ⊙ f′(z_L)
       隐藏层：  δ_l = (W_lᵀ · δ_{l+1}) ⊙ f′(z_l)
     有了 δ，梯度就是：
       ∂L/∂W_l = δ_{l+1} · a_lᵀ      （外积）
       ∂L/∂b_l = δ_{l+1}
     ─────────────────────────────────────────────────────────────────
     两处单独处理，因为「逐元素相乘」对它们不成立：
       · 输出层是 softmax + 交叉熵  →  δ = a − y（直接给结论，见下）
       · 输出层是 sigmoid + 交叉熵  →  同样化简成 δ = a − y
     这两个化简不是巧合，而是「指数族 + 对应损失」的一般结果。
     页面里会把「化简前的逐项计算」和「化简后的 a − y」并排摆出来对账 ——
     这也是一条独立判据：两条完全不同的推导必须给同一个数。
     ========================================================================== */

  /** 输出层的 δ */
  function deltaOutput(net, c, y, lossKey) {
    var L = net.W.length;
    var aL = c.a[L], zL = c.z[L];
    var actKey = net.acts[L - 1];

    /* 两个可以化简的组合，都直接给出 δ = a − y。
       这不是巧合，而是「指数族分布 + 对应似然」的一般结果：
       ∂L/∂a 里那一堆 ŷ(1−ŷ) / ŷ / (1−ŷ) 的因子，
       正好被激活函数的导数逐项对消掉。 */
    if (actKey === 'softmax' && lossKey === 'ce') {
      return aL.map(function (v, i) { return v - y[i]; });
    }
    if (actKey === 'sigmoid' && lossKey === 'bce') {
      return aL.map(function (v, i) { return v - y[i]; });
    }

    /* 一般情形：先算 ∂L/∂a，再乘激活的导数（逐元素） */
    var dLda = LOSS[lossKey].d(aL, y);
    var df = ACT[actKey].df;
    return dLda.map(function (v, i) { return v * df(zL[i]); });
  }

  /** 逐元素乘 */
  function hadamard(a, b) {
    var out = new Array(a.length);
    for (var i = 0; i < a.length; i++) out[i] = a[i] * b[i];
    return out;
  }

  /**
   * 完整的反向传播。返回每一层的 delta、以及 dW / db。
   * delta[l] 是「第 l 层的 δ」（长度 = 第 l 层神经元数），
   * 其中 delta[0] 恒为空（输入层没有误差项）。
   */
  function backward(net, c, y, lossKey) {
    var L = net.W.length;
    var delta = new Array(L + 1);
    delta[L] = deltaOutput(net, c, y, lossKey);

    /* 从倒数第二层往回，逐层推 δ */
    for (var l = L - 1; l >= 1; l--) {
      /* δ_l = (W_lᵀ δ_{l+1}) ⊙ f′(z_l)
         W_l 的形状是 (n_{l+1} × n_l)，所以 Wᵀδ 就是把每一列和 δ 做内积。 */
      var nl = net.sizes[l];
      var back = new Array(nl);
      for (var i = 0; i < nl; i++) {
        var s = 0;
        for (var j = 0; j < net.W[l].length; j++) s += net.W[l][j][i] * delta[l + 1][j];
        back[i] = s;
      }
      var df = ACT[net.acts[l - 1]].df;
      var zl = c.z[l];
      delta[l] = back.map(function (v, i) { return v * df(zl[i]); });
    }

    /* 由 δ 得到梯度：∂L/∂W_l = δ_{l+1} ⊗ a_l，∂L/∂b_l = δ_{l+1} */
    var dW = [], db = [];
    for (var m = 0; m < L; m++) {
      var am = c.a[m];
      var dm = delta[m + 1];
      var Wm = [];
      for (var jj = 0; jj < dm.length; jj++) {
        var rowv = new Array(am.length);
        for (var kk = 0; kk < am.length; kk++) rowv[kk] = dm[jj] * am[kk];
        Wm.push(rowv);
      }
      dW.push(Wm);
      db.push(dm.slice());
    }
    return { delta: delta, dW: dW, db: db };
  }

  /* ==========================================================================
     5. 批量与数值梯度
     ========================================================================== */

  /** 对一批样本求平均损失 */
  function batchLoss(net, X, Y, lossKey) {
    var s = 0;
    for (var i = 0; i < X.length; i++) s += lossOf(net, X[i], Y[i], lossKey);
    return s / Math.max(1, X.length);
  }

  /** 对一批样本求平均梯度（反向传播算出来的那一套） */
  function batchGrad(net, X, Y, lossKey) {
    var L = net.W.length;
    var dW = [], db = [];
    for (var l = 0; l < L; l++) {
      var Wm = [];
      for (var j = 0; j < net.W[l].length; j++) {
        Wm.push(new Array(net.W[l][j].length).fill(0));
      }
      dW.push(Wm);
      db.push(new Array(net.b[l].length).fill(0));
    }
    var tot = 0;
    for (var i = 0; i < X.length; i++) {
      var c = forward(net, X[i]);
      tot += LOSS[lossKey].f(c.a[L], Y[i]);
      var g = backward(net, c, Y[i], lossKey);
      for (var l2 = 0; l2 < L; l2++) {
        for (var j2 = 0; j2 < g.dW[l2].length; j2++) {
          for (var k2 = 0; k2 < g.dW[l2][j2].length; k2++) dW[l2][j2][k2] += g.dW[l2][j2][k2];
        }
        for (var k3 = 0; k3 < g.db[l2].length; k3++) db[l2][k3] += g.db[l2][k3];
      }
    }
    var n = Math.max(1, X.length);
    for (var l3 = 0; l3 < L; l3++) {
      for (var j3 = 0; j3 < dW[l3].length; j3++) {
        for (var k4 = 0; k4 < dW[l3][j3].length; k4++) dW[l3][j3][k4] /= n;
      }
      for (var k5 = 0; k5 < db[l3].length; k5++) db[l3][k5] /= n;
    }
    return { dW: dW, db: db, loss: tot / n };
  }

  var NUM_H = 1e-5;

  /**
   * 数值梯度：把某一个参数挪 ±h，看损失变了多少。
   * 全程只调用 batchLoss —— 反向传播那套公式一个符号都没用到。
   * 这正是它作为判据的价值所在。
   */
  function numGradOne(net, X, Y, lossKey, p) {
    var h = NUM_H;
    var old;
    if (p.kind === 'w') old = net.W[p.l][p.j][p.k];
    else old = net.b[p.l][p.j];

    if (p.kind === 'w') net.W[p.l][p.j][p.k] = old + h;
    else net.b[p.l][p.j] = old + h;
    var lp = batchLoss(net, X, Y, lossKey);

    if (p.kind === 'w') net.W[p.l][p.j][p.k] = old - h;
    else net.b[p.l][p.j] = old - h;
    var lm = batchLoss(net, X, Y, lossKey);

    if (p.kind === 'w') net.W[p.l][p.j][p.k] = old;
    else net.b[p.l][p.j] = old;

    return (lp - lm) / (2 * h);
  }

  /* ====== 段一结束，续段二（checkFrame / PRESETS / run / 导出） ====== */

  /* ==========================================================================
     6. 逐帧自检
     ==========================================================================
     这一块最硬的三条判据：

     ① 解析梯度 vs 数值梯度。反向传播算出来的 ∂L/∂W 和 ∂L/∂b，逐个参数
        拿去和「扰动该参数 ±h、看损失变了多少」的结果对账。后者一个符号
        都没用到链式法则 —— 两条路对上了，才能说反向传播写对了。

     ② δ = 数值的 ∂L/∂b。这条更有意思：因为 z = ΣW·a + b，所以
        ∂L/∂b 恒等于 ∂L/∂z，也就是 δ 本身。于是**每一个神经元的误差项
        都可以用扰动它自己那个偏置的方式独立验出来** —— 包括中间层。
        平时 δ 是最难看穿对错的一个量，有了这条就不用猜了。

     ③ 输出层 δ 的化简对账。softmax + 交叉熵可以化简成 `δ = a − y`，
        但也可以老老实实按 Jacobian 推。两条完全不同的推导必须给同一个数。
     ========================================================================== */
  function checkFrame(f, ctx) {
    var rows = [];
    function add(name, ok, msg, skip) {
      rows.push({ name: name, ok: !!ok, msg: msg || '', skip: !!skip });
    }

    var net = f.net;
    var L = net.W.length;
    var X = f.X, Y = f.Y, lossKey = f.lossKey;
    var x0 = X[0], y0 = Y[0];
    var one = f.scope !== 'all';   /* 这一帧看的是单个样本还是整批 */

    /* ---- ① 结构自洽 ---- */
    var shapeOK = true, shapeMsg = [];
    if (net.sizes.length !== net.acts.length + 1) {
      shapeOK = false;
      shapeMsg.push('sizes 有 ' + net.sizes.length + ' 项，acts 只有 ' + net.acts.length + ' 项，差一个才对');
    }
    for (var l = 0; l < L; l++) {
      var nin = net.sizes[l], nout = net.sizes[l + 1];
      if (!net.W[l] || net.W[l].length !== nout) {
        shapeOK = false; shapeMsg.push('W' + (l + 1) + ' 的行数不等于第 ' + (l + 1) + ' 层神经元数 ' + nout);
        continue;
      }
      if (!net.b[l] || net.b[l].length !== nout) {
        shapeOK = false; shapeMsg.push('b' + (l + 1) + ' 的长度不等于 ' + nout);
      }
      for (var j = 0; j < net.W[l].length; j++) {
        if (net.W[l][j].length !== nin) {
          shapeOK = false;
          shapeMsg.push('W' + (l + 1) + '[' + j + '] 的列数不等于输入维数 ' + nin);
        }
      }
    }
    add('矩阵形状与每层神经元个数对得上', shapeOK,
      shapeOK ? L + ' 层，共 ' + paramCount(net) + ' 个可训练参数'
              : shapeMsg.slice(0, 2).join('；'));

    /* ---- ② 帧里的输出与帧里的权重自洽（重新展开算一遍） ---- */
    var ref = forward(net, x0);
    var maxd = 0;
    for (var li = 1; li <= L; li++) {
      for (var ni = 0; ni < ref.a[li].length; ni++) {
        maxd = Math.max(maxd, Math.abs(ref.a[li][ni] - f.probe.a[li][ni]));
      }
    }
    add('帧里的激活值与权重、偏置自洽', maxd < 1e-12,
      '用帧里的 W、b 重算一遍前向，与帧里记录的 a 最大偏差 ' + maxd.toExponential(1));

    /* ---- ③ 输出层的概率健全性 ---- */
    var outAct = net.acts[L - 1];
    var yhat = f.probe.yhat;
    if (outAct === 'softmax') {
      var sum = 0;
      for (var si = 0; si < yhat.length; si++) sum += yhat[si];
      add('Softmax 的输出之和为 1', Math.abs(sum - 1) < 1e-12,
        yhat.length + ' 个分量相加 = ' + fmt(sum, 12));
      var allPos = yhat.every(function (v) { return v > 0; });
      add('Softmax 的每个分量都是正数', allPos,
        allPos ? '最小分量 ' + fmt(Math.min.apply(null, yhat), 8) : '出现了非正分量');
    } else if (outAct === 'sigmoid') {
      var inRange = yhat.every(function (v) { return v > 0 && v < 1; });
      add('Sigmoid 的输出落在 (0, 1) 内', inRange,
        inRange ? '输出 ' + fmt(yhat[0], 8) : '输出 ' + fmt(yhat[0], 8) + ' 越界');
    } else {
      add('Sigmoid 的输出落在 (0, 1) 内', false,
        '输出层用的是 ' + ACT[outAct].name + '，它本来就不保证落在 (0,1)', true);
    }

    /* ---- ④ 损失 = −ln(模型给真实类别的概率) ---- */
    if (lossKey === 'ce') {
      var pi = 0, found = false;
      for (var ci = 0; ci < y0.length; ci++) {
        if (y0[ci] !== 0) { pi = yhat[ci]; found = true; }
      }
      if (found) {
        var wantCE = -Math.log(Math.max(pi, 1e-12));
        add('损失 = −ln(模型给真实类别的概率)', Math.abs(wantCE - f.probe.loss) < 1e-9,
          '−ln(' + fmt(pi, 8) + ') = ' + fmt(wantCE, 8) +
          '，帧里的损失 ' + fmt(f.probe.loss, 8));
      } else {
        add('损失 = −ln(模型给真实类别的概率)', false,
          '这一帧的标签全是 0，没有真实类别可选', true);
      }
    } else if (lossKey === 'bce') {
      /* 二元交叉熵能逐项拆开看：每个输出各自贡献「−ln(它给真实类的概率)」。
         y=1 时真实类概率是 ŷ，y=0 时是 1−ŷ —— 两项合起来就是上面那个意思。 */
      var manB = 0, parts = [];
      for (var bi = 0; bi < y0.length; bi++) {
        var prob = y0[bi] ? yhat[bi] : (1 - yhat[bi]);
        manB += -Math.log(Math.max(prob, 1e-12));
        parts.push((y0[bi] ? 'y=1→' : 'y=0→') + '−ln(' + fmt(prob, 6) + ')');
      }
      add('损失 = 每个输出各自「−ln(模型给真实类的概率)」之和',
        Math.abs(manB - f.probe.loss) < 1e-9,
        parts.join('　') + '　合计 ' + fmt(manB, 8) +
        '，帧里的损失 ' + fmt(f.probe.loss, 8));
    } else {
      add('损失 = −ln(模型给真实类别的概率)', false, '这一帧用的是均方误差', true);
    }

    /* ---- ⑤ 逐层 δ 必须等于「扰动自己那个偏置」的数值梯度 ---- */
    if (f.phase === 'bwd' && f.delta) {
      var up = f.upto;
      var d = f.delta[up];
      if (d && d.length) {
        var worst = 0, worstAt = 0;
        for (var ui = 0; ui < d.length; ui++) {
          var ng = numGradOne(net, [x0], [y0], lossKey,
            { kind: 'b', l: up - 1, j: ui });
          var e = Math.abs(ng - d[ui]) / Math.max(1, Math.abs(ng), Math.abs(d[ui]));
          if (e > worst) { worst = e; worstAt = ui; }
        }
        add('第 ' + up + " 层的 δ 等于数值的 ∂L/∂b", worst < 1e-5,
          d.length + ' 个神经元逐个扰动偏置验证，最大相对误差 ' + worst.toExponential(2) +
          '（出现在第 ' + worstAt + ' 个神经元，δ = ' + fmt(d[worstAt], 8) +
          '，数值 ' + fmt(numGradOne(net, [x0], [y0], lossKey, { kind: 'b', l: up - 1, j: worstAt }), 8) + '）');
      } else {
        add('第 ' + up + ' 层的 δ 等于数值的 ∂L/∂b', false, '这一层的 δ 没记在帧里', true);
      }
    }

    /* ---- ⑥ 输出层 δ 的化简对账 ---- */
    if (f.phase === 'bwd' && f.upto === L && f.delta &&
        net.acts[L - 1] === 'sigmoid' && lossKey === 'bce') {
      /* Sigmoid + 二元交叉熵：化简是**逐元素**的，可以直接显式验证。
         按定义 δᵢ = (∂L/∂ŷᵢ)·σ′(zᵢ)，把两项都摆出来再相乘。 */
      var ds = f.delta[L];
      var manS = ds.map(function (v, i) {
        var dlda = -y0[i] / Math.max(yhat[i], 1e-12) +
                   (1 - y0[i]) / Math.max(1 - yhat[i], 1e-12);
        return dlda * ACT.sigmoid.df(ref.z[L][i]);
      });
      var sm = 0;
      for (var si2 = 0; si2 < ds.length; si2++) sm = Math.max(sm, Math.abs(manS[si2] - ds[si2]));
      add('输出层 δ = ŷ−y 与「∂L/∂ŷ ⊙ σ′(z)」按定义展开的结果一致', sm < 1e-12,
        '化简式 [' + ds.map(function (v) { return fmt(v, 6); }).join(', ') + ']，' +
        '按定义展开 [' + manS.map(function (v) { return fmt(v, 6); }).join(', ') + ']');
    }
    if (f.phase === 'bwd' && f.upto === L && f.delta &&
        net.acts[L - 1] === 'softmax' && lossKey === 'ce') {
      var dL2 = f.delta[L];
      /* 老老实实按定义推：∂L/∂z = Jᵀ·∂L/∂a，其中 J 是 softmax 的 Jacobian。
         J[i][k] = ŷᵢ(δᵢₖ − ŷₖ)，乘上 ∂L/∂a = −y/ŷ 之后化简为 ŷ − y。
         这里反过来做：用化简式的值 ŷ − y，去和「按 Jacobian 展开」的结果逐个比。 */
      var jac = [];
      for (var oi = 0; oi < dL2.length; oi++) {
        var acc = 0;
        for (var ok = 0; ok < dL2.length; ok++) {
          var dl_da = -y0[ok] / Math.max(yhat[ok], 1e-12);
          var J = yhat[oi] * ((oi === ok ? 1 : 0) - yhat[ok]);
          acc += J * dl_da;
        }
        jac.push(acc);
      }
      var jm = 0;
      for (var qi = 0; qi < dL2.length; qi++) jm = Math.max(jm, Math.abs(jac[qi] - dL2[qi]));
      add('输出层 δ 的化简式 ŷ−y 与 Jacobian 展开式一致', jm < 1e-12,
        '化简式 [' + dL2.map(function (v) { return fmt(v, 6); }).join(', ') + ']，' +
        'Jacobian 展开 [' + jac.map(function (v) { return fmt(v, 6); }).join(', ') + ']');
    }

    /* ---- ⑦ 参数更新：Δw 必须等于 −η × 批梯度 ---- */
    if (f.phase === 'upd') {
      var bg = batchGrad(f.netBefore, X, Y, lossKey);
      var dmax = 0;
      for (var ul = 0; ul < L; ul++) {
        for (var uj = 0; uj < net.W[ul].length; uj++) {
          for (var uk = 0; uk < net.W[ul][uj].length; uk++) {
            var got = net.W[ul][uj][uk] - f.netBefore.W[ul][uj][uk];
            dmax = Math.max(dmax, Math.abs(got - (-f.lr) * bg.dW[ul][uj][uk]));
          }
        }
        for (var ub = 0; ub < net.b[ul].length; ub++) {
          var got2 = net.b[ul][ub] - f.netBefore.b[ul][ub];
          dmax = Math.max(dmax, Math.abs(got2 - (-f.lr) * bg.db[ul][ub]));
        }
      }
      add('每个参数的更新量都等于 −η × 批梯度', dmax < 1e-12,
        '独立重算了一遍批梯度，与实际位移的最大偏差 ' + dmax.toExponential(1) +
        '（η = ' + fmt(f.lr, 6) + '）');
    }

    /* ---- ⑧ 损失必须是非负的 ---- */
    var lossAll = one ? f.probe.loss : f.batchLoss;
    add('损失值非负', isFinite(lossAll) && lossAll >= 0,
      '当前损失 ' + fmt(lossAll, 8));

    return rows;
  }

  /* ==========================================================================
     7. 算例
     ==========================================================================
     权重全部写死成好看的小数，不用随机初始化 —— 这样每一帧的 z、a、δ
     都能在纸上手算出来核对。随机初始化会让「页面上显示的数」变成
     只能相信、没法验证的东西，教学价值就没了。
     ========================================================================== */
  var PRESETS = {
    neuron: {
      sizes: [2, 1], acts: ['sigmoid'],
      W: [[[2, -3]]], b: [[1]],
      X: [[1, 0.5]], Y: [[1]], loss: 'bce', lr: 0.1, epochs: 0,
      name: '一个神经元 · 全部手算',
      desc: '最基本的一步：**2 个输入、1 个神经元**。所有数都挑得能心算：\n\n' +
            '`z = 2×1 + (−3)×0.5 + 1 = 1.5`，`a = σ(1.5) = 0.8176`。\n\n' +
            '真值是 1，所以损失是 `−ln(0.8176) = 0.2014`。\n' +
            '反向的一步尤其值得看：**δ = a − y = −0.1824**，' +
            '这是一个「输出减去真值」的极简形式 —— 它和 ∂L/∂b 是同一个数，' +
            '因为 b 直接加到 z 上，中间没有任何东西。'
    },

    two: {
      sizes: [2, 2, 1], acts: ['sigmoid', 'sigmoid'],
      W: [[[0.5, -0.4], [0.3, 0.8]], [[0.6, -0.7]]],
      b: [[0.1, -0.2], [0.05]],
      X: [[1.0, 2.0]], Y: [[1]], loss: 'bce', lr: 0.1, epochs: 0,
      name: '两层网络 · 链式法则登场',
      desc: '加一个隐藏层，反向传播「反」的是什么就看得见了。\n\n' +
            '输出层的 δ 照旧是 `a − y`。但隐藏层**没有真值可减** —— ' +
            '它的误差必须从输出层「倒推」回来：' +
            '`δ_hidden = (Wᵀ·δ_out) ⊙ σ′(z_hidden)`。\n\n' +
            '这一步就是全部的秘密：**用一个已经算好的 δ 去算下一个 δ**，' +
            '一层一层往回走。所以反向传播的代价和一次前向差不多 —— ' +
            '如果真按定义对每个参数单独求导，代价会是参数个数的倍数。'
    },

    xor: {
      sizes: [2, 2, 1], acts: ['sigmoid', 'sigmoid'],
      W: [[[-0.5, 0.8], [0.6, -0.7]], [[0.5, 0.5]]],
      b: [[0.1, 0.1], [-0.2]],
      X: [[0, 0], [0, 1], [1, 0], [1, 1]], Y: [[0], [1], [1], [0]],
      loss: 'bce', lr: 1.2, epochs: 3000, logEvery: 120,
      name: 'XOR · 必须要有隐藏层',
      desc: '异或：两个输入**不同**时输出 1，相同时输出 0。\n\n' +
            '它在二维平面上画不出任何一条直线来分开 —— ' +
            '这正是单层感知机的死穴，也是当年第一次 AI 寒冬的导火索。\n\n' +
            '加一个隐藏层就解决了：两个隐藏神经元各自画一条线，' +
            '输出层再把这两条线的结果组合起来。' +
            '看训练过程中**两个隐藏神经元的输出**怎么慢慢分化成两条不同的边界。'
    },

    relu: {
      sizes: [2, 3, 1], acts: ['relu', 'sigmoid'],
      W: [[[1.0, -0.5], [-1.0, 1.2], [0.4, 0.7]], [[0.9, -0.8, 0.5]]],
      b: [[-1.2, -1.0, -0.3], [0.1]],
      X: [[1, 1], [2, 1], [1, 2], [4, 4], [5, 4], [4, 5]],
      Y: [[0], [0], [0], [1], [1], [1]],
      loss: 'bce', lr: 0.15, epochs: 1500, logEvery: 75,
      name: 'ReLU · 为什么深网络离不开它',
      desc: '把隐藏层的激活从 Sigmoid 换成 ReLU，别的都不动。\n\n' +
            '差别在反向传播的哪一步？看 `δ_hidden = (Wᵀδ_out) ⊙ f′(z)` ' +
            '里那个 `f′`：Sigmoid 的导数最大只有 0.25，' +
            '每往回走一层就要乘一次，几层下来梯度就趋近于 0 了；' +
            'ReLU 的导数是 0 或 1，**要么原样通过、要么彻底切断**，不会衰减。\n\n' +
            '代价是导数为 0 的那一半是真的断了：看页面上哪些神经元的 z 是负的，' +
            '它们的 δ 会精确地等于 0。'
    },

    softmax: {
      sizes: [2, 3, 3], acts: ['relu', 'softmax'],
      W: [[[1.0, 0.2], [-1.0, 1.0], [0.3, -1.2]], [[1.0, -0.5, 0.2], [-0.4, 0.9, -0.6], [0.1, -0.3, 1.1]]],
      b: [[-0.5, -0.5, 0.5], [0.2, -0.2, 0.0]],
      X: [[1, 1], [2, 1], [1, 2], [-1, 1], [-2, 1], [-1, 2], [0.5, -2], [0, -3], [1, -3]],
      Y: [
        [1, 0, 0], [1, 0, 0], [1, 0, 0],
        [0, 1, 0], [0, 1, 0], [0, 1, 0],
        [0, 0, 1], [0, 0, 1], [0, 0, 1]
      ],
      loss: 'ce', lr: 0.1, epochs: 900, logEvery: 45,
      name: '多分类 · Softmax + 交叉熵',
      desc: '三个类别，输出层给出三个和为 1 的正数。\n\n' +
            '这里有一个非常漂亮的化简：Softmax 和交叉熵单独看都很麻烦' +
            '（Softmax 的 Jacobian 是个满矩阵），但**配在一起时**，' +
            '输出层的 δ 直接化简成 `ŷ − y` —— 和 Sigmoid 的情形一模一样。\n\n' +
            '页面上会把这个化简式和「按 Jacobian 老实展开」的结果并排对账。' +
            '这不是巧合，是「指数族分布 + 对应似然」的一般结果，' +
            '也是为什么几乎所有分类网络的输出层都长这样。'
    },

    regress: {
      sizes: [2, 2, 1], acts: ['tanh', 'linear'],
      W: [[[0.6, -0.3], [-0.5, 0.8]], [[0.7, -0.4]]],
      b: [[0.1, -0.1], [0.0]],
      X: [[1, 1], [2, 2], [3, 3], [4, 4]],
      Y: [[3], [6], [9], [12]],
      loss: 'mse', lr: 0.05, epochs: 800, logEvery: 40,
      name: '回归任务 · 输出层为什么用线性',
      desc: '前几个算例都是分类，这里换成回归：要预测的是一个**连续的数值**，' +
            '不是概率。\n\n' +
            '有两处必须跟着换：\n' +
            '**① 输出层换成线性（恒等）激活。** 回归要是也用 Sigmoid，' +
            '输出会被死死压在 (0,1) 之间 —— 目标值一旦超过 1 就永远预测不到。\n\n' +
            '**② 损失换成均方误差。** 它的导数简单到不能再简单：`∂L/∂ŷ = ŷ − y`，' +
            '再乘上线性激活的导数 1，输出层的 δ 依旧是 `ŷ − y`。\n\n' +
            '顺带一提：这个任务本身是**线性**可解的（真值就是 `x₁ + 2x₂`），' +
            '但隐藏层照样可以用 tanh —— 非线性网络能拟线性函数，反过来不行。'
    },

    deep: {
      sizes: [2, 4, 4, 2], acts: ['relu', 'relu', 'softmax'],
      W: [
        [[0.8, 0.2], [-0.6, 0.9], [0.4, -0.7], [-0.3, 0.5]],
        [[0.7, -0.5, 0.3, 0.2], [-0.4, 0.8, -0.6, 0.1], [0.2, 0.3, 0.9, -0.5], [0.5, -0.2, 0.1, 0.6]],
        [[0.9, -0.6, 0.4, -0.3], [-0.5, 0.7, -0.2, 0.8]]
      ],
      b: [[-0.5, -0.4, -0.6, -0.3], [-0.4, -0.3, -0.5, -0.2], [0.1, -0.1]],
      X: [[1, 1], [2, 1], [1, 2], [-1, 1], [-2, 1], [-1, 2], [0.5, -2], [0, -3], [1, -3]],
      Y: [
        [1, 0], [1, 0], [1, 0],
        [0, 1], [0, 1], [0, 1],
        [1, 0], [1, 0], [1, 0]
      ],
      loss: 'ce', lr: 0.08, epochs: 900, logEvery: 45,
      name: '四层网络 · 梯度还传得回去吗',
      desc: '两层隐藏层、每层四个神经元，46 个可训练参数。\n\n' +
            '层数一多，「梯度衰减」这件事就从理论变成可测量的了：' +
            '把每一层 δ 的模长并排摆出来，看它从输出层往回走的时候' +
            '是**保持量级**还是**一路缩水**。\n\n' +
            '这个网络用的是 ReLU，所以你会看到 δ 的模长虽然会被权重缩放，' +
            '但不会像 Sigmoid 那样被 0.25 逐层砍。' +
            '把隐藏层换成 Sigmoid 再跑一次，对比会非常直观。'
    }
  };

  /* ==========================================================================
     8. 调度：一次算完，把整个过程摊成一串帧
     ========================================================================== */
  function run(key, opts) {
    opts = opts || {};
    var P = PRESETS[key];
    if (!P) throw new Error('没有这个算例：' + key);

    var lossKey = P.loss;
    var lr = (opts.lr === undefined || opts.lr === null || opts.lr === '')
      ? P.lr : Number(opts.lr);
    if (!isFinite(lr) || lr <= 0) lr = P.lr;

    var net = makeNet(P.sizes, P.acts, P.W, P.b);
    var X = P.X, Y = P.Y;
    var L = net.W.length;
    var x0 = X[0], y0 = Y[0];
    var epochs = P.epochs || 0;
    var logEvery = P.logEvery || Math.max(1, Math.ceil(epochs / 25));

    var frames = [];
    var ctx = { X: X, Y: Y, lossKey: lossKey, lr: lr };

    function probeOf(cur) {
      var c = forward(cur, x0);
      return {
        a: clone(c.a), z: clone(c.z),
        yhat: c.a[L].slice(),
        loss: LOSS[lossKey].f(c.a[L], y0)
      };
    }

    function push(f) {
      f.key = key;
      f.lossKey = lossKey; f.lossName = LOSS[lossKey].name;
      f.lr = lr; f.epochs = epochs;
      f.X = X; f.Y = Y;
      f.net = clone(net);
      f.sizes = net.sizes.slice(); f.acts = net.acts.slice();
      f.i = frames.length;
      if (!f.probe) f.probe = probeOf(net);
      if (f.scope === undefined) f.scope = 'one';
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
      return frames[frames.length - 1];
    }

    function actInfo() {
      return net.acts.map(function (a, i) {
        return { layer: i + 1, key: a, name: ACT[a].name, expr: ACT[a].expr };
      });
    }

    /* ---------- 帧 1：网络结构 ---------- */
    push({
      phase: 'net',
      title: '第 1 步：网络结构',
      badge: P.sizes.join(' → ') + '　共 ' + paramCount(net) + ' 个参数',
      actInfo: actInfo(),
      params: paramList(net),
      note: '一个 ' + P.sizes.join(' → ') + ' 的全连接网络，激活依次是 ' +
        net.acts.map(function (a) { return ACT[a].name; }).join('、') + '。\n\n' +
        '记号：`z[l]` 是第 l 层的**线性组合结果**，`a[l]` 是它**过完激活**的值，' +
        '`a[0]` 就是输入 x。参数 `W[l][j][k]` 表示「第 l 层第 k 个神经元 ' +
        '连到第 l+1 层第 j 个神经元」的权重。\n\n' +
        LOSS[lossKey].name + '：`' + LOSS[lossKey].expr + '`\n' +
        LOSS[lossKey].note + '\n\n' +
        '下面所有数都是**写死**的，不是随机初始化 —— ' +
        '这样每个 z、a、δ 都能在纸上手算核对。'
    });

    /* ---------- 逐层前向 ---------- */
    var c0 = forward(net, x0);
    /* 训练前的批损失先记下来 —— 它要作为「首损失」和训练结果对比。
       注意必须在这里取：训练一开始 net 就被改了。 */
    var firstBatchLoss = batchLoss(net, X, Y, lossKey);
    for (var fl = 1; fl <= L; fl++) {
      var layerRows = [];
      for (var fj = 0; fj < net.sizes[fl]; fj++) {
        var terms = [];
        for (var fk = 0; fk < net.sizes[fl - 1]; fk++) {
          terms.push({
            w: net.W[fl - 1][fj][fk],
            a: c0.a[fl - 1][fk],
            prod: net.W[fl - 1][fj][fk] * c0.a[fl - 1][fk]
          });
        }
        layerRows.push({
          j: fj,
          b: net.b[fl - 1][fj],
          terms: terms,
          z: c0.z[fl][fj],
          act: net.acts[fl - 1],
          a: c0.a[fl][fj]
        });
      }
      push({
        phase: 'fwd', scope: 'one', upto: fl,
        title: '第 ' + (fl + 1) + ' 步：第 ' + fl + ' 层前向',
        badge: 'z' + fl + ' = W' + fl + '·a' + (fl - 1) + ' + b' + fl +
          '　→　a' + fl + ' = ' + ACT[net.acts[fl - 1]].name + '(z' + fl + ')',
        layerRows: layerRows,
        layersA: clone(c0.a),
        layersZ: clone(c0.z),
        note: '第 ' + fl + ' 层做的事就是两小步：\n\n' +
          '**① 线性组合**：每个神经元把上一层的所有输出按权重加权求和，再加一个偏置。' +
          '这一步只是把坐标转一下、放缩一下，本质是**线性**的。\n\n' +
          '**② 非线性挤压**：把结果送进 ' + ACT[net.acts[fl - 1]].name +
          '。`' + ACT[net.acts[fl - 1]].expr + '`　' +
          ACT[net.acts[fl - 1]].note + '\n\n' +
          '为什么两步必须都有？因为如果只有线性，多层叠加起来还是线性 —— ' +
          '堆一百层也等价于一层。**非线性才是深度的意义所在**。'
      });
    }

    /* ---------- 损失 ---------- */
    push({
      phase: 'loss', scope: 'one', upto: L,
      title: '第 ' + (L + 2) + ' 步：算损失',
      badge: LOSS[lossKey].name + ' = ' + fmt(LOSS[lossKey].f(c0.a[L], y0), 8),
      yhat: c0.a[L].slice(),
      yTrue: y0.slice(),
      lossVal: LOSS[lossKey].f(c0.a[L], y0),
      note: '网络给出了预测 `ŷ = [' + c0.a[L].map(function (v) { return fmt(v, 6); }).join(', ') +
        ']`，真值是 `y = [' + y0.join(', ') + ']`。\n\n' +
        LOSS[lossKey].name + '：`' + LOSS[lossKey].expr + '`\n' +
        LOSS[lossKey].note + '\n\n' +
        '损失是接下来所有事情的**唯一目标**：反向传播要算的，' +
        '就是这个数对每一个参数的偏导。'
    });

    /* ---------- 逐层反向 ---------- */
    var g0 = backward(net, c0, y0, lossKey);
    for (var bl = L; bl >= 1; bl--) {
      var isOut = bl === L;
      var dRows = (g0.delta[bl] || []).map(function (v, i) {
        return {
          i: i,
          z: c0.z[bl][i],
          a: c0.a[bl][i],
          df: isOut ? null : ACT[net.acts[bl - 1]].df(c0.z[bl][i]),
          delta: v,
          contrib: isOut ? [] : net.W[bl].map(function (row, j) {
            return { to: j, w: row[i], dnext: g0.delta[bl + 1][j], prod: row[i] * g0.delta[bl + 1][j] };
          })
        };
      });
      push({
        phase: 'bwd', scope: 'one', upto: bl,
        title: '第 ' + (L + 3 + (L - bl)) + ' 步：第 ' + bl + ' 层反向',
        badge: 'δ' + bl + ' = ' + (isOut ? '∂L/∂a ⊙ f′(z' + bl + ')' : '(Wᵀ' + bl + '·δ' + (bl + 1) + ') ⊙ f′(z' + bl + ')'),
        delta: clone(g0.delta),
        dRows: dRows,
        layersA: clone(c0.a),
        note: isOut
          ? ('**输出层是链条的起点**，它的 δ 得从损失函数本身推出来。\n\n' +
             '一般形式是 `δ = ∂L/∂a ⊙ f′(z)`。但对「' +
             net.acts[L - 1] + ' + ' + lossKey + '」这个组合，' +
             '它化简成了一个极简的式子：**`δ = a − y`**，也就是「预测减去真值」。\n\n' +
             '这个化简不是碰巧：它是「指数族分布 + 对应的对数似然」的一般结果。' +
             '也正因为它这么干净，几乎所有分类网络的输出层都长这个样子。')
          : ('第 ' + bl + ' 层没有真值可以相减 —— 它的误差只能**从输出层倒推回来**。\n\n' +
             '两步：\n' +
             '**① 把下一层的 δ 按权重收集回来**：`Wᵀ·δ' + (bl + 1) + '`。' +
             '权重越大，说明这个神经元对下一层的影响越大，' +
             '也就应该分到越多的「责任」。\n\n' +
             '**② 乘上自己这一层的激活导数** `f′(z' + bl + ')`。' +
             '这一步是链式法则里「经过非线性」那一段 —— ' +
             '如果某个神经元的 z 落在 ' + ACT[net.acts[bl - 1]].name +
             ' 的平坦区，它的导数是 0，δ 就被整体掐断。')
      });
    }

    /* ---------- 参数各自对账 ---------- */
    var plist = paramList(net);
    var checkRows = plist.map(function (p) {
      var ana = p.kind === 'w' ? g0.dW[p.l][p.j][p.k] : g0.db[p.l][p.j];
      var num = numGradOne(net, [x0], [y0], lossKey, p);
      return {
        name: p.name, kind: p.kind,
        val: p.val, ana: ana, num: num,
        err: Math.abs(ana - num) / Math.max(1, Math.abs(ana), Math.abs(num)),
        from: p.from, to: p.to
      };
    });
    var worstRow = checkRows.reduce(function (a, b) { return b.err > a.err ? b : a; }, checkRows[0]);

    push({
      phase: 'grads', scope: 'one', upto: L,
      title: '第 ' + (2 * L + 3) + ' 步：每个参数的梯度',
      badge: paramCount(net) + ' 个参数',
      gradRows: checkRows.map(function (r) {
        return { name: r.name, val: r.val, grad: r.ana, kind: r.kind };
      }),
      note: '有了每一层的 δ，梯度就是两个已经很熟悉的量的乘积：\n\n' +
        '`∂L/∂W[l][j][k] = δ[l+1][j] · a[l][k]`　—— 下一层的误差 × 这一层的输入\n\n' +
        '`∂L/∂b[l][j] = δ[l+1][j]`　—— 偏置的梯度**就是** δ 本身\n\n' +
        '第二条尤其好记：因为 b 是直接加到 z 上的，中间没有任何东西挡着，' +
        '所以 ∂L/∂b 恒等于 ∂L/∂z。\n\n' +
        '「误差乘输入」这个形式也很好理解：某个输入越大，' +
        '同一个误差下这个权重就该背越多的锅。'
    });

    push({
      phase: 'check', scope: 'one', upto: L,
      title: '第 ' + (2 * L + 4) + ' 步：梯度检查（拿数值梯度对账）',
      badge: paramCount(net) + ' 个参数 · 最大相对误差 ' + worstRow.err.toExponential(2),
      checkRows: checkRows,
      worst: worstRow,
      note: '**这一步是整块内容里最要紧的一步。**\n\n' +
        '反向传播这东西很危险：它写错了通常也不会崩，' +
        '损失照样慢慢降，只是降得不对 —— 你可能要折腾几天才发现模型效果怎么调都差一点。\n\n' +
        '所以必须有一条**完全独立**的路径来验它：把每个参数单独挪动 ±h，' +
        '看看损失变了多少，再除以 2h。这就是中心差分，' +
        '它只调用损失函数本身，**链式法则一个符号都没用到**。\n\n' +
        '两条路必须给出同一个数。' +
        '这里最大的相对误差是 **' + worstRow.err.toExponential(3) + '**（在 `' +
        worstRow.name + '` 上），落在双精度的预期范围内 —— 反向传播是对的。\n\n' +
        'h 取 ' + NUM_H + '：太大截断误差会显出来，太小又会被浮点舍入淹没。' +
        '实测下来，若误差到了 1e-2 这个量级，那就一定是推导或实现错了，' +
        '而不是精度问题。'
    });

    /* ---------- 参数更新 ---------- */
    var netBefore = clone(net);
    if (epochs > 0) {
      var bgUpd = batchGrad(net, X, Y, lossKey);
      var updRows = [];
      for (var ul = 0; ul < L; ul++) {
        for (var uj = 0; uj < net.W[ul].length; uj++) {
          for (var uk = 0; uk < net.W[ul][uj].length; uk++) {
            updRows.push({
              name: 'W' + (ul + 1) + '[' + uj + ',' + uk + ']', kind: 'w',
              before: net.W[ul][uj][uk], grad: bgUpd.dW[ul][uj][uk],
              after: net.W[ul][uj][uk] - lr * bgUpd.dW[ul][uj][uk]
            });
          }
        }
        for (var ub2 = 0; ub2 < net.b[ul].length; ub2++) {
          updRows.push({
            name: 'b' + (ul + 1) + '[' + ub2 + ']', kind: 'b',
            before: net.b[ul][ub2], grad: bgUpd.db[ul][ub2],
            after: net.b[ul][ub2] - lr * bgUpd.db[ul][ub2]
          });
        }
      }
      for (var l2 = 0; l2 < L; l2++) {
        for (var j2 = 0; j2 < net.W[l2].length; j2++) {
          for (var k2 = 0; k2 < net.W[l2][j2].length; k2++) {
            net.W[l2][j2][k2] -= lr * bgUpd.dW[l2][j2][k2];
          }
        }
        for (var k3 = 0; k3 < net.b[l2].length; k3++) net.b[l2][k3] -= lr * bgUpd.db[l2][k3];
      }
      push({
        phase: 'upd', scope: 'all',
        title: '第 ' + (2 * L + 5) + ' 步：按梯度挪一步',
        badge: 'η = ' + fmt(lr, 4) + '　批损失 ' + fmt(bgUpd.loss, 6),
        netBefore: netBefore,
        batchLoss: bgUpd.loss,
        updRows: updRows,
        note: '全部 ' + paramCount(net) + ' 个参数同时更新：`w ← w − η·∂L/∂w`。\n\n' +
          '**注意这里用的是整批样本的平均梯度**（前面逐步展开时用的是第一个样本，' +
          '那是为了讲清每一步怎么算）。真实训练里要么用整批、要么用一小撮随机样本，' +
          '很少真的一个样本更新一次 —— 那样噪声太大。\n\n' +
          'η = ' + fmt(lr, 4) + ' 是学习率。它和学习目标的关系是**有量纲**的：' +
          '损失函数换个尺度，最优的 η 也跟着变。\n\n' +
          '下面是接下来 ' + epochs + ' 轮训练的损失曲线。'
      });

      /* ---------- 训练循环 ---------- */
      var curve = [];
      for (var e = 1; e <= epochs; e++) {
        var gg = batchGrad(net, X, Y, lossKey);
        for (var tl = 0; tl < L; tl++) {
          for (var tj = 0; tj < net.W[tl].length; tj++) {
            for (var tk = 0; tk < net.W[tl][tj].length; tk++) {
              net.W[tl][tj][tk] -= lr * gg.dW[tl][tj][tk];
            }
          }
          for (var tb = 0; tb < net.b[tl].length; tb++) net.b[tl][tb] -= lr * gg.db[tl][tb];
        }
        curve.push(gg.loss);

        if (e % logEvery === 0 || e === epochs) {
          var preds = X.map(function (xx) {
            return forward(net, xx).a[L].slice();
          });
          push({
            phase: 'epoch', scope: 'all',
            ep: e,
            batchLoss: gg.loss,
            curve: curve.slice(),
            preds: preds,
            note: '第 ' + e + ' 轮。批损失 ' + fmt(gg.loss, 6) + '。\n\n' +
              '各样本的预测（共 ' + X.length + ' 个）：' + X.map(function (xx, ii) {
                return '`[' + xx.join(',') + '] → ' +
                  preds[ii].map(function (v) { return fmt(v, 4); }).join('/') + '`';
              }).join('　')
          });
        }
      }

      push({
        phase: 'end', scope: 'all',
        title: '结论：训练结束',
        badge: epochs + ' 轮之后 批损失 ' + fmt(curve[curve.length - 1], 6),
        batchLoss: curve[curve.length - 1],
        curve: curve.slice(),
        finalNet: clone(net),
        preds: X.map(function (xx) { return forward(net, xx).a[L].slice(); }),
        note: endNote(key, curve, X, Y, net, L)
      });
    } else {
      /* 不训练的算例（单神经元、手算演示）就到此为止 */
      push({
        phase: 'end', scope: 'one',
        title: '结论：一次完整的前向 + 反向',
        badge: '损失 ' + fmt(LOSS[lossKey].f(c0.a[L], y0), 6),
        note: '这一个算例的全部意义在于：**每一步的每一个数都能手算核对**。\n\n' +
          '前向：`z = Σ wᵢxᵢ + b`，`a = σ(z)`，`L = −ln a`。\n' +
          '反向：`δ = a − y`，`∂L/∂w = δ·x`，`∂L/∂b = δ`。\n\n' +
          '把这四行和页面上显示的数逐个对一遍，' +
          '「反向传播」这件事就没有任何神秘感了 —— ' +
          '它只是链式法则，一步一步往回算而已。'
      });
    }

    return {
      frames: frames,
      result: {
        key: key,
        sizes: P.sizes.slice(),
        acts: net.acts.slice(),
        lossKey: lossKey, lossName: LOSS[lossKey].name,
        lr: lr, epochs: epochs,
        params: paramCount(net),
        layers: L,
        frameCount: frames.length,
        firstLoss: firstBatchLoss,
        finalLoss: epochs > 0
          ? frames.filter(function (x) { return x.phase === 'epoch'; }).slice(-1)[0].batchLoss
          : LOSS[lossKey].f(c0.a[L], y0),
        checkWorst: worstRow.err,
        checkWorstAt: worstRow.name
      }
    };
  }

  /* ==========================================================================
     9. 帧文案
     ========================================================================== */
  function endNote(key, curve, X, Y, net, L) {
    var first = curve[0], last = curve[curve.length - 1];
    var drop = first > 0 ? (1 - last / first) * 100 : 0;
    var head = '批损失从 ' + fmt(first, 6) + ' 降到 ' + fmt(last, 6) +
      '，一共降了 **' + drop.toFixed(1) + '%**。';

    if (key === 'xor') {
      return head + '\n\nXOR 学没学会，看的是**四个样本各自的预测**：' +
        '正确的解应该让 `[0,0]` 和 `[1,1]` 的输出趋近 0、' +
        '`[0,1]` 和 `[1,0]` 趋近 1。\n\n' +
        '值得盯住的是训练**刚开始**那一段：两个隐藏神经元的输出几乎一模一样，' +
        '它们的权重也在同步变化。只有当两个神经元**分化**开来、' +
        '各自负责一条不同的分界线，XOR 才可能被分开。\n\n' +
        '这也是一个常用的经验：隐藏层如果所有神经元都做同一件事，' +
        '那这个隐藏层白加了 —— 它等价于一个神经元。';
    }
    if (key === 'relu') {
      return head + '\n\nReLU 网络里有一件事值得专门看：' +
        '**哪些神经元的 δ 精确等于 0**。\n\n' +
        'z < 0 的神经元，激活导数是 0，于是 `δ = (Wᵀδ_next) ⊙ 0 = 0` —— ' +
        '不是「很小」，是**严格为零**。这些神经元完全收不到梯度，' +
        '在当前这批数据上也就永远学不动了。\n\n' +
        '这就是「神经元死亡」。它不是 bug，是 ReLU 的固有性质；' +
        'Leaky ReLU、ELU 这些变体就是为了让负半轴漏一点梯度出去。';
    }
    if (key === 'softmax') {
      return head + '\n\n多分类这里最值得记的是**输出层 δ 的化简**：' +
        '`δ = ŷ − y`，和 Sigmoid 二分类长得一模一样。\n\n' +
        '为什么？因为 Softmax 是把一组实数映射到**概率单纯形**上的' +
        '指数族分布，交叉熵是它对应的对数似然。' +
        '指数族的「自然参数」和「充分统计量」在这种搭配下会把 Jacobian ' +
        '和 ∂L/∂a 完全对消掉 —— 这不是巧合，是一个可以证明的一般结论。\n\n' +
        '所以下次看到一个分类网络的输出层，你不会觉得它是「随便选的」：' +
        '它被选成这样，正是因为反向传播在这里最干净。';
    }
    if (key === 'deep') {
      return head + '\n\n四层网络最该看的是**每一层 δ 的模长**：' +
        '从输出层往回走，它是一路缩水还是保持量级？\n\n' +
        '这个网络用的是 ReLU，所以 δ 只会被权重缩放，不会有额外的衰减因子。' +
        '如果把隐藏层的激活换成 Sigmoid，每往回走一层就多乘一个 ≤0.25 的系数，' +
        '四层下来梯度量级会差好几个数量级 —— 那就是「梯度消失」在数值上的样子。\n\n' +
        '残差连接、Batch Normalization、更好的初始化，' +
        '全都是为了不让这个乘积一路缩下去。';
    }
    return head + '\n\n训练曲线在页面上可以逐帧看：早期降得最快，' +
      '之后就越来越平 —— 这是梯度下降的典型形状，' +
      '不是「卡住了」，只是接近极小点时光靠梯度已经挪不动多少了。';
  }

  root.CpNnEngine = {
    run: run,
    checkFrame: checkFrame,
    PRESETS: PRESETS,
    ACT: ACT,
    LOSS: LOSS,
    actKeys: Object.keys(ACT),
    lossKeys: Object.keys(LOSS),
    makeNet: makeNet,
    forward: forward,
    backward: backward,
    batchGrad: batchGrad,
    batchLoss: batchLoss,
    numGradOne: numGradOne,
    paramList: paramList,
    paramCount: paramCount,
    softmax: softmax,
    sig: sig,
    fmt: fmt
  };

})(typeof window !== 'undefined' ? window : this);

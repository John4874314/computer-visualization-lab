/**
 * ============================================================================
 * 引擎④：经典算法（K-means / 决策树 / KNN / 逻辑回归）
 * ============================================================================
 * 前三个引擎讲的是「连续数值怎么被层层变换」；这一块换成四种更古典的思路。
 * 它们有一个共同点：**每一步都能用一句话说清在干什么** ——
 * 而这恰好是最适合逐帧演示的类型。
 *
 *   K-means   交替做两件事：把点分给最近的簇心、把簇心挪到所属点的中心。
 *             两件事各自都很平凡，交替下去却能收敛。
 *   ID3/CART  对每个特征试着分一次，看谁分完「纯度」提升最多，选它。
 *             纯度用信息熵或基尼指数衡量，两者只差一个对数。
 *   KNN       根本不做「训练」。要预测一个新点，就去数它最近的 K 个邻居
 *             都是什么类。
 *   逻辑回归  还是梯度下降，只是输出过了一个 Sigmoid ——
 *             于是模型从「一条直线」变成「一个概率」，决策边界仍是直线。
 *
 * 每个 phase 的帧结构独立，但共同遵守一条：**帧里带够数据，让自检能
 * 用另一条路径把每一步重新算一遍**。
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
    if (typeof v !== 'string' && isNaN(v)) return 'NaN';
    if (typeof v !== 'string' && !isFinite(v)) return v > 0 ? '+∞' : '−∞';
    var a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-4) && typeof v === 'number') return v.toExponential(1);
    return String(Number(Number(v).toFixed(d === undefined ? 3 : d)));
  }

  /** 平方欧氏距离。全程用它比较，最后再开方 —— 少开很多次根，也少一层浮点误差 */
  function dist2(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - b[i]) * (a[i] - b[i]);
    return s;
  }

  function dist(a, b) { return Math.sqrt(dist2(a, b)); }

  /* ==========================================================================
     1. K-means
     ==========================================================================
     算法只有两句话，交替执行：
       分配：每个点归给它**最近的**那个簇心；
       更新：每个簇心挪到**它名下所有点的平均值**。
     就这么两件事，交替下去一定会停 —— 但停下来只是「局部最优」，
     换个初始簇心可能落到完全不同的分组上。

     一个容易被忽略的细节：**分配时用的是移动前的簇心，不是移动后的**。
     这两步的顺序不能颠倒，否则「收敛」这件事就没有保证。
     ========================================================================== */

  /** 把一个点分给最近的簇心。并列时取编号小的，保证结果可复现。 */
  function nearestCentroid(p, cents) {
    var best = 0, bd = dist2(p, cents[0]);
    for (var i = 1; i < cents.length; i++) {
      var d = dist2(p, cents[i]);
      if (d < bd) { bd = d; best = i; }
    }
    return { c: best, d2: bd };
  }

  /** 一次分配：返回每个点归属的簇编号，以及每个点的距离 */
  function kmeansAssign(pts, cents) {
    return pts.map(function (p) { return nearestCentroid(p, cents); });
  }

  /** 一次更新：每个簇心挪到名下点的平均值。空簇保持原位不动。 */
  function kmeansUpdate(pts, cents, assign) {
    var K = cents.length, dim = pts[0].length;
    var sum = [], cnt = [];
    for (var k = 0; k < K; k++) {
      sum.push(new Array(dim).fill(0));
      cnt.push(0);
    }
    pts.forEach(function (p, i) {
      var c = assign[i].c;
      cnt[c]++;
      for (var d = 0; d < dim; d++) sum[c][d] += p[d];
    });
    return {
      cents: cents.map(function (c, k) {
        if (!cnt[k]) return c.slice();          /* 空簇：没有点归它，位置不动 */
        return sum[k].map(function (s) { return s / cnt[k]; });
      }),
      count: cnt,
      sum: sum
    };
  }

  /** 目标函数（簇内平方和）。它每一轮都该单调不增 —— 这是一条硬判据。 */
  function kmeansInertia(pts, cents, assign) {
    var s = 0;
    pts.forEach(function (p, i) { s += assign[i].d2; });
    return s;
  }

  /* ==========================================================================
     2. 纯度指标：熵、信息增益、基尼
     ==========================================================================
     决策树每一次分裂都在问：「用这个特征分完之后，标签是不是更齐了？」
     「更齐」要有个数，于是有了两个只差一点点的指标：

       熵      H = −Σ pᵢ·log₂ pᵢ          （ID3 用）
       基尼    G = 1 − Σ pᵢ²              （CART 用）

     两者形状很像，都在「只有一类」时取 0、在「均匀分布」时最大。
     区别是熵带对数、计算略贵，而且对接近 0 的概率更敏感；
     基尼全是平方，快，而且不用定 log 的底。
     ========================================================================== */
  function countsOf(labels) {
    var m = {}, order = [];
    labels.forEach(function (v) {
      if (m[v] === undefined) { m[v] = 0; order.push(v); }
      m[v]++;
    });
    return order.map(function (k) { return { label: k, n: m[k] }; });
  }

  function entropy(labels) {
    if (!labels.length) return 0;
    var cs = countsOf(labels), n = labels.length, h = 0;
    cs.forEach(function (c) {
      var p = c.n / n;
      if (p > 0) h -= p * Math.log2(p);
    });
    return h;
  }

  function gini(labels) {
    if (!labels.length) return 0;
    var cs = countsOf(labels), n = labels.length, g = 1;
    cs.forEach(function (c) {
      var p = c.n / n;
      g -= p * p;
    });
    return g;
  }

  /** 把样本按某个特征的不同取值拆成若干组 */
  function partition(rows, featIdx) {
    var groups = {}, order = [];
    rows.forEach(function (r) {
      var v = r.x[featIdx];
      if (groups[v] === undefined) { groups[v] = []; order.push(v); }
      groups[v].push(r);
    });
    return order.map(function (v) { return { value: v, rows: groups[v] }; });
  }

  /**
   * 评估用某个特征分裂的好坏。
   * 指标本身算的是「子集的加权平均纯度」，增益 = 父纯度 − 这个加权平均。
   * 权重不能丢：如果分完之后某个子集只剩 1 个样本，它当然「纯」，
   * 但那说明不了什么 —— 乘上它的占比才是公平的评价。
   */
  function scoreSplit(rows, featIdx, metric) {
    var parents = rows.map(function (r) { return r.y; });
    var base = metric === 'gini' ? gini(parents) : entropy(parents);
    var groups = partition(rows, featIdx);
    var n = rows.length, weighted = 0;
    var parts = groups.map(function (g) {
      var lab = g.rows.map(function (r) { return r.y; });
      var imp = metric === 'gini' ? gini(lab) : entropy(lab);
      weighted += (g.rows.length / n) * imp;
      return {
        value: g.value, n: g.rows.length, impurity: imp,
        counts: countsOf(lab),
        rows: g.rows            /* 建树时要用它继续往下递归；进帧前会被剥掉 */
      };
    });
    return { feat: featIdx, base: base, weighted: weighted, gain: base - weighted, groups: parts };
  }

  /**
   * 递归建树（深度上限 maxDepth，防止样本太少时无限分下去）。
   * 每个节点有两种停法：样本已经纯了，或者没有特征还能分了。
   */
  function buildTree(rows, featNames, metric, maxDepth, depth) {
    depth = depth || 0;
    var labels = rows.map(function (r) { return r.y; });
    var cs = countsOf(labels);
    var node = {
      n: rows.length, depth: depth,
      counts: cs.map(function (c) { return { label: c.label, n: c.n }; }),
      impurity: metric === 'gini' ? gini(labels) : entropy(labels),
      label: cs.reduce(function (a, b) { return b.n > a.n ? b : a; }, cs[0]).label,
      leaf: false, kids: [], splitFeat: -1, splitVal: null,
      candidates: []
    };

    if (cs.length <= 1 || depth >= maxDepth) {
      node.leaf = true;
      node.stopWhy = cs.length <= 1 ? '这个节点里的样本标签已经全一样了' : '到了设定的最大深度';
      return node;
    }

    /* 把每个特征都试一遍 —— 这一轮的所有候选都要记下来，页面上要摆出来看 */
    var scored = featNames.map(function (fname, fi) {
      return scoreSplit(rows, fi, metric);
    });
    node.candidates = scored.map(function (s) {
      return {
        feat: s.feat, featName: featNames[s.feat],
        base: s.base, weighted: s.weighted, gain: s.gain,
        groups: s.groups.map(function (g) {
          /* 只留统计量。原始行不进帧 —— 页面不需要，自检也从 rowIdx 重新取 */
          return { value: g.value, n: g.n, impurity: g.impurity, counts: g.counts };
        })
      };
    });

    var best = scored.reduce(function (a, b) { return b.gain > a.gain ? b : a; }, scored[0]);
    if (!(best.gain > 1e-12)) {
      node.leaf = true;
      node.stopWhy = '所有特征带来的纯度提升都接近 0，再分下去没有意义';
      return node;
    }

    node.splitFeat = best.feat;
    node.splitVal = best.groups.map(function (g) { return g.value; });
    node.kids = best.groups.map(function (g) {
      var kid = buildTree(g.rows, featNames, metric, maxDepth, depth + 1);
      kid.onValue = g.value;
      kid.fromFeat = featNames[best.feat];
      return kid;
    });
    return node;
  }

  /* ==========================================================================
     3. KNN
     ==========================================================================
     它和别的方法最大的区别是：**没有「训练」这一步**。
     整个「模型」就是你手上那堆训练样本，原封不动地留着。
     要预测一个新点，就去数它最近的 K 个邻居的类别，谁多听谁的。

     三个必须说清的地方：
       · K 是超参数，不是学出来的；
       · K 取 1 时对噪声极其敏感 —— 一个标错的点就能在它周围划出一块飞地；
       · 距离必须**先算出来再排序**，别在排序里现算（同距离的点顺序会飘）。
     ========================================================================== */
  function knnQuery(pts, labels, q, K) {
    var ds = pts.map(function (p, i) {
      return { i: i, x: p, label: labels[i], d: dist(p, q), d2: dist2(p, q) };
    });
    /* 先按距离、再按原始下标排序 —— 保证同距离时顺序稳定，结果可复现 */
    ds.sort(function (a, b) { return a.d - b.d || a.i - b.i; });

    var top = ds.slice(0, Math.min(K, ds.length));
    var votes = {};
    top.forEach(function (t) {
      votes[t.label] = (votes[t.label] || 0) + 1;
    });
    var keys = Object.keys(votes);
    var best = keys.reduce(function (a, b) { return votes[b] > votes[a] ? b : a; }, keys[0]);
    var tied = keys.filter(function (k) { return votes[k] === votes[best]; });

    return {
      sorted: ds, neighbors: top, votes: votes,
      predict: best, tied: tied.length > 1, tiedLabels: tied.length > 1 ? tied : null,
      K: Math.min(K, ds.length)
    };
  }

  /* ==========================================================================
     4. 逻辑回归
     ==========================================================================
     模型就一行：`p = σ(w·x + b)`。
     损失是二元交叉熵，梯度有一个非常干净的形式：
         ∂L/∂w = (p − y)·x        ∂L/∂b = (p − y)
     和前面神经网络里输出层的 δ 是同一个东西 —— 因为**逻辑回归本来
     就是一个没有隐藏层的单神经元网络**。

     决策边界是 `w·x + b = 0`，也就是一条直线。
     注意：模型学的是一条**直线**，把直线变成概率的是 Sigmoid；
     Sigmoid 不会把边界掰弯。
     ========================================================================== */
  function sigmoid(z) {
    if (z >= 0) { var e = Math.exp(-z); return 1 / (1 + e); }
    var e2 = Math.exp(z);
    return e2 / (1 + e2);
  }

  function logregPredict(w, b, x) {
    var z = b;
    for (var i = 0; i < w.length; i++) z += w[i] * x[i];
    return { z: z, p: sigmoid(z) };
  }

  function logregLoss(w, b, X, Y) {
    var s = 0;
    X.forEach(function (x, i) {
      var p = logregPredict(w, b, x).p;
      var y = Y[i];
      s += -(y * Math.log(Math.max(p, 1e-12)) + (1 - y) * Math.log(Math.max(1 - p, 1e-12)));
    });
    return s / X.length;
  }

  function logregGrad(w, b, X, Y) {
    var gw = new Array(w.length).fill(0), gb = 0;
    X.forEach(function (x, i) {
      var p = logregPredict(w, b, x).p;
      var dy = p - Y[i];
      for (var d = 0; d < w.length; d++) gw[d] += dy * x[d];
      gb += dy;
    });
    var n = X.length;
    return { gw: gw.map(function (v) { return v / n; }), gb: gb / n };
  }

  /** 数值梯度：只调 logregLoss，一个符号都不碰上面的公式 */
  function logregNumGrad(w, b, X, Y, which, idx) {
    var h = 1e-5;
    var old;
    if (which === 'b') old = b;
    else old = w[idx];

    if (which === 'b') b = old + h; else w[idx] = old + h;
    var lp = logregLoss(w, b, X, Y);
    if (which === 'b') b = old - h; else w[idx] = old - h;
    var lm = logregLoss(w, b, X, Y);
    if (which === 'b') b = old; else w[idx] = old;

    return (lp - lm) / (2 * h);
  }

  /* ====== 段一结束，续段二（checkFrame / PRESETS / run / 导出） ====== */
  /* ==========================================================================
     5. 数据集
     ==========================================================================
     全部用**确定性伪随机**（线性同余）生成。同一份代码每次跑出来的点必须
     一模一样 —— 否则自检对不上、截图也没法复现，演示就失去了意义。
     ========================================================================== */
  function makeRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /** 标准正态：Box–Muller */
  function gauss(rng) {
    var u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** 从数据点里等概率挑 K 个不重复的下标当初始簇心（Forgey 法的简化版） */
  function initCentroids(pts, K, seed) {
    var rng = makeRng(seed === undefined ? 99 : seed);
    var idx = [], used = {};
    var guard = 0;
    while (idx.length < K && idx.length < pts.length && guard++ < 10000) {
      var j = Math.floor(rng() * pts.length);
      if (!used[j]) { used[j] = 1; idx.push(j); }
    }
    return idx.map(function (j) { return pts[j].slice(); });
  }

  var DATASETS = {
    /** 三团高斯点：K-means 最擅长的形状 —— 各向同性、大小相近 */
    blobs: function () {
      var rng = makeRng(20260930);
      var cs = [[1.6, 1.8], [4.8, 1.5], [3.1, 4.5]];
      var pts = [], labels = [];
      cs.forEach(function (c, k) {
        for (var i = 0; i < 24; i++) {
          pts.push([c[0] + gauss(rng) * 0.52, c[1] + gauss(rng) * 0.52]);
          labels.push(k);
        }
      });
      return { pts: pts, labels: labels, K: 3, dim: 2, truth: cs };
    },

    /** 长条形：故意拉长，好让「只按距离分」这件事露出短板 */
    stretched: function () {
      var rng = makeRng(4242);
      var cs = [[1.8, 3.2], [5.2, 3.0], [3.5, 1.2]];
      var pts = [], labels = [];
      cs.forEach(function (c, k) {
        for (var i = 0; i < 22; i++) {
          pts.push([c[0] + gauss(rng) * (k === 2 ? 1.15 : 0.4),
                    c[1] + gauss(rng) * (k === 2 ? 0.4 : 1.05)]);
          labels.push(k);
        }
      });
      return { pts: pts, labels: labels, K: 3, dim: 2, truth: cs };
    },

    /**
     * 两个月牙：一个上凸、一个下凹，两端**互相咬合**。
     * 这是「线性不可分」的经典形状 —— 任何一条直线都会被咬住。
     * 注意别把它写成上下分离的两个半圆：那样一条水平线就能切开，
     * 这个例子也就失去意义了（逻辑回归会轻松拿到 98% 准确率，成了假象）。
     */
    moons: function () {
      var rng = makeRng(7), pts = [], labels = [], i, t;
      for (i = 0; i < 30; i++) {
        t = Math.PI * i / 29;
        pts.push([3.20 + 1.25 * Math.cos(t) + gauss(rng) * 0.07,
                  2.60 + 1.25 * Math.sin(t) + gauss(rng) * 0.07]);
        labels.push(0);
      }
      for (i = 0; i < 30; i++) {
        t = Math.PI * i / 29;
        pts.push([3.20 - 1.25 * Math.cos(t) + gauss(rng) * 0.07,
                  2.15 - 1.25 * Math.sin(t) + gauss(rng) * 0.07]);
        labels.push(1);
      }
      return { pts: pts, labels: labels, K: 2, dim: 2 };
    },

    /**
     * 月牙 + 三个被标错的点。
     * 这是专门为了暴露 K=1 的毛病做的：一个错标点会在它周围圈出一块「飞地」，
     * 留一法下连它的邻居也跟着被判错。K 大一些时，投票能把这个噪声淹掉。
     * 干净数据上 K=1 和 K=5 的留一错分率都是 0 —— 那样看不出任何差别。
     */
    moonsNoisy: function () {
      var d = DATASETS.moons();
      /* 挑咬合处和密集区的点 —— 那里的邻居最多，一个错标点能带偏一大片 */
      d.noisyAt = [0, 15, 29, 30, 45, 59];
      d.noisyAt.forEach(function (i) { d.labels[i] = 1 - d.labels[i]; });
      return d;
    },

    /**
     * 同心圆：内圈外圈，中心重合。任何一条直线都切不开 —— 这是逻辑回归的极限。
     * 注意角度是**随机取**的，不是均匀分布：完全均匀对称时，w=0 处梯度会
     * 精确为 0，模型被浮点噪声推着走，损失反而上升，那个现象是数值退化，
     * 不是算法行为。取随机角度让「最好的直线」明确存在，不降反升才说明问题。
     */
    circles: function () {
      var rng = makeRng(31), pts = [], labels = [], i, a, r;
      for (i = 0; i < 40; i++) {
        a = 2 * Math.PI * rng();
        r = 1.05 + gauss(rng) * 0.10;
        pts.push([3.2 + r * Math.cos(a), 3.2 + r * Math.sin(a)]); labels.push(0);
      }
      for (i = 0; i < 40; i++) {
        a = 2 * Math.PI * rng();
        r = 2.5 + gauss(rng) * 0.11;
        pts.push([3.2 + r * Math.cos(a), 3.2 + r * Math.sin(a)]); labels.push(1);
      }
      return { pts: pts, labels: labels, K: 2, dim: 2 };
    },

    /** 四个角上的点，对角同类 —— 线性模型的天敌（和神经网络里的 XOR 同一个坑） */
    xor4: function () {
      return {
        pts: [[1, 1], [1, 5], [5, 1], [5, 5], [3, 3]],
        labels: [0, 1, 1, 0, 0],
        K: 2, dim: 2
      };
    },

    /** 一维可分：逻辑回归的「送分题」，用来对照「它到底在学什么」 */
    linear2: function () {
      var rng = makeRng(1234), pts = [], labels = [], i;
      for (i = 0; i < 24; i++) {
        pts.push([0.6 + gauss(rng) * 0.55, 0.6 + gauss(rng) * 0.55]); labels.push(0);
      }
      for (i = 0; i < 24; i++) {
        pts.push([3.4 + gauss(rng) * 0.55, 3.4 + gauss(rng) * 0.55]); labels.push(1);
      }
      return { pts: pts, labels: labels, K: 2, dim: 2 };
    }
  };

  /* 决策树需要的是「带离散特征的表格」，形状和数据点不一样，单独造一批 */
  var TABLES = {
    /**
     * 天気 → 是否出门。经典的 ID3 教科书例子，改成中文特征名。
     * 四个特征，取值都不多，正好能让人手算一遍验证。
     */
    weather: function () {
      var fn = ['天气', '温度', '湿度', '风力'];
      var rows = [
        { x: ['晴', '热', '高', '弱'], y: '否' },
        { x: ['晴', '热', '高', '强'], y: '否' },
        { x: ['阴', '热', '高', '弱'], y: '是' },
        { x: ['雨', '中', '高', '弱'], y: '是' },
        { x: ['雨', '凉', '正常', '弱'], y: '是' },
        { x: ['雨', '凉', '正常', '强'], y: '否' },
        { x: ['阴', '凉', '正常', '强'], y: '是' },
        { x: ['晴', '中', '高', '弱'], y: '否' },
        { x: ['晴', '凉', '正常', '弱'], y: '是' },
        { x: ['雨', '中', '正常', '弱'], y: '是' },
        { x: ['晴', '中', '正常', '强'], y: '是' },
        { x: ['阴', '中', '高', '强'], y: '是' },
        { x: ['阴', '热', '正常', '弱'], y: '是' },
        { x: ['雨', '中', '高', '强'], y: '否' }
      ];
      return { featNames: fn, rows: rows, metric: 'entropy', maxDepth: 4 };
    },

    /**
     * 蘑菇可食性：三层结构，故意造得很干净 ——
     *   气味：强特征。腥臭 → 一律有毒；杏仁 → 一律可食。
     *   菌盖：弱特征。只在「无味」那一支里还有区分力。
     *   斑点：纯噪声，和信息完全无关，增益恰好是 0。
     * 这样看树会不会把一次分裂机会浪费在噪声特征上。
     */
    mushroom: function () {
      var fn = ['气味', '菌盖', '斑点'];
      var rows = [
        { x: ['腥臭', '红', '有'], y: '否' },
        { x: ['腥臭', '褐', '无'], y: '否' },
        { x: ['腥臭', '白', '有'], y: '否' },
        { x: ['腥臭', '红', '无'], y: '否' },
        { x: ['杏仁', '红', '有'], y: '是' },
        { x: ['杏仁', '褐', '无'], y: '是' },
        { x: ['杏仁', '白', '有'], y: '是' },
        { x: ['杏仁', '红', '无'], y: '是' },
        { x: ['无味', '红', '有'], y: '否' },
        { x: ['无味', '褐', '无'], y: '是' },
        { x: ['无味', '白', '有'], y: '是' },
        { x: ['无味', '红', '无'], y: '否' }
      ];
      return { featNames: fn, rows: rows, metric: 'entropy', maxDepth: 3 };
    },

    /** 用基尼指数的同一张表：验证「换个指标，树形会不会变」 */
    weatherGini: function () {
      var t = TABLES.weather();
      t.metric = 'gini';
      return t;
    }
  };
  /* ==========================================================================
     6. K-means 的逐帧过程
     ==========================================================================
     帧按「交替」的节奏排：
       setup  →  assign  →  update  →  assign  →  update  →  …  →  end
     分配帧里簇心是**没动过的**，更新帧里簇心是**刚挪过的** ——
     页面上把这两件事分开画，才看得出「先定归属、再挪位置」的先后关系。
     ========================================================================== */
  function runKmeans(preset, push, ctx) {
    var ds = DATASETS[preset.ds]();
    var pts = ds.pts, K = preset.K || ds.K;
    var cents = initCentroids(pts, K, preset.seed);
    var maxIter = preset.maxIter || 14;

    ctx.dataset = ds;
    ctx.K = K;
    ctx.initCents = clone(cents);

    var prevAssign = null, prevInertia = Infinity;
    var it = 0, converged = false, changedCount = -1;

    /* --- 起始帧：只有点和初始簇心，还没有任何归属 --- */
    push({
      phase: 'setup', it: 0, dsName: preset.ds,
      pts: clone(pts), labels: ds.labels.slice(),
      cents: clone(cents), assign: null,
      inertia: null, prevInertia: null, count: null,
      changed: null, changedCount: null, converged: false,
      note: '初始簇心是从数据里随手挑的 ' + K + ' 个点。挑得不好，最后可能分错。'
    });

    for (it = 1; it <= maxIter; it++) {
      /* ---- 第一步：把每个点分给最近的簇心（簇心此刻还没动） ---- */
      var assign = kmeansAssign(pts, cents);
      var inertia = kmeansInertia(pts, cents, assign);

      changedCount = 0;
      if (prevAssign) {
        assign.forEach(function (a, i) { if (a.c !== prevAssign[i].c) changedCount++; });
      } else {
        changedCount = pts.length;
      }
      var changed = changedCount > 0;

      push({
        phase: 'assign', it: it, dsName: preset.ds,
        pts: clone(pts), labels: ds.labels.slice(),
        cents: clone(cents), assign: clone(assign),
        inertia: inertia, prevInertia: prevInertia === Infinity ? null : prevInertia,
        count: countByAssign(assign, K),
        changed: changed, changedCount: changedCount, converged: false,
        note: '分配：每个点归到离它最近的簇心。'
      });

      /* ---- 第二步：每个簇心挪到名下点的平均值 ---- */
      var upd = kmeansUpdate(pts, cents, assign);
      var moved = 0;
      for (var k = 0; k < K; k++) moved = Math.max(moved, dist(upd.cents[k], cents[k]));

      push({
        phase: 'update', it: it, dsName: preset.ds,
        pts: clone(pts), labels: ds.labels.slice(),
        cents: clone(upd.cents), centsPrev: clone(cents),
        assign: clone(assign),
        sum: clone(upd.sum), count: upd.count.slice(),
        moved: moved, maxMoved: moved,
        inertia: inertia, prevInertia: prevInertia === Infinity ? null : prevInertia,
        changed: changed, changedCount: changedCount, converged: false,
        note: '更新：簇心挪到名下所有点的重心。这一轮里归属没变的点有 ' +
              (pts.length - changedCount) + ' 个。'
      });

      cents = upd.cents;
      prevInertia = inertia;
      prevAssign = assign;

      /* 收敛判据：所有点的归属都不再变化 */
      if (!changed) { converged = true; break; }
    }

    /* 收尾：再算一次最终的归属与目标函数，作为终点帧 */
    var finalAssign = kmeansAssign(pts, cents);
    var finalInertia = kmeansInertia(pts, cents, finalAssign);
    push({
      phase: 'end', it: it, dsName: preset.ds,
      pts: clone(pts), labels: ds.labels.slice(),
      cents: clone(cents), assign: clone(finalAssign),
      count: countByAssign(finalAssign, K),
      inertia: finalInertia, prevInertia: prevInertia,
      converged: converged, hitMaxIter: !converged && it > maxIter,
      lastChangedCount: changedCount,
      note: converged
        ? '第 ' + (it - 1) + ' 轮起归属不再变化 —— 收敛。但这是局部最优，换个初始簇心可能落到别的分组。'
        : '跑到最大轮数仍未收敛（本例不应该发生）。'
    });

    return { converged: converged, inertia: finalInertia, cents: cents, clusters: finalAssign };
  }

  function countByAssign(assign, K) {
    var c = new Array(K).fill(0);
    assign.forEach(function (a) { c[a.c]++; });
    return c;
  }
  /* ==========================================================================
     7. 决策树的逐帧过程
     ==========================================================================
     建树是递归的，但演示不能递归地播 —— 所以先把整棵树**一次性建好**，
     再按前序展开的顺序切成帧：
       第 k 帧只揭示「第 k 个内部节点选了哪个特征、为什么选它」，
       其余的树枝保持灰色未展开状态。
     帧里带的是**扁平化的树骨架**（数组），页面照着数组画就行，不用递归。
     ========================================================================== */

  /** 把树的每个节点对应到它拿到的那些行 —— 按 splitFeat 重新分一遍，独立于建树过程 */
  function assignRows(node, rows) {
    node.rowIdx = rows.map(function (r) { return r.i; });
    if (node.leaf || !node.kids.length) return;
    var groups = partition(rows, node.splitFeat);
    node.kids.forEach(function (kid, gi) {
      assignRows(kid, groups[gi].rows);
    });
  }

  /** 深度优先把树摊平成数组，顺便给每个节点算出稳定的 path 字符串 */
  function indexTree(root, featNames) {
    var flat = [], leaves = [];
    (function walk(nd, path, parentPath, depth, onValue, fromFeat) {
      var rec = {
        path: path, parentPath: parentPath, depth: depth, onValue: onValue, fromFeat: fromFeat,
        n: nd.n, impurity: nd.impurity, label: nd.label, leaf: nd.leaf,
        stopWhy: nd.stopWhy || null,
        splitFeatIdx: nd.splitFeat,
        splitFeat: nd.splitFeat >= 0 ? featNames[nd.splitFeat] : null,
        splitVals: nd.splitVal ? nd.splitVal.slice() : null,
        counts: clone(nd.counts), rowIdx: (nd.rowIdx || []).slice(),
        kids: [], candidates: clone(nd.candidates || [])
      };
      flat.push(rec);
      if (nd.leaf) leaves.push(path);
      (nd.kids || []).forEach(function (kid, i) {
        var kp = path + '/' + i;
        rec.kids.push(kp);
        walk(kid, kp, path, depth + 1, kid.onValue, featNames[nd.splitFeat]);
      });
    })(root, 'root', null, 0, undefined, undefined);
    return { flat: flat, leaves: leaves, byPath: byPathMap(flat) };
  }

  function byPathMap(flat) {
    var m = {};
    flat.forEach(function (n) { m[n.path] = n; });
    return m;
  }

  function runTree(preset, push, ctx) {
    var t = TABLES[preset.table]();
    var featNames = t.featNames;
    var metric = preset.metric || t.metric;
    var maxDepth = preset.maxDepth !== undefined ? preset.maxDepth : t.maxDepth;
    var rows = t.rows.map(function (r, i) { return { i: i, x: r.x, y: r.y }; });

    ctx.table = { rows: rows, featNames: featNames, metric: metric, maxDepth: maxDepth };
    ctx.metricName = metric === 'gini' ? '基尼指数' : '信息熵';

    var root = buildTree(rows, featNames, metric, maxDepth, 0);
    assignRows(root, rows);
    var idx = indexTree(root, featNames);
    ctx.tree = root;
    ctx.index = idx;

    var tableRows = rows.map(function (r) { return { x: r.x.slice(), y: r.y }; });

    push({
      phase: 'setup', dsName: preset.ds, metric: metric,
      featNames: featNames.slice(), rows: clone(tableRows),
      tree: clone(idx.flat), opened: [], focus: null,
      candidates: null, chosen: null,
      rootImpurity: root.impurity,
      note: metric === 'gini'
        ? '准备建树。判据用基尼指数：G = 1 − Σpᵢ²，只有一类时为 0。'
        : '准备建树。判据用信息熵：H = −Σpᵢ·log₂pᵢ，只有一类时为 0。'
    });

    /* 前序遍历所有内部节点，每个出一帧 */
    var internals = idx.flat.filter(function (n) { return !n.leaf; });
    var opened = [];

    internals.forEach(function (nd, k) {
      opened.push(nd.path);
      var best = nd.candidates.reduce(function (a, b) { return b.gain > a.gain ? b : a; },
                                      nd.candidates[0]);
      push({
        phase: 'node', dsName: preset.ds, metric: metric,
        featNames: featNames.slice(), rows: clone(tableRows),
        tree: clone(idx.flat), opened: opened.slice(), focus: nd.path,
        focusRows: nd.rowIdx.slice(),
        candidates: clone(nd.candidates), chosen: nd.splitFeatIdx,
        chosenName: nd.splitFeat,
        chosenGain: best.gain, base: best.base,
        runnerUp: nd.candidates.length > 1
          ? nd.candidates.filter(function (c) { return c.feat !== nd.splitFeat; })
              .reduce(function (a, b) { return b.gain > a.gain ? b : a; }, nd.candidates[0]).featName
          : null,
        note: '在「' + describeNode(nd) + '」这个节点上，把 ' + featNames.length +
              ' 个特征各试一次，选增益最大的「' + featNames[nd.splitFeat] + '」来分。'
      });
    });

    /* 收尾：整棵树 */
    push({
      phase: 'end', dsName: preset.ds, metric: metric,
      featNames: featNames.slice(), rows: clone(tableRows),
      tree: clone(idx.flat), opened: idx.flat.map(function (n) { return n.path; }),
      focus: null, candidates: null, chosen: null,
      leafCount: idx.leaves.length, nodeCount: idx.flat.length,
      treeDepth: idx.flat.reduce(function (a, n) { return Math.max(a, n.depth); }, 0),
      note: '树建完了：' + idx.flat.length + ' 个节点，其中 ' + idx.leaves.length +
            ' 片叶子。每一片叶子都是一个明确的判定出口。'
    });

    return {
      tree: root, leaves: idx.leaves.length, nodes: idx.flat.length,
      depth: idx.flat.reduce(function (a, n) { return Math.max(a, n.depth); }, 0)
    };
  }

  function describeNode(nd) {
    if (nd.path === 'root') return '全部样本';
    return (nd.fromFeat || '') + '=' + nd.onValue;
  }
  /* ==========================================================================
     8. KNN 的逐帧过程
     ==========================================================================
     没有训练过程，所以「过程」就是**一次一次地参与预测**：
       每一帧处理一个待分类的点 —— 把训练集按距离排一遍，圈出最近的 K 个，
       数票，定类别。
     最后再铺一张覆盖整片区域的网格，每格单独跑一次 KNN，
     连起来就是所谓的「决策边界」。边界长什么样，完全是 K 说了算。
     ========================================================================== */

  /** 只要类别，不要明细 —— 铺网格时会被调用几百次，不带排序结果 */
  function knnClassify(pts, labels, q, K) {
    var ds = pts.map(function (p, i) {
      return { i: i, label: labels[i], d: dist(p, q) };
    });
    ds.sort(function (a, b) { return a.d - b.d || a.i - b.i; });
    var top = ds.slice(0, Math.min(K, ds.length));
    var votes = {}, order = [];
    top.forEach(function (t) {
      if (votes[t.label] === undefined) { votes[t.label] = 0; order.push(t.label); }
      votes[t.label]++;
    });
    return order.reduce(function (a, b) { return votes[b] > votes[a] ? b : a; }, order[0]);
  }

  function bboxOf(pts) {
    var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    pts.forEach(function (p) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    });
    var px = (x1 - x0) * 0.18 || 1, py = (y1 - y0) * 0.18 || 1;
    return { x0: x0 - px, x1: x1 + px, y0: y0 - py, y1: y1 + py };
  }

  /**
   * 留一法错分率：对每个点，把它自己拿掉，用剩下的点去猜它的类别。
   * 这是能真正把 K 的作用量出来的指标 ——
   * K=1 时最近邻就是自己，留一之后换成「离得最近的另一个人」，
   * 咬合处和噪声点立刻会翻脸；K 大一些就稳得多。
   * （顺手也说明了：K=1 在训练集上的错分率永远是 0，那个 0 是假的。）
   */
  function leaveOneOut(pts, labels, K) {
    var wrong = 0;
    for (var i = 0; i < pts.length; i++) {
      var xs = [], ys = [];
      for (var j = 0; j < pts.length; j++) {
        if (j !== i) { xs.push(pts[j]); ys.push(labels[j]); }
      }
      if (knnClassify(xs, ys, pts[i], K) !== labels[i]) wrong++;
    }
    return wrong / pts.length;
  }

  function runKnn(preset, push, ctx) {
    var ds = DATASETS[preset.ds]();
    var pts = ds.pts, labels = ds.labels;
    /* 噪声点的下标要带进每一帧 —— 页面靠它把那几个「故意的错标点」圈出来，
       否则观众只会觉得「这数据怎么这么脏」，看不出是特意安排的 */
    var pushK = function (f) { f.noisyAt = ds.noisyAt || null; push(f); };
    var K = preset.K || 3;
    var queries = (preset.queries || defaultQueries(pts)).map(function (q) { return q.slice(); });

    ctx.dataset = ds;
    ctx.K = K;
    ctx.queries = clone(queries);

    pushK({
      phase: 'setup', dsName: preset.ds, K: K,
      pts: clone(pts), labels: labels.slice(), queries: clone(queries),
      sorted: null, neighbors: null, votes: null,
      predict: null, tied: false, tiedLabels: null,
      note: '训练集有 ' + pts.length + ' 个点。KNN 不做任何训练 —— ' +
            '这堆点原封不动留着，等会儿全是它的「依据」。'
    });

    queries.forEach(function (q, qi) {
      var r = knnQuery(pts, labels, q, K);
      pushK({
        phase: 'query', dsName: preset.ds, K: K,
        pts: clone(pts), labels: labels.slice(), queries: clone(queries),
        qIndex: qi, q: q.slice(),
        sorted: clone(r.sorted), neighbors: clone(r.neighbors),
        votes: clone(r.votes), predict: r.predict,
        tied: r.tied, tiedLabels: r.tiedLabels,
        votedK: r.K,
        note: '把全部 ' + pts.length + ' 个点按到查询点 ' + qi + ' 的距离排一遍，' +
              '取前 ' + r.K + ' 个投票：' + votesText(r.votes) +
              ' → 判为「' + r.predict + '」' + (r.tied ? '（平票！）' : '')
      });
    });

    /* 决策面：在包围盒上铺一张网格，每格各跑一次 KNN */
    var bb = bboxOf(pts);
    var N = preset.gridN || 26;
    var grid = [], voted = [];
    for (var gj = 0; gj < N; gj++) {
      var rowV = [], rowC = [];
      for (var gi = 0; gi < N; gi++) {
        var gx = bb.x0 + (bb.x1 - bb.x0) * (gi + 0.5) / N;
        var gy = bb.y0 + (bb.y1 - bb.y0) * (gj + 0.5) / N;
        rowV.push(knnClassify(pts, labels, [gx, gy], K));
        rowC.push([gx, gy]);
      }
      grid.push(rowV); voted.push(rowC);
    }
    ctx.grid = grid; ctx.gridN = N; ctx.bbox = bb;

    pushK({
      phase: 'boundary', dsName: preset.ds, K: K,
      pts: clone(pts), labels: labels.slice(), queries: clone(queries),
      grid: clone(grid), gridN: N, bbox: clone(bb),
      cells: voted.map(function (row) { return row.map(function (c) { return [c[0], c[1]]; }); }),
      note: '在这片区域上打 ' + N + '×' + N + ' 个格子，每格单独判一次类，' +
            '连成一片就是决策边界。K=' + K + ' 时边界' +
            (K === 1 ? '贴着每个点，噪声会让它碎成小块。' : '被 K 个邻居投票磨得比较平滑。')
    });

    var allRight = queries.every(function (q) {
      var r = knnQuery(pts, labels, q, K);
      return !r.tied;
    });
    var loo = leaveOneOut(pts, labels, K);
    ctx.leaveOneOut = loo;

    pushK({
      phase: 'end', dsName: preset.ds, K: K,
      pts: clone(pts), labels: labels.slice(), queries: clone(queries),
      grid: clone(grid), gridN: N, bbox: clone(bb),
      noTie: allRight, looErr: loo,
      note: 'KNN 全程没学任何参数 —— 存储就是模型。代价是预测时要遍历全部训练点。' +
            '留一法错分率 ' + fmt(loo * 100, 1) + '%：把每个点自己拿掉、用其余点猜它，' +
            'K=' + K + ' 时错这么多。' +
            (K === 1 ? '注意 K=1 在训练集上的错分率永远是 0 —— 因为它总把自己认回来。' : '')
    });

    return { K: K, queries: queries.length, gridN: N, looErr: loo };
  }

  /** 没指定查询点时，按数据包围盒摆四个「安全位置」当探针 */
  function defaultQueries(pts) {
    var bb = bboxOf(pts);
    var cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
    return [
      [bb.x0 + (bb.x1 - bb.x0) * 0.25, bb.y0 + (bb.y1 - bb.y0) * 0.25],
      [bb.x0 + (bb.x1 - bb.x0) * 0.75, bb.y0 + (bb.y1 - bb.y0) * 0.25],
      [cx, cy],
      [bb.x0 + (bb.x1 - bb.x0) * 0.75, bb.y0 + (bb.y1 - bb.y0) * 0.75]
    ];
  }

  function votesText(votes) {
    return Object.keys(votes).map(function (k) {
      return k + ' 得 ' + votes[k] + ' 票';
    }).join('，');
  }
  /* ==========================================================================
     9. 逻辑回归的逐帧过程
     ==========================================================================
     和引擎①的梯度下降是同一套动作，只是目标函数换成了二元交叉熵。
     每一帧就是一个梯度步：
       算出梯度 → 沿 −η·g 挪一步 → 报告这次的损失。
     之所以值得单独演，是因为它把「神经网络」这件事剥到只剩一层 ——
     后面所有反向传播的推导，在这里都能手算核对。
     ========================================================================== */

  /** 沿 −g 走一维线搜索，找这一步最合适的步长（判「学习率是不是越界」用） */
  function bestStepLogreg(w, b, gw, gb, X, Y) {
    var lo = 0, hi = 8;
    var dir = function (t) {
      return {
        w: w.map(function (v, i) { return v - t * gw[i]; }),
        b: b - t * gb
      };
    };
    for (var it = 0; it < 80; it++) {
      var m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      var p1 = dir(m1), p2 = dir(m2);
      if (logregLoss(p1.w, p1.b, X, Y) < logregLoss(p2.w, p2.b, X, Y)) hi = m2;
      else lo = m1;
    }
    return (lo + hi) / 2;
  }

  function runLogreg(preset, push, ctx) {
    var ds = DATASETS[preset.ds]();
    var pts = ds.pts, labels = ds.labels.map(function (v) { return Number(v); });
    var lr = preset.lr === undefined ? 0.5 : preset.lr;
    var steps = preset.steps || 45;
    var dim = pts[0].length;

    var w = new Array(dim).fill(0), b = 0;
    ctx.dataset = ds;
    ctx.lr = lr;
    ctx.dim = dim;
    ctx.X = pts;
    ctx.Y = labels;

    var loss0 = logregLoss(w, b, pts, labels);

    push({
      phase: 'setup', dsName: preset.ds, lr: lr,
      pts: clone(pts), labels: labels.slice(),
      w: w.slice(), b: b, it: 0,
      loss: loss0, prevLoss: null, probs: predictAll(w, b, pts),
      gw: null, gb: null, dw: null, db: null,
      note: '初始 w 全 0、b 为 0 —— 此时模型对每个点都给出 0.5 的概率，' +
            '损失恰好是 ln2 ≈ ' + fmt(loss0, 6) + '。'
    });

    var prevLoss = loss0, overstep = -1;

    for (var it = 1; it <= steps; it++) {
      var g = logregGrad(w, b, pts, labels);
      var dw = g.gw.map(function (v) { return -lr * v; });
      var db = -lr * g.gb;

      var wNew = w.map(function (v, i) { return v + dw[i]; });
      var bNew = b + db;
      var lossNew = logregLoss(wNew, bNew, pts, labels);

      /* 损失该降。万一升了，先看是不是这一步跨过了最低点（过冲）——
         注意判据是 η > 沿 −g 方向的最低点步长，而不是教科书里对凸二次函数的
         2×界：这里的损失是非凸的，2×界会放过真正越界的步长。 */
      var note = '第 ' + it + ' 步：沿负梯度挪一小步，损失 ' +
                 fmt(prevLoss, 5) + ' → ' + fmt(lossNew, 5) + '。';
      if (lossNew > prevLoss + 1e-12) {
        var ts = bestStepLogreg(w, b, g.gw, g.gb, pts, labels);
        if (lr > ts * (1 - 1e-9)) {
          overstep = it;
          note += '损失上升了 —— 沿负梯度能走到的最低点在 ' + fmt(ts, 4) +
                  ' 步长处，而 η = ' + fmt(lr, 4) + ' 已经跨了过去（过冲）。';
        } else {
          note += '损失上升了，但这一步并没有跨过最低点，需要排查。';
        }
      }

      push({
        phase: 'step', dsName: preset.ds, lr: lr,
        pts: clone(pts), labels: labels.slice(),
        w: wNew.slice(), b: bNew,
        wPrev: w.slice(), bPrev: b, it: it,
        loss: lossNew, prevLoss: prevLoss,
        gw: g.gw.slice(), gb: g.gb,
        dw: dw.slice(), db: db,
        probs: predictAll(wNew, bNew, pts),
        note: note
      });

      w = wNew; b = bNew; prevLoss = lossNew;
      if (!isFinite(lossNew)) break;
    }

    ctx.finalW = w; ctx.finalB = b;

    /* 概率场：把整片区域过一遍 σ(w·x+b)，用来上色 */
    var bb = bboxOf(pts), N = preset.gridN || 24;
    var field = [];
    for (var gj = 0; gj < N; gj++) {
      for (var gi = 0; gi < N; gi++) {
        var gx = bb.x0 + (bb.x1 - bb.x0) * (gi + 0.5) / N;
        var gy = bb.y0 + (bb.y1 - bb.y0) * (gj + 0.5) / N;
        field.push({ x: gx, y: gy, p: logregPredict(w, b, [gx, gy]).p });
      }
    }
    ctx.bbox = bb; ctx.gridN = N; ctx.field = field;

    var acc = accuracy(w, b, pts, labels);
    push({
      phase: 'boundary', dsName: preset.ds, lr: lr,
      pts: clone(pts), labels: labels.slice(),
      w: w.slice(), b: b, it: steps,
      loss: prevLoss, prevLoss: null,
      probs: predictAll(w, b, pts),
      field: clone(field), gridN: N, bbox: clone(bb),
      accuracy: acc,
      boundary: boundaryLine(w, b, bb),
      note: '决策边界是 w·x + b = 0，一条直线。Sigmoid 只负责把「离直线多远」' +
            '翻译成概率，**不会把这条线掰弯**。训练集准确率 ' + fmt(acc * 100, 1) + '%。'
    });

    push({
      phase: 'end', dsName: preset.ds, lr: lr,
      pts: clone(pts), labels: labels.slice(),
      w: w.slice(), b: b, it: steps,
      loss: prevLoss, prevLoss: null,
      probs: predictAll(w, b, pts),
      field: clone(field), gridN: N, bbox: clone(bb),
      accuracy: acc, boundary: boundaryLine(w, b, bb),
      overstepAt: overstep > 0 ? overstep : null,
      note: '收工：w = [' + w.map(function (v) { return fmt(v, 4); }).join(', ') +
            ']，b = ' + fmt(b, 4) + '。它只学会了一条直线 —— 这是模型的**上限**，' +
            '不是训练不够。'
    });

    return { w: w, b: b, loss: prevLoss, accuracy: acc, steps: steps };
  }

  function predictAll(w, b, pts) {
    return pts.map(function (p) { return logregPredict(w, b, p).p; });
  }

  function accuracy(w, b, pts, labels) {
    var ok = 0;
    pts.forEach(function (p, i) {
      var pred = logregPredict(w, b, p).p >= 0.5 ? 1 : 0;
      if (pred === labels[i]) ok++;
    });
    return ok / pts.length;
  }

  /** 把 w·x + b = 0 换成两点式，交给页面画线段 */
  function boundaryLine(w, b, bb) {
    var pts = [];
    if (Math.abs(w[1]) > 1e-12) {
      var ya = -(w[0] * bb.x0 + b) / w[1];
      var yb = -(w[0] * bb.x1 + b) / w[1];
      pts.push([bb.x0, ya]); pts.push([bb.x1, yb]);
    } else if (Math.abs(w[0]) > 1e-12) {
      var xc = -b / w[0];
      pts.push([xc, bb.y0]); pts.push([xc, bb.y1]);
    }
    return { w: w.slice(), b: b, seg: pts };
  }
  /* ==========================================================================
     10. 自检：每一帧都要能被另一条路径重新算一遍
     ==========================================================================
     原则：**不拿被测代码自己的结果验证自己**。
     下面所有复算函数都是另写的 —— 连 log 的底都换一种写法（用 ln 除 LN2，
     而不是直接调 Math.log2），这样才能真的把「算错了」和「写错了」区分开。
     ========================================================================== */

  /** 独立实现的熵：换 Map、换对数写法 */
  function rawEntropy(labels) {
    var n = labels.length;
    if (!n) return 0;
    var m = new Map();
    labels.forEach(function (v) { m.set(v, (m.get(v) || 0) + 1); });
    var h = 0;
    m.forEach(function (c) { var p = c / n; h -= p * Math.log(p) / Math.LN2; });
    return h;
  }

  function rawGini(labels) {
    var n = labels.length;
    if (!n) return 0;
    var m = new Map();
    labels.forEach(function (v) { m.set(v, (m.get(v) || 0) + 1); });
    var s = 0;
    m.forEach(function (c) { var p = c / n; s += p * p; });
    return 1 - s;
  }

  function rawImpurity(labels, metric) {
    return metric === 'gini' ? rawGini(labels) : rawEntropy(labels);
  }

  /** 独立算重心：直接双重循环求和，不用 kmeansUpdate */
  function rawCentroid(pts, idxs, dim) {
    var s = new Array(dim).fill(0);
    idxs.forEach(function (i) {
      for (var d = 0; d < dim; d++) s[d] += pts[i][d];
    });
    return s.map(function (v) { return v / idxs.length; });
  }

  /** 独立算点到点的距离：用 Math.hypot，不用 dist2 */
  function rawDist(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }

  function makeAdder(list) {
    return function add(name, ok, msg, skip) {
      list.push({ name: name, ok: !!ok, msg: msg === undefined ? '' : String(msg), skip: !!skip });
    };
  }

  function anyNaN(obj, path, out) {
    out = out || [];
    path = path || '';
    if (obj === null || obj === undefined) return out;
    if (typeof obj === 'number') {
      if (!isFinite(obj)) out.push(path + ' = ' + obj);
      return out;
    }
    if (typeof obj === 'object') {
      Object.keys(obj).forEach(function (k) { anyNaN(obj[k], path ? path + '.' + k : k, out); });
    }
    return out;
  }

  /* ---------------- K-means ---------------- */
  function checkKmeans(f, ctx, add) {
    var K = ctx.K, dim = ctx.dataset.dim, n = f.pts.length;

    add('簇心个数等于设定的 K', f.cents.length === K, '期望 ' + K + '，实得 ' + f.cents.length);
    add('每个点的坐标维数一致', f.pts.every(function (p) { return p.length === dim; }),
        '维数应为 ' + dim);

    if (!f.assign) {
      add('分配结果（本相位不适用）', true, '起始帧还没有归属关系', true);
      return;
    }

    /* 归属最优性的参照簇心 —— 这里有个容易搞错的点：
       assign 帧里簇心还没动，归属就是相对当期簇心算的；
       update 帧里簇心**已经挪过**了，而归属仍是挪之前算的，
       所以必须拿「更新前」的簇心去比对。
       这不是妥协 —— 它恰好证明了「先分配、再移动」这个顺序被执行了。 */
    var ref = (f.phase === 'update' && f.centsPrev) ? f.centsPrev : f.cents;
    var refName = (ref === f.cents) ? '当前簇心' : '更新前的簇心';

    /* ① 每个点的归属 = 到各簇心距离最小的那个编号（独立用 rawDist 复算） */
    var bad = -1, badInfo = '';
    for (var i = 0; i < n; i++) {
      var best = 0, bd = rawDist(f.pts[i], ref[0]);
      for (var k = 1; k < K; k++) {
        var d = rawDist(f.pts[i], ref[k]);
        if (d < bd - 1e-12) { bd = d; best = k; }
      }
      if (best !== f.assign[i].c) {
        bad = i;
        badInfo = '点 ' + i + ' 实际归簇 ' + f.assign[i].c + '，而相对' + refName +
                  '最近的是簇 ' + best;
        break;
      }
    }
    add('每个点都归给了相对' + refName + '最近的簇', bad < 0, badInfo);

    /* ② 帧里记的距离平方 = 独立复算（同样相对参照簇心） */
    var worstD = 0, worstAt = -1;
    for (var i2 = 0; i2 < n; i2++) {
      var rd = rawDist(f.pts[i2], ref[f.assign[i2].c]);
      var e = Math.abs(rd * rd - f.assign[i2].d2);
      if (e > worstD) { worstD = e; worstAt = i2; }
    }
    add('每个点到所属簇心的距离平方与复算一致', worstD < 1e-9,
        '最大偏差 ' + fmt(worstD, 9) + (worstAt >= 0 ? '（点 ' + worstAt + '）' : ''));

    /* ③ 目标函数 = Σ 距离平方，独立累加 */
    if (f.inertia !== null && f.inertia !== undefined) {
      var s = 0;
      for (var i3 = 0; i3 < n; i3++) s += f.assign[i3].d2;
      var rel = Math.abs(s - f.inertia) / Math.max(1, Math.abs(f.inertia));
      add('目标函数等于各点距离平方之和', rel < 1e-9,
          '复算 ' + fmt(s, 6) + '，帧里 ' + fmt(f.inertia, 6));
    }

    /* ④ 各簇计数与归属一致 */
    if (f.count) {
      var cnt = new Array(K).fill(0);
      f.assign.forEach(function (a) { cnt[a.c]++; });
      add('各簇点数与归属统计一致', cnt.every(function (c, k) { return c === f.count[k]; }),
          '复算 [' + cnt + ']，帧里 [' + f.count + ']');
    }

    /* ⑤ 更新帧：新簇心 = 名下点的重心（独立双重循环） */
    if (f.phase === 'update') {
      var wc = 0, wAt = -1;
      for (var k2 = 0; k2 < K; k2++) {
        var idxs = [];
        for (var i4 = 0; i4 < n; i4++) if (f.assign[i4].c === k2) idxs.push(i4);
        if (!idxs.length) {
          /* 空簇：位置必须一动不动 —— 拿更新前的簇心作对照 */
          if (f.centsPrev) {
            var dd = rawDist(f.cents[k2], f.centsPrev[k2]);
            if (dd > 1e-12) { wc = 1; wAt = k2; }
          }
          continue;
        }
        var want = rawCentroid(f.pts, idxs, dim);
        var mx = 0;
        for (var d2 = 0; d2 < dim; d2++) mx = Math.max(mx, Math.abs(want[d2] - f.cents[k2][d2]));
        if (mx > wc) { wc = mx; wAt = k2; }
      }
      add('每个非空簇的簇心 = 名下点的重心', wc < 1e-9,
          '最大偏差 ' + fmt(wc, 9) + (wAt >= 0 ? '（簇 ' + wAt + '）' : ''));

      /* ⑥ 目标函数单调不增 —— K-means 的收敛保证就在这一条上 */
      if (f.prevInertia !== null && f.prevInertia !== undefined) {
        add('目标函数不增（交替两步的收敛依据）',
            f.inertia <= f.prevInertia + 1e-9,
            fmt(f.prevInertia, 6) + ' → ' + fmt(f.inertia, 6));
      } else {
        add('目标函数单调性（第一轮无对照组）', true, '第一轮没有上一轮', true);
      }

      /* ⑦ 换上新簇心后按最近原则重新分配，目标函数应当不增
            —— 这是 K-means 每两小步都严格下降的那条保证 */
      var ni = 0;
      for (var i5 = 0; i5 < n; i5++) {
        var bd5 = Infinity;
        for (var k5 = 0; k5 < K; k5++) {
          var d5 = rawDist(f.pts[i5], f.cents[k5]);
          if (d5 * d5 < bd5) bd5 = d5 * d5;
        }
        ni += bd5;
      }
      add('换上新簇心后重新分配，目标函数不增（每步严格下降的依据）',
          ni <= f.inertia + 1e-9,
          fmt(f.inertia, 8) + ' → ' + fmt(ni, 8));
    }

    /* ⑦ 收尾帧：收敛标记必须和「最后一轮有没有点改归属」对得上 */
    if (f.phase === 'end') {
      add('收敛标记与「最后一轮零改动」一致',
          f.converged ? f.lastChangedCount === 0 : f.lastChangedCount !== 0,
          '最后一轮改变归属的点数 = ' + f.lastChangedCount + '，收敛标记 = ' + f.converged);
      add('收敛与「超出最大轮数」两个标记互斥',
          !(f.converged && f.hitMaxIter), '');
    }
  }
  /* ---------------- 决策树 ---------------- */
  function labelsFrom(ctx, idxs) {
    return idxs.map(function (i) { return ctx.table.rows[i].y; });
  }

  function checkTree(f, ctx, add) {
    var metric = ctx.table.metric;
    var mName = metric === 'gini' ? '基尼指数' : '信息熵';

    if (f.phase === 'setup') {
      var allY = ctx.table.rows.map(function (r) { return r.y; });
      var want0 = rawImpurity(allY, metric);
      add('整表的 ' + mName + ' 与独立复算一致',
          Math.abs(want0 - f.rootImpurity) < 1e-12,
          '复算 ' + fmt(want0, 8) + '，帧里 ' + fmt(f.rootImpurity, 8));
      add('样本行数 = 表格行数', f.rows.length === ctx.table.rows.length,
          f.rows.length + ' vs ' + ctx.table.rows.length);
      return;
    }

    if (f.phase === 'node') {
      var rowsIdx = f.focusRows;
      var ys = labelsFrom(ctx, rowsIdx);
      var base = rawImpurity(ys, metric);
      var n = ys.length;

      /* ① 父节点的基准纯度 */
      var cand0 = f.candidates[0];
      add('候选里的基准纯度 = 独立复算的本节点纯度',
          cand0 && Math.abs(cand0.base - base) < 1e-12,
          cand0 ? ('复算 ' + fmt(base, 8) + '，帧里 ' + fmt(cand0.base, 8)) : '没有候选');

      /* ② 逐候选：分组行数、子集纯度、加权平均、增益 —— 全部独立重算 */
      var okN = true, okImp = true, okW = true, okG = true, okFeat = true;
      var msg = '', maxE = 0;
      f.candidates.forEach(function (c) {
        var indep = {};
        rowsIdx.forEach(function (i) {
          var r = ctx.table.rows[i];
          var v = String(r.x[c.feat]);
          (indep[v] || (indep[v] = [])).push(r.y);
        });
        var tot = 0, weighted = 0;
        c.groups.forEach(function (g) {
          var arr = indep[String(g.value)];
          if (!arr) { okFeat = false; msg = '分组值 ' + g.value + ' 在原始行里找不到'; return; }
          if (arr.length !== g.n) { okN = false; msg = '分组 ' + g.value + ' 行数不符'; }
          var wi = rawImpurity(arr, metric);
          if (Math.abs(wi - g.impurity) > 1e-12) { okImp = false; msg = '分组 ' + g.value + ' 纯度不符'; }
          tot += arr.length;
          weighted += (arr.length / n) * wi;
        });
        if (tot !== n) { okN = false; msg = '各分组行数之和 ' + tot + ' ≠ 本节点 ' + n; }
        if (Math.abs(weighted - c.weighted) > 1e-12) {
          okW = false;
          msg = '加权平均复算 ' + fmt(weighted, 10) + '，帧里 ' + fmt(c.weighted, 10);
        }
        var gain = base - weighted;
        if (Math.abs(gain - c.gain) > 1e-12) {
          okG = false;
          msg = '增益复算 ' + fmt(gain, 10) + '，帧里 ' + fmt(c.gain, 10);
        }
        if (ctx.table.featNames[c.feat] !== c.featName) {
          okFeat = false; msg = '特征名与下标不符：' + c.feat;
        }
        maxE = Math.max(maxE, Math.abs(gain - c.gain));
      });

      add('每个候选的分组行数之和 = 本节点行数', okN, okN ? '' : msg);
      add('每个分组的纯度 = 独立复算', okImp, okImp ? '' : msg);
      add('加权平均纯度 = Σ(占比 × 子集纯度)', okW, okW ? '' : msg);
      add('增益 = 基准纯度 − 加权平均纯度', okG, okG ? '' : msg);
      add('候选的特征名与特征下标一一对应', okFeat, okFeat ? '' : msg);

      /* ③ 选中项确实是增益最大的那个 */
      var bestGain = -Infinity, bestFeat = -1;
      f.candidates.forEach(function (c) {
        if (c.gain > bestGain + 1e-12) { bestGain = c.gain; bestFeat = c.feat; }
      });
      add('选中的特征确实是增益最大的候选',
          bestGain <= f.chosenGain + 1e-9,
          '最大增益 ' + fmt(bestGain, 10) + '，选中增益 ' + fmt(f.chosenGain, 10));
      add('选中的特征下标 = 增益最大者的下标',
          bestFeat === f.chosen,
          '增益最大的下标是 ' + bestFeat + '，帧里选的是 ' + f.chosen);
      add('选中的特征名与下标一一对应',
          f.chosenName === ctx.table.featNames[f.chosen],
          '下标 ' + f.chosen + ' 对应「' + ctx.table.featNames[f.chosen] +
          '」，帧里写的是「' + f.chosenName + '」');
      add('增益不为负（分裂不该让纯度变差）', bestGain > 1e-12,
          '最大增益 ' + fmt(bestGain, 10));
      add('增益不超过父节点的纯度（有上界）', f.chosenGain <= f.base + 1e-9,
          '增益 ' + fmt(f.chosenGain, 8) + ' ≤ 基准 ' + fmt(f.base, 8));
      return;
    }

    if (f.phase === 'end') {
      var byPath = {};
      f.tree.forEach(function (n2) { byPath[n2.path] = n2; });

      /* ① 行数守恒：所有叶子行数之和 = 总行数 */
      var leafSum = 0, totRow = ctx.table.rows.length;
      f.tree.forEach(function (n3) { if (n3.leaf) leafSum += n3.n; });
      add('所有叶子的样本数之和 = 总样本数', leafSum === totRow,
          leafSum + ' vs ' + totRow);

      /* ② 每个内部节点的样本数 = 各子节点之和 */
      var okSum = true, badNode = '';
      f.tree.forEach(function (n4) {
        if (n4.leaf || !n4.kids.length) return;
        var s = 0;
        n4.kids.forEach(function (kp) { s += (byPath[kp] ? byPath[kp].n : -1); });
        if (s !== n4.n) { okSum = false; badNode = n4.path + '：子节点合计 ' + s + ' ≠ 自身 ' + n4.n; }
      });
      add('每个内部节点的样本数 = 其子节点样本数之和', okSum, badNode);

      /* ③ 每片叶子的纯度、多数类、停止原因 */
      var okLeaf = true, okLabel = true, okStop = true, leafMsg = '';
      f.tree.forEach(function (n5) {
        if (!n5.leaf) return;
        var lab = labelsFrom(ctx, n5.rowIdx);
        var wi = rawImpurity(lab, metric);
        if (Math.abs(wi - n5.impurity) > 1e-12) { okLeaf = false; leafMsg = n5.path + ' 纯度不符'; }
        var m = new Map();
        lab.forEach(function (v) { m.set(v, (m.get(v) || 0) + 1); });
        var top = null, tc = -1;
        m.forEach(function (c, k) { if (c > tc) { tc = c; top = k; } });
        if (m.size === 1 && top !== n5.label) { okLabel = false; leafMsg = n5.path + ' 多数类不符'; }
        if (m.size === 1 && wi > 1e-12) { okStop = false; leafMsg = n5.path + ' 已纯但纯度不为 0'; }
        if (m.size > 1 && n5.impurity < 1e-12) { okStop = false; leafMsg = n5.path + ' 不纯却纯度为 0'; }
        if (!n5.stopWhy) { okStop = false; leafMsg = n5.path + ' 没有说明为什么停下'; }
      });
      add('每片叶子的纯度 = 独立复算', okLeaf, okLeaf ? '' : leafMsg);
      add('单类叶子的多数类标号正确', okLabel, okLabel ? '' : leafMsg);
      add('叶子的纯度与它的停止原因自洽', okStop, okStop ? '' : leafMsg);

      /* ④ 每片叶子最多只含一个类别 —— 这是「叶子」的定义 */
      var pureLeaf = f.tree.filter(function (n6) { return n6.leaf; })
        .every(function (n7) { return n7.impurity < 1e-12 || !!n7.stopWhy; });
      add('每片叶子要么已纯、要么有明确的停止理由', pureLeaf, '');
      return;
    }
  }
  /* ---------------- KNN ---------------- */
  function checkKnn(f, ctx, add) {
    var n = f.pts.length, K = f.K;

    if (f.phase === 'setup') {
      add('训练集点数与数据集一致', n === ctx.dataset.pts.length, n + ' vs ' + ctx.dataset.pts.length);
      add('每个点都有类别标签', f.labels.length === n, f.labels.length + ' vs ' + n);
      return;
    }

    if (f.phase === 'query') {
      var s = f.sorted;

      /* ① sorted 是全部点的一个「排列」—— 下标不重不漏 */
      var seen = new Array(n).fill(false), dup = -1;
      s.forEach(function (t) { if (seen[t.i]) dup = t.i; seen[t.i] = true; });
      add('排序结果恰好是全部训练点的一个排列', dup < 0 && seen.every(Boolean),
          dup >= 0 ? '下标 ' + dup + ' 重复' : '');

      /* ② 距离非降序 */
      var mono = true, at = -1;
      for (var i = 1; i < s.length; i++) {
        if (s[i].d < s[i - 1].d - 1e-12) { mono = false; at = i; break; }
      }
      add('排序结果按距离非降序', mono, at >= 0 ? '第 ' + at + ' 项比前一项近' : '');

      /* ③ 每个距离都用 Math.hypot 独立复算 */
      var worst = 0, wi = -1;
      s.forEach(function (t, k) {
        var rd = rawDist(f.pts[t.i], f.q);
        var e = Math.abs(rd - t.d);
        if (e > worst) { worst = e; wi = k; }
      });
      add('每个点的距离 = 独立复算的欧氏距离', worst < 1e-12,
          '最大偏差 ' + fmt(worst, 12) + (wi >= 0 ? '（第 ' + wi + ' 名）' : ''));

      /* ④ 排序项自带的标签与原始标签一致 */
      var okLab = s.every(function (t) { return t.label === f.labels[t.i]; });
      add('排序项携带的类别与原标签一致', okLab, '');

      /* ⑤ 邻居数 = min(K, 点数) */
      var wantK = Math.min(K, n);
      add('取到的邻居数 = min(K, 样本数)', f.neighbors.length === wantK,
          f.neighbors.length + ' vs ' + wantK);
      add('邻居就是排序结果的前 ' + wantK + ' 个',
          f.neighbors.every(function (t, k) { return t.i === s[k].i; }), '');

      /* ⑥ 票数统计：独立数一遍 */
      var tally = {};
      f.neighbors.forEach(function (t) { tally[t.label] = (tally[t.label] || 0) + 1; });
      var okV = Object.keys(tally).every(function (k) { return f.votes[k] === tally[k]; })
             && Object.keys(f.votes).length === Object.keys(tally).length;
      add('票数统计与邻居类别一致', okV,
          '独立统计 ' + JSON.stringify(tally) + '，帧里 ' + JSON.stringify(f.votes));

      /* ⑦ 预测类别 = 得票最多的那个（不依赖并列时的取舍规则） */
      var maxV = 0;
      Object.keys(f.votes).forEach(function (k) { if (f.votes[k] > maxV) maxV = f.votes[k]; });
      add('预测类别取得票数最高', f.votes[f.predict] === maxV,
          f.predict + ' 得 ' + f.votes[f.predict] + ' 票，最高 ' + maxV);
      add('总票数 = 邻居数', Object.keys(f.votes).reduce(function (a, k) { return a + f.votes[k]; }, 0) === wantK, '');

      /* ⑧ 平票判定 */
      var tied = Object.keys(f.votes).filter(function (k) { return f.votes[k] === maxV; });
      add('平票判定与票数一致',
          f.tied === (tied.length > 1),
          '最高票类别有 ' + tied.length + ' 个');
      if (f.tied) {
        add('平票时列出了所有并列类别',
            f.tiedLabels && f.tiedLabels.length === tied.length, '');
      } else {
        add('平票名单（本例不平票）', true, '', true);
      }
      return;
    }

    if (f.phase === 'boundary' || f.phase === 'end') {
      var N = f.gridN;
      add('网格是 ' + N + '×' + N, f.grid.length === N && f.grid[0].length === N,
          f.grid.length + '×' + (f.grid[0] ? f.grid[0].length : 0));

      /* 抽 60 格，用独立的 knnClassify 重判一遍 */
      var bad = -1, checked = 0, seedRng = makeRng(2026);
      for (var t2 = 0; t2 < 60; t2++) {
        var gi = Math.floor(seedRng() * N), gj = Math.floor(seedRng() * N);
        var gx = f.bbox.x0 + (f.bbox.x1 - f.bbox.x0) * (gi + 0.5) / N;
        var gy = f.bbox.y0 + (f.bbox.y1 - f.bbox.y0) * (gj + 0.5) / N;
        var want = knnClassify(ctx.dataset.pts, ctx.dataset.labels, [gx, gy], ctx.K);
        checked++;
        if (want !== f.grid[gj][gi]) { bad = gj * N + gi; break; }
      }
      add('网格上抽查 ' + checked + ' 格，判别结果与独立复算一致', bad < 0,
          bad >= 0 ? '第 ' + bad + ' 格不符' : '');

      /* 网格值域检查：只能是出现过的类别 */
      var legal = {};
      f.labels.forEach(function (v) { legal[v] = 1; });
      var allLegal = f.grid.every(function (row) {
        return row.every(function (v) { return legal[v]; });
      });
      add('网格里只有训练集出现过的类别', allLegal, '');

      /* 留一法错分率：另写一遍朴素实现复算 */
      if (f.phase === 'end' && f.looErr !== undefined) {
        var wrong = 0, K2 = ctx.K;
        for (var i6 = 0; i6 < f.pts.length; i6++) {
          var arr = [];
          for (var j6 = 0; j6 < f.pts.length; j6++) {
            if (j6 === i6) continue;
            arr.push({ j: j6, d: Math.hypot(f.pts[j6][0] - f.pts[i6][0],
                                            f.pts[j6][1] - f.pts[i6][1]) });
          }
          arr.sort(function (a, b) { return a.d - b.d || a.j - b.j; });
          var tally = {};
          arr.slice(0, Math.min(K2, arr.length)).forEach(function (t) {
            var lb = f.labels[t.j];
            tally[lb] = (tally[lb] || 0) + 1;
          });
          var ks = Object.keys(tally);
          var top = ks.reduce(function (a, b) { return tally[b] > tally[a] ? b : a; }, ks[0]);
          if (String(top) !== String(f.labels[i6])) wrong++;
        }
        add('留一法错分率 = 独立复算', Math.abs(wrong / f.pts.length - f.looErr) < 1e-12,
            '复算 ' + fmt(wrong / f.pts.length, 6) + '，帧里 ' + fmt(f.looErr, 6));
        add('留一法错分率在 0 与 1 之间', f.looErr >= 0 && f.looErr <= 1, String(f.looErr));
      }
      return;
    }
  }

  /* ---------------- 逻辑回归 ---------------- */
  function checkLogreg(f, ctx, add) {
    var X = ctx.X, Y = ctx.Y, lr = ctx.lr, dim = ctx.dim;

    /** 独立实现：直接用教科书公式，不做分支优化 */
    function rawSigmoid(z) { return 1 / (1 + Math.exp(-z)); }
    function rawLoss(w, b) {
      var s = 0;
      for (var i = 0; i < X.length; i++) {
        var z = b;
        for (var d = 0; d < dim; d++) z += w[d] * X[i][d];
        var p = Math.min(Math.max(rawSigmoid(z), 1e-12), 1 - 1e-12);
        s += -(Y[i] * Math.log(p) + (1 - Y[i]) * Math.log(1 - p));
      }
      return s / X.length;
    }

    if (f.phase === 'setup') {
      add('初始权重全为 0', f.w.every(function (v) { return v === 0; }), '[' + f.w + ']');
      add('初始偏置为 0', f.b === 0, String(f.b));
      add('初始损失恰好是 ln2（此时每个点都被判成 0.5）',
          Math.abs(f.loss - Math.LN2) < 1e-12,
          '帧里 ' + fmt(f.loss, 12) + '，ln2 = ' + fmt(Math.LN2, 12));
      add('初始概率全是 0.5', f.probs.every(function (p) { return Math.abs(p - 0.5) < 1e-12; }), '');
      return;
    }

    if (f.phase === 'step' || f.phase === 'boundary' || f.phase === 'end') {
      /* ① 每个概率 = 独立复算的 σ(w·x + b) */
      var worstP = 0;
      f.probs.forEach(function (p, i) {
        var z = f.b;
        for (var d = 0; d < dim; d++) z += f.w[d] * X[i][d];
        worstP = Math.max(worstP, Math.abs(rawSigmoid(z) - p));
      });
      add('每个预测概率 = 独立复算的 σ(w·x + b)', worstP < 1e-12,
          '最大偏差 ' + fmt(worstP, 12));

      /* ② 损失 = 独立复算的交叉熵 */
      var want = rawLoss(f.w, f.b);
      add('损失 = 独立复算的平均交叉熵',
          Math.abs(want - f.loss) < 1e-12,
          '复算 ' + fmt(want, 10) + '，帧里 ' + fmt(f.loss, 10));

      /* ③ 损失非负 —— 交叉熵的下界 */
      add('损失非负', f.loss >= -1e-12, '损失 ' + fmt(f.loss, 10));

      if (f.phase === 'step') {
        /* ④ 解析梯度 = 数值梯度（数值版只调损失函数，不碰公式） */
        var worstG = 0, worstWhich = '';
        f.gw.forEach(function (g, d) {
          var ng = logregNumGrad(f.wPrev.slice(), f.bPrev, X, Y, 'w', d);
          var e = Math.abs(ng - g) / Math.max(1, Math.abs(ng), Math.abs(g));
          if (e > worstG) { worstG = e; worstWhich = 'w[' + d + ']'; }
        });
        var nb = logregNumGrad(f.wPrev.slice(), f.bPrev, X, Y, 'b', 0);
        var eb = Math.abs(nb - f.gb) / Math.max(1, Math.abs(nb), Math.abs(f.gb));
        if (eb > worstG) { worstG = eb; worstWhich = 'b'; }
        add('解析梯度 = 数值梯度（∂L/∂w = (p−y)x）', worstG < 1e-6,
            '最大相对偏差 ' + fmt(worstG, 10) + '（' + worstWhich + '）');

        /* ⑤ 更新量 = −η × 梯度 */
        var worstU = 0;
        f.dw.forEach(function (d2, i2) {
          worstU = Math.max(worstU, Math.abs(d2 - (-lr * f.gw[i2])));
        });
        worstU = Math.max(worstU, Math.abs(f.db - (-lr * f.gb)));
        add('更新量 = −η × 梯度', worstU < 1e-12, '最大偏差 ' + fmt(worstU, 12));

        /* ⑥ 新权重 = 旧权重 + 更新量 */
        var okW = f.w.every(function (v, i3) { return Math.abs(v - (f.wPrev[i3] + f.dw[i3])) < 1e-12; })
               && Math.abs(f.b - (f.bPrev + f.db)) < 1e-12;
        add('新权重 = 旧权重 + 更新量', okW, '');

        /* ⑦ 损失不增；若增了，必须能归因于这一步跨过了最低点（过冲） */
        if (f.loss <= f.prevLoss + 1e-12) {
          add('损失不增（学习率没跨过最低点）', true,
              fmt(f.prevLoss, 6) + ' → ' + fmt(f.loss, 6));
        } else {
          var g = logregGrad(f.wPrev, f.bPrev, X, Y);
          var ts = bestStepLogreg(f.wPrev, f.bPrev, g.gw, g.gb, X, Y);
          var over = lr > ts * (1 - 1e-9);
          add('损失上升的原因：这一步跨过了沿负梯度的最低点（过冲）', over,
              'η = ' + fmt(lr, 4) + '，该方向最低点在 ' + fmt(ts, 4) + ' 步长处');
        }
      }

      /* ⑧ 边界帧：直线端点处 z ≈ 0 */
      if (f.phase === 'boundary' || f.phase === 'end') {
        if (f.boundary && f.boundary.seg.length === 2) {
          var zs = f.boundary.seg.map(function (p) {
            var z = f.b;
            for (var d3 = 0; d3 < dim; d3++) z += f.w[d3] * p[d3];
            return z;
          });
          add('决策边界上的点满足 w·x + b = 0（即概率恰为 0.5）',
              zs.every(function (z) { return Math.abs(z) < 1e-9; }),
              '端点处 w·x+b = [' + zs.map(function (z) { return fmt(z, 12); }) + ']');
        } else {
          add('决策边界可表示为两点式（w 全为 0 时退化）', true, 'w 为 0，边界未定义', true);
        }

        /* ⑨ 准确率的独立复算 */
        var ok = 0;
        f.probs.forEach(function (p, i4) {
          if ((p >= 0.5 ? 1 : 0) === Y[i4]) ok++;
        });
        add('训练准确率 = 独立复算', Math.abs(ok / X.length - f.accuracy) < 1e-12,
            '复算 ' + fmt(ok / X.length, 6) + '，帧里 ' + fmt(f.accuracy, 6));

        /* ⑩ 概率场抽查（场里只存了 x、y 两个坐标，故仅二维适用） */
        if (f.field) {
          var wf = 0, seedRng2 = makeRng(77);
          for (var t = 0; t < 40; t++) {
            var c = f.field[Math.floor(seedRng2() * f.field.length)];
            var z2 = f.b;
            var vv = [c.x, c.y];
            for (var d4 = 0; d4 < dim; d4++) z2 += f.w[d4] * vv[d4];
            wf = Math.max(wf, Math.abs(rawSigmoid(z2) - c.p));
          }
          add('概率场上抽查 40 点，概率 = 独立复算', dim === 2 ? wf < 1e-12 : true,
              dim === 2 ? ('最大偏差 ' + fmt(wf, 12)) : '维数不为 2，跳过', dim !== 2);
        }
      }
      return;
    }
  }
  /* ==========================================================================
     11. 自检总入口
     ==========================================================================
     每个引擎的判据都拆在各自的 check 函数里，这里只做分派，外加一条所有帧
     通用的判据：**帧里不允许出现 NaN 或 ±Infinity**。
     数值一旦跑飞，后面所有判据都会「碰巧通过」或「碰巧失败」，
     所以这一条必须放在最前面。
     ========================================================================== */
  function checkFrame(f, ctx) {
    var list = [];
    var add = makeAdder(list);

    var bad = anyNaN(f);
    add('帧内所有数值均为有限数', bad.length === 0,
        bad.length ? ('异常字段：' + bad.slice(0, 3).join('；')) : '');

    if (f.engine === 'kmeans') checkKmeans(f, ctx, add);
    else if (f.engine === 'tree') checkTree(f, ctx, add);
    else if (f.engine === 'knn') checkKnn(f, ctx, add);
    else if (f.engine === 'logreg') checkLogreg(f, ctx, add);

    return list;
  }

  /* ==========================================================================
     12. 算例表
     ==========================================================================
     训练/测试算法看什么？看**边界上的例子**：
       · K-means 换个初始簇心会不会掉进另一个局部最优；
       · 决策树的两个指标（熵 / 基尼）会不会选出不同的树；
       · KNN 的 K 从 1 到 5，边界从「碎」变「糊」；
       · 逻辑回归在同心圆和异或上**必然失败** —— 这不是训练不够，
         而是模型只会画直线。
     ========================================================================== */
  var PRESETS = {
    /* ---------------- K-means ---------------- */
    kmBlobs: {
      engine: 'kmeans', ds: 'blobs', K: 3, seed: 99, maxIter: 14,
      name: '三团高斯点（K=3）',
      note: '最标准的情形：各团大小相近、形状各向同性。这里换任何初始簇心都会收敛到同一个解 —— 因为它只有这一个局部最优。'
    },
    kmStretch: {
      engine: 'kmeans', ds: 'stretched', K: 3, seed: 1, maxIter: 14,
      name: '长条三簇 · 落进较差的解',
      note: '第三簇被拉成横条。这组初始簇心落进了一个比较差的局部最优：目标函数 76.9，长条被切得很碎。'
    },
    kmStretchGood: {
      engine: 'kmeans', ds: 'stretched', K: 3, seed: 2, maxIter: 14,
      name: '长条三簇 · 更好的解',
      note: '数据一模一样，只是初始簇心不同：目标函数降到 69.0，比上一例低了 11%。两次都「收敛」了 —— 这正是「K-means 只保证局部最优」。'
    },
    kmMoons: {
      engine: 'kmeans', ds: 'moons', K: 2, seed: 5, maxIter: 14,
      name: '两个月牙（K=2）',
      note: '两个月牙互相咬合。K-means 只会沿直线切 —— 它区分不了弯曲的形状。'
    },
    kmMoons: {
      engine: 'kmeans', ds: 'moons', K: 2, seed: 5, maxIter: 14,
      name: '两个月牙（K=2）',
      note: '两个月牙互相咬合，K-means 会沿「上下」而不是「内外」切 —— 它分不出弯曲的簇。'
    },

    /* ---------------- 决策树 ---------------- */
    treeWeather: {
      engine: 'tree', table: 'weather', metric: 'entropy', maxDepth: 4,
      name: '天气决策（信息熵 · ID3）',
      note: '14 个样本、4 个特征。每个节点的候选增益都能手算核对。'
    },
    treeWeatherGini: {
      engine: 'tree', table: 'weather', metric: 'gini', maxDepth: 4,
      name: '天气决策（基尼指数 · CART）',
      note: '数据不变，只把判据从熵换成基尼。看树形会不会变 —— 大多数时候不会。'
    },
    treeWeather1: {
      engine: 'tree', table: 'weather', metric: 'entropy', maxDepth: 1,
      name: '天气决策（限制深度为 1）',
      note: '只允许分一次，也就是长出一个「树桩」。欠拟合长什么样，看这一例。'
    },
    treeMushroom: {
      engine: 'tree', table: 'mushroom', metric: 'entropy', maxDepth: 3,
      name: '蘑菇可食性（含一个纯噪声特征）',
      note: '「斑点」和结论完全无关。看树会不会浪费一次分裂机会去用这个噪声特征。'
    },

    /* ---------------- KNN ---------------- */
    knnNoise1: {
      engine: 'knn', ds: 'moonsNoisy', K: 1, gridN: 26,
      name: '月牙 + 3 个错标点（K=1）',
      note: '三个点被故意标反了。K=1 时每个错标点都会在自己周围圈出一块「飞地」，留一法下连它的邻居也跟着判错 —— 错分率会明显跳起来。'
    },
    knnNoise5: {
      engine: 'knn', ds: 'moonsNoisy', K: 5, gridN: 26,
      name: '同一批点（K=5）',
      note: '数据一个字没改，只把 K 提到 5：五个邻居投票把三个噪声点淹掉了，留一法错分率明显回落。'
    },
    knnCircles3: {
      engine: 'knn', ds: 'circles', K: 3, gridN: 26,
      name: '同心圆（K=3）',
      note: 'KNN 能把内圈外圈分开 —— 因为它压根不假设边界是什么形状。'
    },
    knnXor1: {
      engine: 'knn', ds: 'xor4', K: 1, gridN: 24,
      name: '四角异类（K=1）',
      note: '只有 5 个点。K=1 的边界是「到最近点的中垂线」拼起来的，能看出 Voronoi 图的样子。'
    },

    /* ---------------- 逻辑回归 ---------------- */
    lrLinear: {
      engine: 'logreg', ds: 'linear2', lr: 0.5, steps: 45, gridN: 24,
      name: '线性可分（η=0.5）',
      note: '左下、右上两团。一条直线就能切开，损失会一路降到很小。'
    },
    lrSlow: {
      engine: 'logreg', ds: 'linear2', lr: 0.05, steps: 45,
      name: '线性可分（η=0.05）',
      note: '同一批数据，学习率缩小十倍。45 步之后还没走完 —— 这就是「欠训练」。'
    },
    lrXor: {
      engine: 'logreg', ds: 'xor4', lr: 0.5, steps: 45, gridN: 24,
      name: '四角异类（η=0.5，学习率偏大）',
      note: '对角同类，一条直线最多只能分对 3/5。而且 η=0.5 太大，损失在 0.7 和 1.0 之间来回跳 —— 不可分叠加过冲，双重打击。'
    },
    lrXorSmall: {
      engine: 'logreg', ds: 'xor4', lr: 0.2, steps: 60, gridN: 24,
      name: '四角异类（η=0.2，不跳了）',
      note: '学习率降到 0.2，损失平稳了 —— 但准确率仍然只有 60%。振荡是学习率的问题，分不开是模型的问题，两件事要分开看。'
    },
    lrCircles: {
      engine: 'logreg', ds: 'circles', lr: 0.2, steps: 60, gridN: 24,
      name: '同心圆（直线的极限）',
      note: '内圈外圈中心重合。最好的那条直线也就跟随便一条差不多 —— 对数损失几乎停在 ln2 不动。梯度下降不是没跑，是这里压根没有更好的解。'
    },
    lrMoons: {
      engine: 'logreg', ds: 'moons', lr: 0.5, steps: 60, gridN: 24,
      name: '两个月牙（互相咬合）',
      note: '月牙两端咬在一起，直线切不进去。准确率会卡在一个明显低于 100% 的水平 —— 差多少，就是「直线能做的事」的上限。'
    }
  };

  function listKeys() { return Object.keys(PRESETS); }

  /* ==========================================================================
     13. 对外接口
     ========================================================================== */
  var OPT_KEYS = ['lr', 'steps', 'K', 'maxIter', 'seed', 'gridN', 'maxDepth',
                  'metric', 'queries', 'table', 'ds'];

  function withOpts(preset, opts) {
    var p = {};
    Object.keys(preset).forEach(function (k) { p[k] = preset[k]; });
    if (opts) {
      OPT_KEYS.forEach(function (k) { if (opts[k] !== undefined) p[k] = opts[k]; });
    }
    return p;
  }

  /**
   * 一次跑完，返回全部帧。
   * 帧是**纯数据的深拷贝快照** —— 页面拿到后只管画，不需要再问算法任何问题。
   */
  function run(key, opts) {
    var base = PRESETS[key];
    if (!base) throw new Error('未知算例：' + key);
    var preset = withOpts(base, opts);

    var frames = [];
    var ctx = { engine: preset.engine, key: key, preset: preset };

    function push(f) {
      f.key = key;
      f.engine = preset.engine;
      f.fnKey = preset.ds || preset.table || null;
      f.optKey = preset.engine;
      f.lr = (typeof preset.lr === 'number') ? preset.lr : null;
      f.i = frames.length;
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
    }

    var result = null;
    if (preset.engine === 'kmeans') result = runKmeans(preset, push, ctx);
    else if (preset.engine === 'tree') result = runTree(preset, push, ctx);
    else if (preset.engine === 'knn') result = runKnn(preset, push, ctx);
    else if (preset.engine === 'logreg') result = runLogreg(preset, push, ctx);

    return {
      frames: frames, result: result, key: key, engine: preset.engine,
      name: preset.name, note: preset.note,
      paramText: paramText(preset)
    };
  }

  function paramText(p) {
    if (p.engine === 'kmeans') return 'K=' + p.K + '，初始种子 ' + p.seed;
    if (p.engine === 'tree') return (p.metric === 'gini' ? '基尼指数' : '信息熵') +
                                    '，最大深度 ' + p.maxDepth;
    if (p.engine === 'knn') return 'K=' + p.K;
    if (p.engine === 'logreg') return 'η=' + p.lr + '，' + p.steps + ' 步';
    return '';
  }

  var API = {
    run: run,
    checkFrame: checkFrame,
    listKeys: listKeys,
    PRESETS: PRESETS,
    DATASETS: DATASETS,
    TABLES: TABLES,
    /* 下面这些给自动化测试直接调用，页面用不到 */
    _kmeans: { nearestCentroid: nearestCentroid, kmeansAssign: kmeansAssign,
               kmeansUpdate: kmeansUpdate, kmeansInertia: kmeansInertia },
    _impurity: { countsOf: countsOf, entropy: entropy, gini: gini,
                 partition: partition, scoreSplit: scoreSplit, buildTree: buildTree },
    _knn: { knnQuery: knnQuery, knnClassify: knnClassify },
    _logreg: { sigmoid: sigmoid, logregPredict: logregPredict, logregLoss: logregLoss,
               logregGrad: logregGrad, logregNumGrad: logregNumGrad }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.CpClassicEngine = API;

})(typeof window !== 'undefined' ? window : this);

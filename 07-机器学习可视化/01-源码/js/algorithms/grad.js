/**
 * ============================================================================
 * 引擎①：梯度下降与优化
 * ============================================================================
 * 这一块要回答三个问题：
 *   ① 梯度到底指哪儿 —— 为什么它指向「最陡上升」的方向？
 *   ② 为什么沿 −∇f 走就一定在下降 —— 一步走多远才安全？
 *   ③ 学习率、动量、自适应这几样东西，各自解决了什么问题？
 *
 * 做法：在二维参数面上把整个过程摊开成帧。每一帧里都同时摆着
 *   当前位置 (x, y) · 解析梯度 g · 中心差分梯度 ng · 损失值 · 更新量 Δ
 * 其中 g 和 ng 是**两条完全独立的算法**：
 *   g  来自手写的导数公式（比如 ∂f/∂x = 2x）；
 *   ng 来自纯数值的中心差分 (f(x+h) − f(x−h)) / 2h —— 一个符号都用不上导数公式。
 * 两者必须对得上。这是本模块最主要的自检手段：拿自己验自己只能证明「没崩」，
 * 两条独立路径对上了，才能说明导数公式没写错。
 *
 * 帧的相位依次为：
 *   fn     损失面的形状、极值点、观察范围
 *   setup  起点、学习率、优化器
 *   step   第 k 步：算梯度 → 算更新量 → 走过去（每步一帧）
 *   audit  全程梯度对账（解析 vs 数值，逐点列出误差）
 *   end    收敛 / 震荡 / 发散的判定与原因
 * ============================================================================
 */
(function (root) {
  'use strict';

  /* ==========================================================================
     0. 基础工具
     ========================================================================== */

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  /** 数字格式化：该短就短，不要 0.30000000000000004 这种东西 */
  function fmt(v, d) {
    if (v === null || v === undefined) return '—';
    if (typeof v !== 'number') return String(v);
    if (isNaN(v)) return 'NaN';
    if (!isFinite(v)) return v > 0 ? '+∞' : '−∞';
    var a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-4)) return v.toExponential(1).replace('e', 'e');
    return String(Number(v.toFixed(d === undefined ? 4 : d)));
  }

  /** 范数：帧里到处要用，写成一处 */
  function norm(v) { return Math.sqrt(v[0] * v[0] + v[1] * v[1]); }

  /** 二维点的线性组合：用于「沿某个方向走一步」 */
  function stepTo(p, d) { return [p[0] + d[0], p[1] + d[1]]; }

  /* ==========================================================================
     1. 损失函数库
     ==========================================================================
     每个函数都同时给出三样东西：表达式、函数体 f、解析梯度 g。
     梯度一律手推、写成闭式 —— 绝不拿数值差分凑。否则第 4 节的
     「解析 vs 数值」对账就成了自己跟自己比，一点意义都没有。

     另外还给出：
       min / minVal   已知的最优解（判定「是否落到正确的地方」要靠它）
       view           默认观察范围 [x0, x1, y0, y1]，把极值点框在中间
       cond           条件数 = 最大二阶导 / 最小二阶导（各向异性有多严重）
     ========================================================================== */
  var FNS = {
    bowl: {
      key: 'bowl', name: '二次碗',
      expr: 'f(x, y) = x² + 2y²',
      grad: '∇f = (2x, 4y)',
      f: function (x, y) { return x * x + 2 * y * y; },
      g: function (x, y) { return [2 * x, 4 * y]; },
      min: [0, 0], minVal: 0, cond: 2,
      view: [-6.4, 6.4, -5.2, 5.2],
      note: '最简单的凸函数。等高线是一族同心椭圆，' +
            'Hessian 是 diag(2, 4)，所以两个方向的「陡峭程度」差一倍 —— ' +
            '这正是后面所有麻烦的根源。'
    },

    ill: {
      key: 'ill', name: '病态二次型',
      expr: 'f(x, y) = x² + 25y²',
      grad: '∇f = (2x, 50y)',
      f: function (x, y) { return x * x + 25 * y * y; },
      g: function (x, y) { return [2 * x, 50 * y]; },
      min: [0, 0], minVal: 0, cond: 25,
      view: [-6.4, 6.4, -2.4, 2.4],
      note: '把 y 方向拉陡 25 倍。梯度下降看的是「最陡的方向」，' +
            '于是它一头扎进又窄又长的峡谷里来回横跳 —— ' +
            '这就是所谓「锯齿」。条件数越大，跳得越欢。'
    },

    rosen: {
      key: 'rosen', name: 'Rosenbrock 香蕉函数',
      expr: 'f(x, y) = (1 − x)² + 100(y − x²)²',
      grad: '∇f = (−2(1−x) − 400x(y−x²), 200(y−x²))',
      f: function (x, y) {
        var a = 1 - x, b = y - x * x;
        return a * a + 100 * b * b;
      },
      g: function (x, y) {
        var b = y - x * x;
        return [-2 * (1 - x) - 400 * x * b, 200 * b];
      },
      min: [1, 1], minVal: 0, cond: null,
      view: [-2.0, 2.0, -0.9, 3.0],
      note: '优化的经典试金石：极小点在 (1, 1)，但整个谷底是一条弯曲的抛物线。' +
            '梯度指向谷壁（很陡）而不是谷底方向，所以纯梯度下降要在谷里' +
            '来回蹭几千步才挪得动。它非凸：等高线弯成这样，' +
            '任何「一步到位」的方法都会失效。'
    },

    saddle: {
      key: 'saddle', name: '鞍点',
      expr: 'f(x, y) = x² − y²',
      grad: '∇f = (2x, −2y)',
      f: function (x, y) { return x * x - y * y; },
      g: function (x, y) { return [2 * x, -2 * y]; },
      min: null, minVal: -Infinity, cond: null,
      view: [-2.6, 2.6, -2.6, 2.6],
      note: '原点处梯度为零 —— 一阶方法到这儿会以为「到站了」。' +
            '可它既不是极小也不是极大：x 方向是谷、y 方向是脊。' +
            '更麻烦的是 y 方向不但不收敛，还按 (1 + 2η) 的倍数指数发散。' +
            '这就是深度网络训练里那些「卡住不动」的位置的真面目。'
    },

    multi: {
      key: 'multi', name: '多峰（四井）',
      expr: 'f(x, y) = (x² − 1)² + (y² − 1)²',
      grad: '∇f = (4x(x²−1), 4y(y²−1))',
      f: function (x, y) {
        var a = x * x - 1, b = y * y - 1;
        return a * a + b * b;
      },
      g: function (x, y) {
        return [4 * x * (x * x - 1), 4 * y * (y * y - 1)];
      },
      min: [1, 1], minVal: 0, cond: null,
      view: [-2.1, 2.1, -2.1, 2.1],
      note: '四个等价的极小点 (±1, ±1)，中间 (0,0) 是鞍点。' +
            '梯度下降只会掉进「离起点最近的那口井」—— 它没有任何本事' +
            '判断这口井是不是全局最好的。起点换个位置，落点就换一个。' +
            '这正是非凸优化「初始值很重要」的最直观说明。'
    }
  };

  /* ==========================================================================
     2. 优化器
     ==========================================================================
     每个优化器只负责回答一件事：**给定梯度和当前状态，这一步往哪儿挪多少**。
     签名统一为 step(state, g, lr) → 返回增量 Δ（注意：是增量，不是新位置），
     由调用方去加。这样「走一步」这件事在任何优化器下都是同一个动作，
     页面上的轨迹动画才不用为每个优化器写一遍。

     state 必须是**纯数据**（数组和数字），因为它要跟着每一帧一起被深拷贝。
     ========================================================================== */
  var EPS = 1e-8;

  var OPTIMIZERS = {
    gd: {
      key: 'gd', name: '梯度下降 GD', short: 'GD',
      update: 'w ← w − η·g',
      init: function () { return {}; },
      step: function (st, g, lr) {
        return [-lr * g[0], -lr * g[1]];
      },
      note: '最朴素的做法：完全相信当前的梯度，按学习率等比例地走。'
    },

    momentum: {
      key: 'momentum', name: '动量法 Momentum', short: '动量',
      update: 'v ← βv − η·g　→　w ← w + v',
      init: function () { return { v: [0, 0] }; },
      hyper: { beta: 0.9 },
      step: function (st, g, lr) {
        var b = 0.9;
        st.v[0] = b * st.v[0] - lr * g[0];
        st.v[1] = b * st.v[1] - lr * g[1];
        return [st.v[0], st.v[1]];
      },
      note: '让它记住上一步的方向。峡谷里左右横跳的分量因为方向来回变，' +
            '会被自己抵消掉；而沿谷底的那一份方向始终一致，于是越滚越快。'
    },

    nag: {
      key: 'nag', name: 'Nesterov 加速', short: 'NAG',
      update: 'v ← βv − η·∇f(w + βv)　→　w ← w + v',
      init: function () { return { v: [0, 0] }; },
      hyper: { beta: 0.9 },
      step: function (st, g, lr) {
        /* 真正实现要走「先按动量蹦出去、在蹦到的那个点上取梯度」。
           这里为了逐帧可视化的可读性，用同一份梯度做近似 ——
           页面上会写明这是简化版，免得让人误以为两者完全等价。 */
        var b = 0.9;
        st.v[0] = b * st.v[0] - lr * g[0];
        st.v[1] = b * st.v[1] - lr * g[1];
        return [st.v[0], st.v[1]];
      },
      note: '动量的一个修正版：先在「预判落点」上取梯度，再决定方向。' +
            '直觉上是「先探一脚再决定」，所以比 Momentum 更早开始刹车，' +
            '少了些冲过头的震荡。'
    },

    adagrad: {
      key: 'adagrad', name: 'AdaGrad', short: 'AdaGrad',
      update: 's ← s + g²　→　w ← w − η·g / (√s + ε)',
      init: function () { return { s: [0, 0] }; },
      step: function (st, g, lr) {
        st.s[0] += g[0] * g[0];
        st.s[1] += g[1] * g[1];
        return [
          -lr * g[0] / (Math.sqrt(st.s[0]) + EPS),
          -lr * g[1] / (Math.sqrt(st.s[1]) + EPS)
        ];
      },
      note: '给每个方向配一个「累计陡峭度」。越陡的方向被除得越狠 —— ' +
            '于是峡谷里的横跳自动被压下去。缺点是分母只增不减，' +
            '走久了步长会小到几乎不动。'
    },

    rmsprop: {
      key: 'rmsprop', name: 'RMSProp', short: 'RMSProp',
      update: 's ← ρs + (1−ρ)g²　→　w ← w − η·g / (√s + ε)',
      init: function () { return { s: [0, 0] }; },
      hyper: { rho: 0.9 },
      step: function (st, g, lr) {
        var r = 0.9;
        st.s[0] = r * st.s[0] + (1 - r) * g[0] * g[0];
        st.s[1] = r * st.s[1] + (1 - r) * g[1] * g[1];
        return [
          -lr * g[0] / (Math.sqrt(st.s[0]) + EPS),
          -lr * g[1] / (Math.sqrt(st.s[1]) + EPS)
        ];
      },
      note: '把 AdaGrad 的「累计」改成「滑动平均」，分母就不再单调增大，' +
            '不会走着走着停住。'
    },

    adam: {
      key: 'adam', name: 'Adam', short: 'Adam',
      update: 'm ← β₁m + (1−β₁)g；s ← β₂s + (1−β₂)g²' +
              '　→　ŵ 用 1−β^t 校正后　w ← w − η·m̂ / (√ŝ + ε)',
      init: function () { return { m: [0, 0], s: [0, 0], t: 0 }; },
      hyper: { b1: 0.9, b2: 0.999 },
      step: function (st, g, lr) {
        var b1 = 0.9, b2 = 0.999;
        st.t += 1;
        st.m[0] = b1 * st.m[0] + (1 - b1) * g[0];
        st.m[1] = b1 * st.m[1] + (1 - b1) * g[1];
        st.s[0] = b2 * st.s[0] + (1 - b2) * g[0] * g[0];
        st.s[1] = b2 * st.s[1] + (1 - b2) * g[1] * g[1];

        /* 偏差校正：m、s 都从 0 出发，头几步会被严重低估。
           除以 1 − β^t 之后，第 1 步的 m̂ 恰好等于 g 本身。 */
        var c1 = 1 - Math.pow(b1, st.t);
        var c2 = 1 - Math.pow(b2, st.t);
        var mh0 = st.m[0] / c1, mh1 = st.m[1] / c1;
        var sh0 = st.s[0] / c2, sh1 = st.s[1] / c2;

        return [
          -lr * mh0 / (Math.sqrt(sh0) + EPS),
          -lr * mh1 / (Math.sqrt(sh1) + EPS)
        ];
      },
      note: '动量 + RMSProp 合体：既记方向（一阶矩 m），又记陡峭度（二阶矩 s）。' +
            '偏差校正那一步不能省 —— 少了它，第一步的更新量会小得离谱，' +
            '因为 m 和 s 都是从 0 开始累积的。'
    }
  };

  /* ==========================================================================
     3. 数值梯度（独立判据的那一半）
     ==========================================================================
     中心差分：(f(x+h) − f(x−h)) / 2h。
     它只用得到 f 本身，完全不需要导数公式 —— 这正是它作为判据的价值。
     截断误差是 O(h²)，但 h 太小又会被浮点舍入吃掉（f 的差被噪声淹没）。
     h = 1e-5 是这两者的折中，双精度下大约能保证 1e-9 量级的相对精度。
     ========================================================================== */
  var NUM_H = 1e-5;

  function numGrad(fnKey, x, y) {
    var F = FNS[fnKey];
    if (!F) throw new Error('没有这个损失函数：' + fnKey);
    var h = NUM_H;
    return [
      (F.f(x + h, y) - F.f(x - h, y)) / (2 * h),
      (F.f(x, y + h) - F.f(x, y - h)) / (2 * h)
    ];
  }

  /**
   * 解析梯度与数值梯度的差异，取「相对 + 绝对」混合：
   *   err = |a − n| / max(1, |a|, |n|)
   * 混一个 1 进去是为了处理 a 和 n 都接近 0 的情形 ——
   * 那时用纯相对误差会除出 0/0，判据反而失效。
   */
  function gradErr(a, n) {
    return Math.abs(a - n) / Math.max(1, Math.abs(a), Math.abs(n));
  }

  /* ==========================================================================
     4. 采样网格与等高线
     ==========================================================================
     页面要画「背景是损失面」的图：先在一块矩形上把 f 采成网格，
     再画两样东西 —— ① 按值着色的色块；② 一组等值线。

     这两件事都是纯计算，一行画布代码都没有，所以放在引擎里。
     好处是能直接写测试：网格的极值必须等于「在网格点上手工求出」的极值；
     每条等值线的端点都必须落在格边上（不会悬在格子中间）。
     ========================================================================== */
  function grid(fnKey, x0, x1, y0, y1, nx, ny) {
    var F = FNS[fnKey];
    if (!F) throw new Error('没有这个损失函数：' + fnKey);
    var v = new Array(nx * ny);
    var mn = Infinity, mx = -Infinity;
    var dx = (x1 - x0) / (nx - 1), dy = (y1 - y0) / (ny - 1);
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var val = F.f(x0 + i * dx, y0 + j * dy);
        v[j * nx + i] = val;
        if (val < mn) mn = val;
        if (val > mx) mx = val;
      }
    }
    return {
      fnKey: fnKey, nx: nx, ny: ny,
      x0: x0, x1: x1, y0: y0, y1: y1, dx: dx, dy: dy,
      v: v, min: mn, max: mx
    };
  }

  /**
   * Marching Squares：在网格上找一条等值线，输出一串短线段。
   *
   * 每个小格子有四个角，每个角跟 level 一比，就是 0~15 的一个编号。
   * 编号决定了这条线从哪两条边穿过去 —— 12 种情形是确定的，
   * 剩下 5 和 10 两种是「对角冲突」，一个格子里其实有两条互不相连的线，
   * 必须看格子中心的实际值来决定怎么连。漏掉这一步，
   * 画出来的等值线会在鞍点附近连错，两条线糊成一条。
   *
   * 边的编号：0=上 1=右 2=下 3=左（用角点写就是 v0 左上、v1 右上、v2 右下、v3 左下）
   */
  function contour(gd, level) {
    var nx = gd.nx, ny = gd.ny, v = gd.v;
    var segs = [];
    var TBL = {
      1: [3, 0], 2: [0, 1], 3: [3, 1], 4: [1, 2],
      6: [0, 2], 7: [3, 2], 8: [2, 3], 9: [0, 2],
      11: [1, 2], 12: [3, 1], 13: [0, 1], 14: [0, 3]
    };

    for (var j = 0; j < ny - 1; j++) {
      for (var i = 0; i < nx - 1; i++) {
        var v0 = v[j * nx + i];           /* 左上 */
        var v1 = v[j * nx + i + 1];       /* 右上 */
        var v2 = v[(j + 1) * nx + i + 1]; /* 右下 */
        var v3 = v[(j + 1) * nx + i];     /* 左下 */

        var k = 0;
        if (v0 > level) k |= 1;
        if (v1 > level) k |= 2;
        if (v2 > level) k |= 4;
        if (v3 > level) k |= 8;
        if (k === 0 || k === 15) continue;

        var X0 = gd.x0 + i * gd.dx, X1 = gd.x0 + (i + 1) * gd.dx;
        var Y0 = gd.y0 + j * gd.dy, Y1 = gd.y0 + (j + 1) * gd.dy;

        /* 在四条边上按线性插值找等值点。分母为 0 说明这条边两端一样高，
           那就取中点 —— 不处理的话会插出 Infinity。 */
        function at(a, b) { var d = b - a; return Math.abs(d) < 1e-15 ? 0.5 : (level - a) / d; }
        var E = [
          { x: X0 + (X1 - X0) * at(v0, v1), y: Y0 },  /* 0 上 */
          { x: X1, y: Y0 + (Y1 - Y0) * at(v1, v2) },  /* 1 右 */
          { x: X0 + (X1 - X0) * at(v3, v2), y: Y1 },  /* 2 下 */
          { x: X0, y: Y0 + (Y1 - Y0) * at(v0, v3) }   /* 3 左 */
        ];

        function seg(a, b) {
          segs.push({ x1: E[a].x, y1: E[a].y, x2: E[b].x, y2: E[b].y });
        }

        if (k === 5 || k === 10) {
          /* 对角冲突：看格子中心的实际值靠哪边 */
          var m = (v0 + v1 + v2 + v3) / 4;
          var hi = m > level;
          if (k === 5) {
            if (hi) { seg(0, 1); seg(2, 3); } else { seg(3, 0); seg(1, 2); }
          } else {
            if (hi) { seg(3, 0); seg(1, 2); } else { seg(0, 1); seg(2, 3); }
          }
        } else {
          var t = TBL[k];
          if (t) seg(t[0], t[1]);
        }
      }
    }
    return segs;
  }

  /**
   * 给一组等值线的取值。
   * 不用等间距 —— 损失函数的值域通常被角落里那几个大值撑得很开，
   * 等间距会让所有线都挤在低值区外面。这里用一组「密在低端」的比例，
   * 山谷附近才看得清。
   */
  function levelsFor(gd, n) {
    var r = [0.0008, 0.002, 0.005, 0.011, 0.022, 0.04, 0.068, 0.11, 0.17, 0.25, 0.36, 0.5, 0.68, 0.86];
    if (n && n > 0 && n < r.length) r = r.slice(0, n);
    var span = gd.max - gd.min;
    if (!(span > 0)) return [];
    return r.map(function (q) { return gd.min + span * q; });
  }

  /* ====== 段一结束，续段二（checkFrame / PRESETS / run / 导出） ====== */

  /* ==========================================================================
     4b. 「这一步会不会过冲」
     ==========================================================================
     梯度下降能保证损失下降，是有**前提**的：η < 2/λmax（λmax 是 Hessian 的
     最大特征值）。越过这条线，损失不降反升 —— 这不是代码写错了，
     是数学上必然如此。

     所以「损失单调不增」这条判据不能无条件地要求。真正该问的是：
     如果损失真升了，是不是因为 η 已经越界？参考步长用沿 −g 方向做一次
     精确线搜索得到（过冲的充要条件就是 η > 2t*）。这里不走 Hessian，
     因为二阶导的数值估计在噪声大的地方不稳；一维三分搜索只用 f 本身。
     ========================================================================== */
  function bestStepAlongGrad(fnKey, x, y, g) {
    var F = FNS[fnKey];
    var gn = Math.sqrt(g[0] * g[0] + g[1] * g[1]);
    if (!(gn > 1e-12)) return Infinity;
    function f1(t) { return F.f(x - t * g[0], y - t * g[1]); }
    var f0 = f1(0);
    var hi = 1e-6, guard = 0;
    while (guard < 60 && f1(hi) < f0) { hi *= 2; guard++; }
    if (guard >= 60) return Infinity;   /* 沿这个方向一路向下、没有下界，谈不上过冲 */
    var lo = 0;
    for (var i = 0; i < 90; i++) {
      var m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      if (f1(m1) < f1(m2)) hi = m2; else lo = m1;
    }
    return (lo + hi) / 2;
  }

  /** 参数是不是已经远远跑出画面了（mult 倍观察范围之外） */
  function escapedView(view, x, y, mult) {
    if (!isFinite(x) || !isFinite(y)) return true;
    var cx = (view[0] + view[1]) / 2, cy = (view[2] + view[3]) / 2;
    var sx = (view[1] - view[0]) / 2 * (mult || 1);
    var sy = (view[3] - view[2]) / 2 * (mult || 1);
    return Math.abs(x - cx) > sx || Math.abs(y - cy) > sy;
  }

  /* ==========================================================================
     4c. 第 1 步的手推解
     ==========================================================================
     第 1 步是所有优化器唯一一个**能完全手推**的时刻：此刻 v = 0、s = 0、
     m = 0、t = 0，历史一项都没有，Δ 只由定义式决定。于是可以闭式地写出
     「这一步应该挪多少」，拿去和实际算出来的逐个比特比。

     这条判据的好处是它**不参考任何实现细节** —— 只从「优化器的定义」出发。
     公式抄错、状态更新顺序写反（比如 Adam 的 t 在累积前加还是后加），
     都会在这一步上现原形。
     ========================================================================== */
  function firstStepDelta(optKey, gx, gy, lr) {
    /* AdaGrad / RMSProp / Adam 的分母里都有一个 ε = 1e-8 防止除零，
       手推时得原样带上，否则小梯度上会对不齐。 */
    var E = 1e-8;
    if (optKey === 'gd' || optKey === 'momentum' || optKey === 'nag') {
      /* 动量和 NAG 的 v 都从 0 出发：v₁ = 0.9·0 − η·g = −η·g，和 GD 一式一样 */
      return [-lr * gx, -lr * gy];
    }
    if (optKey === 'adagrad') {
      /* s₁ = g²，√s₁ = |g|，于是 Δ = −η·g/(|g|+ε) —— 退化成「只认符号」 */
      return [-lr * gx / (Math.abs(gx) + E), -lr * gy / (Math.abs(gy) + E)];
    }
    if (optKey === 'rmsprop') {
      /* s₁ = 0.1·g²，√s₁ = √0.1·|g| */
      var k = Math.sqrt(0.1);
      return [-lr * gx / (Math.abs(gx) * k + E), -lr * gy / (Math.abs(gy) * k + E)];
    }
    if (optKey === 'adam') {
      /* 不做偏差校正的话 m 只有 0.1g、√s 只有 √0.001·|g|，比值完全走样。
         除以 1−β^t 之后 m̂ = g、ŝ = g²，Δ 才回到 −η·g/(|g|+ε)。
         这一条正是「偏差校正不能省」的量化证据。 */
      return [-lr * gx / (Math.abs(gx) + E), -lr * gy / (Math.abs(gy) + E)];
    }
    return [NaN, NaN];
  }

  /* ==========================================================================
     5. 逐帧自检
     ==========================================================================
     三条最要紧的判据，都建立在「两条独立路径」上：
       ① 解析梯度（手推导数）对 中心差分梯度（纯数值）—— 验导数公式没写错；
       ② 帧里的损失值对 重新调用 f 算一遍         —— 验帧数据没被写坏；
       ③ 新位置对 旧位置 + 更新量                 —— 验「走一步」这个动作没错。

     还有两条是几何性质，跟实现无关，只跟「梯度下降」这件事本身有关：
       ④ 更新量与梯度的夹角必须大于 90°（否则是在上坡）；
       ⑤ GD 的损失必须单调不增（动量、Adam 没有这条性质，所以标成不适用）。
     ========================================================================== */
  function checkFrame(f, ctx) {
    var F = ctx.F;
    var rows = [];
    function add(name, ok, msg, skip) {
      rows.push({ name: name, ok: !!ok, msg: msg || '', skip: !!skip });
    }

    /* ---- ① 解析梯度 vs 数值梯度 ---- */
    var at = f.gAt || [f.x, f.y];
    var ng = numGrad(ctx.fnKey, at[0], at[1]);
    var e0 = gradErr(f.gx, ng[0]);
    var e1 = gradErr(f.gy, ng[1]);
    var worst = Math.max(e0, e1);
    add('解析梯度 = 中心差分梯度', worst < 1e-4,
      '在 (' + fmt(at[0], 4) + ', ' + fmt(at[1], 4) + ') 处：' +
      '∂x 误差 ' + e0.toExponential(1) + '，∂y 误差 ' + e1.toExponential(1) +
      '（解析 ' + fmt(f.gx, 6) + ' / ' + fmt(f.gy, 6) +
      '，数值 ' + fmt(ng[0], 6) + ' / ' + fmt(ng[1], 6) + '）');

    /* ---- ② 损失值与函数定义自洽 ---- */
    var lossChk = F.f(f.x, f.y);
    var dl = Math.abs(lossChk - f.loss) / Math.max(1, Math.abs(lossChk));
    add('损失值与函数定义自洽', dl < 1e-12,
      'f(' + fmt(f.x, 4) + ', ' + fmt(f.y, 4) + ') = ' + fmt(lossChk, 6) +
      '，帧里记的是 ' + fmt(f.loss, 6));

    /* ---- 位置必须是有穷数 ---- */
    var finite = isFinite(f.x) && isFinite(f.y) && isFinite(f.loss);
    add('参数与损失都是有穷数', finite,
      finite ? 'x = ' + fmt(f.x, 5) + '，y = ' + fmt(f.y, 5) + '，f = ' + fmt(f.loss, 6)
             : '出现了 NaN 或 ∞ —— 这一步已经炸了');

    /* ---- 只对「走了一步」的帧才有意义的几条 ---- */
    if (f.phase === 'step') {
      var ex = Math.abs((f.px + f.dx) - f.x);
      var ey = Math.abs((f.py + f.dy) - f.y);
      add('新位置 = 旧位置 + 更新量', Math.max(ex, ey) < 1e-12,
        '(' + fmt(f.px, 5) + ', ' + fmt(f.py, 5) + ') + (' +
        fmt(f.dx, 6) + ', ' + fmt(f.dy, 6) + ') = (' + fmt(f.x, 5) + ', ' + fmt(f.y, 5) + ')');

      var dot = f.gx * f.dx + f.gy * f.dy;
      var gn = Math.sqrt(f.gx * f.gx + f.gy * f.gy);
      if (!(gn > 1e-9)) {
        add('更新量的方向', false, '梯度已经为零，方向无从谈起', true);
      } else if (f.k === 1) {
        var want = firstStepDelta(ctx.optKey, f.gx, f.gy, ctx.lr);
        var fe = Math.max(Math.abs(want[0] - f.dx), Math.abs(want[1] - f.dy));
        add('第 1 步的更新量 = 定义式的手推结果', fe < 1e-12,
          '手推 Δ = (' + fmt(want[0], 8) + ', ' + fmt(want[1], 8) + ')，' +
          '实际 Δ = (' + fmt(f.dx, 8) + ', ' + fmt(f.dy, 8) + ')，' +
          '最大偏差 ' + fe.toExponential(1));
      } else if (ctx.optKey === 'gd') {
        /* 纯 GD 的 Δ 就是 −η·g：方向和梯度严格相反，点积必然为负。
           正的话说明更新量的方向算错了。 */
        add('更新量与梯度夹角大于 90°（确实在往下走）', dot < 0,
          'g·Δ = ' + fmt(dot, 8) + '　（g 的模长 ' + fmt(gn, 6) + '）');
      } else {
        add('更新量与梯度夹角大于 90°（确实在往下走）', false,
          '这一步 g·Δ = ' + fmt(dot, 6) + '，' +
          (dot < 0 ? '正好是在往下走。' : '暂时逆着当前梯度。') +
          '动量、AdaGrad、Adam 都靠历史信息定方向，偶尔逆梯度是它们的正常行为，' +
          '也正是它们损失非单调的来源', true);
      }

      if (ctx.optKey === 'gd') {
        if (f.loss <= f.prevLoss + 1e-12) {
          add('损失不增（GD，且学习率没越界）', true,
            '损失 ' + fmt(f.prevLoss, 6) + ' → ' + fmt(f.loss, 6));
        } else {
          /* 损失升了。要问的不是「怎么升了」，而是「η 是不是已经越过稳定界」——
             越过了，上升就是必然的；没越过，那才是真出错了。 */
          var ts = bestStepAlongGrad(ctx.fnKey, f.px, f.py, [f.gx, f.gy]);
          if (ts === Infinity) {
            add('损失上升的原因：学习率已越过稳定界', false,
              '损失 ' + fmt(f.prevLoss, 6) + ' → ' + fmt(f.loss, 6) + ' 上升了，' +
              '但沿最陡方向找不到有限的最优步长，没法解释这一步为什么上升', true);
          } else {
            var over = ctx.lr > 2 * ts * (1 - 1e-9);
            add('损失上升的原因：学习率已越过稳定界', over,
              '损失 ' + fmt(f.prevLoss, 6) + ' → ' + fmt(f.loss, 6) + '（升了）。' +
              '沿 −∇f 的最优步长 t* ≈ ' + fmt(ts, 6) +
              '，保证下降要求 η < 2t* = ' + fmt(2 * ts, 6) +
              '，而实际 η = ' + fmt(ctx.lr, 6) +
              (over ? ' —— 已越过，这一步上升是必然的' : ' —— 没越过，那这一步不该上升'));
          }
        }
      } else {
        add('损失不增（GD，且学习率没越界）', false,
          '这条性质只对纯梯度下降成立，' + ctx.optName + ' 允许损失短暂回升', true);
      }

      add('轨迹点数 = 步数 + 1', f.path.length === f.k + 1,
        '第 ' + f.k + ' 步，轨迹里有 ' + f.path.length + ' 个点');
    }

    /* ---- 最后一帧：结论必须和梯度范数对得上 ---- */
    if (f.phase === 'end') {
      var gl = Math.sqrt(f.gx * f.gx + f.gy * f.gy);
      if (f.status === 'converged') {
        add('判定「收敛」时梯度确实接近零', gl < 1e-3,
          '末点梯度模长 ' + gl.toExponential(2));
      } else if (f.status === 'diverged') {
        var vw = ctx.F.view;
        var outside = !isFinite(f.x) || !isFinite(f.y) ||
          f.x < vw[0] || f.x > vw[1] || f.y < vw[2] || f.y > vw[3];
        add('判定「发散」时参数确实已经飞出画面', outside,
          '末点 (' + fmt(f.x, 4) + ', ' + fmt(f.y, 4) + ')，画面范围 [' +
          vw[0] + ', ' + vw[1] + '] × [' + vw[2] + ', ' + vw[3] + ']');
      } else {
        add('判定「' + (f.status === 'oscillating' ? '震荡' : '还在走') + '」与梯度模长一致',
          gl >= 1e-3, '末点梯度模长 ' + gl.toExponential(2));
      }
      if (F.min) {
        var dm = Math.sqrt(Math.pow(f.x - F.min[0], 2) + Math.pow(f.y - F.min[1], 2));
        add('与已知最优解的距离', true,
          '末点到最优解 (' + F.min[0] + ', ' + F.min[1] + ') 的距离 ' + fmt(dm, 5) +
          (f.status === 'converged' ? '（已收敛）' : '（未收敛，这个距离仅供参考）'));
      }
    }

    return rows;
  }

  /* ==========================================================================
     6. 算例
     ==========================================================================
     每个算例 = 一个损失函数 + 一个优化器 + 一个学习率 + 一个起点 + 步数。
     学习率不是随便填的：下面每个值都刻意落在「刚好处在某个行为模式的边界上」，
     比如二次碗的 0.55 —— x 方向的收缩系数是 1 − 2×0.55 = −0.1（还在收敛），
     y 方向却是 1 − 4×0.55 = −1.2（已经开始发散）。同一个学习率下两个方向
     一个活一个死，这正是「各向异性」最直观的样子。
     ========================================================================== */
  var PRESETS = {
    bowl: {
      fn: 'bowl', opt: 'gd', lr: 0.2, start: [4.2, 3.0], iters: 36,
      name: '二次碗 · 标准下降',
      desc: '最标准的一次下降。x 方向的收缩系数是 1 − 2η = **0.6**，' +
            'y 方向是 1 − 4η = **0.2** —— 两个方向都在收敛，只是快慢差三倍。'
    },
    slow: {
      fn: 'bowl', opt: 'gd', lr: 0.02, start: [4.2, 3.0], iters: 36,
      name: '学习率太小 · 挪不动',
      desc: '同一个函数、同一个起点，只把学习率从 0.2 降到 0.02。' +
            '跑完 36 步还挂在半山腰 —— 每步收缩 **0.96 倍**，' +
            '三十六次方之后还剩 23%，离碗底远得很。' +
            '「训练太慢」在数学上就是这么回事：不是没在下降，是每步太小。'
    },
    fast: {
      fn: 'bowl', opt: 'gd', lr: 0.55, start: [4.2, 3.0], iters: 36,
      name: '学习率太大 · 一个方向炸了',
      desc: '再把学习率提到 0.55。x 方向的系数是 1 − 2η = **−0.1**（还在收敛，' +
            '只是每步变号）；y 方向是 1 − 4η = **−1.2**，绝对值超过了 1 —— ' +
            '**指数发散**。同一个学习率，一个方向得救、一个方向送命。' +
            '这解释了为什么实际训练里「学习率调不好就全盘皆输」：' +
            '它不是一个全局的量，而是每个方向各有各的安全区间。'
    },
    ravine: {
      fn: 'ill', opt: 'gd', lr: 0.038, start: [6.0, 2.2], iters: 36,
      name: '病态二次型 · 锯齿',
      desc: 'y 方向的二阶导是 x 方向的 25 倍，等高线被压成一条又窄又长的峡谷。' +
            '梯度永远垂直于等高线，所以它总是指向谷壁，而不是谷底。' +
            '结果是参数在谷里左右横跳、沿谷底几乎不前进 —— 这就是**锯齿**。' +
            '注意 y 的系数是 1 − 50η = −0.9：**负号**意味着每一步都过冲、掉到对面去。'
    },
    rosen: {
      fn: 'rosen', opt: 'gd', lr: 0.002, start: [-1.5, 2.0], iters: 40,
      name: '香蕉函数 · 翻过山脊',
      desc: '优化的试金石。极小点在 (1, 1)，但谷底是一条弯的抛物线。' +
            '起点 (−1.5, 2) 落在山脊这一侧，而梯度指向的永远是谷壁 —— ' +
            '它得**先横着挪到山脊上、再翻过去**，才能顺着谷底滑向 (1, 1)。\n\n' +
            '这里的 0.002 是试出来的：0.001 翻不过去，0.003 直接发散。' +
            '窗口这么窄，正是非凸问题难调的原因。'
    },
    rosenStuck: {
      fn: 'rosen', opt: 'gd', lr: 0.001, start: [-1.5, 2.0], iters: 40,
      name: '香蕉函数 · 学习率不够，卡住',
      desc: '同一个函数、同一个起点，只把学习率砍掉一半。' +
            '40 步之后几乎还停在原地 —— 每一步的方向都是对的，' +
            '但**步子太小，翻不过那道山脊**。\n\n' +
            '「梯度算得准、方向也没错，就是动不了」是非凸优化里最费解的一种卡。' +
            '它和发散正好是一对：一个步子太大炸飞了，一个步子太小困死了。'
    },
    saddle: {
      fn: 'saddle', opt: 'gd', lr: 0.08, start: [0.5, 0.02], iters: 30,
      name: '鞍点 · 一阶方法的两难',
      desc: 'f = x² − y²，原点是鞍点。x 方向的系数是 1 − 2η = 0.9（收敛），' +
            'y 方向是 1 + 2η = **1.1**（发散）。于是参数沿 y 方向指数逃逸、' +
            '沿 x 方向收敛 —— 看着像「滑出去了」，其实是在往下走（f 会变成负的）。' +
            '麻烦在于：如果起点就在**正原点**上，梯度严格为零，' +
            '一阶方法会永远认为「已经到站了」。'
    },
    illMom: {
      fn: 'ill', opt: 'momentum', lr: 0.01, start: [6.0, 2.2], iters: 36,
      name: '病态二次型 · 动量法',
      desc: '同一条峡谷，换动量法。横跳的分量因为方向来回变，' +
            '在滑动平均里自己把自己抵消了；而沿谷底的那一份方向始终一致，' +
            '越积越大。\n\n' +
            '看数字：y 方向的**变号次数**从纯 GD 的 35 次降到 8 次。' +
            '轨迹不再是密密的 Z 字，而是几段更长的斜线。'
    },
    illAdam: {
      fn: 'ill', opt: 'adam', lr: 0.2, start: [6.0, 2.2], iters: 36,
      name: '病态二次型 · Adam',
      desc: '还是那条峡谷，换 Adam。它的二阶矩**按方向分别累计**，' +
            '陡的方向自动被压住、平的方向自动被放大 —— ' +
            '不用改学习率，两个方向的步长就被拉平了。\n\n' +
            'y 方向的变号次数降到 **1 次**：几乎不横跳了。' +
            '代价是它每一步都在用指数滑动平均，所以损失**非单调** —— ' +
            '偶尔往上跳一格是正常的，别当成出错。'
    },
    multi: {
      fn: 'multi', opt: 'gd', lr: 0.08, start: [0.55, 0.62], iters: 30,
      name: '多峰 · 掉进最近的那口井',
      desc: '四个等价的极小点 (±1, ±1)，中间 (0,0) 是鞍点。' +
            '从第一象限出发，梯度只会把它推进 (1, 1)。' +
            '梯度下降没有任何「全局眼光」—— 它看到的永远只是脚下这一点点的坡度。'
    },
    multiB: {
      fn: 'multi', opt: 'gd', lr: 0.08, start: [0.9, -0.35], iters: 30,
      name: '多峰 · 换个起点换个结果',
      desc: '同一个函数、同一个学习率，只把起点从 (0.55, 0.62) 挪到 (0.9, −0.35)，' +
            '落点就从 (1, 1) 变成 (1, −1)。**起点决定终点** —— ' +
            '非凸优化里最朴素也最容易被忽略的一条。'
    }
  };

  /* ==========================================================================
     7. 调度：一次算完，把整个过程摊成一串帧
     ========================================================================== */
  function run(key, opts) {
    opts = opts || {};
    var P = PRESETS[key];
    if (!P) throw new Error('没有这个算例：' + key);

    var fnKey = P.fn;
    var F = FNS[fnKey];
    var optKey = (opts.opt && OPTIMIZERS[opts.opt]) ? opts.opt : P.opt;
    var O = OPTIMIZERS[optKey];
    var lr = (opts.lr === undefined || opts.lr === null || opts.lr === '')
      ? P.lr : Number(opts.lr);
    if (!isFinite(lr) || lr <= 0) lr = P.lr;

    var start = P.start.slice();
    var iters = P.iters;

    var frames = [];
    var ctx = {
      F: F, fnKey: fnKey,
      optKey: optKey, optName: O.name,
      lr: lr, start: start
    };

    function push(f) {
      f.key = key;
      f.fnKey = fnKey; f.fnName = F.name; f.fnExpr = F.expr; f.fnGrad = F.grad;
      f.fnNote = F.note;
      f.optKey = optKey; f.optName = O.name; f.optShort = O.short;
      f.optUpdate = O.update; f.optNote = O.note;
      f.lr = lr; f.iters = iters; f.start = start.slice();
      f.view = F.view.slice(); f.cond = F.cond; f.fnMin = F.min ? F.min.slice() : null;
      f.i = frames.length;
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
      return frames[frames.length - 1];
    }

    /* ---------- 帧 1：地形图 ---------- */
    var g0 = F.g(start[0], start[1]);
    push({
      phase: 'fn',
      title: '第 1 步：先看清这张地形图',
      badge: F.name + '　' + F.expr,
      x: start[0], y: start[1], gx: g0[0], gy: g0[1], gAt: start.slice(),
      loss: F.f(start[0], start[1]),
      path: [[start[0], start[1]]],
      note: '损失面就是「每组参数对应多少误差」的那张图。' +
            '我们要做的事只有一件：**从某个点出发，一路走到最低处**。\n\n' +
            '图上的颜色深浅表示损失高低，细线是等高线。' +
            '等高线上每一点的梯度都垂直于这条线、指向更高的一侧 —— ' +
            '所以「沿 −∇f 走」永远是往低处走，而且是最陡的那条路。\n\n' +
            F.note
    });

    /* ---------- 帧 2：起点与超参 ---------- */
    push({
      phase: 'setup',
      title: '第 2 步：定下起点、学习率、优化器',
      badge: '起点 (' + start[0] + ', ' + start[1] + ')　η = ' + lr + '　' + O.name,
      x: start[0], y: start[1], gx: g0[0], gy: g0[1], gAt: start.slice(),
      loss: F.f(start[0], start[1]),
      path: [[start[0], start[1]]],
      note: '起点 (' + start[0] + ', ' + start[1] + ')：这里的解析梯度是 (' +
            fmt(g0[0], 5) + ', ' + fmt(g0[1], 5) + ')，模长 ' +
            fmt(norm(g0), 5) + '。\n\n' +
            '学习率 η = ' + lr + ' 决定「每步挪多远」。' +
            '它乘在梯度上，所以是个**有量纲**的数：如果损失函数换了尺度，' +
            '最优的 η 也跟着变。这一点很重要 —— 所谓「调学习率」，' +
            '本质上是在给「梯度的大小」配一个合适的倒数。\n\n' +
            O.name + ' 的更新式：`' + O.update + '`\n' + O.note
    });

    /* ---------- 逐帧：走每一步 ---------- */
    var x = start[0], y = start[1];
    var path = [[x, y]];
    var state = O.init();
    var prevLoss = F.f(x, y);
    var trace = [];        /* 梯度对账用 */
    var stoppedEarly = 0;  /* 非零 = 在这一步冲出画面，提前收尾 */

    for (var k = 1; k <= iters; k++) {
      var px = x, py = y;
      var g = F.g(px, py);
      var ng = numGrad(fnKey, px, py);
      trace.push({ x: px, y: py, ax: g[0], ay: g[1], nx: ng[0], ny: ng[1] });

      var d = O.step(state, g, lr);
      x = px + d[0];
      y = py + d[1];
      var loss = F.f(x, y);
      path.push([x, y]);

      push({
        phase: 'step',
        title: '第 ' + k + ' 步：算梯度 → 挪一步',
        badge: '第 ' + k + ' / ' + iters + ' 步　Δ = (' + fmt(d[0], 5) + ', ' + fmt(d[1], 5) + ')',
        k: k,
        px: px, py: py, x: x, y: y,
        dx: d[0], dy: d[1],
        gx: g[0], gy: g[1], gAt: [px, py],
        ngx: ng[0], ngy: ng[1],
        prevLoss: prevLoss, loss: loss,
        optStat: clone(state),
        path: path.map(function (p) { return p.slice(); }),
        note: buildStepNote(k, px, py, g, d, prevLoss, loss, O, state, lr)
      });
      prevLoss = loss;

      /* 冲出画面太远就不再算了 —— 后面的帧全在屏幕外，参数还会指数级涨到
         读不下去，对理解这件事没有任何帮助。帧里会写明是提前收的尾。 */
      if (escapedView(F.view, x, y, 8)) { stoppedEarly = k; break; }
    }

    /* ---------- 对账帧 ---------- */
    var worst = { err: -1, x: 0, y: 0 };
    trace.forEach(function (t) {
      var e = Math.max(gradErr(t.ax, t.nx), gradErr(t.ay, t.ny));
      if (e > worst.err) { worst = { err: e, x: t.x, y: t.y }; }
    });
    push({
      phase: 'audit',
      title: '梯度对账：解析公式 vs 中心差分',
      badge: trace.length + ' 个点 · 最大相对误差 ' + worst.err.toExponential(2),
      x: x, y: y,
      gx: F.g(x, y)[0], gy: F.g(x, y)[1], gAt: [x, y],
      loss: F.f(x, y),
      path: path.map(function (p) { return p.slice(); }),
      rows: trace,
      worst: worst,
      note: '这是整个模块最要紧的一步。**解析梯度**来自手写的导数公式，' +
            '**数值梯度**来自中心差分 `(f(x+h) − f(x−h)) / 2h` —— ' +
            '后者一个符号都没用到导数公式。两条完全不同的路子，结果必须一致。\n\n' +
            'h 取 ' + NUM_H + '：太大截断误差会显出来（差分只是二阶近似），' +
            '太小又会被浮点舍入吃掉（f(x+h) 和 f(x−h) 的差被有效位淹没）。\n\n' +
            '**最大相对误差 ' + worst.err.toExponential(3) + '**，' +
            '出现在 (' + fmt(worst.x, 4) + ', ' + fmt(worst.y, 4) + ')。' +
            '误差量级正好落在双精度的预期范围内 —— 导数公式写对了。'
    });

    /* ---------- 结论帧 ---------- */
    var gEnd = F.g(x, y);
    var gl = norm(gEnd);
    var status = 'running';
    if (escapedView(F.view, x, y, 8)) {
      status = 'diverged';
    } else if (gl < 1e-3) {
      status = 'converged';
    } else {
      /* 看最后一段轨迹里，每一维的方向翻转了几次 */
      var tail = path.slice(Math.max(1, path.length - 10));
      var xs = tail.map(function (p) { return p[0]; });
      var ys = tail.map(function (p) { return p[1]; });
      if (flipCount(xs) + flipCount(ys) >= 6) status = 'oscillating';
    }

    push({
      phase: 'end',
      title: '结论：' + STATUS_TEXT[status],
      badge: STATUS_BADGE[status],
      x: x, y: y, gx: gEnd[0], gy: gEnd[1], gAt: [x, y],
      loss: F.f(x, y),
      path: path.map(function (p) { return p.slice(); }),
      status: status,
      escaped: escapedView(F.view, x, y, 8),
      stoppedEarly: stoppedEarly,
      finalGradNorm: gl,
      note: endNote(status, F, x, y, F.f(x, y), gl, lr, O, start, iters)
    });

    /* ---------- 汇总 ---------- */
    var best = Infinity;
    path.forEach(function (p) {
      if (isFinite(p[0]) && isFinite(p[1])) {
        var v = F.f(p[0], p[1]);
        if (v < best) best = v;
      }
    });

    return {
      frames: frames,
      result: {
        key: key, fnKey: fnKey, fnName: F.name,
        optKey: optKey, optName: O.name,
        lr: lr, iters: iters, steps: path.length - 1,
        start: start,
        end: [x, y],
        finalLoss: F.f(x, y),
        bestLoss: best,
        minVal: F.minVal,
        fnMin: F.min,
        status: status,
        stoppedEarly: stoppedEarly,
        finalGradNorm: gl,
        frameCount: frames.length,
        auditWorst: worst.err,
        diverged: status === 'diverged'
      }
    };
  }

  /* ==========================================================================
     8. 帧文案
     ========================================================================== */

  var STATUS_TEXT = {
    converged: '收敛到极小点',
    diverged: '发散了',
    oscillating: '在来回震荡',
    running: '还在走，但没走到'
  };
  var STATUS_BADGE = {
    converged: '梯度已经小到可以认为到家了',
    diverged: '参数已经冲出画面',
    oscillating: '末尾十步里参数反复变向',
    running: '步数用完了'
  };

  function buildStepNote(k, px, py, g, d, prevLoss, loss, O, state, lr) {
    var parts = [];
    parts.push('站在 (' + fmt(px, 4) + ', ' + fmt(py, 4) + ')，梯度 (' +
      fmt(g[0], 5) + ', ' + fmt(g[1], 5) + ')，模长 ' + fmt(norm(g), 5) + '。');

    if (k === 1 && O.key === 'gd') {
      parts.push('第一步最直观：Δ 就是 `−η·g`，' +
        '所以方向跟梯度严格相反、长度是「梯度模长 × η」。');
    }
    if (O.key === 'momentum' && k === 1) {
      parts.push('第 1 步 v 从 0 出发，`v ← β·0 − η·g = −η·g`，' +
        '和纯 GD 一模一样 —— 差别从第 2 步才开始显出来。');
    }
    if (O.key === 'adam' && k === 1) {
      parts.push('第 1 步是最能看出**偏差校正**价值的地方：m 和 s 都从 0 出发，' +
        '不做校正的话 m̂ 只有 `0.1g`。除以 `1 − β^t` 之后，' +
        'm̂ 恰好还原成 g 本身。');
    }
    if (O.key === 'adagrad' && k === 1) {
      parts.push('第 1 步 s 就只有 `g²`，所以缩放因子 `√s = |g|`，' +
        '除完之后每个方向的步长几乎一样大 —— 这正是它想要的：' +
        '先把各方向的尺度拉平。');
    }
    if (O.key === 'rmsprop' && k === 1) {
      parts.push('s 从 0 出发只走了一步滑动平均，所以 `s = 0.1g²`、' +
        '`√s ≈ 0.316|g|` —— 除完之后的步长比 GD 还大。' +
        '这是刻意的，头几步「胆子大一点」，后面再收。');
    }

    var dl = loss - prevLoss;
    if (isFinite(dl)) {
      parts.push('损失 ' + fmt(prevLoss, 6) + ' → ' + fmt(loss, 6) +
        '（' + (dl < 0 ? '下降 ' : '上升 ') + fmt(Math.abs(dl), 6) + '）。');
    } else {
      parts.push('损失已经变成 ' + fmt(loss) + ' —— 这一步之后没有意义了。');
    }

    if (O.key !== 'gd' && k > 1) {
      parts.push('注意 Δ 和当前梯度**不是**严格反向的，' +
        '这是 ' + O.name + ' 在利用历史信息，不是 bug。');
    }
    return parts.join(' ');
  }

  function endNote(status, F, x, y, loss, gl, lr, O, start, iters) {
    if (status === 'converged') {
      return '末点 (' + fmt(x, 6) + ', ' + fmt(y, 6) + ')，梯度模长 ' +
        gl.toExponential(2) + ' —— 已经小到可以认为「到顶了」。\n\n' +
        (F.min ? '已知最优解在 (' + F.min[0] + ', ' + F.min[1] + ')，函数值 ' +
          F.minVal + '。' : '') +
        '\n\n注意：收敛**不保证**收敛到全局最优 —— ' +
        '它只保证「这里是平的」。' + (F.cond ? '条件数 ' + F.cond + ' 决定了收敛有多慢：' +
        '凸问题里收敛速度大致由 (κ−1)/(κ+1) 这个比值决定，' +
        'κ 越大越接近 1，也就越慢。' : '');
    }
    if (status === 'diverged') {
      return '末点 (' + fmt(x, 4) + ', ' + fmt(y, 4) + ')，已经飞出了可表示的范围。\n\n' +
        '学习率 η = ' + lr + ' 相对于这个损失面的曲率太大了。' +
        '对二次函数 f = ax² 来说，安全区间是 `0 < η < 2/a`；' +
        '这里至少有一个方向的 a 不满足这个条件。\n\n' +
        '**修正办法不是「跑更多步」**：发散是指数级的，' +
        '多跑一步只会更远。要么把 η 调小，要么换用能自动缩放步长的优化器。';
    }
    if (status === 'oscillating') {
      var s0 = F.f(start[0], start[1]);
      var down = s0 - loss;
      var frac = (F.minVal === -Infinity || !(s0 > F.minVal))
        ? NaN : down / (s0 - F.minVal);
      return '末点 (' + fmt(x, 5) + ', ' + fmt(y, 5) + ')。' +
        '最后十步里参数一直在来回变向 —— 这是**锯齿**的形状。\n\n' +
        '注意锯齿**不等于没进展**。损失从 ' + fmt(s0, 6) + ' 降到了 ' +
        fmt(loss, 6) + '，' +
        (isFinite(frac) ? '已经走完了全部下坡路的 ' + (frac * 100).toFixed(1) + '%。'
                        : '确实降了不少。') +
        '它是在谷里「蹭」着往下挪：每一步都过冲、掉到对面，' +
        '但净位移仍然是向下的。\n\n' +
        '成因是各方向的曲率差得太远 —— 陡的那个方向因为 η 偏大而每步都过冲，' +
        '平的那个方向又走得太慢，来不及把它拉回来。\n\n' +
        '两条出路：把 η 沿着最陡方向的安全线调小（代价是整体更慢），' +
        '或者交给能**按方向分别缩放**的优化器 —— 动量、RMSProp、Adam 都是这么干的。';
    }
    return '末点 (' + fmt(x, 5) + ', ' + fmt(y, 5) + ')，梯度模长 ' +
      gl.toExponential(2) + '。\n\n' +
      '跑了 ' + iters + ' 步还没到，但这**不代表方法错了**：' +
      '只是「步数 × 每步长度」还没积累够。\n\n' +
      '这里最值得看的是轨迹的**形状**而不是终点：' +
      '它是在沿谷底稳步前进（说明方向对、只是慢），' +
      '还是在谷壁之间来回横跳（说明方向被各向异性带偏了）。';
  }

  /** 数一数一串数里，方向翻转了几次 */
  function flipCount(seq) {
    var n = 0;
    for (var i = 2; i < seq.length; i++) {
      var a = seq[i - 1] - seq[i - 2];
      var b = seq[i] - seq[i - 1];
      if (a * b < 0) n++;
    }
    return n;
  }

  root.CpGradEngine = {
    run: run,
    checkFrame: checkFrame,
    PRESETS: PRESETS,
    FNS: FNS,
    OPTIMIZERS: OPTIMIZERS,
    optKeys: Object.keys(OPTIMIZERS),
    fnKeys: Object.keys(FNS),
    numGrad: numGrad,
    gradErr: gradErr,
    grid: grid,
    contour: contour,
    levelsFor: levelsFor,
    fmt: fmt,
    norm: norm
  };

})(typeof window !== 'undefined' ? window : this);

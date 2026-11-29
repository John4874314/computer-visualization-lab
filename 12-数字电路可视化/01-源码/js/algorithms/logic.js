/**
 * 数字电路可视化 —— 逻辑与电路引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 与项目四（计算机组成原理）严格分工：
 *   04 讲「数据怎么流过电路」—— 五段流水线、Cache 映射、运算方法、浮点表示。
 *   12 只讲「逻辑怎么变成电路」—— 布尔代数、卡诺图化简、组合电路、时序电路。
 *
 * 三个模块：
 *   (a) 布尔化简：真值表 → 最小项 → 卡诺图 → 最简表达式
 *   (b) 组合电路：门级网络求值，逐拍看信号传播
 *   (c) 时序电路：D 触发器与有限状态机，有时钟的概念
 *
 * 化简部分是真算的：用奎因-麦克拉斯基算法求质蕴含项，
 * 再用质蕴含表选最小覆盖，结果可以直接和手算对照。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、基本逻辑门
     ============================================================ */

  /**
   * 逻辑门定义。out 接收完整输入数组，**必须支持任意输入个数**。
   *
   * 第一版 AND/OR 只算了 a[0] 和 a[1]，而 MUX 里用了三输入与门，
   * 第三路输入被静默忽略 —— 多路选择器会选错通道。
   * 现在全部改成对输入数组做折叠，N 输入都能正确求值。
   */
  var GATES = {
    AND: {
      in: 2, sym: '&', name: '与门',
      out: function (a) { return a.every(function (x) { return x === 1; }) ? 1 : 0; }
    },
    OR: {
      in: 2, sym: '≥1', name: '或门',
      out: function (a) { return a.some(function (x) { return x === 1; }) ? 1 : 0; }
    },
    NOT: {
      in: 1, sym: '1', name: '非门',
      out: function (a) { return a[0] ? 0 : 1; }
    },
    NAND: {
      in: 2, sym: '&', name: '与非门',
      out: function (a) { return a.every(function (x) { return x === 1; }) ? 0 : 1; }
    },
    NOR: {
      in: 2, sym: '≥1', name: '或非门',
      out: function (a) { return a.some(function (x) { return x === 1; }) ? 0 : 1; }
    },
    XOR: {
      in: 2, sym: '=1', name: '异或门',
      out: function (a) {
        var p = 0;
        a.forEach(function (x) { p ^= (x ? 1 : 0); });
        return p;
      }
    },
    XNOR: {
      in: 2, sym: '=1', name: '同或门',
      out: function (a) {
        var p = 0;
        a.forEach(function (x) { p ^= (x ? 1 : 0); });
        return p ? 0 : 1;
      }
    }
  };

  /** 单变量布尔函数枚举：2^4 = 16 种 */
  function allBinaryFunctions() {
    var out = [];
    for (var mask = 0; mask < 16; mask++) {
      var table = [0, 1, 2, 3].map(function (i) {
        return (mask >> i) & 1;
      });
      out.push({ mask: mask, table: table });
    }
    return out;
  }

  /* ============================================================
     二、真值表与最小项
     ============================================================ */

  /**
   * 给定变量个数和「哪些最小项为 1」，产出真值表。
   * 变量顺序固定为 a, b, c, d（a 是最高位）。
   */
  function truthTable(nVars, ones, dontCares) {
    var total = 1 << nVars;
    var dc = {};
    (dontCares || []).forEach(function (m) { dc[m] = true; });
    var oneSet = {};
    ones.forEach(function (m) { oneSet[m] = true; });

    var rows = [];
    for (var m = 0; m < total; m++) {
      var bits = [];
      for (var b = nVars - 1; b >= 0; b--) {
        bits.push((m >> b) & 1);
      }
      rows.push({
        minterm: m,
        bits: bits,
        out: oneSet[m] ? 1 : (dc[m] ? null : 0)
      });
    }
    return { nVars: nVars, rows: rows, total: total };
  }

  /* ============================================================
     三、卡诺图
     ============================================================ */

  /**
   * 格雷码顺序 —— 卡诺图的关键：相邻格子只差一位。
   * 2 变量：[0,1,3,2]
   * 3 变量：[0,1,3,2,6,7,5,4]（按行/列分开用）
   */
  function grayOrder(n) {
    var out = [];
    for (var i = 0; i < (1 << n); i++) {
      out.push(i ^ (i >> 1));
    }
    return out;
  }

  /**
   * 生成卡诺图布局。
   * 行用 grayOrder(ceil(n/2))，列用 grayOrder(floor(n/2))。
   * 返回每个格子的坐标与最小项编号，供前端画表。
   */
  function karnaughLayout(nVars) {
    if (nVars === 2) {
      var r2 = grayOrder(1);
      var c2 = grayOrder(1);
      return build(r2, c2, 1, 1, nVars);
    }
    if (nVars === 3) {
      var r3 = grayOrder(1);      /* 2 行 */
      var c3 = grayOrder(2);      /* 4 列 */
      return build(r3, c3, 1, 2, nVars);
    }
    if (nVars === 4) {
      var r4 = grayOrder(2);
      var c4 = grayOrder(2);
      return build(r4, c4, 2, 2, nVars);
    }
    return null;
  }

  function build(rowCodes, colCodes, rowBits, colBits, nVars) {
    var cells = [];
    rowCodes.forEach(function (rc, ri) {
      colCodes.forEach(function (cc, ci) {
        /* 行码在高位，列码在低位 */
        var m = (rc << colBits) | cc;
        cells.push({
          row: ri,
          col: ci,
          rowCode: rc,
          colCode: cc,
          minterm: m
        });
      });
    });
    return {
      nVars: nVars,
      rows: rowCodes,
      cols: colCodes,
      rowBits: rowBits,
      colBits: colBits,
      cells: cells
    };
  }

  /** 两个最小项的汉明距离 */
  function hamming(a, b) {
    var x = a ^ b;
    var n = 0;
    while (x) { n += x & 1; x >>= 1; }
    return n;
  }

  /* ============================================================
     四、奎因-麦克拉斯基化简
     ============================================================ */

  /**
   * 用 Q-M 算法求全部质蕴含项。
   *
   * 步骤：
   *   1. 把所有最小项按「1 的个数」分组
   *   2. 相邻组之间找只差一位的项，合并（用 -1 表示「已消去的变量」）
   *   3. 重复直到无法合并
   *   4. 没被任何合并用到的项就是质蕴含项
   *
   * @param {number} nVars 变量数
   * @param {number[]} ones 为 1 的最小项
   * @param {number[]} dontCares 无关项
   */
  function primeImplicants(nVars, ones, dontCares) {
    var all = ones.concat(dontCares || []).slice().sort(function (a, b) { return a - b; });

    if (all.length === 0) return [];

    /* 每一项用 {mask, value} 表示：mask 里 1 表示该位已固定 */
    var terms = all.map(function (m) {
      return { mask: (1 << nVars) - 1, value: m, covers: [m] };
    });

    var primes = [];
    var level = terms;

    while (level.length > 0) {
      var used = new Array(level.length).fill(false);
      var next = [];
      var seen = {};

      for (var i = 0; i < level.length; i++) {
        for (var j = i + 1; j < level.length; j++) {
          var a = level[i], b = level[j];
          /* 只有 mask 相同、且 value 只差一位才能合并 */
          if (a.mask !== b.mask) continue;
          var diff = a.value ^ b.value;
          if (diff === 0 || (diff & (diff - 1)) !== 0) continue;

          used[i] = true;
          used[j] = true;

          var newMask = a.mask & ~diff;
          var key = newMask + ':' + (a.value & newMask);
          if (seen[key]) {
            /* 合并相同的项要合并 covers，不能丢 */
            seen[key].covers = union(seen[key].covers, union(a.covers, b.covers));
          } else {
            var t = {
              mask: newMask,
              value: a.value & newMask,
              covers: union(a.covers, b.covers)
            };
            seen[key] = t;
            next.push(t);
          }
        }
      }

      /* 没参与合并的就是质蕴含项 */
      for (var k = 0; k < level.length; k++) {
        if (!used[k]) primes.push(level[k]);
      }

      level = next;
    }

    return dedupe(primes);
  }

  function union(a, b) {
    var o = {};
    a.concat(b).forEach(function (x) { o[x] = true; });
    return Object.keys(o).map(Number).sort(function (x, y) { return x - y; });
  }

  function dedupe(list) {
    var seen = {};
    var out = [];
    list.forEach(function (t) {
      var k = t.mask + ':' + t.value;
      if (seen[k]) return;
      seen[k] = true;
      out.push(t);
    });
    return out;
  }

  /**
   * 从质蕴含项里选最小覆盖（贪心，不是精确最小解，但足够教学）。
   * 精确解法是指数级的，这里用「每次选覆盖最多未覆盖最小项的那一项」。
   */
  function minimize(nVars, ones, dontCares) {
    var primes = primeImplicants(nVars, ones, dontCares);
    if (ones.length === 0) return { terms: [], primes: primes, expression: '0' };

    var uncovered = ones.slice();
    var chosen = [];

    /* 先处理「只能被一个质蕴含项覆盖」的最小项（本质质蕴含项） */
    var changed = true;
    while (changed && uncovered.length) {
      changed = false;
      for (var u = 0; u < uncovered.length; u++) {
        var m = uncovered[u];
        var covering = primes.filter(function (p) { return p.covers.indexOf(m) >= 0; });
        if (covering.length === 1 && chosen.indexOf(covering[0]) < 0) {
          chosen.push(covering[0]);
          uncovered = uncovered.filter(function (x) {
            return covering[0].covers.indexOf(x) < 0;
          });
          changed = true;
        }
      }
    }

    /* 剩下的贪心挑 */
    while (uncovered.length) {
      var best = null;
      var bestCount = -1;
      primes.forEach(function (p) {
        if (chosen.indexOf(p) >= 0) return;
        var cnt = 0;
        uncovered.forEach(function (m) {
          if (p.covers.indexOf(m) >= 0) cnt++;
        });
        if (cnt > bestCount) { bestCount = cnt; best = p; }
      });
      if (!best || bestCount <= 0) break;
      chosen.push(best);
      uncovered = uncovered.filter(function (x) {
        return best.covers.indexOf(x) < 0;
      });
    }

    var terms = chosen.map(function (p) {
      return termToLiterals(nVars, p.mask, p.value, p.covers);
    });

    return {
      terms: terms,
      primes: primes.map(function (p) {
        return termToLiterals(nVars, p.mask, p.value, p.covers);
      }),
      expression: terms.length
        ? terms.map(function (t) { return t.text; }).join(' + ')
        : '0'
    };
  }

  /** 把 {mask, value} 转成可读的文字项，如 "a·b'·c" */
  function termToLiterals(nVars, mask, value, covers) {
    var names = ['a', 'b', 'c', 'd'];
    var literals = [];
    var text = '';

    for (var i = 0; i < nVars; i++) {
      var bit = (nVars - 1 - i);
      if ((mask >> bit) & 1) {
        var v = (value >> bit) & 1;
        literals.push({ name: names[i], negated: v === 0 });
      }
    }

    if (literals.length === 0) {
      text = '1';
    } else {
      text = literals.map(function (l) {
        return l.name + (l.negated ? "'" : '');
      }).join('·');
    }

    return {
      literals: literals,
      mask: mask,
      value: value,
      covers: covers,
      text: text,
      /** 用到的变量个数 —— 越少越简 */
      width: literals.length
    };
  }

  /* ============================================================
     五、组合电路求值
     ============================================================ */

  /**
   * 电路用节点列表描述，每个节点：
   *   { id, kind: 'in'|'gate', gate: 'AND'..., inputs: [id...] }
   *
   * 拓扑求值：按依赖顺序算，返回每个节点的值。
   */
  function evalCircuit(circuit, inputValues) {
    var val = {};
    var nodes = circuit.nodes;

    /* 输入节点 */
    nodes.forEach(function (n) {
      if (n.kind === 'in') {
        val[n.id] = inputValues[n.id] === undefined ? 0 : (inputValues[n.id] ? 1 : 0);
      }
    });

    /* 迭代求值（避免拓扑排序，节点数很少） */
    var guard = 0;
    var done = {};
    nodes.forEach(function (n) { if (n.kind === 'in') done[n.id] = true; });

    while (Object.keys(done).length < nodes.length && guard++ < 200) {
      nodes.forEach(function (n) {
        if (done[n.id]) return;
        var ins = [];
        var ready = true;
        for (var i = 0; i < n.inputs.length; i++) {
          var src = n.inputs[i];
          if (val[src] === undefined) { ready = false; break; }
          ins.push(val[src]);
        }
        if (!ready) return;
        var g = GATES[n.gate];
        if (!g) return;
        val[n.id] = g.out(ins);
        done[n.id] = true;
      });
    }

    return {
      values: val,
      /* 有没有算不出来的节点（环路或悬空输入） */
      complete: Object.keys(done).length === nodes.length
    };
  }

  /** 半加器：S = a XOR b，C = a AND b */
  var HALF_ADDER = {
    id: 'half',
    name: '半加器',
    inputs: ['a', 'b'],
    outputs: ['S', 'C'],
    nodes: [
      { id: 'a', kind: 'in' },
      { id: 'b', kind: 'in' },
      { id: 'S', kind: 'gate', gate: 'XOR', inputs: ['a', 'b'] },
      { id: 'C', kind: 'gate', gate: 'AND', inputs: ['a', 'b'] }
    ]
  };

  /** 全加器：三输入，用两个半加器加一个或门 */
  var FULL_ADDER = {
    id: 'full',
    name: '全加器',
    inputs: ['a', 'b', 'cin'],
    outputs: ['S', 'cout'],
    nodes: [
      { id: 'a', kind: 'in' },
      { id: 'b', kind: 'in' },
      { id: 'cin', kind: 'in' },
      { id: 'x1', kind: 'gate', gate: 'XOR', inputs: ['a', 'b'] },
      { id: 'S', kind: 'gate', gate: 'XOR', inputs: ['x1', 'cin'] },
      { id: 'a1', kind: 'gate', gate: 'AND', inputs: ['a', 'b'] },
      { id: 'a2', kind: 'gate', gate: 'AND', inputs: ['x1', 'cin'] },
      { id: 'cout', kind: 'gate', gate: 'OR', inputs: ['a1', 'a2'] }
    ]
  };

  /** 2-4 译码器 */
  var DECODER_2_4 = {
    id: 'dec24',
    name: '2-4 译码器',
    inputs: ['a', 'b'],
    outputs: ['y0', 'y1', 'y2', 'y3'],
    nodes: [
      { id: 'a', kind: 'in' },
      { id: 'b', kind: 'in' },
      { id: 'na', kind: 'gate', gate: 'NOT', inputs: ['a'] },
      { id: 'nb', kind: 'gate', gate: 'NOT', inputs: ['b'] },
      { id: 'y0', kind: 'gate', gate: 'AND', inputs: ['na', 'nb'] },
      { id: 'y1', kind: 'gate', gate: 'AND', inputs: ['na', 'b'] },
      { id: 'y2', kind: 'gate', gate: 'AND', inputs: ['a', 'nb'] },
      { id: 'y3', kind: 'gate', gate: 'AND', inputs: ['a', 'b'] }
    ]
  };

  /** 4-1 多路选择器 */
  var MUX_4_1 = {
    id: 'mux41',
    name: '4-1 多路选择器',
    inputs: ['d0', 'd1', 'd2', 'd3', 's0', 's1'],
    outputs: ['y'],
    nodes: [
      { id: 'd0', kind: 'in' }, { id: 'd1', kind: 'in' },
      { id: 'd2', kind: 'in' }, { id: 'd3', kind: 'in' },
      { id: 's0', kind: 'in' }, { id: 's1', kind: 'in' },
      { id: 'ns0', kind: 'gate', gate: 'NOT', inputs: ['s0'] },
      { id: 'ns1', kind: 'gate', gate: 'NOT', inputs: ['s1'] },
      { id: 't0', kind: 'gate', gate: 'AND', inputs: ['d0', 'ns1', 'ns0'] },
      { id: 't1', kind: 'gate', gate: 'AND', inputs: ['d1', 'ns1', 's0'] },
      { id: 't2', kind: 'gate', gate: 'AND', inputs: ['d2', 's1', 'ns0'] },
      { id: 't3', kind: 'gate', gate: 'AND', inputs: ['d3', 's1', 's0'] },
      { id: 'y', kind: 'gate', gate: 'OR', inputs: ['t0', 't1', 't2', 't3'] }
    ]
  };

  var CIRCUITS = [HALF_ADDER, FULL_ADDER, DECODER_2_4, MUX_4_1];

  /* ============================================================
     六、时序电路：D 触发器与状态机
     ============================================================ */

  /**
   * D 触发器：时钟上升沿采样输入，输出保持到下一个上升沿。
   *
   * @param {number[]} dSeq  每个时钟周期的 D 输入
   * @returns 每个周期的 Q 值（第 0 个是时钟前的初值）
   */
  function simulateDFlipFlop(dSeq, initQ) {
    var q = initQ ? 1 : 0;
    var trace = [{ cycle: 0, d: null, q: q, note: '初值' }];

    dSeq.forEach(function (d, i) {
      q = d ? 1 : 0;   /* 上升沿采样 */
      trace.push({
        cycle: i + 1,
        d: d,
        q: q,
        note: '上升沿采样 D=' + d + ' → Q=' + q
      });
    });

    return trace;
  }

  /**
   * 一个计数器的有限状态机（模 4 上行计数器）。
   * 状态编码用 2 位，next = (cur + 1) mod 4。
   */
  function counterFSM(modulus) {
    var mod = modulus || 4;
    var states = [];
    var bits = Math.ceil(Math.log2(mod));

    for (var s = 0; s < mod; s++) {
      states.push({
        id: s,
        bits: s,
        bin: s.toString(2).padStart(bits, '0'),
        next: (s + 1) % mod
      });
    }

    return { modulus: mod, bits: bits, states: states };
  }

  /* ============================================================
     七、预设
     ============================================================ */

  var PRESETS = [
    {
      id: 'majority3',
      name: '三人表决器（多数为 1）',
      nVars: 3,
      ones: [3, 5, 6, 7],
      dontCares: [],
      note: '三个输入里有两个以上为 1 就输出 1。最经典的三变量例子。'
    },
    {
      id: 'parity3',
      name: '三变量奇校验（异或）',
      nVars: 3,
      ones: [1, 2, 4, 7],
      dontCares: [],
      note: '输入里 1 的个数是奇数时输出 1。这个函数化简不了 —— 它本身就是最简形式。'
    },
    {
      id: 'segA',
      name: '七段数码管 a 段',
      nVars: 4,
      ones: [0, 2, 3, 5, 6, 7, 8, 9],
      dontCares: [10, 11, 12, 13, 14, 15],
      note: '显示数字 0-9 时，a 段（最上面那一横）什么时候亮。带了 6 个无关项。'
    },
    {
      id: 'dc2',
      name: '带无关项的化简',
      nVars: 4,
      ones: [1, 3, 5, 7, 9],
      dontCares: [11, 13, 15],
      note: '无关项可以当成 1 也可以当成 0 —— 当成 1 往往能圈出更大的组，表达式更简。'
    },
    {
      id: 'twoVar',
      name: '两变量：a 或 b',
      nVars: 2,
      ones: [1, 2, 3],
      dontCares: [],
      note: '最小的例子，用来看卡诺图的基本形状。'
    }
  ];

  /* ============================================================
     八、导出
     ============================================================ */

  global.LogicAlgorithms = {
    GATES: GATES,
    allBinaryFunctions: allBinaryFunctions,

    truthTable: truthTable,
    grayOrder: grayOrder,
    karnaughLayout: karnaughLayout,
    hamming: hamming,

    primeImplicants: primeImplicants,
    minimize: minimize,
    termToLiterals: termToLiterals,

    evalCircuit: evalCircuit,
    CIRCUITS: CIRCUITS,
    HALF_ADDER: HALF_ADDER,
    FULL_ADDER: FULL_ADDER,
    DECODER_2_4: DECODER_2_4,
    MUX_4_1: MUX_4_1,

    simulateDFlipFlop: simulateDFlipFlop,
    counterFSM: counterFSM,

    PRESETS: PRESETS
  };

})(typeof window !== 'undefined' ? window : globalThis);

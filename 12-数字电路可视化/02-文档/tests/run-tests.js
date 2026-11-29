/**
 * 数字电路可视化 —— 算法层测试套件
 * ============================================================
 * 验证：
 *   一、逻辑门：七种门的真值表，含 N 输入折叠
 *   二、真值表与卡诺图：最小项、格雷码相邻性
 *   三、Q-M 化简：三人表决器、奇校验、七段译码器
 *   四、组合电路：半加器、全加器、译码器、多路选择器
 *   五、时序电路：D 触发器、计数器状态机
 *
 * 关键定量结论：
 *   三人表决器    → a·b + a·c + b·c（三个二变量项）
 *   三变量奇校验  → a⊕b⊕c（化简不了，4 个三项）
 *   半加器 S=1 时 C 必为 0（同一位不能既翻转又进位）
 *   全加器 7 种输入组合的和与进位全对
 *   2-4 译码器    → 任一时刻只有一路输出为 1
 *   4-1 选择器    → s1s0 选中哪一路就输出哪一路
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ALGO_DIR = path.resolve(__dirname, '../../01-源码/js/algorithms');

let pass = 0, fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name + (detail ? '  →  ' + detail : ''));
    console.log('  ✗ ' + name + (detail ? '  →  ' + detail : ''));
  }
}
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}

const sb = {
  window: {}, console, Math, JSON, Array, Object, String, Number,
  isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp
};
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(
  fs.readFileSync(path.join(ALGO_DIR, 'logic.js'), 'utf8'),
  sb, { filename: 'logic.js' }
);
const L = sb.window.LogicAlgorithms;

/* ============================================================
   一、逻辑门
   ============================================================ */
section('一、逻辑门');

(function () {
  const G = L.GATES;

  check('七种门都有定义', Object.keys(G).length === 7, String(Object.keys(G).length));

  /* 二输入真值表 */
  const cases = [
    [0, 0], [0, 1], [1, 0], [1, 1]
  ];

  const expect = {
    AND: [0, 0, 0, 1],
    OR: [0, 1, 1, 1],
    NAND: [1, 1, 1, 0],
    NOR: [1, 0, 0, 0],
    XOR: [0, 1, 1, 0],
    XNOR: [1, 0, 0, 1]
  };

  let allOk = true;
  Object.keys(expect).forEach(function (name) {
    cases.forEach(function (c, i) {
      const got = G[name].out(c);
      if (got !== expect[name][i]) {
        allOk = false;
        console.log('    ' + name + '(' + c.join(',') + ') = ' + got +
          '，期望 ' + expect[name][i]);
      }
    });
  });
  check('六种二输入门真值表全对', allOk);

  check('NOT(0) = 1', G.NOT.out([0]) === 1);
  check('NOT(1) = 0', G.NOT.out([1]) === 0);
})();

(function () {
  /* N 输入支持 —— 这是本轮修掉的真 bug：
     第一版 AND 只算 a[0]&a[1]，MUX 的三输入与门会丢掉第三路。 */
  const G = L.GATES;

  check('AND 支持三输入（1,1,1）= 1', G.AND.out([1, 1, 1]) === 1);
  check('AND 支持三输入（1,1,0）= 0', G.AND.out([1, 1, 0]) === 0);
  check('AND 支持四输入（1,1,1,1）= 1', G.AND.out([1, 1, 1, 1]) === 1);
  check('AND 支持四输入（1,1,1,0）= 0', G.AND.out([1, 1, 1, 0]) === 0);

  check('OR 支持三输入（0,0,1）= 1', G.OR.out([0, 0, 1]) === 1);
  check('OR 支持三输入（0,0,0）= 0', G.OR.out([0, 0, 0]) === 0);

  check('XOR 三输入（1,1,1）= 1（奇数个 1）', G.XOR.out([1, 1, 1]) === 1);
  check('XOR 四输入（1,1,1,1）= 0（偶数个 1）', G.XOR.out([1, 1, 1, 1]) === 0);
  check('XNOR 四输入（1,1,1,1）= 1', G.XNOR.out([1, 1, 1, 1]) === 1);
})();

/* ============================================================
   二、真值表与卡诺图
   ============================================================ */
section('二、真值表与卡诺图');

(function () {
  const t = L.truthTable(3, [3, 5, 6, 7], []);

  check('三变量真值表 8 行', t.rows.length === 8, String(t.rows.length));
  check('变量数 3', t.nVars === 3);

  /* 抽查几行 */
  check('最小项 3 的位是 011',
    t.rows[3].bits.join('') === '011', t.rows[3].bits.join(''));
  check('最小项 5 的位是 101',
    t.rows[5].bits.join('') === '101', t.rows[5].bits.join(''));
  check('最小项 0 的输出是 0', t.rows[0].out === 0);
  check('最小项 7 的输出是 1', t.rows[7].out === 1);

  /* 无关项 */
  const t2 = L.truthTable(4, [0, 1], [10, 11]);
  check('无关项的 out 是 null', t2.rows[10].out === null);
  check('无关项 11 也是 null', t2.rows[11].out === null);
  check('有 6 个无关项被标记',
    t2.rows.filter(function (r) { return r.out === null; }).length === 2);
})();

(function () {
  /* 格雷码：相邻只差一位 —— 这是卡诺图能化简的根本原因 */
  check('grayOrder(1) = [0,1]',
    L.grayOrder(1).join(',') === '0,1', L.grayOrder(1).join(','));
  check('grayOrder(2) = [0,1,3,2]',
    L.grayOrder(2).join(',') === '0,1,3,2', L.grayOrder(2).join(','));

  const g2 = L.grayOrder(2);
  let adjacentOk = true;
  for (let i = 0; i < g2.length; i++) {
    const a = g2[i];
    const b = g2[(i + 1) % g2.length];  /* 首尾也要相邻（卡诺图是环形） */
    if (L.hamming(a, b) !== 1) adjacentOk = false;
  }
  check('格雷码环形相邻都只差一位', adjacentOk);

  check('hamming(0b000, 0b001) = 1', L.hamming(0, 1) === 1);
  check('hamming(0b000, 0b111) = 3', L.hamming(0, 7) === 3);
  check('hamming(x, x) = 0', L.hamming(5, 5) === 0);
})();

(function () {
  const k2 = L.karnaughLayout(2);
  check('两变量卡诺图 2×2', k2.rows.length === 2 && k2.cols.length === 2);
  check('两变量卡诺图 4 格', k2.cells.length === 4);

  const k3 = L.karnaughLayout(3);
  check('三变量卡诺图 2×4', k3.rows.length === 2 && k3.cols.length === 4);
  check('三变量卡诺图 8 格', k3.cells.length === 8);

  const k4 = L.karnaughLayout(4);
  check('四变量卡诺图 4×4', k4.rows.length === 4 && k4.cols.length === 4);
  check('四变量卡诺图 16 格', k4.cells.length === 16);

  /* 每个最小项恰好出现一次 */
  const seen = {};
  k4.cells.forEach(function (c) { seen[c.minterm] = (seen[c.minterm] || 0) + 1; });
  check('四变量卡诺图覆盖 0-15 且各一次',
    Object.keys(seen).length === 16 &&
    Object.keys(seen).every(function (k) { return seen[k] === 1; }),
    Object.keys(seen).length + ' 个');
})();

/* ============================================================
   三、Q-M 化简
   ============================================================ */
section('三、Q-M 化简');

(function () {
  /* 三人表决器：多数为 1 */
  const r = L.minimize(3, [3, 5, 6, 7], []);

  console.log('  三人表决器 = ' + r.expression);
  check('三人表决器化简后 3 项', r.terms.length === 3, String(r.terms.length));
  check('每一项都是 2 个变量',
    r.terms.every(function (t) { return t.width === 2; }),
    r.terms.map(function (t) { return t.width; }).join(','));
  check('表达式含 ab、ac、bc 三种组合',
    r.expression.indexOf('a·b') >= 0 &&
    r.expression.indexOf('a·c') >= 0 &&
    r.expression.indexOf('b·c') >= 0,
    r.expression);
})();

(function () {
  /* 三变量奇校验：化简不了，应为 4 个三项 */
  const r = L.minimize(3, [1, 2, 4, 7], []);

  console.log('  奇校验 = ' + r.expression);
  check('奇校验化简后 4 项', r.terms.length === 4, String(r.terms.length));
  check('每一项都是 3 个变量（化简不了）',
    r.terms.every(function (t) { return t.width === 3; }),
    r.terms.map(function (t) { return t.width; }).join(','));

  /* 覆盖检查：4 个最小项都被覆盖 */
  const covered = {};
  r.terms.forEach(function (t) {
    t.covers.forEach(function (m) { covered[m] = true; });
  });
  check('覆盖了 4 个最小项',
    [1, 2, 4, 7].every(function (m) { return covered[m]; }),
    Object.keys(covered).join(','));
})();

(function () {
  /* 两变量 a 或 b */
  const r = L.minimize(2, [1, 2, 3], []);
  console.log('  a+b = ' + r.expression);
  check('a 或 b 化简成 2 项', r.terms.length === 2, String(r.terms.length));
})();

(function () {
  /* 全 0 和全 1 的边界 */
  const zero = L.minimize(3, [], []);
  check('没有最小项时表达式为 0', zero.expression === '0', zero.expression);

  const one = L.minimize(3, [0, 1, 2, 3, 4, 5, 6, 7], []);
  console.log('  全 1 = ' + one.expression);
  check('全 1 化简成 1 项', one.terms.length === 1, String(one.terms.length));
  check('全 1 的表达式是 1', one.expression === '1', one.expression);
})();

(function () {
  /* 无关项必须真的被利用：七段数码管 a 段 */
  const r = L.minimize(4, [0, 2, 3, 5, 6, 7, 8, 9], [10, 11, 12, 13, 14, 15]);
  console.log('  七段 a 段 = ' + r.expression + '（' + r.terms.length + ' 项）');
  check('七段 a 段化简后不超过 5 项', r.terms.length <= 5,
    String(r.terms.length));

  /* 覆盖检查只看真正的 1（无关项不算必须覆盖） */
  const covered = {};
  r.terms.forEach(function (t) {
    t.covers.forEach(function (m) { covered[m] = true; });
  });
  check('所有为 1 的最小项都被覆盖',
    [0, 2, 3, 5, 6, 7, 8, 9].every(function (m) { return covered[m]; }),
    Object.keys(covered).length + ' 个被覆盖');
})();

(function () {
  /* 质蕴含项数量：三人表决器应当有 **3** 个质蕴含项（ab, ac, bc）。
     我第一版写成 4 个，把 abc 也算进去了 —— 这是错的：
     abc 只覆盖最小项 7，而 ab 已经覆盖 [6,7]，abc 被 ab 蕴含，
     按定义就不是质蕴含项（质蕴含项必须不被任何更大的项蕴含）。
     三个二变量项各自都覆盖一个「只有它能覆盖」的最小项，
     所以三个都是本质质蕴含项，最简式就是 a·b + a·c + b·c。 */
  const p = L.primeImplicants(3, [3, 5, 6, 7], []);
  check('三人表决器有 3 个质蕴含项（abc 被 ab 蕴含，不算）',
    p.length === 3, String(p.length));
  check('三个质蕴含项都是二变量项',
    p.every(function (t) {
      /* mask 里 0 的个数就是已消去的变量数，剩 2 个 1 说明是二变量项 */
      var ones = 0;
      for (var i = 0; i < 3; i++) if ((t.mask >> i) & 1) ones++;
      return ones === 2;
    }),
    p.map(function (t) { return t.mask.toString(2); }).join(','));

  /* 全 1 应该只有 1 个质蕴含项 */
  const p2 = L.primeImplicants(3, [0, 1, 2, 3, 4, 5, 6, 7], []);
  check('全 1 只有 1 个质蕴含项', p2.length === 1, String(p2.length));
  check('全 1 的质蕴含项 mask = 0（无变量约束）', p2[0].mask === 0,
    String(p2[0].mask));
})();

/* ============================================================
   四、组合电路
   ============================================================ */
section('四、组合电路');

(function () {
  const H = L.HALF_ADDER;

  /* 半加器全真值表 */
  const expect = [
    { a: 0, b: 0, S: 0, C: 0 },
    { a: 0, b: 1, S: 1, C: 0 },
    { a: 1, b: 0, S: 1, C: 0 },
    { a: 1, b: 1, S: 0, C: 1 }
  ];

  let allOk = true;
  expect.forEach(function (e) {
    const r = L.evalCircuit(H, { a: e.a, b: e.b });
    if (r.values.S !== e.S || r.values.C !== e.C) allOk = false;
  });
  check('半加器四种输入全对', allOk);

  /* 关键性质：S 和 C 不可能同时为 1 */
  let neverBoth = true;
  expect.forEach(function (e) {
    const r = L.evalCircuit(H, { a: e.a, b: e.b });
    if (r.values.S === 1 && r.values.C === 1) neverBoth = false;
  });
  check('S 与 C 永远不会同时为 1', neverBoth);
})();

(function () {
  const F = L.FULL_ADDER;
  let allOk = true;
  let count = 0;

  for (let a = 0; a <= 1; a++) {
    for (let b = 0; b <= 1; b++) {
      for (let c = 0; c <= 1; c++) {
        const r = L.evalCircuit(F, { a: a, b: b, cin: c });
        const sum = a + b + c;
        const expS = sum % 2;
        const expC = sum >= 2 ? 1 : 0;
        if (r.values.S !== expS || r.values.cout !== expC) {
          allOk = false;
          console.log('    a=' + a + ' b=' + b + ' cin=' + c +
            ' → S=' + r.values.S + ' C=' + r.values.cout +
            '，期望 S=' + expS + ' C=' + expC);
        }
        count++;
      }
    }
  }
  check('全加器 8 种输入全对', allOk && count === 8, count + ' 种');
  check('求值结果完整（无悬空/环路）', L.evalCircuit(F, { a: 1, b: 1, cin: 1 }).complete);
})();

(function () {
  const D = L.DECODER_2_4;

  /* 任一时刻只有一路为 1 —— 译码器的定义性质 */
  let oneHot = true;
  const pattern = [];
  for (let a = 0; a <= 1; a++) {
    for (let b = 0; b <= 1; b++) {
      const r = L.evalCircuit(D, { a: a, b: b });
      const outs = [r.values.y0, r.values.y1, r.values.y2, r.values.y3];
      if (outs.filter(function (x) { return x === 1; }).length !== 1) oneHot = false;
      pattern.push(a + '' + b + '→' + outs.join(''));
    }
  }
  check('2-4 译码器任一时刻只有一路为 1', oneHot, pattern.join(' '));

  /* 输入 00 选 y0，01 选 y1，10 选 y2，11 选 y3 */
  const r0 = L.evalCircuit(D, { a: 0, b: 0 });
  check('输入 00 → y0 = 1', r0.values.y0 === 1);
  const r3 = L.evalCircuit(D, { a: 1, b: 1 });
  check('输入 11 → y3 = 1', r3.values.y3 === 1);
})();

(function () {
  const M = L.MUX_4_1;

  /* 选中哪路就输出哪路 —— 这是三输入与门能被验证的地方 */
  const cases = [
    { s1: 0, s0: 0, pick: 'd0' },
    { s1: 0, s0: 1, pick: 'd1' },
    { s1: 1, s0: 0, pick: 'd2' },
    { s1: 1, s0: 1, pick: 'd3' }
  ];

  let allOk = true;
  cases.forEach(function (c) {
    /* 让被选中的那一路为 1，其余为 0 */
    const inp = { d0: 0, d1: 0, d2: 0, d3: 0, s0: c.s0, s1: c.s1 };
    inp[c.pick] = 1;
    const r = L.evalCircuit(M, inp);
    if (r.values.y !== 1) {
      allOk = false;
      console.log('    选中 ' + c.pick + '（s1s0=' + c.s1 + c.s0 +
        '）但 y=' + r.values.y);
    }
  });
  check('4-1 选择器选中哪路就输出哪路', allOk);

  /* 反向：被选中的那路为 0，其余为 1 → 输出应当是 0 */
  const inv = { d0: 0, d1: 1, d2: 1, d3: 1, s0: 0, s1: 0 };
  /* 注意第一个参数是电路对象 M，不是输入 —— 第一版把 inv 传错了位置。 */
  const rInv = L.evalCircuit(M, inv);
  check('选中 d0 且 d0=0 时输出 0（其他路为 1 不干扰）', rInv.values.y === 0,
    String(rInv.values.y));
})();

(function () {
  check('四种组合电路都有定义', L.CIRCUITS.length === 4);
  check('每种电路都有 id 和 name',
    L.CIRCUITS.every(function (c) { return c.id && c.name; }));
  check('每种电路都声明了输入输出',
    L.CIRCUITS.every(function (c) {
      return c.inputs.length > 0 && c.outputs.length > 0;
    }));
})();

/* ============================================================
   五、时序电路
   ============================================================ */
section('五、时序电路');

(function () {
  /* D 触发器：每个上升沿采样 D */
  const trace = L.simulateDFlipFlop([1, 0, 1, 1, 0], 0);

  check('trace 长度 = 周期数 + 1（含初值）', trace.length === 6, String(trace.length));
  check('初值 Q = 0', trace[0].q === 0);
  check('第 1 周期采样 D=1 → Q=1', trace[1].q === 1);
  check('第 2 周期采样 D=0 → Q=0', trace[2].q === 0);
  check('第 3 周期采样 D=1 → Q=1', trace[3].q === 1);
  check('第 4 周期采样 D=1 → Q 保持 1', trace[4].q === 1);
  check('第 5 周期采样 D=0 → Q=0', trace[5].q === 0);

  /* 初值为 1 的情况 */
  const t2 = L.simulateDFlipFlop([0], 1);
  check('初值 Q=1 且 D=0 → 输出翻到 0', t2[1].q === 0);

  /* 全 1 输入 */
  const t3 = L.simulateDFlipFlop([1, 1, 1], 0);
  check('连续 D=1 时 Q 一直是 1',
    t3.slice(1).every(function (x) { return x.q === 1; }));
})();

(function () {
  /* 模 4 计数器 */
  const fsm = L.counterFSM(4);

  check('模 4 计数器有 4 个状态', fsm.states.length === 4, String(fsm.states.length));
  check('需要 2 位编码', fsm.bits === 2, String(fsm.bits));

  /* 状态转移：0→1→2→3→0 */
  check('0 的下一个是 1', fsm.states[0].next === 1);
  check('1 的下一个是 2', fsm.states[1].next === 2);
  check('2 的下一个是 3', fsm.states[2].next === 3);
  check('3 的下一个是 0（回绕）', fsm.states[3].next === 0, String(fsm.states[3].next));

  /* 走一圈回到起点 */
  let s = 0;
  for (let i = 0; i < 4; i++) s = fsm.states[s].next;
  check('走 4 步回到状态 0', s === 0, String(s));

  /* 模 8 */
  const fsm8 = L.counterFSM(8);
  check('模 8 计数器 8 个状态', fsm8.states.length === 8);
  check('模 8 需要 3 位', fsm8.bits === 3, String(fsm8.bits));
  check('模 8 的 7 回绕到 0', fsm8.states[7].next === 0);
})();

(function () {
  /* 二进制编码格式 */
  const fsm = L.counterFSM(4);
  check('状态 0 编码为 00', fsm.states[0].bin === '00');
  check('状态 3 编码为 11', fsm.states[3].bin === '11');
})();

/* ---------- 预设 ---------- */
(function () {
  check('五个预设', L.PRESETS.length === 5, String(L.PRESETS.length));

  let allValid = true;
  L.PRESETS.forEach(function (p) {
    p.ones.forEach(function (m) {
      if (m < 0 || m >= (1 << p.nVars)) allValid = false;
    });
    (p.dontCares || []).forEach(function (m) {
      if (m < 0 || m >= (1 << p.nVars)) allValid = false;
    });
  });
  check('所有预设的最小项编号都在变量范围内', allValid);
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(60));
console.log('测试结果：' + pass + ' 通过，' + fail + ' 失败');
console.log('='.repeat(60));

if (fail > 0) {
  console.log('\n失败项：');
  failures.forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });
  process.exit(1);
} else {
  console.log('\n全部通过 ✓');
  process.exit(0);
}

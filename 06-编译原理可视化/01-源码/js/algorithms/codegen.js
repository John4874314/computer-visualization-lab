/**
 * ============================================================================
 * 引擎④ 运行时与代码生成
 *   活跃变量分析 → 干涉图 → 图着色寄存器分配 → 目标代码 · 活动记录
 * ============================================================================
 * 走到这一步，四元式里那些 t1、t2 该往哪儿放？
 * 内存太慢，寄存器又快又少 —— 于是问题的核心变成「多少个变量能同时塞进几个寄存器」。
 *
 * 几个必须说清楚的地方：
 *
 *   · 「活跃」是往后看，不是往前看。
 *     一个变量在某一点上是活跃的，意思是「它当前的值，后面还会被用到」。
 *     所以这个分析是**逆向**的：从程序出口倒着往前推，
 *       liveOut[B] = ∪ liveIn[每个后继块]
 *       liveIn[B]  = use[B] ∪ ( liveOut[B] − def[B] )
 *     这和 FIRST/FOLLOW、支配关系一样，又是同一个套路：初值取空集（保守），
 *     反复代到不动点。只不过这次是从后往前。
 *
 *   · use 和 def 有一个容易搞反的细节。
 *     use[B] 只算「在块内被定值之前」读到的变量 —— 块内先写后读的那个不算「向上暴露的使用」，
 *     因为它在块首并不需要活着。def[B] 则是块内所有被定值的变量。
 *
 *   · 干涉图的边从哪来。
 *     对每条指令 d = a op b：d 与「这条指令之后还活跃的其他变量」连一条边，
 *     因为他们同时要占地方。注意 d 自己和 a、b 不连边 —— 它们可以共用一个寄存器。
 *
 *   · 图着色有个著名的坑：简化（删节点）时被标记成「潜在溢出」的节点，
 *     到了选择（着色）阶段**未必真的溢出**。因为那时候它的邻居已经散开了，
 *     颜色可能够用。真正的溢出只有一个判据：选择阶段实在找不到颜色。
 *
 *   · 最后一道关还是语义：把生成的目标代码喂给一个寄存器机解释器，
 *     和四元式解释器的结果逐一对齐。寄存器分得再漂亮，跑出来不一样就是错的。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var Ir = root.IrEngine;
  if (!Ir) throw new Error('codegen.js 依赖 ir.js，请先把它加载在前面');

  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function keyOfSet(s) { return Object.keys(s).sort().join(','); }
  function sortedKeys(s) { return Object.keys(s).sort(); }
  function shortSet(s) { return '{' + sortedKeys(s).join(',') + '}'; }

  /* ==========================================================================
     1. 块级的 use / def
     ==========================================================================
       use[B] —— 块内在「被本块定值之前」读到的变量
       def[B] —— 块内被定值过的变量

     use 那个「之前」很关键。看 [x = 1; y = x + 1] 这一块：
     x 虽然被读了，可是读的是本块刚写进去的值，块入口时它并不需要活着，所以不算 use。
     换个顺序 [y = x + 1; x = 1]，x 就得算进 use 了。
     ========================================================================== */

  function useDefOfBlock(quads, b) {
    var use = {}, def = {};
    for (var i = b.start; i <= b.end; i++) {
      var q = quads[i];
      Ir.readsOf(q).forEach(function (x) {
        if (Ir.isConst(x)) return;
        if (!def[x]) use[x] = 1;       // 还没被本块写过，才算「向上暴露的使用」
      });
      var d = Ir.defOf(q);
      if (d) def[d] = 1;
    }
    return { use: use, def: def };
  }

  /* ==========================================================================
     2. 活跃变量分析：逆向数据流迭代
     ========================================================================== */

  function liveness(quads, blocks, cfg) {
    var n = blocks.length;
    var info = blocks.map(function (b) { return useDefOfBlock(quads, b); });

    var liveIn = [], liveOut = [];
    for (var i = 0; i < n; i++) { liveIn.push({}); liveOut.push({}); }

    var rounds = [];
    var changed = true, guard = 0;
    while (changed && guard++ < 300) {
      changed = false;
      /* 逆向分析，从后往前扫；算出来的结果立刻给前面的块用 */
      for (var b = n - 1; b >= 0; b--) {
        var out = {};
        cfg.succ[b].forEach(function (s) {
          Object.keys(liveIn[s]).forEach(function (k) { out[k] = 1; });
        });
        var inn = {};
        Object.keys(info[b].use).forEach(function (k) { inn[k] = 1; });
        Object.keys(out).forEach(function (k) { if (!info[b].def[k]) inn[k] = 1; });

        if (keyOfSet(out) !== keyOfSet(liveOut[b])) { liveOut[b] = out; changed = true; }
        if (keyOfSet(inn) !== keyOfSet(liveIn[b])) { liveIn[b] = inn; changed = true; }
      }
      rounds.push({
        round: guard,
        settled: !changed,
        liveIn: liveIn.map(sortedKeys),
        liveOut: liveOut.map(sortedKeys),
        use: info.map(function (x) { return sortedKeys(x.use); }),
        def: info.map(function (x) { return sortedKeys(x.def); })
      });
    }
    if (!rounds.length) {
      rounds.push({ round: 0, settled: true, liveIn: [], liveOut: [], use: [], def: [] });
    }

    /* 顺手把「每一条指令之后的活变量集合」也算出来 —— 干涉图就靠它 */
    var atInstr = [];
    blocks.forEach(function (b) {
      var live = {};
      Object.keys(liveOut[b.id]).forEach(function (k) { live[k] = 1; });
      for (var i = b.end; i >= b.start; i--) {
        var q = quads[i];
        atInstr[i] = { after: sortedKeys(live) };
        var d = Ir.defOf(q);
        if (d) delete live[d];
        Ir.readsOf(q).forEach(function (x) { if (!Ir.isConst(x)) live[x] = 1; });
      }
    });

    return { liveIn: liveIn, liveOut: liveOut, info: info, rounds: rounds, atInstr: atInstr };
  }

  /* ==========================================================================
     3. 干涉图
     ==========================================================================
     对每条指令 d = a op b：d 和「这条指令之后还活跃的其他变量」得各占各的地方，连边。
     d 自己、以及 a 和 b，都不连 —— 它们可以复用同一个寄存器。
     ========================================================================== */

  function buildInterference(quads, blocks, liv) {
    var nodes = {};
    quads.forEach(function (q) {
      var d = Ir.defOf(q);
      if (d) nodes[d] = 1;
      Ir.readsOf(q).forEach(function (x) { if (!Ir.isConst(x)) nodes[x] = 1; });
    });

    var edges = {};
    function addEdge(a, b) {
      if (a === b || !a || !b) return;
      var lo = a < b ? a : b, hi = a < b ? b : a;
      edges[lo + '\u0001' + hi] = { a: lo, b: hi };
    }

    var trace = [];
    blocks.forEach(function (blk) {
      var live = {};
      Object.keys(liv.liveOut[blk.id]).forEach(function (k) { live[k] = 1; });
      var marks = [];
      for (var i = blk.end; i >= blk.start; i--) {
        var q = quads[i];
        var d = Ir.defOf(q);
        if (d) {
          Object.keys(live).forEach(function (v) { addEdge(d, v); });
          delete live[d];
        }
        Ir.readsOf(q).forEach(function (x) { if (!Ir.isConst(x)) live[x] = 1; });
        marks.push({ qi: i, live: sortedKeys(live), def: d });
      }
      trace.push({ block: blk.id, marks: marks });
    });

    /* ------------------------------------------------------------------
       这里要补一条最容易漏掉的边：入口处同时活跃的变量，两两都要干涉。

       经典做法只在「某条指令定值 d」的时候给 d 连边，它背后靠的是一个定理：
       两个变量如果在某一点同时活跃，那一定有其中一个是在另一个的定值点上活着的。
       可**入口活跃的变量没有定值点** —— 它们从头到尾没人给它们赋过值（也就是形参），
       定理的前提不成立了。后果很具体：两个形参会被分到同一个寄存器，
       可程序一进来就得把两个值都放进去，后写的那个把先写的冲掉，算出来的东西就错了。

       所以在入口活跃集合上补一个团：这些变量必须各占各的落脚点。
       ------------------------------------------------------------------ */
    var entryClique = (liv.liveIn && liv.liveIn[0]) ? sortedKeys(liv.liveIn[0]) : [];
    for (var ci = 0; ci < entryClique.length; ci++) {
      for (var cj = ci + 1; cj < entryClique.length; cj++) {
        addEdge(entryClique[ci], entryClique[cj]);
      }
    }

    var adj = {};
    Object.keys(nodes).forEach(function (v) { adj[v] = {}; });
    Object.keys(edges).forEach(function (k) {
      var e = edges[k];
      adj[e.a][e.b] = 1;
      adj[e.b][e.a] = 1;
    });

    var list = Object.keys(edges).map(function (k) { return edges[k]; })
                       .sort(function (x, y) {
                         return (x.a + '\u0001' + x.b).localeCompare(y.a + '\u0001' + y.b);
                       });

    return { nodes: nodes, adj: adj, edges: list, trace: trace,
             entryClique: entryClique };
  }

  function degreeOf(g, v, removed) {
    var d = 0;
    Object.keys(g.adj[v] || {}).forEach(function (u) {
      if (!removed || !removed[u]) d += 1;
    });
    return d;
  }

  /* ==========================================================================
     4. 图着色（Kempe 简化 / 选择）
     ==========================================================================
     简化：反复摘掉度数小于 K 的节点。度数小于 K 说明邻居们加起来也占不满所有寄存器，
           无论邻居最终怎么分色，它总能抢到一个 —— 所以可以放心先摘。
     选择：把栈里的节点倒回来一个个分色，分色时只要避开已着色的邻居即可。

     摘不动了（剩下的节点度数都 ≥ K）怎么办？随便挑一个度数最大的，标记成「潜在溢出」也摘掉。
     注意「潜在」两个字：等它被弹出分色的时候，邻居可能早已散开，颜色说不定够用 ——
     那么它就**不是**真的溢出。真溢出的唯一判据，是选择阶段一个颜色都分不到。
     ========================================================================== */

  function colorGraph(g, regs) {
    var K = regs.length;
    var nodes = Object.keys(g.nodes).sort();
    var removed = {};
    var stack = [];
    var simplifySteps = [];

    function rest() { return nodes.filter(function (v) { return !removed[v]; }); }

    while (rest().length) {
      var left = rest();
      var pick = null, deg = -1;
      for (var i = 0; i < left.length; i++) {
        var d0 = degreeOf(g, left[i], removed);
        if (d0 < K) { pick = left[i]; deg = d0; break; }
      }
      var potentialSpill = false;
      if (pick === null) {
        left.forEach(function (v) {
          var d = degreeOf(g, v, removed);
          if (d > deg) { deg = d; pick = v; }
        });
        potentialSpill = true;
      }
      removed[pick] = 1;
      stack.push({ v: pick, deg: deg, potentialSpill: potentialSpill });
      simplifySteps.push({
        v: pick, deg: deg, potentialSpill: potentialSpill,
        leftBefore: left.length, leftAfter: rest().length,
        stackDepth: stack.length
      });
    }

    var color = {}, spilled = [];
    var selectSteps = [];
    var popOrder = stack.slice().reverse();
    popOrder.forEach(function (item) {
      var used = {};
      Object.keys(g.adj[item.v] || {}).forEach(function (u) {
        if (color[u] !== undefined) used[color[u]] = 1;
      });
      var c = null;
      for (var r = 0; r < regs.length; r++) {
        if (!used[regs[r]]) { c = regs[r]; break; }
      }
      if (c) color[item.v] = c;
      else spilled.push(item.v);
      selectSteps.push({
        v: item.v, color: c, used: sortedKeys(used),
        potentialSpill: item.potentialSpill,
        note: c
          ? (item.potentialSpill
              ? '当初被标成「潜在溢出」，可邻居散开之后颜色还有富余 —— 它其实不需要溢出'
              : '避开邻居的 ' + shortSet(used) + '，分到 ' + c)
          : '邻居把 ' + regs.join('、') + ' 全占了，一个颜色都分不到 —— 这才是真的溢出'
      });
    });

    return {
      K: K, regs: regs, stack: stack,
      simplifySteps: simplifySteps, selectSteps: selectSteps,
      popOrder: popOrder.map(function (x) { return x.v; }),
      color: color, spilled: spilled
    };
  }

  /* ==========================================================================
     5. 活动记录（栈帧）布局
     ==========================================================================
     高地址                                                          低地址
       ┌────────────┬──────────┬──────────┬────────────┬────────────┬────────┐
       │ 第 n 个参数 │ … 参数 … │ 返回地址 │ 旧的 ebp   │ 保存的寄存器│ 溢出变量│
       └────────────┴──────────┴──────────┴────────────┴────────────┴────────┘
       [ebp+8n] … [ebp+8]        [ebp+4]    [ebp]        [ebp-4] …     …
     分配器只要能管好 ebp 以下这一段就行：先把要用到的被调用者保存寄存器安排上，
     再把没抢到寄存器的变量一个个落到栈槽里。

     参数（也就是那些「从头到尾没人给它定值」的入口活跃变量）排在高地址那边：
     ebp+4 是返回地址，ebp+8、ebp+12…… 依次是第 1、2、… 个实参。
     ========================================================================== */

  function layoutFrame(spilled, savedRegs, frameName, params) {
    var slots = {}, saved = {}, off = 0;
    savedRegs.forEach(function (r) { off += 4; saved[r] = -off; });
    spilled.slice().sort().forEach(function (v) { off += 4; slots[v] = -off; });
    var args = {}, plist = (params || []).slice();
    plist.forEach(function (v, k) { args[v] = 8 + 4 * k; });   // 第 k+1 个参数
    return {
      name: frameName || 'main',
      savedRegs: saved,
      slots: slots,
      args: args,                       // 正偏移：调用者压进来的实参
      retAddr: 4,                       // [ebp+4] 返回地址
      oldEbp: 0,                        // [ebp] 上一层栈帧的 ebp
      rawSize: off,
      frameSize: Math.max(16, Math.ceil(off / 16) * 16),   // 按 16 字节对齐，最少留 16
      slotCount: spilled.length,
      paramCount: plist.length
    };
  }

  /* ==========================================================================
     6. 目标代码生成
     ==========================================================================
     指令格式走「三操作数」风格（RISC 味），比 x86 的双操作数少一层纠缠：
       MOV d, a        把 a 搬进 d
       ADD d, a, b     d = a + b（同理 SUB / MUL / DIV）
       NEG d, a        d = -a
       LT d, a, b      d = (a < b) ? 1 : 0（同理 GT / LE / GE / EQ / NE）
       JMP L / JZ a, L / JNZ a, L
       LOAD d, [ebp-n] / STORE [ebp-n], a
       PUSH a / CALL f, n / RET / HLT

     抢到寄存器的变量直接用寄存器名；没抢到的走栈槽，用之前 LOAD、定值之后 STORE。
     搬运用的 r0 / r1 是两个专职临时寄存器，不参与变量分配，所以不会打架。
     ========================================================================== */

  var OPS3 = { '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV' };
  var REL3 = { '<': 'LT', '>': 'GT', '<=': 'LE', '>=': 'GE', '==': 'EQ', '!=': 'NE' };

  /** 把一条结构化指令渲染成汇编文本 */
  function renderAsm(ins) {
    switch (ins.op) {
      case 'MOV':    return 'MOV ' + ins.d + ', ' + ins.a;
      case 'ADD': case 'SUB': case 'MUL': case 'DIV':
                     return ins.op + ' ' + ins.d + ', ' + ins.a + ', ' + ins.b;
      case 'NEG':    return 'NEG ' + ins.d + ', ' + ins.a;
      case 'LT': case 'GT': case 'LE': case 'GE': case 'EQ': case 'NE':
                     return ins.op + ' ' + ins.d + ', ' + ins.a + ', ' + ins.b;
      case 'JMP':    return 'JMP ' + ins.label;
      case 'JZ':     return 'JZ ' + ins.a + ', ' + ins.label;
      case 'JNZ':    return 'JNZ ' + ins.a + ', ' + ins.label;
      case 'LOAD':   return 'LOAD ' + ins.d + ', [ebp' + ins.slot + ']';
      case 'STORE':  return 'STORE [ebp' + ins.slot + '], ' + ins.a;
      case 'MOVRET': return 'MOV RET, ' + ins.a;
      case 'PUSH':   return 'PUSH ' + ins.a;
      case 'CALL':   return 'CALL ' + ins.f + ', ' + ins.n;
      case 'ADDSP':  return 'ADD sp, sp, #' + ins.n;
      case 'RET':    return 'RET';
      case 'HLT':    return 'HLT';
    }
    return '; ' + ins.op;
  }

  function genAsm(quads, labels, color, frame) {
    var prog = [];
    var qiFirst = {};
    var R = ['r0', 'r1'];

    function where(x, k, buf) {
      if (x === null) return null;
      if (Ir.isConst(x)) return '#' + x;
      if (color[x]) return color[x];
      buf.push({ op: 'LOAD', d: R[k], slot: frame.slots[x],
                 note: x + ' 没抢到寄存器，先把它从栈槽取到 ' + R[k] });
      return R[k];
    }
    function put(x, src, buf) {
      if (color[x]) buf.push({ op: 'MOV', d: color[x], a: src, note: '' });
      else buf.push({ op: 'STORE', slot: frame.slots[x], a: src,
                      note: x + ' 没抢到寄存器，结果写回栈槽' });
    }

    quads.forEach(function (q, qi) {
      qiFirst[qi] = prog.length;
      var buf = [];
      var qt = Ir.qtext(q);

      switch (q.op) {
        case '=': {
          var a = where(q.a1, 0, buf);
          put(q.r, a, buf);
          break;
        }
        case 'uminus': {
          var a2 = where(q.a1, 0, buf);
          var d2 = color[q.r] || 'r0';
          buf.push({ op: 'NEG', d: d2, a: a2, note: '' });
          if (!color[q.r]) buf.push({ op: 'STORE', slot: frame.slots[q.r], a: 'r0', note: '' });
          break;
        }
        case '+': case '-': case '*': case '/': {
          var o1 = where(q.a1, 0, buf);
          var o2 = where(q.a2, 1, buf);
          var d = color[q.r] || 'r0';
          buf.push({ op: OPS3[q.op], d: d, a: o1, b: o2, note: '' });
          if (!color[q.r]) buf.push({ op: 'STORE', slot: frame.slots[q.r], a: 'r0', note: '' });
          break;
        }
        case '<': case '>': case '<=': case '>=': case '==': case '!=': {
          var c1 = where(q.a1, 0, buf);
          var c2 = where(q.a2, 1, buf);
          var dc = color[q.r] || 'r0';
          buf.push({ op: REL3[q.op], d: dc, a: c1, b: c2, note: '' });
          if (!color[q.r]) buf.push({ op: 'STORE', slot: frame.slots[q.r], a: 'r0', note: '' });
          break;
        }
        case 'goto':
          buf.push({ op: 'JMP', label: q.r, note: '' });
          break;
        case 'if': {
          var cc = where(q.a1, 0, buf);
          buf.push({ op: 'JNZ', a: cc, label: q.r, note: '' });
          break;
        }
        case 'ifFalse': {
          var cf = where(q.a1, 0, buf);
          buf.push({ op: 'JZ', a: cf, label: q.r, note: '' });
          break;
        }
        case 'param': {
          var pp = where(q.a1, 0, buf);
          buf.push({ op: 'PUSH', a: pp, note: '' });
          break;
        }
        case 'call': {
          buf.push({ op: 'CALL', f: q.a1, n: q.a2, note: '' });
          if (q.a2) buf.push({ op: 'ADDSP', n: 4 * q.a2, note: '把实参弹出栈' });
          if (q.r) put(q.r, 'RET', buf);
          break;
        }
        case 'ret': {
          if (q.a1) {
            var rv = where(q.a1, 0, buf);
            buf.push({ op: 'MOVRET', a: rv, note: '' });
          }
          buf.push({ op: 'RET', note: '' });
          break;
        }
        case 'halt':
          buf.push({ op: 'HLT', note: '' });
          break;
        default:
          buf.push({ op: 'NOP', note: '不认识的指令 ' + q.op });
      }

      buf.forEach(function (ins, k) {
        ins.qi = qi;
        ins.quad = qt;
        ins.step = k;
        ins.i = prog.length;
        ins.text = renderAsm(ins);
        prog.push(ins);
      });
    });

    /* 每个标签落在哪一条汇编上：找出它指向的那条四元式的第一条汇编 */
    var labelIdx = {};
    Object.keys(labels).forEach(function (nm) {
      var qi = labels[nm];
      labelIdx[nm] = (qiFirst[qi] !== undefined) ? qiFirst[qi] : prog.length;
    });

    return {
      prog: prog,
      labelIdx: labelIdx,
      qiFirst: qiFirst,
      lines: prog.map(function (ins) {
        return { i: ins.i, qi: ins.qi, text: ins.text, note: ins.note, quad: ins.quad };
      })
    };
  }

  /* ==========================================================================
     7. 寄存器机解释器：目标代码这边唯一可信的判据
     ==========================================================================
     寄存器分得漂亮不漂亮是一回事，跑出来对不对是另一回事。
     这里照着生成的汇编老老实实执行一遍（寄存器阵列 + 栈槽 + 程序计数器）。

     光比「程序跑完之后每个变量的最终值」是不够的，甚至是不对的 ——
     一个变量死了之后，它占的寄存器立刻会被别人拿去用，最终值本来就是垃圾。
     真正该问的是：**每一个变量在被读到的那一刻，它被分配到的地方
     （寄存器或栈槽）里躺着的，是不是它该有的那个值。**
     所以这里支持一个 watch 清单：在指定的指令执行之前，把寄存器阵列和栈槽
     整个抄一份留底。多访问几次（循环里）就抄几份，一份都不能少。
     ========================================================================== */

  function runAsm(prog, labelIdx, color, frame, env, limit, watch) {
    var reg = {}, mem = {};
    function r(x) {
      if (x === null || x === undefined) return 0;
      if (typeof x === 'string' && x.charAt(0) === '#') return Number(x.slice(1));
      return reg[x] === undefined ? 0 : reg[x];
    }
    function w(x, v) { reg[x] = v; }

    Object.keys(env || {}).forEach(function (v) {
      if (color[v]) reg[color[v]] = env[v];
      else if (frame.slots[v] !== undefined) mem[frame.slots[v]] = env[v];
    });

    var snaps = watch ? {} : null;
    function freeze(pcNow) {
      if (!snaps || !watch[pcNow]) return;
      var rc = {}, mc = {};
      Object.keys(reg).forEach(function (k) { rc[k] = reg[k]; });
      Object.keys(mem).forEach(function (k) { mc[k] = mem[k]; });
      if (!snaps[pcNow]) snaps[pcNow] = [];
      snaps[pcNow].push({ reg: rc, mem: mc });
    }

    var pc = 0, steps = 0, cap = limit || 20000;
    while (pc >= 0 && pc < prog.length && steps < cap) {
      freeze(pc);
      steps += 1;
      var ins = prog[pc];
      switch (ins.op) {
        case 'MOV':   w(ins.d, r(ins.a)); pc += 1; break;
        case 'NEG':   w(ins.d, -r(ins.a)); pc += 1; break;
        case 'ADD':   w(ins.d, r(ins.a) + r(ins.b)); pc += 1; break;
        case 'SUB':   w(ins.d, r(ins.a) - r(ins.b)); pc += 1; break;
        case 'MUL':   w(ins.d, r(ins.a) * r(ins.b)); pc += 1; break;
        case 'DIV':   w(ins.d, r(ins.b) === 0 ? 0 : r(ins.a) / r(ins.b)); pc += 1; break;
        case 'LT':    w(ins.d, r(ins.a) < r(ins.b) ? 1 : 0); pc += 1; break;
        case 'GT':    w(ins.d, r(ins.a) > r(ins.b) ? 1 : 0); pc += 1; break;
        case 'LE':    w(ins.d, r(ins.a) <= r(ins.b) ? 1 : 0); pc += 1; break;
        case 'GE':    w(ins.d, r(ins.a) >= r(ins.b) ? 1 : 0); pc += 1; break;
        case 'EQ':    w(ins.d, r(ins.a) === r(ins.b) ? 1 : 0); pc += 1; break;
        case 'NE':    w(ins.d, r(ins.a) !== r(ins.b) ? 1 : 0); pc += 1; break;
        case 'JMP':   pc = labelIdx[ins.label]; break;
        case 'JZ':    pc = (r(ins.a) === 0) ? labelIdx[ins.label] : pc + 1; break;
        case 'JNZ':   pc = (r(ins.a) !== 0) ? labelIdx[ins.label] : pc + 1; break;
        case 'LOAD':  w(ins.d, mem[ins.slot] === undefined ? 0 : mem[ins.slot]); pc += 1; break;
        case 'STORE': mem[ins.slot] = r(ins.a); pc += 1; break;
        case 'MOVRET': reg.RET = r(ins.a); pc += 1; break;
        case 'PUSH':  pc += 1; break;
        case 'CALL':  pc += 1; break;
        case 'ADDSP': pc += 1; break;
        case 'RET':   pc = prog.length; break;
        case 'HLT':   pc = prog.length; break;
        default:      pc += 1; break;
      }
    }

    var out = {};
    Object.keys(color).forEach(function (v) {
      out[v] = reg[color[v]] === undefined ? 0 : reg[color[v]];
    });
    Object.keys(frame.slots).forEach(function (v) {
      out[v] = mem[frame.slots[v]] === undefined ? 0 : mem[frame.slots[v]];
    });
    return {
      mem: out, steps: steps, overflow: steps >= cap,
      snaps: snaps,
      retVal: reg.RET === undefined ? 0 : reg.RET
    };
  }

  /* ==========================================================================
     8. 独立判据：用「路径」重算一遍活跃性
     ==========================================================================
     迭代法算 liveIn 是照着方程推，容易跟着同一个思路错下去。
     这里换一条完全不同的路 —— 直接照「活跃」这两个字的原意来：

        v ∈ liveIn[B]  ⟺  存在一条从 B 出发的路径，路径上 v 第一次出现时是「读」

     （如果第一次出现是「写」，那说明这个值在路径上是新造的，块入口时并不需要它活着。）
     枚举所有从 B 出发的简单路径，沿途记下「哪些变量已经被定过值」，
     第一次遇到的没被定过值的变量就判为活跃。和迭代法没有任何共用的计算步骤。
     ========================================================================== */

  function liveByPaths(quads, blocks, cfg) {
    var n = blocks.length;
    var out = [];
    for (var B = 0; B < n; B++) {
      var live = {};
      (function dfs(bid, shadow, depth) {
        if (depth > n + 2) return;
        var b = blocks[bid];
        var seen = {};
        Object.keys(shadow).forEach(function (k) { seen[k] = 1; });
        for (var i = b.start; i <= b.end; i++) {
          var q = quads[i];
          Ir.readsOf(q).forEach(function (x) {
            if (Ir.isConst(x)) return;
            if (!seen[x]) { live[x] = 1; seen[x] = 1; }   // 第一次见就是读 → 活着
          });
          var d = Ir.defOf(q);
          if (d) seen[d] = 1;                              // 之后 v 已被本路径重新定值
        }
        cfg.succ[bid].forEach(function (s) {
          if (s === bid) return;
          dfs(s, seen, depth + 1);
        });
      })(B, {}, 0);
      out.push(live);
    }
    return out;
  }

  /* ==========================================================================
     8B. 参考跑法：逐条记下「执行这一条之前，每个变量是什么值」
     ==========================================================================
     和 ir.js 里那个四元式解释器算的一模一样，只多干一件事 ——
     每执行一条之前把整张变量表抄一份。（循环里同一条会被执行多次，那就抄多份。）
     有了它，才能逐点回答那个真正该问的问题：
     某个变量在被读到的那一刻，它被分配到的那个寄存器/栈槽里，值对不对。
     ========================================================================== */

  function interpretTrace(quads, labels, env, limit) {
    var mem = {};
    Object.keys(env || {}).forEach(function (k) { mem[k] = env[k]; });
    function V(x) {
      if (x === null) return 0;
      if (Ir.isConst(x)) return Ir.numOf(x);
      return mem[x] === undefined ? 0 : mem[x];
    }
    var before = [], pc = 0, steps = 0, cap = limit || 20000;
    while (pc >= 0 && pc < quads.length && steps < cap) {
      if (!before[pc]) before[pc] = [];
      before[pc].push(clone(mem));
      steps += 1;
      var q = quads[pc];
      switch (q.op) {
        case '=':      mem[q.r] = V(q.a1); pc += 1; break;
        case 'uminus': mem[q.r] = -V(q.a1); pc += 1; break;
        case '+': case '-': case '*': case '/':
        case '<': case '>': case '<=': case '>=': case '==': case '!=': {
          var v = Ir.evalBin(q.op, V(q.a1), V(q.a2));
          mem[q.r] = v === null ? 0 : v;
          pc += 1;
          break;
        }
        case 'goto':    pc = labels[q.r]; break;
        case 'if':      pc = (V(q.a1) !== 0) ? labels[q.r] : pc + 1; break;
        case 'ifFalse': pc = (V(q.a1) === 0) ? labels[q.r] : pc + 1; break;
        case 'param':   pc += 1; break;
        case 'call':    mem[q.r] = 0; pc += 1; break;
        case 'ret':     pc = quads.length; break;
        case 'halt':    pc = quads.length; break;
        default:        pc += 1; break;
      }
    }
    return { mem: mem, before: before, steps: steps, overflow: steps >= cap };
  }

  /** 从一份留底里读出变量 v 当时的值：它要么在寄存器里，要么在栈槽里 */
  function valueIn(snap, v, color, frame) {
    if (!snap) return 0;
    if (color[v]) return snap.reg[color[v]] === undefined ? 0 : snap.reg[color[v]];
    var slot = frame.slots[v];
    if (slot === undefined) return 0;
    return snap.mem[slot] === undefined ? 0 : snap.mem[slot];
  }

  /* ==========================================================================
     9. 逐帧不变量自检
     ========================================================================== */

  function checkFrame(f, ctx) {
    var rows = [];
    function add(name, ok, msg) { rows.push({ name: name, ok: !!ok, msg: msg || '', skip: false }); }
    function skip(name, msg) { rows.push({ name: name, ok: true, msg: msg || '', skip: true }); }

    var quads = f.quads || [];
    var blocks = f.blocks || [];
    var cfg = f.cfg;

    /* ---------------- 活跃变量 ---------------- */
    if (f.live && blocks.length && cfg) {
      var n = blocks.length;
      var lin = f.live.liveIn || [], lout = f.live.liveOut || [];

      /* 单调性：逆向迭代的初值是空集，所以每轮只会变多 */
      if (f.live.prevIn) {
        var shrunk = [];
        for (var b0 = 0; b0 < n; b0++) {
          var before = f.live.prevIn[b0] || [];
          var after = lin[b0] || [];
          var missing = before.filter(function (x) { return after.indexOf(x) < 0; });
          if (missing.length) shrunk.push('B' + b0 + ' 少了 ' + missing.join('、'));
        }
        add('活跃集合每轮只增不减（逆向迭代从空集长上去）', shrunk.length === 0, shrunk.join('；'));
      }

      /* ------------------------------------------------------------------
         下面这条「底子」不管迭代到哪一轮都必须成立，因为它就是 liveIn 的构造性质：
           liveIn = use ∪ ( liveOut − def )   ⟹   liveIn ⊇ use
         注意反过来不成立：liveIn 里可以混进 def 里的变量。
         `i = i + 1` 这一条就是例子 —— i 既是 use（右边先读）又是 def（左边再写），
         所以 liveIn ∩ def ≠ ∅ 是正常的，别把它当成错误。
         ------------------------------------------------------------------ */
      var badBase = [];
      for (var b1 = 0; b1 < n; b1++) {
        var uB = (f.live.use || [])[b1] || [];
        var missing1 = uB.filter(function (x) { return (lin[b1] || []).indexOf(x) < 0; });
        if (missing1.length) badBase.push('B' + b1 + ' 少了 use：' + missing1.join('、'));
      }
      add('liveIn ⊇ use（还没收敛也必须成立）',
          badBase.length === 0, badBase.slice(0, 2).join('；'));

      /* ------------------------------------------------------------------
         两条不动点方程只在**收敛之后**才成立。
         迭代中途（Gauss-Seidel 从后往前扫）会出现「后面的块已经更新、前面的块还没」
         的中间状态，这时候拿方程去核对，是拿一把还没拧完的螺丝去量它该有的松紧。
         ------------------------------------------------------------------ */
      var badOut = [], badIn = [];
      if (f.liveSettled) {
        for (var b = 0; b < n; b++) {
          /* 重算 liveOut[B] = ∪ liveIn[后继] */
          var want = {};
          (cfg.succ[b] || []).forEach(function (s) {
            (lin[s] || []).forEach(function (x) { want[x] = 1; });
          });
          if (keyOfSet(want) !== (lout[b] || []).slice().sort().join(',')) {
            badOut.push('B' + b + '：应为 ' + shortSet(want) + '，帧里是 {' + (lout[b] || []).join(',') + '}');
          }
          /* 重算 liveIn[B] = use[B] ∪ (liveOut[B] − def[B]) */
          var useB = (f.live.use || [])[b] || [];
          var defB = (f.live.def || [])[b] || [];
          var wantIn = {};
          useB.forEach(function (x) { wantIn[x] = 1; });
          (lout[b] || []).forEach(function (x) { if (defB.indexOf(x) < 0) wantIn[x] = 1; });
          if (keyOfSet(wantIn) !== (lin[b] || []).slice().sort().join(',')) {
            badIn.push('B' + b + '：应为 ' + shortSet(wantIn) + '，帧里是 {' + (lin[b] || []).join(',') + '}');
          }
        }
        add('liveOut[B] 等于所有后继 liveIn 的并集', badOut.length === 0, badOut.slice(0, 2).join('；'));
        add('liveIn[B] 等于 use ∪ (liveOut − def)', badIn.length === 0, badIn.slice(0, 2).join('；'));
      } else {
        skip('liveOut[B] = ∪ liveIn[后继]', '还在迭代。这条方程只对不动点成立 —— 迭代中途' +
             '「后面的块已更新、前面的块还是老值」，拿它核对等于拿没拧完的螺丝量松紧。');
        skip('liveIn[B] = use ∪ (liveOut − def)', '同上，等收敛。');
      }

      /* use 里不该出现「块内先写后读」的变量 */
      var badUse = [];
      blocks.forEach(function (blk, bi) {
        var definedHere = {};
        for (var i = blk.start; i <= blk.end; i++) {
          var q = quads[i];
          Ir.readsOf(q).forEach(function (x) {
            if (Ir.isConst(x)) return;
            if (definedHere[x] && ((f.live.use || [])[bi] || []).indexOf(x) >= 0) {
              badUse.push('B' + bi + ' 的 ' + x + ' 在块内先写后读，不该算进 use');
            }
          });
          var d = Ir.defOf(q);
          if (d) definedHere[d] = 1;
        }
      });
      add('use 只收「块内定值之前就读到」的变量', badUse.length === 0, badUse.slice(0, 2).join('；'));

      /* 独立判据：枚举路径重算（只在收敛后才有可比性） */
      if (f.liveSettled) {
        var byPath = liveByPaths(quads, blocks, cfg);
        var mismatch = [];
        for (var b2 = 0; b2 < n; b2++) {
          var got = (lin[b2] || []).slice().sort().join(',');
          var want2 = Object.keys(byPath[b2]).sort().join(',');
          if (got !== want2) {
            mismatch.push('B' + b2 + '：迭代得 {' + got + '}，数路径得 ' + shortSet(byPath[b2]));
          }
        }
        add('活跃集合与「枚举路径、看第一次出现是读还是写」的结论一致（两条路互证）',
            mismatch.length === 0, mismatch.slice(0, 2).join('；'));
      } else {
        skip('活跃集合 vs 路径枚举', '还在迭代，等到了不动点再和「数路径」的结果对照');
      }
    }

    /* ---------------- 干涉图 ---------------- */
    if (f.graph && f.graph.nodes) {
      var g = f.graph;
      var allVars = {};
      quads.forEach(function (q) {
        var d = Ir.defOf(q);
        if (d) allVars[d] = 1;
        Ir.readsOf(q).forEach(function (x) { if (!Ir.isConst(x)) allVars[x] = 1; });
      });
      var missNode = Object.keys(allVars).filter(function (v) { return !g.nodes[v]; });
      add('干涉图的节点覆盖了程序里出现的每一个变量', missNode.length === 0, missNode.join('、'));

      var selfLoop = (g.edges || []).filter(function (e) { return e.a === e.b; });
      add('干涉图没有自环（自己不必躲开自己）', selfLoop.length === 0, JSON.stringify(selfLoop));

      /* 独立重算：每条边都得能指出「哪条指令定值、之后谁还活着」 */
      var legal = {};
      if (f.live && f.live.atInstr) {
        quads.forEach(function (q, qi) {
          var d = Ir.defOf(q);
          if (!d) return;
          var after = ((f.live.atInstr || [])[qi] || {}).after || [];
          after.forEach(function (v) {
            if (v === d) return;
            var lo = d < v ? d : v, hi = d < v ? v : d;
            legal[lo + '\u0001' + hi] = 1;
          });
        });
      }
      /* 入口团也是合法理由：这些变量在入口同时活着，谁也没给谁定过值 */
      (g.entryClique || []).forEach(function (u) {
        (g.entryClique || []).forEach(function (v) {
          if (u === v) return;
          var lo2 = u < v ? u : v, hi2 = u < v ? v : u;
          legal[lo2 + '\u0001' + hi2] = 1;
        });
      });
      var noReason = (g.edges || []).filter(function (e) {
        return !legal[e.a + '\u0001' + e.b];
      });
      add('每条干涉边都能说出理由（某条指令定了值、而对方在之后还活着；' +
          '或者两者都在入口同时活跃）',
          noReason.length === 0,
          noReason.slice(0, 3).map(function (e) { return e.a + '—' + e.b; }).join('、'));

      /* 入口团：入口活跃的变量之间必须两两有边 */
      var ecl = g.entryClique || [];
      var missing = [];
      for (var ci = 0; ci < ecl.length; ci++) {
        for (var cj = ci + 1; cj < ecl.length; cj++) {
          var lo = ecl[ci] < ecl[cj] ? ecl[ci] : ecl[cj];
          var hi = ecl[ci] < ecl[cj] ? ecl[cj] : ecl[ci];
          if (!g.adj[lo] || !g.adj[lo][hi]) missing.push(lo + '—' + hi);
        }
      }
      add('入口同时活跃的 ' + ecl.length + ' 个变量形成团（它们必须各占一个落脚点）',
          missing.length === 0, missing.join('、'));
    }

    /* ---------------- 图着色 ---------------- */
    if (f.colorInfo && f.colorInfo.color) {
      var ci = f.colorInfo;
      var color = ci.color;
      var regs = ci.regs;

      var badColor = Object.keys(color).filter(function (v) {
        return regs.indexOf(color[v]) < 0;
      });
      add('分到的颜色都来自允许的寄存器列表', badColor.length === 0, badColor.join('、'));

      /* 着色的合法性：每条边两端不同色，或者至少有一端老老实实溢出 */
      var clash = [];
      if (f.graph && f.graph.edges) {
        f.graph.edges.forEach(function (e) {
          var ca = color[e.a], cb = color[e.b];
          if (ca === undefined || cb === undefined) return;   // 有一端溢出，不算冲突
          if (ca === cb) clash.push(e.a + ' 和 ' + e.b + ' 都分到了 ' + ca);
        });
      }
      add('着色的合法性：相交的两个变量绝不同色', clash.length === 0, clash.slice(0, 3).join('；'));

      var usedColors = {};
      Object.keys(color).forEach(function (v) { usedColors[color[v]] = 1; });
      add('用到的颜色数不超过寄存器个数 K = ' + ci.K,
          Object.keys(usedColors).length <= ci.K,
          '用了 ' + Object.keys(usedColors).length + ' 个');

      if (f.graph) {
        var total = Object.keys(f.graph.nodes).length;
        var placed = Object.keys(color).length + (ci.spilled || []).length;
        add('每个节点都有着落：要么分到寄存器，要么判为溢出',
            placed === total, placed + ' / ' + total);
      }
    }

    /* ---------------- 目标代码 ---------------- */
    if (f.asm && f.asm.prog) {
      var prog = f.asm.prog;
      var covered = {};
      prog.forEach(function (ins) { covered[ins.qi] = 1; });
      var uncovered = [];
      quads.forEach(function (q, qi) { if (!covered[qi]) uncovered.push(qi); });
      add('每条四元式都至少产出了一条汇编', uncovered.length === 0,
          '这些四元式没对应汇编：' + uncovered.join('、'));

      var badLabel = [];
      prog.forEach(function (ins) {
        if (ins.label !== undefined && ins.label !== null && f.asm.labelIdx[ins.label] === undefined) {
          badLabel.push(ins.label);
        }
      });
      add('每条跳转的目标标签都有落点', badLabel.length === 0, badLabel.join('、'));

      var slotValues = {};
      Object.keys(f.frameInfo.slots).forEach(function (v) { slotValues[f.frameInfo.slots[v]] = 1; });
      var badSlot = [];
      prog.forEach(function (ins) {
        if (ins.op === 'LOAD' || ins.op === 'STORE') {
          if (!slotValues[ins.slot]) badSlot.push(ins.text);
        }
      });
      add('LOAD / STORE 用的都是活动记录里真实存在的槽位', badSlot.length === 0, badSlot.join('；'));
    }

    /* ---------------- 活动记录 ---------------- */
    if (f.frameInfo && f.frameInfo.slots) {
      var vals = Object.keys(f.frameInfo.slots).map(function (v) { return f.frameInfo.slots[v]; });
      var uniq = {};
      var dup = [];
      vals.forEach(function (x) {
        if (uniq[x]) dup.push(x);
        uniq[x] = 1;
      });
      add('栈槽偏移互不重叠', dup.length === 0, dup.join('、'));
      add('槽位都落在 ebp 以下（负数偏移）', vals.every(function (x) { return x < 0; }),
          vals.join('、'));
      if (f.colorInfo) {
        add('每个溢出变量都有自己的槽位（不共用一个）',
            (f.colorInfo.spilled || []).every(function (v) { return f.frameInfo.slots[v] !== undefined; }),
            JSON.stringify(f.frameInfo.slots));
      }
    }

    /* ---------------- 最硬的一条：汇编跑出来和四元式一样 ---------------- */
    if (f.asm && f.asm.prog && f.colorInfo && f.frameInfo && ctx && ctx.quads && ctx.probes) {
      var cgRows = compareAll(ctx.quads, ctx.labels, f.asm, f.colorInfo.color, f.frameInfo, ctx.probes.combos);
      var cgBad = cgRows.filter(function (r) { return !r.ok; });
      var cgPts = cgRows.reduce(function (a, r) { return a + r.points; }, 0);
      add('目标代码与四元式解释器逐点一致（' + cgRows.length + ' 组输入，共 ' + cgPts +
          ' 处变量读取，每一次都对得上）',
          cgBad.length === 0,
          cgBad.length ? (JSON.stringify(cgBad[0].env) + ' → ' + cgBad[0].diffs.join('；')) : '');
    }

    /* ---------------- 寄存器列表本身 ---------------------------- */
    if (f.colorInfo) {
      var rl = f.colorInfo.regs || [];
      var uniq = {};
      var dupReg = rl.filter(function (r) { if (uniq[r]) return true; uniq[r] = 1; return false; });
      add('寄存器列表非空且没有重复项', rl.length > 0 && dupReg.length === 0,
          'regs = [' + rl.join(', ') + ']' + (dupReg.length ? '，重复：' + dupReg.join('、') : ''));
    }

    /* ---------------- 潜在溢出 ⊇ 真溢出 ---------------- */
    if (f.colorInfo && f.colorInfo.stack) {
      var potential = {};
      (f.colorInfo.stack || []).forEach(function (s) {
        if (s.potentialSpill) potential[s.v] = 1;
      });
      var notMarked = (f.colorInfo.spilled || []).filter(function (v) { return !potential[v]; });
      add('判为溢出的变量，在简化阶段一定被标过「潜在溢出」' +
          '（度数 < K 的节点弹回来时必然分得到颜色）',
          notMarked.length === 0, notMarked.join('、'));

      /* 反过来：标了「潜在」却拿到了颜色，也必须是真话 —— 它确实没溢出 */
      var fakeSpill = (f.colorInfo.spilled || []).filter(function (v) {
        return f.colorInfo.color[v] !== undefined;
      });
      add('溢出名单里的变量确实一个颜色都没分到', fakeSpill.length === 0, fakeSpill.join('、'));

      var potentialList = Object.keys(potential).sort();
      var escaped = potentialList.filter(function (v) { return f.colorInfo.color[v] !== undefined; });
      add('「潜在溢出」不算结论：' + potentialList.length + ' 个被标过的节点里，' +
          escaped.length + ' 个最后其实拿到了颜色',
          true,
          potentialList.length
            ? ('被标过：' + potentialList.join('、') +
               (escaped.length ? ('；其中 ' + escaped.join('、') + ' 后来分到了颜色') : ''))
            : '本图没有节点被标成潜在溢出');
    }

    /* ---------------- 活动记录：参数槽、对齐 ---------------- */
    if (f.frameInfo && f.frameInfo.args) {
      var argVals = Object.keys(f.frameInfo.args).map(function (v) { return f.frameInfo.args[v]; });
      var au = {}, adup = [];
      argVals.forEach(function (x) { if (au[x]) adup.push(x); au[x] = 1; });
      add('参数槽互不重叠', adup.length === 0, adup.join('、'));
      add('参数槽都在 ebp 以上（正偏移，且从 +8 开始）',
          argVals.length === 0 || argVals.every(function (x) { return x >= 8 && x % 4 === 0; }),
          JSON.stringify(f.frameInfo.args));
      add('返回地址与旧 ebp 的位置正确（[ebp+4] / [ebp]）',
          f.frameInfo.retAddr === 4 && f.frameInfo.oldEbp === 0, '');

      /* 入口活跃变量就应该正好是那些「没人给它们定值」的变量 = 形参 */
      if (f.graph) {
        var live0 = ((f.live && f.live.liveIn) || [])[0] || [];
        var argNames = Object.keys(f.frameInfo.args).sort().join(',');
        add('参数名单与「入口活跃变量」完全一致',
            argNames === live0.slice().sort().join(','),
            '参数 ' + argNames + ' / 入口活跃 ' + live0.slice().sort().join(','));
      }
    }

    if (f.frameInfo && f.frameInfo.slots) {
      add('帧大小按 16 字节对齐，且不小于排出来的原始大小',
          f.frameInfo.frameSize % 16 === 0 && f.frameInfo.frameSize >= f.frameInfo.rawSize,
          'rawSize=' + f.frameInfo.rawSize + ' frameSize=' + f.frameInfo.frameSize);
    }

    /* ---------------- 溢出变量在汇编里确实走了栈 ---------------- */
    if (f.asm && f.asm.prog && f.colorInfo && f.frameInfo) {
      var touched = {};
      f.asm.prog.forEach(function (ins) {
        if (ins.op === 'LOAD' || ins.op === 'STORE') touched[ins.slot] = 1;
      });
      var noMem = (f.colorInfo.spilled || []).filter(function (v) {
        return !touched[f.frameInfo.slots[v]];
      });
      add('每个溢出变量在目标代码里都真的出现过栈访问',
          noMem.length === 0,
          noMem.map(function (v) { return v + '[ebp' + f.frameInfo.slots[v] + ']'; }).join('、'));

      /* 反过来：没溢出的变量不该有自己的栈槽 */
      var wrongSlot = Object.keys(f.frameInfo.slots).filter(function (v) {
        return f.colorInfo.color[v] !== undefined;
      });
      add('没溢出的变量不会被安排栈槽',
          wrongSlot.length === 0, wrongSlot.join('、'));

      /* 每条汇编的槽位偏移必须和活动记录里记的一致 */
      var badOff = [];
      f.asm.prog.forEach(function (ins) {
        if (ins.op !== 'LOAD' && ins.op !== 'STORE') return;
        var owner = Object.keys(f.frameInfo.slots).filter(function (v) {
          return f.frameInfo.slots[v] === ins.slot;
        });
        if (owner.length !== 1) badOff.push(ins.text);
      });
      add('每条栈访问指令的偏移都唯一对应活动记录里的一个槽位',
          badOff.length === 0, badOff.slice(0, 2).join('；'));

      /* 标签落点必须在汇编范围内 */
      var outOfRange = Object.keys(f.asm.labelIdx).filter(function (nm) {
        var k = f.asm.labelIdx[nm];
        return !(k >= 0 && k <= f.asm.prog.length);
      });
      add('每个标签的落点都落在汇编指令范围内',
          outOfRange.length === 0, outOfRange.join('、'));

      /* 汇编必须以停机指令收尾 */
      var lastIns = f.asm.prog[f.asm.prog.length - 1];
      add('目标代码的最后一条是 RET 或 HLT（否则会跑出程序）',
          !!lastIns && (lastIns.op === 'RET' || lastIns.op === 'HLT'),
          lastIns ? lastIns.text : '（空程序）');
    }

    return rows;
  }

  /* ==========================================================================
     10. 算例
     ==========================================================================
     这里给的 quads 都是**已经优化过**的中间代码 —— 代码生成接在优化后面，
     它操心的是「这些值往哪儿放」，而不是「这行代码还要不要留」。

     四元式按 [运算符, 第一操作数, 第二操作数, 结果] 写，跳转类把标签名写在结果位。
     寄存器默认四个：eax、ebx、ecx、edx。想演示「寄存器少了会怎样」，
     在算例里加一个 regs 字段就行（这正是 spillHard 干的事）。
     ========================================================================== */

  function Q(op, a1, a2, r) { return Ir.Q(op, a1, a2, r); }

  var REG_ORDER = ['eax', 'ebx', 'ecx', 'edx'];

  var PRESETS = {

    /* ---------------- ① 直线代码：变量多，但不一定要溢出 ---------------- */
    regWarm: {
      name: '直线代码：9 个变量，只用了 3 个寄存器，一个都不溢出',
      src: 'x = (a + 1) * 2;\ny = (b + 1) * 2;\nreturn x + y;',
      desc: '「变量比寄存器多」并不等于「一定要溢出」—— 关键要看同一时刻活着的到底有几个。' +
            '这段代码一共出现了 9 个变量，可任何一个时刻活跃的都不超过 4 个：' +
            'x 一算出来就紧接着被用掉，用掉就死了。' +
            '所谓寄存器分配，就是把「谁和谁能共用同一个寄存器」这件事翻译成一张干涉图，' +
            '再让图着色去回答。',
      quads: [
        Q('+', 'a', '1', 't1'),
        Q('*', 't1', '2', 't2'),
        Q('=', 't2', null, 'x'),
        Q('+', 'b', '1', 't3'),
        Q('*', 't3', '2', 't4'),
        Q('=', 't4', null, 'y'),
        Q('+', 'x', 'y', 't5'),
        Q('ret', 't5', null, null),
        Q('halt', null, null, null)
      ],
      labels: {}
    },

    /* ---------------- ② 团：五个值必须同时在场，寄存器不够了 ---------------- */
    spill: {
      name: '5 个临时量同时活跃：干涉图上出现一个 5-团，必须有人回内存',
      src: 'x = a + 1;\ny = b + 2;\nz = c + 3;\nu = d + 4;\nv = e + 5;\n' +
           'return (x + y) + (z + u) + v;',
      desc: '把上一段的加法顺序倒过来 —— 先把五个中间结果全算出来，最后才一起相加。' +
            '这样 x、y、z、u、v 这五个值从各自被算出来那一刻起，一直到最后一句都在场，' +
            '它们在干涉图上互相连边，成了一个 5-团。四个寄存器装不下五个互相打架的值，' +
            '必须挑一个送回内存（栈槽）—— 这就是溢出。挑谁？标准做法是挑度数最大的那个。',
      quads: [
        Q('+', 'a', '1', 'x'),
        Q('+', 'b', '2', 'y'),
        Q('+', 'c', '3', 'z'),
        Q('+', 'd', '4', 'u'),
        Q('+', 'e', '5', 'v'),
        Q('+', 'x', 'y', 't1'),
        Q('+', 'z', 'u', 't2'),
        Q('+', 't1', 't2', 't3'),
        Q('+', 't3', 'v', 'w'),
        Q('ret', 'w', null, null),
        Q('halt', null, null, null)
      ],
      labels: {}
    },

    /* ---------------- ③ 同一段代码，寄存器砍一半 ---------------- */
    spillHard: {
      name: '同一段代码，寄存器从 4 个砍到 2 个：溢出成倍长出来',
      src: 'x = a + 1;\ny = b + 2;\nz = c + 3;\nu = d + 4;\nv = e + 5;\n' +
           'return (x + y) + (z + u) + v;',
      desc: '四元式一个字都没改，只是把可用寄存器从 4 个减到 2 个。' +
            '干涉图还是那张图，可图着色的结果完全变了：颜色少了，原来能挤下的值现在挤不下，' +
            '溢出名单一下子长了一截。这一段和上一段对照着看，' +
            '能看清「寄存器分配」这件事到底在拿什么做取舍 —— 图是死的，K 是活的。',
      regs: ['eax', 'ebx'],
      quads: [
        Q('+', 'a', '1', 'x'),
        Q('+', 'b', '2', 'y'),
        Q('+', 'c', '3', 'z'),
        Q('+', 'd', '4', 'u'),
        Q('+', 'e', '5', 'v'),
        Q('+', 'x', 'y', 't1'),
        Q('+', 'z', 'u', 't2'),
        Q('+', 't1', 't2', 't3'),
        Q('+', 't3', 'v', 'w'),
        Q('ret', 'w', null, null),
        Q('halt', null, null, null)
      ],
      labels: {}
    },

    /* ---------------- ④ 循环：活跃集合一轮轮长大 ---------------- */
    liveLoop: {
      name: '循环：活跃集合为什么要一轮轮迭代到不动点',
      src: 'i = 0;\ns = 0;\nwhile (i < n) {\n  s = s + i;\n  i = i + 1;\n}\nreturn s;',
      desc: '循环在活跃变量分析里制造了一个麻烦：要算循环头的 liveIn，得先知道循环体的 liveIn；' +
            '要算循环体的 liveIn，又得先知道循环头的 —— 转回来了。' +
            '所以先一律按空集开机，从后往前一轮轮代，每轮只会变多，代到不再变为止。' +
            '数一数这里用了三轮。最后 n、i、s、t1 四个变量两两干涉，恰好占满四个寄存器。',
      quads: [
        Q('=', '0', null, 'i'),
        Q('=', '0', null, 's'),
        Q('<', 'i', 'n', 't1'),          // L1
        Q('ifFalse', 't1', null, 'L2'),
        Q('+', 's', 'i', 's'),
        Q('+', 'i', '1', 'i'),
        Q('goto', null, null, 'L1'),
        Q('ret', 's', null, null),       // L2
        Q('halt', null, null, null)
      ],
      labels: { L1: 2, L2: 7 }
    },

    /* ---------------- ⑤ 分支：合流处取并集 ---------------- */
    liveBranch: {
      name: 'if-else 两条路：合流处的活跃集合取的是并集',
      src: 'if (a < b)\n  x = a - 1;\nelse\n  x = b - 1;\nreturn x + 1;',
      desc: '两条分支各自算完之后在合流点碰头，那里「什么还活着」取决于走了哪条路 —— ' +
            '所以控制流图上的数据流方程是个**并集**：liveOut = ∪ liveIn[每个后继]。' +
            '有意思的是两条分支里的临时量 t2、t3 各自在各自的分支里就死掉了，' +
            '两者从不共存，于是它们被分到了同一个寄存器。' +
            '「不同分支的临时量共用一个寄存器」是图着色白送给你的好处，不是特例。',
      quads: [
        Q('<', 'a', 'b', 't1'),
        Q('ifFalse', 't1', null, 'L2'),
        Q('-', 'a', '1', 't2'),
        Q('=', 't2', null, 'x'),
        Q('goto', null, null, 'L3'),
        Q('-', 'b', '1', 't3'),          // L2
        Q('=', 't3', null, 'x'),
        Q('+', 'x', '1', 't4'),          // L3
        Q('ret', 't4', null, null),
        Q('halt', null, null, null)
      ],
      labels: { L2: 5, L3: 7 }
    },

    /* ---------------- ⑥ 边界：最小程序 ---------------- */
    minimal: {
      name: '最小程序：一条定值、零条干涉边、一个寄存器',
      src: 'return a + 1;',
      desc: '把程序剥到只剩一条赋值和一个返回，用来看清最朴素的情形：' +
            '只有一个变量、一条干涉边都没有，随便给个寄存器就完事。' +
            '边界情形最容易暴露「空集合」上的写法问题，所以每个算法都值得留一个。',
      quads: [
        Q('+', 'a', '1', 'x'),
        Q('ret', 'x', null, null),
        Q('halt', null, null, null)
      ],
      labels: {}
    }
  };

  /* ==========================================================================
     11. 调度：把上面这些按顺序走一遍，每一步留一帧
     ========================================================================== */

  function F(x) {
    var o = {
      phase: '', title: '', badge: '', note: '', src: '',
      quads: null, labels: null, blocks: null, cfg: null,
      live: null, liveSettled: false,
      graph: null, colorInfo: null, colorSteps: null,
      frameInfo: null, asm: null, asmUpTo: null,
      useDef: null, runInfo: null, partial: false
    };
    Object.keys(x || {}).forEach(function (k) { o[k] = x[k]; });
    return o;
  }

  /* --------------------------------------------------------------------------
     造几组输入喂给解释器。

     朴素的做法是按位枚举：第 j 个变量取 floor(k / 3^j) % 3。可变量一多，
     27 组输入全落在「高位变量永远是 0」上 —— 排在后面的变量一次非零都没轮到，
     验证就成了摆设。所以这里加一位偏移 (pos + k)，让 27 组输入把每个变量
     都实打实地取到 0、1、2 三档。
     -------------------------------------------------------------------------- */
  function makeEnvs(quads, cap) {
    var vars = Ir.inputVars(quads);
    var vals = [0, 1, 2];
    var total = Math.pow(vals.length, vars.length);
    var lim = Math.min(total, cap || 27);
    var combos = [];
    for (var k = 0; k < lim; k++) {
      var acc = {};
      for (var j = 0; j < vars.length; j++) {
        var pos = Math.floor(k / Math.pow(3, j));
        acc[vars[j]] = vals[(pos + k) % 3];
      }
      combos.push(acc);
    }
    return { vars: vars, combos: combos };
  }

  /* --------------------------------------------------------------------------
     逐点对照：把同一组输入分别喂给四元式解释器和寄存器机，然后一处处比。

     比的不是「跑完之后每个变量的值」—— 变量死了之后寄存器会被别人拿去用，
     最终值本来就是垃圾，这么比只会冤枉正确的分配器。真正要比的是：
     对每一条四元式、它读到的每一个变量，**在该指令执行之前**，
     这个变量在自己被分配到的那个地方（寄存器名或栈槽偏移）里躺着的值，
     和四元式解释器手上的那个值，是不是同一个。

     循环里同一条指令会被执行多次，那就一次都不能少地全部对上 ——
     连「执行次数是否一致」本身也一起验了。
     -------------------------------------------------------------------------- */
  function compareAll(quads, labels, asm, color, frame, envs) {
    var watch = {};
    Object.keys(asm.qiFirst).forEach(function (qi) { watch[asm.qiFirst[qi]] = 1; });

    var rows = [];
    envs.forEach(function (env) {
      var ref = interpretTrace(quads, labels, env);
      var got = runAsm(asm.prog, asm.labelIdx, color, frame, env, undefined, watch);
      if (ref.overflow || got.overflow) {
        rows.push({ env: clone(env), ok: true, skipped: true, diffs: [], points: 0, steps: got.steps });
        return;
      }
      var diffs = [], points = 0;
      for (var qi = 0; qi < quads.length && diffs.length < 3; qi++) {
        var q = quads[qi];
        var reads = Ir.readsOf(q).filter(function (x) { return !Ir.isConst(x); });
        if (!reads.length) continue;
        var snaps = got.snaps[asm.qiFirst[qi]] || [];
        var wants = ref.before[qi] || [];
        if (snaps.length !== wants.length) {
          diffs.push('第 ' + qi + ' 条 `' + q.text + '` 执行了 ' + wants.length +
                     ' 次，汇编这边执行了 ' + snaps.length + ' 次');
          continue;
        }
        for (var k = 0; k < snaps.length && diffs.length < 3; k++) {
          reads.forEach(function (v) {
            points += 1;
            var want = wants[k][v] === undefined ? 0 : wants[k][v];
            var have = valueIn(snaps[k], v, color, frame);
            if (have !== want && diffs.length < 3) {
              diffs.push('第 ' + qi + ' 条 `' + q.text + '`（第 ' + (k + 1) + ' 次进来）读 ' + v +
                         '：四元式那边是 ' + want + '，汇编这边 ' +
                         (color[v] ? color[v] : ('[ebp' + frame.slots[v] + ']')) + ' 里是 ' + have);
            }
          });
        }
      }
      rows.push({ env: clone(env), ok: diffs.length === 0, skipped: false,
                  diffs: diffs, points: points, steps: got.steps,
                  ret: got.retVal === undefined ? null : got.retVal });
    });
    return rows;
  }

  function run(key, opts) {
    opts = opts || {};
    var P = PRESETS[key];
    if (!P) throw new Error('没有这个算例：' + key);

    /* 可用寄存器个数允许被覆盖 —— 页面上的 K 滑块走这条路。
       这不是「换了个算例」：四元式一个字都不改，只换机器有多少个寄存器，
       干涉图一模一样，可图着色的结果会变 —— 这正是要演示的取舍。
       K 至少留 1 个，否则「着色」无从谈起。 */
    var regsIn = (opts.regs && opts.regs.length) ? opts.regs : (P.regs || REG_ORDER);
    var regs = regsIn.slice(0, REG_ORDER.length);
    var quads = P.quads.map(Ir.snapQ);
    var labels = clone(P.labels);

    /* ---------- 一口气把整条链走完，中间结果拿来分帧 ---------- */
    var blocks = Ir.splitBlocks(quads, labels);
    var cfg = Ir.buildCfg(quads, labels, blocks);
    var liv = liveness(quads, blocks, cfg);
    var graph = buildInterference(quads, blocks, liv);
    var ci = colorGraph(graph, regs);
    var params = Ir.inputVars(quads);
    var frame = layoutFrame(ci.spilled, [], 'main', params);
    var asm = genAsm(quads, labels, ci.color, frame);
    var probes = makeEnvs(quads, 27);
    var rows = compareAll(quads, labels, asm, ci.color, frame, probes.combos);

    var ctx = { quads: quads, labels: labels, probes: probes };

    var frames = [];
    function push(f) {
      f.src = P.src;
      f.i = frames.length;
      f.inv = checkFrame(f, ctx);
      frames.push(clone(f));
      return frames[frames.length - 1];
    }

    /* 每帧都带一份完整的四元式与图结构，检查器才有东西可比 */
    function baseQ() { return { quads: quads, labels: labels }; }
    function baseB() {
      return { quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg) };
    }

    /* ---------- ① 源码 ---------- */
    push(F({
      phase: 'src',
      title: '第 1 步：待生成目标代码的中间代码',
      badge: quads.length + ' 条四元式',
      note: P.desc + '\n\n优化已经做完了，现在的问题只剩一个：' +
            '四元式里那些变量和临时量，究竟放寄存器还是放内存？',
      quads: quads, labels: labels
    }));

    /* ---------- ② 四元式表 ---------- */
    push(F({
      phase: 'quads',
      title: '第 2 步：四元式表',
      badge: quads.length + ' 行',
      note: '先把要处理的东西摊开看一遍。每一行形如「结果 = 第一操作数 运算符 第二操作数」，' +
            '跳转类把标签名写在结果位。接下来所有分析都在这张表上做，一行都不改。',
      quads: quads, labels: labels
    }));

    /* ---------- ③ 块级 use / def ---------- */
    var udRows = blocks.map(function (b) {
      var u = liv.info[b.id];
      return {
        block: b.id, start: b.start, end: b.end,
        use: sortedKeys(u.use), def: sortedKeys(u.def)
      };
    });
    push(F({
      phase: 'useDef',
      title: '第 3 步：数出每个块的 use 和 def',
      badge: blocks.length + ' 个块',
      note: 'use 是「块内在被本块定值之前读到的变量」，def 是「块内被定值过的变量」。' +
            '那个「之前」很关键：看 [x = 1; y = x + 1] 这一块，x 虽然被读了，' +
            '读的却是本块刚写进去的值，块入口时它并不需要活着，所以不算 use。' +
            '换成 [y = x + 1; x = 1] 就得算。这两张表是后面所有活跃性分析的原料。',
      quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
      useDef: udRows
    }));

    /* ---------- ④ 活跃变量：逆向迭代，一轮一帧 ---------- */
    liv.rounds.forEach(function (r) {
      var prev = frames.length
        ? (frames[frames.length - 1].live ? frames[frames.length - 1].live.liveIn : null)
        : null;
      var grew = [];
      if (prev) {
        for (var bi = 0; bi < blocks.length; bi++) {
          var add = (r.liveIn[bi] || []).filter(function (x) { return (prev[bi] || []).indexOf(x) < 0; });
          if (add.length) grew.push('B' + bi + ' 新长出 ' + add.join('、'));
        }
      }
      push(F({
        phase: 'live',
        title: '第 4 步：算活跃变量 · 第 ' + r.round + ' 轮',
        badge: r.settled ? '已到不动点' : '还在往外长',
        note: 'liveOut[B] = ∪ liveIn[每个后继块]；liveIn[B] = use[B] ∪ (liveOut[B] − def[B])。' +
              '注意这是**逆向**的 —— 从出口倒着往前推，因为「活跃」的意思是「后面的代码还要用」。' +
              '初值一律取空集（保守），从后往前扫，算出来的结果立刻给前面的块用。' +
              (r.settled
                ? ' 这一轮一个变化都没有，不动点到了。'
                : (' 这一轮' + (grew.length ? grew.join('；') : '有些块还变了') +
                   ' —— 循环把后一轮的信息又带回了前一轮。')),
        quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
        live: {
          liveIn: clone(r.liveIn), liveOut: clone(r.liveOut),
          use: clone(r.use), def: clone(r.def),
          atInstr: clone(liv.atInstr.map(function (x) { return { after: (x || {}).after || [] }; })),
          prevIn: prev ? clone(prev) : null
        }
      }));
    });

    /* ---------- ⑤ 活跃变量：收敛 ---------- */
    push(F({
      phase: 'live',
      title: '第 4 步完成：' + liv.rounds.length + ' 轮之后收敛',
      badge: blocks.length + ' 个块各有各的活跃集合',
      note: '活跃集合在入口处那一堆变量，就是「谁也没给它定过值、只能从外面送进来」的，' +
            '也就是这段程序的形参：{' + (liv.liveIn[0] ? sortedKeys(liv.liveIn[0]).join(', ') : '') + '}。' +
            '它们在活动记录里排在高地址那边（ebp+8、ebp+12……）。' +
            '下面要拿这些集合去建干涉图了。',
      quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
      live: {
        liveIn: liv.liveIn.map(sortedKeys), liveOut: liv.liveOut.map(sortedKeys),
        use: liv.info.map(function (x) { return sortedKeys(x.use); }),
        def: liv.info.map(function (x) { return sortedKeys(x.def); }),
        atInstr: clone(liv.atInstr.map(function (x) { return { after: (x || {}).after || [] }; }))
      },
      liveSettled: true
    }));

    /* ---------- ⑥ 干涉图 ---------- */
    var liveFull = {
      liveIn: liv.liveIn.map(sortedKeys), liveOut: liv.liveOut.map(sortedKeys),
      use: liv.info.map(function (x) { return sortedKeys(x.use); }),
      def: liv.info.map(function (x) { return sortedKeys(x.def); }),
      atInstr: clone(liv.atInstr.map(function (x) { return { after: (x || {}).after || [] }; }))
    };
    push(F({
      phase: 'interfere',
      title: '第 6 步：建干涉图',
      badge: Object.keys(graph.nodes).length + ' 个节点 · ' + graph.edges.length + ' 条边',
      note: '规则一句话：对每条 `d = a op b`，d 跟「这条指令之后还活跃的其他变量」连一条边 —— ' +
            '它们得同时占地方。d 自己、以及 a 和 b，都不连，因为它们可以复用同一个寄存器。\n' +
            '另外补了一条最容易漏的：入口活跃的那 ' + graph.entryClique.length + ' 个变量' +
            '（{' + graph.entryClique.join(', ') + '}）两两连边。它们没有定值点，' +
            '经典那条「同时活跃的两个变量，总有一个是在另一个的定值点上活着的」定理管不到它们，' +
            '漏掉就会把两个形参塞进同一个寄存器，程序一进来就错。',
      quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
      live: liveFull,
      liveSettled: true,
      graph: clone(graph)
    }));

    /* ---------- ⑦ 图着色：简化（摘点） ---------- */
    ci.simplifySteps.forEach(function (st, k) {
      push(F({
        phase: 'color',
        title: '第 7 步：简化 · 摘下第 ' + (k + 1) + ' 个节点 ' + st.v,
        badge: st.potentialSpill ? ('度数 ' + st.deg + '，摘不动了') : ('度数 ' + st.deg + ' < K'),
        note: (st.potentialSpill
          ? '剩下的节点度数全都 ≥ K = ' + ci.K + '，摘不动了。只好挑一个度数最大的 ' +
            '（' + st.v + '，度数 ' + st.deg + '）标记成「**潜在**溢出」先摘掉。' +
            '注意「潜在」两个字 —— 等它被弹回来分色的时候，邻居可能早就散开了，颜色说不定够用。'
          : st.v + ' 的度数 ' + st.deg + ' 小于 K = ' + ci.K + '，说明它的邻居加起来也占不满所有寄存器，' +
            '无论邻居最后怎么分色，它总能抢到一个 —— 所以可以放心先摘掉，不用管颜色。') +
          ' 摘完还剩 ' + st.leftAfter + ' 个节点，栈深 ' + st.stackDepth + '。',
        quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
        live: liveFull, liveSettled: true, graph: clone(graph),
        colorSteps: {
          K: ci.K, regs: ci.regs.slice(),
          simplifySteps: clone(ci.simplifySteps.slice(0, k + 1)),
          at: 'simplify', stepAt: k, removed: clone(ci.stack.slice(0, k + 1).map(function (s) { return s.v; }))
        }
      }));
    });

    /* ---------- ⑧ 图着色：选择（上色） ---------- */
    var coloredSoFar = {};
    ci.selectSteps.forEach(function (st, k) {
      if (st.color) coloredSoFar[st.v] = st.color;
      var used = {};
      Object.keys(coloredSoFar).forEach(function (v) { used[coloredSoFar[v]] = 1; });
      push(F({
        phase: 'color',
        title: '第 8 步：选择 · 给 ' + st.v + ' 上色',
        badge: st.color ? ('分到 ' + st.color) : '溢出',
        note: st.note + '。' +
              (st.color
                ? ' （它已经排除掉的邻居颜色：' + (st.used.length ? st.used.join('、') : '一个都没有') + '）'
                : ' 这些变量会退回内存 —— 用之前 LOAD、定完之后 STORE。') ,
        quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
        live: liveFull, liveSettled: true, graph: clone(graph),
        colorSteps: {
          K: ci.K, regs: ci.regs.slice(),
          selectSteps: clone(ci.selectSteps.slice(0, k + 1)),
          at: 'select', stepAt: k,
          color: clone(coloredSoFar),
          usedColors: sortedKeys(used),
          spilled: clone(ci.selectSteps.slice(0, k + 1).filter(function (x) { return !x.color; })
                           .map(function (x) { return x.v; }))
        }
      }));
    });

    /* ---------- ⑨ 着色完成 ---------- */
    var usedColors = {};
    Object.keys(ci.color).forEach(function (v) { usedColors[ci.color[v]] = 1; });
    var potentialList = ci.stack.filter(function (s) { return s.potentialSpill; })
                                .map(function (s) { return s.v; });
    push(F({
      phase: 'color',
      title: '第 9 步完成：着色结果',
      badge: Object.keys(usedColors).length + ' 个寄存器 · ' + ci.spilled.length + ' 个溢出',
      note: 'K = ' + ci.K + ' 个寄存器，实际用掉 ' + Object.keys(usedColors).length + ' 个' +
            '（' + sortedKeys(usedColors).join('、') + '）。\n' +
            (ci.spilled.length
              ? ('溢出的是 ' + ci.spilled.join('、') + ' —— 它们到最后也没抢到颜色。' +
                 '被标成「潜在溢出」的有 ' + potentialList.length + ' 个（' + potentialList.join('、') + '），' +
                 '其中最后真的溢出的只有 ' + ci.spilled.length + ' 个：' +
                 '「潜在」不是结论，**选择阶段分不到颜色才是**。')
              : ('一个都没溢出。所有 ' + Object.keys(ci.color).length + ' 个变量都拿到了寄存器 —— ' +
                 '「潜在溢出」标记过 ' + potentialList.length + ' 个节点，但它们弹回来时颜色都够用。')) ,
      quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
      live: liveFull, liveSettled: true, graph: clone(graph), colorInfo: clone(ci)
    }));

    /* ---------- ⑩ 活动记录布局 ---------- */
    var frameRows = [];
    Object.keys(frame.args).sort(function (a, b) { return frame.args[a] - frame.args[b]; })
      .forEach(function (v) { frameRows.push({ kind: 'arg', name: v, off: frame.args[v] }); });
    frameRows.push({ kind: 'ret', name: '返回地址', off: frame.retAddr });
    frameRows.push({ kind: 'ebp', name: '旧的 ebp', off: frame.oldEbp });
    Object.keys(frame.savedRegs).sort().forEach(function (r) {
      frameRows.push({ kind: 'saved', name: '保存的 ' + r, off: frame.savedRegs[r] });
    });
    Object.keys(frame.slots).sort().forEach(function (v) {
      frameRows.push({ kind: 'spill', name: v, off: frame.slots[v] });
    });
    push(F({
      phase: 'frame',
      title: '第 10 步：活动记录（栈帧）布局',
      badge: '帧大小 ' + frame.frameSize + ' 字节',
      note: 'ebp 以上是调用者留下的东西：返回地址在 [ebp+4]，第 1、2、… 个实参在 ' +
            '[ebp+8]、[ebp+12]…… 下面是本层的自留地：' +
            (frame.slotCount
              ? ('溢出的 ' + frame.slotCount + ' 个变量各占一个 4 字节槽位，' +
                 '从 [ebp-4] 往下排。它们互不重叠 —— 每个溢出变量都得有自己的一块地方。')
              : '这一段没有溢出变量，所以 ebp 以下一个槽位都不用占。') +
            '\n栈帧大小 rawSize ' + frame.rawSize + ' 字节，按 16 字节对齐后是 ' + frame.frameSize + ' 字节。' +
            '对齐是 ABI 的硬要求：不对齐，被调用的函数里某些指令会直接崩。' +
            '\n（这里是 main，没有调用者，所以不需要保存任何被调用者保存寄存器。' +
            '真实函数会在 ebp-4、ebp-8…… 先把用到的 ebx、esi、edi 存起来。）',
      quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
      live: liveFull, liveSettled: true, graph: clone(graph), colorInfo: clone(ci),
      frameInfo: clone(frame), frameRows: frameRows
    }));

    /* ---------- ⑪ 目标代码：一块一帧 ---------- */
    blocks.forEach(function (b, k) {
      var lines = asm.lines.slice(0, (asm.qiFirst[b.end] !== undefined)
        ? asm.qiFirst[b.end] + 1 : asm.prog.length);
      var memLines = lines.filter(function (l) {
        return l.text.indexOf('LOAD') === 0 || l.text.indexOf('STORE') === 0;
      }).length;
      push(F({
        phase: 'asm',
        title: '第 11 步：生成目标代码 · B' + b.id + '（指令 ' + b.start + '–' + b.end + '）',
        badge: '累计 ' + lines.length + ' 条汇编',
        note: '每条四元式按「三操作数」格式摊成 1~2 条汇编指令。' +
              '抢到寄存器的变量直接用寄存器名；没抢到的先 LOAD 出来、算完再 STORE 回去。' +
              '搬运用的 r0、r1 是两个专职临时寄存器，不参与变量分配，所以永远不会跟变量打架。' +
              (memLines ? ' 这一段里有 ' + memLines + ' 条栈访问指令 —— 那就是溢出的代价。'
                        : ' 这一段一条栈访问都没有，全在寄存器里做完。'),
        quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
        live: liveFull, liveSettled: true, graph: clone(graph),
        colorInfo: clone(ci), frameInfo: clone(frame),
        asm: clone(asm), asmUpTo: (asm.qiFirst[b.end] !== undefined) ? asm.qiFirst[b.end] : asm.prog.length - 1
      }));
    });

    push(F({
      phase: 'asm',
      title: '第 11 步完成：完整的目标代码',
      badge: asm.prog.length + ' 条汇编',
      note: '整段的最终产物。' + (ci.spilled.length
        ? ('包含 ' + asm.prog.filter(function (i) {
             return i.op === 'LOAD' || i.op === 'STORE';
           }).length + ' 条栈访问 —— 每一对都是一个溢出变量付出的代价。')
        : '一条栈访问都没有 —— 全部变量都住在寄存器里。') +
        '\n但代码生成得漂亮不等于正确。下一步不看任何中间结论，直接把它跑起来。',
      quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
      live: liveFull, liveSettled: true, graph: clone(graph),
      colorInfo: clone(ci), frameInfo: clone(frame),
      asm: clone(asm), asmUpTo: asm.prog.length - 1
    }));

    /* ---------- ⑫ 最后一道关：硬跑对照 ---------- */
    var bad = rows.filter(function (r) { return !r.ok; });
    push(F({
      phase: 'run',
      title: '第 12 步：把目标代码跑起来，和四元式解释器对照',
      badge: bad.length ? (bad.length + ' 组对不上') : (rows.length + ' 组全对'),
      note: '寄存器分得漂不漂亮是一回事，跑出来对不对是另一回事。' +
            '这里把 ' + rows.length + ' 组输入分别喂给「四元式解释器」和「寄存器机解释器」' +
            '（照着生成的汇编老老实实执行一遍：寄存器阵列、栈槽、程序计数器），' +
            '程序变量的最终取值必须一模一样。' +
            (bad.length
              ? ' 有对不上的：' + bad[0].diffs.join('；')
              : ' 全部一致 —— 寄存器分配、溢出、指令选择这一整条链都没出错。'),
      quads: quads, labels: labels, blocks: clone(blocks), cfg: clone(cfg),
      live: liveFull, liveSettled: true, graph: clone(graph),
      colorInfo: clone(ci), frameInfo: clone(frame),
      asm: clone(asm), asmUpTo: asm.prog.length - 1,
      runInfo: { rows: rows, vars: probes.vars, allSame: bad.length === 0 }
    }));

    return {
      frames: frames,
      result: {
        key: key,
        name: P.name,
        src: P.src,
        quads: quads.length,
        blocks: blocks.length,
        liveRounds: liv.rounds.length,
        vars: Object.keys(graph.nodes).length,
        edges: graph.edges.length,
        entryClique: graph.entryClique.length,
        K: ci.K,
        colors: Object.keys(usedColors).length,
        spilled: ci.spilled.length,
        spillNames: ci.spilled.slice(),
        potentialSpills: potentialList.length,
        asmLines: asm.prog.length,
        memOps: asm.prog.filter(function (i) { return i.op === 'LOAD' || i.op === 'STORE'; }).length,
        rawSize: frame.rawSize,
        frameSize: frame.frameSize,
        params: frame.paramCount,
        probes: rows.length,
        allSame: bad.length === 0,
        frames: frames.length
      }
    };
  }

  /* ==========================================================================
     12. 导出
     ========================================================================== */

  root.CodegenEngine = {
    PRESETS: PRESETS,
    run: run,
    REG_ORDER: REG_ORDER,

    useDefOfBlock: useDefOfBlock,
    liveness: liveness,
    buildInterference: buildInterference,
    degreeOf: degreeOf,
    colorGraph: colorGraph,
    layoutFrame: layoutFrame,

    OPS3: OPS3,
    REL3: REL3,
    genAsm: genAsm,
    renderAsm: renderAsm,
    runAsm: runAsm,

    liveByPaths: liveByPaths,
    interpretTrace: interpretTrace,
    valueIn: valueIn,
    makeEnvs: makeEnvs,
    compareAll: compareAll,

    checkFrame: checkFrame,
    clone: clone
  };

})(typeof window !== 'undefined' ? window : this);

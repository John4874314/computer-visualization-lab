/**
 * ============================================================================
 * 页面控制器：词法分析
 * ============================================================================
 * 主视图是一台自动机，按阶段换三张面孔：
 *   regex     正则的语法树 —— 选择 | 比连接低、连接比闭包低，树形就是优先级
 *   nfa       Thompson 构造出来的 NFA（ε 边单独用虚线画）
 *   subset    DFA，正在处理的那个状态加粗，它的 NFA 来源集合一并标出来
 *   minimize  DFA 上的等价类分组，被拆开的那一组闪一下
 *   scan      最小 DFA，光标停在正在读的字符上
 *   verify    最小化前后两张机器并排判定
 *
 * 三处刻意做成「可以自己动手」的地方：
 *   ① 「换一个串跑跑」—— 正则和自动机不重造，只换拿去跑的那串；
 *   ② 点左栏的某条模式 —— 正则语法树跟着换（多模式算例有 6 棵）；
 *   ③ 敲一个字母表里没有的字符 —— 看词法分析器怎么原地报错再跳过。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var LAY = root.CpLayout;
  var LE = root.LexEngine;

  var el = {};
  var player = null;
  var out = null;
  var astPick = 0;      /* 正则语法树在看第几个模式 */
  var patHot = -1;      /* 当前帧正在处理第几个模式（-1 = 不标） */

  function q(id) { return document.getElementById(id); }

  var esc = U.esc;
  var md = U.md;

  /* 空白字符没法直接看出来，换成可见符号 */
  function chLabel(ch) {
    if (ch === ' ') return '␣';
    if (ch === '\t') return '\\t';
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    return ch;
  }

  function symName(alpha, sym) {
    if (sym === null || sym === undefined) return 'ε';
    var r = LE.labelOf(alpha, sym);
    return r === undefined || r === null ? String(sym) : r;
  }

  /* ======================================================================
   * 把「状态表」翻译成布局模块要的 { ids, edges }
   *   同一对状态之间的多条边合并成一条，符号用 / 连起来 ——
   *   否则 a→b 上的 a 和 b→a 上的 b 会叠在一起，读不出来。
   * ==================================================================== */
  function toGraph(states, alpha) {
    var ids = states.map(function (s) { return s.id; });
    var edges = [];
    states.forEach(function (s) {
      var byTo = {};
      (s.edges || []).forEach(function (e) {
        var k = String(e.to);
        if (!byTo[k]) byTo[k] = { a: s.id, b: e.to, syms: [] };
        byTo[k].syms.push(symName(alpha, e.sym));
      });
      Object.keys(byTo).forEach(function (k) {
        edges.push({ a: byTo[k].a, b: byTo[k].b, label: byTo[k].syms.join('/') });
      });
    });
    return { ids: ids, edges: edges };
  }

  function acceptMap(states) {
    var m = {};
    states.forEach(function (s) {
      if (s.accepts && s.accepts.length) m[s.id] = s.accepts;
    });
    return m;
  }

  /* ======================================================================
   * 画布：按阶段挑图
   * ==================================================================== */
  function draw(frame) {
    if (!frame) return;
    if (frame.phase === 'regex') return drawAst(frame);
    if (frame.phase === 'nfa') return drawNfa(frame);
    if (frame.phase === 'subset') return drawDfa(frame, frame.dfa, frame.highlight, '');
    if (frame.phase === 'minimize') return drawMinimize(frame);
    if (frame.phase === 'scan') return drawScan(frame);
    return drawVerify(frame);
  }

  /* ---------- 正则语法树 ---------- */
  function drawAst(frame) {
    var asts = frame.asts || [];
    var cur = asts[astPick] || asts[0];
    if (!cur || !cur.tree || !cur.tree.nodes) {
      var p0 = U.prepare(el.canvas, 120);
      U.text(p0.ctx, '（这一步没有可画的树）', p0.W / 2, 60,
        { size: 12, color: C.mute, align: 'center' });
      return;
    }
    var nodes = cur.tree.nodes;
    var lay = LAY.treeLayout(nodes[cur.tree.root], {
      kidsOf: function (n) { return (n.kids || []).map(function (i) { return nodes[i]; }); },
      gapX: 12, rowH: 64, nodeW: 54, nodeH: 26
    });
    var p = U.prepare(el.canvas, lay.H + 42);
    var ctx = p.ctx;
    var offX = Math.max(10, (p.W - lay.W) / 2 - 10);

    ctx.save();
    ctx.translate(offX, 12);
    LAY.drawTree(ctx, lay, {
      boxOf: function (n) {
        var isOp = n.t !== 'char' && n.t !== 'eps';
        return {
          w: Math.max(44, 10 + String(n.label).length * 9),
          h: 26,
          fill: n.t === 'eps' ? '#f8fafc' : (isOp ? '#eef1fe' : '#ffffff'),
          stroke: isOp ? '#a5b4fc' : C.border2,
          color: isOp ? C.brandDark : C.text,
          size: 11.5,
          text: n.label,
          sub: n.t === 'eps' ? '什么都不读' : '',
          radius: 6
        };
      },
      linkOf: function () { return { color: C.border2, width: 1.2 }; }
    });
    ctx.restore();

    U.text(ctx, '模式 ' + (astPick + 1) + '／' + asts.length + '：' + cur.name + '　' + cur.re +
      '　共 ' + cur.nodeCount + ' 个节点',
      p.W / 2, lay.H + 26, { size: 11, color: C.dim, align: 'center', mono: false });
  }

  /* ---------- NFA ---------- */
  function drawNfa(frame) {
    var nfa = frame.nfa;
    if (!nfa || !nfa.states.length) return;
    var alpha = frame.alpha;
    var g = toGraph(nfa.states, alpha);
    var lay = LAY.graphLayout({ ids: g.ids, edges: g.edges, start: nfa.start, R: 17, colW: 76, rowH: 76 });
    var p = U.prepare(el.canvas, lay.H + 46);
    var ctx = p.ctx;

    var cur = nfa.current || {};
    var acc = {};
    (nfa.accepts || []).forEach(function (a) { acc[a.state] = a.token; });

    LAY.drawGraph(ctx, {
      layout: lay, R: 17,
      labelOf: function (id) { return String(id); },
      subOf: function (id) { return acc[id] ? acc[id].slice(0, 4) : ''; },
      fillOf: function (id) {
        if (id === cur.in || id === cur.out) {
          return { fill: C.brandSoft, stroke: C.brand, color: C.brandDark, ring: C.brand };
        }
        if (acc[id]) return { fill: C.okSoft, stroke: '#6ee7b7', color: '#065f46' };
        if (id === nfa.start) return { fill: '#fff7ed', stroke: C.warn, color: '#92400e' };
        return { fill: '#ffffff', stroke: C.border2, color: C.dim };
      },
      edgeOf: function (e) {
        /* ε 边画成虚线 —— 它不吃字符，是 Thompson 构造的骨架 */
        var isEps = e.label === 'ε';
        var onNew = cur.in !== undefined &&
          ((e.a === cur.in || e.b === cur.out) || (e.a === cur.in && e.b === cur.out));
        return {
          color: onNew ? C.brand : (isEps ? '#c4b5fd' : C.border2),
          width: onNew ? 1.9 : 1.3,
          dash: isEps && !onNew ? [4, 3] : null,
          labelColor: onNew ? C.brandDark : (isEps ? '#7c3aed' : C.dim)
        };
      }
    });

    U.text(ctx, '虚线是 ε 边（不吃字符就能走）。构到第 ' + frame.step + ' / ' + frame.totalSteps +
      ' 步，此刻片段入口 ' + (cur.in === undefined ? '—' : cur.in) +
      ' → 出口 ' + (cur.out === undefined ? '—' : cur.out),
      p.W / 2, lay.H + 22, { size: 11, color: C.dim, align: 'center' });
  }

  /* ---------- DFA（子集构造阶段） ---------- */
  function drawDfa(frame, dfa, hi, tail) {
    if (!dfa || !dfa.states.length) return;
    var alpha = frame.alpha;
    var g = toGraph(dfa.states, alpha);
    var lay = LAY.graphLayout({
      ids: g.ids, edges: g.edges, start: dfa.start, R: 18, colW: 88, rowH: 82
    });
    var p = U.prepare(el.canvas, lay.H + 58);
    var ctx = p.ctx;

    var acc = acceptMap(dfa.states);
    var hotSet = {};
    if (hi && hi.set) hi.set.forEach(function (s) { hotSet[s] = 1; });
    var hotState = hi ? hi.dfaState : undefined;
    var doneSet = {};
    if (dfa.processed !== undefined && dfa.processed >= 0) doneSet[dfa.processed] = 1;

    LAY.drawGraph(ctx, {
      layout: lay, R: 18,
      labelOf: function (id) { return 'D' + id; },
      subOf: function (id) {
        var st = dfa.states[id];
        if (!st) return '';
        if (st.set) return '{' + st.set.join(',') + '}';
        if (st.members) return '组 ' + st.group + '：{' + st.members.join(',') + '}';
        return '';
      },
      fillOf: function (id) {
        var st = dfa.states[id];
        var sameSet = hotState !== undefined && st && st.set &&
          st.set.length === (hi.set || []).length &&
          st.set.every(function (x) { return hotSet[x]; });
        if (id === hotState || sameSet) {
          return { fill: C.brandSoft, stroke: C.brand, color: C.brandDark, ring: C.brand };
        }
        if (acc[id]) return { fill: C.okSoft, stroke: '#6ee7b7', color: '#065f46', subColor: '#047857' };
        if (id === dfa.start) return { fill: '#fff7ed', stroke: C.warn, color: '#92400e', subColor: '#b45309' };
        return { fill: '#ffffff', stroke: C.border2, color: C.dim };
      },
      edgeOf: function () { return { color: C.border2, width: 1.3, labelColor: C.dim }; }
    });

    var line = '绿色 = 接受状态　橙色 = 初态　蓝框 = 正在处理';
    if (tail) line = tail + '　' + line;
    U.text(ctx, line, p.W / 2, lay.H + 24, { size: 11, color: C.dim, align: 'center' });
  }

  /* ---------- 最小化 ---------- */
  function drawMinimize(frame) {
    var dfa = frame.dfa;
    if (!dfa) return;
    var alpha = frame.alpha;
    var g = toGraph(dfa.states, alpha);
    var lay = LAY.graphLayout({ ids: g.ids, edges: g.edges, start: dfa.start, R: 18, colW: 88, rowH: 82 });
    var p = U.prepare(el.canvas, lay.H + 62);
    var ctx = p.ctx;

    var part = frame.partition || [];
    var groupOf = {};
    part.forEach(function (grp, gi) {
      grp.forEach(function (id) { groupOf[id] = gi; });
    });
    var split = frame.split;
    var splitSet = {};
    if (split) {
      (split.from || []).forEach(function (id) { splitSet[id] = 'from'; });
      (split.to || []).forEach(function (id) { splitSet[id] = 'to'; });
    }
    var PAL = ['#eef1fe', '#d1fae5', '#fef3c7', '#fce7f3', '#e0f2fe', '#ede9fe', '#ccfbf1'];
    var PAL2 = ['#a5b4fc', '#6ee7b7', '#fde68a', '#f9a8d4', '#7dd3fc', '#c4b5fd', '#5eead4'];

    LAY.drawGraph(ctx, {
      layout: lay, R: 18,
      labelOf: function (id) { return 'D' + id; },
      subOf: function (id) { return '组 ' + (groupOf[id] === undefined ? '?' : groupOf[id]); },
      fillOf: function (id) {
        var gi = groupOf[id];
        if (gi === undefined) return { fill: '#fff', stroke: C.border2, color: C.dim };
        if (splitSet[id] === 'from') return { fill: '#eef1fe', stroke: C.brand, color: C.brandDark, ring: C.brand };
        if (splitSet[id] === 'to') return { fill: '#fef3c7', stroke: C.warn, color: '#92400e', ring: C.warn };
        return { fill: PAL[gi % PAL.length], stroke: PAL2[gi % PAL2.length], color: C.textDim };
      },
      edgeOf: function () { return { color: C.border2, width: 1.2, labelColor: C.dim }; }
    });

    U.text(ctx, '第 ' + frame.round + ' 轮划分：' + part.length + ' 个组' +
      (split ? '　本轮拆开了 ' + split.from.length + ' 个状态' : ''),
      p.W / 2, lay.H + 24, { size: 11, color: C.dim, align: 'center' });
  }

  /* ---------- 扫描 ---------- */
  function drawScan(frame) {
    var dfa = frame.minDfa;
    if (!dfa) return;
    var sc = frame.scan;
    var alpha = frame.alpha;
    var g = toGraph(dfa.states, alpha);
    var lay = LAY.graphLayout({ ids: g.ids, edges: g.edges, start: dfa.start, R: 18, colW: 88, rowH: 82 });
    var p = U.prepare(el.canvas, lay.H + 62);
    var ctx = p.ctx;

    var acc = acceptMap(dfa.states);
    var curState = sc.endState;
    if (sc.mode === 'token' && sc.current) curState = sc.current.endState;

    /* 这一个 token 走过的路径：从起点按字符一个个走，把用到的边记下来 */
    var onPath = {};
    if (sc.mode === 'token' && sc.current) {
      var st = dfa.start;
      for (var i = sc.current.from; i < sc.current.to; i++) {
        var sym = sc.chars[i] ? sc.chars[i].sym : -1;
        if (sym < 0) break;
        var nx = -1;
        (dfa.states[st].edges || []).forEach(function (e) {
          if (e.sym === alpha[sym].id && nx < 0) nx = e.to;
        });
        if (nx < 0) break;
        onPath[st + '>' + nx] = 1;
        st = nx;
      }
    }

    LAY.drawGraph(ctx, {
      layout: lay, R: 18,
      labelOf: function (id) { return 'D' + id; },
      subOf: function (id) { return acc[id] ? acc[id][0].token.slice(0, 4) : ''; },
      fillOf: function (id) {
        if (id === curState) return { fill: C.brand, stroke: C.brandDark, color: '#fff', ring: C.brandSoft, ringWidth: 4 };
        if (acc[id]) return { fill: C.okSoft, stroke: '#6ee7b7', color: '#065f46' };
        if (id === dfa.start) return { fill: '#fff7ed', stroke: C.warn, color: '#92400e' };
        return { fill: '#ffffff', stroke: C.border2, color: C.dim };
      },
      edgeOf: function (e) {
        var on = onPath[e.a + '>' + e.b];
        return { color: on ? C.brand : C.border2, width: on ? 2.2 : 1.2,
                 labelColor: on ? C.brandDark : C.dim };
      }
    });

    U.text(ctx, '当前停在状态 ' + (curState === undefined ? '—' : curState) +
      '　已读 ' + sc.cursor + ' / ' + sc.chars.length + ' 个字符',
      p.W / 2, lay.H + 24, { size: 11, color: C.dim, align: 'center' });
  }

  /* ---------- 校验：两张机器并排 ---------- */
  function drawVerify(frame) {
    var a = frame.dfa, b = frame.minDfa;
    var p = U.prepare(el.canvas, 132);
    var ctx = p.ctx;
    var rows = [
      ['子集构造得到的 DFA', a ? a.states.length : '—'],
      ['划分法最小化之后', b ? b.states.length : '—'],
      ['少掉的状态', (a && b) ? (a.states.length - b.states.length) : '—']
    ];
    var y = 26;
    U.text(ctx, '最小化前后状态数对照', 14, y, { size: 12, weight: '700', color: C.text });
    y += 24;
    rows.forEach(function (r) {
      U.text(ctx, r[0], 20, y, { size: 12, color: C.dim });
      U.text(ctx, String(r[1]), p.W - 20, y, { size: 13, mono: true, weight: '700', align: 'right', color: C.brandDark });
      U.line(ctx, 14, y + 13, p.W - 14, y + 13, C.border, 1);
      y += 30;
    });
    U.text(ctx, '少掉的状态不是「删掉」的，是「并掉」的 —— 语言一个字都没变',
      p.W / 2, y + 6, { size: 11, color: C.mute, align: 'center' });
  }

  /* ======================================================================
   * HTML 面板
   * ==================================================================== */
  function renderAlpha(frame) {
    var alpha = frame.alpha || [];
    el.alphaBox.innerHTML = alpha.map(function (a) {
      var spec = a.spec || a.chars || '';
      return '<div class="kv-line"><span class="k">' + esc(a.label) +
        '</span><span class="v">' + esc(spec.length > 26 ? spec.slice(0, 26) + '…' : spec) +
        '</span></div>';
    }).join('') || '<div class="empty-note">—</div>';
  }

  function renderPatterns(frame) {
    patHot = -1;
    if (frame.phase === 'nfa') {
      var m = /模式「(.+?)」/.exec(frame.title);
      if (m) {
        (frame.patterns || []).forEach(function (p, i) { if (p.name === m[1]) patHot = i; });
      }
    }
    var pats = frame.patterns || [];
    el.patHint.textContent = pats.length + ' 个模式';
    el.patterns.innerHTML = pats.map(function (p, i) {
      var cls = 'pat-row' + (i === astPick ? ' hot' : '');
      return '<div class="' + cls + '" data-i="' + i + '" style="cursor:pointer">' +
        '<span class="pat-name">' + esc(p.name) + (patHot === i ? '　▶ 正在构造' : '') + '</span>' +
        '<span class="pat-re">' + esc(p.re) + '</span>' +
        '<span class="pat-prio">' + (p.prio === undefined ? '' : '优先级 ' + p.prio) + '</span></div>';
    }).join('') || '<div class="empty-note">—</div>';
  }

  function renderChars(frame) {
    var sc = frame.scan;
    if (!sc || !sc.chars) { el.chars.innerHTML = ''; return; }
    var errAt = {};
    (sc.errors || []).forEach(function (e) { errAt[e.at] = 1; });
    var cur = sc.cursor;
    var from = 0, to = sc.chars.length;
    if (sc.mode === 'token' && sc.current) { from = sc.current.from; to = sc.current.to; }

    el.chars.innerHTML = sc.chars.map(function (c, i) {
      var cls = 'char-cell';
      if (errAt[i]) cls += ' bad';
      else if (sc.mode === 'token' && i >= from && i < to) cls += ' cur';
      else if (i < cur) cls += ' done';
      return '<span class="' + cls + '">' + esc(chLabel(c.ch)) + '</span>';
    }).join('') +
      '<span class="char-cell blank">' + (sc.done ? '读完' : '第 ' + cur + ' 个字符') + '</span>';
  }

  function renderTokens(frame) {
    var sc = frame.scan;
    var html = '';
    if (sc && sc.mode === 'token') {
      var toks = sc.tokens || [];
      html = toks.length
        ? '<div class="tok-strip" style="padding:6px 0 0">' + toks.map(function (t, i) {
            var cls = 'tok';
            if (sc.current && t.from === sc.current.from) cls += ' cur';
            var kind = /关键字/.test(t.type) ? ' kw'
              : /标识符/.test(t.type) ? ' id'
              : /数字/.test(t.type) ? ' num'
              : /空白/.test(t.type) ? ' blank' : ' op';
            return '<span class="' + cls + kind + '">' + esc(chLabel(t.text).trim() || chLabel(t.text)) +
              '<span class="tk">' + esc(t.type) + '</span></span>';
          }).join('') + '</div>'
        : '<div class="empty-note">还没有切出 token</div>';
      if ((sc.errors || []).length) {
        html += '<div class="note-line" style="color:#991b1b;background:#fef2f2;border-left-color:#fca5a5">' +
          sc.errors.map(function (e) {
            return '第 ' + e.at + ' 个字符 ' + esc(JSON.stringify(e.ch)) + '：' + esc(e.msg);
          }).join('<br>') + '</div>';
      }
      el.tokens.innerHTML = html;
      return;
    }
    if (sc && sc.mode === 'whole') {
      var st = sc.steps || [];
      html = '<div class="kv-list" style="padding:0">' +
        '<div class="kv-line"><span class="k">判定</span><span class="v">' +
        (sc.done ? (frame.badge === '接受' ? '接受' : '拒绝') : '进行中') + '</span></div>' +
        '<div class="kv-line"><span class="k">终点状态</span><span class="v">' + (sc.endState === undefined ? '—' : sc.endState) + '</span></div>' +
        '<div class="kv-line"><span class="k">走的步</span><span class="v">' + st.length + ' 步</span></div>' +
        '</div>';
      if (frame.acceptTable) {
        html += '<table class="tbl run-tbl" style="margin-top:8px"><thead><tr>' +
          '<th>串</th><th>判定</th><th>终点</th></tr></thead><tbody>' +
          frame.acceptTable.map(function (r) {
            return '<tr><td>' + esc(JSON.stringify(r.w)) + '</td>' +
              '<td class="' + (r.ok ? 'ok' : 'bad') + '">' + (r.ok ? '接受' : '拒绝') + '</td>' +
              '<td class="dim">' + r.endState + '</td></tr>';
          }).join('') + '</tbody></table>';
      }
      el.tokens.innerHTML = html;
      return;
    }
    if (frame.verify) {
      el.tokens.innerHTML = '<div class="kv-list" style="padding:0">' +
        '<div class="kv-line"><span class="k">枚举串数</span><span class="v">' + frame.verify.tested + '</span></div>' +
        '<div class="kv-line"><span class="k">最长长度</span><span class="v">' + frame.verify.maxLen + '</span></div>' +
        '<div class="kv-line"><span class="k">判定不一致</span><span class="v" style="color:' +
        (frame.verify.bad.length ? C.danger : C.ok) + '">' + frame.verify.bad.length + '</span></div>' +
        '<div class="kv-line"><span class="k">仍等价的状态对</span><span class="v" style="color:' +
        (frame.verify.pairs.length ? C.danger : C.ok) + '">' + frame.verify.pairs.length + '</span></div>' +
        '</div><div class="note-line" style="margin-top:8px">' +
        '这一栏是独立判据：把所有短串枚举一遍，拿两台机器各跑一次，判定必须处处相同。</div>';
      return;
    }
    el.tokens.innerHTML = '<div class="empty-note">这一步还没有字符层面的动作</div>';
  }

  function renderLegend(frame) {
    var items = [];
    if (frame.phase === 'regex') {
      items = [['#eef1fe', '运算符节点'], ['#ffffff', '字符节点'], ['#f8fafc', 'ε（空串）']];
    } else if (frame.phase === 'nfa') {
      items = [['#eef1fe', '当前片段入口/出口'], ['#d1fae5', '接受状态'], ['#c4b5fd', 'ε 边（虚线）']];
    } else if (frame.phase === 'minimize') {
      items = [['#eef1fe', '被拆出去的一组'], ['#fef3c7', '拆出来的新组']];
    } else {
      items = [['#eef1fe', '正在处理'], ['#d1fae5', '接受状态'], ['#fff7ed', '初态'], ['#4f6ef7', '当前状态']];
    }
    el.legend.innerHTML = items.map(function (it) {
      return '<span class="item"><span class="sw" style="background:' + it[0] +
        ';border:1px solid ' + C.border2 + '"></span>' + esc(it[1]) + '</span>';
    }).join('');
  }

  function renderStats(frame) {
    var r = out.result;
    var vals = [
      ['模式数', r.patterns === undefined ? (frame.patterns || []).length : r.patterns],
      ['字母表', r.alphaSize === undefined ? (frame.alpha || []).length : r.alphaSize],
      ['NFA 状态', frame.nfa ? frame.nfa.states.length : (r.nfaStates || '—')],
      ['DFA 状态', frame.dfa ? frame.dfa.states.length : (r.dfaStates || '—')],
      ['最小 DFA', frame.minDfa ? frame.minDfa.states.length : (r.minStates || '—')],
      ['划分轮数', r.roundCount === undefined ? '—' : r.roundCount],
      ['Token', r.kind === 'lexer' ? ((frame.tokens || []).length || r.tokens || 0) : '—'],
      ['词法错误', frame.scan ? (frame.scan.errors || []).length : '—']
    ];
    el.stats.innerHTML = vals.map(function (v) {
      return '<div class="stat"><div class="k">' + v[0] + '</div><div class="v small">' + v[1] + '</div></div>';
    }).join('');
  }

  function renderInv(frame) {
    var rows = frame.inv || [];
    var pass = 0, skip = 0, bad = [];
    rows.forEach(function (r) {
      if (r.skip) { skip += 1; return; }
      if (r.ok) pass += 1; else bad.push(r);
    });
    var head = bad.length
      ? '<div class="inv-head bad">✘ 这一帧有 ' + bad.length + ' 条不成立</div>'
      : '<div class="inv-head ok">✔ 这一帧全部成立（' + pass + ' 条通过，' + skip + ' 条此刻不适用）</div>';
    var tbl = '<table class="tbl inv-tbl"><tbody>' + rows.map(function (r) {
      var cls = r.skip ? 'skip' : (r.ok ? '' : 'bad');
      var mark = r.skip ? '— 跳过' : (r.ok ? '✔' : '✘');
      return '<tr class="' + cls + '"><td>' + mark + '</td>' +
        '<td style="font-weight:600">' + esc(r.name) + '</td>' +
        '<td style="color:var(--text-mute)">' + md(r.msg) + '</td></tr>';
    }).join('') + '</tbody></table>' +
      '<div class="note-line" style="margin-top:9px">「跳过」和「通过」是分开计数的 —— ' +
      '跳过表示这一条在<em>此刻</em>还不适用（比如 DFA 还没建完，问「转移是否确定」没有意义），' +
      '它不是通过，也不是失败。</div>';
    el.inv.innerHTML = head + tbl;
  }

  function renderLog() {
    var back = [];
    for (var i = player.idx; i >= 0 && back.length < 16; i--) {
      var f = player.frames[i];
      back.push('<div class="ev-row' + (i === player.idx ? ' cur' : '') + '">' +
        '<span class="ev-t">' + String(f.i + 1).padStart(2, '0') + '</span>' +
        '<span class="ev-c"><b>' + esc(f.phase) + '</b>　' + md(f.title) + '</span></div>');
    }
    el.log.innerHTML = back.join('');
  }

  var PHASE_COLOR = {
    regex: C.purple, nfa: C.cyan, subset: C.brand,
    minimize: C.teal, scan: C.warn, verify: C.ok
  };

  function render(frame, idx, total) {
    if (!frame) return;
    draw(frame);
    renderAlpha(frame);
    renderPatterns(frame);
    renderChars(frame);
    renderTokens(frame);
    renderLegend(frame);
    renderStats(frame);
    renderInv(frame);
    renderLog();

    var col = PHASE_COLOR[frame.phase] || C.brand;
    el.phase.innerHTML = '<span class="ph-dot" style="background:' + col + '"></span>' +
      '<span><b>' + md(frame.title) + '</b><br>' +
      '<span style="color:var(--text-mute)">第 ' + frame.phase + ' 阶段</span></span>';
    el.badge.textContent = frame.badge || '';
    el.badge.className = 'badge ' +
      (frame.phase === 'verify' ? 'green' : (frame.phase === 'scan' ? 'orange' : 'blue'));
    el.note.innerHTML = md(frame.note || '');
    el.progress.textContent = (idx + 1) + ' / ' + total;

    var prog = {
      regex: '语法树是后面所有步骤的输入',
      nfa: '虚线 ε 边：不吃字符就能走',
      subset: '一个 DFA 状态 = 一组 NFA 状态',
      minimize: '同色 = 被划进同一组',
      scan: '光标停在哪，DFA 就从哪往下走',
      verify: '枚举所有短串，两台机器逐条对账'
    };
    el.progNote.textContent = prog[frame.phase] || '';
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  function rebuild() {
    var opts = {};
    if (el.sample.value !== el.sample.dataset.def) opts.sample = el.sample.value;
    out = LE.run(el.preset.value, opts);
    astPick = 0;
    player.load(out.frames);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    var p = LE.PRESETS[el.preset.value];
    var isLexer = p.kind === 'lexer';
    el.desc.innerHTML = '<strong>' + esc(p.name) + '</strong><br>' + md(p.desc || '') +
      '<br><span style="color:var(--text-mute)">' +
      (isLexer ? '多模式词法器：最长匹配 + 优先级' : '单个正则：整串匹配（接受 / 拒绝）') +
      '</span>';
    el.kindHint.textContent = isLexer ? '这一页是词法器' : '这一页是整串匹配';
    el.sampleLabel.textContent = isLexer ? '待扫描的源码' : '待判定的串';
    el.sample.dataset.def = p.sample || '';
    el.sample.value = p.sample || '';
  }

  function syncButtons() {
    var playing = player.isPlaying();
    el.run.textContent = playing ? '暂停' : (player.atEnd() ? '重播' : '开始');
    el.step.disabled = player.atEnd() && !playing;
  }

  function onShow() {
    if (!el.canvas) return;
    render(player.cur(), player.idx, player.frames.length);
  }

  function init() {
    el = {
      preset: q('lexPreset'), desc: q('lexDesc'), alphaBox: q('lexAlphaBox'),
      kindHint: q('lexKindHint'), sampleLabel: q('lexSampleLabel'),
      sample: q('lexSample'), sampleGo: q('lexSampleGo'), sampleReset: q('lexSampleReset'),
      speed: q('lexSpeedRange'), speedVal: q('lexSpeedVal'),
      run: q('lexRun'), step: q('lexStep'), reset: q('lexReset'),
      stats: q('lexStats'), phase: q('lexPhase'), canvas: q('lexCanvas'),
      legend: q('lexLegend'), progress: q('lexProgress'), progNote: q('lexProgNote'),
      badge: q('lexBadge'), patterns: q('lexPatterns'), patHint: q('lexPatHint'),
      chars: q('lexChars'), tokens: q('lexTokens'),
      inv: q('lexInv'), log: q('lexLog'), note: q('lexNote')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(LE.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + LE.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'reBasic';

    player = new root.CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', function () { rebuild(); });
    el.speed.addEventListener('input', function () {
      el.speedVal.textContent = el.speed.value + '%';
    });

    el.sampleGo.addEventListener('click', function () { rebuild(); });
    el.sample.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') rebuild();
    });
    el.sampleReset.addEventListener('click', function () {
      el.sample.value = el.sample.dataset.def || '';
      rebuild();
    });

    /* 点某条模式 → 正则语法树跟着换 */
    el.patterns.addEventListener('click', function (e) {
      var row = e.target.closest ? e.target.closest('.pat-row') : null;
      if (!row) return;
      astPick = Number(row.dataset.i) || 0;
      renderPatterns(player.cur());
      draw(player.cur());
    });

    el.run.addEventListener('click', function () {
      if (player.atEnd()) player.load(out.frames);
      player.toggle();
    });
    el.step.addEventListener('click', function () { player.stop(); player.step(); });
    el.reset.addEventListener('click', function () {
      player.stop();
      player.load(out.frames);
      render(player.cur(), 0, out.frames.length);
    });

    window.addEventListener('resize', function () { onShow(); });

    rebuild();
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.lex = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

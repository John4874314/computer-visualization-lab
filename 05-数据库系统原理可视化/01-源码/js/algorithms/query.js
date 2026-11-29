/**
 * ============================================================================
 * SQL 执行与优化引擎（数据库系统原理可视化 · 模块二）
 * ============================================================================
 *
 * 一条 SQL 从文本到结果要经过四站：
 *
 *   ① 词法 + 语法分析  →  语法树（AST）
 *   ② 语义检查 + 关系代数化  →  逻辑计划（σ 选择 / π 投影 / ⋈ 连接 / τ 排序）
 *   ③ 启发式优化  →  选择下推、连接顺序重排
 *   ④ 物理计划 + 代价估算  →  每个算子挑实现（全表扫 or 索引扫；嵌套循环 or 哈希连接）
 *
 * 【逻辑计划 vs 物理计划】
 *   逻辑计划说「算什么」（先连再筛），物理计划说「怎么算」（用哪条索引、哪种连接算法）。
 *   同一个逻辑计划可以有几十种物理实现，代价差几个数量级 —— 优化器干的就是这件事。
 *
 * 【② 一定要照 SQL 的字面意思翻译，不要自作聪明】
 *   SQL 的 WHERE 写在最外层，所以「没优化过的关系代数」就应该是：
 *
 *       π( σ(全部条件)( (S × SC) × C ) )      ← 笛卡尔积 + 最后统一过滤
 *
 *   本项目一开始把单表条件直接挂到了各自的表上，结果「选择下推」这一步几乎无事可做，
 *   优化前后的代价只差 2 倍，完全体现不出优化器的价值。
 *   改回「所有条件都堆在最外层」之后，对比立刻变成几万倍 —— 这才是真实情况：
 *   优化器最值钱的一步，就是把条件从最外层拆开、压到最下面去。
 *
 * 【代价模型 —— 全套公式，可手工验算】
 *   统计信息（由确定性生成的数据直接算出来，不是编的）：
 *     N(T)  行数     B(T) 页数（每页 40 行）     NDV(c) 列的不同值数     hist(c) 10 桶等深直方图
 *
 *   选择率：
 *     col = 常量            → 1 / NDV(col)
 *     范围条件（> >= < <=） → 查直方图，桶内按均匀分布插值累加
 *     连接 A.x = B.y        → 1 / max(NDV(A.x), NDV(B.y))
 *
 *   算子代价（单位：页 I/O；CPU 处理每行折算 1/40 页）：
 *     pages(n)        = n.rows / 40                     中间结果物化后占多少页
 *     SeqScan(T)      = B(T)
 *     IndexScan(T, c) = 树高 h + 选择率 × N(T)           二级索引要回表，每行一次 I/O
 *     σ(cond)         = cost(child) + N(child)/40
 *     π(cols)         = cost(child) + N(child)/40
 *     ⋈ NLJ           = cost(L) + cost(R) + N(L) × pages(R)     ← 外表每行把内表重读一遍
 *     ⋈ HJ            = cost(L) + cost(R) + (N(L)+N(R))/40
 *     τ Sort          = cost(child) + N × ⌈log₂N⌉ / 40
 *     h = max(2, ⌈log₁₀₀ N⌉)      100 阶 B+ 树：两层 1 万条，三层 100 万条
 *
 *   注意 NLJ 那一行：**内表只按「物化后的页数」计费，不是按「重算一遍的代价」**。
 *   这是教科书里的标准写法，也符合实际 —— 内表通常缓存在内存里，反复读它便宜，
 *   真正贵的是「外表有多少行，内表就要被扫多少遍」。
 *
 * 【一条反直觉但很重要的结论，本模块会当场演示】
 *   索引不是越用越好。选择率超过大约 10%~20% 时，走二级索引要不停回表，
 *   代价反而高于老老实实顺序全表扫描。优化器选不选索引，是算过账的。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var PAGE_ROWS = 40;

  /* ==================== 1. 数据与统计信息 ==================== */

  function prng(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var DEPTS = ['计算机', '软件', '电子', '机械', '外语', '数学', '物理', '化学'];
  var SURNAME = '张王李赵刘陈杨黄周吴';
  var GIVEN = '伟芳娜敏静秀丽强磊军洋勇艳杰娟涛明';

  function ceilDiv(a, b) { return Math.ceil(a / b); }
  function fmtCost(c) {
    if (c >= 1e8) return (c / 1e8).toFixed(1) + ' 亿';
    if (c >= 1e4) return (c / 1e4).toFixed(1) + ' 万';
    if (c >= 1e3) return (c / 1e3).toFixed(1) + ' K';
    return String(Math.round(c));
  }

  /** 等深直方图：排序后按条数均分成 buckets 个桶 */
  function histogram(values, buckets) {
    var s = values.slice().sort(function (a, b) { return a - b; });
    var n = s.length, out = [];
    for (var b = 0; b < buckets; b++) {
      var i0 = Math.floor(b * n / buckets);
      var i1 = Math.min(n - 1, Math.ceil((b + 1) * n / buckets) - 1);
      out.push({ lo: s[i0], hi: s[i1], count: i1 - i0 + 1 });
    }
    return out;
  }

  /** 数值列在范围条件下的选择率（桶内按均匀分布插值） */
  function rangeSelectivity(hist, op, v) {
    var total = 0, sel = 0;
    hist.forEach(function (b) {
      total += b.count;
      var span = b.hi - b.lo + 1, frac = 0;
      if (op === '>=') frac = v <= b.lo ? 1 : (v > b.hi ? 0 : (b.hi - v + 1) / span);
      else if (op === '>') frac = v < b.lo ? 1 : (v >= b.hi ? 0 : (b.hi - v) / span);
      else if (op === '<=') frac = v >= b.hi ? 1 : (v < b.lo ? 0 : (v - b.lo + 1) / span);
      else if (op === '<') frac = v > b.hi ? 1 : (v <= b.lo ? 0 : (v - b.lo) / span);
      sel += frac * b.count;
    });
    return total ? sel / total : 0;
  }

  /**
   * 造库。固定种子 → 每次跑出来一模一样。
   * 这一点很关键：代价估算、执行结果、断言期望值才能「一次算准、长期有效」。
   *
   * scale = 'normal'（默认，用来演示代价与索引选择）
   *       = 'tiny'  （40 行级别，用来真的把「未优化计划」跑一遍做等价性校验 ——
   *                  否则笛卡尔积 4000 万行，浏览器会当场卡死）
   */
  function buildDB(scale) {
    var tiny = scale === 'tiny';
    var NS = tiny ? 20 : 2000;
    var NC = tiny ? 5 : 200;
    var NSC = tiny ? 30 : 20000;
    var rnd = prng(20260926);

    var student = [];
    for (var i = 1; i <= NS; i++) {
      student.push({
        sid: i,
        name: SURNAME[Math.floor(rnd() * 10)] + GIVEN[Math.floor(rnd() * GIVEN.length)],
        age: 17 + Math.floor(rnd() * 8),
        /* 用 i % 8 而不是随机：让各系人数精确均匀，NDV(dept) 正好 8，文档里能手算 */
        dept: DEPTS[i % DEPTS.length]
      });
    }

    var course = [];
    for (var j = 1; j <= NC; j++) {
      course.push({ cid: j, cname: '课程' + j, credit: 1 + (j % 5) });
    }

    var sc = [];
    for (var k = 1; k <= NSC; k++) {
      sc.push({
        sid: 1 + Math.floor(rnd() * NS),
        cid: 1 + Math.floor(rnd() * NC),
        score: Math.floor(rnd() * 101)
      });
    }

    var tables = {
      student: {
        name: 'student', alias: 's', rows: student, pk: 'sid',
        cols: ['sid', 'name', 'age', 'dept'],
        colType: { sid: 'int', name: 'str', age: 'int', dept: 'str' },
        indexes: [{ name: 'pk_student', col: 'sid', unique: true }],
        title: '学生表'
      },
      course: {
        name: 'course', alias: 'c', rows: course, pk: 'cid',
        cols: ['cid', 'cname', 'credit'],
        colType: { cid: 'int', cname: 'str', credit: 'int' },
        indexes: [{ name: 'pk_course', col: 'cid', unique: true }],
        title: '课程表'
      },
      sc: {
        name: 'sc', alias: 'sc', rows: sc, pk: 'sid,cid',
        cols: ['sid', 'cid', 'score'],
        colType: { sid: 'int', cid: 'int', score: 'int' },
        indexes: [
          { name: 'pk_sc', col: 'sid', unique: false },
          { name: 'idx_sc_cid', col: 'cid', unique: false },
          { name: 'idx_sc_score', col: 'score', unique: false }
        ],
        title: '选课成绩表'
      }
    };

    Object.keys(tables).forEach(function (tn) {
      var t = tables[tn];
      t.N = t.rows.length;
      t.B = ceilDiv(t.N, PAGE_ROWS);
      t.ndv = {};
      t.hist = {};
      t.cols.forEach(function (c) {
        var set = {}, vals = [];
        t.rows.forEach(function (r) {
          set[r[c]] = true;
          if (t.colType[c] === 'int') vals.push(r[c]);
        });
        t.ndv[c] = Object.keys(set).length;
        if (t.colType[c] === 'int') t.hist[c] = histogram(vals, Math.min(10, Math.max(2, vals.length)));
      });
    });

    return { tables: tables, scale: tiny ? 'tiny' : 'normal', rowsTotal: NS + NC + NSC };
  }

  /* ==================== 2. 词法 / 语法分析 ==================== */

  var KEYWORDS = { SELECT: 1, FROM: 1, WHERE: 1, ORDER: 1, BY: 1, AND: 1, ASC: 1, DESC: 1, AS: 1 };

  function tokenize(sql) {
    var out = [], i = 0;
    while (i < sql.length) {
      var ch = sql[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '-' && sql[i + 1] === '-') {
        while (i < sql.length && sql[i] !== '\n') i++;
        continue;
      }
      if (ch === '\'') {
        var s = '', j = i + 1;
        while (j < sql.length && sql[j] !== '\'') { s += sql[j]; j++; }
        out.push({ t: 'str', v: s });
        i = j + 1;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        var num = '';
        while (i < sql.length && /[0-9.]/.test(sql[i])) { num += sql[i]; i++; }
        out.push({ t: 'num', v: Number(num) });
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        var id = '';
        while (i < sql.length && /[A-Za-z0-9_]/.test(sql[i])) { id += sql[i]; i++; }
        var up = id.toUpperCase();
        out.push(KEYWORDS[up] ? { t: 'kw', v: up } : { t: 'id', v: id });
        continue;
      }
      if (ch === '*') { out.push({ t: 'star', v: '*' }); i++; continue; }
      if (ch === ',') { out.push({ t: 'comma', v: ',' }); i++; continue; }
      if (ch === '.') { out.push({ t: 'dot', v: '.' }); i++; continue; }
      if ('=<>!'.indexOf(ch) >= 0) {
        var op = ch;
        if ((ch === '<' || ch === '>') && sql[i + 1] === '=') { op += '='; i++; }
        else if (ch === '<' && sql[i + 1] === '>') { op = '!='; i++; }
        out.push({ t: 'op', v: op });
        i++;
        continue;
      }
      throw new Error('第 ' + i + ' 个字符不认识：' + ch);
    }
    out.push({ t: 'eof', v: '' });
    return out;
  }

  function parse(sql) {
    var tk = tokenize(sql), p = 0;
    function peek() { return tk[p]; }
    function eat(t, v) {
      var x = tk[p];
      if (x.t !== t || (v !== undefined && x.v !== v)) {
        throw new Error('语法错误：期望 ' + (v || t) + '，实际遇到「' + (x.v || '语句结束') + '」');
      }
      p++;
      return x;
    }
    function isKw(v) { return tk[p].t === 'kw' && tk[p].v === v; }
    function readRef() {
      var a = eat('id').v, tab = null, col = a;
      if (peek().t === 'dot') { p++; tab = a; col = eat('id').v; }
      return { table: tab, col: col };
    }

    eat('kw', 'SELECT');
    var select = [];
    do {
      if (peek().t === 'star') { p++; select.push({ star: true }); }
      else select.push(readRef());
    } while (peek().t === 'comma' && (p++, true));
    if (!select.length) throw new Error('SELECT 后面至少要有一列');

    eat('kw', 'FROM');
    var from = [];
    do {
      var tn = eat('id').v, al = tn;
      if (isKw('AS')) { p++; al = eat('id').v; }
      else if (peek().t === 'id') { al = tk[p].v; p++; }
      from.push({ table: tn, alias: al });
    } while (peek().t === 'comma' && (p++, true));

    var where = [];
    if (isKw('WHERE')) {
      p++;
      do {
        var left = readRef();
        var op = eat('op').v;
        var right;
        if (peek().t === 'num') { right = { kind: 'num', value: tk[p].v }; p++; }
        else if (peek().t === 'str') { right = { kind: 'str', value: tk[p].v }; p++; }
        else { var rr = readRef(); right = { kind: 'col', table: rr.table, col: rr.col }; }
        where.push({ left: left, op: op, right: right });
      } while (isKw('AND') && (p++, true));
    }

    var orderBy = null;
    if (isKw('ORDER')) {
      p++; eat('kw', 'BY');
      var kref = readRef();
      var dir = 'ASC';
      if (isKw('DESC')) { dir = 'DESC'; p++; }
      else if (isKw('ASC')) { p++; }
      orderBy = { table: kref.table, col: kref.col, dir: dir };
    }
    if (peek().t !== 'eof') {
      throw new Error('语句尾部有多余内容：「' + peek().v + '」。本演示只支持 SELECT / FROM / WHERE / ORDER BY。');
    }
    return { select: select, from: from, where: where, orderBy: orderBy };
  }

  /* ==================== 3. 语义检查 → 逻辑计划 ==================== */

  var DB = null;

  function resolve(ref, fromList) {
    if (!ref.table) {
      var cand = [];
      fromList.forEach(function (f) {
        if (DB.tables[f.table].cols.indexOf(ref.col) >= 0) {
          cand.push({ table: f.table, alias: f.alias, col: ref.col });
        }
      });
      if (!cand.length) throw new Error('没有任何表有这一列：' + ref.col);
      if (cand.length > 1) throw new Error('列名 ' + ref.col + ' 在多张表里都有，请写成 表名.列名');
      return cand[0];
    }
    var f2 = fromList.filter(function (x) { return x.alias === ref.table || x.table === ref.table; })[0];
    if (!f2) throw new Error('表/别名「' + ref.table + '」不在 FROM 里');
    return { table: f2.table, alias: f2.alias, col: ref.col };
  }

  function aliasesOf(plan) {
    var out = [];
    (function walk(n) {
      if (!n) return;
      if (n.alias) out.push(n.alias);
      if (n.child) walk(n.child);
      if (n.left) walk(n.left);
      if (n.right) walk(n.right);
    })(plan);
    return out;
  }

  function clone(n) { return JSON.parse(JSON.stringify(n)); }

  /**
   * 生成「未优化」的逻辑计划：严格照 SQL 字面顺序翻译。
   * FROM 里先写谁就先连谁，WHERE 里的条件统统堆在最外层。
   */
  function toLogical(ast) {
    var fromList = ast.from;

    var nodes = fromList.map(function (f) {
      var t = DB.tables[f.table];
      if (!t) throw new Error('表不存在：' + f.table);
      return {
        op: 'Scan', table: t.name, alias: f.alias, title: t.title,
        cols: t.cols.slice(), rows: 0, cost: 0, pages: 0
      };
    });

    var plan = nodes[0];
    for (var i = 1; i < nodes.length; i++) {
      plan = {
        op: 'Join', kind: 'NLJ', conds: [], cross: true,
        left: plan, right: nodes[i], rows: 0, cost: 0, pages: 0, title: '连接'
      };
    }

    /* 所有 WHERE 条件挂最外层 —— 这就是「没优化」的样子 */
    var conds = ast.where.map(function (c) {
      var L = resolve(c.left, fromList);
      var right;
      if (c.right.kind === 'col') {
        var R = resolve(c.right, fromList);
        if (R.alias === L.alias) {
          throw new Error('本演示不支持同一张表内部两列互比：' + condTextRaw(c));
        }
        right = { kind: 'col', alias: R.alias, table: R.table, col: R.col };
      } else {
        right = { kind: c.right.kind, value: c.right.value };
      }
      return { ref: L, op: c.op, right: right };
    });
    if (conds.length) {
      plan = { op: 'Select', conds: conds, child: plan, rows: 0, cost: 0, pages: 0, title: '选择' };
    }

    /* 投影 */
    var projCols = [];
    ast.select.forEach(function (s) {
      if (s.star) {
        fromList.forEach(function (f) {
          DB.tables[f.table].cols.forEach(function (c) { projCols.push({ alias: f.alias, col: c }); });
        });
      } else {
        projCols.push(resolve(s, fromList));
      }
    });
    plan = { op: 'Project', cols: projCols, child: plan, rows: 0, cost: 0, pages: 0, title: '投影' };

    if (ast.orderBy) {
      var k = resolve(ast.orderBy, fromList);
      plan = { op: 'Sort', keys: [{ ref: k, dir: ast.orderBy.dir }], child: plan, rows: 0, cost: 0, pages: 0, title: '排序' };
    }
    return plan;
  }

  /* ==================== 4. 代价估算 ==================== */

  function indexHeight(N) { return Math.max(2, Math.ceil(Math.log(N) / Math.log(100))); }

  function selOfCond(c) {
    var t = DB.tables[c.ref.table], col = c.ref.col, op = c.op;
    if (op === '=') return 1 / Math.max(1, t.ndv[col]);
    if (op === '!=' || op === '<>') return 1 - 1 / Math.max(1, t.ndv[col]);
    if (t.hist[col] && /^[<>]=?$/.test(op)) return rangeSelectivity(t.hist[col], op, c.right.value);
    return 1 / 3;      /* 教科书默认值：范围条件估不准时按 1/3 */
  }

  function joinSelectivity(c) {
    var a = DB.tables[c.ref.table], b = DB.tables[c.right.table];
    return 1 / Math.max(a.ndv[c.ref.col] || 1, b.ndv[c.right.col] || 1);
  }

  function findUsableIndex(t, cond) {
    return t.indexes.filter(function (ix) { return ix.col === cond.ref.col; })[0] || null;
  }

  function estimate(plan, opts) {
    opts = opts || {};
    if (!plan) return plan;

    if (plan.op === 'Scan') {
      var t = DB.tables[plan.table];
      var conds = plan.pushed || [];
      var allSel = conds.reduce(function (a, c) { return a * selOfCond(c); }, 1);

      /* 候选一：全表扫描。小表、或选择率一大，它反而赢。 */
      var best = {
        method: 'SeqScan', indexName: null, cost: t.B, rows: allSel * t.N,
        why: '全表扫描 ' + t.B + ' 页' + (conds.length ? '，边扫边过滤（总选择率 ' + (allSel * 100).toFixed(2) + '%）' : '（无条件）')
      };

      /* 候选二：逐条件看有没有能用的索引，分别算账 */
      conds.forEach(function (c) {
        var ix = opts.useIndex ? findUsableIndex(t, c) : null;
        if (!ix) return;
        var sel = selOfCond(c), h = indexHeight(t.N), cost = h + sel * t.N;
        if (cost < best.cost) {
          best = {
            method: 'IndexScan', indexName: ix.name, cost: cost, rows: allSel * t.N,
            why: '走 ' + ix.name + '：索引树高 ' + h + ' 页 + 回表约 ' + Math.round(sel * t.N) +
              ' 行（选择率 ' + (sel * 100).toFixed(2) + '%）＝ ' + cost.toFixed(1) +
              ' 页，比全表扫 ' + t.B + ' 页便宜'
          };
        }
      });

      /* 有索引却没用 —— 把账算给用户看，这是本模块最想讲的一个反直觉点 */
      if (best.method === 'SeqScan' && conds.length && opts.useIndex) {
        var ix2 = findUsableIndex(t, conds[0]);
        if (ix2) {
          var s2 = selOfCond(conds[0]), h2 = indexHeight(t.N);
          best.why += '；**明明有索引 ' + ix2.name + ' 却用不上** —— 走它要回表约 ' +
            Math.round(s2 * t.N) + ' 行，加上树高共 ' + (h2 + s2 * t.N).toFixed(1) +
            ' 页，反而比顺序扫 ' + t.B + ' 页更贵。选择率一大，索引就不划算了。';
        }
      }
      plan.method = best.method;
      plan.indexName = best.indexName;
      plan.cost = best.cost;
      plan.rows = best.rows;
      plan.why = best.why;
      plan.pages = plan.rows / PAGE_ROWS;
      return plan;
    }

    if (plan.op === 'Select') {
      estimate(plan.child, opts);
      var s = plan.conds.reduce(function (a, c) { return a * selOfCond(c); }, 1);
      plan.cost = plan.child.cost + plan.child.rows / PAGE_ROWS;
      plan.rows = plan.child.rows * s;
      plan.pages = plan.rows / PAGE_ROWS;
      plan.why = '对 ' + Math.round(plan.child.rows) + ' 行逐个判断 ' + plan.conds.length +
        ' 个条件，总选择率 ' + (s * 100).toFixed(4) + '%';
      return plan;
    }

    if (plan.op === 'Project') {
      estimate(plan.child, opts);
      plan.cost = plan.child.cost + plan.child.rows / PAGE_ROWS;
      plan.rows = plan.child.rows;
      plan.pages = plan.rows / PAGE_ROWS;
      plan.why = '只保留 ' + plan.cols.length + ' 列';
      return plan;
    }

    if (plan.op === 'Sort') {
      estimate(plan.child, opts);
      var n = plan.child.rows;
      var cmp = n * Math.ceil(Math.log(Math.max(2, n)) / Math.log(2));
      plan.cost = plan.child.cost + cmp / PAGE_ROWS;
      plan.rows = n;
      plan.pages = plan.rows / PAGE_ROWS;
      plan.why = n > 1
        ? Math.round(n) + ' 行排序，约 ' + fmtCost(cmp) + ' 次比较'
        : '只有 1 行，不用排';
      return plan;
    }

    if (plan.op === 'Join') {
      estimate(plan.left, opts);
      estimate(plan.right, opts);
      var L = plan.left, R = plan.right;
      var js = plan.conds.length
        ? plan.conds.reduce(function (a, c) { return a * joinSelectivity(c); }, 1)
        : 1;
      plan.rows = L.rows * R.rows * js;
      plan.pages = plan.rows / PAGE_ROWS;
      if (plan.kind === 'HJ') {
        plan.cost = L.cost + R.cost + (L.rows + R.rows) / PAGE_ROWS;
        plan.why = '拿 ' + Math.round(L.rows) + ' 行建哈希表，再让 ' + Math.round(R.rows) +
          ' 行去探测 —— 每行只处理一次';
      } else {
        plan.cost = L.cost + R.cost + L.rows * R.pages;
        plan.why = '外表 ' + Math.round(L.rows) + ' 行，每读一行都要把内表（' +
          R.pages.toFixed(1) + ' 页）重扫一遍';
      }
      if (plan.cross) plan.why += '；**没有连接条件，这是笛卡尔积**';
      return plan;
    }
    return plan;
  }

  /* ==================== 5. 优化一：选择下推 ==================== */

  /**
   * 把最外层 σ 里的条件拆开：
   *   · 只涉及一张表的  → 压到那张表的 Scan 上（最值钱的一步）
   *   · 涉及两张表的    → 挂成那个 Join 的连接条件（顺便把笛卡尔积变成真正的连接）
   */
  function pushdown(root, trace) {
    var wrappers = [], n = root;
    while (n.op === 'Project' || n.op === 'Sort') { wrappers.push(n); n = n.child; }
    if (n.op !== 'Select') return { plan: root, changed: 0, single: 0, join: 0 };

    var conds = [];
    while (n.op === 'Select') { conds = conds.concat(n.conds); n = n.child; }
    var core = n;

    var singles = conds.filter(function (c) { return c.right.kind !== 'col'; });
    var joinConds = conds.filter(function (c) { return c.right.kind === 'col'; });

    /* 单表条件 → 压到 Scan */
    (function push(x) {
      if (!x) return;
      if (x.op === 'Scan') {
        singles.forEach(function (c) {
          if (c.ref.alias !== x.alias) return;
          x.pushed = (x.pushed || []).concat([c]);
          if (trace) {
            trace('push', '选择下推：' + condText(c) + ' 压到 ' + x.alias,
              '这个条件只用得到 ' + x.alias + ' 一张表，没有理由等到连接之后才判断。' +
              '压到表上之后，参与连接的行数当场变少 —— 而连接的开销是「元组数之积」，' +
              '所以这一步经常能把总代价降几个数量级。');
          }
        });
        return;
      }
      push(x.left);
      push(x.right);
    })(core);

    /* 连接条件 → 挂到「第一次把这两个表分到左右两侧」的那个 Join 上 */
    (function assign(x) {
      if (!x || x.op !== 'Join') return;
      var la = aliasesOf(x.left), ra = aliasesOf(x.right);
      x.conds = joinConds.filter(function (c) {
        var a = c.ref.alias, b = c.right.alias;
        return (la.indexOf(a) >= 0 && ra.indexOf(b) >= 0) || (la.indexOf(b) >= 0 && ra.indexOf(a) >= 0);
      });
      x.cross = x.conds.length === 0;
      assign(x.left);
      assign(x.right);
    })(core);

    var out = core;
    for (var i = wrappers.length - 1; i >= 0; i--) { wrappers[i].child = out; out = wrappers[i]; }
    return { plan: out, changed: singles.length + joinConds.length, single: singles.length, join: joinConds.length };
  }

  /* ==================== 6. 优化二：连接顺序 ==================== */

  /**
   * 连接顺序重排。表不超过 5 张时**直接穷举所有排列**（3 张表 6 种、4 张表 24 种，
   * 每次只算一遍代价，毫秒级），超过就退回贪心。
   *
   * 一开始写的是纯贪心（每步选「连上之后最便宜」的），结果在
   * 「student ⋈ sc ⋈ course」上选了 course 打头 —— course 单独扫描最便宜（5 页），
   * 但它没有过滤条件，连出来的中间结果反而更大，最后总代价比最优顺序高 50%。
   * 教训：**贪心只看眼前一步，看不到「中间结果大小」这笔长账**；
   * 表少的时候，直接穷举反而又快又准。
   */
  function reorderJoins(root, trace) {
    /* 先剥掉外面的 π / τ，只对「连接树」动手，最后再原样包回去。
       这一步漏掉过一次：一开始直接拿整棵计划树去 flatten，最外层是 Project，
       既不是 Join 也不是 Scan，于是只收集到 1 个「基表」，
       bases.length < 3 直接返回「无需重排」—— 优化器看起来没报错，但它什么也没干。 */
    var wrappers = [], n = root;
    while (n.op === 'Project' || n.op === 'Sort') { wrappers.push(n); n = n.child; }
    var core = n;

    var bases = [], joins = [];
    (function flatten(x) {
      if (!x) return;
      if (x.op === 'Join') { flatten(x.left); flatten(x.right); joins.push(x); }
      else if (x.op === 'Scan') bases.push(x);
      else if (x.child) flatten(x.child);
    })(core);

    if (bases.length < 3) return { plan: root, changed: false, tried: [] };

    function rewrap(inner) {
      var out = inner;
      for (var i = wrappers.length - 1; i >= 0; i--) {
        var w = clone(wrappers[i]);
        w.child = out;
        out = w;
      }
      return out;
    }

    var allConds = [];
    joins.forEach(function (j) { allConds = allConds.concat(j.conds); });

    var before = clone(core);
    estimate(before, { useIndex: true });

    function build(order) {
      var cur = order[0];
      for (var i = 1; i < order.length; i++) {
        var jn = {
          op: 'Join', kind: 'NLJ', conds: [], cross: true,
          left: cur, right: order[i], rows: 0, cost: 0, pages: 0, title: '连接'
        };
        var la = aliasesOf(jn.left), ra = aliasesOf(jn.right);
        jn.conds = allConds.filter(function (c) {
          var a = c.ref.alias, b = c.right.alias;
          return (la.indexOf(a) >= 0 && ra.indexOf(b) >= 0) || (la.indexOf(b) >= 0 && ra.indexOf(a) >= 0);
        });
        jn.cross = jn.conds.length === 0;
        cur = jn;
      }
      estimate(cur, { useIndex: true });
      return cur;
    }

    var tried = [], best = before, bestCost = before.cost;
    if (bases.length <= 5) {
      permutations(bases.map(function (b, i) { return i; })).forEach(function (ord) {
        var order = ord.map(function (i) { return clone(bases[i]); });
        var t = build(order);
        tried.push({ order: orderOf(t), cost: t.cost, rows: t.rows, cross: t.cross });
        if (t.cost < bestCost) { bestCost = t.cost; best = t; }
      });
    } else {
      /* 贪心兜底：优先连接「有连接条件」的表，再比代价 */
      var remaining = bases.map(clone), cur = null;
      while (remaining.length) {
        var pick = null, pickProbe = null, pickScore = Infinity;
        remaining.forEach(function (b) {
          var probe = cur === null ? clone(b) : {
            op: 'Join', kind: 'NLJ', conds: [], cross: true,
            left: cur, right: clone(b), rows: 0, cost: 0, pages: 0
          };
          if (cur !== null) {
            var la = aliasesOf(cur);
            probe.conds = allConds.filter(function (c) {
              var a = c.ref.alias, b2 = c.right.alias;
              var inLeft = la.indexOf(a) >= 0, inLeft2 = la.indexOf(b2) >= 0;
              return inLeft !== inLeft2;
            });
            probe.cross = probe.conds.length === 0;
          }
          estimate(probe, { useIndex: true });
          var score = (cur !== null && !probe.conds.length ? 1e15 : 0) + probe.cost;
          if (score < pickScore) { pickScore = score; pick = b; pickProbe = probe; }
        });
        cur = pickProbe;
        remaining.splice(remaining.indexOf(pick), 1);
      }
      estimate(cur, { useIndex: true });
      tried.push({ order: orderOf(cur), cost: cur.cost, rows: cur.rows });
      if (cur.cost < bestCost) { bestCost = cur.cost; best = cur; }
    }

    if (best === before) return { plan: root, changed: false, tried: tried };

    if (trace) {
      trace('reorder', '连接顺序重排',
        'FROM 里写的顺序是 ' + bases.map(function (b) { return b.alias; }).join(' → ') +
        '，代价 ' + fmtCost(before.cost) + ' 页。把 ' + tried.length +
        ' 种可能顺序都算了一遍之后，选中的是 ' + orderOf(best) + '，代价 ' + fmtCost(best.cost) + ' 页。' +
        '原则是：**让中间结果尽量小** —— 连接的开销是元组数之积，' +
        '先连的那一对越小，后面每一步的输入就越小。',
        { beforePlan: flattenPlan(before), afterPlan: flattenPlan(best),
          beforeCost: before.cost, afterCost: best.cost, tried: tried.slice(0, 8) });
    }

    return { plan: rewrap(best), changed: true, tried: tried };
  }

  function permutations(arr) {
    if (arr.length <= 1) return [arr];
    var out = [];
    arr.forEach(function (x, i) {
      var rest = arr.slice(0, i).concat(arr.slice(i + 1));
      permutations(rest).forEach(function (p) { out.push([x].concat(p)); });
    });
    return out;
  }

  function orderOf(n) {
    var out = [];
    (function walk(x) {
      if (!x) return;
      if (x.op === 'Join') { walk(x.left); walk(x.right); }
      else if (x.alias) out.push(x.alias);
      else if (x.child) walk(x.child);
    })(n);
    return out.join(' → ');
  }

  /* ==================== 7. 物理计划：连接算法 ==================== */

  function chooseJoinKinds(plan, trace) {
    var changes = [];
    (function walk(n) {
      if (!n) return;
      if (n.child) walk(n.child);
      if (n.left) walk(n.left);
      if (n.right) walk(n.right);
      if (n.op !== 'Join') return;
      if (!n.conds.length) { n.kind = 'NLJ'; estimate(n, { useIndex: true }); return; }

      var nlj = clone(n); nlj.kind = 'NLJ'; estimate(nlj, { useIndex: true });
      var hj = clone(n); hj.kind = 'HJ'; estimate(hj, { useIndex: true });
      if (hj.cost < nlj.cost) {
        n.kind = 'HJ';
        changes.push({ nlj: nlj.cost, hj: hj.cost, rows: n.rows });
      } else {
        n.kind = 'NLJ';
      }
      estimate(n, { useIndex: true });
    })(plan);

    if (changes.length && trace) {
      trace('phys', '连接算法换成哈希连接',
        '嵌套循环是「外表每读一行，就把内表重扫一遍」，代价 = 外表行数 × 内表页数；' +
        '哈希连接是「内表扫一遍建哈希表，外表扫一遍探测」，代价只和两张表的总规模有关。' +
        '两张表都不小的时候，后者便宜得多。本次有 ' + changes.length +
        ' 个连接因此换掉，其中一个从 ' + fmtCost(changes[0].nlj) + ' 页降到 ' +
        fmtCost(changes[0].hj) + ' 页。');
    }
    return plan;
  }

  /* ==================== 8. 执行 ==================== */

  function execPlan(plan, onOp) {
    var out;
    if (plan.op === 'Scan') {
      var t = DB.tables[plan.table];
      out = t.rows.map(function (r) { return tagRow(r, plan.alias); });
      (plan.pushed || []).forEach(function (c) {
        out = out.filter(function (r) { return testCond(r, c); });
      });
    } else if (plan.op === 'Select') {
      out = execPlan(plan.child, onOp);
      plan.conds.forEach(function (c) {
        out = out.filter(function (r) { return testCond(r, c); });
      });
    } else if (plan.op === 'Project') {
      out = execPlan(plan.child, onOp);
      out = out.map(function (r) {
        var o = {};
        plan.cols.forEach(function (c) { o[c.alias + '.' + c.col] = r[c.alias + '.' + c.col]; });
        return o;
      });
    } else if (plan.op === 'Sort') {
      out = execPlan(plan.child, onOp);
      out = out.slice().sort(function (a, b) {
        for (var i = 0; i < plan.keys.length; i++) {
          var k = plan.keys[i];
          var va = a[k.ref.alias + '.' + k.ref.col], vb = b[k.ref.alias + '.' + k.ref.col];
          var d = va < vb ? -1 : (va > vb ? 1 : 0);
          if (d) return k.dir === 'DESC' ? -d : d;
        }
        return 0;
      });
    } else if (plan.op === 'Join') {
      var L = execPlan(plan.left, onOp);
      var R = execPlan(plan.right, onOp);
      out = [];
      if (plan.kind === 'HJ' && plan.conds.length) {
        /* 手写一遍哈希连接：内侧（L）建哈希表，外侧（R）探测。
           必须先判断连接条件的两列各属于哪一侧 ——
           否则会拿外表的列名去内侧的行上取值，取到 undefined，
           所有键都变成同一个字符串，结果要么全错、要么退化成笛卡尔积。 */
        var j0 = plan.conds[0];
        var la = aliasesOf(plan.left);
        var buildRef = la.indexOf(j0.ref.alias) >= 0 ? j0.ref : j0.right;
        var probeRef = buildRef === j0.ref ? j0.right : j0.ref;
        var map = {};
        L.forEach(function (r) {
          var k = String(r[buildRef.alias + '.' + buildRef.col]);
          (map[k] = map[k] || []).push(r);
        });
        R.forEach(function (r2) {
          var bucket = map[String(r2[probeRef.alias + '.' + probeRef.col])];
          if (!bucket) return;
          bucket.forEach(function (l) {
            var m = merge(l, r2);
            if (plan.conds.every(function (c) { return testCond(m, c); })) out.push(m);
          });
        });
      } else {
        L.forEach(function (l) {
          R.forEach(function (r2) {
            var m = merge(l, r2);
            if (!plan.conds.length || plan.conds.every(function (c) { return testCond(m, c); })) out.push(m);
          });
        });
      }
    }
    if (typeof onOp === 'function') onOp(plan, out.length);
    return out;
  }

  function merge(a, b) {
    var o = {};
    for (var k in a) if (a.hasOwnProperty(k)) o[k] = a[k];
    for (var k2 in b) if (b.hasOwnProperty(k2)) o[k2] = b[k2];
    return o;
  }

  function tagRow(r, alias) {
    var o = {};
    Object.keys(r).forEach(function (c) { o[alias + '.' + c] = r[c]; });
    return o;
  }

  function testCond(row, c) {
    var v = row[c.ref.alias + '.' + c.ref.col];
    if (v === undefined) return false;
    var r = c.right.kind === 'col' ? row[c.right.alias + '.' + c.right.col] : c.right.value;
    switch (c.op) {
      case '=': return v === r;
      case '!=': return v !== r;
      case '>': return v > r;
      case '>=': return v >= r;
      case '<': return v < r;
      case '<=': return v <= r;
    }
    return false;
  }

  /* ==================== 9. 展示辅助 ==================== */

  function condText(c) {
    var r = c.right.kind === 'col'
      ? (c.right.alias + '.' + c.right.col)
      : (c.right.kind === 'str' ? "'" + c.right.value + "'" : String(c.right.value));
    return c.ref.alias + '.' + c.ref.col + ' ' + c.op + ' ' + r;
  }

  function condTextRaw(c) {
    var l = (c.left.table ? c.left.table + '.' : '') + c.left.col;
    var r = c.right.kind === 'col'
      ? ((c.right.table ? c.right.table + '.' : '') + c.right.col)
      : JSON.stringify(c.right.value);
    return l + ' ' + c.op + ' ' + r;
  }

  function labelOf(n) {
    if (n.op === 'Scan') {
      return (n.method || 'Scan') + '(' + n.alias + '=' + n.table + ')' +
        (n.indexName ? ' using ' + n.indexName : '');
    }
    if (n.op === 'Select') return 'σ ' + n.conds.map(condText).join(' AND ');
    if (n.op === 'Project') return 'π ' + n.cols.map(function (c) { return c.alias + '.' + c.col; }).join(', ');
    if (n.op === 'Join') {
      return '⋈ ' + (n.kind || 'NLJ') + ' ' +
        (n.conds.length ? n.conds.map(condText).join(' AND ') : '（无连接条件 → 笛卡尔积）');
    }
    if (n.op === 'Sort') return 'τ ' + n.keys.map(function (k) { return k.ref.alias + '.' + k.ref.col + ' ' + k.dir; }).join(', ');
    return n.op;
  }

  function flattenPlan(n, depth, out) {
    out = out || []; depth = depth || 0;
    if (!n) return out;
    out.push({
      id: 'p' + out.length, depth: depth, op: n.op,
      kind: n.kind || n.method || '',
      label: labelOf(n), detail: n.why || '',
      cost: n.cost, rows: n.rows, pages: n.pages, cross: !!n.cross,
      tag: n.tag || ''
    });
    if (n.op === 'Join') {
      flattenPlan(n.left, depth + 1, out);
      flattenPlan(n.right, depth + 1, out);
    } else if (n.child) {
      flattenPlan(n.child, depth + 1, out);
    }
    return out;
  }

  /* ==================== 10. 预设与入口 ==================== */

  var PRESETS = {
    single: {
      name: '单表点查：索引到底快在哪',
      sql: 'SELECT name, dept FROM student WHERE sid = 1234',
      desc: '最干净的一组对照。同一个逻辑计划，一种走全表扫描、一种走主键索引，' +
            '输出一模一样，代价差十几倍。'
    },
    choose: {
      name: '索引的两面：选择率一变大就翻车',
      sql: 'SELECT sid, score FROM sc WHERE score >= 90',
      desc: '同一张表、同一个索引 idx_sc_score，条件从「>= 99」放宽到「>= 90」，' +
            '优化器就会掉头去全表扫描。原因是二级索引查到候选行之后还要逐条回表，' +
            '选择率一大，回表的代价就盖过了索引省下的好处。'
    },
    pushdown: {
      name: '选择下推：优化的第一原则',
      sql: "SELECT s.name, sc.score FROM student s, sc " +
           "WHERE s.sid = sc.sid AND sc.score >= 99 AND s.dept = '计算机'",
      desc: '未优化的计划严格照 SQL 字面来：先把 student 和 sc 做笛卡尔积，' +
            '再拿条件去筛。下推之后，两张表各自先筛一遍 —— 参与连接的行数少掉几个数量级。'
    },
    reorder: {
      name: '连接顺序：所有顺序都算一遍',
      sql: 'SELECT s.name, c.cname FROM student s, sc, course c ' +
           'WHERE s.sid = sc.sid AND sc.cid = c.cid AND s.dept = \'化学\'',
      desc: '三张表连接，FROM 里写的是 student → sc → course，但这未必最划算。' +
            '优化器会把所有 6 种顺序都估一遍代价，挑最小的那个。'
    },
    full: {
      name: '完整查询：三表连接 + 排序',
      sql: 'SELECT s.name, c.cname, sc.score FROM student s, sc, course c ' +
           'WHERE s.sid = sc.sid AND sc.cid = c.cid AND s.dept = \'计算机\' ' +
           'AND sc.score >= 99 ORDER BY sc.score DESC',
      desc: '一条完整的、带排序的三表连接查询，从解析一路走到出结果。'
    }
  };

  function statsSnapshot() {
    var o = {};
    Object.keys(DB.tables).forEach(function (tn) {
      var t = DB.tables[tn];
      o[tn] = {
        N: t.N, B: t.B, title: t.title, cols: t.cols.slice(), ndv: t.ndv,
        indexes: t.indexes.map(function (i) { return { name: i.name, col: i.col }; })
      };
    });
    return o;
  }

  function simulate(cfg) {
    var sql = cfg.sql;
    var useIndex = cfg.useIndex !== false;
    var frames = [];

    function snap(kind, title, note, extra) {
      var f = {
        step: frames.length, kind: kind, title: title, note: note || '',
        sql: sql, plan: null, cost: null, rows: null, stats: statsSnapshot()
      };
      if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) f[k] = extra[k];
      frames.push(f);
      if (frames.length > 40) throw new Error('帧数异常：' + frames.length);
      return f;
    }

    DB = buildDB('normal');

    /* ① 词法 */
    var tokens = tokenize(sql);
    snap('lex', '① 词法分析',
      '把 SQL 切成 ' + tokens.length + ' 个 token。词法分析只认「单词」，不看语法 —— ' +
      '它不知道这些单词连起来是什么意思，只管把词分好类。',
      { tokens: tokens.slice(0, 40).map(function (t) { return { t: t.t, v: String(t.v) }; }) });

    /* ② 语法 */
    var ast = parse(sql);
    snap('parse', '② 语法分析 → 语法树',
      '按 SQL 文法把 token 串拼成一棵语法树。到这里才知道这是「' +
      ast.from.length + ' 张表、' + ast.where.length + ' 个条件' +
      (ast.orderBy ? '、带 ORDER BY' : '') + '」的查询。',
      { ast: ast });

    /* ③ 未优化逻辑计划 */
    var naive = toLogical(ast);
    estimate(naive, { useIndex: false });
    snap('logic', '③ 语义检查 → 逻辑计划（未优化）',
      '转成关系代数：σ 选择、π 投影、⋈ 连接、τ 排序。' +
      '这一步是**照 SQL 的字面顺序**翻译的：FROM 里先写谁就先连谁，' +
      'WHERE 里的条件统统堆在最外层。' +
      '于是 student × sc 的笛卡尔积有 ' + fmtCost(2000 * 20000) + ' 行，还没有任何条件把它压小。' +
      '估算代价 ' + fmtCost(naive.cost) + ' 页。',
      { plan: flattenPlan(naive), cost: naive.cost, rows: naive.rows, rawPlan: clone(naive) });

    var naiveCost = naive.cost, naiveRows = naive.rows;

    /* ④ 选择下推 */
    var pr = pushdown(clone(naive), function (k, t, n, e) { snap(k, t, n, e); });
    var pushed = pr.plan;
    estimate(pushed, { useIndex: useIndex });
    snap('pushdone', '④ 选择下推完成',
      '一共下推了 ' + pr.changed + ' 个条件（' + pr.single + ' 个单表条件压到表上，' +
      pr.join + ' 个连接条件挂成连接条件）。' +
      '代价从 ' + fmtCost(naiveCost) + ' 页降到 ' + fmtCost(pushed.cost) + ' 页，' +
      '降掉的全是「本来白算的中间结果」。',
      { plan: flattenPlan(pushed), cost: pushed.cost, rows: pushed.rows, rawPlan: clone(pushed) });

    var pushedCost = pushed.cost;

    /* ⑤ 连接顺序 */
    var ro = reorderJoins(pushed, function (k, t, n, e) { snap(k, t, n, e); });
    var ordered = ro.changed ? ro.plan : pushed;
    estimate(ordered, { useIndex: useIndex });
    snap('reorderdone', '⑤ 连接顺序已确定',
      '最终顺序：' + orderOf(ordered) + '，代价 ' + fmtCost(ordered.cost) + ' 页。',
      { plan: flattenPlan(ordered), cost: ordered.cost, rows: ordered.rows, rawPlan: clone(ordered) });

    /* ⑥ 物理计划 */
    /* 这两行必须跟随调用方的 useIndex 往下走。
       原先写死成 true，结果「允许使用索引」这个开关完全失效 ——
       关掉它之后 finalCost 一个数字都不变，界面上那个复选框成了摆设。
       （reorderJoins / chooseJoinKinds 内部的试算仍用固定值，这不影响
       它们的选择结果：叶子扫描代价对它们的候选集是同一个常数项，
        加减同一个数不会改变谁大谁小。） */
    var finalPlan = clone(ordered);
    estimate(finalPlan, { useIndex: useIndex });
    chooseJoinKinds(finalPlan, function (k, t, n, e) { snap(k, t, n, e); });
    estimate(finalPlan, { useIndex: useIndex });

    var noIdx = clone(ordered);
    estimate(noIdx, { useIndex: false });

    snap('phys', '⑥ 物理计划：每个算子挑实现',
      '逻辑计划说「算什么」，物理计划才决定「怎么算」：' +
      '每个 Scan 是全表扫还是走索引，每个连接是嵌套循环还是哈希。' +
      '最终代价 ' + fmtCost(finalPlan.cost) + ' 页。' +
      '对照一下：同一棵逻辑计划，如果禁用索引要 ' + fmtCost(noIdx.cost) + ' 页。',
      { plan: flattenPlan(finalPlan), cost: finalPlan.cost, rows: finalPlan.rows,
        rawPlan: clone(finalPlan), noIndexCost: noIdx.cost, noIndexPlan: flattenPlan(noIdx) });

    /* ⑦ 执行 */
    var t0 = Date.now();
    var result = execPlan(finalPlan, null);
    var ms = Date.now() - t0;
    var cols = result.length ? Object.keys(result[0]) : [];

    snap('exec', '⑦ 执行：真的把结果算出来',
      '按物理计划自底向上跑一遍。结果 ' + result.length + ' 行，实际耗时 ' + ms +
      ' 毫秒。下面同时给出「未优化计划」在同一份数据上的执行结果 —— 两者必须逐行相同，' +
      '这就是「优化不改变语义」。',
      { plan: flattenPlan(finalPlan), cost: finalPlan.cost, rows: finalPlan.rows,
        rawPlan: clone(finalPlan), result: result.slice(0, 200), resultCount: result.length,
        resultCols: cols, execMs: ms });

    /* ⑧ 等价性校验：换成 40 行的迷你库，把未优化计划也真跑一遍 */
    var tinyDB = buildDB('tiny');
    var savedDB = DB;
    DB = tinyDB;
    var tinyNaive = execPlan(toLogical(parse(sql)), null);
    var tinyFast = execPlan(clone(pushdown(clone(toLogical(parse(sql))), null).plan), null);
    DB = savedDB;
    var same = tinyNaive.length === tinyFast.length &&
      JSON.stringify(tinyNaive) === JSON.stringify(tinyFast);

    snap('verify', '⑧ 语义等价性校验',
      '把同一份数据喂给「未优化计划」和「优化后计划」，逐行比对结果：' +
      (same ? '**完全一致**（' + tinyNaive.length + ' 行）' : '**不一致！**') +
      ' 为了能真跑，这里换成了 ' + tinyDB.rowsTotal + ' 行的迷你库（' +
      tinyDB.tables.student.N + ' 学生 / ' + tinyDB.tables.sc.N + ' 选课 / ' +
      tinyDB.tables.course.N + ' 课程）—— 主库上光笛卡尔积就有 4000 万行，跑不动，' +
      '这也正说明为什么必须优化。',
      { plan: flattenPlan(finalPlan), cost: finalPlan.cost, rawPlan: clone(finalPlan),
        naiveCost: naiveCost, naiveRows: naiveRows, pushedCost: pushedCost,
        result: result.slice(0, 200), resultCount: result.length, resultCols: cols,
        tinyRows: tinyNaive.length, equivalent: same,
        tinyStats: { student: tinyDB.tables.student.N, sc: tinyDB.tables.sc.N, course: tinyDB.tables.course.N } });

    return {
      frames: frames,
      result: {
        sql: sql,
        naiveCost: naiveCost, naiveRows: naiveRows,
        pushedCost: pushedCost,
        finalCost: finalPlan.cost, finalRows: finalPlan.rows,
        noIndexCost: noIdx.cost,
        speedup: naiveCost / Math.max(1, finalPlan.cost),
        rows: result.length, equivalent: same,
        result: result, cols: cols,
        plan: flattenPlan(finalPlan),
        naivePlan: flattenPlan(naive)
      }
    };
  }

  function run(presetKey, opts) {
    var p = PRESETS[presetKey];
    if (!p) throw new Error('未知算例：' + presetKey);
    var r = simulate({ sql: p.sql });
    r.preset = presetKey;
    r.presetName = p.name;
    r.presetDesc = p.desc;
    return r;
  }

  /** 给界面用：随手写一条 SQL，看优化器怎么选 */
  function explain(sql, useIndex) {
    DB = buildDB('normal');
    var ast = parse(sql);
    var naive = toLogical(ast);
    estimate(naive, { useIndex: false });
    var pushed = pushdown(clone(naive), null).plan;
    var ro = reorderJoins(pushed, null);
    var plan = ro.changed ? ro.plan : pushed;
    estimate(plan, { useIndex: useIndex !== false });
    chooseJoinKinds(plan, function () {});
    estimate(plan, { useIndex: useIndex !== false });
    var noIdx = clone(plan);
    estimate(noIdx, { useIndex: false });
    return {
      plan: flattenPlan(plan), naivePlan: flattenPlan(naive),
      cost: plan.cost, rows: plan.rows,
      naiveCost: naive.cost, noIndexCost: noIdx.cost,
      order: orderOf(plan)
    };
  }

  /** 给界面和测试用：切换当前库（'normal' / 'tiny'）。
   *  注意：用 normal 库去执行「未优化计划」会真的算出 4000 万行笛卡尔积 ——
   *  本项目实测直接把 Node 的堆撑到 4GB 然后 OOM。
   *  所以要真跑未优化计划做等价性校验，必须切到 tiny 库。 */
  function useDB(scale) {
    DB = buildDB(scale);
    return DB;
  }

  root.QueryEngine = {
    PRESETS: PRESETS,
    simulate: simulate,
    run: run,
    explain: explain,
    useDB: useDB,
    buildDB: buildDB,
    tokenize: tokenize,
    parse: parse,
    toLogical: toLogical,
    estimate: estimate,
    flattenPlan: flattenPlan,
    execPlan: execPlan,
    pushdown: pushdown,
    reorderJoins: reorderJoins,
    permutations: permutations,
    selOfCond: selOfCond,
    rangeSelectivity: rangeSelectivity,
    histogram: histogram,
    joinSelectivity: joinSelectivity,
    indexHeight: indexHeight,
    findUsableIndex: findUsableIndex,
    fmtCost: fmtCost,
    condText: condText,
    labelOf: labelOf,
    orderOf: orderOf,
    aliasesOf: aliasesOf,
    PAGE_ROWS: PAGE_ROWS
  };

})(typeof window !== 'undefined' ? window : this);

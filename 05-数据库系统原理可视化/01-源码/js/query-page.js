/**
 * ============================================================================
 * 页面控制器：SQL 执行与优化
 * ============================================================================
 * 这个页面要同时讲清三件事，所以版面分成三层：
 *   ① Canvas 代价柱状图 —— 五个阶段的估算代价摆在一起比，一眼看出优化器
 *      在哪一步赚了最多的钱，以及「禁用索引」会退回到哪一档；
 *   ② DOM 执行计划树   —— 当前帧的逻辑/物理计划，逐层缩进，算子、参数、
 *      代价、行数全标出来；和上一帧相比消失的算子打红、新冒出来的打绿；
 *   ③ DM 结果表        —— 真的把结果跑出来了多少行、什么内容。
 *
 * 自定义 SQL 输入框背后调的是 QueryEngine.explain，和预设走同一条优化管线。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.DbUtil;
  var C = U.COLOR;
  var QE = root.QueryEngine;

  var el = {};
  var player = null;
  var out = null;
  var prevPlanLabels = null;
  /* 当前播的是自定义 SQL（true）还是内置算例（false）。
     「允许使用索引」这个开关只对自定义 SQL 生效 ——
     它本来就摆在「自定义 SQL」那张卡片里，但它得知道现在该不该重跑。 */
  var customMode = false;

  function q(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function fmt(c) {
    if (c === null || c === undefined) return '—';
    if (c >= 1e8) return (c / 1e8).toFixed(2) + ' 亿';
    if (c >= 1e4) return (c / 1e4).toFixed(1) + ' 万';
    if (c >= 1e3) return (c / 1e3).toFixed(1) + 'K';
    return String(Math.round(c));
  }

  /* ======================================================================
   * SQL 语法着色（自己写，不依赖引擎内部的 token 命名）
   * ==================================================================== */
  var KW = ['SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'ORDER', 'BY', 'GROUP',
    'HAVING', 'LIMIT', 'AS', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'ON', 'IN', 'LIKE',
    'BETWEEN', 'DESC', 'ASC', 'IS', 'NULL', 'DISTINCT'];
  var FN = ['COUNT', 'SUM', 'AVG', 'MAX', 'MIN'];

  function highlightSQL(sql) {
    var re = /('(?:[^']|'')*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|([=<>!]+|\|\||[+\-*/])|([(),.;*])|(\s+)|(.)/g;
    var m, html = '';
    while ((m = re.exec(sql)) !== null) {
      var s = m[0];
      if (m[1] !== undefined) html += '<span class="sql-str">' + esc(s) + '</span>';
      else if (m[2] !== undefined) html += '<span class="sql-num">' + esc(s) + '</span>';
      else if (m[3] !== undefined) {
        var up = s.toUpperCase();
        if (KW.indexOf(up) >= 0) html += '<span class="sql-kw">' + esc(s) + '</span>';
        else if (FN.indexOf(up) >= 0) html += '<span class="sql-fn">' + esc(s) + '</span>';
        else html += esc(s);
      } else if (m[4] !== undefined) html += '<span class="sql-op">' + esc(s) + '</span>';
      else html += esc(s);
    }
    return html;
  }

  /* ======================================================================
   * 代价柱状图（Canvas）：五个阶段的估算代价，用 log 刻度
   * ==================================================================== */
  function drawCost(frame) {
    var r = out.result;
    var bars = [
      { key: 'naive', label: '未优化', note: '照 SQL 字面翻译', cost: r.naiveCost, color: C.danger },
      { key: 'pushed', label: '下推后', note: '单表条件压到表上', cost: r.pushedCost, color: C.warn },
      { key: 'final', label: '最终', note: '换序 + 选实现', cost: r.finalCost, color: C.ok },
      { key: 'noIdx', label: '禁索引', note: '同一计划不开索引', cost: r.noIndexCost, color: C.mute }
    ];
    /* 当前帧属于哪个阶段（用来高亮） */
    var curKey = null;
    if (frame) {
      if (frame.kind === 'logic') curKey = 'naive';
      else if (frame.kind === 'pushdone' || frame.kind === 'push') curKey = 'pushed';
      else if (frame.kind === 'phys' || frame.kind === 'exec' || frame.kind === 'verify' ||
        frame.kind === 'reorder' || frame.kind === 'reorderdone' || frame.kind === 'join') curKey = 'final';
    }

    var H = 176;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;
    var top = 20, bot = H - 40, leftPad = 6, gap = 14;
    var bw = (W - leftPad * 2 - gap * 3) / 4;

    var maxLog = Math.log10(Math.max(10, r.naiveCost));
    var minLog = Math.max(0, Math.log10(Math.max(1, r.finalCost)) - 1.2);

    bars.forEach(function (b, i) {
      var x = leftPad + i * (bw + gap);
      var lg = Math.log10(Math.max(1, b.cost));
      var frac = U.clamp((lg - minLog) / Math.max(0.6, maxLog - minLog), 0.03, 1);
      var h = (bot - top) * frac;
      var y = bot - h;
      var on = (curKey === b.key);

      ctx.save();
      ctx.fillStyle = b.color;
      ctx.globalAlpha = on ? 1 : 0.34;
      U.roundRect(ctx, x, y, bw, h, 5);
      ctx.fill();
      ctx.restore();

      if (on) {
        ctx.save();
        ctx.strokeStyle = C.text;
        ctx.lineWidth = 2;
        U.roundRect(ctx, x - 2, y - 2, bw + 4, h + 4, 6);
        ctx.stroke();
        ctx.restore();
      }

      U.text(ctx, fmt(b.cost), x + bw / 2, y - 10,
        { size: 11.5, mono: true, align: 'center', weight: '700',
          color: on ? C.text : C.dim });
      U.text(ctx, b.label, x + bw / 2, bot + 13,
        { size: 11, align: 'center', weight: on ? '700' : '', color: on ? C.text : C.dim });
      U.text(ctx, b.note, x + bw / 2, bot + 26,
        { size: 9, align: 'center', color: C.mute });
    });

    U.text(ctx, '纵轴按 log 刻度（否则未优化那根会把其他三根压成一条线）',
      6, 8, { size: 9.5, color: C.mute, mono: true });

    /* 加速比标注 */
    var sp = r.naiveCost / Math.max(1, r.finalCost);
    U.text(ctx, '最终比未优化快 ' + (sp >= 100 ? sp.toFixed(0) : sp.toFixed(1)) + ' 倍',
      W - 6, 8, { size: 10.5, color: C.ok, align: 'right', weight: '700' });
  }

  /* ======================================================================
   * 执行计划树（DOM）
   * ==================================================================== */
  function renderPlan(frame) {
    var plan = frame && frame.plan;
    if (!plan || !plan.length) {
      el.plan.innerHTML = '<div class="empty-note">这一步还没有产生执行计划 —— ' +
        '先从左侧选一个算例，或直接点「开始」往后走。</div>';
      prevPlanLabels = null;
      return;
    }
    var labels = plan.map(function (n) { return n.op + '|' + n.label; });
    var prev = prevPlanLabels;

    el.plan.innerHTML = '<div class="plan-tree">' + plan.map(function (n, i) {
      var cls = 'plan-node';
      if (prev) {
        if (prev.indexOf(labels[i]) < 0) cls += ' added';
        else if (labels.indexOf(prev[i]) < 0) cls += ' gone';
      }
      if (n.cross) cls += ' hot';
      return '<div class="' + cls + '" style="margin-left:' + (n.depth * 20) + 'px">' +
        '<span class="pn-op">' + esc(n.op) + '</span>' +
        '<span class="pn-arg">' + esc(n.label) + '</span>' +
        (n.tag ? '<span class="pn-badge">' + esc(n.tag) + '</span>' : '') +
        (n.cross ? '<span class="pn-badge">笛卡尔积</span>' : '') +
        '<span class="pn-cost">' + fmt(n.cost) + ' 页 · ' + fmt(n.rows) + ' 行</span>' +
        '</div>' +
        (n.detail ? '<div class="plan-why" style="margin-left:' + (n.depth * 20 + 24) + 'px">' +
          esc(n.detail) + '</div>' : '');
    }).join('') + '</div>';
    prevPlanLabels = labels;
  }

  /* ======================================================================
   * 结果表 / 统计 / 日志
   * ==================================================================== */
  function renderResult(frame) {
    var rows = frame && frame.result;
    var cols = frame && frame.resultCols;
    if (!rows || !cols || !cols.length) {
      el.result.innerHTML = '<div class="empty-note">还没执行。走到最后一帧（⑦ 执行）就能看到真结果。</div>';
      return;
    }
    el.result.innerHTML = '<table class="tbl res-tbl"><thead><tr>' +
      cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') +
      '</tr></thead><tbody>' +
      rows.slice(0, 12).map(function (row) {
        return '<tr>' + cols.map(function (c) {
          return '<td class="num">' + esc(row[c]) + '</td>';
        }).join('') + '</tr>';
      }).join('') +
      '</tbody></table>' +
      '<div class="note-line" style="margin-top:8px">共 <b>' + (frame.resultCount || rows.length) +
      '</b> 行' + (frame.execMs !== undefined ? '，主库实际跑 <b>' + frame.execMs + '</b> 毫秒' : '') +
      (rows.length < (frame.resultCount || 0) ? '（表里只显示前 ' + rows.length + ' 行）' : '') + '。</div>';
  }

  function renderStats() {
    var r = out.result;
    var sp = r.naiveCost / Math.max(1, r.finalCost);
    var vals = [
      ['未优化代价', fmt(r.naiveCost)],
      ['最终代价', fmt(r.finalCost)],
      ['加速比', (sp >= 100 ? sp.toFixed(0) : sp.toFixed(1)) + '×'],
      ['未优化行数', fmt(r.naiveRows)],
      ['最终行数', fmt(r.finalRows)],
      ['禁用索引', fmt(r.noIndexCost)],
      ['结果行数', r.rows === undefined ? '—' : r.rows],
      ['语义等价', r.equivalent ? '一致' : '—']
    ];
    el.stats.innerHTML = vals.map(function (v, i) {
      var cls = (i === 7 && r.equivalent) ? 'v ok' : 'v';
      return '<div class="stat"><div class="k">' + v[0] + '</div><div class="' +
        cls + '">' + v[1] + '</div></div>';
    }).join('');
  }

  function renderCompare() {
    var r = out.result;
    var rows = [
      { label: '未优化', cost: r.naiveCost, color: C.danger },
      { label: '下推后', cost: r.pushedCost, color: C.warn },
      { label: '最终', cost: r.finalCost, color: C.ok }
    ];
    var maxLg = Math.log10(Math.max(10, r.naiveCost));
    el.compare.innerHTML = rows.map(function (x) {
      var pct = U.clamp(Math.log10(Math.max(1, x.cost)) / maxLg * 100, 2, 100);
      return '<div class="cmp-row"><span class="name">' + x.label + '</span>' +
        '<span class="cmp-track"><span class="cmp-fill" style="width:' + pct +
        '%;background:' + x.color + '"></span></span>' +
        '<span class="num">' + fmt(x.cost) + '</span></div>';
    }).join('') +
      '<div style="font-size:11.5px;color:var(--text-mute);line-height:1.6;margin-top:9px">' +
      '三段式：<b>下推</b>把过滤条件尽量往叶子压，<b>换序</b>让中间结果尽量小，' +
      '<b>选实现</b>才决定全表扫还是走索引、嵌套循环还是哈希连接。' +
      '前两步改的是「计划长什么样」，第三步改的只是「算子怎么实现」。</div>';
  }

  function renderSteps() {
    var back = [];
    for (var i = player.idx; i >= 0 && back.length < 20; i--) {
      var f = player.frames[i];
      back.push('<div class="ev-row' + (i === player.idx ? ' cur' : '') + '">' +
        '<span class="ev-t">' + String(f.step).padStart(2, '0') + '</span>' +
        '<span class="ev-c"><b>' + esc(f.title) + '</b></span></div>');
    }
    el.log.innerHTML = back.join('');
  }

  /* ======================================================================
   * 渲染总入口
   * ==================================================================== */
  function render(frame, idx, total) {
    if (!frame) return;
    drawCost(frame);
    renderPlan(frame);
    renderResult(frame);
    renderStats();
    renderSteps();

    el.sql.innerHTML = '<span class="ln">1</span>' + highlightSQL(frame.sql || '');
    el.note.innerHTML = '<strong>' + esc(frame.title) + '</strong><br>' +
      esc(frame.note).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
    el.progress.textContent = (idx + 1) + ' / ' + total;
    el.badge.textContent = frame.kind;
    el.badge.className = 'badge ' +
      (frame.kind === 'exec' || frame.kind === 'verify' ? 'green' :
        (frame.kind === 'logic' ? 'red' :
          (frame.kind === 'phys' ? 'purple' :
            (frame.kind === 'pushdone' || frame.kind === 'reorderdone' ? 'orange' : 'blue'))));
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  function rebuild() {
    customMode = false;
    out = QE.run(el.preset.value);
    prevPlanLabels = null;
    player.load(out.frames);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    el.desc.innerHTML = '<strong>' + esc(out.presetName) + '</strong><br>' +
      esc(out.presetDesc);
    el.sql.innerHTML = '<span class="ln">1</span>' + highlightSQL(out.result.sql);
    renderCompare();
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

  /* 自定义 SQL：走 simulate 走完整条优化管线，把结果当做一个新「算例」装进播放器 */
  function runCustom() {
    var sql = el.sqlInput.value.trim();
    if (!sql) return;
    var useIdx = el.useIdx.checked;
    var r;
    try {
      r = QE.simulate({ sql: sql, useIndex: useIdx });
    } catch (e) {
      el.customMsg.className = 'verdict danger';
      el.customMsg.textContent = '编译失败：' + e.message;
      return;
    }
    customMode = true;
    out = {
      frames: r.frames, result: r.result,
      presetName: '自定义 SQL', presetDesc: '从输入框直接编译。' +
        '注意「未优化计划」是照 SQL 字面顺序翻译的 —— FROM 里先写谁，就先连谁。'
    };
    prevPlanLabels = null;
    player.load(out.frames);
    syncDesc();
    renderStats();
    renderCompare();
    el.desc.innerHTML = '<strong>自定义 SQL</strong><br>' + esc(sql) +
      '<br><span style="color:var(--text-mute)">未优化计划严格照 SQL 字面来，' +
      '所以改写 FROM 的顺序会改变未优化计划的起点。</span>';
    var sp = r.result.naiveCost / Math.max(1, r.result.finalCost);
    el.customMsg.className = 'verdict ' + (r.result.equivalent ? 'ok' : 'warn');
    el.customMsg.innerHTML = '最终代价 <b>' + fmt(r.result.finalCost) + '</b> 页，' +
      '未优化 <b>' + fmt(r.result.naiveCost) + '</b> 页，快了 <b>' +
      (sp >= 100 ? sp.toFixed(0) : sp.toFixed(1)) + ' 倍</b>；' +
      '结果 <b>' + r.result.rows + '</b> 行；语义等价校验：' +
      (r.result.equivalent ? '<b>通过</b>' : '未通过') +
      '（优化前后在同一份数据上逐行比对结果）。';
    syncButtons();
  }

  function init() {
    el = {
      preset: q('sqPreset'), desc: q('sqDesc'), sql: q('sqSql'),
      sqlInput: q('sqInput'), useIdx: q('sqUseIdx'), customBtn: q('sqCustomBtn'),
      customMsg: q('sqCustomMsg'),
      speed: q('sqSpeedRange'), speedVal: q('sqSpeedVal'),
      run: q('sqRun'), step: q('sqStep'), reset: q('sqReset'),
      canvas: q('sqCanvas'), plan: q('sqPlan'), result: q('sqResult'),
      stats: q('sqStats'), compare: q('sqCompare'), log: q('sqLog'), note: q('sqNote'),
      progress: q('sqProgress'), badge: q('sqBadge')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(QE.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + QE.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'pushdown';

    player = new root.DbPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', rebuild);
    el.customBtn.addEventListener('click', runCustom);
    /* 索引开关一改就重跑同一条自定义 SQL —— 否则这个复选框就是个摆设。
       只在自定义模式下响应：内置算例走不走索引是那个算例自己的教学点，
       想改请把语句贴进上面的输入框。 */
    el.useIdx.addEventListener('change', function () {
      if (customMode) runCustom();
    });
    el.speed.addEventListener('input', function () {
      el.speedVal.textContent = el.speed.value + '%';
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

  root.DbPages = root.DbPages || {};
  root.DbPages.query = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

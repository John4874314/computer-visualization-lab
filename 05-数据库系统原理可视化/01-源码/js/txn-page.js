/**
 * ============================================================================
 * 页面控制器：事务并发控制
 * ============================================================================
 * 三个子标签对应引擎里的三块内容，共用一个 Canvas：
 *   ① 冲突可串行化  画前趋图。节点是事务，边是「冲突对了」。图上一旦出现环，
 *                    环上的边全部描红 —— 这就是「找不到任何等价串行顺序」的证据。
 *   ② 两阶段锁      画等待图（谁在等谁），旁边配锁表、事务状态、暂存值。
 *                    死锁那一刻等待图会出现环，随后看到牺牲者被挑出来、锁被释放。
 *   ③ 隔离级别      一张 4×3 的矩阵 + 逐帧剧本。重点是**跑的东西完全一样**，
 *                    只有级别在变 —— 于是「哪个级别挡住哪件事」变成可复现的事实。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.DbUtil;
  var C = U.COLOR;
  var TE = root.TxnEngine;

  var el = {};
  var player = null;
  var out = null;
  var sub = 'sched';
  var anomalyKey = 'dirty';
  /* 最近一次「检测到死锁」时的等待图。
     牺牲者帧、回滚帧本身不带图，但要继续显示它 —— 否则会出现
     「已检测到死锁」配一张空图的矛盾画面。 */
  var lastWait = null;
  var curLevel = 'RC';          /* 矩阵里高亮的那一列 */
  var anomalyLevel = 'RC';      /* 当前剧本用的级别 */

  function q(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function chip(t) {
    var cls = /^T[1-4]$/.test(t) ? 'txn-t' + t.slice(1) : 'txn-t1';
    return '<span class="txn-chip ' + cls + '">' + esc(t) + '</span>';
  }

  /* ======================================================================
   * 有向图（前趋图 / 等待图共用）
   * ==================================================================== */
  function drawDigraph(nodes, edges, cycle, title, caption) {
    var H = 300;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    if (!nodes || !nodes.length) {
      U.text(ctx, '图还是空的 —— 刚开始执行，还没有任何冲突。', W / 2, H / 2,
        { size: 12, color: C.mute, align: 'center' });
      return;
    }

    var cx = W / 2, cy = H / 2 + 6;
    var R = Math.min(W, H) / 2 - 46;
    if (nodes.length === 1) R = 0;
    var pos = {};
    nodes.forEach(function (n, i) {
      var ang = -Math.PI / 2 + 2 * Math.PI * i / nodes.length;
      pos[n] = { x: cx + R * Math.cos(ang), y: cy + R * Math.sin(ang) };
    });

    var edgeSet = {};
    edges.forEach(function (e) { edgeSet[e.from + '>' + e.to] = true; });

    /* 环上的边：把环序列拆成相邻对 */
    var cycleEdge = {};
    if (cycle && cycle.length > 1) {
      for (var ci = 0; ci + 1 < cycle.length; ci++) {
        cycleEdge[cycle[ci] + '>' + cycle[ci + 1]] = true;
      }
    }

    edges.forEach(function (e) {
      var a = pos[e.from], b = pos[e.to];
      if (!a || !b) return;
      var onCycle = !!cycleEdge[e.from + '>' + e.to];
      var color = onCycle ? C.danger : C.brand;
      var hasBack = !!edgeSet[e.to + '>' + e.from];
      var k = hasBack ? 46 : 18;
      var sign = (e.from < e.to) ? 1 : -1;
      var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.hypot(dx, dy) || 1;
      var nx = -dy / len, ny = dx / len;
      var ctrl = { x: mx + nx * k * sign, y: my + ny * k * sign };

      /* 曲线（用两段二次贝塞尔近似，取中点切线做箭头） */
      var t = 0.86;
      var px = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * ctrl.x + t * t * b.x;
      var py = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * ctrl.y + t * t * b.y;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = onCycle ? 2.6 : 1.7;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(ctrl.x, ctrl.y, px, py);
      ctx.stroke();
      ctx.restore();

      /* 箭头：指向真实终点方向（沿曲线切向） */
      var ang2 = Math.atan2(b.y - py, b.x - px);
      var tipX = b.x - Math.cos(ang2) * 26;
      var tipY = b.y - Math.sin(ang2) * 26;
      U.arrow(ctx, px, py, tipX, tipY, color, onCycle ? 2.6 : 1.7);

      /* 边上的标记：冲突类型 / 数据项 */
      var lx = (1 - 0.46) * (1 - 0.46) * a.x + 2 * (1 - 0.46) * 0.46 * ctrl.x + 0.46 * 0.46 * b.x;
      var ly = (1 - 0.46) * (1 - 0.46) * a.y + 2 * (1 - 0.46) * 0.46 * ctrl.y + 0.46 * 0.46 * b.y;
      if (e.item) {
        U.text(ctx, e.item, lx, ly, { size: 10, mono: true, color: color, align: 'center',
          weight: '700' });
      } else if (e.count) {
        U.text(ctx, '×' + e.count, lx, ly, { size: 10, mono: true, color: color,
          align: 'center', weight: '700' });
      }
    });

    nodes.forEach(function (n) {
      var pt = pos[n];
      var onCycle = cycle && cycle.indexOf(n) >= 0;
      ctx.save();
      ctx.fillStyle = onCycle ? C.dangerSoft : '#fff';
      ctx.strokeStyle = onCycle ? C.danger : C.border2;
      ctx.lineWidth = onCycle ? 2.4 : 1.4;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      U.text(ctx, n, pt.x, pt.y, { size: 13, mono: true, align: 'center', weight: '700',
        color: onCycle ? '#991b1b' : C.text });
    });

    U.text(ctx, title, 8, 14, { size: 11.5, weight: '700', color: C.text });
    if (caption) U.text(ctx, caption, W - 8, 14, { size: 10.5, color: C.mute, align: 'right' });
    U.text(ctx, '箭头方向：左端事务「先发生」，右端事务「依赖它」',
      8, H - 10, { size: 10, color: C.mute });
  }

  /* ======================================================================
   * ① 冲突可串行化
   * ==================================================================== */
  function renderSched(frame) {
    var g = frame.graph || { nodes: [], edges: [] };
    drawDigraph(g.nodes, g.edges, frame.cycle,
      frame.cycle ? '前趋图 —— 检测到环！' : '前趋图',
      frame.cycle ? '环：' + frame.cycle.join(' → ') : '无环 → 冲突可串行化');

    el.strip.innerHTML = '<div class="sched-strip">' + (frame.sched || []).map(function (o, i) {
      var cls = 'sched-op';
      if (!o.done) cls += ' pending';
      if (i === frame.cursor) cls += ' cur';
      return '<span class="' + cls + '">' + chip(o.t) +
        '<b>' + o.op + (o.item ? '(' + o.item + ')' : '') + '</b></span>';
    }).join('') + '</div>';

    var topo = frame.topo || { order: [], remaining: [] };
    var serial = frame.serializable;
    if (serial === undefined) {
      el.verdict.className = 'verdict neutral';
      el.verdict.textContent = '判定要等整个调度跑完才能给出 —— 继续往后走。';
    } else if (serial) {
      el.verdict.className = 'verdict ok';
      el.verdict.innerHTML = '<b>冲突可串行化。</b>前趋图无环，所以这个交错执行的调度' +
        '等价于某个串行顺序。一个合法的顺序是 <b>' + topo.order.join(' → ') +
        '</b>（拓扑排序的结果不唯一）。<br>' +
        '注意这里的关键点：这几个操作在时间上确实是交错的，' +
        '但从「数据依赖」的角度看，它和「一个事务跑完再跑下一个」没有任何区别。';
    } else {
      el.verdict.className = 'verdict danger';
      el.verdict.innerHTML = '<b>不可串行化。</b>前趋图有环：<b>' + (frame.cycle || []).join(' → ') +
        '</b>。<br>环上每个事务都要求先看到别人的结果才能产生自己的结果 —— ' +
        '这种「互相依赖」无论你怎么安排串行顺序都复现不出来。' +
        '真实数据库绝不允许这种调度通过：要么用封锁一开始就挡掉，' +
        '要么用时间戳 / 快照做等价性判定。';
    }
  }

  /* ======================================================================
   * ② 两阶段锁
   * ==================================================================== */
  function renderLock(frame) {
    /* 等待图只带在「检测到死锁」那一帧上，牺牲者帧与回滚帧不带 ——
       但那两帧恰恰是用户最想看环的时候。所以沿用最近一次的等待图并注明，
       否则画面上会出现「已检测到死锁」+「图还是空的」这种自相矛盾。 */
    var fresh = !!frame.wait;
    if (fresh) lastWait = frame.wait;
    var w = frame.wait || lastWait;
    if (w) {
      var cap = w.cycle ? '等待图里有环 → 死锁！' : '没有环';
      if (!fresh) cap += '（沿用上一次检测到的那张图）';
      drawDigraph(w.nodes, w.edges, w.cycle, '等待图（谁在等谁）', cap);
    } else {
      drawDigraph([], [], null, '等待图', '');
    }

    var locks = frame.locks || {};
    var items = Object.keys(locks);
    var lockHtml = items.length
      ? '<div class="kv-grid">' + items.map(function (k) {
        var parts = locks[k].split(' ');
        return '<div class="kv"><div class="k">数据项 ' + esc(k) + '</div>' +
          '<div class="v">' + parts.map(function (pt) {
            var t = pt.split(':');
            return chip(t[0]) + '<span class="lock-kind ' + (t[1] === 'X' ? 'x' : 's') + '">' +
              t[1] + '</span>';
          }).join(' ') + '</div></div>';
      }).join('') + '</div>'
      : '<div class="empty-note">当前没有任何锁被持有。</div>';

    var st = frame.state || {};
    var stateHtml = '<div class="kv-grid">' + (frame.txns || []).map(function (t) {
      var s = st[t] || 'active';
      var zh = { active: '运行中', committed: '已提交', aborted: '已回滚' }[s] || s;
      var cls = s === 'committed' ? 'ok' : (s === 'aborted' ? 'bad' : 'run');
      return '<div class="kv"><div class="k">' + esc(t) + '</div>' +
        '<div class="v tx-state ' + cls + '">' + zh + '</div></div>';
    }).join('') + '</div>';

    var vals = frame.values || {};
    var valHtml = '<div class="kv-grid">' + Object.keys(vals).map(function (k) {
      return '<div class="kv"><div class="k">' + esc(k) + ' 已提交值</div>' +
        '<div class="v">' + esc(vals[k]) + '</div></div>';
    }).join('') + '</div>';

    el.lockPanel.innerHTML =
      '<div class="sub-title">锁表</div>' + lockHtml +
      '<div class="sub-title" style="margin-top:12px">事务状态</div>' + stateHtml +
      '<div class="sub-title" style="margin-top:12px">已提交的数据</div>' + valHtml;

    var v = el.verdict;
    if (frame.kind === 'deadlock' && w && w.cycle) {
      v.className = 'verdict danger';
      v.innerHTML = '<b>死锁。</b>等待图出现环：<b>' + w.cycle.join(' → ') +
        '</b>。环上每个人都攥着别人想要的东西，谁也不肯先松手。<br>' +
        '数据库必须自己打破它 —— 挑一个牺牲者回滚，把它的锁全放掉。' +
        '对用户来说就是「这次事务失败了，请重试」。';
    } else if (frame.kind === 'victim') {
      v.className = 'verdict danger';
      v.innerHTML = '<b>已选定牺牲者：' + esc(frame.victim || '') + '。</b>' +
        '挑谁回滚的标准是「回滚代价最小」：写得少的、拿锁少的、重算起来便宜的。<br>' +
        '注意回滚的是<b>整笔事务</b>，不是它当时卡住的那一个操作 —— ' +
        '它队列里还没跑的操作也一并作废。';
    } else if (frame.kind === 'rollback') {
      v.className = 'verdict warn';
      v.innerHTML = '<b>牺牲者已被回滚。</b>它的暂存修改全部丢弃、锁全部释放，' +
        '于是其它被阻塞的事务可以继续往下走了。<br>' +
        '注意：回滚的是<b>整个事务</b>，不只是它当时卡住的那一个操作 —— ' +
        '它队列里还没跑的操作也一并作废了。';
    } else if (frame.kind === 'block') {
      v.className = 'verdict neutral';
      v.innerHTML = '<b>有事务被阻塞了。</b>锁不相容 → 只能等。' +
        '但被卡住的只是它自己：别的事务照常推进，而且它<b>自己后面的操作也一起停住</b>，' +
        '因为事务内部的操作是有先后顺序的。';
    } else if (frame.kind === 'unblock') {
      v.className = 'verdict ok';
      v.innerHTML = '<b>等待结束了。</b>持有者释放了锁，被阻塞的操作立刻拿到锁继续执行。' +
        '这就是 2PL 用「等待」换来的正确性 —— 慢，但不会错。';
    } else if (frame.kind === 'commit') {
      v.className = 'verdict ok';
      v.innerHTML = '<b>提交。</b>严格 2PL 下，锁一直攥到这一步才一次性释放。' +
        '正因为如此，别人<b>不可能</b>读到本事务还没提交的中间状态 —— ' +
        '脏读被从根上堵死了。';
    } else {
      v.className = 'verdict neutral';
      v.textContent = '点击「开始」逐步观察：谁先拿到锁、谁被挡住、等待图什么时候出现环。';
    }
  }

  /* ======================================================================
   * ③ 隔离级别
   * ==================================================================== */
  function renderAnomaly(frame) {
    /* Canvas 位置留给「三种异常的一行速览」——这里改成用色块表达本次结果 */
    var H = 300;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    var kinds = [
      { k: 'dirty', zh: '脏读' },
      { k: 'nonRepeatable', zh: '不可重复读' },
      { k: 'phantom', zh: '幻读' }
    ];
    var levels = TE.LEVELS;
    var cellW = (W - 120) / levels.length;
    var cellH = 54;
    var top = 62;

    U.text(ctx, '四种隔离级别 × 三种异常 —— 打叉表示被挡住', 8, 16,
      { size: 11.5, weight: '700' });

    levels.forEach(function (lv, ci) {
      var x = 120 + ci * cellW;
      U.text(ctx, lv.key, x + cellW / 2, top - 20,
        { size: 13, mono: true, align: 'center', weight: '700',
          color: curLevel === lv.key ? C.brand : C.text });
      U.text(ctx, lv.name, x + cellW / 2, top - 6,
        { size: 9.5, align: 'center', color: C.mute });
    });

    kinds.forEach(function (kk, ri) {
      var y = top + ri * cellH;
      U.text(ctx, kk.zh, 8, y + cellH / 2, { size: 12, color: C.text });
      levels.forEach(function (lv, ci) {
        var x = 120 + ci * cellW;
        var blocked = !lv[kk.k];
        ctx.save();
        ctx.fillStyle = blocked ? '#ecfdf5' : '#fef2f2';
        ctx.strokeStyle = blocked ? '#a7f3d0' : '#fecaca';
        ctx.lineWidth = 1.2;
        U.roundRect(ctx, x + 3, y + 4, cellW - 6, cellH - 8, 5);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        U.text(ctx, blocked ? '✔ 挡住' : '✘ 放行', x + cellW / 2, y + cellH / 2,
          { size: 11.5, align: 'center', weight: '700',
            color: blocked ? '#047857' : '#b91c1c' });
      });
    });

    var by = top + 3 * cellH + 16;
    U.text(ctx, '界面上演示的是「' + (frame ? frame.level : anomalyLevel) +
      '」这一列。切换级别时，底下跑的剧本一个字都不会变。',
      8, by, { size: 10.5, color: C.mute });
    U.text(ctx, '注意 RR 这一列：SQL 标准允许幻读，但 MySQL InnoDB 用间隙锁顺手挡了 —— ' +
      '实现可以比标准更严。', 8, by + 16, { size: 10.5, color: C.mute });
  }

  /* ======================================================================
   * 渲染总入口（按 out.kind 分发）
   * ==================================================================== */
  function render(frame, idx, total) {
    if (!frame) return;
    if (out.kind === 'sched') renderSched(frame);
    else if (out.kind === 'lock') renderLock(frame);
    else renderAnomaly(frame);

    /* 通用说明条 */
    var detail = frame.detail || '';
    el.note.innerHTML = '<strong>' + esc(frame.action) + '</strong><br>' +
      esc(detail).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
    el.progress.textContent = (idx + 1) + ' / ' + total;
    el.badge.textContent = frame.kind;
    el.badge.className = 'badge ' +
      ({ deadlock: 'red', victim: 'red', rollback: 'orange', block: 'orange',
        unblock: 'green', commit: 'green', verdict: 'purple' }[frame.kind] || 'blue');

    if (out.kind === 'anomaly') renderAnomalySide(frame);
    renderSteps();
  }

  /* 步骤日志 —— 与其它三个页面同一套写法：按时间倒序，最新在最上面 */
  function renderSteps() {
    if (!el.log) return;
    var back = [];
    for (var i = player.idx; i >= 0 && back.length < 18; i--) {
      var f = player.frames[i];
      back.push('<div class="ev-row' + (i === player.idx ? ' cur' : '') + '">' +
        '<span class="ev-t">' + String(f.step).padStart(2, '0') + '</span>' +
        '<span class="ev-c"><b>' + esc(f.action) + '</b></span></div>');
    }
    el.log.innerHTML = back.join('');
  }

  function renderAnomalySide(frame) {
    var lv = TE.levelByKey(frame.level);
    var occurs = frame.occurs;
    var side = '<div class="verdict ' +
      (occurs === undefined ? 'neutral' : (occurs ? 'danger' : 'ok')) + '">' +
      (occurs === undefined ? '还没有走到判定那一步。'
        : (occurs
          ? '<b>' + ({ dirty: '脏读', nonRepeatable: '不可重复读', phantom: '幻读' }[frame.kind] ||
            frame.kind) + '发生了。</b>' + lv.name + ' 允许这件事。'
          : '<b>被挡住了。</b>' + lv.name + ' 不让它发生。')) +
      '</div>' +
      '<div class="sub-title" style="margin-top:12px">当前事务看到的表状态</div>' +
      '<div class="kv-grid">' +
      (frame.A !== undefined && typeof frame.A === 'number'
        ? '<div class="kv"><div class="k">A 的值</div><div class="v">' + frame.A + '</div></div>' : '') +
      (frame.read !== undefined
        ? '<div class="kv"><div class="k">这次读到的</div><div class="v">' + frame.read + '</div></div>' : '') +
      (frame.count !== undefined
        ? '<div class="kv"><div class="k">COUNT(*)</div><div class="v">' + frame.count + '</div></div>' : '') +
      (frame.reads ? '<div class="kv"><div class="k">历次读</div><div class="v">' +
        frame.reads.join(' → ') + '</div></div>' : '') +
      (frame.rows ? '<div class="kv"><div class="k">行集合</div><div class="v" style="font-size:11.5px">' +
        esc(frame.rows.join('、')) + '</div></div>' : '') +
      '</div>';
    el.anomalySide.innerHTML = side;
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  function rebuild() {
    var p = TE.PRESETS[el.preset.value];
    out = TE.run(el.preset.value, { level: el.levelSel ? el.levelSel.value : 'RC' });
    anomalyKey = p.anomaly || anomalyKey;
    anomalyLevel = el.levelSel ? el.levelSel.value : 'RC';
    lastWait = null;
    player.load(out.frames);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    var p = TE.PRESETS[el.preset.value];
    el.desc.innerHTML = '<strong>' + esc(p.name) + '</strong><br>' + esc(p.desc);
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

  /* 切换子标签 */
  function setSub(name) {
    sub = name;
    Array.prototype.forEach.call(document.querySelectorAll('#view-txn .subtab'), function (b) {
      b.classList.toggle('active', b.dataset.sub === name);
    });
    var kinds = { sched: 'sched', lock: 'lock', anomaly: 'anomaly' };
    var keys = Object.keys(TE.PRESETS).filter(function (k) {
      return TE.PRESETS[k].kind === kinds[name];
    });
    el.preset.innerHTML = keys.map(function (k) {
      return '<option value="' + k + '">' + TE.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = keys[0];

    el.levelWrap.style.display = (name === 'anomaly') ? '' : 'none';
    el.lockPanel.style.display = (name === 'lock') ? '' : 'none';
    el.stripWrap.style.display = (name === 'sched') ? '' : 'none';
    el.anomalySide.style.display = (name === 'anomaly') ? '' : 'none';
    el.graphTitle.textContent = name === 'sched' ? '前趋图'
      : (name === 'lock' ? '等待图' : '隔离级别矩阵');
    rebuild();
  }

  function init() {
    el = {
      preset: q('txPreset'), desc: q('txDesc'), levelSel: q('txLevel'), levelWrap: q('txLevelWrap'),
      speed: q('txSpeedRange'), speedVal: q('txSpeedVal'),
      run: q('txRun'), step: q('txStep'), reset: q('txReset'),
      canvas: q('txCanvas'), graphTitle: q('txGraphTitle'),
      strip: q('txStrip'), stripWrap: q('txStripWrap'),
      lockPanel: q('txLockPanel'), anomalySide: q('txAnomalySide'),
      verdict: q('txVerdict'), log: q('txLog'), note: q('txNote'),
      progress: q('txProgress'), badge: q('txBadge')
    };
    if (!el.preset) return false;

    el.levelSel.innerHTML = TE.LEVELS.map(function (lv) {
      return '<option value="' + lv.key + '">' + lv.key + '　' + lv.name + '</option>';
    }).join('');
    el.levelSel.value = 'RC';

    player = new root.DbPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    Array.prototype.forEach.call(document.querySelectorAll('#view-txn .subtab'), function (b) {
      b.addEventListener('click', function () { setSub(b.dataset.sub); });
    });
    el.preset.addEventListener('change', rebuild);
    el.levelSel.addEventListener('change', function () { curLevel = el.levelSel.value; rebuild(); });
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

    setSub('sched');
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.DbPages = root.DbPages || {};
  root.DbPages.txn = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

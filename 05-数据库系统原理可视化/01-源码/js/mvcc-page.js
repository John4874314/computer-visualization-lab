/**
 * ============================================================================
 * 页面控制器：MVCC 与日志恢复
 * ============================================================================
 * 两个子标签：
 *   ① 版本链与 Read View
 *      Canvas 画一条「事务 id 数轴」：把 min_trx_id / max_trx_id 的区间框出来，
 *      m_ids 里的活跃事务打红点，再把版本链上每个版本按它的 trxId 摆到轴上。
 *      一眼就能看出某个版本为什么可见、某个为什么不可见。
 *      下方是版本链本体（新版本在上）和当前快照的四个字段。
 *   ② WAL 与 ARIES
 *      四个格子（日志缓冲区 / 日志文件 / 缓冲池 / 磁盘）并排，逐步看它们怎么变；
 *      恢复阶段再补上事务表 TT、脏页表 DPT、逐条日志。
 *      Canvas 画「数据项在各处的值」对比：缓冲池 / 磁盘 / 恢复后，三根柱子一组。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.DbUtil;
  var C = U.COLOR;
  var ME = root.MvccEngine;

  var el = {};
  var player = null;
  var out = null;
  var sub = 'mvcc';
  var lastView = null;         /* 最近一次 Read View，用来给版本链做可见性判定 */
  /* 最近一次拿到的「已落盘日志」。
     恢复阶段的帧不带 logDisk（它们只关心 TT / DPT / 磁盘页），
     但日志文件并不会因此消失 —— 所以这里记下来继续显示。
     否则恢复跑完那一刻，界面会显示「日志文件还是空的」，那是句错话。 */
  var lastLogDisk = null;
  /* 恢复过程中累积下来的 CLR（补偿日志记录）。
     引擎只在「正在撤销」的帧上带 frame.clr，到 done 帧只剩 clrCount ——
     但 CLR 写进日志就是持久的，所以这里自己攒一份，别让它在末帧消失。 */
  var clrs = [];
  var clrSeen = {};
  /* 最近一次「快照读」的判定链。写/提交帧没有判定链，但要继续显示上一次的，
     否则停在提交帧上会看到一张空的「可见性判定明细」卡片。 */
  var lastTrace = null;

  function q(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  var KIND_ZH = {
    dirty: '脏读', nonRepeatable: '不可重复读', phantom: '幻读'
  };

  /* ======================================================================
   * ① Read View 数轴（Canvas）
   * ==================================================================== */
  function drawViewAxis(frame) {
    var H = 240;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    var view = frame.view || lastView;
    var table = frame.table || {};
    var item = Object.keys(table)[0];
    if (!view || !item) {
      U.text(ctx, '还没有建立过快照 —— 先走到第一次「快照读」那一步。',
        W / 2, H / 2, { size: 12, color: C.mute, align: 'center' });
      return;
    }

    var chain = table[item].versions;
    var maxId = Math.max(view.max, chain[0] ? chain[0].trxId + 1 : 1, 4);
    var lo = 0, hi = maxId;
    var left = 56, right = W - 40;
    var axisY = 128;
    function X(id) { return left + (id - lo) / Math.max(1, hi - lo) * (right - left); }

    /* 区间框：min ~ max 之间是「不确定区」，要靠 m_ids 进一步判断 */
    var x1 = X(view.min), x2 = X(view.max);
    if (x2 > x1) {
      ctx.save();
      ctx.fillStyle = '#fef9c3';
      ctx.fillRect(x1, axisY - 46, x2 - x1, 30);
      ctx.restore();
      U.text(ctx, 'm_ids 区间（要逐个查）', (x1 + x2) / 2, axisY - 54,
        { size: 10, align: 'center', color: '#a16207' });
    }

    /* 数轴 */
    U.line(ctx, X(0), axisY, X(maxId), axisY, C.border2, 1.5);
    for (var i = 0; i <= maxId; i++) {
      var onActive = view.m_ids.indexOf(i) >= 0;
      var isCreator = i === view.creator;
      var color = isCreator ? C.brand : (onActive ? C.danger : C.mute);
      U.line(ctx, X(i), axisY - 5, X(i), axisY + 5, color, onActive || isCreator ? 2.4 : 1);
      U.text(ctx, i === 0 ? '0\n(初始)' : String(i), X(i), axisY + 20,
        { size: 11, mono: true, align: 'center', weight: onActive || isCreator ? '700' : '',
          color: color });
      if (isCreator) {
        U.text(ctx, 'creator', X(i), axisY + 36, { size: 9, align: 'center', color: C.brand });
      } else if (onActive) {
        U.text(ctx, '活跃', X(i), axisY + 36, { size: 9, align: 'center', color: C.danger });
      }
    }

    /* min / max 竖线 */
    U.line(ctx, x1, axisY - 50, x1, axisY - 10, C.warn, 1.6, [4, 3]);
    U.line(ctx, x2, axisY - 50, x2, axisY - 10, C.warn, 1.6, [4, 3]);
    U.text(ctx, 'min ' + view.min, x1, axisY - 60, { size: 10, align: 'center', color: '#a16207', mono: true });
    U.text(ctx, 'max ' + view.max, x2, axisY - 60, { size: 10, align: 'center', color: '#a16207', mono: true });

    /* 版本链上的版本按 trxId 摆上去 */
    var placed = {};
    chain.forEach(function (v, ci) {
      var k = String(v.trxId);
      var stack = placed[k] || 0;
      placed[k] = stack + 1;
      var x = X(v.trxId);
      var y = axisY - 92 - stack * 26;
      var r = ME.checkVersion(v, view);
      var c = r.visible ? C.ok : C.danger;
      ctx.save();
      ctx.fillStyle = r.visible ? C.okSoft : '#fff1f2';
      ctx.strokeStyle = c;
      ctx.lineWidth = 1.6;
      U.roundRect(ctx, x - 34, y - 11, 68, 22, 5);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      U.text(ctx, item + '=' + v.value, x, y, { size: 10.5, mono: true, align: 'center',
        weight: '700', color: r.visible ? '#047857' : '#b91c1c' });
      U.line(ctx, x, y + 11, x, axisY - 6, c, 1, [3, 3]);
    });

    U.text(ctx, '快照：m_ids = [' + view.m_ids.join(',') + ']　min = ' + view.min +
      '　max = ' + view.max + '　creator = T' + view.creator,
      8, 16, { size: 11, weight: '700', mono: true });
    U.text(ctx, '左边（< min）一律可见，右边（≥ max）一律不可见，中间那段要去 m_ids 里查',
      8, 34, { size: 10, color: C.mute });
    U.text(ctx, '绿色 = 该快照可见（会读到），红色 = 不可见（要沿链继续往下找）',
      8, H - 10, { size: 10, color: C.mute });
  }

  /* ======================================================================
   * ① 版本链本体（DOM）
   * ==================================================================== */
  function renderChain(frame) {
    var table = frame.table || {};
    var items = Object.keys(table);
    if (!items.length) { el.chain.innerHTML = '<div class="empty-note">没有数据。</div>'; return; }
    var item = items[0];
    var chain = table[item].versions;
    var view = frame.view || lastView;

    var rows = chain.map(function (v, i) {
      var r = view ? ME.checkVersion(v, view) : { visible: true, short: '（还没有快照）' };
      var cls = 'chain-row' + (r.visible ? ' visible' : ' invisible');
      return '<div class="' + cls + '">' +
        '<span class="cr-ver">第 ' + (i + 1) + ' 版</span>' +
        '<span class="cr-val">' + esc(item) + ' = ' + esc(v.value) + '</span>' +
        '<span class="txn-chip ' + (/^[1-4]$/.test(String(v.trxId)) ? 'txn-t' + v.trxId : 'txn-t1') + '">' +
        (v.trxId === 0 ? '史前' : 'T' + v.trxId) + '</span>' +
        (i === 0 ? '<span class="pn-badge">链首（最新）</span>' : '') +
        '<span class="cr-why">' + (r.visible ? '✔ 可见 —— ' : '✘ 不可见 —— ') + esc(r.short) + '</span>' +
        '</div>';
    });
    el.chain.innerHTML = '<div class="chain-list">' + rows.join('') + '</div>' +
      '<div class="note-line" style="margin-top:10px">' +
      '链首是<b>最新</b>版本，越往下越旧。读的时候从链首开始一格一格问：「这个版本对我可见吗」，' +
      '第一个说「可见」的就是答案。所以同一条记录，不同事务能同时拿到不同的值，' +
      '而且每个值都「正确」—— 因为各自站在不同的时刻。</div>';
  }

  function renderTxns(frame) {
    var view = frame.view || lastView;
    el.txns.innerHTML = (frame.txns || []).map(function (t) {
      var st = { running: '运行中', committed: '已提交', aborted: '已回滚' }[t.state] || t.state;
      var cls = t.state === 'committed' ? 'ok' : (t.state === 'aborted' ? 'bad' : 'run');
      var v = t.view;
      return '<div class="txn-card">' +
        '<div class="txn-head">' +
        '<span class="txn-chip ' + (/^[1-4]$/.test(String(t.id)) ? 'txn-t' + t.id : 'txn-t1') + '">' +
        esc(t.name) + '</span>' +
        '<span class="badge ' + (t.level === 'RR' ? 'purple' : 'blue') + '">' + t.level + '</span>' +
        '<span class="tx-state ' + cls + '">' + st + '</span>' +
        '<span style="margin-left:auto;font-family:var(--mono);font-size:11px;color:var(--text-mute)">id ' +
        t.id + '</span></div>' +
        (v
          ? '<div class="txn-view">m_ids [<b>' + v.m_ids.join(',') + '</b>]　min <b>' + v.min +
            '</b>　max <b>' + v.max + '</b>　creator <b>' + v.creator + '</b></div>'
          : '<div class="txn-view" style="color:var(--text-mute)">还没有快照（第一次快照读时才建）</div>') +
        '</div>';
    }).join('');
  }

  /* ======================================================================
   * ② 四个格子 + 日志 + TT/DPT
   * ==================================================================== */
  function cellBox(name, obj, hint, accent) {
    if (!obj) return '';
    var keys = Object.keys(obj);
    var body = keys.length
      ? keys.map(function (k) {
        var v = obj[k];
        var shown = (typeof v === 'object' && v !== null)
          ? (Array.isArray(v) ? '共 ' + v.length + ' 条' : JSON.stringify(v))
          : String(v);
        return '<div class="cell-row"><span class="ck">' + esc(k) + '</span>' +
          '<span class="cv">' + esc(shown) + '</span></div>';
      }).join('')
      : '<div class="cell-empty">空</div>';
    return '<div class="cell-box' + (accent ? ' ' + accent : '') + '">' +
      '<div class="cell-head">' + esc(name) + '</div>' + body +
      '<div class="cell-hint">' + esc(hint) + '</div></div>';
  }

  function renderCells(frame) {
    var logBuf = frame.logBuf;
    var logDisk = frame.logDisk;
    if (logBuf && logDisk) {
      /* 崩溃前：四个格子 */
      var bufObj = {}, diskObj = {}, pageObj = {};
      logBuf.forEach(function (r) { bufObj['LSN ' + r.lsn] = r.type + (r.t ? ' ' + r.t : ''); });
      logDisk.forEach(function (r) { diskObj['LSN ' + r.lsn] = r.type + (r.t ? ' ' + r.t : ''); });
      Object.keys(frame.pages || {}).forEach(function (k) {
        pageObj[k] = frame.pages[k] + (frame.dirty && frame.dirty[k] !== undefined ? '（脏）' : '');
      });
      var diskPageObj = {};
      Object.keys(frame.disk || {}).forEach(function (k) { diskPageObj[k] = frame.disk[k]; });
      el.cells.innerHTML =
        cellBox('日志缓冲区（崩溃会丢）', bufObj, '还在内存里，没 fsync', 'warn') +
        cellBox('日志文件（已落盘）', diskObj, '这才是「事实」', 'ok') +
        cellBox('缓冲池（崩溃会丢）', pageObj, '内存里的数据页', 'warn') +
        cellBox('磁盘数据页（已落盘）', diskPageObj, '只是日志的一个缓存', 'ok');
    } else {
      /* 恢复阶段：TT / DPT */
      var tt = frame.tt, dpt = frame.dpt;
      if (tt || dpt) {
        var ttObj = {};
        Object.keys(tt || {}).forEach(function (k) {
          ttObj[k] = (ME.TXN_STATE[tt[k].state] || tt[k].state) + ' · lastLsn ' + tt[k].lastLsn;
        });
        var dptObj = {};
        Object.keys(dpt || {}).forEach(function (k) { dptObj[k] = 'recLSN ' + dpt[k]; });
        el.cells.innerHTML =
          cellBox('事务表 TT', ttObj, '崩溃时谁还活着', 'ok') +
          cellBox('脏页表 DPT', dptObj, '哪些页改了还没落盘', 'warn') +
          cellBox('Undo 名单', (function () {
            var o = {};
            (frame.undoList || []).forEach(function (t, i) { o['第 ' + (i + 1) + ' 个'] = t; });
            return o;
          })(), '崩溃时还没提交的事务', 'warn') +
          cellBox('Redo 起点', frame.redoStart !== undefined
            ? { 'LSN': frame.redoStart } : null, 'min(DPT 里所有 recLSN)', 'ok');
      } else if (frame.disk) {
        /* 恢复后段的帧没有 TT / DPT 的视角，但磁盘上的值就是最终答案 ——
           单列一格，总比留一张「这一步没有状态快照」的空卡强。 */
        var dNow = {};
        Object.keys(frame.disk).forEach(function (k) { dNow[k] = frame.disk[k]; });
        el.cells.innerHTML = cellBox('磁盘数据页（此刻）', dNow,
          frame.phase === 'done' ? '恢复结束，这就是最终结果'
            : '重做正在把这些值写回数据页', 'ok');
      } else {
        el.cells.innerHTML = '<div class="empty-note">这一步没有状态快照。</div>';
      }
    }
  }

  function renderLogList(frame) {
    /* ① 先把本帧产生的 CLR 攒下来。
       CLR 是恢复过程中写进日志的补偿记录，一旦写入就是持久的，
       不该在后面的帧里消失 —— 但引擎只在「正在撤销」的那几帧带 frame.clr，
       到 done 帧只剩一个 clrCount。所以这里自己累积一份。
       注意必须放在下面那个提前 return 之前，否则日志为空的算例会把它吞掉。 */
    if (frame.clr && !clrSeen[frame.clr.lsn]) {
      clrSeen[frame.clr.lsn] = true;
      clrs.push({ lsn: frame.clr.lsn, item: frame.clr.item, to: frame.clr.to,
        undoNextLsn: frame.clr.undoNextLsn, t: frame.t });
    }

    /* ② 日志文件。恢复阶段的帧不带 logDisk（它们只讲 TT / DPT / 磁盘页），
       但日志文件一直存在 —— 沿用上一次拿到的，别报「还是空的」。
       （walNoWal 那个反例算例的日志确实一条都没落盘，那时显示空是对的。） */
    if (frame.logDisk) lastLogDisk = frame.logDisk;
    var log = lastLogDisk;
    var html = '';
    if (!log || !log.length) {
      html = '<div class="empty-note">日志文件还是空的。</div>';
    } else {
      var cur = frame.lsn;
      html = log.map(function (r) {
        var cls = 'log-line';
        if (cur !== undefined && r.lsn === cur) {
          if (frame.kind === 'redo') cls += ' redo';
          else if (frame.kind === 'undo') cls += ' undo';
          else cls += ' ana';
        }
        var body = '';
        if (r.type === 'update') body = r.item + '：' + r.old + ' → ' + r.new;
        else if (r.type === 'ckpt') body = 'TT ' + (r.active || []).length + ' 项，DPT ' +
          Object.keys(r.dpt || {}).length + ' 项';
        else if (r.type === 'clr') body = '补偿 ' + r.item + ' → ' + r.new + '，下一步撤 LSN ' + r.undoNextLsn;
        else body = '—';
        return '<div class="' + cls + '">' +
          '<span class="lg-lsn">' + r.lsn + '</span>' +
          '<span class="lg-type">' + esc(r.type) + '</span>' +
          '<span class="lg-txn">' + esc(r.t || '') + '</span>' +
          '<span class="lg-body">' + esc(body) + '</span></div>';
      }).join('');
    }

    /* ③ 把累积下来的 CLR 接在后面 —— 它们是恢复阶段新写进日志的记录 */
    clrs.forEach(function (c) {
      html += '<div class="log-line undo">' +
        '<span class="lg-lsn">' + c.lsn + '</span>' +
        '<span class="lg-type">clr</span>' +
        '<span class="lg-txn">' + esc(c.t || '') + '</span>' +
        '<span class="lg-body">补偿 ' + esc(c.item) + ' → ' + esc(c.to) +
        (c.undoNextLsn === undefined ? '' : '，下一步撤 LSN ' + c.undoNextLsn) +
        '</span></div>';
    });

    el.logList.innerHTML = html;
  }

  /* ======================================================================
   * ② 值对比柱（Canvas）
   * ==================================================================== */
  function drawValues(frame) {
    /* H 与 top 的取值有个坑：标题(y=16)、说明(y=32)、柱顶值标签(y=top-9)
       三者都在 canvas 上半部。top=46 时柱顶标签落在 y=37，
       正好压在那行说明文字上 —— 截图里会出现「100 100」盖住文字的样子。
       把 top 抬到 64、H 加到 226，柱高不变而三者互不相犯。 */
    var H = 226;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    var pool = frame.pages || frame.disk || {};
    var diskV = frame.disk || {};
    var after = (frame.kind === 'undo' || frame.kind === 'undo-sum' || frame.kind === 'done')
      ? frame.disk : null;

    var items = Object.keys(diskV).length ? Object.keys(diskV) : Object.keys(pool);
    if (!items.length) { el.canvas.getContext('2d'); return; }

    /* 值 → 柱高：用相对比例（同一个 item 的三根柱里最大的当满格） */
    var top = 64, bot = H - 42;
    var groups = items.length;
    var gw = (W - 40) / groups;

    U.text(ctx, '数据项在各处的值', 8, 16, { size: 11.5, weight: '700' });
    U.text(ctx, '同一个数据项，内存里和磁盘上可能不一样 —— WAL 要保证的是「日志先走一步」',
      8, 32, { size: 10, color: C.mute });

    items.forEach(function (it, gi) {
      var gx = 20 + gi * gw;
      var bars = [
        { label: '缓冲池', v: pool[it], color: C.brand },
        { label: '磁盘', v: diskV[it], color: C.mute }
      ];
      if (after) bars.push({ label: '恢复后', v: after[it], color: C.ok });
      var bw = Math.min(44, (gw - 20) / bars.length - 8);
      var maxV = Math.max.apply(null, bars.map(function (b) { return Number(b.v) || 0; })) || 1;

      bars.forEach(function (b, bi) {
        var x = gx + bi * (bw + 8);
        var val = Number(b.v);
        var h = isNaN(val) ? 0 : U.clamp(val / maxV * (bot - top), 0, bot - top);
        var y = bot - h;
        ctx.save();
        ctx.fillStyle = b.color;
        ctx.globalAlpha = 0.82;
        U.roundRect(ctx, x, y, bw, Math.max(2, h), 4);
        ctx.fill();
        ctx.restore();
        U.text(ctx, String(b.v), x + bw / 2, y - 9,
          { size: 10.5, mono: true, align: 'center', weight: '700', color: C.text });
        U.text(ctx, b.label, x + bw / 2, bot + 12,
          { size: 9.5, align: 'center', color: C.mute });
      });
      U.text(ctx, it, gx + (bars.length * (bw + 8)) / 2 - 4, bot + 26,
        { size: 12, weight: '700', align: 'center', mono: true });
    });

    U.text(ctx, '0', 8, bot + 1, { size: 9, color: C.mute, mono: true });
    U.line(ctx, 14, bot, W - 12, bot, C.border2, 1);
  }

  /* ======================================================================
   * 渲染分发
   * ==================================================================== */
  function render(frame, idx, total) {
    if (!frame) return;

    if (out.kind === 'mvcc') {
      if (frame.view) lastView = frame.view;
      drawViewAxis(frame);
      renderChain(frame);
      renderTxns(frame);
      el.cells.innerHTML = '';
      el.logList.innerHTML = '';
      el.sideGroups.style.display = 'none';
      el.mvccGroups.style.display = '';
      renderTrace(frame);
      renderMvccVerdict(frame);
    } else {
      drawValues(frame);
      renderCells(frame);
      renderLogList(frame);
      el.mvccGroups.style.display = 'none';
      el.sideGroups.style.display = '';
      renderRecoverySide(frame);
    }

    el.note.innerHTML = '<strong>' + esc(frame.action) + '</strong><br>' +
      esc(frame.detail || '').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
    el.progress.textContent = (idx + 1) + ' / ' + total;
    el.badge.textContent = frame.kind;
    el.badge.className = 'badge ' +
      ({ crash: 'red', redo: 'green', undo: 'red', clr: 'orange', done: 'green',
        block: 'orange', commit: 'green' }[frame.kind] || 'blue');
    renderSteps();
  }

  /* 步骤日志 —— 与其它三个页面同一套写法：按时间倒序，最新在最上面 */
  function renderSteps() {
    if (!el.steps) return;
    var back = [];
    for (var i = player.idx; i >= 0 && back.length < 18; i--) {
      var f = player.frames[i];
      back.push('<div class="ev-row' + (i === player.idx ? ' cur' : '') + '">' +
        '<span class="ev-t">' + String(f.step).padStart(2, '0') + '</span>' +
        '<span class="ev-c"><b>' + esc(f.action) + '</b></span></div>');
    }
    el.steps.innerHTML = back.join('');
  }

  /* MVCC 模式下的「阶段判定」。
     WAL 模式那一栏由 renderRecoverySide 负责；MVCC 模式原本没人写，
     于是那张卡片在「快照读」标签下一直是空的。这里按帧的 kind 给一句判语。 */
  var MVCC_VERDICT = {
    init: '初始状态：还没有事务开始，版本链上只有最原始的那一版。',
    begin: '事务开始 —— 注意此刻还没建 Read View，它要到第一次快照读时才建立。',
    read: '快照读：沿版本链从链首往下扫，第一个判为「可见」的版本就是答案。全程不加锁，所以永不阻塞。',
    write: '写操作在链首挂一个新版本，并记下自己的事务 id 与回滚指针。',
    commit: '事务提交：它写的版本从这一刻起，对「之后才建快照」的事务都可见了。',
    rollback: '事务回滚：它写的那些版本会被标记为不可用，别的事务永远看不到。',
    currentRead: '当前读：不走可见性判定，直接读链首最新值，并且要加行锁 —— 所以它可能被别人的未提交写挡住。',
    block: '被挡住了：链首那个版本属于一个还没提交的事务，当前读必须等它结束。',
    verdict: '这一步给出结论。'
  };

  function renderMvccVerdict(frame) {
    var txt = MVCC_VERDICT[frame.kind] || '这一步没有额外的判定。';
    /* 带了判定链的帧，补一句「问了几个、第几个命中」 */
    if (frame.trace && frame.trace.length) {
      var hit = -1;
      for (var i = 0; i < frame.trace.length; i++) {
        if (frame.trace[i].visible) { hit = i + 1; break; }
      }
      txt += '　本次沿链问了 <b>' + frame.trace.length + '</b> 个版本，' +
        (hit > 0 ? '第 <b>' + hit + '</b> 个判为可见。' : '没有一个可见（读到的是空）。');
    }
    el.verdict.className = 'verdict ' +
      (frame.kind === 'block' ? 'warn' : (frame.kind === 'commit' ? 'ok' : 'neutral'));
    el.verdict.innerHTML = txt;
  }

  /* 逐格判定明细。
     判定链只出现在「快照读」的帧上，其它帧（写、提交、被挡）没有 ——
     若直接清空，用户停在提交帧上会看到一张空卡片。
     所以沿用最近一次快照读的判定链，并在标题里注明是「沿用」。 */
  function renderTrace(frame) {
    var has = !!(frame.trace && frame.trace.length);
    if (has) lastTrace = frame.trace;
    var tr = has ? frame.trace : lastTrace;
    if (!tr || !tr.length) {
      el.trace.innerHTML = '<div class="empty-note">还没有发生过快照读，所以没有可见性判定可看。</div>';
      return;
    }
    el.trace.innerHTML = '<div class="sub-title">完整判定链（从上往下逐格问）' +
      (has ? '' : '<span style="font-weight:400;color:var(--text-mute)">· 沿用最近一次快照读</span>') +
      '</div>' +
      '<table class="tbl"><thead><tr><th>#</th><th>版本</th><th>判定</th><th>结论</th></tr></thead><tbody>' +
      tr.map(function (x, i) {
        return '<tr class="' + (x.visible ? 'ok-row' : 'bad-row') + '">' +
          '<td class="num">' + (i + 1) + '</td>' +
          '<td class="num">T' + x.trxId + ' → ' + x.value + '</td>' +
          '<td class="txt">' + esc(x.short) + '</td>' +
          '<td class="txt"><b>' + (x.visible ? '✔ 可见' : '✘ 不可见') + '</b></td></tr>';
      }).join('') + '</tbody></table>';
  }

  /* 恢复阶段的侧栏：TT/DPT/Undo 名单 + 阶段提示 */
  function renderRecoverySide(frame) {
    var phase = frame.phase || (frame.kind === 'init' ? 'before' : '');
    var txt = {
      analysis: '阶段一 Analysis：只重建 TT 和 DPT，**不改任何数据**。',
      redo: '阶段二 Redo：从最小的 recLSN 开始把更新全部重放，**连未提交事务的也重放** —— ' +
        '先把数据库还原到崩溃那一瞬间。',
      undo: '阶段三 Undo：按 prevLsn 链反向撤销所有未提交事务，每撤一条写一条 CLR。',
      done: '恢复完成。此时库里应当恰好是「崩溃前所有已提交事务的修改」。'
    }[phase] || (frame.kind === 'crash'
      ? '崩溃发生了：内存里的一切（日志缓冲区、缓冲池）瞬间蒸发，只剩下磁盘上的东西 —— ' +
        '已落盘的日志和已落盘的数据页。'
      : '崩溃前：盯住四个格子，注意每一次刷盘动作有没有违反 WAL。');
    el.verdict.className = 'verdict ' +
      (phase === 'done' ? 'ok' : (frame.kind === 'crash' ? 'danger' : 'neutral'));
    el.verdict.innerHTML = esc(txt).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  function rebuild() {
    out = ME.run(el.preset.value, {});
    lastView = null;
    lastLogDisk = null;
    clrs = [];
    clrSeen = {};
    lastTrace = null;
    player.load(out.frames);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    var p = ME.PRESETS[el.preset.value];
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

  function setSub(name) {
    sub = name;
    Array.prototype.forEach.call(document.querySelectorAll('#view-mvcc .subtab'), function (b) {
      b.classList.toggle('active', b.dataset.sub === name);
    });
    var want = (name === 'mvcc') ? 'mvcc' : 'wal';
    var keys = Object.keys(ME.PRESETS).filter(function (k) {
      return ME.PRESETS[k].kind === want;
    });
    el.preset.innerHTML = keys.map(function (k) {
      return '<option value="' + k + '">' + ME.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = keys[0];
    el.graphTitle.textContent = (want === 'mvcc') ? '快照数轴与版本位置' : '数据项在各处的值';
    rebuild();
  }

  function init() {
    el = {
      preset: q('mvPreset'), desc: q('mvDesc'),
      speed: q('mvSpeedRange'), speedVal: q('mvSpeedVal'),
      run: q('mvRun'), step: q('mvStep'), reset: q('mvReset'),
      canvas: q('mvCanvas'), graphTitle: q('mvGraphTitle'),
      chain: q('mvChain'), txns: q('mvTxns'), trace: q('mvTrace'),
      cells: q('mvCells'), logList: q('mvLogList'),
      mvccGroups: q('mvMvccGroups'), sideGroups: q('mvSideGroups'),
      steps: q('mvSteps'),
      verdict: q('mvVerdict'), note: q('mvNote'),
      progress: q('mvProgress'), badge: q('mvBadge')
    };
    if (!el.preset) return false;

    player = new root.DbPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    Array.prototype.forEach.call(document.querySelectorAll('#view-mvcc .subtab'), function (b) {
      b.addEventListener('click', function () { setSub(b.dataset.sub); });
    });
    el.preset.addEventListener('change', rebuild);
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

    setSub('mvcc');
    el.speedVal.textContent = el.speed.value + '%';
    return true;
  }

  root.DbPages = root.DbPages || {};
  root.DbPages.mvcc = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 页面控制器：中间代码与优化
 * ============================================================================
 * 画布按阶段分两种画法：
 *   源码 / 四元式 / 优化  → 代码清单（带行号，当前那条加粗）
 *   基本块 / 控制流 / 支配 / 循环 → 控制流图（块内部直接显示指令）
 *
 * 控制流图这块是自己算坐标的，没用那个通用的圆形分层布局 —— 基本块的
 * 宽高都由「块里有几条指令」决定，是扁长的矩形而不是圆点，硬套圆布局
 * 会挤成一团。所以这里单独写了一个「按 BFS 分层、层内横排、层高随内容变」
 * 的布局；回边（指向更早的层）走右侧的弧线，避免和向下的边缠在一起。
 *
 * 「这一趟改了什么」只在优化阶段有内容：引擎会逐条报出「哪条指令、
 * 改前什么样、改后什么样、用的哪条规则」，页面照抄即可 ——
 * 优化的可信度全靠这个可追溯性。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var IE = root.IrEngine;

  var esc = U.esc;
  var md = U.md;

  var el = {};
  var player = null;
  var out = null;

  function q(id) { return document.getElementById(id); }

  /* 四元式的着色：等号左边（被写的那一个）加粗，goto 的标签用另一种颜色 */
  function quadHtml(qq) {
    var t = qq.text || '';
    var m = /^([^=]+?)\s*=\s*(.*)$/.exec(t);
    if (m) {
      return '<span class="rt">' + esc(m[1]) + '</span> = ' + esc(m[2]);
    }
    var g = /^(.*?)(goto\s+)(\S+)$/.exec(t);
    if (g) return esc(g[1]) + '<span class="op">' + esc(g[2]) + '</span><span class="cm">' + esc(g[3]) + '</span>';
    if (qq.op === 'ret') return 'return <span class="rt">' + esc(qq.a1) + '</span>';
    return esc(t);
  }

  /* ======================================================================
   * 控制流图布局
   * ==================================================================== */
  function blockIndexOf(blocks, qi) {
    for (var i = 0; i < blocks.length; i++) {
      if (qi >= blocks[i].start && qi <= blocks[i].end) return blocks[i].id;
    }
    return -1;
  }

  function cfgLayout(blocks, quads, succ, availW) {
    var lineH = 15;
    var headH = 20;
    var gapY = 34;

    /* BFS 分层：层号 = 从入口块出发的最短边数。
       回边不会把层号推大，所以带环的图也能画完。 */
    var layer = {}, byLayer = {};
    blocks.forEach(function (b) { layer[b.id] = -1; });
    if (blocks.length) {
      layer[blocks[0].id] = 0;
      var que = [blocks[0].id];
      while (que.length) {
        var cur = que.shift();
        (succ[cur] || []).forEach(function (nb) {
          if (layer[nb] === undefined || layer[nb] < 0) { layer[nb] = layer[cur] + 1; que.push(nb); }
        });
      }
    }
    blocks.forEach(function (b) {
      if (layer[b.id] < 0) layer[b.id] = 0;
      var k = layer[b.id];
      if (!byLayer[k]) byLayer[k] = [];
      byLayer[k].push(b);
    });
    var maxLayer = 0;
    Object.keys(byLayer).forEach(function (k) { maxLayer = Math.max(maxLayer, Number(k)); });

    var widest = 1;
    Object.keys(byLayer).forEach(function (k) { widest = Math.max(widest, byLayer[k].length); });

    var boxW = Math.max(108, Math.min(210, (availW - 20) / widest - 22));
    var gapX = 22;

    function heightOf(b) {
      return headH + (b.end - b.start + 1) * lineH + 6;
    }
    var layerH = [];
    Object.keys(byLayer).forEach(function (k) {
      var h = 0;
      byLayer[k].forEach(function (b) { h = Math.max(h, heightOf(b)); });
      layerH[Number(k)] = h;
    });

    var pos = {}, W = 0;
    var y = 16;
    for (var L = 0; L <= maxLayer; L++) {
      var arr = byLayer[L] || [];
      var totalW = arr.length * boxW + (arr.length - 1) * gapX;
      W = Math.max(W, totalW);
      var x = 12;
      arr.forEach(function (b) {
        pos[b.id] = { x: x, y: y, w: boxW, h: heightOf(b), layer: L };
        x += boxW + gapX;
      });
      y += (layerH[L] || 40) + gapY;
    }
    /* 每个层各自居中 */
    for (var L2 = 0; L2 <= maxLayer; L2++) {
      var arr2 = byLayer[L2] || [];
      if (!arr2.length) continue;
      var totalW2 = arr2.length * boxW + (arr2.length - 1) * gapX;
      var off = (W - totalW2) / 2;
      arr2.forEach(function (b) { pos[b.id].x += off; });
    }

    return { pos: pos, W: W + 24, H: y + 14, boxW: boxW, lineH: lineH, headH: headH, layer: layer };
  }

  /* 每条出边该标什么：看块的最后一条指令到底是什么 */
  function edgeLabels(block, quads, labels, succ, blocks) {
    var last = quads[block.end];
    var res = {};
    var kids = succ[block.id] || [];
    if (!last) return res;
    var tgt = -1;
    if (last.r !== null && last.r !== undefined && labels[last.r] !== undefined) {
      tgt = labels[last.r];
    }
    if (IE.isCondJump(last)) {
      var tb = blockIndexOf(blocks, tgt);
      /* 目标块拿到「条件成立 / 不成立」，另一条边就是落空 */
      var whenTrue = last.op === 'if';
      kids.forEach(function (b) {
        res[b] = (b === tb) ? (whenTrue ? '真' : '假') : (whenTrue ? '假' : '真');
      });
      return res;
    }
    if (IE.isJump(last)) {
      kids.forEach(function (b) { res[b] = '跳转'; });
      return res;
    }
    kids.forEach(function (b) { res[b] = ''; });
    return res;
  }

  /* ======================================================================
   * 画布
   * ==================================================================== */
  function draw(frame) {
    if (!frame) return;
    var hasCfg = !!(frame.blocks && frame.blocks.length &&
      (frame.phase === 'blocks' || frame.phase === 'cfg' ||
       frame.phase === 'dom' || frame.phase === 'loop'));
    return hasCfg ? drawCfg(frame) : drawCode(frame);
  }

  /* ---------- 代码清单 ---------- */
  function drawCode(frame) {
    var quads = frame.quads || [];
    var cur = frame.quadAt;
    var changes = (frame.opt && frame.opt.changes) || [];
    var chgAt = {};
    changes.forEach(function (c) { chgAt[c.qi] = c; });

    var lineH = 20;
    var H = 40 + quads.length * lineH + 26;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx;

    U.text(ctx, frame.phase === 'src' ? '待翻译的源码' : '四元式',
      14, 18, { size: 12, weight: '700', color: C.text });
    U.text(ctx, quads.length + ' 条', p.W - 14, 18,
      { size: 12, mono: true, align: 'right', color: C.mute });

    if (!quads.length) {
      var src = (frame.src || '').split('\n');
      src.forEach(function (s, i) {
        U.text(ctx, String(i + 1).padStart(2, ' '), 14, 46 + i * lineH,
          { size: 11, mono: true, color: C.mute });
        U.text(ctx, s, 40, 46 + i * lineH, { size: 12.5, mono: true, color: C.textDim });
      });
      return;
    }

    quads.forEach(function (qq, i) {
      var y = 40 + i * lineH;
      if (i === cur) {
        ctx.save();
        ctx.fillStyle = C.brand;
        U.roundRect(ctx, 10, y - 9, p.W - 20, lineH - 2, 4);
        ctx.fill();
        ctx.restore();
      } else if (chgAt[i]) {
        ctx.save();
        ctx.fillStyle = '#fef3c7';
        U.roundRect(ctx, 10, y - 9, p.W - 20, lineH - 2, 4);
        ctx.fill();
        ctx.restore();
      }
      var hot = i === cur;
      U.text(ctx, String(i), 22, y, { size: 10.5, mono: true, align: 'right', color: hot ? '#fff' : C.mute });
      U.text(ctx, qq.text, 34, y, {
        size: 12.5, mono: true,
        weight: hot ? '700' : '500',
        color: hot ? '#ffffff' : (chgAt[i] ? '#92400e' : C.textDim)
      });
      if (chgAt[i] && !hot) {
        U.text(ctx, '← ' + chgAt[i].rule, p.W - 14, y,
          { size: 10.5, align: 'right', color: '#b45309' });
      }
    });
  }

  /* ---------- 控制流图 ---------- */
  function drawCfg(frame) {
    var blocks = frame.blocks || [];
    var quads = frame.quads || [];
    var cfg = frame.cfg;
    var succ = cfg ? cfg.succ : null;
    /* succ 还没连完的帧也要能画：按「最后一条是什么指令」临时推一遍 */
    if (!succ) {
      succ = blocks.map(function () { return []; });
    }

    var p0 = U.prepare(el.canvas, 100);
    var lay = cfgLayout(blocks, quads, succ, p0.W);
    var p = U.prepare(el.canvas, lay.H + 46);
    var ctx = p.ctx;

    var hot = -1;
    if (frame.phase === 'blocks') hot = blocks.length ? blocks[blocks.length - 1].id : -1;
    if (frame.phase === 'cfg') {
      var m = /B(\d+)/.exec(frame.title || '');
      if (m) hot = Number(m[1]);
    }
    var loopBody = {};
    var backSet = {};
    if (frame.loops && frame.loops.length) {
      frame.loops.forEach(function (lp) {
        (lp.body || []).forEach(function (b) { loopBody[b] = 1; });
        (lp.backEdges || []).forEach(function (e) { backSet[e.from + '>' + e.to] = 1; });
      });
    }

    /* ---------- 先画边 ---------- */
    blocks.forEach(function (b) {
      var a = lay.pos[b.id];
      if (!a) return;
      var labs = edgeLabels(b, quads, frame.labels || {}, succ, blocks);
      (succ[b.id] || []).forEach(function (tb) {
        var t = lay.pos[tb];
        if (!t) return;
        var back = (lay.layer[tb] <= lay.layer[b.id]);
        var isBack = back && (backSet[b.id + '>' + tb] || true);
        var col = isBack ? '#a78bfa' : C.border2;
        if (hot === b.id) col = isBack ? '#8b5cf6' : C.brand;
        var x1 = a.x + a.w / 2, y1 = a.y + a.h;
        var x2 = t.x + t.w / 2, y2 = t.y;
        if (isBack) {
          /* 回边绕右侧：从块右边出来、往上走、再进目标块右边 */
          var rx = Math.max(a.x + a.w, t.x + t.w) + 16;
          U.line(ctx, a.x + a.w, a.y + a.h / 2, rx, a.y + a.h / 2, col, 1.6);
          U.line(ctx, rx, a.y + a.h / 2, rx, t.y + t.h / 2, col, 1.6);
          U.line(ctx, rx, t.y + t.h / 2, t.x + t.w, t.y + t.h / 2, col, 1.6);
          root.CpLayout.arrowHead(ctx, t.x + t.w, t.y + t.h / 2, Math.PI, col, 6);
          if (labs[tb]) {
            U.text(ctx, labs[tb], rx + 4, (a.y + t.y) / 2, { size: 10, color: col, mono: true });
          }
        } else {
          var yMid = (y1 + y2) / 2;
          U.line(ctx, x1, y1, x1, yMid, col, hot === b.id ? 1.9 : 1.3);
          U.line(ctx, x1, yMid, x2, yMid, col, hot === b.id ? 1.9 : 1.3);
          U.line(ctx, x2, yMid, x2, y2 - 2, col, hot === b.id ? 1.9 : 1.3);
          root.CpLayout.arrowHead(ctx, x2, y2, Math.PI / 2, col, 6);
          if (labs[tb]) {
            U.text(ctx, labs[tb], (x1 + x2) / 2, yMid - 7,
              { size: 10, color: col, mono: true, align: 'center' });
          }
        }
      });
    });

    /* ---------- 再画块 ---------- */
    var dom = frame.dom;
    blocks.forEach(function (b) {
      var r = lay.pos[b.id];
      if (!r) return;
      var isHot = b.id === hot;
      var inLoop = !!loopBody[b.id];
      ctx.save();
      ctx.fillStyle = isHot ? '#eef1fe' : (inLoop ? '#faf5ff' : '#ffffff');
      ctx.strokeStyle = isHot ? C.brand : (inLoop ? '#c4b5fd' : C.border2);
      ctx.lineWidth = isHot ? 2.2 : 1.2;
      U.roundRect(ctx, r.x, r.y, r.w, r.h, 6);
      ctx.fill();
      ctx.stroke();
      /* 头部条 */
      ctx.fillStyle = isHot ? '#c7d2fe' : (inLoop ? '#f3e8ff' : '#f8fafc');
      U.roundRect(ctx, r.x, r.y, r.w, lay.headH, 6);
      ctx.fill();
      ctx.restore();
      U.line(ctx, r.x, r.y + lay.headH, r.x + r.w, r.y + lay.headH, C.border, 1);

      U.text(ctx, 'B' + b.id, r.x + 8, r.y + lay.headH / 2,
        { size: 11.5, mono: true, weight: '700', color: isHot ? C.brandDark : C.dim });
      if (b.label) {
        U.text(ctx, b.label + ':', r.x + 34, r.y + lay.headH / 2,
          { size: 10.5, mono: true, color: '#7c3aed' });
      }
      var tail = '';
      if (dom && dom[b.id]) tail = '|dom|=' + dom[b.id].length;
      U.text(ctx, tail, r.x + r.w - 8, r.y + lay.headH / 2,
        { size: 10, mono: true, align: 'right', color: C.mute });

      for (var i = b.start; i <= b.end && i < quads.length; i++) {
        var y = r.y + lay.headH + 4 + (i - b.start) * lay.lineH + lay.lineH / 2;
        var isCur = i === frame.quadAt;
        U.text(ctx, String(i), r.x + 6, y, { size: 9.5, mono: true, color: C.mute });
        U.text(ctx, quads[i].text, r.x + 24, y, {
          size: 11, mono: true,
          weight: i === b.end ? '700' : '400',
          color: i === b.end ? (isHot ? C.brandDark : C.text) : C.dim
        });
      }
    });

    U.text(ctx, '块内最后一条是控制转移指令（加粗那条）　紫色 = 回边 / 循环体',
      12, lay.H + 24, { size: 11, color: C.mute });
  }

  /* ======================================================================
   * HTML 面板
   * ==================================================================== */
  function renderQuads(frame) {
    var quads = frame.quads || [];
    var cur = frame.quadAt;
    var chgAt = {};
    var dead = {};
    if (frame.opt && frame.opt.changes) {
      frame.opt.changes.forEach(function (c) {
        chgAt[c.qi] = c;
        if (c.rule && /死代码/.test(c.rule)) dead[c.qi] = 1;
      });
    }
    var hint = [];
    if (frame.phase === 'quad') hint.push('正在产出第 ' + cur + ' 条');
    if (frame.opt) hint.push(frame.opt.count + ' 条' + (frame.opt.beforeCount !== frame.opt.count ? '（本轮前 ' + frame.opt.beforeCount + ' 条）' : ''));
    el.quadHint.textContent = hint.join('　');

    el.quads.innerHTML = quads.length ? quads.map(function (qq, i) {
      var cls = 'quad-row';
      if (i === cur) cls += ' cur';
      else if (chgAt[i]) cls += ' changed';
      return '<div class="' + cls + '"><span class="qi">' + i + '</span>' +
        '<span class="qt">' + quadHtml(qq) + '</span>' +
        '<span class="qx">' + (chgAt[i] && i !== cur ? esc(chgAt[i].rule) : (qq.r && IE.isJump(qq) ? '→ ' + esc(qq.r) : '')) +
        '</span></div>';
    }).join('') : '<div class="empty-note">还没有产出任何四元式</div>';
  }

  function renderBlocks(frame) {
    var blocks = frame.blocks;
    var quads = frame.quads || [];
    if (!blocks || !blocks.length) {
      el.blkHint.textContent = '';
      el.blocks.innerHTML = '<div class="empty-note">还没划分基本块</div>';
      return;
    }
    var cfg = frame.cfg;
    var inLoop = {};
    if (frame.loops) {
      frame.loops.forEach(function (lp) { (lp.body || []).forEach(function (b) { inLoop[b] = 1; }); });
    }
    el.blkHint.textContent = blocks.length + ' 个块' +
      (frame.partial ? '（还在切）' : '') +
      (frame.loops && frame.loops.length ? '　' + frame.loops.length + ' 个循环' : '');
    el.blocks.innerHTML = blocks.map(function (b) {
      var lines = [];
      for (var i = b.start; i <= b.end && i < quads.length; i++) {
        lines.push('<div class="ln' + (i === frame.quadAt ? ' hot' : '') + '">' +
          '<span class="i">' + i + '</span><span>' + esc(quads[i].text) + '</span></div>');
      }
      var succ = cfg ? (cfg.succ[b.id] || []) : [];
      return '<div class="blk-box' + (inLoop[b.id] ? ' inLoop' : '') + '">' +
        '<div class="blk-head"><span class="bid">B' + b.id + '</span>' +
        (b.label ? '<span class="bname">' + esc(b.label) + ':</span>' : '') +
        '<span class="brange">指令 ' + b.start + '–' + b.end +
        (succ.length ? '　→ B' + succ.join(', B') : '') + '</span></div>' +
        '<div class="blk-body">' + (lines.join('') || '<div class="ln"><span class="i">·</span><span>（空块）</span></div>') + '</div></div>';
    }).join('');
  }

  function renderChanges(frame) {
    var opt = frame.opt;
    if (!opt) {
      el.chgHint.textContent = '';
      el.changes.innerHTML = '<div class="empty-note">还没到优化阶段</div>';
      return;
    }
    el.chgHint.textContent = '第 ' + opt.round + ' 轮 · ' + (opt.passName || '准备中') +
      '　' + opt.count + ' 条';
    if (!opt.changes || !opt.changes.length) {
      el.changes.innerHTML = '<div class="verdict neutral" style="margin:0">这一趟没有改动。' +
        (opt.passName ? '「' + esc(opt.passName) + '」这一趟空跑 —— 说明这一段代码里没有它能下手的地方。' : '') +
        '</div>';
      return;
    }
    el.changes.innerHTML = opt.changes.map(function (c) {
      return '<div class="chg-row"><span class="ci">' + c.qi + '</span><div>' +
        '<span class="chg-before">' + esc(c.before) + '</span>' +
        '<span style="color:var(--text-mute)"> → </span>' +
        '<span class="chg-after">' + esc(c.after) + '</span>' +
        '<div class="chg-rule">' + esc(c.rule) + '</div></div></div>';
    }).join('');
  }

  function renderStats(frame) {
    var r = out.result;
    var vals = [
      ['原始四元式', r.quads === undefined ? (frame.quads || []).length : r.quads],
      ['优化后', r.optimized === undefined ? (frame.quads || []).length : r.optimized],
      ['基本块', frame.blocks ? frame.blocks.length : (r.blocks || '—')],
      ['控制流边', frame.cfg ? frame.cfg.succ.reduce(function (s, a) { return s + a.length; }, 0) : (r.edges || '—')],
      ['回边', frame.backEdges ? frame.backEdges.length : (r.backEdges || '—')],
      ['循环', frame.loops ? frame.loops.length : (r.loops || '—')],
      ['临时变量', r.temps === undefined ? '—' : r.temps],
      ['优化轮数', r.optRounds === undefined ? (frame.opt ? frame.opt.round : '—') : r.optRounds],
      ['改动次数', r.optChanges === undefined ? '—' : r.optChanges]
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
    el.inv.innerHTML = head + '<table class="tbl inv-tbl"><tbody>' + rows.map(function (r) {
      var cls = r.skip ? 'skip' : (r.ok ? '' : 'bad');
      var mark = r.skip ? '— 跳过' : (r.ok ? '✔' : '✘');
      return '<tr class="' + cls + '"><td>' + mark + '</td>' +
        '<td style="font-weight:600">' + esc(r.name) + '</td>' +
        '<td style="color:var(--text-mute)">' + md(r.msg) + '</td></tr>';
    }).join('') + '</tbody></table>';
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
    src: C.purple, quad: C.cyan, blocks: C.brand,
    cfg: C.teal, dom: C.pink, loop: C.warn, opt: C.ok
  };

  function renderLegend(frame) {
    var items;
    if (frame.blocks && frame.blocks.length) {
      items = [['#ffffff', '基本块'], ['#faf5ff', '循环体'], ['#a78bfa', '回边'], ['#eef1fe', '当前块']];
    } else {
      items = [['#4f6ef7', '当前这条'], ['#fef3c7', '这一趟改过的']];
    }
    el.legend.innerHTML = items.map(function (it) {
      return '<span class="item"><span class="sw" style="background:' + it[0] +
        ';border:1px solid ' + C.border2 + '"></span>' + esc(it[1]) + '</span>';
    }).join('');
  }

  function render(frame, idx, total) {
    if (!frame) return;
    draw(frame);
    renderQuads(frame);
    renderBlocks(frame);
    renderChanges(frame);
    renderStats(frame);
    renderInv(frame);
    renderLog();
    renderLegend(frame);

    var col = PHASE_COLOR[frame.phase] || C.brand;
    el.phase.innerHTML = '<span class="ph-dot" style="background:' + col + '"></span>' +
      '<span><b>' + md(frame.title) + '</b><br>' +
      '<span style="color:var(--text-mute)">第 ' + frame.phase + ' 阶段</span></span>';
    el.badge.textContent = frame.badge || '';
    el.badge.className = 'badge ' +
      (frame.phase === 'opt' ? 'green' : (frame.phase === 'loop' ? 'purple' : 'blue'));
    el.note.innerHTML = md(frame.note || '');
    el.progress.textContent = (idx + 1) + ' / ' + total;

    var prog = {
      src: '先把源码摆出来，后面每一帧都从这里来',
      quad: '一条语句可能产出好几条四元式',
      blocks: '只在三个地方切：第一条、跳转目标、跳转的下一条',
      cfg: '每条出边都对应「最后一条指令会走去哪」',
      dom: '必经点要一轮轮代到不动点 —— 循环让这件事绕回来了',
      loop: '回边 = 指向自己必经点的边，它划出一个自然循环',
      opt: '每跑一趟就把四元式重写一遍，改动逐条列在下面'
    };
    el.progNote.textContent = prog[frame.phase] || '';
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  function rebuild() {
    out = IE.run(el.preset.value);
    player.load(out.frames);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    var p = IE.PRESETS[el.preset.value];
    el.desc.innerHTML = '<strong>' + esc(p.name) + '</strong><br>' + esc(p.desc || '');
    el.src.textContent = p.src || '';
    el.srcHint.textContent = (p.src || '').split('\n').length + ' 行';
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
      preset: q('irPreset'), desc: q('irDesc'), src: q('irSrc'), srcHint: q('irSrcHint'),
      speed: q('irSpeedRange'), speedVal: q('irSpeedVal'),
      run: q('irRun'), step: q('irStep'), reset: q('irReset'),
      stats: q('irStats'), phase: q('irPhase'), canvas: q('irCanvas'),
      legend: q('irLegend'), progress: q('irProgress'), progNote: q('irProgNote'), badge: q('irBadge'),
      quads: q('irQuads'), quadHint: q('irQuadHint'),
      blocks: q('irBlocks'), blkHint: q('irBlkHint'),
      changes: q('irChanges'), chgHint: q('irChgHint'),
      inv: q('irInv'), log: q('irLog'), note: q('irNote')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(IE.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + IE.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'constFold';

    player = new root.CpPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', function () { rebuild(); });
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

  root.CpPages = root.CpPages || {};
  root.CpPages.ir = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

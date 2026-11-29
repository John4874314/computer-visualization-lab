/**
 * ============================================================================
 * 页面控制器：B+ 树索引
 * ============================================================================
 * 主视图是一棵完整的 B+ 树，由原生 Canvas 自绘：
 *   · 每个节点画成一条「[指针][键][指针][键]…[指针]」的格子带
 *     —— 键的数量永远比指针少一个，这个视觉特征本身就是定义
 *   · 当前查找路径描成橙色，正在比较的那个节点加粗
 *   · 命中的键标绿，被删掉的键位置留一个空心缺口
 *   · 叶子之间用虚线串起来，末端画箭头 —— 这是 B+ 树和 B 树最直观的分水岭
 *
 * 底部三块：逐帧结构自检、统计、步骤日志。
 * 「结构自检」拿的是**每一帧的树快照**，所以它验证的不是最终结果，
 * 而是「整个演化过程中每一步都合法」—— 分裂到一半的中间态也是合法的。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.DbUtil;
  var C = U.COLOR;
  var BE = root.BTreeEngine;

  var el = {};
  var player = null;
  var out = null;
  var lay = null;               /* 当前帧的布局缓存，绘制节点和连线都要用 */

  function q(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* ======================================================================
   * 布局：给每个节点算出 _x（左边缘）和 _w（宽度）
   *   叶子从左往右依次排开；内部节点居中于自己的第一个和最后一个孩子。
   *   居中之后如果和左邻压上了，就往右推一点 —— 只做推、不回退，
   *   保证顺序不变；树很宽时靠 keyW 缩小来兜住，不会溢出画布。
   * ==================================================================== */
  function computeLayout(tree, availW) {
    var rows = [];
    (function walk(n, d) {
      if (!rows[d]) rows[d] = [];
      n._d = d;
      rows[d].push(n);
      (n.children || []).forEach(function (c) { walk(c, d + 1); });
    })(tree, 0);

    var maxKeys = 1;
    rows.forEach(function (r) {
      r.forEach(function (n) { if (n.keys.length > maxKeys) maxKeys = n.keys.length; });
    });

    var leaves = rows[rows.length - 1];
    var nLeaf = Math.max(1, leaves.length);
    /* 键格宽：先按「平均每片叶子的键数」估，再夹到 [13, 30]。
       夹下限是为了还看得清数字，夹上限是为了树不宽时别太松散。 */
    var avgKeys = rows[rows.length - 1].reduce(function (a, n) {
      return a + n.keys.length;
    }, 0) / nLeaf || maxKeys;
    var keyW = Math.round((availW - nLeaf * 12 - 8) / Math.max(1, nLeaf * Math.max(avgKeys, 1.2)));
    keyW = U.clamp(keyW, 13, 30);
    var ptrW = Math.max(4, Math.round(keyW * 0.3));
    function nodeW(n) { return n.keys.length * keyW + 2 * ptrW; }

    var x = 6;
    leaves.forEach(function (lf) {
      lf._w = nodeW(lf);
      lf._x = x;
      x += lf._w + 12;
    });
    for (var d = rows.length - 2; d >= 0; d--) {
      var edge = -Infinity;
      rows[d].forEach(function (n) {
        var cs = n.children || [];
        n._w = nodeW(n);
        var cx = (cs[0]._x + cs[cs.length - 1]._x + cs[cs.length - 1]._w) / 2;
        n._x = cx - n._w / 2;
        if (n._x < edge + 6) n._x = edge + 6;
        edge = n._x + n._w;
      });
    }
    return { rows: rows, keyW: keyW, ptrW: ptrW, nodeW: nodeW };
  }

  /* 第 i 个指针槽的中心横坐标 */
  function slotX(n, i, L) {
    return n._x + L.ptrW / 2 + i * (L.keyW + L.ptrW);
  }
  /* 第 i 个键格的左边 */
  function keyX(n, i, L) {
    return n._x + L.ptrW + i * (L.keyW + L.ptrW);
  }

  /* ======================================================================
   * 画整棵树
   * ==================================================================== */
  function draw(frame) {
    if (!frame || !frame.tree) return;
    var tree = frame.tree;
    var rowH = 74, nodeH = 30, padTop = 16, padBot = 30;
    var depth = (function md(n) {
      return (n.children && n.children.length) ? 1 + Math.max.apply(null, n.children.map(md)) : 0;
    })(tree);
    var H = padTop + (depth + 1) * rowH + padBot;
    var p = U.prepare(el.canvas, H);
    var ctx = p.ctx, W = p.W;

    lay = computeLayout(tree, W - 24);
    var L = lay;

    var pathSet = {};
    (frame.path || []).forEach(function (id) { pathSet[id] = true; });
    var activeId = frame.activeId;
    var hitKey = frame.hitKey;
    var scanSet = {};
    (frame.leafScan || []).forEach(function (id) { scanSet[id] = true; });

    /* ---------- 先画连线（在节点下面） ---------- */
    L.rows.forEach(function (rowNodes) {
      rowNodes.forEach(function (n) {
        if (!n.children || !n.children.length) return;
        n.children.forEach(function (c, i) {
          var x1 = slotX(n, i, L);
          var y1 = padTop + n._d * rowH + nodeH + 2;
          var x2 = c._x + c._w / 2;
          var y2 = padTop + c._d * rowH - 2;
          var onPath = pathSet[n.id] && pathSet[c.id];
          U.line(ctx, x1, y1, x1, (y1 + y2) / 2, onPath ? C.warn : C.border2, onPath ? 2 : 1);
          U.line(ctx, x1, (y1 + y2) / 2, x2, (y1 + y2) / 2, onPath ? C.warn : C.border2, onPath ? 2 : 1);
          U.line(ctx, x2, (y1 + y2) / 2, x2, y2, onPath ? C.warn : C.border2, onPath ? 2 : 1);
        });
      });
    });

    /* ---------- 叶子之间的 next 链 ---------- */
    var leaves = L.rows[L.rows.length - 1];
    for (var i = 0; i + 1 < leaves.length; i++) {
      var a = leaves[i], b = leaves[i + 1];
      var y = padTop + a._d * rowH + nodeH + 13;
      U.arrow(ctx, a._x + a._w - 2, y, b._x + 1, y, C.cyan, 1.4, [4, 3]);
    }
    if (leaves.length > 1) {
      U.text(ctx, 'next 链', leaves[0]._x - 2, padTop + leaves[0]._d * rowH + nodeH + 13,
        { size: 10, color: C.cyan, align: 'right' });
    }

    /* ---------- 再画节点 ---------- */
    L.rows.forEach(function (rowNodes) {
      rowNodes.forEach(function (n) {
        var top = padTop + n._d * rowH;
        var isPath = !!pathSet[n.id];
        var isActive = n.id === activeId;
        var bg = n.leaf ? '#ffffff' : '#f7f9ff';
        if (isPath) bg = '#fffbeb';
        if (isActive) bg = '#fff7ed';

        ctx.save();
        ctx.fillStyle = bg;
        ctx.strokeStyle = isActive ? C.brand : (isPath ? C.warn : C.border2);
        ctx.lineWidth = isActive ? 2.2 : (isPath ? 1.8 : 1);
        U.roundRect(ctx, n._x, top, n._w, nodeH, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        if (scanSet[n.id]) {
          ctx.save();
          ctx.strokeStyle = C.ok;
          ctx.lineWidth = 2.4;
          U.roundRect(ctx, n._x - 2, top - 2, n._w + 4, nodeH + 4, 7);
          ctx.stroke();
          ctx.restore();
        }

        /* 缝隙（指针槽）：让「n 个键配 n+1 个指针」看得见 */
        for (var s = 0; s <= n.keys.length; s++) {
          var sx = keyX(n, s, L) - L.ptrW / 2;
          U.line(ctx, sx, top + 4, sx, top + nodeH - 4, C.border2, 1);
        }

        for (var k = 0; k < n.keys.length; k++) {
          var kx = keyX(n, k, L);
          var isHit = (hitKey !== null && hitKey !== undefined && n.keys[k] === hitKey && isPath);
          if (isHit) {
            ctx.save();
            ctx.fillStyle = C.okSoft;
            U.roundRect(ctx, kx + 1, top + 3, L.keyW - 2, nodeH - 6, 4);
            ctx.fill();
            ctx.restore();
          }
          U.text(ctx, String(n.keys[k]), kx + L.keyW / 2, top + nodeH / 2,
            { size: Math.min(12, L.keyW - 2), mono: true, align: 'center', weight: '600',
              color: isHit ? '#047857' : C.text });
        }
        if (!n.keys.length) {
          U.text(ctx, '空', n._x + n._w / 2, top + nodeH / 2,
            { size: 10, color: C.mute, align: 'center' });
        }

        /* 节点上方的小标注：叶 / 内 + 编号 */
        U.text(ctx, (n.leaf ? '叶 ' : '内 ') + n.id, n._x, top - 7,
          { size: 9, color: isPath ? C.warn : C.mute, mono: true });
      });
    });

    /* ---------- 底部说明 ---------- */
    var by = padTop + (depth + 1) * rowH + 12;
    U.text(ctx, '每个节点 = [指针][键][指针][键]…[指针]，键永远比指针少 1',
      6, by, { size: 10, color: C.mute });
    U.text(ctx, '树高 ' + frame.height + '　键 ' + (frame.keys || []).length + ' 个',
      W - 6, by, { size: 10, color: C.mute, align: 'right', mono: true });
  }

  /* ======================================================================
   * 逐帧结构自检：拿当前帧的树快照去撞那 9 条不变量
   * ==================================================================== */
  function renderInvariants(frame) {
    var m = out.result.m;
    var r;
    try {
      r = BE.checkInvariants(frame.tree, m);
    } catch (e) {
      r = { ok: false, errors: ['自检抛异常：' + e.message] };
    }
    var items = [
      ['键数落在 [下限, 上限] 内', '非根节点 ' + out.result.minKeys + ' ~ ' + out.result.maxKeys],
      ['节点内键严格递增', '没有重复、没有逆序'],
      ['所有叶子在同一层', 'B+ 树「平衡」的含义'],
      ['孩子数 = 键数 + 1', '内部节点的定义'],
      ['路标键 = 右子树最小键', '本实现采用的约定'],
      ['叶子键落在父辈区间内', '[keys[j-1], keys[j])'],
      ['叶间 next 链一致', '顺着链走一遍就是全序'],
      ['全部键拉平后有序', 'B+ 树的最终承诺'],
      ['叶子只存键、内部只存路标', '数据全部在叶子上']
    ];
    var html = '<div class="inv-head ' + (r.ok ? 'ok' : 'bad') + '">' +
      (r.ok ? '✔ 当前帧结构合法' : '✘ 当前帧发现问题：' + esc(r.errors[0])) +
      '</div><table class="tbl inv-tbl"><tbody>' +
      items.map(function (it) {
        return '<tr><td class="txt">' + esc(it[0]) + '</td>' +
          '<td class="txt" style="color:var(--text-mute)">' + esc(it[1]) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<div class="note-line" style="margin-top:9px">这一栏是对<b>每一帧</b>都跑一遍的 —— ' +
      '分裂到一半、下溢还没处理完的那些中间态，同样是合法的 B+ 树。</div>';
    el.inv.innerHTML = html;
  }

  /* ======================================================================
   * 其它面板
   * ==================================================================== */
  function renderKeys(frame) {
    var keys = frame.keys || [];
    var hit = frame.hitKey;
    var got = frame.rangeResult;
    var set = {};
    if (got) got.forEach(function (k) { set[k] = true; });

    el.keys.innerHTML = keys.length
      ? keys.map(function (k) {
        var cls = 'key-pill';
        if (set[k]) cls += ' ranged';
        else if (k === hit) cls += ' hit';
        return '<span class="' + cls + '">' + k + '</span>';
      }).join('')
      : '<span class="empty-note" style="padding:4px">空树</span>';

    var extra = '';
    if (frame.leafScan && frame.leafScan.length) {
      extra = '本次范围查询扫了 <b>' + frame.leafScan.length + '</b> 个叶子' +
        (frame.blocks ? '、共读 <b>' + frame.blocks + '</b> 个页' : '') + '。';
    }
    el.keysNote.innerHTML = '叶子链顺序拉平 —— 这是 B+ 树对「有序」的承诺：' +
      '不管树怎么分裂合并，从上到下、从左到右读出来永远是升序。' +
      (extra ? '<br>' + extra : '');
  }

  function renderStats(frame) {
    var s = frame.stat || {};
    var r = out.result;
    var vals = [
      ['树高', frame.height],
      ['叶子数', (frame.leafIds || []).length],
      ['键总数', (frame.keys || []).length],
      ['节点读', s.nodeReads === undefined ? '—' : s.nodeReads],
      ['键比较', s.cmp === undefined ? '—' : s.cmp],
      ['分裂', s.splits === undefined ? '—' : s.splits],
      ['借位', s.borrows === undefined ? '—' : s.borrows],
      ['合并', s.merges === undefined ? '—' : s.merges]
    ];
    el.stats.innerHTML = vals.map(function (v) {
      return '<div class="stat"><div class="k">' + v[0] + '</div><div class="v">' + v[1] + '</div></div>';
    }).join('');
  }

  function renderSteps() {
    var back = [];
    for (var i = player.idx; i >= 0 && back.length < 18; i--) {
      var f = player.frames[i];
      back.push('<div class="ev-row' + (i === player.idx ? ' cur' : '') + '">' +
        '<span class="ev-t">' + String(f.step).padStart(2, '0') + '</span>' +
        '<span class="ev-c"><b>' + esc(f.action) + '</b></span></div>');
    }
    el.log.innerHTML = back.join('');
  }

  function render(frame, idx, total) {
    if (!frame) return;
    draw(frame);
    renderInvariants(frame);
    renderKeys(frame);
    renderStats(frame);
    renderSteps();
    el.note.innerHTML = '<strong>' + esc(frame.action) + '</strong>　' + esc(frame.note);
    el.progress.textContent = (idx + 1) + ' / ' + total;
    el.badge.textContent = frame.kind === 'done' ? '结束' : frame.kind;
    el.badge.className = 'badge ' +
      (frame.kind === 'done' ? 'green' :
        (frame.kind === 'split' ? 'orange' :
          (frame.kind === 'merge' ? 'red' :
            (frame.kind === 'borrow' ? 'purple' : 'blue'))));
  }

  /* ======================================================================
   * 装配
   * ==================================================================== */
  function rebuild() {
    out = BE.run(el.preset.value, { m: Number(el.mSel.value) });
    player.load(out.frames);
    syncDesc();
    syncButtons();
  }

  function syncDesc() {
    el.desc.innerHTML = '<strong>' + esc(out.presetName) + '</strong><br>' +
      esc(out.presetDesc) +
      '<br><span style="color:var(--text-mute)">m = ' + out.result.m +
      '　最多 ' + out.result.maxKeys + ' 键 / 节点　非根最少 ' +
      out.result.minKeys + ' 键</span>';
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
      preset: q('btPreset'), mSel: q('btM'), desc: q('btDesc'),
      speed: q('btSpeedRange'), speedVal: q('btSpeedVal'),
      run: q('btRun'), step: q('btStep'), reset: q('btReset'),
      canvas: q('btCanvas'), inv: q('btInv'), keys: q('btKeys'), keysNote: q('btKeysNote'),
      stats: q('btStats'), log: q('btLog'), note: q('btNote'),
      progress: q('btProgress'), badge: q('btBadge')
    };
    if (!el.preset) return false;

    el.preset.innerHTML = Object.keys(BE.PRESETS).map(function (k) {
      return '<option value="' + k + '">' + BE.PRESETS[k].name + '</option>';
    }).join('');
    el.preset.value = 'build4';

    el.mSel.innerHTML = [3, 4, 5, 6, 7].map(function (v) {
      return '<option value="' + v + '">m = ' + v + '（每节点 ' +
        (v - 1) + ' 键 / 非根最少 ' + (Math.ceil(v / 2) - 1) + ' 键）</option>';
    }).join('');
    el.mSel.value = '4';

    player = new root.DbPlayer({
      onFrame: render,
      onStateChange: syncButtons,
      getSpeed: function () { return el.speed.value; }
    });

    el.preset.addEventListener('change', function () {
      /* 换算例时把 m 跟着算例的默认值重置，否则「m=7 跑 m=4 的算例」会得到一棵奇怪的树 */
      var p = BE.PRESETS[el.preset.value];
      if (p && p.m) el.mSel.value = String(p.m);
      rebuild();
    });
    el.mSel.addEventListener('change', function () {
      var p = BE.PRESETS[el.preset.value];
      if (p && p.m && p.m > Number(el.mSel.value)) {
        /* 阶数小于算例需要的最小阶数时不阻止，只是提醒 —— 让用户看到树变大 */
      }
      rebuild();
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
  root.DbPages.btree = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

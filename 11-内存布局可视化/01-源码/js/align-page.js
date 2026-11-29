/**
 * 内存布局可视化 —— 结构体对齐页面
 * ============================================================
 * 核心可视化：把结构体摊平成逐字节的横条，
 * 字段字节按序上色，padding 用斜纹 —— 一眼看出「空洞在哪、有多大」。
 */
(function (global) {
  'use strict';

  var M = global.MemoryAlgorithms;

  var state = {
    presetId: 'naive',
    pack: 8
  };

  var COLORS = 6;   /* CSS 里定义了 c0..c5 六种字段色 */

  function init() {
    var sel = document.getElementById('structPreset');
    M.STRUCT_PRESETS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      sel.appendChild(o);
    });
    sel.value = state.presetId;
    sel.addEventListener('change', function () {
      state.presetId = sel.value;
      render();
    });

    document.getElementById('packRange').addEventListener('input', function () {
      state.pack = Number(this.value);
      document.getElementById('packVal').textContent =
        state.pack >= 8 ? '不打包（默认）' : 'pack(' + state.pack + ')';
      render();
    });

    render();
  }

  function currentPreset() {
    for (var i = 0; i < M.STRUCT_PRESETS.length; i++) {
      if (M.STRUCT_PRESETS[i].id === state.presetId) return M.STRUCT_PRESETS[i];
    }
    return M.STRUCT_PRESETS[0];
  }

  function layoutOf(preset, pack) {
    var fields = preset.fields.map(function (f) {
      return M.resolveField(f.name, f.type);
    });
    return M.layoutStruct(fields, pack);
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    var preset = currentPreset();
    var r = layoutOf(preset, state.pack);

    renderBytes(r);
    renderFields(r);
    renderPieces(r);
    renderStats(r);
    renderCompare(preset);
    updateVerdict(r, preset);
  }

  /** 逐字节横条 */
  function renderBytes(r) {
    var box = document.getElementById('bytesViz');

    /* 给每个字段分配一个色号（按出现顺序循环） */
    var colorOf = {};
    var ci = 0;
    r.pieces.forEach(function (p) {
      if (p.kind === 'field' && colorOf[p.name] === undefined) {
        colorOf[p.name] = ci % COLORS;
        ci++;
      }
    });

    /* 逐个字节展开 */
    var html = '<div class="bv-row">';
    r.pieces.forEach(function (p) {
      for (var i = 0; i < p.size; i++) {
        if (p.kind === 'pad') {
          html += '<div class="bv-cell pad" title="padding @' + (p.offset + i) + '">·</div>';
        } else {
          /* 只在字段第一个字节显示名字，其余显示偏移 */
          var isFirst = i === 0;
          html += '<div class="bv-cell c' + colorOf[p.name] + '" title="' +
            p.name + ' @' + (p.offset + i) + '">' +
            (isFirst ? p.name : '') +
            '</div>';
        }
      }
    });
    html += '</div>';

    /* 偏移刻度 */
    html += '<div class="bv-offsets">';
    for (var k = 0; k < r.size; k++) {
      html += '<span>' + k + '</span>';
    }
    html += '</div>';

    box.innerHTML = html;

    document.getElementById('sizeHint').textContent =
      'sizeof = ' + r.size + ' 字节 · 对齐 ' + r.align;
  }

  function renderFields(r) {
    var body = document.getElementById('fieldBody');
    var html = '';

    r.pieces.forEach(function (p) {
      if (p.kind !== 'field') return;
      html += '<tr>' +
        '<td style="font-weight:700">' + esc(p.name) + '</td>' +
        '<td class="align-cell">' + esc(p.type) + '</td>' +
        '<td class="num">' + p.size + '</td>' +
        '<td class="num">' + p.offset + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function renderPieces(r) {
    var body = document.getElementById('pieceBody');
    var html = '';

    r.pieces.forEach(function (p) {
      var isPad = p.kind === 'pad';
      html += '<tr' + (isPad ? ' style="background:#f8fafc"' : '') + '>' +
        '<td class="num">' + p.offset + '</td>' +
        '<td class="num">' + p.size + '</td>' +
        '<td>' + (isPad
          ? '<span class="tag warn">padding</span>'
          : '<strong>' + esc(p.name) + '</strong>') + '</td>' +
        '<td class="txt" style="font-size:11px">' +
        (isPad ? esc(p.reason) : '对齐到 ' + p.align + ' 的倍数') + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function renderStats(r) {
    document.getElementById('stSize').textContent = r.size + ' 字节';
    document.getElementById('stField').textContent = r.fieldSum + ' 字节';
    document.getElementById('stPad').textContent = r.padSum + ' 字节';
    document.getElementById('stWaste').textContent =
      (r.waste * 100).toFixed(0) + '%';
  }

  /** 对比：原始顺序 vs 按大小降序重排 */
  function renderCompare(preset) {
    var a = layoutOf(preset, state.pack);

    /* 按 size 降序重排（稳定排序，同大小保持原序） */
    var sorted = preset.fields.slice().sort(function (x, y) {
      var sx = M.TYPES[x.type].size;
      var sy = M.TYPES[y.type].size;
      return sy - sx;
    });
    var b = layoutOf({ fields: sorted }, state.pack);

    var max = Math.max(a.size, b.size);
    document.getElementById('cmpA').style.width = (a.size / max * 100) + '%';
    document.getElementById('cmpB').style.width = (b.size / max * 100) + '%';
    document.getElementById('cmpANum').textContent = a.size;
    document.getElementById('cmpBNum').textContent = b.size;

    var v = document.getElementById('cmpVerdict');
    var diff = a.size - b.size;

    if (diff > 0) {
      v.className = 'verdict ok';
      v.innerHTML = '按大小降序重排后从 <strong>' + a.size + '</strong> 降到 <strong>' +
        b.size + '</strong> 字节，省下 <strong>' + diff + '</strong> 字节（' +
        (diff / a.size * 100).toFixed(0) + '%）。' +
        '100 万个这样的结构体就是 ' + fmtBytes(diff * 1e6) + '。';
    } else if (diff < 0) {
      v.className = 'verdict warn';
      v.innerHTML = '这个结构体重排后反而多了 <strong>' + (-diff) +
        '</strong> 字节 —— 说明它当前的排列已经接近最优。';
    } else {
      v.className = 'verdict info';
      v.innerHTML = '这个结构体重排前后大小相同（<strong>' + a.size +
        '</strong> 字节），已经没有可优化的空间。';
    }
  }

  function updateVerdict(r, preset) {
    var v = document.getElementById('alignVerdict');

    if (r.padSum === 0) {
      v.className = 'verdict ok';
      v.innerHTML = '零填充 —— ' + r.size + ' 字节全是有效数据（pack(' +
        state.pack + ') 取消了所有对齐）。但要注意：这样每个字段都可能落在不对齐的地址上。';
    } else {
      v.className = 'verdict warn';
      v.innerHTML = '这个结构体有 <strong>' + r.padSum + '</strong> 字节是 padding，' +
        '占 <strong>' + (r.waste * 100).toFixed(0) + '%</strong>。' +
        '字段实占 ' + r.fieldSum + ' 字节，但 sizeof 是 ' + r.size + ' 字节。';
    }
  }

  function fmtBytes(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + ' KB';
    return n + ' B';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.align = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

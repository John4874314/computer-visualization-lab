/**
 * 数字电路可视化 —— 布尔化简页面
 * ============================================================
 * 核心可视化：卡诺图。绿框标出被化简项覆盖的格子，
 * 一眼看出「圈得多大 → 消掉几个变量」。
 */
(function (global) {
  'use strict';

  var L = global.LogicAlgorithms;

  var state = {
    presetId: 'majority3',
    result: null,
    table: null
  };

  function init() {
    var sel = document.getElementById('boolPreset');
    L.PRESETS.forEach(function (p) {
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

    render();
  }

  function currentPreset() {
    for (var i = 0; i < L.PRESETS.length; i++) {
      if (L.PRESETS[i].id === state.presetId) return L.PRESETS[i];
    }
    return L.PRESETS[0];
  }

  function render() {
    var p = currentPreset();
    var r = L.minimize(p.nVars, p.ones, p.dontCares || []);
    var t = L.truthTable(p.nVars, p.ones, p.dontCares || []);

    state.result = r;
    state.table = t;

    document.getElementById('boolNote').textContent = p.note;

    renderOnes(p);
    renderExpr(r, p);
    renderKmap(p, r);
    renderTruth(t);
    renderTerms(r);
  }

  /* ---------- 最小项条 ---------- */
  function renderOnes(p) {
    var box = document.getElementById('onesStrip');
    var html = '';
    var total = 1 << p.nVars;
    for (var m = 0; m < total; m++) {
      var on = p.ones.indexOf(m) >= 0;
      html += '<div class="tt-bit' + (on ? ' on' : '') + '" style="width:30px;height:24px;font-size:11px">' +
        m + '</div>';
    }
    box.innerHTML = html;

    var dcs = p.dontCares || [];
    var dcBox = document.getElementById('dcBox');
    if (dcs.length) {
      dcBox.style.display = '';
      var dh = '';
      dcs.forEach(function (m) {
        dh += '<div class="tt-bit" style="width:30px;height:24px;font-size:11px;' +
          'background:#fef3c7;border-color:#fcd34d;color:#92400e">' + m + '</div>';
      });
      document.getElementById('dcStrip').innerHTML = dh;
    } else {
      dcBox.style.display = 'none';
    }
  }

  /* ---------- 表达式 ---------- */
  function renderExpr(r, p) {
    document.getElementById('exprBox').textContent = r.expression;
    document.getElementById('stTerms').textContent = r.terms.length;
    document.getElementById('stPrimes').textContent = r.primes.length;

    var v = document.getElementById('boolVerdict');
    var maxTerms = 1 << p.nVars;

    if (r.expression === '1') {
      v.className = 'verdict ok';
      v.innerHTML = '全部最小项都为 1 → 化简成常量 <strong>1</strong>。' +
        '这在电路上意味着「直接接电源」，一个门都不用。';
    } else if (r.expression === '0') {
      v.className = 'verdict info';
      v.innerHTML = '没有最小项为 1 → 化简成常量 <strong>0</strong>。';
    } else if (r.terms.length === maxTerms) {
      v.className = 'verdict warn';
      v.innerHTML = '化简出 <strong>' + r.terms.length + '</strong> 项，' +
        '等于最小项个数 —— 这个函数<strong>无法化简</strong>。' +
        '典型例子是奇偶校验函数，它的卡诺图是棋盘格，没有相邻的 1。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = '从 <strong>' + p.ones.length + '</strong> 个最小项化简到 ' +
        '<strong>' + r.terms.length + '</strong> 项。' +
        '若按最小项直接搭电路需要 ' + p.ones.length + ' 个与门，现在只要 ' +
        r.terms.length + ' 个。';
    }
  }

  /* ---------- 卡诺图 ---------- */
  function renderKmap(p, r) {
    var layout = L.karnaughLayout(p.nVars);
    var box = document.getElementById('kmBox');

    if (!layout) {
      box.innerHTML = '<div style="color:var(--text-mute);font-size:12px">' +
        '卡诺图一般只画到 4 变量（5 变量要两张图）。</div>';
      return;
    }

    /* 哪些最小项被化简项覆盖 */
    var covered = {};
    r.terms.forEach(function (t) {
      t.covers.forEach(function (m) { covered[m] = true; });
    });

    var ones = {};
    p.ones.forEach(function (m) { ones[m] = true; });
    var dc = {};
    (p.dontCares || []).forEach(function (m) { dc[m] = true; });

    var cols = layout.cols.length;
    var names = ['a', 'b', 'c', 'd'];

    /* 行对应高位的 rowBits 个变量，列对应低位的 colBits 个变量。
       不标出变量名的话，读者只能看到 0/1 和 00/01/11/10，不知道哪位是谁。 */
    var rowVars = names.slice(0, layout.rowBits).join('');
    var colVars = names.slice(layout.rowBits, layout.rowBits + layout.colBits).join('');

    var grid = 'display:inline-grid;grid-template-columns:repeat(' + (cols + 1) + ',auto)';

    var html = '<div class="km-grid" style="' + grid + '">';

    /* 表头行：左上角写列变量名 + 列格雷码 */
    html += '<div class="km-hdr" style="font-size:9.5px;color:var(--text-mute)">' +
      rowVars + '\\' + colVars + '</div>';
    layout.cols.forEach(function (c) {
      html += '<div class="km-hdr">' +
        c.toString(2).padStart(layout.colBits, '0') + '</div>';
    });

    /* 每一行 */
    layout.rows.forEach(function (rc, ri) {
      html += '<div class="km-hdr">' +
        rc.toString(2).padStart(layout.rowBits, '0') + '</div>';

      layout.cols.forEach(function (cc, ci) {
        var m = (rc << layout.colBits) | cc;
        var cls = 'km-cell';
        var val = '0';
        if (ones[m]) { cls += ' v1'; val = '1'; }
        else if (dc[m]) { cls += ' dc'; val = '×'; }
        if (covered[m] && (ones[m] || dc[m])) cls += ' grouped';

        html += '<div class="' + cls + '">' + val +
          '<span class="km-m">m' + m + '</span></div>';
      });
    });

    html += '</div>';
    box.innerHTML = html;

    document.getElementById('kmHint').textContent =
      p.nVars + ' 变量 · ' + layout.rows.length + '×' + layout.cols.length;
  }

  /* ---------- 真值表 ---------- */
  function renderTruth(t) {
    var box = document.getElementById('ttBox');
    var names = ['a', 'b', 'c', 'd'];
    var html = '';

    /* 表头 */
    html += '<div class="tt-row" style="font-size:10.5px;color:var(--text-mute)">' +
      '<div class="tt-m">m</div>';
    for (var i = 0; i < t.nVars; i++) {
      html += '<div class="tt-bit" style="border:none;background:none;height:18px">' +
        names[i] + '</div>';
    }
    html += '<div class="tt-out" style="border:none;background:none">F</div></div>';

    t.rows.forEach(function (row) {
      html += '<div class="tt-row">' +
        '<div class="tt-m">m' + row.minterm + '</div>';
      row.bits.forEach(function (b) {
        html += '<div class="tt-bit' + (b ? ' on' : '') + '">' + b + '</div>';
      });
      var cls = row.out === 1 ? 'v1' : (row.out === null ? 'vx' : 'v0');
      html += '<div class="tt-out ' + cls + '">' +
        (row.out === null ? '×' : row.out) + '</div>';
      html += '</div>';
    });

    box.innerHTML = html;
  }

  /* ---------- 化简项明细 ---------- */
  function renderTerms(r) {
    var body = document.getElementById('termsBody');
    if (!r.terms.length) {
      body.innerHTML = '<tr><td colspan="3" class="txt" style="color:var(--text-mute)">无（输出恒为 0）</td></tr>';
      return;
    }

    var html = '';
    r.terms.forEach(function (t) {
      html += '<tr>' +
        '<td style="font-family:var(--mono);font-weight:700;color:var(--brand-dark)">' +
        esc(t.text) + '</td>' +
        '<td class="num">' + t.width + '</td>' +
        '<td class="txt" style="font-family:var(--mono);font-size:11px">' +
        t.covers.join(', ') + '</td>' +
        '</tr>';
    });
    body.innerHTML = html;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.bool = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

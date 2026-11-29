/**
 * 数字电路可视化 —— 逻辑门页面
 */
(function (global) {
  'use strict';

  var L = global.LogicAlgorithms;

  var state = {
    gate: 'AND',
    inputs: 2,
    showM: true
  };

  var NAMES = ['a', 'b', 'c', 'd'];

  function init() {
    var sel = document.getElementById('gateType');
    Object.keys(L.GATES).forEach(function (k) {
      var o = document.createElement('option');
      o.value = k;
      o.textContent = k + '（' + L.GATES[k].name + '）';
      sel.appendChild(o);
    });
    sel.value = state.gate;
    sel.addEventListener('change', function () {
      state.gate = sel.value;
      render();
    });

    document.getElementById('gateInputRange').addEventListener('input', function () {
      state.inputs = Number(this.value);
      document.getElementById('gateInputs').textContent = state.inputs;
      render();
    });

    document.getElementById('gateShowM').addEventListener('change', function () {
      state.showM = this.checked;
      render();
    });

    renderSymbols();
    render();
  }

  /** 七个门的符号墙 */
  function renderSymbols() {
    var box = document.getElementById('gateSymbols');
    var html = '';
    Object.keys(L.GATES).forEach(function (k) {
      var g = L.GATES[k];
      html += '<div class="gate-box' + (k === state.gate ? ' on' : '') + '">' +
        '<span class="gsym">' + g.sym + '</span>' +
        '<span>' + k + '</span></div>';
    });
    box.innerHTML = html;
  }

  function render() {
    if (L.GATES[state.gate].in === 1 && state.inputs > 2) {
      state.inputs = 2;
      document.getElementById('gateInputRange').value = 2;
      document.getElementById('gateInputs').textContent = 2;
    }

    renderSymbols();
    renderTable();
  }

  /**
   * 生成 n 输入的真值表。
   * NOT 门只有 1 个输入，其余门支持 2-4 个。
   */
  function renderTable() {
    var g = L.GATES[state.gate];
    var n = (g.in === 1) ? 1 : state.inputs;
    var total = 1 << n;
    var rows = [];

    for (var m = 0; m < total; m++) {
      var bits = [];
      for (var b = n - 1; b >= 0; b--) bits.push((m >> b) & 1);
      rows.push({ m: m, bits: bits, out: g.out(bits) });
    }

    var box = document.getElementById('gateBox');
    var html = '';

    /* 表头 */
    html += '<div class="tt-row" style="font-size:10.5px;color:var(--text-mute)">' +
      (state.showM ? '<div class="tt-m">m</div>' : '<div style="width:0"></div>');
    for (var i = 0; i < n; i++) {
      html += '<div class="tt-bit" style="border:none;background:none;height:18px">' +
        NAMES[i] + '</div>';
    }
    html += '<div class="tt-out" style="border:none;background:none">F</div></div>';

    rows.forEach(function (row) {
      html += '<div class="tt-row">';
      if (state.showM) html += '<div class="tt-m">m' + row.m + '</div>';
      else html += '<div style="width:0"></div>';
      row.bits.forEach(function (b) {
        html += '<div class="tt-bit' + (b ? ' on' : '') + '">' + b + '</div>';
      });
      html += '<div class="tt-out ' + (row.out ? 'v1' : 'v0') + '">' + row.out + '</div>';
      html += '</div>';
    });

    box.innerHTML = html;

    document.getElementById('gateHint').textContent =
      state.gate + ' · ' + n + ' 输入 · ' + total + ' 行';

    renderOnes(rows, n);
    renderVerdict(rows, g, n);
  }

  function renderOnes(rows, n) {
    var body = document.getElementById('gateOnes');
    var ones = rows.filter(function (r) { return r.out === 1; });

    if (!ones.length) {
      body.innerHTML = '<tr><td colspan="3" class="txt" style="color:var(--text-mute)">' +
        '没有输出为 1 的行 —— 这个门恒输出 0</td></tr>';
      return;
    }

    var html = '';
    ones.forEach(function (r) {
      html += '<tr>' +
        '<td class="num">m' + r.m + '</td>' +
        '<td style="font-family:var(--mono)">' + r.bits.join(' ') + '</td>' +
        '<td class="num"><span class="tag ok">1</span></td>' +
        '</tr>';
    });

    /* 全 1 的情况 */
    if (ones.length === rows.length) {
      html = '<tr><td colspan="3" class="txt">' +
        '<span class="tag ok">全部 ' + rows.length + ' 行输出都是 1</span>' +
        ' —— 这个门恒输出 1</td></tr>' + html;
    }

    body.innerHTML = html;
  }

  function renderVerdict(rows, g, n) {
    var v = document.getElementById('gateVerdict');
    var ones = rows.filter(function (r) { return r.out === 1; }).length;
    var total = rows.length;

    if (ones === 0) {
      v.className = 'verdict warn';
      v.innerHTML = '<strong>' + state.gate + '</strong> 在任何输入下都输出 0。' +
        '电路上等价于接地。';
    } else if (ones === total) {
      v.className = 'verdict warn';
      v.innerHTML = '<strong>' + state.gate + '</strong> 在任何输入下都输出 1。' +
        '电路上等价于接电源。';
    } else if (ones === total / 2) {
      v.className = 'verdict ok';
      v.innerHTML = '<strong>' + state.gate + '</strong> 恰好在 ' + ones + '/' + total +
        ' 种输入下为 1 —— 这是「平衡函数」。' +
        (state.gate === 'XOR' || state.gate === 'XNOR'
          ? '异或类门是最典型的平衡函数，它们<strong>化简不了</strong>，'
            + '卡诺图上是棋盘格（没有相邻的 1）。'
          : '');
    } else {
      v.className = 'verdict info';
      v.innerHTML = '<strong>' + state.gate + '</strong> 在 ' + ones + '/' + total +
        ' 种输入下为 1（' + (ones / total * 100).toFixed(0) + '%）。';
    }

    /* 多输入时补充说明 */
    if (n > 2 && (state.gate === 'AND' || state.gate === 'OR')) {
      v.innerHTML += '<br><span style="font-size:11px">注意：' + n +
        ' 输入 ' + state.gate + ' 门只有 1 行输出为 1（全部输入都为' +
        (state.gate === 'AND' ? ' 1' : ' 0') + '）—— ' +
        '输入越多，这个门越「难」被激活。</span>';
    }
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.gate = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

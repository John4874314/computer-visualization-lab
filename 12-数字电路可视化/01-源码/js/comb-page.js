/**
 * 数字电路可视化 —— 组合电路页面
 * ============================================================
 * 核心可视化：门级网络的逐节点求值，输入可切换。
 */
(function (global) {
  'use strict';

  var L = global.LogicAlgorithms;

  var state = {
    circuitId: 'half',
    inputs: {},
    lastResult: null
  };

  function init() {
    var sel = document.getElementById('circuitSel');
    L.CIRCUITS.forEach(function (c) {
      var o = document.createElement('option');
      o.value = c.id;
      o.textContent = c.name;
      sel.appendChild(o);
    });
    sel.value = state.circuitId;
    sel.addEventListener('change', function () {
      state.circuitId = sel.value;
      rebuild();
    });

    document.getElementById('btnCircuitAll').addEventListener('click', traverseAll);
    document.getElementById('btnCircuitReset').addEventListener('click', function () {
      clearTraversal();
      rebuild();
    });

    rebuild();
  }

  function currentCircuit() {
    for (var i = 0; i < L.CIRCUITS.length; i++) {
      if (L.CIRCUITS[i].id === state.circuitId) return L.CIRCUITS[i];
    }
    return L.CIRCUITS[0];
  }

  function rebuild() {
    var c = currentCircuit();
    state.inputs = {};
    c.inputs.forEach(function (k) { state.inputs[k] = 0; });
    render();
  }

  /* ---------- 渲染 ---------- */
  function render() {
    var c = currentCircuit();
    renderInputs(c);
    evaluate();
    renderTable(c);
  }

  function renderInputs(c) {
    var box = document.getElementById('circuitInputs');
    var html = '';

    c.inputs.forEach(function (name) {
      var v = state.inputs[name] ? 1 : 0;
      html += '<div class="field" style="margin-bottom:8px">' +
        '<label style="display:flex;align-items:center;gap:10px;cursor:pointer">' +
        '<span style="font-family:var(--mono);font-weight:700;width:40px">' + name + '</span>' +
        '<button class="btn sm" data-inp="' + name + '" style="min-width:56px">' + v + '</button>' +
        '<span style="font-size:11px;color:var(--text-mute)">点一下翻转</span>' +
        '</label></div>';
    });

    box.innerHTML = html;

    Array.prototype.forEach.call(box.querySelectorAll('button[data-inp]'), function (b) {
      b.addEventListener('click', function () {
        var k = this.dataset.inp;
        state.inputs[k] = state.inputs[k] ? 0 : 1;
        render();
      });
    });
  }

  function evaluate() {
    var c = currentCircuit();
    var r = L.evalCircuit(c, state.inputs);
    state.lastResult = r;

    renderOutputs(c, r);
    renderNodes(c, r);
  }

  function renderOutputs(c, r) {
    var box = document.getElementById('circuitOutputs');
    var html = '';

    c.outputs.forEach(function (name) {
      var v = r.values[name] === undefined ? '?' : r.values[name];
      html += '<div class="gate-box' + (v === 1 ? ' on' : '') + '" style="min-width:64px">' +
        '<span style="font-size:10px;color:var(--text-mute)">' + name + '</span>' +
        '<span style="font-size:18px">' + v + '</span></div>';
    });

    box.innerHTML = html;

    document.getElementById('circuitHint').textContent =
      c.nodes.length + ' 个节点 · ' + (r.complete ? '求值完整' : '有节点未确定');

    var v = document.getElementById('circuitVerdict');
    var inStr = c.inputs.map(function (k) {
      return k + '=' + (state.inputs[k] ? 1 : 0);
    }).join(', ');
    var outStr = c.outputs.map(function (k) {
      return k + '=' + (r.values[k] === undefined ? '?' : r.values[k]);
    }).join(', ');

    v.className = r.complete ? 'verdict info' : 'verdict warn';
    v.innerHTML = '当前输入 <code>' + esc(inStr) + '</code> → 输出 <code>' +
      esc(outStr) + '</code>' +
      (r.complete ? '' : '（有节点算不出来，说明电路有环路或悬空输入）');
  }

  function renderNodes(c, r) {
    var box = document.getElementById('circuitNodes');
    var html = '';

    c.nodes.forEach(function (n) {
      var val = r.values[n.id];
      var isIn = n.kind === 'in';

      html += '<div class="circ-node">' +
        '<div class="cn-id">' + esc(n.id) + '</div>' +
        '<div class="cn-gate">' + (isIn ? '输入' : (n.gate || '?')) + '</div>' +
        '<div class="cn-val ' + (val === 1 ? 'v1' : 'v0') + '">' +
        (val === undefined ? '?' : val) + '</div>' +
        '<div class="cn-in">' +
        (isIn ? '—' : '← ' + n.inputs.join(', ')) +
        '</div></div>';
    });

    box.innerHTML = html;
  }

  /** 完整真值表 */
  function renderTable(c) {
    var head = document.getElementById('circuitTableHead');
    var body = document.getElementById('circuitTableBody');

    var h = '<tr><th class="num">#</th>';
    c.inputs.forEach(function (k) { h += '<th class="num">' + k + '</th>'; });
    c.outputs.forEach(function (k) { h += '<th class="num">' + k + '</th>'; });
    h += '</tr>';
    head.innerHTML = h;

    var n = c.inputs.length;
    var total = 1 << n;
    var html = '';

    for (var m = 0; m < total; m++) {
      var inp = {};
      c.inputs.forEach(function (k, i) {
        inp[k] = (m >> (n - 1 - i)) & 1;
      });
      var r = L.evalCircuit(c, inp);

      /* 当前输入高亮 */
      var isCur = c.inputs.every(function (k) {
        return (state.inputs[k] ? 1 : 0) === inp[k];
      });

      html += '<tr' + (isCur ? ' style="background:#eff6ff"' : '') + '>' +
        '<td class="num">' + m + '</td>';
      c.inputs.forEach(function (k) {
        html += '<td class="num">' + inp[k] + '</td>';
      });
      c.outputs.forEach(function (k) {
        var v = r.values[k];
        html += '<td class="num" style="font-weight:700;color:' +
          (v === 1 ? '#15803d' : '#94a3b8') + '">' + (v === undefined ? '?' : v) + '</td>';
      });
      html += '</tr>';
    }

    body.innerHTML = html;
  }

  /* ---------- 遍历所有输入 ---------- */
  var traversalTimer = null;

  function clearTraversal() {
    if (traversalTimer) { clearInterval(traversalTimer); traversalTimer = null; }
  }

  function traverseAll() {
    clearTraversal();

    var c = currentCircuit();
    var n = c.inputs.length;
    var total = 1 << n;
    var idx = 0;

    traversalTimer = setInterval(function () {
      if (idx >= total) { clearTraversal(); return; }

      c.inputs.forEach(function (k, i) {
        state.inputs[k] = (idx >> (n - 1 - i)) & 1;
      });
      idx++;
      render();
    }, 480);
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.comb = {
    init: init,
    onShow: function () { render(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

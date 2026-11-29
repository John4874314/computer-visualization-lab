/**
 * 编译器后端与优化 —— 优化遍页面
 */
(function (global) {
  'use strict';

  var C = global.CompilerAlgorithms;

  var state = { pass: 'fold', before: [], after: [], removed: [], hoisted: [] };

  /* ---------- 三个示例 ---------- */
  var SAMPLES = {
    fold: {
      name: '常量折叠',
      before: [
        { op: 'const', dst: 'a', value: 2 },
        { op: 'const', dst: 'b', value: 3 },
        { op: 'add', dst: 'c', src: ['a', 'b'] },
        { op: 'mul', dst: 'd', src: ['c', 'b'] },
        { op: 'ret', src: ['d'] }
      ],
      outputs: ['d']
    },
    dce: {
      name: '死代码消除',
      before: [
        { op: 'const', dst: 'a', value: 1 },
        { op: 'const', dst: 'dead1', value: 99 },
        { op: 'add', dst: 'dead2', src: ['dead1', 'a'] },
        { op: 'add', dst: 'b', src: ['a', 'a'] },
        { op: 'ret', src: ['b'] }
      ],
      outputs: ['b']
    },
    licm: {
      name: '循环不变量外提',
      before: [
        { op: 'const', dst: 'c1', value: 10 },
        { op: 'const', dst: 'c2', value: 20 },
        { op: 'mul', dst: 'inv1', src: ['c1', 'c2'] },
        { op: 'add', dst: 'inv2', src: ['inv1', 'c1'] },
        { op: 'mul', dst: 't', src: ['inv2', 'i'] },
        { op: 'add', dst: 'i', src: ['i', 'one'] }
      ],
      outputs: ['t'],
      loopBody: [2, 3, 4, 5]
    }
  };

  function init() {
    document.getElementById('optSelect').addEventListener('change', function () {
      state.pass = this.value;
      run();
    });
    document.getElementById('btnRunOpt').addEventListener('click', run);
    run();
  }

  function run() {
    var s = SAMPLES[state.pass];
    /* 深拷贝，避免优化函数给原对象加标记 */
    state.before = JSON.parse(JSON.stringify(s.before));
    state.removed = [];
    state.hoisted = [];

    if (state.pass === 'fold') {
      var r = C.constantFold(JSON.parse(JSON.stringify(s.before)));
      state.after = r.instrs;
      /* 折叠掉的原始指令 */
      state.removed = r.folded.map(function (f) { return f.from; });

    } else if (state.pass === 'dce') {
      var r2 = C.deadCodeEliminate(JSON.parse(JSON.stringify(s.before)), s.outputs);
      state.after = r2.instrs;
      state.removed = r2.removed;

    } else {
      var r3 = C.loopInvariantHoist(
        JSON.parse(JSON.stringify(s.before)), s.loopBody, s.outputs);
      state.after = r3.instrs;
      state.hoisted = r3.hoisted;
    }

    render();
  }

  /* ---------- 渲染 ---------- */
  function render() {
    renderList('beforeList', state.before, 'before');
    renderList('afterList', state.after, 'after');
    renderCompare();

    document.getElementById('beforeCount').textContent = state.before.length + ' 条';
    document.getElementById('afterCount').textContent = state.after.length + ' 条';
  }

  function renderList(elId, list, phase) {
    var box = document.getElementById(elId);
    var html = '';

    list.forEach(function (ins) {
      var cls = 'ins-row';

      if (phase === 'before') {
        /* 标出将被删除 / 将被外提的 */
        if (state.removed.indexOf(ins) >= 0) cls += ' removed';
      } else {
        /* 优化后，标出被外提的（排在前面） */
        if (state.hoisted.indexOf(ins) >= 0) cls += ' hoisted';
      }

      html += '<div class="' + cls + '">' +
        '<span class="ir-op op-' + (ins.op === 'const' ? 'const' : ins.op) + '">' +
        esc(ins.op) + '</span>' +
        '<span class="ir-text">' + esc(instrText(ins)) + '</span>' +
        '<span class="ir-cyc"></span>' +
        '</div>';
    });

    box.innerHTML = html || '<div style="padding:10px 14px;color:var(--text-mute);' +
      'font-size:11.5px">（空）</div>';
  }

  function instrText(ins) {
    if (ins.op === 'const') return ins.dst + ' = ' + ins.value;
    if (ins.op === 'ret') return 'ret ' + (ins.src || []).join(',');
    var sym = { add: '+', sub: '-', mul: '*', div: '/' };
    var opText = sym[ins.op] || ins.op;
    return ins.dst + ' = ' + (ins.src || []).join(' ' + opText + ' ');
  }

  function renderCompare() {
    var box = document.getElementById('optCmp');
    var saved = state.before.length - state.after.length;

    box.innerHTML =
      '<div class="bigcmp-box">' +
      '<div class="bc-title">优化前</div>' +
      '<div class="bc-num" style="color:#475569">' + state.before.length + '</div>' +
      '<div class="bc-sub">条指令</div>' +
      '</div>' +
      '<div class="bigcmp-box good">' +
      '<div class="bc-title">优化后</div>' +
      '<div class="bc-num" style="color:#15803d">' + state.after.length + '</div>' +
      '<div class="bc-sub">条指令</div>' +
      '</div>';

    var v = document.getElementById('optVerdict');
    v.className = 'verdict warn';

    if (state.pass === 'fold') {
      v.innerHTML = '折叠了 <strong>' + state.removed.length +
        '</strong> 条运算，指令数从 ' + state.before.length +
        ' 降到 <strong>' + state.after.length + '</strong>。<br>' +
        '关键是<strong>传播</strong>：c 折叠成 5 之后，d 才能折叠成 15 —— ' +
        '所以要一趟趟跑。';
    } else if (state.pass === 'dce') {
      v.innerHTML = '删掉了 <strong>' + state.removed.length +
        '</strong> 条从不被读取的定义，从 ' + state.before.length +
        ' 降到 <strong>' + state.after.length + '</strong>。<br>' +
        '注意 <code>dead1</code> 和 <code>dead2</code> 是<strong>链式的</strong>：' +
        'dead2 用了 dead1，但 dead2 自己也没人要，所以两条都能删。';
    } else {
      v.innerHTML = '外提了 <strong>' + state.hoisted.length +
        '</strong> 条不变量（' +
        state.hoisted.map(function (i) { return i.dst; }).join(', ') +
        '），移到循环外只算一次。<br>' +
        '依赖 <code>i</code> 的 <code>t</code> 不能提 —— 它每次迭代都不同。<br>' +
        '<span style="font-size:11px">这也是<strong>连锁</strong>的：' +
        'inv1 提走后，只依赖 inv1 的 inv2 也变成了不变量。</span>';
    }
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.opt = {
    init: init,
    onShow: function () { run(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

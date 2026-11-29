/**
 * 体系结构与汇编可视化 —— 程序运行页面
 * ============================================================
 * 逐条执行汇编，高亮当前行，同步刷新寄存器。
 * 递归程序改成展示栈帧表，因为它没有「逐条指令」的形态。
 */
(function (global) {
  'use strict';

  var I = global.ISAAlgorithms;
  var E = global.ExecAlgorithms;

  var state = {
    kind: 'sum',
    machine: null,
    program: null,
    cursor: 0,
    trace: [],
    playing: false,
    timer: null,
    recursion: null
  };

  function init() {
    document.getElementById('progSel').addEventListener('change', function () {
      state.kind = this.value;
      rebuild();
    });

    document.getElementById('btnProgRun').addEventListener('click', toggle);
    document.getElementById('btnProgStep').addEventListener('click', step);
    document.getElementById('btnProgReset').addEventListener('click', function () {
      stop();
      rebuild();
    });

    renderUnroll();
    rebuild();
  }

  /* ---------- 循环展开表 ---------- */
  function renderUnroll() {
    var body = document.getElementById('unrollBody');
    var html = '';
    [1, 2, 4, 8].forEach(function (k) {
      var u = E.unrollCompare(100, k);
      var label = k === 1 ? '不展开' : '×' + k;
      html += '<tr' +
        (k === 4 ? ' style="background:#ecfdf5"' : '') + '>' +
        '<td class="txt">' + label + '</td>' +
        '<td class="num">' + u.unrolledInstrs + '</td>' +
        '<td class="num">' + u.unrolledBranches + '</td>' +
        '</tr>';
    });
    body.innerHTML = html;
  }

  /* ---------- 重建 ---------- */
  function rebuild() {
    stop();

    var recCard = document.getElementById('stackSimCard');
    var regCard = document.getElementById('regCard');
    var asmBox = document.getElementById('asmBox');

    if (state.kind === 'fact') {
      /* 递归程序：不逐条执行，直接展示栈帧时序 */
      recCard.style.display = '';
      regCard.style.display = 'none';
      asmBox.innerHTML = '<div class="asm-line"><span class="ln">1</span>' +
        '<span>fact:   # 递归阶乘</span></div>' +
        '<div class="asm-line"><span class="ln">2</span>' +
        '<span>    bne  $a0, $zero, REC   <span class="cmt"># n != 0 则递归</span></span></div>' +
        '<div class="asm-line"><span class="ln">3</span>' +
        '<span>    li   $v0, 1            <span class="cmt"># 基准：返回 1</span></span></div>' +
        '<div class="asm-line"><span class="ln">4</span>' +
        '<span>    jr   $ra</span></div>' +
        '<div class="asm-line"><span class="ln">5</span>' +
        '<span>REC:addi $sp, $sp, -8     <span class="cmt"># 开栈帧</span></span></div>' +
        '<div class="asm-line"><span class="ln">6</span>' +
        '<span>    sw   $ra, 4($sp)       <span class="cmt"># 存返回地址</span></span></div>' +
        '<div class="asm-line"><span class="ln">7</span>' +
        '<span>    sw   $a0, 0($sp)       <span class="cmt"># 存 n</span></span></div>' +
        '<div class="asm-line"><span class="ln">8</span>' +
        '<span>    addi $a0, $a0, -1      <span class="cmt"># n-1</span></span></div>' +
        '<div class="asm-line"><span class="ln">9</span>' +
        '<span>    jal  fact</span></div>' +
        '<div class="asm-line"><span class="ln">10</span>' +
        '<span>    lw   $a0, 0($sp)       <span class="cmt"># 取回 n</span></span></div>' +
        '<div class="asm-line"><span class="ln">11</span>' +
        '<span>    lw   $ra, 4($sp)</span></div>' +
        '<div class="asm-line"><span class="ln">12</span>' +
        '<span>    addi $sp, $sp, 8       <span class="cmt"># 收栈帧</span></span></div>' +
        '<div class="asm-line"><span class="ln">13</span>' +
        '<span>    mul  $v0, $v0, $a0     <span class="cmt"># 乘上 n</span></span></div>' +
        '<div class="asm-line"><span class="ln">14</span>' +
        '<span>    jr   $ra</span></div>';

      state.recursion = E.programFactorial(5);
      renderRecursion();
      document.getElementById('progHint').textContent =
        'fact(5) = ' + state.recursion.result + ' · 递归 ' + state.recursion.n + ' 层';
      document.getElementById('progNote').innerHTML =
        '递归的 <strong>结果</strong>是 ' + state.recursion.result +
        '，栈完全恢复（$sp = ' + E.hex32(state.recursion.finalSp) + '）。';
      setProgress(100);
      return;
    }

    recCard.style.display = 'none';
    regCard.style.display = '';

    var built = state.kind === 'sum' ? E.programSum(5) : E.programMax(6);
    state.machine = built.machine;
    state.program = built.program;
    state.trace = [];

    renderAsm();
    renderRegs();
    setProgress(0);

    document.getElementById('progHint').textContent =
      state.kind === 'sum' ? '数组求和 · 5 个元素' : '找最大值 · 6 个元素';
  }

  /* ---------- 渲染汇编 ---------- */
  function renderAsm() {
    var box = document.getElementById('asmBox');
    var html = '';

    state.program.forEach(function (ins, i) {
      var isCur = i === state.machine.pc && !state.machine.halted;
      /* asm 里带了 # 注释，拆出来单独上色 */
      var text = ins.asm || (ins.op + ' ...');
      var hashAt = text.indexOf('#');
      var code = hashAt >= 0 ? text.slice(0, hashAt) : text;
      var cmt = hashAt >= 0 ? text.slice(hashAt) : '';

      html += '<div class="asm-line' + (isCur ? ' cur' : '') + '">' +
        '<span class="ln">' + (i + 1) + '</span>' +
        '<span>' + esc(code) + (cmt ? '<span class="cmt">' + esc(cmt) + '</span>' : '') +
        '</span></div>';
    });

    box.innerHTML = html;

    /* 当前行滚进视野 */
    var cur = box.querySelector('.asm-line.cur');
    if (cur && cur.scrollIntoView) {
      cur.scrollIntoView({ block: 'nearest' });
    }
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  /* ---------- 渲染寄存器 ---------- */
  function renderRegs() {
    var box = document.getElementById('regBox');
    var m = state.machine;
    var last = state.trace.length ? state.trace[state.trace.length - 1] : null;
    var changed = last ? last.regsAfter : {};

    /* 只显示程序中用到的寄存器 + sp/fp/ra */
    var used = {};
    state.program.forEach(function (ins) {
      ['rs', 'rt', 'rd'].forEach(function (k) {
        if (ins[k] !== undefined && ins[k] !== null) used[ins[k]] = true;
      });
    });
    used[29] = true; used[30] = true; used[31] = true;

    var nums = Object.keys(used).map(Number).sort(function (a, b) { return a - b; });

    var html = '';
    nums.forEach(function (n) {
      var isChanged = changed[n] !== undefined;
      html += '<div class="reg-cell' + (isChanged ? ' changed' : '') + '">' +
        '<div class="rn">' + E.regName(n) + ' (' + n + ')</div>' +
        '<div class="rv">' + m.regs[n] + '</div>' +
        '</div>';
    });
    box.innerHTML = html;
  }

  /* ---------- 渲染递归栈帧 ---------- */
  function renderRecursion() {
    var body = document.getElementById('recursionBody');
    var html = '';

    state.recursion.steps.forEach(function (s) {
      var phaseName = {
        call: '调用',
        'save-n': '存 n',
        base: '基准',
        multiply: '相乘',
        return: '返回'
      }[s.phase] || s.phase;

      var cls = s.phase === 'base' ? 'ok' :
        (s.phase === 'return' ? 'blue' :
          (s.phase === 'multiply' ? 'warn' : ''));

      html += '<tr>' +
        '<td>' + (cls ? '<span class="tag ' + cls + '">' + phaseName + '</span>' : phaseName) + '</td>' +
        '<td class="num">' + s.depth + '</td>' +
        '<td class="num">' + s.n + '</td>' +
        '<td class="txt" style="font-size:11px">' + esc(s.note) + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  /* ---------- 播放控制 ---------- */
  function step() {
    if (state.kind === 'fact') return;

    var m = state.machine;
    if (m.halted) { stop(); return; }

    var t = E.step(m);
    state.trace.push(t);
    state.cursor = state.trace.length;

    renderAsm();
    renderRegs();

    var pct = Math.min(100, state.cursor / 60 * 100);
    setProgress(pct);

    document.getElementById('progNote').innerHTML =
      '<strong>第 ' + state.cursor + ' 步</strong>：' + esc(t.note);

    if (m.halted) {
      stop();
      finish();
    }
  }

  function finish() {
    var m = state.machine;
    var v = document.getElementById('progNote');

    if (state.kind === 'sum') {
      v.className = 'verdict ok';
      v.innerHTML = '程序结束。<strong>$t0（sum）= ' + m.regs[8] +
        '</strong>，共执行 ' + state.cursor + ' 步。数组 [3,6,9,12,15] 之和应为 45。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = '程序结束。<strong>$t0（max）= ' + m.regs[8] +
        '</strong>，共执行 ' + state.cursor + ' 步。数组 [17,4,92,23,61,8] 的最大值应为 92。';
    }
    setProgress(100);
  }

  function toggle() {
    if (state.kind === 'fact') return;
    if (state.playing) { stop(); return; }
    state.playing = true;
    document.getElementById('btnProgRun').textContent = '暂停';
    state.timer = setInterval(function () {
      if (!state.playing) return;
      step();
      if (state.machine.halted) stop();
    }, 260);
  }

  function stop() {
    state.playing = false;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    var b = document.getElementById('btnProgRun');
    if (b) b.textContent = '播放';
  }

  function setProgress(pct) {
    document.getElementById('progProgress').style.width = pct + '%';
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.run = {
    init: init,
    onShow: function () { }
  };

})(typeof window !== 'undefined' ? window : globalThis);

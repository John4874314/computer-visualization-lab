/**
 * 体系结构与汇编可视化 —— 指令编码页面
 * ============================================================
 * 核心可视化：32 个 bit 按字段上色，逐字段标出位宽与值。
 */
(function (global) {
  'use strict';

  var I = global.ISAAlgorithms;

  var state = {
    mnemonic: 'add',
    args: ['t0', 't1', 't2']
  };

  /* 每种格式的操作数输入框定义 */
  var ARG_SPEC = {
    R: [
      { key: 'rd', label: 'rd（目标）', hint: 't0 / s0 / v0' },
      { key: 'rs', label: 'rs（源 1）', hint: 't1' },
      { key: 'rt', label: 'rt（源 2）', hint: 't2' }
    ],
    I: [
      { key: 'rt', label: 'rt（目标 / 源）', hint: 't0' },
      { key: 'rs', label: 'rs（基址）', hint: 'sp' },
      { key: 'imm', label: 'imm（立即数）', hint: '8 或 -1' }
    ],
    J: [
      { key: 'target', label: 'target（目标地址）', hint: '26 位字地址' }
    ]
  };

  /* 分支指令的操作数顺序不同：rs 在前 */
  var BRANCH_ARGS = [
    { key: 'rs', label: 'rs（源 1）', hint: 't0' },
    { key: 'rt', label: 'rt（源 2）', hint: 't1' },
    { key: 'imm', label: 'offset（偏移）', hint: '4' }
  ];

  function init() {
    /* 预设下拉 */
    var ps = document.getElementById('encPreset');
    I.EXAMPLES.forEach(function (e) {
      var o = document.createElement('option');
      o.value = e.id;
      o.textContent = e.name;
      ps.appendChild(o);
    });
    ps.addEventListener('change', function () {
      var ex = findExample(ps.value);
      state.mnemonic = ex.lines[0].m;
      state.args = ex.lines[0].args.slice();
      syncOpSelect();
      renderArgs();
      render();
    });

    /* 助记符下拉 */
    var os = document.getElementById('encOp');
    Object.keys(I.OPS).forEach(function (k) {
      var o = document.createElement('option');
      o.value = k;
      o.textContent = k + '  (' + I.OPS[k].type + ' 型)';
      os.appendChild(o);
    });
    os.addEventListener('change', function () {
      state.mnemonic = this.value;
      state.args = defaultArgs(state.mnemonic);
      renderArgs();
      render();
    });

    /* 寄存器速查表 */
    var rb = document.getElementById('regBody');
    var rows = '';
    var usage = {
      0: '恒为 0', 1: '汇编器保留', 2: '返回值', 3: '返回值',
      4: '参数 1', 5: '参数 2', 6: '参数 3', 7: '参数 4',
      8: '临时', 9: '临时', 10: '临时', 11: '临时',
      12: '临时', 13: '临时', 14: '临时', 15: '临时',
      16: '被调用者保存', 17: '被调用者保存', 18: '被调用者保存', 19: '被调用者保存',
      20: '被调用者保存', 21: '被调用者保存', 22: '被调用者保存', 23: '被调用者保存',
      24: '临时', 25: '临时', 26: '内核保留', 27: '内核保留',
      28: '全局指针', 29: '栈指针', 30: '帧指针', 31: '返回地址'
    };
    Object.keys(I.REGS).forEach(function (num) {
      var n = Number(num);
      rows += '<tr><td class="num">' + n + '</td><td>' + I.REGS[n] +
        '</td><td class="txt">' + (usage[n] || '') + '</td></tr>';
    });
    rb.innerHTML = rows;

    state.args = defaultArgs(state.mnemonic);
    syncOpSelect();
    renderArgs();
    render();
  }

  function findExample(id) {
    for (var i = 0; i < I.EXAMPLES.length; i++) {
      if (I.EXAMPLES[i].id === id) return I.EXAMPLES[i];
    }
    return I.EXAMPLES[0];
  }

  function syncOpSelect() {
    document.getElementById('encOp').value = state.mnemonic;
  }

  /** 换助记符时给一套合理的默认操作数 */
  function defaultArgs(m) {
    var spec = I.OPS[m];
    if (spec.type === 'R') return ['t0', 't1', 't2'];
    if (spec.type === 'J') return ['1048576'];
    if (m === 'beq' || m === 'bne') return ['t0', 't1', '4'];
    if (m === 'lw' || m === 'sw') return ['t0', 'sp', '8'];
    return ['t0', 't0', '100'];
  }

  /** 渲染操作数输入框 */
  function renderArgs() {
    var spec = I.OPS[state.mnemonic];
    var defs;
    if (spec.type === 'R') defs = ARG_SPEC.R;
    else if (spec.type === 'J') defs = ARG_SPEC.J;
    else defs = (state.mnemonic === 'beq' || state.mnemonic === 'bne')
      ? BRANCH_ARGS.slice(0, 2) : ARG_SPEC.I;

    var box = document.getElementById('argsBox');
    var html = '';

    defs.forEach(function (d, i) {
      html += '<div class="field"><label>' + d.label +
        ' <span class="val" id="hint-' + i + '">' + d.hint + '</span></label>' +
        '<input type="text" data-arg="' + i + '" value="' + esc(state.args[i] || '') + '"></div>';
    });

    /* 立即数 / 偏移单独一栏（分支与 I 型都有） */
    if (spec.type === 'I') {
      html += '<div class="field"><label>imm（16 位有符号）' +
        ' <span class="val">−32768 ~ 32767</span></label>' +
        '<input type="text" data-arg="' + (defs.length - 1) + '" value="' +
        esc(state.args[defs.length - 1] || '0') + '"></div>';
    }

    box.innerHTML = html;

    Array.prototype.forEach.call(box.querySelectorAll('input'), function (inp) {
      inp.addEventListener('input', function () {
        var idx = Number(this.dataset.arg);
        state.args[idx] = this.value.trim();
        render();
      });
    });
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    var spec = I.OPS[state.mnemonic];
    var enc;

    try {
      enc = I.encode(state.mnemonic, state.args);
    } catch (e) {
      document.getElementById('encHex').textContent = '编码失败';
      return;
    }

    document.getElementById('encType').textContent = spec.type + ' 型';
    document.getElementById('encDesc').textContent = spec.desc;
    document.getElementById('encHex').textContent = enc.hex;

    renderBits(enc);
    renderFields(enc);
    renderStages();
    updateVerdict(enc);
  }

  /** 逐 bit 上色 —— 这一页的主角 */
  function renderBits(enc) {
    var box = document.getElementById('bitsBox');

    /* 字段 -> 颜色的映射 */
    var colorOf = {
      op: 'f-op', rs: 'f-reg', rt: 'f-reg', rd: 'f-reg',
      shamt: 'f-shamt', funct: 'f-funct', imm: 'f-imm', target: 'f-imm'
    };

    var bits = enc.binary.split('');

    /* 每个 bit 属于哪个字段 */
    var owners = [];
    enc.fields.forEach(function (f) {
      for (var i = 0; i < f.width; i++) owners.push(f.name);
    });

    var html = '<div class="bits-row">';
    bits.forEach(function (b, i) {
      var owner = owners[i] || 'op';
      html += '<div class="bit ' + (colorOf[owner] || 'f-op') + '">' + b + '</div>';
    });
    html += '</div>';

    /* 字段名标注 */
    html += '<div class="bit-label">';
    enc.fields.forEach(function (f) {
      html += '<span style="flex:' + f.width + '">' + f.name + ' (' + f.width + ')</span>';
    });
    html += '</div>';

    /* 位序号 */
    html += '<div class="bit-index">';
    for (var k = 31; k >= 0; k--) {
      html += '<span>' + k + '</span>';
    }
    html += '</div>';

    box.innerHTML = html;
  }

  function renderFields(enc) {
    var body = document.getElementById('fieldsBody');
    var html = '';

    enc.fields.forEach(function (f) {
      /* 寄存器字段显示对应的寄存器名 */
      var suffix = '';
      if (f.name === 'rs' || f.name === 'rt' || f.name === 'rd') {
        suffix = ' → ' + (I.REGS[f.value] || '?');
      }

      html += '<tr>' +
        '<td>' + f.name + '</td>' +
        '<td class="num">' + f.width + '</td>' +
        '<td class="num">' + f.value + '</td>' +
        '<td style="font-family:var(--mono);font-size:11px">' +
        f.value.toString(2).padStart(f.width, '0') + '</td>' +
        '<td class="txt">' + esc(f.note) + suffix + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function renderStages() {
    var detail = I.stageDetail(state.mnemonic);
    var box = document.getElementById('stageRow');

    if (!detail) { box.innerHTML = ''; return; }

    var html = '';
    detail.forEach(function (s) {
      html += '<div class="stage-box ' + (s.active ? 'on' : 'off') + '">' +
        '<div class="sn">' + s.id + '</div>' +
        '<div class="sname">' + s.name + '</div>' +
        '<div class="sdetail">' + esc(s.detail) + '</div>' +
        '</div>';
    });
    box.innerHTML = html;

    document.getElementById('stageHint').textContent = state.mnemonic + ' 的五段';
  }

  function updateVerdict(enc) {
    var v = document.getElementById('encVerdict');
    var spec = I.OPS[state.mnemonic];

    if (spec.type === 'R') {
      v.className = 'verdict info';
      v.innerHTML = '<strong>R 型</strong>：op 固定为 0，真正的操作由低 6 位的 funct 决定（' +
        enc.hex + '）。这是为了在 6 位 op 不够用时开二级操作码。';
    } else if (spec.type === 'I') {
      var immField = enc.fields.filter(function (f) { return f.name === 'imm'; })[0];
      v.className = 'verdict info';
      v.innerHTML = '<strong>I 型</strong>：最后 16 位是立即数 = ' + immField.value +
        '。所以立即数范围只能到 ±32767，更大的常数要用 lui + ori 拼。';
    } else {
      v.className = 'verdict info';
      v.innerHTML = '<strong>J 型</strong>：只有 26 位地址。因为指令地址总是 4 的倍数，' +
        '最低两位永远是 0，不必存 —— 这就是为什么跳转范围是 256 MB。';
    }
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.encode = {
    init: init,
    onShow: function () { }
  };

})(typeof window !== 'undefined' ? window : globalThis);

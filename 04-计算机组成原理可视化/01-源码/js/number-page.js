/**
 * ============================================================================
 * 页面控制器：数据表示
 * ============================================================================
 * 这一页拆成三个子模块，用页内小标签切换：
 *
 *   ① 整数机器数 —— 从真值逐步推出原码 / 反码 / 补码 / 移码，并支持反查
 *   ② 定点加减   —— 补码加法的竖式，单符号位与双符号位两种溢出判定对照
 *   ③ 浮点数     —— IEEE 754 位域拆解（符号 / 阶码 / 尾数），含特殊值速查
 *
 * 与另外三页不同，这一页没有 canvas：机器数本来就是「一串格子」，
 * 用 DOM 表格比画布更好读，也更容易做逐行揭示的动画。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var U = root.CpUtil;
  var C = U.COLOR;
  var N = root.NumberEngine;

  var el = {};
  var player = null;
  var intOut = null;

  function q(id) { return document.getElementById(id); }

  /* ================================================================
   * 子标签切换
   * ================================================================ */
  function showSub(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.subtab'), function (t) {
      t.classList.toggle('active', t.dataset.sub === name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.subview'), function (v) {
      v.classList.toggle('active', v.id === 'sub-' + name);
    });
    /* 切换后容器宽度可能变了，重绘当前视图 */
    requestAnimationFrame(function () { if (name === 'ints') renderInts(player.cur()); });
  }

  /* ================================================================
   * 子模块 ① 整数机器数
   * ================================================================ */
  function rebuildInts() {
    var v = parseInt(el.intValue.value, 10);
    if (isNaN(v)) v = 0;
    var bits = Number(el.intBits.value) || 8;
    intOut = N.intCodes(v, bits);
    player.load(intOut.frames);
  }

  function isBin(s) { return /^[01]+$/.test(String(s)); }

  function renderInts(frame) {
    if (!frame || !frame.rows) return;
    var res = intOut.result;
    var shown = frame.revealed + 1;         /* 已经揭开的行数 */

    /* 顶部：真值与取值范围 */
    el.intHead.innerHTML =
      '<div class="stat"><div class="k">真值</div><div class="v">' + res.value + '</div></div>' +
      '<div class="stat"><div class="k">位宽</div><div class="v">' + res.bits + ' 位</div></div>' +
      '<div class="stat"><div class="k">表示范围</div><div class="v small">' +
      res.range.min + ' ~ ' + res.range.max + '</div></div>' +
      '<div class="stat"><div class="k">是否在范围内</div><div class="v ' +
      (res.inRange ? 'ok' : 'danger') + '">' + (res.inRange ? '是' : '溢出') + '</div></div>';

    var html = '<table class="tbl code-tbl"><thead><tr>' +
      '<th>码制</th><th>机器数</th><th>十六进制</th><th class="txt">含义与推导</th></tr></thead><tbody>';
    frame.rows.forEach(function (r, i) {
      var pending = i >= shown;
      var fresh = (i === shown - 1 && shown > 1);
      var cls = [];
      if (pending) cls.push('pending');
      if (fresh) cls.push('fresh');
      if (r.invalid) cls.push('bad');
      var bitsTxt = pending ? '???? ????'
        : (isBin(r.bits) ? N.group4(r.bits, 4) : r.bits);
      html += '<tr class="' + cls.join(' ') + '">' +
        '<td class="txt name">' + r.name +
        (r.invalid ? ' <span class="badge red">无定义</span>' : '') + '</td>' +
        '<td class="code">' + bitsTxt + '</td>' +
        '<td class="code">' + (pending ? '—' : r.hex) + '</td>' +
        '<td class="txt note">' + (pending ? '' : r.note) + '</td>' +
        '</tr>';
    });
    html += '</tbody></table>';
    el.intTable.innerHTML = html;

    el.intNote.textContent = frame.note;
    el.intProgress.textContent = (frame.step + 1) + ' / ' + intOut.frames.length;

    /* 反查：当前四码的补码可以直接点一下填进反查框 */
    if (!el.codeInput.value) el.codeInput.value = res.codes.bu;
  }

  function doLookup() {
    var bits = Number(el.lookupBits.value) || 8;
    var r = N.intFromCode(el.codeInput.value, el.codeKind.value, bits);
    el.lookupResult.className = 'verdict ' + (r.ok ? 'ok' : 'danger');
    el.lookupResult.innerHTML = r.ok
      ? '位串 <code>' + N.group4(el.codeInput.value, 4) + '</code> 作为<strong>' + el.codeKind.value +
        '</strong>解释，真值 = <strong>' + r.value + '</strong>。<br>' +
        '<span style="color:var(--text-dim)">' + r.note + '</span>'
      : r.err;
  }

  /* ================================================================
   * 子模块 ② 定点加减与溢出
   * ================================================================ */
  function rebuildAddSub() {
    var bits = Number(el.asBits.value) || 8;
    var a = parseInt(el.asA.value, 10);
    var b = parseInt(el.asB.value, 10);
    if (isNaN(a)) a = 0;
    if (isNaN(b)) b = 0;
    var op = el.asOp.value;
    var r = N.addSub(a, b, bits, op);

    el.asStats.innerHTML =
      '<div class="stat"><div class="k">真值运算</div><div class="v small">' + a + ' ' +
      (op === '+' ? '+' : '−') + ' ' + (b < 0 ? '(' + b + ')' : b) + '</div></div>' +
      '<div class="stat"><div class="k">数学结果</div><div class="v">' + r.trueSum + '</div></div>' +
      '<div class="stat"><div class="k">机器里存成</div><div class="v ' +
      (r.overflow ? 'danger' : 'ok') + '">' + r.wrapped + '</div></div>' +
      '<div class="stat"><div class="k">是否溢出</div><div class="v ' +
      (r.overflow ? 'danger' : 'ok') + '">' + (r.overflow ? '是' : '否') + '</div></div>';

    /* ---- 单符号位竖式 ---- */
    var opSym = r.op === '+' ? '+' : '−';
    var lines1 = [
      '   A   ' + N.group4(r.binA, 4) + '   = ' + r.a,
      ' ' + opSym + ' B   ' + N.group4(r.binB, 4) + '   = ' + r.b,
      ' ' + '─'.repeat(26),
      '   结果 ' + N.group4(r.binSum, 4) + '   = ' + r.wrapped + '  （按 2^' + r.bits + ' 取模后的机器值）'
    ];
    el.asSum1.innerHTML = '<pre class="add-sum">' + lines1.join('\n') + '</pre>';

    /* ---- 双符号位竖式 ----
       binA2 这类位串是「1 位扩展符号位 + n 位数值」，按 4 位分组会切歪，
       所以首字符单独显示，剩下的按 4 位分组。 */
    function lab(s) { return s.charAt(0) + ' ' + N.group4(s.slice(1), 4); }
    var lines2 = [
      '   [A]双  ' + lab(r.binA2) + '   （符号位扩展一位）',
      ' ' + opSym + ' [B]双  ' + lab(r.binB2Eff) +
        (r.op === '−' ? '   （先求相反数再扩展）' : '   （符号位扩展一位）'),
      ' ' + '─'.repeat(30),
      '   [和]双 ' + lab(r.binSum2),
      '',
      '   最高两位 = ' + r.binSum2.slice(0, 2) + '  →  ' +
        (r.doubleSignOverflow ? r.doubleSignKind : '两位相同，没有溢出')
    ];
    el.asSum2.innerHTML = '<pre class="add-sum">' + lines2.join('\n') + '</pre>';

    /* ---- 结论 ---- */
    el.asVerdict.className = 'verdict ' + (r.overflow ? 'danger' : 'ok');
    el.asVerdict.innerHTML = r.note +
      '<br><strong>两种判定方法结论一致（' + (r.overflow ? '都判为溢出' : '都判为不溢出') + '）：</strong>' +
      (r.overflow
        ? '单符号位法 —— 两个操作数符号相同，结果符号却与它们相反；' +
          '双符号位法 —— 结果最高两位是 ' + r.binSum2.slice(0, 2) + '，两位不同。'
        : '单符号位法 —— 结果符号与操作数符号一致，没有反常；' +
          '双符号位法 —— 结果最高两位是 ' + r.binSum2.slice(0, 2) + '，两位相同。');
  }

  /* ================================================================
   * 子模块 ③ 浮点数
   * ================================================================ */
  function parseFloatInput(str) {
    var s = String(str).trim();
    if (s === '' || s === '+0' || s === '-0') return 0;
    if (/^[-+]?(inf|infinity)/i.test(s)) return /^-/.test(s) ? -Infinity : Infinity;
    if (/^[-+]?∞$/.test(s)) return /^-/.test(s) ? -Infinity : Infinity;
    if (/^nan$/i.test(s)) return NaN;
    if (/^0[xX]/.test(s)) return null;         /* 十六进制走反解通道 */
    var v = Number(s);
    return isNaN(v) ? NaN : v;
  }

  function rebuildFloat() {
    var fmt = el.fpFormat.value;
    var v = parseFloatInput(el.fpValue.value);
    var F = N.FORMATS[fmt];

    /* 位域按 8 位分组显示（单精度 4 组、双精度 8 组） */
    function bitRow(bits, kind, label) {
      var groups = N.group4(bits, 4).split(/\s+/).filter(function (s) { return s; });
      return '<div class="bf-seg ' + kind + '" style="flex:' + Math.max(1, bits.length) + '">' +
        '<div class="bf-name">' + label + '</div>' +
        '<div class="bf-val mono">' + bits + '</div>' +
        '<div class="bf-bits">' + bits.length + ' 位</div>' +
        '<div class="bf-groups">' + groups.join('<br>') + '</div></div>';
    }

    if (v === null) {
      el.fpField.innerHTML = '<div class="empty-note">十六进制输入请用下面的「反解」框。</div>';
      el.fpInfo.innerHTML = '';
      return;
    }

    var e = N.encodeFloat(v, fmt);

    el.fpField.innerHTML = '<div class="bf-row">' +
      bitRow(e.signBits, 'sign', '符号位') +
      bitRow(e.expBits, 'exp', '阶码（偏移 ' + F.bias + '）') +
      bitRow(e.fracBits, 'frac', '尾数') +
      '</div>' +
      '<div class="fp-hex">' + e.hex + '</div>' +
      '<div class="fp-bytes">' + N.group4(e.all, 4) + '</div>';

    var lines = [
      ['输入', e.input + '（' + e.formatName + '）'],
      ['类型', e.kind],
      ['符号', e.sign === 0 ? '0 → 正数' : '1 → 负数'],
      ['阶码字段', (e.expField === null ? '—' : e.expField) +
        (e.exponent === null || e.exponent === undefined
          ? '' : '　→ 真值 ' + e.exponent + '（减去偏移 ' + e.bias + '）')],
      ['尾数字段', e.fracValue === null || e.fracValue === undefined ? '—' : e.fracValue],
      ['十六进制', e.hex || '—']
    ];
    if (e.decoded !== undefined) {
      lines.push(['反解回读', e.decoded]);
      lines.push(['误差', e.exact ? '可精确表示（误差 0）' : String(e.decodeError)]);
    }
    if (e.valueForm) {
      /* 直接取引擎拼好的「数值形式」：规格化数与非规格化数的拼法不同，
         在引擎里算好一处，省得界面自己拼错（早期界面自己拼，0.1 会写成
         1.000110011…）。 */
      lines.push(['数值形式', 'value = ' + e.valueForm]);
    }
    el.fpInfo.innerHTML = '<table class="tbl"><tbody>' +
      lines.map(function (l) {
        return '<tr><td class="txt" style="width:96px;color:var(--text-dim)">' + l[0] +
          '</td><td class="txt">' + l[1] + '</td></tr>';
      }).join('') + '</tbody></table>';

    el.fpVerdict.className = 'verdict ' + (e.exact ? 'ok' : 'warn');
    /* note 本身以「规格化数：…」开头，这里把前缀剥掉避免和上面的粗体重复 */
    el.fpVerdict.innerHTML = '<strong>' + e.kind + '</strong>　' +
      String(e.note).replace(/^[^：]{1,8}：/, '');
  }

  function renderSpecialTable() {
    var fmt = el.fpFormat.value;
    var list = N.specialTable(fmt);
    el.fpSpecial.innerHTML = '<table class="tbl"><thead><tr>' +
      '<th class="txt">名称</th><th>十六进制</th><th class="txt">位域含义</th></tr></thead><tbody>' +
      list.map(function (row) {
        return '<tr class="clickable" data-hex="' + row.hex + '">' +
          '<td class="txt">' + row.name + '</td>' +
          '<td class="code">' + row.hex + '</td>' +
          '<td class="txt note">阶码 ' + (row.kind === '零' ? '全 0' :
            (row.kind === 'NaN' || row.kind.indexOf('∞') >= 0 || row.kind === '+∞' || row.kind === '-∞'
              ? '全 1' : '非 0 非全 1')) + '，' + row.kind +
          '，值 = ' + row.value + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<div class="hint" style="padding:8px 2px 0;color:var(--text-mute);font-size:11.5px">' +
      '点任意一行可以把它填进下面的反解框。</div>';

    Array.prototype.forEach.call(el.fpSpecial.querySelectorAll('tr.clickable'), function (tr) {
      tr.addEventListener('click', function () {
        el.fpDecode.value = tr.dataset.hex;
        doDecode();
      });
    });
  }

  function doDecode() {
    var fmt = el.fpFormat.value;
    var r = N.decodeFloat(el.fpDecode.value, fmt);
    el.fpDecodeResult.className = 'verdict ' + (r.ok ? (r.finite ? 'ok' : 'warn') : 'danger');
    el.fpDecodeResult.innerHTML = r.ok
      ? '位串 <code>' + N.group4(r.all, 4) + '</code>（' + r.hex + '）<br>' +
        '符号位 <b>' + r.sign + '</b>　阶码字段 <b>' + r.expField + '</b>　尾数字段 <b>' + r.fracValue + '</b><br>' +
        '<strong>解码结果：' + r.value + '</strong>（' + r.kind + '）<br>' +
        '<span style="color:var(--text-dim)">' + r.note + '</span>'
      : r.err;
  }

  /* ================================================================
   * 播放控制（只有子模块 ① 用得到，但按钮放在公共位置）
   * ================================================================ */
  function syncButtons() {
    if (!player) return;
    var playing = player.isPlaying();
    el.intRun.textContent = playing ? '暂停' : (player.atEnd() ? '重播' : '开始');
    el.intStep.disabled = player.atEnd() && !playing;
  }

  /* ================================================================
   * 初始化
   * ================================================================ */
  function onShow() {
    renderInts(player.cur());
  }

  function init() {
    el = {
      /* ① 整数机器数 */
      intValue: q('nuValue'), intBits: q('nuBits'), intHead: q('nuHead'),
      intTable: q('nuTable'), intNote: q('nuNote'), intProgress: q('nuProgress'),
      intRun: q('nuRun'), intStep: q('nuStep'), intReset: q('nuReset'),
      intSpeed: q('nuSpeedRange'), intSpeedVal: q('nuSpeedVal'),
      codeInput: q('nuCodeInput'), codeKind: q('nuCodeKind'), lookupBits: q('nuLookupBits'),
      lookupBtn: q('nuLookupBtn'), lookupResult: q('nuLookupResult'),
      /* ② 定点加减 */
      asA: q('nuA'), asB: q('nuB'), asBits: q('nuBits2'), asOp: q('nuOp'),
      asStats: q('nuAsStats'), asSum1: q('nuSum1'), asSum2: q('nuSum2'), asVerdict: q('nuAsVerdict'),
      /* ③ 浮点数 */
      fpValue: q('nuFpValue'), fpFormat: q('nuFpFormat'), fpField: q('nuFpField'),
      fpInfo: q('nuFpInfo'), fpVerdict: q('nuFpVerdict'), fpSpecial: q('nuFpSpecial'),
      fpDecode: q('nuFpDecode'), fpDecodeResult: q('nuFpDecodeResult'), fpDecodeBtn: q('nuFpDecodeBtn')
    };
    if (!el.intValue) return false;

    /* ---- 子标签 ---- */
    Array.prototype.forEach.call(document.querySelectorAll('.subtab'), function (t) {
      t.addEventListener('click', function () { showSub(t.dataset.sub); });
    });

    /* ---- 播放器 ---- */
    player = new root.CpPlayer({
      onFrame: renderInts,
      onStateChange: syncButtons,
      getSpeed: function () { return el.intSpeed.value; }
    });

    /* ---- ① ---- */
    el.intValue.addEventListener('change', rebuildInts);
    el.intBits.addEventListener('change', rebuildInts);
    el.intSpeed.addEventListener('input', function () {
      el.intSpeedVal.textContent = el.intSpeed.value + '%';
    });
    el.intRun.addEventListener('click', function () {
      if (player.atEnd()) player.load(intOut.frames);
      player.toggle();
    });
    el.intStep.addEventListener('click', function () { player.stop(); player.step(); });
    el.intReset.addEventListener('click', function () { player.stop(); player.load(intOut.frames); });
    el.lookupBtn.addEventListener('click', doLookup);
    el.codeInput.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') doLookup(); });

    /* ---- ② ---- */
    [el.asA, el.asB].forEach(function (n) { n.addEventListener('input', rebuildAddSub); });
    el.asBits.addEventListener('change', rebuildAddSub);
    el.asOp.addEventListener('change', rebuildAddSub);

    /* ---- ③ ---- */
    el.fpValue.addEventListener('input', rebuildFloat);
    el.fpFormat.addEventListener('change', function () { rebuildFloat(); renderSpecialTable(); doDecode(); });
    el.fpDecodeBtn.addEventListener('click', doDecode);
    el.fpDecode.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') doDecode(); });

    /* ---- 预设按钮（浮点输入常见值） ---- */
    Array.prototype.forEach.call(document.querySelectorAll('[data-fp]'), function (b) {
      b.addEventListener('click', function () {
        el.fpValue.value = b.dataset.fp;
        rebuildFloat();
      });
    });

    /* ---- 启动 ---- */
    el.intBits.innerHTML = '<option value="8">8 位</option><option value="16">16 位</option>';
    el.lookupBits.innerHTML = '<option value="8">8 位</option><option value="16">16 位</option>';
    el.codeKind.innerHTML = ['原码', '反码', '补码', '移码'].map(function (k) {
      return '<option value="' + k + '">' + k + '</option>';
    }).join('');
    el.codeKind.value = '补码';

    el.asBits.innerHTML = '<option value="8">8 位</option><option value="16">16 位</option>';
    el.fpFormat.innerHTML = '<option value="single">单精度 float（32 位）</option>' +
      '<option value="double">双精度 double（64 位）</option>';

    el.fpValue.value = '0.1';
    el.fpDecode.value = '0x3F800000';

    rebuildInts();
    rebuildAddSub();
    rebuildFloat();
    renderSpecialTable();
    doDecode();
    el.intSpeedVal.textContent = el.intSpeed.value + '%';
    return true;
  }

  root.CpPages = root.CpPages || {};
  root.CpPages.number = { init: init, onShow: onShow };

})(typeof window !== 'undefined' ? window : this);

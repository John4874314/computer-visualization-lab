/**
 * 存储引擎可视化 —— LSM 页面
 */
(function (global) {
  'use strict';

  var S = global.StorageAlgorithms;

  var state = {
    lsm: null,
    events: []
  };

  function init() {
    document.getElementById('btnLsmPut').addEventListener('click', doPut);
    document.getElementById('btnLsmSeq').addEventListener('click', doSeq);
    document.getElementById('btnLsmReset').addEventListener('click', reset);
    document.getElementById('btnLsmGet').addEventListener('click', doGet);

    bindRange('mtLimitRange', 'mtLimitVal', function (v) {
      state.lsm.memtableLimit = v;
    });
    bindRange('l0LimitRange', 'l0LimitVal', function (v) {
      state.lsm.l0Limit = v;
    });

    reset();
    renderAmp();
  }

  function bindRange(id, labelId, cb) {
    var el = document.getElementById(id);
    var lb = document.getElementById(labelId);
    if (!el) return;
    el.addEventListener('input', function () {
      var v = Number(this.value);
      lb.textContent = v;
      cb(v);
    });
    lb.textContent = el.value;
  }

  function reset() {
    state.lsm = S.createLSM({
      memtableLimit: Number(document.getElementById('mtLimitRange').value),
      l0Limit: Number(document.getElementById('l0LimitRange').value)
    });
    state.events = [];
    render();
  }

  function doPut() {
    var k = document.getElementById('lsmKey').value.trim();
    var v = document.getElementById('lsmVal').value.trim();
    if (!k) return;

    var r = S.lsmPut(state.lsm, k, v);
    r.events.forEach(function (e) { state.events.push(e); });

    render();

    /* key 自增，方便连续写 */
    if (/^\d+$/.test(k)) {
      document.getElementById('lsmKey').value = String(Number(k) + 1);
    }
  }

  function doSeq() {
    var start = Number(document.getElementById('lsmKey').value) || 1;
    state.events = [];

    for (var i = 0; i < 12; i++) {
      var k = start + i;
      /* 每 4 条覆盖一次早期的 key，制造旧版本 */
      var target = i % 3 === 2 ? Math.max(1, start + Math.floor(i / 2)) : k;
      var r = S.lsmPut(state.lsm, target, 'v' + target);
      r.events.forEach(function (e) { state.events.push(e); });
    }

    render();
  }

  function doGet() {
    var k = document.getElementById('lsmGetKey').value.trim();
    if (!k) return;

    var r = S.lsmGet(state.lsm, k);
    var v = document.getElementById('lsmGetVerdict');

    var probeText = r.probes.map(function (p) {
      return (p.hit ? '✓' : '✗') + ' ' + p.layer;
    }).join('，');

    if (r.found) {
      v.className = 'verdict ok';
      v.innerHTML = '找到 <strong>' + esc(k) + '</strong> = <strong>' +
        esc(String(r.val)) + '</strong>，在 <code>' + esc(r.layer) + '</code>。<br>' +
        '查询路径：' + esc(probeText) + '<br>' +
        '读放大 = <strong>' + r.readAmp + '</strong> 个地方。';
    } else {
      v.className = 'verdict warn';
      v.innerHTML = 'key <strong>' + esc(k) + '</strong> 不存在。<br>' +
        '查询路径：' + esc(probeText) + '<br>' +
        '读放大 = <strong>' + r.readAmp + '</strong> —— ' +
        '查不到反而更贵，因为要把所有层都扫一遍。';
    }

    render();
  }

  /* ============================================================
     渲染
     ============================================================ */

  function render() {
    renderTree();
    renderStats();
    renderEvents();
  }

  function renderTree() {
    var box = document.getElementById('lsmTree');
    var lsm = state.lsm;
    var html = '';

    /* memtable */
    var mtKeys = Object.keys(lsm.memtable).sort(function (a, b) {
      return Number(a) - Number(b);
    });
    html += '<div class="lsm-layer">' +
      '<span class="ly-name" style="color:#7c2d12">memtable</span>' +
      '<span class="lsm-ssts">';
    if (mtKeys.length) {
      mtKeys.forEach(function (k) {
        html += '<span class="sst-box" style="border-color:#7c2d12;background:#fef3f2">' +
          '<span class="sst-id">' + esc(k) + '</span>' +
          '<span class="sst-range">=' + esc(String(lsm.memtable[k])) + '</span></span>';
      });
      html += '<span class="sst-box empty">' + mtKeys.length + '/' +
        lsm.memtableLimit + ' 满则刷盘</span>';
    } else {
      html += '<span class="sst-box empty">空</span>';
    }
    html += '</span></div>';

    /* 各层 */
    lsm.levels.forEach(function (level, li) {
      var color = li === 0 ? '#0369a1' : '#059669';
      var label = 'L' + li;

      html += '<div class="lsm-layer">' +
        '<span class="ly-name" style="color:' + color + '">' + label +
        (li === 0 ? '<br><span style="font-size:8px;font-weight:400">可重叠</span>'
          : '<br><span style="font-size:8px;font-weight:400">不重叠</span>') +
        '</span><span class="lsm-ssts">';

      if (!level.length) {
        html += '<span class="sst-box empty">空</span>';
      } else {
        level.forEach(function (sst) {
          var range = sst.keys.length
            ? sst.keys[0] + '~' + sst.keys[sst.keys.length - 1]
            : '空';
          html += '<span class="sst-box" style="border-color:' + color + '">' +
            '<span class="sst-id" style="color:' + color + '">' + sst.id + '</span><br>' +
            '<span class="sst-range">' + esc(range) + '</span><br>' +
            '<span class="sst-range">' + sst.keys.length + ' 条</span></span>';
        });
      }

      html += '</span></div>';
    });

    box.innerHTML = html;

    var st = S.lsmStats(lsm);
    document.getElementById('lsmHint').textContent =
      st.ssts + ' 个 SSTable · ' + st.totalEntries + ' 条物理数据';
  }

  function renderStats() {
    var st = S.lsmStats(state.lsm);

    document.getElementById('lsmSst').textContent = st.ssts;
    document.getElementById('lsmEntries').textContent = st.totalEntries;
    document.getElementById('lsmLogical').textContent = st.logicalKeys;
    document.getElementById('lsmAmp').textContent = st.spaceAmp.toFixed(2) + '×';

    var v = document.getElementById('lsmVerdict');

    if (st.logicalKeys === 0) {
      v.className = 'verdict info';
      v.innerHTML = '还没有数据。写几条看看。';
      return;
    }

    if (st.spaceAmp > 1.01) {
      v.className = 'verdict warn';
      v.innerHTML = '物理上存了 <strong>' + st.totalEntries + '</strong> 条，' +
        '但逻辑上只有 <strong>' + st.logicalKeys + '</strong> 个 key。<br>' +
        '多出来的 ' + (st.totalEntries - st.logicalKeys) + ' 条是<strong>旧版本</strong>，' +
        '空间放大 <strong>' + st.spaceAmp.toFixed(2) + '×</strong>。<br>' +
        '只有 compaction 能回收它们 —— 这也是 LSM 必须做合并的原因。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = '物理 ' + st.totalEntries + ' 条 = 逻辑 ' + st.logicalKeys +
        ' 个 key，空间放大 <strong>1.00×</strong>，没有旧版本残留。';
    }
  }

  function renderEvents() {
    var box = document.getElementById('lsmEvents');
    document.getElementById('lsmEvCount').textContent = state.events.length + ' 条';

    if (!state.events.length) {
      box.innerHTML = '<div style="padding:10px 14px;color:var(--text-mute);font-size:11.5px">' +
        '写入 memtable 满了会自动刷盘，L0 满了会自动合并。</div>';
      return;
    }

    var html = '';
    state.events.slice().reverse().forEach(function (e) {
      html += '<div class="ev-item t-' + e.type + '">' + esc(e.text) + '</div>';
    });
    box.innerHTML = html;
  }

  /* ---------- 放大系数表 ---------- */
  function renderAmp() {
    var box = document.getElementById('ampBox');
    var rows = S.amplificationComparison();
    var maxV = 12;

    var html = '';
    rows.forEach(function (r) {
      html += '<div class="amp-row">' +
        '<span class="am-name">' + esc(r.engine) + '</span>' +
        '<span class="amp-bars">' +
        bar('写', r.writeAmp, '#dc2626', maxV) +
        bar('读', r.readAmp, '#0369a1', maxV) +
        bar('空', r.spaceAmp, '#059669', maxV) +
        '</span></div>';
    });

    box.innerHTML = html;
  }

  function bar(label, v, color, maxV) {
    var w = Math.min(100, v / maxV * 100);
    return '<span class="amp-bar-line">' +
      '<span class="bl">' + label + '</span>' +
      '<span class="bt"><span class="bf" style="width:' + w.toFixed(1) +
      '%;background:' + color + '"></span></span>' +
      '<span class="bv">' + v + '×</span></span>';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.lsm = {
    init: init,
    onShow: function () { render(); renderAmp(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

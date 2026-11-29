/**
 * 编译器后端与优化 —— SSA 与支配页面
 */
(function (global) {
  'use strict';

  var C = global.CompilerAlgorithms;

  var state = { cfgIdx: 0, cfg: null, ssa: null, domInfo: null, df: null };

  function init() {
    document.getElementById('cfgSelect').addEventListener('change', function () {
      state.cfgIdx = Number(this.value);
      rebuild();
    });
    rebuild();
  }

  function rebuild() {
    /* 深拷贝 —— buildSSA 会给指令加标记，不能复用原对象 */
    var src = C.CFGS[state.cfgIdx];
    var blocks = JSON.parse(JSON.stringify(src.blocks));

    state.cfg = C.createCFG(blocks);
    state.ssa = C.buildSSA(state.cfg);
    state.domInfo = state.ssa.domInfo;
    state.df = state.ssa.df;

    renderGraph();
    renderDom();
    renderDF();
    renderPhi();
    renderVars();
  }

  /* ---------- CFG 图 ---------- */
  function renderGraph() {
    var box = document.getElementById('cfgGraph');
    var cfg = state.cfg;
    var phiAt = state.ssa.phiAt;

    /* 按层布局：入口在最上，其余按 BFS 深度 */
    var depth = {};
    depth[cfg.entry] = 0;
    var queue = [cfg.entry];
    var guard = 0;

    while (queue.length && guard++ < 50) {
      var id = queue.shift();
      var b = cfg.byId[id];
      (b.succ || []).forEach(function (s) {
        if (depth[s] === undefined) {
          depth[s] = depth[id] + 1;
          queue.push(s);
        } else {
          /* 回边：不增加深度，但标记出来 */
          if (depth[s] > depth[id] + 1) depth[s] = depth[id] + 1;
        }
      });
    }

    var levels = {};
    cfg.blocks.forEach(function (b) {
      var d = depth[b.id] === undefined ? 0 : depth[b.id];
      if (!levels[d]) levels[d] = [];
      levels[d].push(b);
    });

    var html = '';
    Object.keys(levels).sort(function (a, b) { return a - b; }).forEach(function (d, li) {
      if (li > 0) {
        html += '<div class="cfg-arrow">↓</div>';
      }
      html += '<div class="cfg-row">';
      levels[d].forEach(function (b) {
        var cls = 'cfg-node';
        if (b.id === cfg.entry) cls += ' entry';
        else if (phiAt[b.id]) cls += ' has-phi';
        else if (b.id === 'join' || b.id === 'exit') cls += ' join';

        html += '<div class="' + cls + '">' +
          '<div class="cn-id">' + esc(b.id) + '</div>';

        (b.instrs || []).forEach(function (ins) {
          html += '<div class="cn-ins">' + esc(instrText(ins)) + '</div>';
        });

        if (phiAt[b.id]) {
          phiAt[b.id].forEach(function (v) {
            html += '<div class="cn-phi">' + v + ' = φ(' + v + '₁, ' +
              v + '₂)</div>';
          });
        }

        html += '</div>';
      });
      html += '</div>';
    });

    box.innerHTML = html;

    document.getElementById('cfgHint').textContent =
      cfg.blocks.length + ' 个块 · ' + state.ssa.phiCount + ' 个 phi';
  }

  function instrText(ins) {
    if (ins.op === 'const') return ins.dst + ' = ' + ins.value;
    if (ins.op === 'br') return 'br ' + (ins.src || []).join(',');
    if (ins.op === 'ret') return 'ret ' + (ins.src || []).join(',');
    if (ins.op === 'copy') return ins.dst + ' = ' + (ins.src || []).join('');
    /* 用符号而不是指令名，读起来才是代码的样子：
       `x = x add one` → `x = x + one` */
    var sym = { add: '+', sub: '-', mul: '*', div: '/' };
    var opText = sym[ins.op] || ins.op;
    return ins.dst + ' = ' + (ins.src || []).join(' ' + opText + ' ');
  }

  /* ---------- 支配表 ---------- */
  function renderDom() {
    var body = document.getElementById('domBody');
    var cfg = state.cfg;
    var d = state.domInfo;
    var html = '';

    cfg.blocks.forEach(function (b) {
      var domCount = Object.keys(d.dom[b.id] || {}).length;
      html += '<tr>' +
        '<td><code>' + esc(b.id) + '</code></td>' +
        '<td><code>' + esc(d.idom[b.id] || '—') + '</code></td>' +
        '<td class="num">' + domCount + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;

    var v = document.getElementById('domVerdict');
    v.className = 'verdict info';
    v.innerHTML = 'idom 是支配树的父节点。<br>' +
      '入口的 idom 是它自己（没有父节点）；其余块的 idom 一定比它更靠近入口。';
  }

  /* ---------- 支配边界矩阵 ---------- */
  function renderDF() {
    var box = document.getElementById('dfMatrix');
    var ids = state.cfg.blocks.map(function (b) { return b.id; });
    var df = state.df;

    var html = '<table class="df-matrix"><tr><th>DF</th>';
    ids.forEach(function (id) { html += '<th>' + esc(id) + '</th>'; });
    html += '</tr>';

    ids.forEach(function (from) {
      html += '<tr><th>' + esc(from) + '</th>';
      ids.forEach(function (to) {
        var yes = (df[from] || []).indexOf(to) >= 0;
        html += '<td class="' + (yes ? 'yes' : 'no') + '">' +
          (yes ? '●' : '·') + '</td>';
      });
      html += '</tr>';
    });
    html += '</table>';

    box.innerHTML = html;

    /* 找是否有「自己包含自己」的块（回边） */
    var selfLoop = ids.filter(function (id) {
      return (df[id] || []).indexOf(id) >= 0;
    });

    var v = document.getElementById('dfVerdict');
    if (selfLoop.length) {
      v.className = 'verdict warn';
      v.innerHTML = '<strong>DF(' + selfLoop[0] + ') 包含它自己</strong> —— ' +
        '这是回边造成的。从 body 跳回 ' + selfLoop[0] + ' 时，' +
        '控制流绕了一圈，所以 ' + selfLoop[0] + ' 是它自己的支配边界。<br>' +
        '这就是「循环变量需要 phi」的原因，也是初学者最容易漏的一处。';
    } else {
      v.className = 'verdict info';
      v.innerHTML = '支配边界 = 「x 支配了 b，但 b 的某个前驱不被 x 支配」的那些 b。<br>' +
        '直观理解：这些地方是控制流的<strong>汇合点</strong>，需要 phi 来统一不同路径的值。';
    }
  }

  /* ---------- phi 列表 ---------- */
  function renderPhi() {
    var box = document.getElementById('phiList');
    var phiAt = state.ssa.phiAt;
    var keys = Object.keys(phiAt).sort();

    document.getElementById('phiCount').textContent =
      state.ssa.phiCount + ' 个';

    if (!keys.length) {
      box.innerHTML = '<div style="padding:10px 14px;color:var(--text-mute);' +
        'font-size:11.5px">这个 CFG 不需要 phi —— 没有需要汇合的控制流。</div>';
    } else {
      var html = '';
      keys.forEach(function (blk) {
        phiAt[blk].forEach(function (v) {
          html += '<div class="ins-row">' +
            '<span class="ir-op op-copy">phi</span>' +
            '<span class="ir-text">块 <strong>' + esc(blk) + '</strong>：' +
            '<code>' + esc(v) + '₃ = φ(' + esc(v) + '₁, ' +
            esc(v) + '₂)</code></span>' +
            '<span class="ir-cyc"></span>' +
            '</div>';
        });
      });
      box.innerHTML = html;
    }

    var v = document.getElementById('phiVerdict');
    v.className = 'verdict warn';
    v.innerHTML = 'phi 不是普通指令，它<strong>只在控制流汇合点存在</strong>，' +
      '含义是「按来的路径选值」。<br>' +
      '插入位置由支配边界决定：出现在 DF 里的块才需要。';
  }

  /* ---------- 变量定义点 ---------- */
  function renderVars() {
    var body = document.getElementById('varBody');
    var defs = state.ssa.defs;
    var phiAt = state.ssa.phiAt;
    var html = '';

    Object.keys(defs).sort().forEach(function (v) {
      var defBlocks = Object.keys(defs[v]);

      /* 这个变量在哪些块有 phi */
      var phiBlocks = Object.keys(phiAt).filter(function (b) {
        return phiAt[b].indexOf(v) >= 0;
      });

      html += '<tr>' +
        '<td><code>' + esc(v) + '</code></td>' +
        '<td class="txt" style="font-size:11px">' +
        defBlocks.map(function (b) { return '<code>' + esc(b) + '</code>'; }).join(', ') +
        '</td>' +
        '<td class="txt" style="font-size:11px">' +
        (phiBlocks.length
          ? phiBlocks.map(function (b) {
            return '<span class="tag warn">' + esc(b) + '</span>';
          }).join(' ')
          : '<span style="color:var(--text-mute)">不需要</span>') +
        '</td>' +
        '</tr>';
    });

    body.innerHTML = html;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.ssa = {
    init: init,
    onShow: function () { rebuild(); }
  };

})(typeof window !== 'undefined' ? window : globalThis);

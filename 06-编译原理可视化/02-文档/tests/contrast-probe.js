/**
 * 视觉层：对比度探针 + 画布渲染检查
 * ============================================================================
 * 用法： node contrast-probe.js
 * 依赖： playwright-core（优先 require('playwright-core')，找不到就退回本机
 *       WorkBuddy 的 node_modules；可用 CB_NODE_MODULES 环境变量指定）
 *       浏览器：系统 Edge（找不到就让 playwright 用自带的 chromium）
 * ----------------------------------------------------------------------------
 * 三层验证的最后一层。它不检查「算法对不对」（那是 case-*.js 的活），
 * 也不检查「点得动点不动」（那是 browser-test.js 的活），只检查两件事：
 *
 *   ① 画布真的画了东西 —— 逐阶段测非空像素占比 + 出现的颜色种类数。
 *      一片纯色画布也能「非空」，那是画废了，所以颜色种类也要卡。
 *   ② 字和底色的对比度够不够 —— 用 WCAG 公式算相对亮度比，
 *      正文要求 ≥ 4.5，图形元素（图标、色块、边框）≥ 3.0。
 *
 * 关于「故意画淡」的例外：干涉图里被摘掉的节点是灰的
 * （#f8fafc 底 + #cbd5e1 字，对比度只有 1.4）。这是有意为之 ——
 * 它表达「已经不在图上了」，压暗才是正确表达；而且这些变量的名字
 * 同时列在右侧的摘点栈里，信息不是只靠颜色传达的。
 * 这一档单列出来，只要求「还看得见」（≥ 1.15）。
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const nodePath = require('path');

const PROJ = nodePath.resolve(__dirname, '../..');
const SRC = nodePath.join(PROJ, '01-源码');
const SHOT = nodePath.join(PROJ, '04-构建产物', '验证截图');

/* ---------------------------------------------------------------- 依赖定位 */
function loadPlaywright() {
  const cands = [];
  if (process.env.CB_NODE_MODULES) {
    cands.push(nodePath.join(process.env.CB_NODE_MODULES, 'playwright-core'));
  }
  cands.push('playwright-core');
  cands.push('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');
  for (const c of cands) { try { return require(c); } catch (e) { /* 继续找下一个 */ } }
  throw new Error('找不到 playwright-core。装一个，或用 CB_NODE_MODULES 指到 node_modules。');
}

function findEdge() {
  const cands = [
    process.env.CB_EDGE,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/microsoft-edge'
  ].filter(Boolean);
  for (const c of cands) { if (fs.existsSync(c)) return c; }
  return null;
}

/* ------------------------------------------------------------- 对比度计算 */
function rgbOf(s) {
  if (!s) return null;
  s = String(s).trim();
  if (s[0] === '#') {
    let h = s.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (h.length < 6) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(s);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function lum(c) {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

function contrast(a, b) {
  const ca = rgbOf(a), cb = rgbOf(b);
  if (!ca || !cb) return NaN;
  const la = lum(ca), lb = lum(cb);
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

const f2 = x => (Number.isFinite(x) ? x.toFixed(2) : '—');

/* ------------------------------------------------------------------ 断言 */
const results = [];
function check(name, pass, detail, warn) {
  results.push({ name, pass: !!pass, warn: !!warn });
  console.log((pass ? (warn ? '  ⚠ ' : '  ✔ ') : '  ✘ ') + name + (detail ? '　' + detail : ''));
}

/* 画布配色表 —— 与 01-源码/js/codegen-page.js 里 REG_STYLE / DEG_STYLE /
   SPILL_STYLE / GHOST_STYLE / ROW_STYLE 以及那几个常量一一对应。
   下面还会拿 CSS 里 .reg-chip.* 和 --text-emphasis 系列的实际颜色回来核对，
   防止两边悄悄跑偏。
   分组不是按「重要不重要」分的，是按「该拿哪条标准卡」：
     text    正文小字            ≥ 4.5（WCAG AA 正文）
     graphic 图形元素（描边、连线、色块）≥ 3.0（WCAG 1.4.11 非文本对比）
     dim     刻意压暗 / 冗余提示  ≥ 1.15（只要求「看得出和底色不是一回事」）
   注意描边要跟**自己的填充**比，不是跟白底比 —— 节点的轮廓是画在填充上的。 */
const CANVAS_PAIRS = {
  text: [
    ['节点名 · eax 底', '#3730a3', '#e0e7ff'],
    ['节点名 · ebx 底', '#065f46', '#d1fae5'],
    ['节点名 · ecx 底', '#92400e', '#fef3c7'],
    ['节点名 · edx 底', '#9d174d', '#fce7f3'],
    ['节点名 · 溢出底', '#991b1b', '#fee2e2'],
    ['节点名 · 度数底色 1', '#5b6675', '#f1f5f9'],
    ['节点名 · 度数底色 2', '#3b56d4', '#eef1fe'],
    ['节点名 · 度数底色 3', '#3730a3', '#e0e7ff'],
    ['节点名 · 度数底色 4', '#5b21b6', '#ddd6fe'],
    ['节点名 · 度数底色 5', '#6b21a8', '#f3e8ff'],
    ['栈帧 · 实参', '#075985', '#e0f2fe'],
    ['栈帧 · 返回地址', '#92400e', '#fef3c7'],
    ['栈帧 · 旧 ebp', '#5b21b6', '#ede9fe'],
    ['栈帧 · 保存寄存器', '#065f46', '#d1fae5'],
    ['栈帧 · 溢出槽', '#991b1b', '#fee2e2'],
    ['对照图 · 通过那行字', '#047857', '#ffffff'],
    ['对照图 · 失败那行字', '#b91c1c', '#ffffff'],
    ['画布正文（--text-dim）', '#4b5563', '#ffffff'],
    ['画布次要字（--text-mute）', '#6b7280', '#ffffff'],
    ['清单隔行底上的字', '#4b5563', '#e9eef6'],
    ['摘点栈 · 当前行', '#3b56d4', '#eef1fe'],
    ['摘点栈 · 溢出行', '#991b1b', '#fef2f2']
  ],
  graphic: [
    ['描边 eax ／ 自己的填充', '#3730a3', '#e0e7ff'],
    ['描边 ebx ／ 自己的填充', '#065f46', '#d1fae5'],
    ['描边 ecx ／ 自己的填充', '#92400e', '#fef3c7'],
    ['描边 edx ／ 自己的填充', '#9d174d', '#fce7f3'],
    ['描边 溢出 ／ 自己的填充', '#991b1b', '#fee2e2'],
    ['描边 度数1 ／ 自己的填充', '#5b6675', '#f1f5f9'],
    ['描边 度数5 ／ 自己的填充', '#6b21a8', '#f3e8ff'],
    ['描边 eax ／ 白底（轮廓要看得见）', '#3730a3', '#ffffff'],
    ['描边 度数1 ／ 白底', '#5b6675', '#ffffff'],
    ['入口团紫环 ／ 白底', '#8b5cf6', '#ffffff'],
    ['当前节点蓝环 ／ 白底', '#4f6ef7', '#ffffff'],
    ['入口团的边 ／ 白底', '#8b5cf6', '#ffffff'],
    ['普通干涉边 ／ 白底', '#8493a6', '#ffffff'],
    ['对照图 一致格 ／ 白底', '#059669', '#ffffff'],
    ['对照图 对不上格 ／ 白底', '#dc2626', '#ffffff']
  ],
  dim: [
    ['已摘掉的节点（刻意压暗）', '#cbd5e1', '#f8fafc'],
    ['已生成的汇编行（刻意压暗）', '#6b7280', '#ffffff'],
    ['清单隔行底色 vs 纯白（只是冗余提示）', '#e9eef6', '#ffffff']
  ]
};

/* -------------------------------------------------------------------------- */
(async () => {
  fs.mkdirSync(SHOT, { recursive: true });
  const { chromium } = loadPlaywright();
  const edge = findEdge();
  const browser = await chromium.launch(edge ? { executablePath: edge, headless: true }
                                             : { headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  await page.goto('file:///' + SRC.replace(/\\/g, '/') + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(350);

  /* ===================== 一、画布配色表的静态对比度 ===================== */
  console.log('════ 一、画布配色对比度（WCAG 相对亮度比） ════');

  /* 先拿 CSS 里 .reg-chip.* 的真实颜色核对画布用的那几组，防两边跑偏 */
  const cssChip = await page.evaluate(function () {
    const probe = document.createElement('span');
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    document.body.appendChild(probe);
    const out = {};
    ['eax', 'ebx', 'ecx', 'edx', 'spill'].forEach(function (k) {
      probe.className = 'reg-chip ' + k;
      probe.innerHTML = '<span class="rv">x</span>';
      const cs = getComputedStyle(probe);
      const rv = getComputedStyle(probe.querySelector('.rv'));
      out[k] = { bg: cs.backgroundColor, fg: rv.color };
    });
    probe.remove();
    return out;
  });

  const drift = [];
  [['eax', '#e0e7ff', '#3730a3'], ['ebx', '#d1fae5', '#065f46'],
   ['ecx', '#fef3c7', '#92400e'], ['edx', '#fce7f3', '#9d174d'],
   ['spill', '#fee2e2', '#991b1b']].forEach(function (row) {
    const k = row[0], css = cssChip[k];
    if (!css) { drift.push(k + '：CSS 里没有这个类'); return; }
    const b = rgbOf(css.bg), fg = rgbOf(css.fg), eb = rgbOf(row[1]), ef = rgbOf(row[2]);
    const same = (a, c) => a && c && a[0] === c[0] && a[1] === c[1] && a[2] === c[2];
    if (!same(b, eb)) drift.push(k + ' 底色 CSS=' + css.bg + ' 画布=' + row[1]);
    if (!same(fg, ef)) drift.push(k + ' 字色 CSS=' + css.fg + ' 画布=' + row[2]);
  });
  check('画布配色与 CSS 的 .reg-chip.* 一致（不许各写各的）',
        drift.length === 0, drift.join('；') || '五组全部一致');

  /* 画布上写字的颜色（util.js 的 CpUtil.COLOR.dim / mute）也必须和 CSS 变量一致：
     画布上画的字和面板里写的字是同一段话的两半，颜色对不上会很扎眼 */
  const cssText = await page.evaluate(function () {
    const cs = getComputedStyle(document.documentElement);
    return { dim: cs.getPropertyValue('--text-dim').trim(),
             mute: cs.getPropertyValue('--text-mute').trim() };
  });
  const utilColor = await page.evaluate(function () {
    return { dim: window.CpUtil.COLOR.dim, mute: window.CpUtil.COLOR.mute };
  });
  const textDrift = [];
  const eqColor = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  if (!eqColor(cssText.dim, utilColor.dim)) {
    textDrift.push('dim：CSS ' + cssText.dim + ' / 画布 ' + utilColor.dim);
  }
  if (!eqColor(cssText.mute, utilColor.mute)) {
    textDrift.push('mute：CSS ' + cssText.mute + ' / 画布 ' + utilColor.mute);
  }
  check('画布字色与 CSS 的 --text-dim / --text-mute 一致', textDrift.length === 0,
        textDrift.join('；') || ('dim ' + utilColor.dim + '　mute ' + utilColor.mute));

  let worstText = { r: 99 }, worstGraphic = { r: 99 }, worstDim = { r: 99 };
  CANVAS_PAIRS.text.forEach(function (p) {
    const r = contrast(p[1], p[2]);
    if (r < worstText.r) worstText = { r: r, n: p[0] };
    check('正文 ' + p[0], r >= 4.5, '对比度 ' + f2(r), r < 4.5 && r >= 4.0);
  });
  CANVAS_PAIRS.graphic.forEach(function (p) {
    const r = contrast(p[1], p[2]);
    if (r < worstGraphic.r) worstGraphic = { r: r, n: p[0] };
    check('图形 ' + p[0], r >= 3.0, '对比度 ' + f2(r), r < 3.0 && r >= 2.6);
  });
  CANVAS_PAIRS.dim.forEach(function (p) {
    const r = contrast(p[1], p[2]);
    if (r < worstDim.r) worstDim = { r: r, n: p[0] };
    check('压暗 ' + p[0], r >= 1.15, '对比度 ' + f2(r));
  });
  console.log('  最差：正文 ' + worstText.n + ' ' + f2(worstText.r) +
    '　图形 ' + worstGraphic.n + ' ' + f2(worstGraphic.r) +
    '　压暗 ' + worstDim.n + ' ' + f2(worstDim.r));

  /* ===================== 二、DOM 上实际生效的颜色 ===================== */
  console.log('\n════ 二、页面上实际生效的文字对比度 ════');
  /* 先把代码生成页跑到最后一帧：只有到这一步，所有面板才都有内容。
     一上来就查 .asm-row 是查不到的 —— 那时候目标代码还没生成，元素根本没建出来。 */
  await page.click('.tab[data-view="codegen"]');
  await page.waitForTimeout(260);
  await page.click('#cgReset');
  await page.waitForTimeout(120);
  let g0 = 0;
  while (g0++ < 95) {
    const d0 = await page.evaluate(function () {
      return document.getElementById('cgStep').disabled;
    });
    if (d0) break;
    await page.click('#cgStep');
    await page.waitForTimeout(18);
  }
  const SEL = [
    ['.desc-box', '算例说明'], ['.note-line', '辅助说明行'], ['.stat .k', '统计项名'],
    ['.stat .v', '统计项值'], ['.hint', '卡片右上提示'], ['.badge', '阶段徽标'],
    ['#cgNote', '这一步在讲什么'], ['.inv-head', '自检结论条'],
    ['table.inv-tbl td', '自检表正文'], ['.asm-row .at', '汇编指令'],
    ['.asm-row .ai', '汇编行号'], ['.live-row .lv', '活跃集合'],
    ['.frame-row .fx', '栈帧偏移'], ['.frame-row .fl', '栈帧行说明'], ['.ev-row .ev-c', '步骤日志'],
    ['.legend .item', '图例文字'], ['.kv-line .v', '着色步骤']
  ];
  const bad = [];
  const domRows = await page.evaluate(function (sels) {
    function effBg(el) {
      let n = el;
      while (n && n.nodeType === 1) {
        const bg = getComputedStyle(n).backgroundColor;
        const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/.exec(bg);
        if (m && (m[4] === undefined || Number(m[4]) > 0.05)) return bg;
        n = n.parentElement;
      }
      return 'rgb(255,255,255)';
    }
    const out = [];
    sels.forEach(function (s) {
      const el = document.querySelector(s[0]);
      if (!el) { out.push({ sel: s[0], name: s[1], missing: true }); return; }
      const cs = getComputedStyle(el);
      out.push({
        sel: s[0], name: s[1], color: cs.color, bg: effBg(el),
        size: parseFloat(cs.fontSize), weight: cs.fontWeight
      });
    });
    return out;
  }, SEL);

  domRows.forEach(function (r) {
    if (r.missing) { check('DOM ' + r.name, false, r.sel + ' 没找到'); return; }
    const ratio = contrast(r.color, r.bg);
    const big = r.size >= 18.66 || (r.size >= 14 && Number(r.weight) >= 700);
    const need = big ? 3.0 : 4.5;
    if (ratio < need) bad.push(r.name + ' ' + f2(ratio) + '（需 ' + need + '）');
    check('DOM ' + r.name + '（' + r.size + 'px）', ratio >= need,
          '对比度 ' + f2(ratio) + '／需 ' + need, ratio < need && ratio >= need - 0.4);
  });

  /* ===================== 三、画布真的画了东西 ===================== */
  console.log('\n════ 三、画布逐阶段渲染检查 ════');
  await page.click('.tab[data-view="codegen"]');
  await page.waitForTimeout(300);
  await page.click('#cgReset');
  await page.waitForTimeout(150);

  const seen = {};
  let guard = 0;
  while (guard++ < 95) {
    const info = await page.evaluate(function () {
      const t = (document.getElementById('cgPhase').innerText || '').trim().split('\n');
      const cv = document.getElementById('cgCanvas');
      const ctx = cv.getContext('2d');
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let ink = 0, tot = 0;
      const set = {};
      for (let i = 0; i < d.length; i += 4 * 5) {
        tot++;
        if (d[i + 3] > 8) { ink++; set[d[i] + ',' + d[i + 1] + ',' + d[i + 2]] = 1; }
      }
      return { ph: t[t.length - 1].trim(), h: cv.style.height,
               ink: ink / Math.max(1, tot), colors: Object.keys(set).length };
    });
    if (!seen[info.ph]) seen[info.ph] = info;
    const d = await page.evaluate(function () { return document.getElementById('cgStep').disabled; });
    if (d) break;
    await page.click('#cgStep');
    await page.waitForTimeout(28);
  }

  const keys = Object.keys(seen);
  check('截到 9 个阶段', keys.length === 9, keys.length + ' 个：' + keys.join(' / '));
  keys.forEach(function (k) {
    const i = seen[k];
    check('画布[' + k + '] 有内容', i.ink > 0.002,
          '非空像素 ' + (i.ink * 100).toFixed(2) + '%　高 ' + i.h);
    check('画布[' + k + '] 不是一片纯色', i.colors >= 4, '颜色种类 ' + i.colors + ' 种');
  });

  /* 干涉图那一张单独留档，人工复核用 */
  await page.evaluate(function () {
    document.getElementById('cgCanvas').scrollIntoView({ block: 'center' });
  });
  await page.waitForTimeout(80);
  const rect = await page.evaluate(function () {
    const b = document.getElementById('cgCanvas').getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  });
  await page.screenshot({
    path: nodePath.join(SHOT, '视觉探针-末帧画布.png'),
    clip: { x: Math.round(rect.x), y: Math.round(rect.y),
            width: Math.round(rect.width), height: Math.round(rect.height) }
  });

  /* ===================== 四、控制台 ===================== */
  console.log('\n════ 四、控制台 ════');
  check('没有 console error / 未捕获异常', errs.length === 0,
        errs.length ? errs.slice(0, 3).join(' ｜ ') : '一条都没有');

  await browser.close();

  const fail = results.filter(r => !r.pass);
  const warn = results.filter(r => r.pass && r.warn);
  console.log('\n════════════════════════════════════════════════════════════');
  console.log('  视觉层：通过 ' + (results.length - fail.length) + '，失败 ' + fail.length +
    (warn.length ? '，告警 ' + warn.length : ''));
  console.log('  截图： ' + nodePath.join(SHOT, '视觉探针-末帧画布.png'));
  console.log('════════════════════════════════════════════════════════════');
  if (fail.length) fail.forEach(function (r) { console.log('  ✘ ' + r.name); });
  process.exit(fail.length ? 1 : 0);
})().catch(function (e) { console.error('探针自身出错：', e); process.exit(2); });

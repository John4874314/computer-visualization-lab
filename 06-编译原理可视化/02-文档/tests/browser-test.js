/**
 * 浏览器层验收：用 playwright-core 驱动系统 Edge（无头）打开 index.html，
 * 走一遍五个视图与全部交互，抓 console 报错，逐阶段截图。
 * ============================================================================
 * 用法： node browser-test.js
 * 依赖： playwright-core —— 先试 require('playwright-core')，
 *       再试本机 WorkBuddy 的 node_modules；可用 CB_NODE_MODULES 指定。
 *       浏览器：系统 Edge；找不到就让 playwright 用自带的 chromium。
 * ----------------------------------------------------------------------------
 * 判据（不是「跑完没崩」就算了）：
 *   ① 五个视图都能激活，且各自的画布上真的画了东西（非空像素占比 > 0.2%）
 *   ② 四个页面控制器都注册上了，init/onShow 都在
 *   ③ 代码生成页 9 个阶段每个都截到图
 *   ④ 一路点下来 console 一条 error 都没有，也没有未捕获异常
 *   ⑤ K 滑块真的改变溢出名单（spill 算例：K=4 → 2 个，K=2 → 6 个）
 *   ⑥ 拖 K 之后仍停在同一个阶段（不许把人弹回第 1 帧）
 *   ⑦ 六个算例跑到末帧，不变量全过、逐点对照全一致
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');

const PROJ = path.resolve(__dirname, '../..');
const SRC = path.join(PROJ, '01-源码');
const SHOT = path.join(PROJ, '04-构建产物', '验收截图');

function loadPlaywright() {
  const cands = [];
  if (process.env.CB_NODE_MODULES) {
    cands.push(path.join(process.env.CB_NODE_MODULES, 'playwright-core'));
  }
  cands.push('playwright-core');
  cands.push('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');
  for (const c of cands) { try { return require(c); } catch (e) { /* 继续找 */ } }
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

const { chromium } = loadPlaywright();

const results = [];
function ok(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log((pass ? '  ✔ ' : '  ✘ ') + name + (detail ? '　' + detail : ''));
}

/* 画布上非背景色的像素占比 —— 判断「真的画了东西」而不是一片白 */
async function inkRatio(page, sel) {
  return await page.evaluate(function (s) {
    const cv = document.querySelector(s);
    if (!cv) return -1;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    if (!W || !H) return -1;
    const d = ctx.getImageData(0, 0, W, H).data;
    let ink = 0, total = 0;
    for (let i = 0; i < d.length; i += 4 * 7) {          /* 抽样，别把 4K 画布全扫一遍 */
      total++;
      if (d[i + 3] > 8) ink++;
    }
    return ink / Math.max(1, total);
  }, sel);
}

async function phaseOf(page) {
  return await page.evaluate(function () {
    const t = (document.getElementById('cgPhase').innerText || '').trim().split('\n');
    return t[t.length - 1].trim();
  });
}

(async () => {
  fs.mkdirSync(SHOT, { recursive: true });
  const edge = findEdge();
  const browser = await chromium.launch(edge ? { executablePath: edge, headless: true }
                                             : { headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', e => errors.push('[pageerror] ' + e.message));
  page.on('requestfailed', r => errors.push('[404?] ' + r.url() + ' ' + (r.failure() || {}).errorText));

  const url = 'file:///' + SRC.replace(/\\/g, '/') + '/index.html';
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(400);

  console.log('════ ① 四个页面控制器注册 ════');
  const pages = await page.evaluate(function () {
    const P = window.CpPages || {};
    const need = ['lex', 'parse', 'ir', 'codegen'];
    return need.map(function (k) {
      return { k: k, has: !!(P[k] && typeof P[k].init === 'function' && typeof P[k].onShow === 'function') };
    });
  });
  pages.forEach(p => ok('CpPages.' + p.k + ' 已注册', p.has));

  console.log('════ ② 五个视图轮流激活 ════');
  const views = [
    { tab: 'lex', canvas: '#lexCanvas', shot: '01-词法分析.png' },
    { tab: 'parse', canvas: '#pgCanvas', shot: '02-语法分析.png' },
    { tab: 'ir', canvas: '#irCanvas', shot: '03-中间代码.png' },
    { tab: 'codegen', canvas: '#cgCanvas', shot: '04-代码生成.png' },
    { tab: 'doc', canvas: null, shot: '05-说明.png' }
  ];
  for (const v of views) {
    await page.click('.tab[data-view="' + v.tab + '"]');
    await page.waitForTimeout(320);
    const active = await page.evaluate(function (t) {
      const s = document.getElementById('view-' + t);
      return !!(s && s.classList.contains('active'));
    }, v.tab);
    ok('视图 ' + v.tab + ' 激活', active);

    if (v.canvas) {
      const r = await inkRatio(page, v.canvas);
      ok('  ' + v.tab + ' 画布有内容', r > 0.002, '非空像素 ' + (r * 100).toFixed(2) + '%');
    }
    await page.screenshot({ path: path.join(SHOT, v.shot), fullPage: false });
  }

  console.log('════ ③ 各视图单步交互 ════');
  const steppers = [
    { tab: 'lex', btn: '#lexStep' },
    { tab: 'parse', btn: '#pgStep' },
    { tab: 'ir', btn: '#irStep' },
    { tab: 'codegen', btn: '#cgStep' }
  ];
  for (const s of steppers) {
    await page.click('.tab[data-view="' + s.tab + '"]');
    await page.waitForTimeout(200);
    for (let i = 0; i < 6; i++) { await page.click(s.btn); await page.waitForTimeout(60); }
    const r = await inkRatio(page, s.tab === 'codegen' ? '#cgCanvas'
      : (s.tab === 'lex' ? '#lexCanvas' : (s.tab === 'parse' ? '#pgCanvas' : '#irCanvas')));
    ok(s.tab + ' 单步 6 下后画布仍有内容', r > 0.002, '非空像素 ' + (r * 100).toFixed(2) + '%');
  }

  console.log('════ ④ 代码生成页：9 个阶段逐一截图 ════');
  await page.click('.tab[data-view="codegen"]');
  await page.waitForTimeout(300);
  const PHASES = ['待处理的中间代码', '四元式表', '块级 use / def', '活跃变量分析（逆向迭代）',
                  '建干涉图', '图着色：简化 / 选择', '活动记录布局', '生成目标代码',
                  '把目标代码跑起来对照'];
  const seen = {};
  let guard = 0;
  /* 先回到第 1 帧，再一路单步过去 */
  await page.click('#cgReset');
  await page.waitForTimeout(160);
  while (guard++ < 90) {
    const ph = await phaseOf(page);
    if (!seen[ph]) {
      seen[ph] = true;
      const idx = await page.evaluate(function () {
        return document.getElementById('cgProgress').textContent.replace(/\s/g, '');
      });
      const f = '04-cg-' + String(Object.keys(seen).length).padStart(2, '0') + '-' +
                ph.replace(/[^\u4e00-\u9fa5A-Za-z]+/g, '_') + '.png';
      await page.screenshot({ path: path.join(SHOT, f), fullPage: false });
    }
    const disabled = await page.evaluate(function () {
      return document.getElementById('cgStep').disabled;
    });
    if (disabled) break;
    await page.click('#cgStep');
    await page.waitForTimeout(45);
  }
  PHASES.forEach(p => {
    const hit = Object.keys(seen).filter(k => k.indexOf(p) >= 0 || p.indexOf(k) >= 0);
    ok('截到阶段「' + p + '」', hit.length > 0, hit.join('/'));
  });

  console.log('════ ⑤ 代码生成页：K 滑块真的改变溢出 ════');
  async function spillAt(K) {
    await page.evaluate(function (k) {
      const s = document.getElementById('cgK');
      s.value = String(k);
      s.dispatchEvent(new Event('input', { bubbles: true }));
    }, K);
    await page.waitForTimeout(260);
    return await page.evaluate(function () {
      const box = document.getElementById('cgStats');
      const st = Array.from(box.querySelectorAll('.stat'))
        .find(e => e.querySelector('.k').textContent === '溢出变量');
      return st ? Number(st.querySelector('.v').textContent) : -1;
    });
  }
  const k4 = await spillAt(4);
  const k2 = await spillAt(2);
  ok('K=4 溢出数读得到', k4 >= 0, '溢出 ' + k4);
  ok('K=2 溢出数读得到', k2 >= 0, '溢出 ' + k2);
  ok('K 变小 → 溢出变多（spill 算例应 2 → 6）', k2 > k4, 'K=4 → ' + k4 + '，K=2 → ' + k2);
  const kv = await page.evaluate(function () { return document.getElementById('cgKVal').textContent; });
  ok('滑块数值跟着显示', kv === '2', 'KVal = ' + kv);

  /* 拖滑块不能把人弹回第 1 帧 —— 应该停在同一个阶段 */
  const phBefore = await phaseOf(page);
  const phAfter = await (async () => { await spillAt(3); return phaseOf(page); })();
  ok('拖 K 之后仍停在「' + phBefore + '」阶段', phBefore === phAfter,
     '拖之前 ' + phBefore + ' → 拖之后 ' + phAfter);

  console.log('════ ⑥ 换算例：滑块复位到算例自带的寄存器数 ════');
  await page.evaluate(function () {
    const s = document.getElementById('cgPreset');
    s.value = 'spillHard';
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const kv2 = await page.evaluate(function () { return document.getElementById('cgKVal').textContent; });
  ok('换到 spillHard 后 K 复位为 2', kv2 === '2', 'KVal = ' + kv2);
  await page.screenshot({ path: path.join(SHOT, '04-cg-10-spillHard初始.png'), fullPage: false });

  console.log('════ ⑦ 每个算例都能跑通 ════');
  for (const key of ['regWarm', 'spill', 'spillHard', 'liveLoop', 'liveBranch', 'minimal']) {
    const info = await page.evaluate(function (k) {
      const s = document.getElementById('cgPreset');
      s.value = k;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return null;
    }, key);
    await page.waitForTimeout(240);
    /* 跑到最后一帧 */
    await page.click('#cgReset');
    await page.waitForTimeout(80);
    let n = 0;
    while (n++ < 80) {
      const d = await page.evaluate(function () { return document.getElementById('cgStep').disabled; });
      if (d) break;
      await page.click('#cgStep');
      await page.waitForTimeout(20);
    }
    const r = await page.evaluate(function () {
      const last = document.getElementById('cgNote').innerText || '';
      const inv = document.querySelector('#cgInv .inv-head');
      const run = document.querySelector('#cgRunBox .verdict');
      return {
        progress: document.getElementById('cgProgress').textContent.replace(/\s/g, ''),
        invCls: inv ? inv.className : '',
        invTxt: inv ? inv.innerText : '',
        runTxt: run ? run.innerText.slice(0, 42) : ''
      };
    });
    const invOk = r.invCls.indexOf('bad') < 0 && r.invTxt.indexOf('不成立') < 0;
    const runOk = r.runTxt.indexOf('全部一致') >= 0;
    ok('算例 ' + key + ' 末帧不变量全过', invOk, r.invTxt.replace(/\n/g, ' ').slice(0, 46));
    ok('  算例 ' + key + ' 逐点对照全一致', runOk, r.progress + ' 帧　' + r.runTxt);
  }

  console.log('════ ⑧ 控制台干净 ════');
  ok('没有 console error / 未捕获异常 / 资源 404', errors.length === 0,
     errors.length ? errors.slice(0, 4).join(' ｜ ') : '一条都没有');

  await browser.close();

  const bad = results.filter(r => !r.pass);
  console.log('\n════════════════════════════════════');
  console.log('通过 ' + (results.length - bad.length) + '，失败 ' + bad.length);
  if (bad.length) bad.forEach(b => console.log('  ✘ ' + b.name + '　' + b.detail));
  console.log('截图目录：' + SHOT);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('脚本本身出错：', e); process.exit(2); });

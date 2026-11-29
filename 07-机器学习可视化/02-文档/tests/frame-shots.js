/**
 * 生成 04-构建产物/验证截图 下的「末帧画布」。
 *
 * 对标 06 里的 验证探针-末帧画布.png：项目六只有一台画布，所以一张就够；
 * 本项目有四个页面，所以各出一张。
 *
 * 做法：进页面 → 选一个能体现该页特点的算例 → 一路单步到末帧 → 只截画布区域。
 * 不走「直接跳到末帧」的捷径 —— 走的是和用户一样的路径（点单步按钮），
 * 顺带把 replay 整条链路也过一遍。
 */
const fs = require('fs'), path = require('path');

/* ---------- 路径与依赖：自动探测 + 环境变量覆盖 ----------
   playwright-core 依次找：CB_NODE_MODULES → 直接 require → 本机 WorkBuddy 工作区；
   浏览器依次找：CB_EDGE → 系统 Edge 的两个常见安装位置；
   项目内部路径一律由 __dirname 推出来 —— 整个文件夹拷到别的机器上也能跑测试。 */
const PROJ = path.resolve(__dirname, '..', '..');
const SRC  = path.join(PROJ, '01-源码');
const SHOT = path.join(PROJ, '04-构建产物', '验收截图');

function loadPlaywright() {
  const cands = [];
  if (process.env.CB_NODE_MODULES) cands.push(path.join(process.env.CB_NODE_MODULES, 'playwright-core'));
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

const { chromium } = loadPlaywright();
const EDGE = findEdge();
if (!EDGE) throw new Error('找不到 Edge。用 CB_EDGE 指定浏览器可执行文件的路径。');
const OUT = path.join(PROJ, '04-构建产物', '验证截图');

/* 每页挑一个算例：挑的是「末帧信息量最大」的那个 */
const VIEWS = [
  { view: 'grad', pre: 'grad', preset: 'ravine', canvas: '#gradCanvas', sel: '#gradPreset', step: '#gradStep', file: '视觉探针-末帧画布-梯度下降.png' },
  { view: 'nn', pre: 'nn', preset: 'xor', canvas: '#nnCanvas', sel: '#nnPreset', step: '#nnStep', file: '视觉探针-末帧画布-神经网络.png' },
  { view: 'conv', pre: 'conv', preset: 'padSame', canvas: '#convCanvas', sel: '#convPreset', step: '#convStep', file: '视觉探针-末帧画布-卷积网络.png' },
  { view: 'classic', pre: 'cl', preset: 'treeWeather', canvas: '#clCanvas', sel: '#clPreset', step: '#clStep', file: '视觉探针-末帧画布-经典算法.png' }
];

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('requestfailed', r => errs.push('requestfailed: ' + r.url()));
  await page.goto('file:///' + SRC.replace(/\\/g, '/') + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(600);

  const report = [];
  for (const v of VIEWS) {
    await page.click('.tab[data-view="' + v.view + '"]');
    await page.waitForTimeout(200);

    /* 换算例（派发 change，和用户选下拉框同一条路径） */
    await page.evaluate(function (o) {
      const s = document.querySelector(o.sel);
      s.value = o.preset;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }, v);
    await page.waitForTimeout(250);

    /* 读总帧数（页面上那个 n / m 的进度标签），然后老老实实点够那么多次单步 */
    const prog = '#' + v.pre + 'Progress';
    const read = async function () {
      return (await page.evaluate(s => document.querySelector(s).textContent, prog)).trim();
    };
    const first = await read();
    const total = parseInt(first.split('/')[1], 10);
    if (!total) throw new Error(v.view + ' 读不到帧总数，进度标签 = ' + first);
    for (let i = 1; i < total; i++) await page.click(v.step);
    await page.waitForTimeout(200);

    const frameText = await read();
    if (parseInt(frameText.split('/')[0], 10) !== total) {
      throw new Error(v.view + ' 没推到末帧：' + frameText + '（应为 ' + total + '/' + total + '）');
    }

    const el = await page.$(v.canvas);
    await el.screenshot({ path: path.join(OUT, v.file) });
    const st = fs.statSync(path.join(OUT, v.file));
    report.push({ view: v.view, preset: v.preset, frameText: frameText, file: v.file, size: st.size });
    console.log('  ✔ ' + v.view + '　' + v.preset + '　推进到 ' + frameText + '　→ ' + v.file + '　' + st.size + ' B');
  }

  console.log(errs.length ? '\n控制台异常：\n' + errs.join('\n') : '\n控制台干净：一条异常都没有');
  await browser.close();
  console.log('\n共 ' + report.length + ' 张，落在 ' + OUT);
  process.exit(errs.length ? 1 : 0);
})();

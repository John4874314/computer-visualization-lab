/**
 * 总入口页验证：
 *   ① 七张卡片都在，且 href 指向真实存在的文件
 *   ② 每张卡片的序号、标题非空
 *   ③ 页面无 console error / 资源加载失败
 *   ④ 出一张整页截图供人眼核对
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
/* 上级入口页在实验室根目录，也就是项目目录的上一级 */
const ROOT = path.resolve(PROJ, '..');
const ENTRY = path.join(ROOT, '总入口.html');

const results = [];
const ok = (n, p, d) => { results.push({ n, p: !!p, d: d || '' }); console.log((p ? '  ✔ ' : '  ✘ ') + n + (d ? '　' + d : '')); };

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } });
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('requestfailed', r => errs.push('requestfailed: ' + r.url()));

  await page.goto('file:///' + ENTRY.replace(/\\/g, '/'), { waitUntil: 'load' });
  await page.waitForTimeout(400);

  const cards = await page.$$eval('a.card', els => els.map(e => ({
    cls: e.className,
    href: e.getAttribute('href'),
    ico: (e.querySelector('.ico') || {}).textContent || '',
    h2: (e.querySelector('h2') || {}).textContent || '',
    sub: (e.querySelector('.sub') || {}).textContent || '',
    lis: Array.from(e.querySelectorAll('li')).length,
    metas: Array.from(e.querySelectorAll('.meta span')).map(s => s.textContent),
    go: (e.querySelector('.go') || {}).textContent || ''
  })));

  ok('卡片数 = 7', cards.length === 7, '实测 ' + cards.length);
  cards.forEach(function (c, i) {
    const abs = path.join(ROOT, decodeURIComponent(c.href));
    const exists = fs.existsSync(abs);
    ok('卡片' + (i + 1) + ' 链接指向真实文件', exists,
      c.href + (exists ? '　' + fs.statSync(abs).size + ' B' : '　【缺失】'));
    ok('卡片' + (i + 1) + ' 序号/标题非空', c.ico.trim() !== '' && c.h2.trim() !== '',
      c.ico.trim() + '　' + c.h2.trim());
    ok('卡片' + (i + 1) + ' 有要点与统计', c.lis > 0 && c.metas.length > 0,
      c.lis + ' 条要点，统计：' + c.metas.join(' / '));
  });

  /* 卡片顺序必须是 01..07 */
  const order = cards.map(c => c.href.split('/')[0].slice(0, 2)).join(',');
  ok('卡片顺序为 01~07', order === '01,02,03,04,05,06,07', order);

  /* 徽章里的累计项数 */
  const badges = await page.$$eval('.badge', els => els.map(e => e.textContent));
  ok('徽章含「累计 3774 项」', badges.some(b => /3774/.test(b)), badges.join(' | '));

  /* 七张卡片的顶边颜色互不相同（视觉上要能区分） */
  const colors = await page.$$eval('a.card', els =>
    els.map(e => getComputedStyle(e, '::before').backgroundImage));
  ok('七张卡片顶边配色互不相同', new Set(colors).size === 7, '去重后 ' + new Set(colors).size + ' 种');

  ok('控制台干净', errs.length === 0, errs.length ? errs.join(' ; ') : '一条都没有');

  const shotPath = path.join(PROJ, '04-构建产物', '总入口页-七个项目.png');
  await page.screenshot({ path: shotPath, fullPage: true });
  console.log('\n截图：' + shotPath);

  await browser.close();
  const fail = results.filter(r => !r.p).length;
  console.log('\n════════════════════════════════════════');
  console.log('通过 ' + (results.length - fail) + '，失败 ' + fail);
  console.log('════════════════════════════════════════');
  process.exit(fail ? 1 : 0);
})();

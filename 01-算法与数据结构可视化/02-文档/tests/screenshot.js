/* 截图脚本：把三个模块的实际运行画面抓下来，用于人工核验视觉效果 */
const path = require('path');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PAGE = 'file:///' + path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/');
const OUT = path.resolve(__dirname, '../../04-构建产物');

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, deviceScaleFactor: 1.5 });

  await page.goto(PAGE, { waitUntil: 'load' });
  await page.waitForTimeout(800);

  /* ---------- 1. 排序模块：跑到中途截一张，体现高亮 ---------- */
  await page.selectOption('#algoSelect', 'quick');
  await page.fill('#sizeRange', '70');
  await page.dispatchEvent('#sizeRange', 'input');
  await page.fill('#speedRange', '42');
  await page.dispatchEvent('#speedRange', 'input');
  await page.waitForTimeout(200);
  await page.click('#btnStart');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, '截图-1-排序运行中.png') });
  console.log('已截图：排序运行中');

  // 等它跑完
  await page.waitForTimeout(14000);
  await page.screenshot({ path: path.join(OUT, '截图-2-排序完成.png') });
  console.log('已截图：排序完成');

  /* ---------- 2. 迷宫：生成 + 寻路 ---------- */
  await page.click('.tab[data-view="maze"]');
  await page.waitForTimeout(300);
  await page.selectOption('#mazeGenSelect', 'prim');
  await page.click('#btnGenMaze');
  await page.waitForTimeout(3500);
  await page.screenshot({ path: path.join(OUT, '截图-3-迷宫生成完成.png') });
  console.log('已截图：迷宫生成完成');

  await page.selectOption('#mazeSearchSelect', 'astar');
  await page.waitForTimeout(200);
  await page.click('#btnSearch');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(OUT, '截图-4-A星寻路中.png') });
  console.log('已截图：A* 寻路中');

  await page.waitForTimeout(9000);
  await page.screenshot({ path: path.join(OUT, '截图-5-寻路完成.png') });
  console.log('已截图：寻路完成');

  /* ---------- 3. 图算法 ---------- */
  await page.click('.tab[data-view="graph"]');
  await page.waitForTimeout(300);
  await page.fill('#graphSpeedRange', '88');
  await page.dispatchEvent('#graphSpeedRange', 'input');
  await page.selectOption('#graphPresetSelect', 'weighted');
  await page.click('#btnLoadPreset');
  await page.waitForTimeout(200);
  await page.selectOption('#graphAlgoSelect', 'kruskal');
  await page.click('#btnRunGraph');
  await page.waitForTimeout(7000);
  await page.screenshot({ path: path.join(OUT, '截图-6-Kruskal最小生成树.png') });
  console.log('已截图：Kruskal 运行中');

  await page.waitForTimeout(4000);

  // 再看 Dijkstra
  await page.selectOption('#graphAlgoSelect', 'dijkstra');
  await page.waitForTimeout(200);
  await page.click('#btnLoadPreset');
  await page.waitForTimeout(200);
  await page.click('#btnRunGraph');
  await page.waitForTimeout(8000);
  await page.screenshot({ path: path.join(OUT, '截图-7-Dijkstra最短路.png') });
  console.log('已截图：Dijkstra 运行中');

  await page.waitForTimeout(4000);
  await page.screenshot({ path: path.join(OUT, '截图-8-Dijkstra完成.png') });

  // 拓扑排序
  await page.selectOption('#graphPresetSelect', 'dag');
  await page.click('#btnLoadPreset');
  await page.waitForTimeout(300);
  await page.check('#directedCheck');
  await page.selectOption('#graphAlgoSelect', 'topo-kahn');
  await page.click('#btnRunGraph');
  await page.waitForTimeout(9000);
  await page.screenshot({ path: path.join(OUT, '截图-9-拓扑排序.png') });
  console.log('已截图：拓扑排序');

  /* ---------- 4. 说明页 ---------- */
  await page.click('.tab[data-view="about"]');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '截图-10-说明页.png'), fullPage: true });
  console.log('已截图：说明页');

  await browser.close();
  console.log('\n全部截图完成');
})().catch(e => { console.error(e); process.exitCode = 1; });

/**
 * 生成各模块运行截图
 * ============================================================
 * 经验：截图脚本最容易犯的错是「等待时间不够」——截到的是半成品画面，
 * 让人误以为程序有 bug。这里统一把速度拉到高位并留足等待时间。
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL = 'file:///' + path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');
const OUT = path.resolve(__dirname, '../../04-构建产物');

(async () => {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const p = await b.newPage({ viewport: { width: 1500, height: 1000 } });
  p.on('pageerror', e => console.log('[PAGEERROR]', e.message));

  await p.goto(URL, { waitUntil: 'load' });
  await p.waitForTimeout(800);

  /* ---------- 1. CPU 调度：运行中 ---------- */
  await p.fill('#speedRange', '82');
  await p.dispatchEvent('#speedRange', 'input');
  await p.selectOption('#algoSelect', 'srtf');
  await p.waitForTimeout(250);
  await p.click('#btnReset');
  await p.click('#btnRun');
  await p.waitForTimeout(900);
  await p.screenshot({ path: path.join(OUT, '截图-1-调度运行中.png') });
  console.log('✓ 截图-1-调度运行中.png');

  /* ---------- 2. CPU 调度：完成 ---------- */
  await p.fill('#speedRange', '96');
  await p.dispatchEvent('#speedRange', 'input');
  await p.click('#btnReset');
  await p.waitForTimeout(200);
  await p.click('#btnRun');
  await p.waitForTimeout(4000);
  await p.screenshot({ path: path.join(OUT, '截图-2-调度完成.png') });
  console.log('✓ 截图-2-调度完成.png');

  /* 顺带截一张 RR 的甘特图，展示时间片切分 */
  await p.selectOption('#algoSelect', 'rr');
  await p.waitForTimeout(250);
  await p.click('#btnReset');
  await p.click('#btnRun');
  await p.waitForTimeout(4000);
  await p.screenshot({ path: path.join(OUT, '截图-3-时间片轮转.png') });
  console.log('✓ 截图-3-时间片轮转.png');

  /* ---------- 4. 内存 · 动态分区 ---------- */
  await p.click('.tab[data-view="memory"]');
  await p.waitForTimeout(400);

  async function alloc(pid, size) {
    await p.fill('#opPid', pid);
    await p.fill('#opSize', String(size));
    await p.click('#btnAlloc');
    await p.waitForTimeout(220);
  }
  await alloc('作业A', 130);
  await alloc('作业B', 60);
  await alloc('作业C', 100);
  await alloc('作业D', 90);
  await p.fill('#opPid', '作业B');
  await p.click('#btnFree');
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(OUT, '截图-4-动态分区分配.png') });
  console.log('✓ 截图-4-动态分区分配.png');

  /* 紧凑前后对比 */
  await p.click('#btnCompact');
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(OUT, '截图-5-内存紧凑后.png') });
  console.log('✓ 截图-5-内存紧凑后.png');

  /* ---------- 6. 页面置换 ---------- */
  await p.selectOption('#memMode', 'paging');
  await p.waitForTimeout(350);
  await p.fill('#replSpeedRange', '70');
  await p.dispatchEvent('#replSpeedRange', 'input');
  await p.selectOption('#replAlgoSelect', 'lru');
  await p.waitForTimeout(300);
  await p.click('#btnReplRun');
  await p.waitForTimeout(1400);
  await p.screenshot({ path: path.join(OUT, '截图-6-页面置换运行中.png') });
  console.log('✓ 截图-6-页面置换运行中.png');

  await p.fill('#replSpeedRange', '96');
  await p.dispatchEvent('#replSpeedRange', 'input');
  await p.click('#btnReplRun');
  await p.waitForTimeout(3500);
  await p.screenshot({ path: path.join(OUT, '截图-7-页面置换完成.png') });
  console.log('✓ 截图-7-页面置换完成.png');

  /* ---------- 8. 死锁：安全序列 ---------- */
  await p.click('.tab[data-view="deadlock"]');
  await p.waitForTimeout(400);
  await p.fill('#dlSpeedRange', '96');
  await p.dispatchEvent('#dlSpeedRange', 'input');
  await p.click('#btnDlRun');
  await p.waitForTimeout(4500);
  await p.screenshot({ path: path.join(OUT, '截图-8-银行家安全序列.png') });
  console.log('✓ 截图-8-银行家安全序列.png');

  /* ---------- 9. 资源分配图 ---------- */
  await p.click('#btnGraphPreset');
  await p.waitForTimeout(600);
  await p.locator('#dlGraphCanvas').scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(OUT, '截图-9-资源分配图死锁.png') });
  console.log('✓ 截图-9-资源分配图死锁.png');

  /* ---------- 10. 说明页 ---------- */
  await p.click('.tab[data-view="doc"]');
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(OUT, '截图-10-说明页.png') });
  console.log('✓ 截图-10-说明页.png');

  await b.close();
  console.log('\n全部截图完成 →', OUT);
})().catch(e => { console.error(e); process.exit(1); });

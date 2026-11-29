/**
 * 调试：死锁页资源分配图 canvas 的尺寸与位置
 */
const path = require('path');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL = 'file:///' + path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const p = await b.newPage({ viewport: { width: 1500, height: 1000 } });
  p.on('pageerror', e => console.log('[PAGEERROR]', e.message));

  await p.goto(URL, { waitUntil: 'load' });
  await p.waitForTimeout(600);

  await p.click('.tab[data-view="deadlock"]');
  await p.waitForTimeout(400);
  await p.click('#btnGraphPreset');
  await p.waitForTimeout(600);

  const info = await p.evaluate(() => {
    const cv = document.getElementById('dlGraphCanvas');
    const wrap = cv.parentElement;
    const r = cv.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const cs = getComputedStyle(cv);
    const ws = getComputedStyle(wrap);
    return {
      canvasAttr: { width: cv.width, height: cv.height },
      canvasStyle: { width: cs.width, height: cs.height, display: cs.display },
      canvasRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      wrapRect: { x: Math.round(wr.x), y: Math.round(wr.y), w: Math.round(wr.width), h: Math.round(wr.height) },
      wrapStyle: { display: ws.display, height: ws.height, pad: ws.padding },
      canvasClientW: wrap.clientWidth
    };
  });
  console.log(JSON.stringify(info, null, 2));

  await b.close();
})();

/**
 * 调试：页面置换播放为何不推进
 */
const path = require('path');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL = 'file:///' + path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const p = await b.newPage({ viewport: { width: 1440, height: 950 } });
  p.on('pageerror', e => console.log('[PAGEERROR]', e.message));
  p.on('console', m => { if (m.type() === 'error') console.log('[CONSOLE-ERR]', m.text()); });

  await p.goto(URL, { waitUntil: 'load' });
  await p.waitForTimeout(600);

  await p.click('.tab[data-view="memory"]');
  await p.waitForTimeout(300);

  console.log('切换前 memMode =', await p.inputValue('#memMode'));
  await p.selectOption('#memMode', 'paging');
  await p.waitForTimeout(300);
  console.log('切换后 memMode =', await p.inputValue('#memMode'));

  const vis = await p.evaluate(() => {
    const c = document.getElementById('pagingCtrl');
    const v = document.getElementById('pagingView');
    const btn = document.getElementById('btnReplRun');
    return {
      ctrlDisplay: getComputedStyle(c).display,
      viewDisplay: getComputedStyle(v).display,
      btnVisible: !!(btn.offsetWidth || btn.offsetHeight),
      btnRect: btn.getBoundingClientRect().toJSON()
    };
  });
  console.log('可见性:', JSON.stringify(vis, null, 2));

  console.log('refInput =', JSON.stringify(await p.inputValue('#refInput')));
  console.log('frameRange =', await p.inputValue('#frameRange'));
  console.log('replAlgoSelect =', await p.inputValue('#replAlgoSelect'));

  /* 手动跑一次算法，确认引擎本身没问题 */
  const manual = await p.evaluate(() => {
    const r = window.MemoryAlgorithms.runReplace('1,2,3,4,1,2,5,1,2,3,4,5', 3, 'fifo');
    return { faults: r.result.faults, frameCount: r.frames.length };
  });
  console.log('手动调用引擎:', JSON.stringify(manual));

  /* 点击开始 */
  await p.click('#btnReplRun');
  console.log('点击后按钮文本 =', await p.textContent('#btnReplRun'));

  for (const t of [200, 600, 1500]) {
    await p.waitForTimeout(t === 200 ? 200 : t === 600 ? 400 : 900);
    const st = await p.evaluate(() => ({
      hint: document.getElementById('replHint').textContent,
      faults: document.getElementById('statFaults').textContent,
      btn: document.getElementById('btnReplRun').textContent,
      note: document.getElementById('replNote').textContent.slice(0, 60)
    }));
    console.log(`t+${t}ms →`, JSON.stringify(st));
  }

  await b.close();
})();

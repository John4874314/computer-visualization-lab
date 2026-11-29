/**
 * ============================================================================
 * 生成运行截图（视觉层验证用）
 * ============================================================================
 * 无头浏览器跑不起来「动画看得对不对」，但能跑出稳定画面供人工逐张核对：
 * 布局有没有塌陷、元素有没有被挤出视口、颜色和字号是否正常。
 * 这一层抓的是算法层与浏览器层都发现不了的观感问题。
 *
 * 用法：node screenshot.js
 * ============================================================================
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, '04-构建产物');
const PAGE_URL = 'file:///' +
  path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');

if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

async function setRange(page, sel, val) {
  await page.fill(sel, String(val));
  await page.dispatchEvent(sel, 'input');
}

async function runToEnd(page, runSel, resetSel) {
  await page.click(resetSel);
  await page.waitForTimeout(120);
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < 12000) {
    if ((await page.textContent(runSel)).trim() === '重播') return;
    await page.waitForTimeout(100);
  }
}

async function stepN(page, stepSel, resetSel, n) {
  await page.click(resetSel);
  await page.waitForTimeout(120);
  for (let i = 0; i < n; i++) {
    await page.click(stepSel);
    await page.waitForTimeout(60);
  }
}

/* 每个场景：切到哪个标签 + 怎么摆布 + 存成什么名字 */
const SHOTS = [
  {
    file: '截图-1-可靠传输-GBN丢包整窗重传.png',
    view: 'reliable',
    note: 'GBN：丢一个分组，整个窗口退回重传（发送 9 次）',
    async setup(page) {
      await page.selectOption('#relProto', 'gbn');
      await page.fill('#relDropData', '1');
      await page.dispatchEvent('#relDropData', 'change');
      await setRange(page, '#relSpeedRange', 100);
      await runToEnd(page, '#relRun', '#relReset');
    }
  },
  {
    file: '截图-2-可靠传输-SR只重传一个.png',
    view: 'reliable',
    note: 'SR：同样丢包，只重传丢失的那一个（发送 7 次）',
    async setup(page) {
      await page.selectOption('#relProto', 'sr');
      await page.fill('#relDropData', '1');
      await page.dispatchEvent('#relDropData', 'change');
      await setRange(page, '#relSpeedRange', 100);
      await runToEnd(page, '#relRun', '#relReset');
    }
  },
  {
    file: '截图-3-可靠传输-停等协议运行中.png',
    view: 'reliable',
    note: '停等协议：窗口恒为 1，发一个等一个',
    async setup(page) {
      await page.selectOption('#relProto', 'sw');
      await page.fill('#relDropData', '0');
      await page.dispatchEvent('#relDropData', 'change');
      await page.waitForTimeout(300);
      await stepN(page, '#relStep', '#relReset', 4);
    }
  },
  {
    file: '截图-4-TCP-三次握手完成.png',
    view: 'tcp',
    note: '三次握手：三个报文段、状态机迁移到 ESTABLISHED',
    async setup(page) {
      await page.selectOption('#tcpPhase', 'handshake');
      await page.selectOption('#tcpDrop', '0');
      await setRange(page, '#tcpSpeedRange', 100);
      await runToEnd(page, '#tcpRun', '#tcpReset');
    }
  },
  {
    file: '截图-5-TCP-完整过程与TIME_WAIT.png',
    view: 'tcp',
    note: '完整过程：三次握手 + 四次挥手，TIME_WAIT 倒计时 2MSL',
    async setup(page) {
      await page.selectOption('#tcpPhase', 'both');
      await page.selectOption('#tcpDrop', '0');
      await setRange(page, '#tcpSpeedRange', 100);
      await runToEnd(page, '#tcpRun', '#tcpReset');
    }
  },
  {
    file: '截图-6-TCP-丢最终ACK触发重传.png',
    view: 'tcp',
    note: '丢最终 ACK：服务器重发 SYN+ACK，客户端补发 ACK',
    async setup(page) {
      await page.selectOption('#tcpPhase', 'handshake');
      await page.selectOption('#tcpDrop', '3');
      await setRange(page, '#tcpSpeedRange', 100);
      await runToEnd(page, '#tcpRun', '#tcpReset');
    }
  },
  {
    file: '截图-7-拥塞控制-慢启动与拥塞避免.png',
    view: 'congestion',
    note: '理想情况：cwnd 先翻倍后线性增长',
    async setup(page) {
      await page.selectOption('#cgScenario', 'none');
      await page.uncheck('#cgShrink');
      await page.fill('#cgRounds', '20');
      await page.dispatchEvent('#cgRounds', 'change');
      await setRange(page, '#cgSpeedRange', 100);
      await runToEnd(page, '#cgRun', '#cgReset');
    }
  },
  {
    file: '截图-8-拥塞控制-超时后重新慢启动.png',
    view: 'congestion',
    note: '第 6 轮超时：ssthresh 减半、cwnd 打回 1 后重新爬升',
    async setup(page) {
      await page.selectOption('#cgScenario', 'timeout');
      await setRange(page, '#cgSpeedRange', 100);
      await runToEnd(page, '#cgRun', '#cgReset');
    }
  },
  {
    file: '截图-9-拥塞控制-快恢复与有效窗口.png',
    view: 'congestion',
    note: '三个重复确认触发快恢复；rwnd 收缩后有效窗口取小',
    async setup(page) {
      await page.selectOption('#cgScenario', 'dup3');
      await page.check('#cgShrink');
      await page.fill('#cgRounds', '16');
      await page.dispatchEvent('#cgRounds', 'change');
      await setRange(page, '#cgSpeedRange', 100);
      await runToEnd(page, '#cgRun', '#cgReset');
    }
  },
  {
    file: '截图-10-CSMA-CD冲突与退避.png',
    view: 'csma',
    note: '两站同时发送：冲突后退避，信道忙时不计时',
    async setup(page) {
      await page.selectOption('#csmaPreset', 'simultaneous');
      await page.selectOption('#csmaBackoff', 'rng');
      await setRange(page, '#csmaCount', 2);
      await setRange(page, '#csmaSpeedRange', 100);
      await runToEnd(page, '#csmaRun', '#csmaReset');
    }
  },
  {
    file: '截图-11-CSMA-CD五站竞争.png',
    view: 'csma',
    note: '五个站点同时抢总线：冲突明显增多但最终都能发出',
    async setup(page) {
      await setRange(page, '#csmaCount', 5);
      await page.selectOption('#csmaBackoff', 'rng');
      await setRange(page, '#csmaSpeedRange', 100);
      await runToEnd(page, '#csmaRun', '#csmaReset');
    }
  },
  {
    file: '截图-12-CSMA-CD退避恒零撞到放弃.png',
    view: 'csma',
    note: '极端情况：退避恒取 0，连续冲突 16 次后放弃该帧',
    async setup(page) {
      await setRange(page, '#csmaCount', 2);
      await page.selectOption('#csmaBackoff', 'zero');
      await setRange(page, '#csmaSpeedRange', 100);
      await runToEnd(page, '#csmaRun', '#csmaReset');
    }
  },
  {
    file: '截图-13-说明页.png',
    view: 'doc',
    note: '说明页：协议原理与设计说明',
    async setup() {}
  }
];

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));

  await page.goto(PAGE_URL, { waitUntil: 'load' });
  await page.waitForTimeout(900);

  for (const s of SHOTS) {
    await page.click(`.tab[data-view="${s.view}"]`);
    await page.waitForTimeout(400);
    await s.setup(page);
    await page.waitForTimeout(700);
    const p = path.join(OUT, s.file);
    await page.screenshot({ path: p, fullPage: true });
    const kb = (fs.statSync(p).size / 1024).toFixed(0);
    console.log('  ✓ ' + s.file + '  (' + kb + ' KB)  ← ' + s.note);
  }

  console.log('\n截图完成，共 ' + SHOTS.length + ' 张，输出目录：' + OUT);
  console.log('运行期 JS 错误：' + errs.length + (errs.length ? '  ' + errs.join(' | ') : ''));
  await browser.close();
})().catch(e => { console.error('截图异常：', e); process.exit(1); });

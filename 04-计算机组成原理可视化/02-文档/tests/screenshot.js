/**
 * ============================================================================
 * 计算机组成原理可视化 —— 视觉层：生成运行截图
 * ============================================================================
 * 无头浏览器跑不起来「动画看得对不对」，但能跑出稳定画面供人工逐张核对：
 * 布局有没有塌陷、元素有没有被挤出视口、颜色和字号是否正常、
 * 时空图里的气泡与删除线是否真的画出来了。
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

/* range 控件要 fill 之后手动派发 input，否则监听器不触发 */
async function setRange(page, sel, val) {
  await page.fill(sel, String(val));
  await page.dispatchEvent(sel, 'input');
}

/* 点「重置」→「开始」，轮询按钮文案变「重播」作为跑完信号 */
async function runToEnd(page, runSel, resetSel) {
  await page.click(resetSel);
  await page.waitForTimeout(120);
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    if ((await page.textContent(runSel)).trim() === '重播') return;
    await page.waitForTimeout(100);
  }
}

/* 单步 n 次，停在中间某一拍——用来拍「气泡/停顿/冲突」这种一瞬的画面 */
async function stepN(page, stepSel, resetSel, n) {
  await page.click(resetSel);
  await page.waitForTimeout(120);
  for (let i = 0; i < n; i++) {
    await page.click(stepSel);
    await page.waitForTimeout(70);
  }
}

/* 每个场景：切到哪个标签 + 怎么摆布 + 存成什么名字 */
const SHOTS = [
  {
    file: '截图-1-流水线-ALU链启用转发.png',
    view: 'pipeline',
    note: 'ALU 运算链：启用转发后 11 拍跑完，零停顿，CPI 1.57',
    async setup(page) {
      await page.selectOption('#plPreset', 'aluChain');
      await page.check('#plFwd');
      await setRange(page, '#plSpeedRange', 100);
      await runToEnd(page, '#plRun', '#plReset');
    }
  },
  {
    file: '截图-2-流水线-ALU链关闭转发.png',
    view: 'pipeline',
    note: '同一个程序关掉转发：21 拍、10 个气泡，多花 10 拍',
    async setup(page) {
      await page.selectOption('#plPreset', 'aluChain');
      await page.uncheck('#plFwd');
      await setRange(page, '#plSpeedRange', 100);
      await runToEnd(page, '#plRun', '#plReset');
    }
  },
  {
    file: '截图-3-流水线-load-use躲不掉的一拍.png',
    view: 'pipeline',
    note: 'load-use 冒险：即使有转发也躲不掉 1 拍停顿',
    async setup(page) {
      await page.selectOption('#plPreset', 'loadUse');
      await page.check('#plFwd');
      await setRange(page, '#plSpeedRange', 100);
      await stepN(page, '#plStep', '#plReset', 5);
    }
  },
  {
    file: '截图-4-流水线-分支预测失败冲刷.png',
    view: 'pipeline',
    note: '分支真的跳了：预测失败，IF 与 ID 两条被冲刷（时空图上打删除线）',
    async setup(page) {
      await page.selectOption('#plPreset', 'branchTaken');
      await setRange(page, '#plSpeedRange', 100);
      await runToEnd(page, '#plRun', '#plReset');
    }
  },
  {
    file: '截图-5-流水线-混合场景.png',
    view: 'pipeline',
    note: '混合场景：数据冒险 + 控制冒险同时出现，气泡与冲刷都有',
    async setup(page) {
      await page.selectOption('#plPreset', 'mix');
      await setRange(page, '#plSpeedRange', 100);
      await runToEnd(page, '#plRun', '#plReset');
    }
  },
  {
    file: '截图-6-Cache-直接映射冲突缺失.png',
    view: 'cache',
    note: '直接映射：0 和 4 抢同一个组，来回抖动，命中率 0%，3 次冲突缺失',
    async setup(page) {
      await page.selectOption('#caPreset', 'conflict');
      await page.selectOption('#caPolicy', 'LRU');
      await setRange(page, '#caSpeedRange', 100);
      await runToEnd(page, '#caRun', '#caReset');
    }
  },
  {
    file: '截图-7-Cache-两路组相联命中率60.png',
    view: 'cache',
    note: '同一序列换成两路组相联：两个块各有位置，命中率升到 60%',
    async setup(page) {
      await page.selectOption('#caPreset', 'twoWay');
      await page.selectOption('#caPolicy', 'LRU');
      await setRange(page, '#caSpeedRange', 100);
      await runToEnd(page, '#caRun', '#caReset');
    }
  },
  {
    file: '截图-8-Cache-容量缺失.png',
    view: 'cache',
    note: '工作集超过 Cache 总容量：换多大都装不下，属于容量缺失',
    async setup(page) {
      await page.selectOption('#caPreset', 'capacityOver');
      await page.selectOption('#caPolicy', 'LRU');
      await setRange(page, '#caSpeedRange', 100);
      await runToEnd(page, '#caRun', '#caReset');
    }
  },
  {
    file: '截图-9-Cache-FIFO与LRU对比.png',
    view: 'cache',
    note: '同一访问序列：LRU 40% 明显优于 FIFO 20%（FIFO 会把还要用的块换走）',
    async setup(page) {
      await page.selectOption('#caPreset', 'fifoVsLru');
      await page.selectOption('#caPolicy', 'LRU');
      await setRange(page, '#caSpeedRange', 100);
      await runToEnd(page, '#caRun', '#caReset');
    }
  },
  {
    file: '截图-10-数据表示-整数四码.png',
    view: 'number',
    note: '真值 −13 的四种机器数：原码/反码/补码/移码，逐行揭完',
    async setup(page) {
      await page.click('.subtab[data-sub="ints"]');
      await page.waitForTimeout(300);
      await setRange(page, '#nuSpeedRange', 100);
      await runToEnd(page, '#nuRun', '#nuReset');
    }
  },
  {
    file: '截图-11-数据表示-定点加减溢出.png',
    view: 'number',
    note: '8 位里 100 + 100 = 200 溢出：单符号位与双符号位两种判法结论一致',
    async setup(page) {
      await page.click('.subtab[data-sub="addsub"]');
      await page.waitForTimeout(300);
      await page.fill('#nuA', '100');
      await page.fill('#nuB', '100');
      await page.waitForTimeout(400);
    }
  },
  {
    file: '截图-12-数据表示-浮点数精度损失.png',
    view: 'number',
    note: '0.1 存不进二进制浮点：编码 0x3DCCCCCD，回读已经不等于 0.1',
    async setup(page) {
      await page.click('.subtab[data-sub="float"]');
      await page.waitForTimeout(300);
      await page.fill('#nuFpValue', '0.1');
      await page.waitForTimeout(400);
    }
  },
  {
    file: '截图-13-定点乘除-原码乘法.png',
    view: 'arith',
    note: '原码一位乘法：符号单独异或，数值位「加 + 右移」四轮 → 0.10001111',
    async setup(page) {
      await page.selectOption('#arPreset', 'signMag');
      await setRange(page, '#arSpeedRange', 100);
      await runToEnd(page, '#arRun', '#arReset');
    }
  },
  {
    file: '截图-14-定点乘除-Booth补码乘法.png',
    view: 'arith',
    note: 'Booth 补码乘法：看 (Q0,Q−1) 决定「加 M / 减 M / 不动」，A 需要 n+1 位',
    async setup(page) {
      await page.selectOption('#arPreset', 'boothPos');
      await setRange(page, '#arSpeedRange', 100);
      await runToEnd(page, '#arRun', '#arReset');
    }
  },
  {
    file: '截图-15-定点乘除-加减交替除法.png',
    view: 'arith',
    note: '加减交替除法：余数中途变负又回正，末轮余数定标 2^(−2n)',
    async setup(page) {
      await page.selectOption('#arPreset', 'divRemainder');
      await setRange(page, '#arSpeedRange', 100);
      await runToEnd(page, '#arRun', '#arReset');
    }
  },
  {
    file: '截图-16-说明页.png',
    view: 'doc',
    note: '说明页：四个主题的原理与设计说明',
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

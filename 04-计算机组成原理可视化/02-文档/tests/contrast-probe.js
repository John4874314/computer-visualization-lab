/**
 * ============================================================================
 * 计算机组成原理可视化 —— 视觉层：对比度探针
 * ============================================================================
 * 用真实浏览器打开页面，遍历所有「自身直接含可见文字」的元素，算出
 * 前景色与「有效背景色」（沿祖先链向上找第一个不透明背景），用 WCAG
 * 相对亮度公式算对比度，报告所有低于阈值的元素。
 *
 * 为什么需要它：
 *   前一个项目交付前抓到过两处「看不见」的缺陷，都不是肉眼能确诊的——
 *     · 进度条是行内 span，width/height 不生效，条永远为空
 *     · 某个标签只有白字、没有背景色，成了白底白字
 *   肉眼看截图只能察觉「好像不对」，必须读 getComputedStyle 才能定位原因。
 *   这个探针把「文字与背景同色」这一类问题变成可自动检出。
 *
 * 本项目特别注意：
 *   「数据表示」页有三个子视图，未激活的那两个是 display:none，探针扫不到。
 *   所以扫描清单是按「视图 + 子视图」列出来的，切换过去再扫。
 *
 * 已知误报 / 已知盲区：
 *   · 页头 logo 的 .mark 是白字压在渐变方块上（background-image），
 *     本探针只能取 background-color，取不到渐变，会误报。属预期行为。
 *   · 祖先元素的 opacity（本项目用 tr.done { opacity:.55 } 表示「走过的步骤」）
 *     不做合成——那是有意的弱化，不是缺陷。若把祖先 opacity 也算进去，
 *     这些行会稳定卡在阈值边缘，反而淹没真问题。
 * ============================================================================
 */
const path = require('path');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PAGE_URL = 'file:///' +
  path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');

/* 对比度低于这个值就报出来。2.0 已经属于「明显看不清」，
   比 WCAG 的 4.5 宽松，用来抓「同色」这类硬缺陷而不是挑剔配色。 */
const THRESHOLD = 2.0;

/* 要扫的每一屏：[标签页 data-view, 子标签 data-sub（可选）, 说明, 播放按钮（可选）] */
const SCREENS = [
  ['pipeline', null, '指令流水线', '#plRun'],
  ['cache', null, 'Cache 存储器', '#caRun'],
  ['number', 'ints', '数据表示 · 整数机器数', '#nuRun'],
  ['number', 'addsub', '数据表示 · 定点加减与溢出', null],
  ['number', 'float', '数据表示 · 浮点数 IEEE 754', null],
  ['arith', null, '定点乘除法', '#arRun'],
  ['doc', null, '说明', null]
];

/* 点「开始」并等按钮文案变成「重播」——播到底才能扫到日志、表格、统计里的文字 */
async function playToEnd(page, runSel) {
  if (!runSel) return;
  const n = await page.locator(runSel).count();
  if (!n) return;
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    if ((await page.textContent(runSel)).trim() === '重播') return;
    await page.waitForTimeout(100);
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 }, deviceScaleFactor: 1 });
  await page.goto(PAGE_URL);
  await page.waitForTimeout(600);

  let total = 0, tabCount = 0;

  for (const [tab, sub, label, runSel] of SCREENS) {
    await page.click(`.tab[data-view="${tab}"]`);
    await page.waitForTimeout(400);
    if (sub) {
      await page.click(`.subtab[data-sub="${sub}"]`);
      await page.waitForTimeout(400);
    }
    await playToEnd(page, runSel);
    await page.waitForTimeout(400);

    const found = await page.evaluate((th) => {
      function parse(c) {
        const m = String(c).match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const p = m[1].split(',').map(s => parseFloat(s.trim()));
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      }
      function lum(c) {
        const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
      }
      function ratio(a, b) {
        const L1 = lum(a), L2 = lum(b);
        return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      }
      function effBg(el) {
        /* 沿祖先链收集半透明背景并【按 alpha 合成】。
           以前是「找到第一个 alpha>0.05 的就当背景」，会把
           rgba(79,110,247,.10) 这种淡色底当成纯 rgb(79,110,247)，
           于是拿浅底上的深字去和一个不存在的深底比，误报一大片。
           合成规则：从最底层（默认白）往上叠。 */
        var layers = [], n = el;
        while (n && n !== document.documentElement) {
          var c = parse(getComputedStyle(n).backgroundColor);
          if (c && c.a > 0.001) {
            layers.push(c);
            if (c.a >= 0.999) break;
          }
          n = n.parentElement;
        }
        var acc = { r: 255, g: 255, b: 255, a: 1 };
        for (var i = layers.length - 1; i >= 0; i--) {
          var t = layers[i];
          acc = {
            r: t.r * t.a + acc.r * (1 - t.a),
            g: t.g * t.a + acc.g * (1 - t.a),
            b: t.b * t.a + acc.b * (1 - t.a),
            a: 1
          };
        }
        return acc;
      }
      const out = [];
      document.querySelectorAll('*').forEach(el => {
        const txt = Array.from(el.childNodes)
          .filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('');
        if (!txt) return;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return;
        const s = getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none') return;
        if (parseFloat(s.opacity) < 0.15) return;
        const fgRaw = parse(s.color);
        if (!fgRaw) return;
        const bg = effBg(el);
        /* 前景色本身带 alpha 时（例如 color: rgba(...)），先和背景合成再算对比度 */
        const fg = fgRaw.a < 0.999 ? {
          r: fgRaw.r * fgRaw.a + bg.r * (1 - fgRaw.a),
          g: fgRaw.g * fgRaw.a + bg.g * (1 - fgRaw.a),
          b: fgRaw.b * fgRaw.a + bg.b * (1 - fgRaw.a),
          a: 1
        } : fgRaw;
        const cr = ratio(fg, bg);
        if (cr < th) {
          out.push({
            tag: el.tagName.toLowerCase(),
            cls: el.className && el.className.baseVal === undefined ? String(el.className).slice(0, 46) : '',
            id: el.id || '',
            text: txt.slice(0, 22),
            color: s.color,
            bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`,
            ratio: Math.round(cr * 100) / 100
          });
        }
      });
      return out;
    }, THRESHOLD);

    console.log('\n===== ' + label + '（' + tab + (sub ? '/' + sub : '') + '） =====');
    if (!found.length) { console.log('  未发现低对比度元素'); continue; }
    tabCount++;
    found.forEach(f => {
      total++;
      console.log(`  ✗ <${f.tag}${f.id ? '#' + f.id : ''} class="${f.cls}"> "${f.text}"  前景 ${f.color} / 背景 ${f.bg}  对比度 ${f.ratio}`);
    });
  }

  console.log('\n' + '='.repeat(64));
  console.log('对比度探针汇总（阈值 < ' + THRESHOLD + '）');
  console.log('='.repeat(64));
  console.log('  报告元素总数：' + total + '（分布在 ' + tabCount + ' 屏）');
  console.log('  预期可见的已知误报：页头 .mark "CPU"（白字压渐变方块）');
  await browser.close();
})();

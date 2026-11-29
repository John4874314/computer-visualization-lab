/**
 * ============================================================================
 * 计算机网络核心协议可视化 —— 视觉层：对比度探针
 * ============================================================================
 * 用真实浏览器打开页面，遍历所有「自身直接含可见文字」的元素，算出
 * 前景色与「有效背景色」（沿祖先链向上找第一个不透明背景），用 WCAG
 * 相对亮度公式算对比度，报告所有低于阈值的元素。
 *
 * 为什么需要它：
 *   本项目交付前发现过两处「看不见」的缺陷，且都不是肉眼能确诊的——
 *     · .cmp-fill 是行内 span，width/height 不生效，进度条永远为空
 *     · .chip 只有白字、没有背景色，成了白底白字
 *   肉眼看截图只能察觉「好像不对」，必须读 getComputedStyle 才能定位原因。
 *   这个探针把「文字与背景同色」这一类问题变成可自动检出。
 *
 * 已知误报：页头 logo 的 .mark 是白字压在渐变方块上（background-image），
 *   而本探针只能取 background-color，取不到渐变，会误报。属预期行为。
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

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 }, deviceScaleFactor: 1 });
  await page.goto(PAGE_URL);
  await page.waitForTimeout(600);

  const tabs = ['reliable', 'tcp', 'congestion', 'csma', 'doc'];
  let total = 0, tabCount = 0;

  for (const tab of tabs) {
    await page.click(`.tab[data-view="${tab}"]`);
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
        let n = el;
        while (n && n !== document.documentElement) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (c && c.a > 0.05) return c;
          n = n.parentElement;
        }
        return { r: 255, g: 255, b: 255, a: 1 };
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
        const fg = parse(s.color);
        if (!fg) return;
        const bg = effBg(el);
        const cr = ratio(fg, bg);
        if (cr < th) {
          out.push({
            tag: el.tagName.toLowerCase(),
            cls: el.className && el.className.baseVal === undefined ? String(el.className).slice(0, 46) : '',
            id: el.id || '',
            text: txt.slice(0, 22),
            color: s.color,
            bg: `rgb(${bg.r},${bg.g},${bg.b})`,
            ratio: Math.round(cr * 100) / 100
          });
        }
      });
      return out;
    }, THRESHOLD);

    console.log('\n===== ' + tab + ' =====');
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
  console.log('  报告元素总数：' + total + '（分布在 ' + tabCount + ' 个标签页）');
  console.log('  预期可见的已知误报：页头 .mark "NET"（白字压渐变方块）');
  await browser.close();
})();

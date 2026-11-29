/**
 * ============================================================================
 * 数据库系统原理可视化 —— 视觉层：对比度探针
 * ============================================================================
 * 用真实浏览器打开页面，遍历所有「自身直接含可见文字」的元素，算出
 * 前景色与「有效背景色」（沿祖先链向上合成半透明背景），用 WCAG
 * 相对亮度公式算对比度，报告所有低于阈值的元素。
 *
 * 为什么需要它：
 *   这类「看不见」的缺陷靠肉眼盯截图是确诊不了的 —— 只能察觉「好像不对」。
 *   本项目里特别容易踩的是「白字 + 忘了给背景色」这一类：
 *     事务页的 .txn-chip / .lock-kind、B+ 树页的 .key-pill.hit、
 *     都是白字，背景色一旦漏写就成了白底白字。
 *   探针把这一类问题变成可自动检出。
 *
 * 已知误报 / 已知盲区：
 *   · 页头 logo 的 .mark 是白字压在【渐变】方块上，探针只能取
 *     background-color，取不到 background-image 的渐变，会误报。属预期。
 *   · 本项目有若干「有意弱化」的元素，用 opacity 表示状态：
 *       .sched-op.pending   (0.38)  还没轮到的操作
 *       .chain-row.invisible(0.45)  对该事务不可见的版本
 *       .plan-node.gone     (0.5)   被优化器干掉的节点
 *     这是刻意的视觉层次，不是缺陷。探针把 opacity <= 0.55 的元素跳过 ——
 *     若把它们算进去，这几处会稳定卡在阈值边缘、淹没真问题。
 * ============================================================================
 */
const path = require('path');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PAGE_URL = 'file:///' +
  path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');

/* 对比度低于这个值就报。2.0 已属「明显看不清」，
   比 WCAG 的 4.5 宽松 —— 目的是抓「同色」这类硬缺陷，不是挑剔配色。 */
const THRESHOLD = 2.0;
/* 低于这个不透明度的元素视为「有意弱化」，跳过 */
const OPACITY_SKIP = 0.55;

/* 要扫的每一屏：[标签页, 子标签（可空）, 说明, 播放按钮] */
const SCREENS = [
  ['btree', null, 'B+ 树索引', '#btRun'],
  ['query', null, 'SQL 执行与优化', '#sqRun'],
  ['txn', 'sched', '事务 · 冲突可串行化', '#txRun'],
  ['txn', 'lock', '事务 · 两阶段锁与死锁', '#txRun'],
  ['txn', 'anomaly', '事务 · 隔离级别与异常', '#txRun'],
  ['mvcc', 'mvcc', 'MVCC · 快照读与版本链', '#mvRun'],
  ['mvcc', 'wal', 'MVCC · WAL 与崩溃恢复', '#mvRun'],
  ['doc', null, '说明', null]
];

/* 点「开始」并等按钮文案变成「重播」—— 播到底才能扫到日志、表格、统计里的文字 */
async function playToEnd(page, runSel) {
  if (!runSel) return;
  if (!(await page.locator(runSel).count())) return;
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    if ((await page.textContent(runSel)).trim() === '重播') return;
    await page.waitForTimeout(100);
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1600 }, deviceScaleFactor: 1 });
  await page.goto(PAGE_URL);
  await page.waitForTimeout(600);

  let total = 0, screenCount = 0;

  for (const [tab, sub, label, runSel] of SCREENS) {
    await page.click(`.tab[data-view="${tab}"]`);
    await page.waitForTimeout(400);
    if (sub) {
      await page.click(`#view-${tab} .subtab[data-sub="${sub}"]`);
      await page.waitForTimeout(500);
    }
    await playToEnd(page, runSel);
    await page.waitForTimeout(500);

    const found = await page.evaluate((arg) => {
      const th = arg.th, opSkip = arg.opSkip;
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
      /* 沿祖先链收集半透明背景并按 alpha 合成（从最底层的白往上叠）。
         若只取「第一个 alpha>0.05 的」当背景，会把 rgba(79,110,247,.10)
         这种淡色底当成纯 rgb(79,110,247)，于是拿浅底上的深字去和一个
         不存在的深底比，误报一大片。 */
      function effBg(el) {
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
      const out = [], skipped = [];
      document.querySelectorAll('*').forEach(el => {
        const txt = Array.from(el.childNodes)
          .filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('');
        if (!txt) return;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return;
        const s = getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none') return;
        /* 有意弱化的元素：记一笔但不报 */
        if (parseFloat(s.opacity) <= opSkip) {
          skipped.push((el.className && String(el.className).slice(0, 30)) || el.tagName);
          return;
        }
        const fgRaw = parse(s.color);
        if (!fgRaw) return;
        const bg = effBg(el);
        /* 前景色自带 alpha 时先与背景合成再算对比度 */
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
      return { bad: out, skipped: skipped.length };
    }, { th: THRESHOLD, opSkip: OPACITY_SKIP });

    console.log('\n===== ' + label + '（' + tab + (sub ? '/' + sub : '') + '） =====');
    if (!found.bad.length) {
      console.log('  未发现低对比度元素（有 ' + found.skipped + ' 个有意弱化的元素被跳过）');
      continue;
    }
    screenCount++;
    found.bad.forEach(f => {
      total++;
      console.log(`  ✗ <${f.tag}${f.id ? '#' + f.id : ''} class="${f.cls}"> "${f.text}"  前景 ${f.color} / 背景 ${f.bg}  对比度 ${f.ratio}`);
    });
  }

  console.log('\n' + '='.repeat(64));
  console.log('对比度探针汇总（阈值 < ' + THRESHOLD + '，opacity <= ' + OPACITY_SKIP + ' 跳过）');
  console.log('='.repeat(64));
  console.log('  报告元素总数：' + total + '（分布在 ' + screenCount + ' 屏）');
  console.log('  已知误报：页头 .mark "DB"（白字压渐变方块，探针取不到 background-image）');
  await browser.close();
})().catch(e => { console.error('探针异常：', e); process.exit(1); });

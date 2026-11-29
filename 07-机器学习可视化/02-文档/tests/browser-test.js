/**
 * 浏览器验收（第二轮）：四个可视化页面一起验。
 *
 * 这一轮和前一轮的区别：四个页面文件都已存在，所以「资源 404」不再豁免 ——
 * 任何一条 requestfailed 都算真问题。
 *
 * 判据：
 *   ① 五个标签都能激活，四个 CpPages 都注册且 init() 返回 true
 *   ② 每个页面的每个算例：画布有内容、自检面板「失败 0」、图例非空
 *   ③ 单步 / 重置 / 速度滑块 / 开始-暂停 四个控件都真的起作用
 *   ④ 切走再切回来画布还能重绘（onShow 这条路径）
 *   ⑤ console 没有 error、没有未捕获异常、没有任何资源加载失败
 *
 * 用法：node browser-test.js [view...]     缺省四个视图全跑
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

/* 每个视图的 id 前缀、引擎名、画布 id */
const VIEWS = [
  { view: 'grad', pre: 'grad', eng: 'CpGradEngine', canvas: '#gradCanvas', inv: '#gradInv', legend: '#gradLegend' },
  { view: 'nn', pre: 'nn', eng: 'CpNnEngine', canvas: '#nnCanvas', inv: '#nnInv', legend: '#nnLegend' },
  { view: 'conv', pre: 'conv', eng: 'CpConvEngine', canvas: '#convCanvas', inv: '#convInv', legend: '#convLegend' },
  { view: 'classic', pre: 'cl', eng: 'CpClassicEngine', canvas: '#clCanvas', inv: '#clInv', legend: '#clLegend' }
];

const want = process.argv.slice(2);
const RUN = want.length ? VIEWS.filter(v => want.indexOf(v.view) >= 0) : VIEWS;

const results = [];
function ok(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log((pass ? '  ✔ ' : '  ✘ ') + name + (detail ? '　' + detail : ''));
}

/* 画布上的非空像素占比。注意不能用 `d[i+3] > 8` 之外的条件 —— 背景是白的，
   但 canvas 初始是透明的，所以「有墨」= alpha > 8 这个判据是够用的。 */
async function inkRatio(page, sel) {
  return await page.evaluate(function (s) {
    const cv = document.querySelector(s);
    if (!cv) return -1;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    if (!W || !H) return -1;
    const d = ctx.getImageData(0, 0, W, H).data;
    let ink = 0, total = 0;
    for (let i = 0; i < d.length; i += 4 * 5) { total++; if (d[i + 3] > 8) ink++; }
    return ink / Math.max(1, total);
  }, sel);
}

/* 明暗探针。
   关键在**先合成到白底**：页面背景是白的，canvas 自己是透明的，
   画布上那些半透明的等高线、淡色底纹直接读原始字节会得到「深色」的假象
   （实测 grad 页会被误报成 darkRatio 0.88）。
   合成之后再看两个数：
     mean  整块画布的平均亮度（0~255）—— 浅色主题下必须很高，低了就是漏了深色底；
     dark  合成后仍然很暗的像素个数 —— 必须 > 0，否则说明字没画出来。 */
async function toneStats(page, sel) {
  return await page.evaluate(function (s) {
    const cv = document.querySelector(s);
    if (!cv) return null;
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let sum = 0, n = 0, dark = 0, opaque = 0;
    for (let i = 0; i < d.length; i += 4 * 3) {
      const a = d[i + 3] / 255;
      const r = d[i] * a + 255 * (1 - a);
      const g = d[i + 1] * a + 255 * (1 - a);
      const b = d[i + 2] * a + 255 * (1 - a);
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += L; n++;
      if (a > 0.05) { opaque++; if (L < 110) dark++; }
    }
    return { mean: sum / Math.max(1, n), dark: dark, opaque: opaque };
  }, sel);
}

(async () => {
  fs.mkdirSync(SHOT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1020 } });

  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', e => errors.push('[pageerror] ' + e.message));
  page.on('requestfailed', r => errors.push('[requestfailed] ' + r.url()));

  const url = 'file:///' + SRC.replace(/\\/g, '/') + '/index.html';
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(600);

  console.log('════ ① 标签与控制器注册 ════');
  for (const v of ['grad', 'nn', 'conv', 'classic', 'doc']) {
    await page.click('.tab[data-view="' + v + '"]');
    await page.waitForTimeout(180);
    const active = await page.evaluate(function (t) {
      const s = document.getElementById('view-' + t);
      return !!(s && s.classList.contains('active'));
    }, v);
    ok('视图 ' + v + ' 激活', active);
  }

  /* 注意：不能在这里再调一次 init() —— main.js 加载时已经把四个页面都初始化过了，
     重复调会给同一批按钮叠上第二遍监听器，后面的「单步」就会一次走两帧。
     改成从「下拉有没有被填满」来反证 init 确实跑过了。 */
  const reg = await page.evaluate(function (list) {
    const P = window.CpPages || {};
    const out = {};
    list.forEach(function (it) {
      const eng = window[it.eng];
      const sel = document.getElementById(it.pre + 'Preset');
      out[it.view] = {
        has: !!(P[it.view] && typeof P[it.view].init === 'function' &&
          typeof P[it.view].onShow === 'function'),
        filled: sel ? sel.querySelectorAll('option').length : -1,
        keys: (eng && eng.PRESETS) ? Object.keys(eng.PRESETS) : []
      };
    });
    return out;
  }, VIEWS);

  for (const it of VIEWS) {
    const r = reg[it.view];
    ok(it.view + '　控制器已注册', r.has);
    ok(it.view + '　init() 已把算例填进下拉', r.filled === r.keys.length,
      r.filled + ' / ' + r.keys.length);
    console.log('       算例 ' + r.keys.length + ' 个：' + r.keys.join(', '));
  }

  /* ---- 逐个视图、逐个算例 ---- */
  for (const it of RUN) {
    const keys = reg[it.view].keys;
    const sel = '#' + it.pre + 'Preset';

    console.log('════ ② 视图 ' + it.view + '：' + keys.length + ' 个算例 ════');
    await page.click('.tab[data-view="' + it.view + '"]');
    await page.waitForTimeout(220);

    /* 下拉分组的完整性（只有 conv / classic 用了 optgroup） */
    const opt = await page.evaluate(function (s) {
      const el = document.querySelector(s);
      return {
        groups: Array.from(el.querySelectorAll('optgroup')).map(g => g.label),
        count: el.querySelectorAll('option').length
      };
    }, sel);
    ok(it.view + '　下拉选项数 = 算例数', opt.count === keys.length,
      opt.count + ' / ' + keys.length + (opt.groups.length ? '　分组：' + opt.groups.join(' / ') : ''));

    let inkBad = 0, failsTotal = 0, legendEmpty = 0, toneBad = 0;
    let i = 0;
    for (const key of keys) {
      i++;
      await page.evaluate(function (o) {
        const el = document.querySelector(o.sel);
        el.value = o.key;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, { sel: sel, key: key });
      await page.waitForTimeout(230);

      const r0 = await inkRatio(page, it.canvas);
      if (!(r0 > 0.004)) { inkBad++; console.log('      · ' + key + ' 墨迹 ' + (r0 * 100).toFixed(2) + '%'); }

      /* 单步推几帧，再看自检面板 —— 首帧的检查项最少，多推几帧才覆盖到
         滑窗 / 前向 / 反向这些真正容易出错的地方 */
      for (let i = 0; i < 6; i++) { await page.click('#' + it.pre + 'Step'); await page.waitForTimeout(28); }

      const st = await page.evaluate(function (o) {
        const h = document.querySelector(o.inv + ' .inv-head');
        const lg = document.querySelector(o.legend);
        return {
          invCls: h ? h.className : '(无)',
          invTxt: h ? h.innerText.replace(/\n/g, ' ') : '',
          legendLen: lg ? (lg.children.length || 0) : -1,
          badge: (document.getElementById(o.pre + 'Badge') || {}).textContent || ''
        };
      }, { inv: it.inv, legend: it.legend, pre: it.pre });

      const m = /失败\s*(\d+)/.exec(st.invTxt);
      const fails = m ? Number(m[1]) : -1;
      if (fails !== 0) {
        failsTotal++;
        console.log('      · ' + key + ' 自检 ' + st.invTxt.slice(0, 90));
      }
      if (st.legendLen === 0) { legendEmpty++; console.log('      · ' + key + ' 图例是空的'); }

      /* 浅色主题检查（三条，各自独立）：
           ① mean > 180   —— 整块画布合成到白底后必须很亮，有大块深色面就会掉下来；
           ② opaque > 150 —— 确实画了东西，而不是空画布；
           ③ dark >= 10   —— 存在接近纯黑的像素，说明标签用的是深色字；
             阈值取 10 而不是更大，是因为最稀疏的图（深度 1 的树桩）只有
             一个内部节点带深色字，采样后正好落在这个量级。 */
      const ts = await toneStats(page, it.canvas);
      if (!ts || ts.mean < 180 || ts.opaque < 150 || ts.dark < 10) {
        toneBad++;
        console.log('      · ' + key + ' 明暗异常 mean=' +
          (ts ? ts.mean.toFixed(1) : 'null') + ' opaque=' + (ts ? ts.opaque : '-') +
          ' dark=' + (ts ? ts.dark : '-'));
      }

      await page.screenshot({
        path: path.join(SHOT, '07-' + it.view + '-' + String(i).padStart(2, '0') + '-' + key + '.png')
      });
    }
    ok(it.view + '　' + keys.length + ' 个算例画布都有内容', inkBad === 0, inkBad ? inkBad + ' 个偏空' : '全部通过');
    ok(it.view + '　' + keys.length + ' 个算例自检零失败', failsTotal === 0, failsTotal ? failsTotal + ' 个有问题' : '全部通过');
    ok(it.view + '　图例都非空', legendEmpty === 0, legendEmpty ? legendEmpty + ' 个空' : '全部通过');
    ok(it.view + '　明暗分布符合浅色主题', toneBad === 0, toneBad ? toneBad + ' 个异常' : '全部通过');
  }

  /* ---- 交互控件 ---- */
  console.log('════ ③ 交互控件（每个视图各验一遍）════');
  for (const it of RUN) {
    await page.click('.tab[data-view="' + it.view + '"]');
    await page.waitForTimeout(180);
    const prog = '#' + it.pre + 'Progress';
    const stepBtn = '#' + it.pre + 'Step';
    const resetBtn = '#' + it.pre + 'Reset';
    const runBtn = '#' + it.pre + 'Run';
    const speedBtn = '#' + it.pre + 'Speed';

    await page.click(resetBtn);
    await page.waitForTimeout(120);
    const p1 = await page.evaluate(s => document.querySelector(s).textContent, prog);
    await page.click(stepBtn);
    await page.waitForTimeout(90);
    const p2 = await page.evaluate(s => document.querySelector(s).textContent, prog);
    ok(it.view + '　单步推进会改变帧号', p1 !== p2, p1 + ' → ' + p2);

    await page.click(resetBtn);
    await page.waitForTimeout(140);
    const p3 = await page.evaluate(s => document.querySelector(s).textContent, prog);
    ok(it.view + '　重置回到第 1 帧', /^1\s*\/\s*\d+/.test(p3.trim()), p3);

    await page.evaluate(function (s) {
      const el = document.querySelector(s);
      el.value = '95';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, speedBtn);
    const sv = await page.evaluate(s => document.querySelector(s).textContent, speedBtn.replace('Speed', 'SpeedVal'));
    ok(it.view + '　速度滑块回显', /95%/.test(sv), sv || '(空)');

    /* 跑到一半按暂停：先把速度压到 20%，再开始 */
    await page.evaluate(function (s) {
      const el = document.querySelector(s);
      el.value = '20';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, speedBtn);
    await page.click(resetBtn);
    await page.waitForTimeout(120);
    await page.click(runBtn);
    await page.waitForTimeout(280);
    const txt = await page.evaluate(s => document.querySelector(s).textContent, runBtn);
    ok(it.view + '　开始后按钮变「暂停」', txt === '暂停', txt);
    await page.click(runBtn);
    await page.waitForTimeout(120);
    const txt2 = await page.evaluate(s => document.querySelector(s).textContent, runBtn);
    ok(it.view + '　暂停后按钮可继续', txt2 === '开始' || txt2 === '重播' || txt2 === '暂停', txt2);
  }

  /* ---- 切走再切回：onShow 必须能重绘 ---- */
  console.log('════ ④ 切走再切回能重绘 ════');
  for (const it of RUN) {
    await page.click('.tab[data-view="' + it.view + '"]');
    await page.waitForTimeout(200);
    const before = await inkRatio(page, it.canvas);
    await page.click('.tab[data-view="doc"]');
    await page.waitForTimeout(220);
    await page.click('.tab[data-view="' + it.view + '"]');
    await page.waitForTimeout(320);
    const after = await inkRatio(page, it.canvas);
    ok(it.view + '　切回后画布仍有内容', after > 0.004 && Math.abs(after - before) < 0.4,
      before.toFixed(4) + ' → ' + after.toFixed(4));
  }

  console.log('════ ⑤ 控制台干净 ════');
  ok('没有 console error / 未捕获异常 / 资源加载失败', errors.length === 0,
    errors.length ? errors.slice(0, 6).join(' ｜ ') : '一条都没有');

  await browser.close();

  const bad = results.filter(r => !r.pass);
  const shotTotal = RUN.reduce((a, v) => a + reg[v.view].keys.length, 0);
  console.log('\n════════════════════════════════════');
  console.log('通过 ' + (results.length - bad.length) + '，失败 ' + bad.length +
    '　（截图 ' + shotTotal + ' 张）');
  if (bad.length) bad.forEach(b => console.log('  ✘ ' + b.name + '　' + b.detail));
  console.log('截图目录：' + SHOT);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('脚本本身出错：', e); process.exit(2); });

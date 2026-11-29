/**
 * 视觉层几何校验：在真实浏览器画布上，验证「紫色滑窗框」的像素位置
 * 等于按布局公式算出来的那个格子矩形。
 *
 * 这一层验的是别的手段验不到的东西：
 *   引擎层的自检只管数字对不对，页面层的冒烟只管「没抛异常」，
 *   而「紫框画在了哪一格上」只有回到像素上量才作数。
 *   前面 wincheck.js 已经证明了 (r0, c0) 这个**假设**是对的，
 *   这里再证明页面的**绘制**确实按 (r0, c0) 落到了正确的位置。
 *
 * 布局公式在这里重抄一遍（panelBox / fitGrid），是为了让这条判据独立：
 * 如果哪天页面把 40:20:38 的列宽改了却忘了改别处，这条就会炸。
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

const results = [];
const ok = (n, p, d) => { results.push({ n, p: !!p, d: d || '' }); console.log((p ? '  ✔ ' : '  ✘ ') + n + (d ? '　' + d : '')); };

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
  page.on('pageerror', e => console.log('[pageerror] ' + e.message));
  await page.goto('file:///' + SRC.replace(/\\/g, '/') + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(600);
  await page.click('.tab[data-view="conv"]');
  await page.waitForTimeout(250);

  /* 在页面里做全部计算：探紫色包围盒 + 按公式算期望矩形 */
  async function probe(key, stepCount) {
    return await page.evaluate(function (o) {
      const cv = document.getElementById('convCanvas');
      const sel = document.getElementById('convPreset');
      sel.value = o.key;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < o.n; i++) document.getElementById('convStep').click();

      const W = cv.clientWidth, H = cv.clientHeight;   /* CSS 像素 */
      const dpr = cv.width / W;
      const ctx = cv.getContext('2d');
      const img = ctx.getImageData(0, 0, cv.width, cv.height).data;

      /* ---- ① 找紫色像素的包围盒（设备像素 → CSS 像素） ----
         坑：紫色的 #8b5cf6 = (139,92,246)，而输入图最深那档蓝是
         #4f6ef7 混到 0.88 之后的 (105,132,248) —— 两个只差在 R/G 谁大。
         早先用「B 高、G 低」筛，把深蓝格子全算进来了，包围盒直接铺满整块画布。
         真正能把两者分开的是 **R > G**（紫是红多绿少，蓝是绿多红少）。 */
      let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1, cnt = 0;
      for (let y = 0; y < cv.height; y++) {
        for (let x = 0; x < cv.width; x++) {
          const i = (y * cv.width + x) * 4;
          const r = img[i], g = img[i + 1], b = img[i + 2], a = img[i + 3];
          if (a < 200) continue;
          if (b > 200 && b - g > 60 && r - g > 30 && g < 175) {
            cnt++;
            const cx = x / dpr, cy = y / dpr;
            if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          }
        }
      }

      /* ---- ② 按布局公式算期望的窗口格子矩形 ----
         注意 C > 1 时输入栏是**上下分格**的（每个通道一个格子图），
         于是每格的可用高度只有一半，还要扣掉通道标题那 14px ——
         漏掉这一步会算出偏大一倍的格边，把正确的绘制判成错的（本文件踩过）。 */
      const padL = 12, padR = 12, padT = 8, padB = 30;
      const avail = W - padL - padR;
      const gap = Math.max(34, Math.min(58, avail * 0.058));
      const inner = avail - gap * 2;
      const w1 = Math.round(inner * 0.40);
      const b1 = { x: padL, y: padT, w: w1, h: H - padT - padB };
      const area = {
        x: b1.x + 6, y: b1.y + 20,
        w: b1.w - 12, h: (b1.y + b1.h - 6) - (b1.y + 20)
      };

      const E = window.CpConvEngine;
      const run = E.run(o.key, {});
      const f = run.frames[Math.min(o.n, run.frames.length - 1)];
      /* 池化算例没有 padded 字段，输入栏画的就是原图 */
      const padded = (f.mode === 'pool') ? f.inp.d : f.padded;
      const rows = padded[0].length, cols = padded[0][0].length;
      const C = f.C;
      const subH = area.h / C;

      function gridOf(c) {
        const lab = (C > 1) ? 14 : 0;
        const innerBox = {
          x: area.x,
          y: area.y + c * subH + lab,
          w: area.w,
          h: subH - lab - ((c < C - 1) ? 5 : 0)
        };
        const cs = Math.min((innerBox.w - 8) / cols, (innerBox.h - 8) / rows);
        return {
          cs: cs,
          gx: innerBox.x + (innerBox.w - cs * cols) / 2,
          gy: innerBox.y + (innerBox.h - cs * rows) / 2
        };
      }

      const pad = f.pad || 0;
      const r0 = f.step.top + pad, c0 = f.step.left + pad;
      const nR = (f.mode === 'pool') ? f.k : f.effH;
      const nC = (f.mode === 'pool') ? f.k : f.effW;
      /* 窗口在每个通道的格子上都画一遍，包围盒取并集 */
      let ex = 1e9, ey = 1e9, ex2 = -1e9, ey2 = -1e9, csShow = 0;
      for (let c = 0; c < C; c++) {
        const g = gridOf(c);
        csShow = g.cs;
        const x = g.gx + c0 * g.cs, y = g.gy + r0 * g.cs;
        if (x < ex) ex = x;
        if (y < ey) ey = y;
        if (x + nC * g.cs > ex2) ex2 = x + nC * g.cs;
        if (y + nR * g.cs > ey2) ey2 = y + nR * g.cs;
      }
      const exp = { x: ex, y: ey, w: ex2 - ex, h: ey2 - ey };

      return {
        key: o.key, frame: f.i, phase: f.phase,
        win: { x: minX, y: minY, x2: maxX, y2: maxY, cnt: cnt },
        exp: exp, cs: csShow, cols: cols, rows: rows, C: C,
        r0: r0, c0: c0, nR: nR, nC: nC
      };
    }, { key: key, n: stepCount });
  }

  /* n 是「从第 1 帧起单步几次」。注意第 0 帧是「读输入」，没有滑窗，
     所以这里的取值一律 ≥ 1。 */
  const CASES = [
    { key: 'padSame', n: 1 }, { key: 'padSame', n: 7 }, { key: 'padSame', n: 25 },
    { key: 'blur3', n: 3 }, { key: 'blur3', n: 11 }, { key: 'blur3', n: 24 },
    { key: 'stride2', n: 1 }, { key: 'stride2', n: 4 }, { key: 'stride2', n: 8 },
    { key: 'dilate', n: 6 }, { key: 'twoch', n: 12 }, { key: 'multik', n: 30 },
    { key: 'poolMax', n: 2 }, { key: 'poolMax', n: 8 }
  ];

  for (const c of CASES) {
    const r = await probe(c.key, c.n);
    if (r.win.cnt < 40) {
      ok(r.key + ' 第 ' + r.frame + ' 帧　找到紫框', false, '紫色像素只有 ' + r.win.cnt + ' 个');
      continue;
    }
    /* 包围盒的四条边都不该偏出 2 个像素：
       描边宽 2.4px、圆角 5px，所以留 3px 余量 */
    const dx = Math.max(Math.abs(r.win.x - r.exp.x), Math.abs(r.win.x2 - (r.exp.x + r.exp.w)));
    const dy = Math.max(Math.abs(r.win.y - r.exp.y), Math.abs(r.win.y2 - (r.exp.y + r.exp.h)));
    ok(r.key + ' 第 ' + r.frame + ' 帧　紫框落在 (' + r.r0 + ',' + r.c0 + ') ' + r.nR + '×' + r.nC,
      dx <= 3 && dy <= 3,
      '实测 [' + r.win.x.toFixed(1) + ',' + r.win.y.toFixed(1) + '→' +
      r.win.x2.toFixed(1) + ',' + r.win.y2.toFixed(1) + ']　期望 [' +
      r.exp.x.toFixed(1) + ',' + r.exp.y.toFixed(1) + '→' +
      (r.exp.x + r.exp.w).toFixed(1) + ',' + (r.exp.y + r.exp.h).toFixed(1) +
      ']　偏差 x=' + dx.toFixed(1) + ' y=' + dy.toFixed(1) + '　格边 ' + r.cs.toFixed(1) + 'px');
  }

  await browser.close();
  const bad = results.filter(r => !r.p);
  console.log('\n通过 ' + (results.length - bad.length) + '，失败 ' + bad.length);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

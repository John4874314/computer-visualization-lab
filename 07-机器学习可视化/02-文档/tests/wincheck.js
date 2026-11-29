/**
 * 滑窗位置对账：验证页面「画滑窗的位置」和引擎「真正取值的窗口」是同一处。
 *
 * 为什么需要这个检查：
 *   页面上的紫框位置靠一句 `r0 = step.top + pad; c0 = step.left + pad` 算出来。
 *   这个式子写错一格（比如漏掉 pad、或者把 top/left 弄反），
 *   画面上看起来依然「有个紫框在滑」—— 肉眼根本发现不了，
 *   但整张图讲的就是错的。
 *
 * 判据来自两条**互不相干**的路径：
 *   A. 帧里的 `step.chan[c].win`：引擎 conv2d 里 `at()` 一步步取出来的数；
 *   B. 这里按定义重新铺的补零图：padded[i][j] = inp[i−pad][j−pad]（越界取 0）。
 *   若页面的 (r0, c0) 是对的，则
 *        padded[r0 + kh·dil][c0 + kw·dil] === win[kh][kw]
 *   对所有 kh/kw/通道都成立。写成别的偏移，这条立刻炸。
 */
/* ---------- 路径：由 __dirname 推出来，拷走即可运行 ---------- */
const fs = require('fs'), path = require('path'), vm = require('vm');
const PROJ = path.resolve(__dirname, '..', '..');
const SRC = path.join(PROJ, '01-源码', 'js', 'algorithms');

const ctx = { window: {}, console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(SRC + '/conv.js', 'utf8'), ctx, { filename: 'conv.js' });
const E = ctx.CpConvEngine;

/** 按定义铺补零图（不抄页面里的实现，这里只用「padded[i][j] = inp[i−pad][j−pad]」这一条） */
function paddedByDef(f) {
  const pad = f.pad || 0;
  const H = f.H, W = f.W, pH = H + 2 * pad, pW = W + 2 * pad;
  return f.inp.d.map(function (ch) {
    const m = [];
    for (let i = 0; i < pH; i++) {
      const row = [];
      for (let j = 0; j < pW; j++) {
        const ii = i - pad, jj = j - pad;
        row.push((ii >= 0 && ii < H && jj >= 0 && jj < W) ? ch[ii][jj] : 0);
      }
      m.push(row);
    }
    return m;
  });
}

let n = 0, bad = 0, firstBad = '';
let n2 = 0, bad2 = 0, firstBad2 = '';
const keys = Object.keys(E.PRESETS);

keys.forEach(function (k) {
  const run = E.run(k, {});
  const big = paddedByDef(run.frames[0]);   /* 补零图只跟 inp/pad 有关，全程不变 */

  run.frames.forEach(function (f) {
    if (!f.step) return;
    const isPool = f.mode === 'pool';
    const pad = f.pad || 0;

    /* ---- 先对一遍帧自己的编号：index / oi / oj / top / left 必须自洽 ----
       这几条页面上直接拿来显示（「第 N / M 个位置」「窗口左上角在 (r, c)」），
       引擎的自检里从来没验过，写错了只会显示错，不会报错。 */
    const st = f.step;
    const s = f.stride || 1;
    const wantIdx = st.oi * f.oW + st.oj + 1;
    const wantTop = st.oi * s - pad;
    const wantLeft = st.oj * s - pad;
    n2++;
    if (st.index !== wantIdx || st.total !== f.oH * f.oW ||
        st.top !== wantTop || st.left !== wantLeft) {
      bad2++;
      if (!firstBad2) {
        firstBad2 = k + ' 帧 ' + f.i + '：index=' + st.index + '(应为 ' + wantIdx + ') ' +
          'total=' + st.total + '(应为 ' + f.oH * f.oW + ') ' +
          'top=' + st.top + '(应为 ' + wantTop + ') left=' + st.left + '(应为 ' + wantLeft + ')';
      }
    }

    /* 页面用的就是这个式子 */
    const r0 = st.top + pad;
    const c0 = st.left + pad;
    const dil = isPool ? 1 : (f.dil || 1);
    const nR = isPool ? st.win.length : f.k;
    const nC = isPool ? st.win[0].length : f.k;
    const nChan = isPool ? 1 : st.chan.length;

    for (let c = 0; c < nChan; c++) {
      const win = isPool ? st.win : st.chan[c].win;
      for (let kh = 0; kh < nR; kh++) {
        for (let kw = 0; kw < nC; kw++) {
          const want = win[kh][kw];
          /* win 是 k×k 的：第 (kh,kw) 位对应补零图上的 (r0 + kh·dil, c0 + kw·dil)，
             空洞只是让这两个采样点之间空出 dil−1 格，采样点本身一个不少。
             所以这里不跳过任何一项。 */
          const got = big[c][r0 + kh * dil][c0 + kw * dil];
          n++;
          if (Math.abs(got - want) > 1e-12) {
            bad++;
            if (!firstBad) {
              firstBad = k + ' 第 ' + st.index + ' 个位置（窗口左上角 ' +
                st.top + ',' + st.left + ' → 补零图 ' + r0 + ',' + c0 + '）' +
                ' 通道' + c + ' 第(' + kh + ',' + kw + ')位：' +
                '引擎取到 ' + want + '，按补零图铺出来的位置上是 ' + got;
            }
          }
        }
      }
    }
  });
});

console.log('① 位置编号自洽：核对 ' + n2 + ' 帧，不一致 ' + bad2 + ' 帧');
if (bad2) console.log('   第一个：' + firstBad2);
console.log('② 滑窗取值对账：核对 ' + n + ' 个取值，不一致 ' + bad + ' 个');
if (bad) console.log('   第一个：' + firstBad);
if (bad || bad2) process.exit(1);
console.log('✔ 页面的滑窗位置与引擎取值的窗口完全一致，且帧里的位置编号自洽');

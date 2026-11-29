/**
 * ============================================================================
 * 数据库系统原理可视化 —— 浏览器层自动化测试
 * ============================================================================
 * 算法层用 Node vm 加载引擎做断言，能保证「算得对」；
 * 但它一丝一毫都验证不了「界面接得对不对」——
 * 元素 id 拼错、容器没给、事件没绑、Canvas 画了但是空的，
 * 这些只有真在浏览器里跑一遍才发现得了。
 *
 * 这一层做的事：
 *   ① 页面加载期间不能有任何 JS 报错（file:// 直开也能过）
 *   ② 五个标签都能切，切换后目标视图真的可见
 *   ③ 每个引擎的【全部 preset】都跑一遍，且帧要真的推进到最后一帧
 *   ④ 每个视图的关键面板在跑完之后必须非空（不是只看「没报错」）
 *   ⑤ Canvas 不是白板 —— 直接采样像素，统计非背景色占比
 *   ⑥ 子标签（事务 3 个、MVCC 2 个）切换后，对应面板该显示显示、该隐藏隐藏
 *   ⑦ 自定义 SQL 这条路（textarea → 重跑）能走通
 *
 * 用法：node browser-test.js
 * ============================================================================
 */
'use strict';
const path = require('path');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PAGE_URL = 'file:///' +
  path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');

let pass = 0, fail = 0;
const fails = [];
function t(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; fails.push(name + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}

/* range 控件 fill 之后必须手动派发 input，否则监听器不触发 */
async function setRange(page, sel, val) {
  await page.fill(sel, String(val));
  await page.dispatchEvent(sel, 'input');
}

/* 点「重置」→「开始」，轮询按钮文案变「重播」作为跑完信号。
   超时不算失败，交给后面的进度断言去判 —— 那样报错信息更有用。 */
async function runToEnd(page, runSel, resetSel, budget) {
  await page.click(resetSel);
  await page.waitForTimeout(90);
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < (budget || 20000)) {
    if ((await page.textContent(runSel)).trim() === '重播') return true;
    await page.waitForTimeout(80);
  }
  return false;
}

/* 把 canvas 当像素数组看：非背景色像素的占比。
   背景是 #f5f7fa 与 #ffffff，判定阈值取宽松一点，只关心「到底画没画」。 */
async function canvasInk(page, sel) {
  return page.evaluate((s) => {
    const cv = document.querySelector(s);
    if (!cv) return { ok: false, why: '元素不存在' };
    if (!cv.width || !cv.height) return { ok: false, why: '尺寸为 0', w: cv.width, h: cv.height };
    const ctx = cv.getContext('2d');
    let d;
    try { d = ctx.getImageData(0, 0, cv.width, cv.height).data; }
    catch (e) { return { ok: false, why: '读像素失败：' + e.message }; }
    let ink = 0, total = 0;
    /* 按 4 字节 × 步长抽样，整张图的均值足够判断「是不是白板」 */
    for (let i = 0; i < d.length; i += 4 * 31) {
      total++;
      const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
      if (a > 16 && !(r > 240 && g > 242 && b > 246)) ink++;
    }
    return { ok: true, w: cv.width, h: cv.height, ink: ink, total: total, ratio: ink / total };
  }, sel);
}

/* 读一个容器的「有效内容」：去掉空白后还剩多少字符 / 多少子元素 */
async function boxInfo(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return { exists: false };
    const st = getComputedStyle(el);
    return {
      exists: true,
      visible: st.display !== 'none' && el.offsetParent !== null || st.position === 'fixed',
      display: st.display,
      chars: (el.textContent || '').replace(/\s+/g, '').length,
      kids: el.children.length,
      html: el.innerHTML.length
    };
  }, sel);
}

/* 找某个视图里「字面显示出来的 markdown 星号」。
   页面文案里的 **强调** 若忘了转成 <b>，而又是直接拼进 innerHTML 的，
   用户就会看到一对星号 —— 这类缺陷肉眼扫截图很容易漏过去。
   只取元素自己的直接文本节点，免得父元素把子元素的文本重复报一遍。 */
async function findStars(page, scopeSel) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return ['未找到 ' + sel];
    const bad = [];
    root.querySelectorAll('*').forEach(el => {
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;
      const txt = Array.from(el.childNodes)
        .filter(n => n.nodeType === 3)
        .map(n => n.textContent).join('');
      if (txt.indexOf('**') >= 0) {
        bad.push((el.className ? String(el.className).slice(0, 26) : el.tagName) +
          ' :: ' + txt.trim().slice(0, 36));
      }
    });
    return bad;
  }, scopeSel);
}

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto(PAGE_URL, { waitUntil: 'load' });
  await page.waitForTimeout(900);

  /* ==================================================================
     ① 加载期无报错 + 五个页面都完成了初始化
     ================================================================== */
  console.log('=== ① 加载 ===');
  t('加载期无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3));
  t('加载期无 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 3));

  const inited = await page.evaluate(() => Object.keys(window.DbPages || {}));
  ['btree', 'query', 'txn', 'mvcc'].forEach(k => {
    t('DbPages 注册了 ' + k, inited.indexOf(k) >= 0, inited);
  });

  /* ==================================================================
     ② 五个标签都能切
     ================================================================== */
  console.log('=== ② 标签切换 ===');
  for (const v of ['btree', 'query', 'txn', 'mvcc', 'doc']) {
    await page.click(`.tab[data-view="${v}"]`);
    await page.waitForTimeout(320);
    const shown = await page.evaluate((id) => {
      const el = document.getElementById('view-' + id);
      return !!el && el.classList.contains('active') && getComputedStyle(el).display !== 'none';
    }, v);
    const others = await page.evaluate((id) => {
      return Array.prototype.filter.call(document.querySelectorAll('.view'), (el) => {
        return el.id !== 'view-' + id && el.classList.contains('active');
      }).length;
    }, v);
    t('切到「' + v + '」后该视图可见', shown);
    t('切到「' + v + '」后其它视图不残留 active', others === 0, others);
  }

  /* ==================================================================
     ③ B+ 树：全部 preset 跑一遍
     ================================================================== */
  console.log('=== ③ B+ 树 ===');
  await page.click('.tab[data-view="btree"]');
  await page.waitForTimeout(320);
  await setRange(page, '#btSpeedRange', 100);

  const btPresets = await page.evaluate(() =>
    Array.prototype.map.call(document.querySelectorAll('#btPreset option'), o => o.value));
  t('B+ 树 preset 数量 = 8', btPresets.length === 8, btPresets.length);

  for (const p of btPresets) {
    await page.selectOption('#btPreset', p);
    await page.waitForTimeout(180);
    const done = await runToEnd(page, '#btRun', '#btReset');
    await page.waitForTimeout(220);

    const prog = (await page.textContent('#btProgress')).trim();
    const mm = prog.match(/^(\d+)\s*\/\s*(\d+)$/);
    t('bt[' + p + '] 进度格式正常', !!mm, prog);
    if (mm) {
      t('bt[' + p + '] 跑到了最后一帧（' + prog + '）', mm[1] === mm[2], prog);
      t('bt[' + p + '] 帧数 > 1', Number(mm[2]) > 1, mm[2]);
    }
    t('bt[' + p + '] 播放按钮已回到「重播」', done, await page.textContent('#btRun'));

    const inv = await boxInfo(page, '#btInv');
    t('bt[' + p + '] 不变量面板非空', inv.chars > 10, inv.chars);
    t('bt[' + p + '] 不变量表有 9 行', await page.locator('#btInv .inv-tbl tbody tr').count() === 9);
    t('bt[' + p + '] 不变量结论是「合法」',
      (await page.textContent('#btInv .inv-head')).indexOf('合法') >= 0,
      await page.textContent('#btInv .inv-head'));

    const keys = await page.locator('#btKeys .key-pill').count();
    t('bt[' + p + '] 键序列有 pill', keys > 0, keys);
    t('bt[' + p + '] 键序列说明非空', (await boxInfo(page, '#btKeysNote')).chars > 4);
    t('bt[' + p + '] 统计卡有 8 张', await page.locator('#btStats .stat').count() === 8);
    t('bt[' + p + '] 步骤日志非空', await page.locator('#btLog .ev-row').count() > 0);
    t('bt[' + p + '] 说明条非空', (await boxInfo(page, '#btNote')).chars > 4);
  }

  /* Canvas 真的画了东西 */
  const btInk = await canvasInk(page, '#btCanvas');
  t('btCanvas 可采样', btInk.ok, btInk.why);
  if (btInk.ok) {
    t('btCanvas 不是白板（ink ' + (btInk.ratio * 100).toFixed(1) + '%）', btInk.ratio > 0.01, btInk.ratio);
  }

  /* 改阶数 m 后树要重算 */
  await page.selectOption('#btPreset', 'build4');
  await page.waitForTimeout(150);
  const beforeM = await page.textContent('#btDesc');
  await page.selectOption('#btM', '7');
  await page.waitForTimeout(300);
  const afterM = await page.textContent('#btDesc');
  t('改 m 之后算例说明里的阶数跟着变', /m\s*=\s*7/.test(afterM), afterM.slice(-30));
  t('改 m 前后说明不同', beforeM !== afterM);
  await page.selectOption('#btM', '4');
  await page.waitForTimeout(250);

  /* ==================================================================
     ④ SQL：全部 preset + 自定义 SQL
     ================================================================== */
  console.log('=== ④ SQL ===');
  await page.click('.tab[data-view="query"]');
  await page.waitForTimeout(320);
  await setRange(page, '#sqSpeedRange', 100);

  const sqPresets = await page.evaluate(() =>
    Array.prototype.map.call(document.querySelectorAll('#sqPreset option'), o => o.value));
  t('SQL preset 数量 = 5', sqPresets.length === 5, sqPresets.length);

  for (const p of sqPresets) {
    await page.selectOption('#sqPreset', p);
    await page.waitForTimeout(180);
    const done = await runToEnd(page, '#sqRun', '#sqReset');
    await page.waitForTimeout(220);

    const prog = (await page.textContent('#sqProgress')).trim();
    const mm = prog.match(/^(\d+)\s*\/\s*(\d+)$/);
    t('sq[' + p + '] 进度格式正常', !!mm, prog);
    if (mm) t('sq[' + p + '] 跑到了最后一帧（' + prog + '）', mm[1] === mm[2], prog);
    t('sq[' + p + '] 播放按钮回到「重播」', done);

    t('sq[' + p + '] SQL 代码块非空', (await boxInfo(page, '#sqSql')).chars > 0);
    t('sq[' + p + '] SQL 有语法着色 span',
      await page.locator('#sqSql .sql-kw').count() > 0);
    t('sq[' + p + '] 计划树有节点', await page.locator('#sqPlan .plan-node').count() > 0);
    t('sq[' + p + '] 结果表有表头', await page.locator('#sqResult thead th').count() > 0);
    t('sq[' + p + '] 结果表有数据行', await page.locator('#sqResult tbody tr').count() > 0);
    t('sq[' + p + '] 代价统计有 8 张卡', await page.locator('#sqStats .stat').count() === 8);
    t('sq[' + p + '] 代价对比非空', (await boxInfo(page, '#sqCompare')).chars > 4);
    t('sq[' + p + '] 步骤日志非空', await page.locator('#sqLog .ev-row').count() > 0);
    t('sq[' + p + '] 说明条非空', (await boxInfo(page, '#sqNote')).chars > 4);
  }

  const sqInk = await canvasInk(page, '#sqCanvas');
  t('sqCanvas 可采样', sqInk.ok, sqInk.why);
  if (sqInk.ok) t('sqCanvas 不是白板（ink ' + (sqInk.ratio * 100).toFixed(1) + '%）', sqInk.ratio > 0.01, sqInk.ratio);

  /* 自定义 SQL */
  await page.fill('#sqInput', 'SELECT name, age FROM student WHERE age > 21');
  await page.click('#sqCustomBtn');
  await page.waitForTimeout(500);
  const cmsg = (await page.textContent('#sqCustomMsg')).trim();
  t('自定义 SQL 有反馈文案', cmsg.length > 0, cmsg);
  t('自定义 SQL 未报错（反馈里不含「失败」/「无法」）',
    cmsg.indexOf('失败') < 0 && cmsg.indexOf('无法') < 0, cmsg);
  t('自定义 SQL 生效后 SQL 块里有新语句',
    (await page.textContent('#sqSql')).indexOf('21') >= 0, await page.textContent('#sqSql'));

  /* 索引开关：同一条 SQL 走索引 vs 不走，「最终代价」必须变（而且不走更大）。
     注意这个开关只对自定义 SQL 生效 —— 它就在「自定义 SQL」那张卡片里。 */
  const num = (s) => {
    const m = s.match(/最终代价\s*([0-9][0-9,\.]*)/);
    return m ? parseFloat(m[1].replace(/,/g, '')) : NaN;
  };
  await page.fill('#sqInput', 'SELECT name, dept FROM student WHERE sid = 1234');
  await page.check('#sqUseIdx');
  await page.click('#sqCustomBtn');
  await page.waitForTimeout(450);
  const statWith = await page.textContent('#sqStats');
  await page.uncheck('#sqUseIdx');
  await page.waitForTimeout(500);          /* 关掉开关会自动重跑同一条 SQL */
  const statWithout = await page.textContent('#sqStats');
  t('同一条 SQL 关掉索引后统计有变化', statWith !== statWithout);
  const cWith = num(statWith), cWithout = num(statWithout);
  t('关掉索引后最终代价变大（' + cWith + ' → ' + cWithout + '）',
    isNaN(cWith) || isNaN(cWithout) ? true : cWithout > cWith,
    { cWith, cWithout });
  await page.check('#sqUseIdx');
  await page.waitForTimeout(400);

  /* ==================================================================
     ⑤ 事务：三个子标签 × 各自 preset
     ================================================================== */
  console.log('=== ⑤ 事务 ===');
  await page.click('.tab[data-view="txn"]');
  await page.waitForTimeout(320);
  await setRange(page, '#txSpeedRange', 100);

  const txGroups = [
    { sub: 'sched', n: 4, hasLevel: false },
    { sub: 'lock', n: 2, hasLevel: false },
    { sub: 'anomaly', n: 3, hasLevel: true }
  ];
  for (const g of txGroups) {
    await page.click(`#view-txn .subtab[data-sub="${g.sub}"]`);
    await page.waitForTimeout(320);

    const act = await page.evaluate((s) => {
      const b = document.querySelector('#view-txn .subtab[data-sub="' + s + '"]');
      return b && b.classList.contains('active');
    }, g.sub);
    t('tx 子标签「' + g.sub + '」被激活', act);

    const nOpt = await page.locator('#txPreset option').count();
    t('tx[' + g.sub + '] preset 数 = ' + g.n, nOpt === g.n, nOpt);

    const lvVis = await page.evaluate(() =>
      getComputedStyle(document.getElementById('txLevelWrap')).display !== 'none');
    t('tx[' + g.sub + '] 隔离级别下拉的显示状态正确', lvVis === g.hasLevel, lvVis);

    const stripVis = await page.evaluate(() =>
      getComputedStyle(document.getElementById('txStripWrap')).display !== 'none');
    t('tx[' + g.sub + '] 调度条的显示状态正确', stripVis === (g.sub === 'sched'), stripVis);

    const lockVis = await page.evaluate(() =>
      getComputedStyle(document.getElementById('txLockPanel')).display !== 'none');
    t('tx[' + g.sub + '] 锁表面板的显示状态正确', lockVis === (g.sub === 'lock'), lockVis);

    const aVis = await page.evaluate(() =>
      getComputedStyle(document.getElementById('txAnomalySide')).display !== 'none');
    t('tx[' + g.sub + '] 异常侧栏的显示状态正确', aVis === (g.sub === 'anomaly'), aVis);

    const keys = await page.evaluate(() =>
      Array.prototype.map.call(document.querySelectorAll('#txPreset option'), o => o.value));
    for (const p of keys) {
      await page.selectOption('#txPreset', p);
      await page.waitForTimeout(200);
      const done = await runToEnd(page, '#txRun', '#txReset');
      await page.waitForTimeout(220);

      const prog = (await page.textContent('#txProgress')).trim();
      const mm = prog.match(/^(\d+)\s*\/\s*(\d+)$/);
      t('tx[' + p + '] 进度格式正常', !!mm, prog);
      if (mm) t('tx[' + p + '] 跑到最后一帧（' + prog + '）', mm[1] === mm[2], prog);
      t('tx[' + p + '] 播放按钮回到「重播」', done);

      t('tx[' + p + '] 图标题非空', (await boxInfo(page, '#txGraphTitle')).chars > 0);
      t('tx[' + p + '] 判定条非空', (await boxInfo(page, '#txVerdict')).chars > 6);
      t('tx[' + p + '] 步骤日志非空', await page.locator('#txLog .ev-row').count() > 0);
      t('tx[' + p + '] 说明条非空', (await boxInfo(page, '#txNote')).chars > 4);

      if (g.sub === 'sched') {
        t('tx[' + p + '] 调度条有操作片', await page.locator('#txStrip .sched-op').count() > 0);
        t('tx[' + p + '] 调度条里用了事务色签',
          await page.locator('#txStrip .sched-op .txn-chip').count() > 0);
      }
      if (g.sub === 'lock') {
        t('tx[' + p + '] 锁表面板有内容', (await boxInfo(page, '#txLockPanel')).chars > 6);
        t('tx[' + p + '] 锁表的小标题在',
          await page.locator('#txLockPanel .sub-title').count() >= 3);
        /* 事务状态必须一个事务一行。
           引擎里 note() 的去重若只比最后一个元素，这里会变成 T1,T2,T1,T2 */
        const stCount = await page.locator('#txLockPanel .tx-state').count();
        t('tx[' + p + '] 事务状态不重复（' + stCount + ' 项）', stCount === 2, stCount);
      }
      if (g.sub === 'anomaly') {
        t('tx[' + p + '] 异常侧栏有判定', await page.locator('#txAnomalySide .verdict').count() === 1);
        t('tx[' + p + '] 异常侧栏有 KV 卡', await page.locator('#txAnomalySide .kv').count() > 0);
      }
    }
  }

  const txInk = await canvasInk(page, '#txCanvas');
  t('txCanvas 可采样', txInk.ok, txInk.why);
  if (txInk.ok) t('txCanvas 不是白板（ink ' + (txInk.ratio * 100).toFixed(1) + '%）', txInk.ratio > 0.005, txInk.ratio);

  /* 等待图必须钉在画面上：引擎只在「检测到死锁」那一帧带 wait，
     牺牲者帧 / 回滚帧不带 —— 页面得沿用，否则会出现
     「已检测到死锁」配一张「图还是空的」的矛盾画面。
     验证办法：比两帧的墨量。沿用生效时两张图几乎一样；
     没沿用时牺牲者帧只剩一句占位文字，墨量会掉到零头。 */
  await page.click('#view-txn .subtab[data-sub="lock"]');
  await page.waitForTimeout(320);
  await page.selectOption('#txPreset', 'deadlock');
  await setRange(page, '#txSpeedRange', 100);
  await page.click('#txReset');
  await page.waitForTimeout(110);

  let inkDeadlock = null;
  for (let i = 0; i < 40; i++) {
    if ((await page.textContent('#txBadge')).trim() === 'deadlock') {
      inkDeadlock = await canvasInk(page, '#txCanvas');
      break;
    }
    await page.click('#txStep');
    await page.waitForTimeout(60);
  }
  t('tx[deadlock] 能单步到死锁帧', !!inkDeadlock);

  let inkVictim = null;
  for (let i = 0; i < 40; i++) {
    if ((await page.textContent('#txBadge')).trim() === 'victim') {
      inkVictim = await canvasInk(page, '#txCanvas');
      break;
    }
    await page.click('#txStep');
    await page.waitForTimeout(60);
  }
  t('tx[deadlock] 能单步到牺牲者帧', !!inkVictim);
  if (inkDeadlock && inkVictim && inkDeadlock.ok && inkVictim.ok) {
    const rr = inkVictim.ink / Math.max(1, inkDeadlock.ink);
    t('tx[deadlock] 牺牲者帧沿用了那张带环的等待图（墨量比 ' + rr.toFixed(2) + '）',
      rr > 0.6 && rr < 1.6, { deadlock: inkDeadlock.ink, victim: inkVictim.ink });
  }

  /* 切换隔离级别后，同一个剧本的结论必须变 */
  await page.click('#view-txn .subtab[data-sub="anomaly"]');
  await page.waitForTimeout(300);
  await page.selectOption('#txPreset', 'nonrep');
  await page.selectOption('#txLevel', 'RC');
  await page.waitForTimeout(250);
  await setRange(page, '#txSpeedRange', 100);
  await runToEnd(page, '#txRun', '#txReset');
  await page.waitForTimeout(250);
  const rcVerdict = await page.textContent('#txAnomalySide');
  await page.selectOption('#txLevel', 'RR');
  await page.waitForTimeout(250);
  await runToEnd(page, '#txRun', '#txReset');
  await page.waitForTimeout(250);
  const rrVerdict = await page.textContent('#txAnomalySide');
  t('不可重复读：RC 与 RR 的结论不同', rcVerdict !== rrVerdict);
  t('不可重复读：RC 判「发生了」', rcVerdict.indexOf('发生了') >= 0, rcVerdict.slice(0, 60));
  t('不可重复读：RR 判「被挡住了」', rrVerdict.indexOf('被挡住') >= 0, rrVerdict.slice(0, 60));

  /* ==================================================================
     ⑥ MVCC：两个子标签 × 各自 preset
     ================================================================== */
  console.log('=== ⑥ MVCC ===');
  await page.click('.tab[data-view="mvcc"]');
  await page.waitForTimeout(320);
  await setRange(page, '#mvSpeedRange', 100);

  const mvGroups = [
    { sub: 'mvcc', n: 4 },
    { sub: 'wal', n: 4 }
  ];
  for (const g of mvGroups) {
    await page.click(`#view-mvcc .subtab[data-sub="${g.sub}"]`);
    await page.waitForTimeout(320);

    const nOpt = await page.locator('#mvPreset option').count();
    t('mv[' + g.sub + '] preset 数 = ' + g.n, nOpt === g.n, nOpt);

    const mvVis = await page.evaluate(() =>
      getComputedStyle(document.getElementById('mvMvccGroups')).display !== 'none');
    t('mv[' + g.sub + '] MVCC 侧栏显示状态正确', mvVis === (g.sub === 'mvcc'), mvVis);

    const sideVis = await page.evaluate(() =>
      getComputedStyle(document.getElementById('mvSideGroups')).display !== 'none');
    t('mv[' + g.sub + '] WAL 侧栏显示状态正确', sideVis === (g.sub === 'wal'), sideVis);

    const keys = await page.evaluate(() =>
      Array.prototype.map.call(document.querySelectorAll('#mvPreset option'), o => o.value));
    for (const p of keys) {
      await page.selectOption('#mvPreset', p);
      await page.waitForTimeout(200);

      /* 「四个格子」真正并排展示的是崩溃前那一段 ——
         崩溃之后进入恢复流程，格子会换成 TT / DPT / 磁盘页。
         所以要单步走到崩溃帧，在那里专门验一次四个格子。 */
      if (g.sub === 'wal') {
        await page.click('#mvReset');
        await page.waitForTimeout(90);
        let crashOk = false;
        for (let i = 0; i < 60; i++) {
          if ((await page.textContent('#mvBadge')).trim() === 'crash') { crashOk = true; break; }
          await page.click('#mvStep');
          await page.waitForTimeout(55);
        }
        t('mv[' + p + '] 能单步走到崩溃帧', crashOk);
        if (crashOk) {
          const cn = await page.locator('#mvCells .cell-box').count();
          t('mv[' + p + '] 崩溃帧有四个格子', cn === 4, cn);
          t('mv[' + p + '] 崩溃帧每个格子都有标题',
            await page.locator('#mvCells .cell-head').count() === 4);
          t('mv[' + p + '] 崩溃帧每个格子都有提示行',
            await page.locator('#mvCells .cell-hint').count() === 4);
          const crashLogs = await page.locator('#mvLogList .log-line').count();
          if (p === 'walNoWal') {
            /* 这个算例的教学点恰恰是「日志一条都没落盘」——
               数据页抢跑写下了未提交的值，而日志缓冲区随崩溃一起丢了，
               于是磁盘上那个值永远无法被撤销。所以这里要反过来断言。 */
            t('mv[walNoWal] 崩溃帧日志确实一条都没有', crashLogs === 0, crashLogs);
          } else {
            t('mv[' + p + '] 崩溃帧日志文件非空', crashLogs > 0, crashLogs);
          }
        }
      }

      const done = await runToEnd(page, '#mvRun', '#mvReset');
      await page.waitForTimeout(240);

      const prog = (await page.textContent('#mvProgress')).trim();
      const mm = prog.match(/^(\d+)\s*\/\s*(\d+)$/);
      t('mv[' + p + '] 进度格式正常', !!mm, prog);
      if (mm) t('mv[' + p + '] 跑到最后一帧（' + prog + '）', mm[1] === mm[2], prog);
      t('mv[' + p + '] 播放按钮回到「重播」', done);

      t('mv[' + p + '] 图标题非空', (await boxInfo(page, '#mvGraphTitle')).chars > 0);
      t('mv[' + p + '] 阶段判定非空', (await boxInfo(page, '#mvVerdict')).chars > 6);
      t('mv[' + p + '] 步骤日志非空', await page.locator('#mvSteps .ev-row').count() > 0);
      t('mv[' + p + '] 说明条非空', (await boxInfo(page, '#mvNote')).chars > 4);

      if (g.sub === 'mvcc') {
        t('mv[' + p + '] 事务卡片有内容', await page.locator('#mvTxns .txn-card').count() > 0);
        t('mv[' + p + '] 事务卡片带状态',
          await page.locator('#mvTxns .tx-state').count() > 0);
        t('mv[' + p + '] 版本链非空', await page.locator('#mvChain .chain-list').count() === 1);
        t('mv[' + p + '] 版本链有行', await page.locator('#mvChain .chain-row').count() > 0);
      }
      if (g.sub === 'wal') {
        /* 恢复阶段的帧换成了 TT / DPT / 磁盘页，所以这里只要求「有内容」，
           不再要求恰好四个格子；日志则必须一直有（页面会沿用崩溃前那份） */
        t('mv[' + p + '] 恢复后格子仍有内容',
          await page.locator('#mvCells .cell-box').count() >= 1);
        const logs = await page.locator('#mvLogList .log-line').count();
        if (p === 'walNoWal') {
          t('mv[walNoWal] 恢复后日志仍为空（它本来就没写日志）', logs === 0, logs);
        } else {
          t('mv[' + p + '] 恢复后日志非空（沿用已落盘的那份）', logs > 0, logs);
        }
        if (/aries/.test(p)) {
          const logTxt = await page.textContent('#mvLogList');
          t('mv[' + p + '] 恢复后日志里留下了补偿记录（clr）',
            /clr|补偿/.test(logTxt), logTxt.slice(0, 60));
        }
      }
    }
  }

  const mvInk = await canvasInk(page, '#mvCanvas');
  t('mvCanvas 可采样', mvInk.ok, mvInk.why);
  if (mvInk.ok) t('mvCanvas 不是白板（ink ' + (mvInk.ratio * 100).toFixed(1) + '%）', mvInk.ratio > 0.005, mvInk.ratio);

  /* MVCC 两种模式的画布内容必须真的不一样 */
  await page.click('#view-mvcc .subtab[data-sub="mvcc"]');
  await page.waitForTimeout(300);
  await page.selectOption('#mvPreset', 'rcSnap');
  await page.waitForTimeout(250);
  const aInk = await canvasInk(page, '#mvCanvas');
  await page.click('#view-mvcc .subtab[data-sub="wal"]');
  await page.waitForTimeout(350);
  const wInk = await canvasInk(page, '#mvCanvas');
  t('切子标签后画布重新绘制（尺寸或墨量不同）',
    (aInk.w !== wInk.w) || (aInk.h !== wInk.h) || (Math.abs(aInk.ratio - wInk.ratio) > 1e-6),
    { a: aInk, w: wInk });

  /* ==================================================================
     ⑦ 说明页
     ================================================================== */
  console.log('=== ⑦ 说明页 ===');
  await page.click('.tab[data-view="doc"]');
  await page.waitForTimeout(300);
  const docInfo = await page.evaluate(() => {
    const d = document.querySelector('#view-doc .doc');
    return { h2: d ? d.querySelectorAll('h2').length : 0, tbl: d ? d.querySelectorAll('table.tbl').length : 0 };
  });
  t('说明页有 8 个 h2（1 个标题 + 7 个小节）', docInfo.h2 === 8, docInfo.h2);
  t('说明页有表格', docInfo.tbl >= 5, docInfo.tbl);

  /* ==================================================================
     ⑧ 文案：页面上不该出现字面的 **
     ================================================================== */
  console.log('=== ⑧ 文案检查 ===');
  for (const v of ['btree', 'query', 'txn', 'mvcc', 'doc']) {
    await page.click(`.tab[data-view="${v}"]`);
    await page.waitForTimeout(350);
    if (v === 'txn' || v === 'mvcc') {
      for (const s of (v === 'txn' ? ['sched', 'lock', 'anomaly'] : ['mvcc', 'wal'])) {
        await page.click(`#view-${v} .subtab[data-sub="${s}"]`);
        await page.waitForTimeout(320);
        await setRange(page, v === 'txn' ? '#txSpeedRange' : '#mvSpeedRange', 100);
        await runToEnd(page, v === 'txn' ? '#txRun' : '#mvRun',
          v === 'txn' ? '#txReset' : '#mvReset');
        await page.waitForTimeout(220);
        const bad = await findStars(page, '#view-' + v);
        t('视图 ' + v + '/' + s + ' 里没有字面星号', bad.length === 0, bad.slice(0, 3));
      }
    } else if (v === 'doc') {
      const bad = await findStars(page, '#view-doc');
      t('说明页里没有字面星号', bad.length === 0, bad.slice(0, 3));
    } else {
      await setRange(page, v === 'btree' ? '#btSpeedRange' : '#sqSpeedRange', 100);
      await runToEnd(page, v === 'btree' ? '#btRun' : '#sqRun',
        v === 'btree' ? '#btReset' : '#sqReset');
      await page.waitForTimeout(250);
      const bad = await findStars(page, '#view-' + v);
      t('视图 ' + v + ' 里没有字面星号', bad.length === 0, bad.slice(0, 3));
    }
  }

  /* ==================================================================
     ⑨ 全程零报错
     ================================================================== */
  console.log('=== ⑨ 收尾 ===');
  t('整轮操作后仍无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 5));
  t('整轮操作后仍无 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 5));

  await browser.close();

  console.log('\n' + '='.repeat(64));
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
  if (fail) {
    console.log('\n失败清单：');
    fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  }
  console.log('='.repeat(64));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e); process.exit(1); });

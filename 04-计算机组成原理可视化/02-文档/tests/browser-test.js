/**
 * ============================================================================
 * 计算机组成原理可视化 —— 浏览器端集成测试
 * ============================================================================
 * 用 playwright-core 驱动系统 Edge 无头运行真实页面，验证：
 *   · 页面加载无 JS 错误，四个引擎与四个页面控制器都挂上了
 *   · 指令流水线：场景切换、转发开关、统计数值、时空图真的画出来了
 *   · Cache：映射方式与替换策略切换、位域拆解、3C 分类、命中率
 *   · 数据表示：三个子标签、四码逐行揭示、反查、加减溢出、浮点位域
 *   · 定点乘除：三个算法切换、逐轮表的列数与行数、位串演化图
 * 重点防的是「算法全对但界面里根本没跑起来」这类光看代码发现不了的 bug。
 * ============================================================================
 */
const path = require('path');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PAGE_URL = 'file:///' +
  path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/ /g, '%20');

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name + (detail ? '  →  ' + detail : ''));
    console.log('  ✗ ' + name + (detail ? '  →  ' + detail : ''));
  }
}
function section(t) {
  console.log('\n' + '='.repeat(64));
  console.log(t);
  console.log('='.repeat(64));
}

/* 点「开始」后轮询按钮文案变成「重播」作为跑完的信号 */
async function runToEnd(page, runSel, maxMs) {
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < (maxMs || 12000)) {
    const txt = (await page.textContent(runSel)).trim();
    if (txt === '重播') return true;
    await page.waitForTimeout(100);
  }
  return false;
}

/* 画布的「墨水比例」：alpha > 8 的像素占比。
   空画布会返回接近 0，正常绘制的图应该在 3% 以上。 */
async function inkRatio(page, sel) {
  return page.evaluate(s => {
    const c = document.querySelector(s);
    if (!c || !c.width) return -1;
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
    return n / (d.length / 4);
  }, sel);
}

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const jsErrors = [];
  page.on('pageerror', e => jsErrors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') jsErrors.push('console: ' + m.text()); });

  await page.goto(PAGE_URL, { waitUntil: 'load' });
  await page.waitForTimeout(800);

  /* ============================================================
     一、整体加载
     ============================================================ */
  section('一、整体加载');
  check('页面标题正确',
    (await page.title()).indexOf('计算机组成原理') >= 0, await page.title());
  check('四个引擎全部就绪', await page.evaluate(() =>
    ['PipelineEngine', 'CacheEngine', 'NumberEngine', 'ArithmeticEngine']
      .every(k => window[k] && typeof window[k] === 'object')));
  check('工具与播放器就绪', await page.evaluate(() =>
    !!window.CpUtil && !!window.CpPlayer));
  check('四个页面控制器全部注册', await page.evaluate(() =>
    ['pipeline', 'cache', 'number', 'arith'].every(k => window.CpPages[k])), 
    await page.evaluate(() => Object.keys(window.CpPages).join(',')));
  check('五个主标签', await page.locator('.tab').count() === 5,
    String(await page.locator('.tab').count()));
  check('五个视图容器', await page.locator('.view').count() === 5,
    String(await page.locator('.view').count()));
  check('标签与视图一一对应', await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.tab')].map(t => t.dataset.view);
    const views = [...document.querySelectorAll('.view')].map(v => v.id.replace(/^view-/, ''));
    return tabs.sort().join() === views.sort().join();
  }));
  const inkAll = await Promise.all([
    inkRatio(page, '#plCanvas')
  ]);
  check('流水线时空图已绘制（墨水比例 > 0.03）', inkAll[0] > 0.03, String(inkAll[0]));

  /* ============================================================
     二、指令流水线
     ============================================================ */
  section('二、指令流水线');
  check('场景下拉有 5 个预设', await page.locator('#plPreset option').count() === 5,
    String(await page.locator('#plPreset option').count()));
  check('五个流水段面板都渲染了', await page.locator('#plStages .ps-cell').count() === 5,
    String(await page.locator('#plStages .ps-cell').count()));
  check('段名依次是 IF/ID/EX/MEM/WB', await page.evaluate(() =>
    [...document.querySelectorAll('#plStages .ps-head')]
      .map(e => e.textContent.replace(/[取指译码执行访存写回]/g, '')).join('|')) ===
    'IF|ID|EX|MEM|WB',
    await page.evaluate(() => [...document.querySelectorAll('#plStages .ps-head')].map(e => e.textContent).join('|')));

  /* aluChain + 转发：11 拍 / CPI 1.57 / 0 停顿 */
  check('默认 aluChain[转发] 总周期 11',
    (await page.textContent('#plStCycles')).trim() === '11',
    await page.textContent('#plStCycles'));
  check('默认 CPI 显示 1.57',
    (await page.textContent('#plStCpi')).trim() === '1.57',
    await page.textContent('#plStCpi'));
  check('默认停顿 0', (await page.textContent('#plStStall')).trim() === '0');
  check('默认执行 7 条', (await page.textContent('#plStExec')).trim() === '7 / 7',
    await page.textContent('#plStExec'));
  check('转发收益卡有两个对比条', await page.locator('#plCompare .cmp-row').count() === 2);
  check('转发收益卡写明差了 10 拍',
    (await page.textContent('#plCompare')).indexOf('差了 10 拍') >= 0,
    (await page.textContent('#plCompare')).slice(0, 120));
  check('寄存器表有 8 列（r0~r7）',
    await page.locator('#plRegs thead th').count() === 8);
  /* 初始帧（还没开跑）必须诚实地空着，不能预填最终结果——这条防的是
     「把 result 直接塞进首帧」这种看起来对、其实剥夺了演示意义的写法 */
  check('初始帧寄存器全为 0（还没写回）', await page.evaluate(() =>
    [...document.querySelectorAll('#plRegs tbody td')].every(t => t.textContent.trim() === '0')),
    await page.evaluate(() => [...document.querySelectorAll('#plRegs tbody td')].map(t => t.textContent).join(',')));
  check('初始帧内存显示「还没有被写过」',
    (await page.textContent('#plMem')).indexOf('还没有被写过') >= 0,
    (await page.textContent('#plMem')).slice(0, 40));

  /* 关掉转发 → 21 拍 */
  await page.uncheck('#plFwd');
  await page.waitForTimeout(400);
  check('关掉转发后总周期变成 21',
    (await page.textContent('#plStCycles')).trim() === '21',
    await page.textContent('#plStCycles'));
  check('关掉转发后停顿 10',
    (await page.textContent('#plStStall')).trim() === '10',
    await page.textContent('#plStStall'));
  check('关掉转发后额外开销 +10',
    (await page.textContent('#plStOver')).trim() === '+10',
    await page.textContent('#plStOver'));
  await page.check('#plFwd');
  await page.waitForTimeout(300);

  /* 切到 load-use 场景 */
  await page.selectOption('#plPreset', 'loadUse');
  await page.waitForTimeout(400);
  check('切到 loadUse 后说明文字跟着变',
    (await page.textContent('#plDesc')).indexOf('load-use') >= 0);
  check('loadUse[转发] 停 1 拍（躲不掉的那一拍）',
    (await page.textContent('#plStStall')).trim() === '1',
    await page.textContent('#plStStall'));

  /* 切到分支跳转场景，检查冲刷 */
  await page.selectOption('#plPreset', 'branchTaken');
  await page.waitForTimeout(400);
  check('branchTaken 冲刷条数显示 2',
    (await page.textContent('#plStFlush')).trim() === '2',
    await page.textContent('#plStFlush'));
  check('branchTaken 执行 5 条',
    (await page.textContent('#plStExec')).trim() === '5 / 8',
    await page.textContent('#plStExec'));

  /* 逐帧播放到结束 */
  await page.selectOption('#plPreset', 'aluChain');
  await page.waitForTimeout(300);
  await page.click('#plReset');
  await page.waitForTimeout(150);
  const plDone = await runToEnd(page, '#plRun', 12000);
  check('流水线能从界面推进到结束', plDone);
  check('跑完后进度显示完整帧数',
    /^\d+ \/ 12$/.test((await page.textContent('#plProgress')).trim()),
    await page.textContent('#plProgress'));
  check('跑完后寄存器 r3 = 30', await page.evaluate(() => {
    const tds = [...document.querySelectorAll('#plRegs tbody td')];
    return tds[3] && tds[3].textContent.trim() === '30';
  }), await page.evaluate(() => [...document.querySelectorAll('#plRegs tbody td')].map(t => t.textContent).join(',')));
  /* 跑到底后，终态必须和引擎算出来的一致：regs = [0,10,20,30,20,20,30,0] */
  check('跑完后寄存器 r1 = 10、r2 = 20', await page.evaluate(() => {
    const tds = [...document.querySelectorAll('#plRegs tbody td')].map(t => t.textContent.trim());
    return tds[1] === '10' && tds[2] === '20';
  }), await page.evaluate(() => [...document.querySelectorAll('#plRegs tbody td')].map(t => t.textContent).join(',')));
  check('跑完后寄存器全 8 个值与引擎终态一致', await page.evaluate(() =>
    [...document.querySelectorAll('#plRegs tbody td')].map(t => t.textContent.trim()).join(',') ===
    '0,10,20,30,20,20,30,0'),
    await page.evaluate(() => [...document.querySelectorAll('#plRegs tbody td')].map(t => t.textContent).join(',')));
  check('跑完后内存表显示 mem[4] = 30',
    (await page.textContent('#plMem')).indexOf('30') >= 0,
    (await page.textContent('#plMem')).slice(0, 60));
  check('跑完后周期事件日志非空',
    (await page.textContent('#plLog')).length > 10);

  /* ============================================================
     三、Cache 存储器
     ============================================================ */
  section('三、Cache 存储器');
  await page.click('.tab[data-view="cache"]');
  await page.waitForTimeout(500);

  check('场景下拉有 7 个预设', await page.locator('#caPreset option').count() === 7,
    String(await page.locator('#caPreset option').count()));
  check('替换策略下拉有 3 个选项', await page.locator('#caPolicy option').count() === 3);
  check('Cache 结构图已绘制', await inkRatio(page, '#caCanvas') > 0.03,
    String(await inkRatio(page, '#caCanvas')));
  check('地址位域拆出 3 段', await page.locator('#caBitfield .bf-seg').count() === 3);
  check('位域三段的名字是 标记/组号/块内偏移', await page.evaluate(() =>
    [...document.querySelectorAll('#caBitfield .bf-name')].map(e => e.textContent).join('|')) ===
    '标记|组号|块内偏移',
    await page.evaluate(() => [...document.querySelectorAll('#caBitfield .bf-name')].map(e => e.textContent).join('|')));
  check('3C 明细有 3 行', await page.locator('#caCC tbody tr').count() === 3);
  check('尚未开始时 3C 条显示「还没有开始访问」',
    (await page.textContent('#caCC')).indexOf('还没有开始访问') >= 0,
    (await page.textContent('#caCC')).slice(0, 60));
  check('尚未开始时结论是中性提示，不能谎报「全部命中」',
    (await page.textContent('#caVerdict')).indexOf('全部命中') < 0,
    await page.textContent('#caVerdict'));

  /* 位域在没有访问时应给出「接下来会访问什么」的预告 */
  check('初始位域给出了访问序列预告',
    (await page.textContent('#caBitfield')).indexOf('0 → 4 → 0 → 4 → 0') >= 0,
    (await page.textContent('#caBitfield')).slice(0, 100));

  /* conflict 场景：命中率 0 */
  check('conflict 场景命中率 0.0%',
    (await page.textContent('#caStRate')).trim() === '0.0%',
    await page.textContent('#caStRate'));
  check('conflict 对比条有 3 行（直接/2路/全相联）',
    await page.locator('#caCompare .cmp-row').count() === 3);
  check('conflict 对比里直接映射 0%、组相联 60%', await page.evaluate(() =>
    [...document.querySelectorAll('#caCompare .cmp-row .num')].map(e => e.textContent).join(',') === '0%,60%,60%'),
    await page.evaluate(() => [...document.querySelectorAll('#caCompare .cmp-row .num')].map(e => e.textContent).join(',')));

  /* 跑到底 → 位域与 3C 都要有内容 */
  await page.click('#caReset');
  await page.waitForTimeout(150);
  const caDone = await runToEnd(page, '#caRun', 12000);
  check('Cache 能从界面推进到结束', caDone);
  check('跑完后位串按段着色显示', await page.locator('#caBitfield .bf-bit').count() >= 6,
    String(await page.locator('#caBitfield .bf-bit').count()));
  check('跑完后 3C 条出现「冲突」段',
    (await page.textContent('#caCC')).indexOf('冲突') >= 0, (await page.textContent('#caCC')).slice(0, 80));
  check('跑完后统计显示命中 0 缺失 5', await page.evaluate(() =>
    document.getElementById('caStHits').textContent.trim() === '0' &&
    document.getElementById('caStMiss').textContent.trim() === '5'),
    await page.evaluate(() => document.getElementById('caStHits').textContent + '/' + document.getElementById('caStMiss').textContent));
  check('跑完后结论提到「冲突缺失」',
    (await page.textContent('#caVerdict')).indexOf('冲突缺失') >= 0,
    (await page.textContent('#caVerdict')).slice(0, 90));
  check('访问记录条数与访问次数一致（5 次访问 5 条）',
    await page.locator('#caLog .ev-row').count() === 5,
    String(await page.locator('#caLog .ev-row').count()));

  /* 切到 twoWay 场景：命中率 60% */
  await page.selectOption('#caPreset', 'twoWay');
  await page.waitForTimeout(400);
  check('twoWay 场景命中率 60.0%',
    (await page.textContent('#caStRate')).trim() === '60.0%',
    await page.textContent('#caStRate'));

  /* 切到容量抖动场景，检查容量缺失 */
  await page.selectOption('#caPreset', 'capacityOver');
  await page.waitForTimeout(400);
  check('capacityOver 出现容量缺失段',
    (await page.textContent('#caCC')).indexOf('容量') >= 0);

  /* 切替换策略 */
  await page.selectOption('#caPolicy', 'FIFO');
  await page.waitForTimeout(400);
  await page.selectOption('#caPreset', 'fifoVsLru');
  await page.waitForTimeout(400);
  const fifoRate = (await page.textContent('#caStRate')).trim();
  await page.selectOption('#caPolicy', 'LRU');
  await page.waitForTimeout(400);
  const lruRate = (await page.textContent('#caStRate')).trim();
  check('fifoVsLru 场景下 LRU 命中率高于 FIFO',
    parseFloat(lruRate) > parseFloat(fifoRate), fifoRate + ' vs ' + lruRate);
  check('LRU 命中率 40%、FIFO 20%', lruRate === '40.0%' && fifoRate === '20.0%',
    fifoRate + ' / ' + lruRate);
  /* 直接映射：一组只有 1 路，替换策略在这里完全不起作用。
     文案不能糊一句「按 LRU 替换」—— 那会让人以为策略参与了决策。 */
  await page.selectOption('#caPreset', 'conflict');
  await page.waitForTimeout(300);
  await page.click('#caReset');
  await page.waitForTimeout(150);
  const caConflictDone = await runToEnd(page, '#caRun', 12000);
  const caConflictLog = await page.textContent('#caLog');
  check('直接映射场景能从界面跑到底', caConflictDone);
  check('直接映射的替换说明写「只有 1 路」而不是「按 LRU 替换」',
    caConflictLog.indexOf('按 LRU 替换') < 0 && caConflictLog.indexOf('只有 1 路') >= 0,
    caConflictLog.replace(/\s+/g, ' ').slice(0, 180));

  /* ============================================================
     四、数据表示
     ============================================================ */
  section('四、数据表示');
  await page.click('.tab[data-view="number"]');
  await page.waitForTimeout(500);

  check('页内有 3 个子标签', await page.locator('.subtab').count() === 3);
  check('页内有 3 个子视图', await page.locator('.subview').count() === 3);
  check('默认显示「整数机器数」子视图',
    await page.locator('#sub-ints.active').count() === 1);
  check('概览卡有 4 格', await page.locator('#nuHead .stat').count() === 4);
  check('概览显示真值 −13',
    (await page.textContent('#nuHead')).indexOf('-13') >= 0);
  check('四码表有 5 行',
    await page.locator('#nuTable tbody tr').count() === 5);
  check('初始只揭开 1 行（真值）',
    await page.locator('#nuTable tbody tr:not(.pending)').count() === 1,
    String(await page.locator('#nuTable tbody tr:not(.pending)').count()));
  check('未揭开的行机器数显示为 ????',
    (await page.textContent('#nuTable tbody tr:nth-child(3)')).indexOf('????') >= 0,
    await page.textContent('#nuTable tbody tr:nth-child(3)'));
  check('逐行揭示的进度显示 1 / 5',
    (await page.textContent('#nuProgress')).trim() === '1 / 5',
    await page.textContent('#nuProgress'));

  /* 播到底 → 5 行全揭开，补码行正确 */
  await page.click('#nuReset');
  await page.waitForTimeout(150);
  const nuDone = await runToEnd(page, '#nuRun', 12000);
  check('整数机器数能逐行揭示到结束', nuDone);
  check('播完后 5 行全部揭开',
    await page.locator('#nuTable tbody tr:not(.pending)').count() === 5,
    String(await page.locator('#nuTable tbody tr:not(.pending)').count()));
  check('补码行显示 1111 0011 与 0xF3', await page.evaluate(() => {
    const r = [...document.querySelectorAll('#nuTable tbody tr')]
      .find(x => x.textContent.indexOf('补码') >= 0);
    return !!r && r.textContent.indexOf('1111 0011') >= 0 && r.textContent.indexOf('0xF3') >= 0;
  }), await page.evaluate(() => {
    const r = [...document.querySelectorAll('#nuTable tbody tr')].find(x => x.textContent.indexOf('补码') >= 0);
    return r ? r.textContent.replace(/\s+/g, ' ').slice(0, 80) : '(无)';
  }));
  check('移码行显示 0111 0011', await page.evaluate(() => {
    const r = [...document.querySelectorAll('#nuTable tbody tr')]
      .find(x => x.textContent.indexOf('移码') >= 0);
    return !!r && r.textContent.indexOf('0111 0011') >= 0;
  }));

  /* 反查 */
  await page.fill('#nuCodeInput', '10000000');
  await page.selectOption('#nuCodeKind', '补码');
  await page.click('#nuLookupBtn');
  await page.waitForTimeout(300);
  check('反查 10000000（补码）→ −128',
    (await page.textContent('#nuLookupResult')).indexOf('-128') >= 0,
    (await page.textContent('#nuLookupResult')).slice(0, 80));
  await page.fill('#nuCodeInput', '10000000');
  await page.selectOption('#nuCodeKind', '原码');
  await page.click('#nuLookupBtn');
  await page.waitForTimeout(300);
  check('反查 10000000（原码）→ 0（即 −0）',
    (await page.textContent('#nuLookupResult')).indexOf('真值 = 0') >= 0,
    (await page.textContent('#nuLookupResult')).slice(0, 80));

  /* ---- 子模块 ② 定点加减 ---- */
  await page.click('.subtab[data-sub="addsub"]');
  await page.waitForTimeout(400);
  check('切到定点加减子视图', await page.locator('#sub-addsub.active').count() === 1);
  check('定点加减概览有 4 格', await page.locator('#nuAsStats .stat').count() === 4);
  check('默认 100 + 100 判定为溢出', await page.evaluate(() => {
    const vs = [...document.querySelectorAll('#nuAsStats .v')].map(e => e.textContent.trim());
    return vs.indexOf('是') >= 0;
  }), await page.evaluate(() => [...document.querySelectorAll('#nuAsStats .v')].map(e => e.textContent).join('|')));
  check('机器里存成 −56', await page.evaluate(() =>
    [...document.querySelectorAll('#nuAsStats .v')].map(e => e.textContent.trim()).indexOf('-56') >= 0));
  check('单符号位竖式已渲染', (await page.textContent('#nuSum1')).indexOf('0110 0100') >= 0,
    (await page.textContent('#nuSum1')).slice(0, 80));
  /* 双符号位竖式：显示时把「扩展出来的那一位」单独空开，去掉空白后应还原成 9 位串。
     100 = 0110 0100 → 双符号位 001100100，和 = 011001000。 */
  const t2 = (await page.textContent('#nuSum2')).replace(/\s+/g, '');
  check('双符号位竖式：A 扩展成 9 位 001100100', t2.indexOf('001100100') >= 0, t2.slice(0, 100));
  check('双符号位竖式：和是 011001000', t2.indexOf('011001000') >= 0, t2.slice(0, 120));
  check('双符号位竖式有两条加数与一条和（[A]双/[B]双/[和]双）',
    (await page.textContent('#nuSum2')).indexOf('[A]双') >= 0 &&
    (await page.textContent('#nuSum2')).indexOf('[B]双') >= 0 &&
    (await page.textContent('#nuSum2')).indexOf('[和]双') >= 0);
  check('双符号位结论指出最高两位是 01',
    (await page.textContent('#nuSum2')).indexOf('最高两位 = 01') >= 0,
    (await page.textContent('#nuSum2')).slice(-90));
  check('结论卡没有再重复「溢出！溢出！」',
    (await page.textContent('#nuAsVerdict')).indexOf('溢出！溢出') < 0,
    (await page.textContent('#nuAsVerdict')).slice(0, 70));
  check('结论卡说明两种方法结论一致',
    (await page.textContent('#nuAsVerdict')).indexOf('两种判定方法结论一致') >= 0);

  /* 换成不溢出的算例 */
  await page.fill('#nuA', '50');
  await page.fill('#nuB', '60');
  await page.waitForTimeout(350);
  check('50 + 60 判定为不溢出', await page.evaluate(() =>
    [...document.querySelectorAll('#nuAsStats .v')].map(e => e.textContent.trim()).indexOf('否') >= 0),
    await page.evaluate(() => [...document.querySelectorAll('#nuAsStats .v')].map(e => e.textContent).join('|')));
  await page.fill('#nuA', '127');
  await page.fill('#nuB', '1');
  await page.waitForTimeout(350);
  check('127 + 1 判定为溢出（刚好越过上界）', await page.evaluate(() =>
    [...document.querySelectorAll('#nuAsStats .v')].map(e => e.textContent.trim()).indexOf('是') >= 0));

  /* ---- 子模块 ③ 浮点数 ---- */
  await page.click('.subtab[data-sub="float"]');
  await page.waitForTimeout(400);
  check('切到浮点子视图', await page.locator('#sub-float.active').count() === 1);
  check('位域拆出 3 段（符号/阶码/尾数）',
    await page.locator('#nuFpField .bf-seg').count() === 3);
  check('位域段名是 符号位/阶码/尾数',
    (await page.evaluate(() =>
      [...document.querySelectorAll('#nuFpField .bf-name')].map(e => e.textContent).join('|')))
      .indexOf('符号位|阶码') === 0,
    await page.evaluate(() => [...document.querySelectorAll('#nuFpField .bf-name')].map(e => e.textContent).join('|')));
  check('0.1 单精度编码 0x3DCCCCCD',
    (await page.textContent('.fp-hex')).trim() === '0x3DCCCCCD',
    await page.textContent('.fp-hex'));
  check('编码明细有 9 行', await page.locator('#nuFpInfo tbody tr').count() === 9,
    String(await page.locator('#nuFpInfo tbody tr').count()));
  check('明细里有「反解回读」与「误差」两行',
    (await page.textContent('#nuFpInfo')).indexOf('反解回读') >= 0 &&
    (await page.textContent('#nuFpInfo')).indexOf('误差') >= 0);
  check('结论不重复「规格化数。规格化数：」',
    (await page.textContent('#nuFpVerdict')).indexOf('规格化数。规格化数') < 0,
    (await page.textContent('#nuFpVerdict')).slice(0, 70));
  /* 这一条守的是一个真出现过的拼写错：把未规格化的小数位直接接在「1.」后面，
     0.1 会显示成 1.000110011…，而正确形式是 1.100110011… × 2^−4 */
  check('0.1 的数值形式是 1.1001100110011… × 2^−4（不是 1.000110011…）',
    (await page.textContent('#nuFpInfo')).indexOf('1.1001100110011') >= 0 &&
    (await page.textContent('#nuFpInfo')).indexOf('1.000110011') < 0,
    (await page.textContent('#nuFpInfo')).slice(0, 160));
  check('特殊值表有 9 项', await page.locator('#nuFpSpecial tbody tr').count() === 9,
    String(await page.locator('#nuFpSpecial tbody tr').count()));
  check('特殊值表里 NaN 的编码是 0x7FC00000',
    (await page.textContent('#nuFpSpecial')).indexOf('0x7FC00000') >= 0);
  check('反解 0x3F800000 得到 1',
    (await page.textContent('#nuFpDecodeResult')).indexOf('1') >= 0 &&
    (await page.textContent('#nuFpDecodeResult')).indexOf('规格化数') >= 0,
    (await page.textContent('#nuFpDecodeResult')).slice(0, 70));

  /* 点特殊值表一行 → 自动反解 */
  await page.click('#nuFpSpecial tbody tr:nth-child(8)');
  await page.waitForTimeout(300);
  check('点特殊值表的 −∞ 行会自动填进反解框并出结果',
    (await page.inputValue('#nuFpDecode')).indexOf('0xFF800000') >= 0 &&
    (await page.textContent('#nuFpDecodeResult')).indexOf('-∞') >= 0,
    await page.inputValue('#nuFpDecode') + ' / ' + (await page.textContent('#nuFpDecodeResult')).slice(0, 50));

  /* 换输入值 */
  await page.fill('#nuFpValue', '-2.5');
  await page.waitForTimeout(350);
  check('−2.5 单精度编码 0xC0200000',
    (await page.textContent('.fp-hex')).trim() === '0xC0200000',
    await page.textContent('.fp-hex'));
  await page.selectOption('#nuFpFormat', 'double');
  await page.waitForTimeout(350);
  check('切到双精度后 1/3 编码 0x3FD5555555555555',
    await page.evaluate(async () => {
      const el = document.getElementById('nuFpValue');
      el.value = '0.3333333333333333';
      el.dispatchEvent(new Event('input'));
      return true;
    }) && await page.evaluate(() =>
      document.querySelector('.fp-hex').textContent.trim() === '0x3FD5555555555555'),
    await page.textContent('.fp-hex'));
  check('双精度尾数段是 52 位',
    (await page.textContent('#nuFpField')).indexOf('52 位') >= 0);
  await page.selectOption('#nuFpFormat', 'single');
  await page.waitForTimeout(300);

  /* 快捷按钮 */
  await page.click('[data-fp="1"]');
  await page.waitForTimeout(300);
  check('快捷按钮「1」把编码变成 0x3F800000',
    (await page.textContent('.fp-hex')).trim() === '0x3F800000',
    await page.textContent('.fp-hex'));

  /* 非规格化数：拼法必须换成「0.尾数 × 2^−126」，不能套用规格化数那一套 */
  await page.fill('#nuFpValue', '1e-40');
  await page.waitForTimeout(400);
  check('1e−40 被判成非规格化数',
    (await page.textContent('#nuFpInfo')).indexOf('非规格化数') >= 0,
    (await page.textContent('#nuFpInfo')).slice(0, 90));
  check('非规格化数的数值形式以 0. 开头、幂次是 2^−126',
    (await page.textContent('#nuFpInfo')).indexOf('0.0') >= 0 &&
    (await page.textContent('#nuFpInfo')).indexOf('2^-126') >= 0,
    (await page.textContent('#nuFpInfo')).slice(0, 200));
  check('非规格化数的结论不再套用「阶码字段 = e + 127」',
    (await page.textContent('#nuFpVerdict')).indexOf('阶码字段全 0') >= 0,
    (await page.textContent('#nuFpVerdict')).slice(0, 90));
  await page.click('[data-fp="1"]');
  await page.waitForTimeout(300);

  /* ============================================================
     五、定点乘除法
     ============================================================ */
  section('五、定点乘除法');
  await page.click('.tab[data-view="arith"]');
  await page.waitForTimeout(500);

  check('算例下拉有 7 个', await page.locator('#arPreset option').count() === 7,
    String(await page.locator('#arPreset option').count()));
  check('位串演化图已绘制', await inkRatio(page, '#arCanvas') > 0.03,
    String(await inkRatio(page, '#arCanvas')));
  check('结果卡有 4 格', await page.locator('#arResult .stat').count() === 4);
  check('原码乘法结果 = 0.55859375',
    (await page.textContent('#arResult')).indexOf('0.55859375') >= 0,
    await page.textContent('#arResult'));
  check('原码乘法绝对值显示 10001111',
    (await page.textContent('#arResult')).indexOf('10001111') >= 0);

  /* 表格列数一致性（这一条抓过真 bug：thead 与 tbody 列数不匹配） */
  const colInfo = await page.evaluate(() => {
    const h = document.querySelectorAll('#arTable thead th').length;
    const rs = [...document.querySelectorAll('#arTable tbody tr')].map(r => r.children.length);
    return { head: h, rows: [...new Set(rs)], n: rs.length };
  });
  check('原码乘法表：表头 5 列', colInfo.head === 5, JSON.stringify(colInfo));
  check('原码乘法表：所有数据行也是 5 列',
    colInfo.rows.length === 1 && colInfo.rows[0] === 5, JSON.stringify(colInfo));
  check('原码乘法表有 10 行（初始 + 4 轮 × 2 + 结果）', colInfo.n === 10, String(colInfo.n));

  /* 轮次标签：这一条守的是「界面自己数 steps 长度推轮次」导致的错位
     （加法和移位在同一轮里长度相同，移位会被标成上一轮） */
  const rl = await page.evaluate(() =>
    [...document.querySelectorAll('#arTable tbody tr td.step')].map(e => e.textContent.trim()));
  check('原码乘法表的轮次标签成对：轮 k·加 后跟同一轮的 轮 k·移位',
    rl.length === 10 && rl[0] === '初始' &&
    rl[1] === '轮 1 · 加' && rl[2] === '轮 1 · 移位' &&
    rl[3] === '轮 2 · 加' && rl[4] === '轮 2 · 移位' &&
    rl[7] === '轮 4 · 加' && rl[8] === '轮 4 · 移位' && rl[9] === '结果',
    rl.join(' | '));

  /* 部分积的定标：P 是「两位符号位 + n 位小数」（代码注释和文档都写 00.xxxx），
     所以值 = int(P) / 2^n。以前按位宽 2^(n+2) 算，第一轮「加被乘数」会显示成
     0.2031 —— 可它明明就是被乘数本身 0.8125（13/16），一眼就能看出定标错了。 */
  const pv = await page.evaluate(() =>
    [...document.querySelectorAll('#arTable tbody tr')].map(r => ({
      step: r.children[0].textContent.trim(),
      p: r.children[2].textContent.trim(),
      v: r.children[4].textContent.trim(),
    })));
  check('原码乘法：第 1 轮「加被乘数」后部分积的值 = 被乘数真值 0.8125（13/16）',
    pv[1] && pv[1].step === '轮 1 · 加' && pv[1].p === '001101' && pv[1].v === '0.8125',
    JSON.stringify(pv[1]));
  check('原码乘法：部分积初值 0.0000、末轮移位后 0.5000（按 2^n 定标读 00.1000）',
    pv[0] && pv[0].v === '0.0000' && pv[9] && pv[9].v === '0.5000',
    (pv[0] && pv[0].v) + ' → ' + (pv[9] && pv[9].v));

  /* 数值表会自动把当前行滚进视野，容器一滚表头就被顶出去了（截图里那个位置
     会变成一片空白）。thead 吸顶之后，滚到哪一屏表头都必须还在容器可视区里。 */
  const sticky = await page.evaluate(() => {
    const wrap = document.querySelector('#arTable');
    wrap.scrollTop = wrap.scrollHeight;
    const wr = wrap.getBoundingClientRect();
    const th = wrap.querySelector('thead th');
    const tr = th.getBoundingClientRect();
    return {
      maxScroll: Math.round(wrap.scrollHeight - wrap.clientHeight),
      scrollTop: Math.round(wrap.scrollTop),
      gapTop: Math.round(tr.top - wr.top),
      thH: Math.round(tr.height),
      position: getComputedStyle(th).position,
    };
  });
  check('数值表滚到底后表头仍然吸顶可见（thead 用 sticky 固定）',
    sticky.maxScroll > 0 && sticky.position === 'sticky' &&
    Math.abs(sticky.gapTop) <= 1 && sticky.thH > 10,
    JSON.stringify(sticky));

  /* Booth：表头 7 列 */
  await page.selectOption('#arPreset', 'boothPos');
  await page.waitForTimeout(400);
  const colB = await page.evaluate(() => ({
    head: document.querySelectorAll('#arTable thead th').length,
    rows: [...new Set([...document.querySelectorAll('#arTable tbody tr')].map(r => r.children.length))]
  }));
  check('Booth 表：表头 7 列', colB.head === 7, JSON.stringify(colB));
  check('Booth 表：数据行也是 7 列', colB.rows.length === 1 && colB.rows[0] === 7, JSON.stringify(colB));
  check('Booth +3×+5 结果显示 15',
    (await page.textContent('#arResult')).indexOf('15') >= 0);
  check('Booth 位串演化图列出了 A（5 位）与 Q（4 位）',
    (await page.textContent('#arVerdict')).indexOf('00001111') >= 0);

  await page.selectOption('#arPreset', 'boothBothNeg');
  await page.waitForTimeout(400);
  check('Booth −3×−5 结果也是 15（负负得正）',
    (await page.textContent('#arResult')).indexOf('15') >= 0);

  /* 除法：表头 5 列，能跑到底 */
  await page.selectOption('#arPreset', 'divRemainder');
  await page.waitForTimeout(400);
  const colD = await page.evaluate(() => ({
    head: document.querySelectorAll('#arTable thead th').length,
    rows: [...new Set([...document.querySelectorAll('#arTable tbody tr')].map(r => r.children.length))]
  }));
  check('除法表：表头 5 列', colD.head === 5, JSON.stringify(colD));
  check('除法表：数据行也是 5 列', colD.rows.length === 1 && colD.rows[0] === 5, JSON.stringify(colD));
  check('有余数除法结果里出现 7/256 相关的余数说明',
    (await page.textContent('#arResult')).indexOf('7') >= 0,
    (await page.textContent('#arResult')));
  check('有余数除法结论给出恒等式校验',
    (await page.textContent('#arVerdict')).indexOf('商 × 除数 + 余数') >= 0);

  await page.click('#arReset');
  await page.waitForTimeout(150);
  const arDone = await runToEnd(page, '#arRun', 12000);
  check('定点乘除能从界面推进到结束', arDone);
  check('跑完后「本轮」提示有内容',
    (await page.textContent('#arAction')).length > 2,
    await page.textContent('#arAction'));

  /* 全部算法都能切换且不报错 */
  const presets = await page.evaluate(() => [...document.querySelectorAll('#arPreset option')].map(o => o.value));
  for (const p of presets) {
    await page.selectOption('#arPreset', p);
    await page.waitForTimeout(220);
  }
  check('7 个算法算例逐个切换均无异常',
    (await page.textContent('#arResult')).length > 0);

  /* ============================================================
     六、说明页与收尾
     ============================================================ */
  section('六、说明页与收尾');
  await page.click('.tab[data-view="doc"]');
  await page.waitForTimeout(400);
  const doc = await page.textContent('#view-doc');
  check('说明页包含四个主题的小节', ['指令流水线', 'Cache 存储器', '数据表示', '定点乘除法']
    .every(t => doc.indexOf(t) >= 0));
  check('说明页解释了 3C 缺失分类', doc.indexOf('影子缓存') >= 0);
  check('说明页解释了为什么 0.1 存不准', doc.indexOf('0.1') >= 0 && doc.indexOf('无限循环') >= 0);
  check('说明页给出了余数定标 2^(−2n) 的推导', doc.indexOf('2^(2n)') >= 0 || doc.indexOf('2^(−2n)') >= 0);
  check('说明页提到 A 用 n+1 位的原因', doc.indexOf('Booth') >= 0);

  /* 回到每一页各重绘一次，确保 resize 逻辑不会崩 */
  for (const v of ['pipeline', 'cache', 'number', 'arith']) {
    await page.click('.tab[data-view="' + v + '"]');
    await page.waitForTimeout(200);
  }
  await page.setViewportSize({ width: 900, height: 900 });
  await page.waitForTimeout(500);
  check('窄屏下切换视图不报错', jsErrors.length === 0, jsErrors.join('; '));

  section('JS 错误汇总');
  check('全程没有未捕获的 JS 错误', jsErrors.length === 0,
    jsErrors.slice(0, 5).join(' | '));

  await browser.close();

  console.log('\n' + '='.repeat(64));
  console.log('测试汇总');
  console.log('='.repeat(64));
  console.log('  通过：' + pass);
  console.log('  失败：' + fail);
  if (fail) {
    console.log('\n失败明细：');
    failures.forEach(f => console.log('  - ' + f));
    process.exit(1);
  } else {
    console.log('\n  全部测试通过 ✓');
  }
})();

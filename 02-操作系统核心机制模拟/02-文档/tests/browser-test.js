/**
 * 操作系统核心机制模拟 —— 浏览器端集成测试
 * ============================================================
 * 用 playwright-core 驱动系统 Edge 无头运行真实页面，验证：
 *   · 页面加载无 JS 错误
 *   · 三个模块的标签切换
 *   · 调度：算法能真正推进到结束、甘特图真的画出了像素、指标被更新
 *   · 内存：分配/释放/紧凑真的改变了分区；页面置换真的跑完并统计出缺页
 *   · 死锁：安全序列真的排满、资源请求被正确裁决
 * 重点防的是「UI 卡在第一步」这类光看代码发现不了的 bug。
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
  else { fail++; failures.push(name + (detail ? '  →  ' + detail : '')); console.log('  ✗ ' + name + (detail ? '  →  ' + detail : '')); }
}
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });

  const jsErrors = [];
  const consoleErrors = [];
  page.on('pageerror', e => jsErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto(PAGE_URL, { waitUntil: 'load' });
  await page.waitForTimeout(700);

  /* ============================================================
     一、页面加载
     ============================================================ */
  section('一、页面加载');
  check('页面标题正确', (await page.title()) === '操作系统核心机制模拟');
  check('算法引擎全部加载',
    await page.evaluate(() => !!(window.ScheduleAlgorithms && window.MemoryAlgorithms && window.DeadlockAlgorithms)));
  check('调度算法注册表有 7 个算法',
    await page.evaluate(() => window.ScheduleAlgorithms.registry.length === 7),
    String(await page.evaluate(() => window.ScheduleAlgorithms.registry.length)));
  check('置换算法注册表有 4 个算法',
    await page.evaluate(() => window.MemoryAlgorithms.replaceRegistry.length === 4));
  check('四个标签按钮都在', (await page.$$('.tab')).length === 4);
  check('无 JS 运行时错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     二、CPU 调度
     ============================================================ */
  section('二、CPU 调度模块');
  await page.click('.tab[data-view="schedule"]');
  await page.waitForTimeout(250);

  check('进程表默认 4 行', (await page.$$('#procBody tr')).length === 4);
  check('算法下拉有 7 项', (await page.$$('#algoSelect option')).length === 7);

  /* 加速播放 */
  await page.fill('#speedRange', '96');
  await page.dispatchEvent('#speedRange', 'input');

  /* 逐个算法跑一轮，确认都能推进到结束 */
  const algos = ['fcfs', 'sjf', 'srtf', 'rr', 'prio-np', 'prio-p', 'mfq'];
  for (const id of algos) {
    await page.selectOption('#algoSelect', id);
    await page.waitForTimeout(120);
    await page.click('#btnReset');
    await page.waitForTimeout(80);
    await page.click('#btnRun');
    await page.waitForTimeout(2200);

    const hint = await page.textContent('#ganttHint');
    const avgWT = await page.textContent('#statAvgWT');
    check(`${id} 能推进到调度完成`, /调度完成/.test(hint), hint);
    check(`${id} 计算出了平均等待时间`, avgWT !== '—' && avgWT !== '', 'avgWT=' + avgWT);
  }

  /* 甘特图真的画了像素 */
  const ganttPainted = await page.evaluate(() => {
    const cv = document.getElementById('ganttCanvas');
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, Math.min(cv.height, 300)).data;
    let colored = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0 && !(d[i] > 240 && d[i + 1] > 240 && d[i + 2] > 240)) colored++;
    }
    return colored;
  });
  check('甘特图 Canvas 实际绘制了内容（非空白）', ganttPainted > 3000, '着色像素 ' + ganttPainted);

  /* 指标表被填充 */
  const metricRows = await page.$$('#metricBody tr');
  check('各进程明细表已填充 4 行', metricRows.length === 4);

  /* 算法对比已生成 */
  const cmpCount = await page.$$('#compareBox .cmp-row');
  check('算法对比生成了 7 条记录', cmpCount.length === 7, '实际 ' + cmpCount.length);

  /* 经典算例的数值校验（FCFS 平均等待应为 4.75） */
  await page.selectOption('#algoSelect', 'fcfs');
  await page.waitForTimeout(120);
  await page.click('#btnReset');
  await page.click('#btnRun');
  await page.waitForTimeout(2200);
  const fcfsWT = await page.textContent('#statAvgWT');
  check('FCFS 在教材算例上平均等待 = 4.75', Math.abs(Number(fcfsWT) - 4.75) < 1e-6, '实际 ' + fcfsWT);

  /* 单步按钮 */
  await page.click('#btnReset');
  await page.waitForTimeout(100);
  await page.click('#btnStep');
  await page.waitForTimeout(150);
  const stepHint = await page.textContent('#ganttHint');
  check('单步按钮能推进（不直接跑完）', /时刻/.test(stepHint), stepHint);

  check('调度模块无 JS 错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     三、内存管理 —— 动态分区
     ============================================================ */
  section('三、内存管理 · 动态分区');
  await page.click('.tab[data-view="memory"]');
  await page.waitForTimeout(250);

  const initBlocks = (await page.$$('#memBar .mem-block')).length;
  check('初始内存为 1 个整块', initBlocks === 1, '实际 ' + initBlocks);

  /* 连续分配三个作业 */
  async function alloc(pid, size) {
    await page.fill('#opPid', pid);
    await page.fill('#opSize', String(size));
    await page.click('#btnAlloc');
    await page.waitForTimeout(180);
  }
  await alloc('A', 130);
  await alloc('B', 60);
  await alloc('C', 100);

  const afterAlloc = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#memBar .mem-block')).map(e => e.title));
  check('连续分配后内存块数增加', afterAlloc.length >= 4, '块数 ' + afterAlloc.length);
  check('产生了空闲分区', afterAlloc.some(t => /空闲/.test(t)), JSON.stringify(afterAlloc));

  const freeBefore = await page.textContent('#partStatFree');
  check('空闲总量统计已更新', /\d/.test(freeBefore), freeBefore);

  /* 释放 B */
  await page.fill('#opPid', 'B');
  await page.click('#btnFree');
  await page.waitForTimeout(200);
  const freeAfter = await page.textContent('#partStatFree');
  check('释放后空闲总量增加',
    parseInt(freeAfter) > parseInt(freeBefore), freeBefore + ' → ' + freeAfter);

  /* 紧凑 */
  await page.click('#btnCompact');
  await page.waitForTimeout(250);
  const fragAfter = await page.textContent('#partStatFrag');
  check('紧凑后外部碎片率归零', parseFloat(fragAfter) === 0, '碎片率 ' + fragAfter);

  /* 分配失败要给出原因 */
  await alloc('HUGE', 99999);
  const noteText = await page.textContent('#partNote');
  check('超大作业分配失败并给出原因', /分配失败|容纳/.test(noteText), noteText);

  /* 换算法后仍可用 */
  await page.selectOption('#partAlgoSelect', 'bf');
  await page.waitForTimeout(150);
  await alloc('D', 80);
  const dExists = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#memBar .mem-block')).some(e => /D/.test(e.title)));
  check('切换到最佳适应后仍能正常分配', dExists);

  /* ============================================================
     四、内存管理 —— 页面置换
     ============================================================ */
  section('四、内存管理 · 页面置换');
  await page.selectOption('#memMode', 'paging');
  await page.waitForTimeout(250);

  check('物理块默认 3 个', (await page.$$('#frameGrid .pblock')).length === 3);
  check('参考串渲染出 12 个格子', (await page.$$('#refString .ref-cell')).length === 12);

  await page.fill('#replSpeedRange', '96');
  await page.dispatchEvent('#replSpeedRange', 'input');

  /* FIFO 3 块应缺页 9 次 */
  await page.selectOption('#replAlgoSelect', 'fifo');
  await page.waitForTimeout(200);
  await page.click('#btnReplRun');
  await page.waitForTimeout(2500);
  const fifoFaults = await page.textContent('#statFaults');
  check('FIFO 3 块缺页 = 9 / 12', fifoFaults.trim() === '9 / 12', '实际 ' + fifoFaults);

  /* 改成 4 块，验证 Belady 异常在界面上同样复现 */
  await page.fill('#frameRange', '4');
  await page.dispatchEvent('#frameRange', 'input');
  await page.waitForTimeout(250);
  await page.click('#btnReplRun');
  await page.waitForTimeout(2500);
  const fifoFaults4 = await page.textContent('#statFaults');
  check('★ 界面上复现 Belady 异常：FIFO 4 块缺页 10 > 3 块缺页 9',
    fifoFaults4.trim() === '10 / 12', '实际 ' + fifoFaults4);

  /* LRU */
  await page.fill('#frameRange', '3');
  await page.dispatchEvent('#frameRange', 'input');
  await page.waitForTimeout(200);
  await page.selectOption('#replAlgoSelect', 'lru');
  await page.waitForTimeout(200);
  await page.click('#btnReplRun');
  await page.waitForTimeout(2500);
  const lruFaults = await page.textContent('#statFaults');
  check('LRU 3 块缺页 = 10 / 12', lruFaults.trim() === '10 / 12', '实际 ' + lruFaults);

  /* OPT 应最少 */
  await page.selectOption('#replAlgoSelect', 'opt');
  await page.waitForTimeout(200);
  await page.click('#btnReplRun');
  await page.waitForTimeout(2500);
  const optFaults = await page.textContent('#statFaults');
  check('OPT 3 块缺页 = 7 / 12（最优）', optFaults.trim() === '7 / 12', '实际 ' + optFaults);

  /* Clock */
  await page.selectOption('#replAlgoSelect', 'clock');
  await page.waitForTimeout(200);
  await page.click('#btnReplRun');
  await page.waitForTimeout(2500);
  const clockFaults = await page.textContent('#statFaults');
  check('Clock 算法能跑完并给出缺页数', /\d+ \/ 12/.test(clockFaults), clockFaults);

  /* 对比图 */
  const cmpRows = await page.$$('#replCompare .cmp-row');
  check('置换算法对比生成 4 条记录', cmpRows.length === 4, '实际 ' + cmpRows.length);

  check('内存模块无 JS 错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     五、死锁
     ============================================================ */
  section('五、死锁模块');
  await page.click('.tab[data-view="deadlock"]');
  await page.waitForTimeout(250);

  check('资源矩阵渲染 5 个进程', (await page.$$('#dlMatrixBody tr')).length === 5);
  check('Available 显示 3 类资源', (await page.$$('#availDisplay .chip')).length === 3);

  await page.fill('#dlSpeedRange', '96');
  await page.dispatchEvent('#dlSpeedRange', 'input');

  await page.click('#btnDlRun');
  await page.waitForTimeout(3500);

  const seqNodes = await page.$$('#safeSeqBox .seq-node');
  check('安全状态：推导出完整安全序列（5 个进程）', seqNodes.length === 5, '实际 ' + seqNodes.length);
  const verdict = await page.textContent('#dlVerdictBox');
  check('给出「安全状态」结论', /安全状态/.test(verdict), verdict.slice(0, 60));

  /* 切到不安全状态 */
  await page.click('#btnPresetUnsafe');
  await page.waitForTimeout(200);
  await page.click('#btnDlRun');
  await page.waitForTimeout(3500);
  const seqNodes2 = await page.$$('#safeSeqBox .seq-node');
  check('不安全状态：无法排满安全序列', seqNodes2.length < 5, '实际 ' + seqNodes2.length);
  const verdict2 = await page.textContent('#dlVerdictBox');
  check('给出「不安全状态」结论', /不安全状态/.test(verdict2), verdict2.slice(0, 60));

  /* 资源请求：合法请求应被满足 */
  await page.click('#btnPresetSafe');
  await page.waitForTimeout(250);
  await page.selectOption('#reqProc', '0');
  await page.fill('#reqVec', '0,1,0');
  await page.click('#btnRequest');
  await page.waitForTimeout(300);
  const reqVerdict = await page.textContent('#dlVerdictBox');
  check('合法资源请求被满足', /请求被满足/.test(reqVerdict), reqVerdict.slice(0, 70));

  /* 越界请求应被拒 */
  await page.fill('#reqVec', '9,9,9');
  await page.click('#btnRequest');
  await page.waitForTimeout(300);
  const reqVerdict2 = await page.textContent('#dlVerdictBox');
  check('超限请求被拒绝并说明原因',
    /请求被拒绝/.test(reqVerdict2), reqVerdict2.slice(0, 70));

  /* 资源分配图 */
  await page.click('#btnGraphPreset');
  await page.waitForTimeout(400);
  const graphPainted = await page.evaluate(() => {
    const cv = document.getElementById('dlGraphCanvas');
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let colored = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0) colored++;
    }
    return colored;
  });
  check('资源分配图 Canvas 已绘制', graphPainted > 2000, '着色像素 ' + graphPainted);

  const graphHint = await page.textContent('#dlGraphHint');
  check('死锁示例图被判定存在环路', /环路/.test(graphHint), graphHint);

  const graphVerdict = await page.textContent('#dlVerdictBox');
  check('给出死锁结论与环路路径', /环路|死锁/.test(graphVerdict), graphVerdict.slice(0, 70));

  /* 清空后无环 */
  await page.click('#btnGraphClear');
  await page.waitForTimeout(300);
  const cleared = await page.evaluate(() => {
    const cv = document.getElementById('dlGraphCanvas');
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let colored = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) colored++;
    return colored;
  });
  check('清空后画布被擦除', cleared < 500, '残余像素 ' + cleared);

  check('死锁模块无 JS 错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     六、说明页
     ============================================================ */
  section('六、说明页');
  await page.click('.tab[data-view="doc"]');
  await page.waitForTimeout(200);
  const docText = await page.textContent('#view-doc');
  check('说明页包含设计原理介绍', /generator/.test(docText));
  check('说明页覆盖三大模块',
    /CPU 调度/.test(docText) && /内存管理/.test(docText) && /死锁/.test(docText));
  check('说明页解释了 Belady 异常', /Belady/.test(docText));

  /* ============================================================
     汇总
     ============================================================ */
  section('浏览器端测试汇总');
  check('全程无未捕获的 JS 异常', jsErrors.length === 0, jsErrors.join(' | '));
  check('全程无 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

  await browser.close();

  console.log('\n' + '='.repeat(60));
  console.log('  通过：' + pass);
  console.log('  失败：' + fail);
  if (fail) {
    console.log('\n失败明细：');
    failures.forEach(f => console.log('  - ' + f));
    process.exit(1);
  } else {
    console.log('\n  全部浏览器端测试通过 ✓');
  }
})().catch(e => {
  console.error('测试执行异常：', e);
  process.exit(1);
});

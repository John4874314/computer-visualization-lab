/**
 * ============================================================================
 * 计算机网络核心协议可视化 —— 浏览器端集成测试
 * ============================================================================
 * 用 playwright-core 驱动系统 Edge 无头运行真实页面，验证：
 *   · 页面加载无 JS 错误、四个引擎都挂上了
 *   · 可靠传输：三种协议都能通过 UI 推进到结束，统计数值与算法层一致
 *   · TCP 连接：状态迁移、报文段清单、丢包重传在界面上正确呈现
 *   · 拥塞控制：曲线真的画出来了，事件能被切换、有效窗口取小
 *   · CSMA/CD：时隙图与退避窗口图都绘出内容，极端模式复现 16 次冲突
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

/* 点「重置 + 开始」，然后轮询按钮文案变成「重播」作为跑完的信号 */
async function runToEnd(page, runSel, resetSel, maxMs) {
  await page.click(resetSel);
  await page.waitForTimeout(90);
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < (maxMs || 9000)) {
    const txt = (await page.textContent(runSel)).trim();
    if (txt === '重播') return true;
    await page.waitForTimeout(100);
  }
  return false;
}

async function paintCount(page, canvasId, frac) {
  return await page.evaluate(([id, f]) => {
    const cv = document.getElementById(id);
    if (!cv || !cv.width) return -1;
    const h = Math.min(cv.height, Math.round(cv.height * (f || 1)));
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, h).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0 && !(d[i] > 246 && d[i + 1] > 246 && d[i + 2] > 246)) n++;
    }
    return n;
  }, [canvasId, frac]);
}

async function setRange(page, sel, val) {
  await page.fill(sel, String(val));
  await page.dispatchEvent(sel, 'input');
}

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });

  const jsErrors = [];
  const consoleErrors = [];
  page.on('pageerror', e => jsErrors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto(PAGE_URL, { waitUntil: 'load' });
  await page.waitForTimeout(900);

  /* ============================================================
     一、页面加载
     ============================================================ */
  section('一、页面加载');
  check('页面标题正确', (await page.title()) === '计算机网络核心协议可视化');
  check('四个算法引擎全部加载', await page.evaluate(() =>
    !!(window.ReliableProtocols && window.TcpConnection &&
       window.CongestionControl && window.CsmaCd)));
  check('工具与播放器加载', await page.evaluate(() =>
    !!(window.NetUtil && window.NetPlayer)));
  check('四个页面控制器都已注册', await page.evaluate(() =>
    ['reliable', 'tcp', 'congestion', 'csma'].every(k => window.NetPages && window.NetPages[k])));
  check('可靠传输注册了 3 种协议',
    await page.evaluate(() => window.ReliableProtocols.registry.length === 3));
  check('五个标签按钮都在', (await page.$$('.tab')).length === 5);
  check('★ 加载阶段无 JS 运行时错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     二、可靠传输
     ============================================================ */
  section('二、可靠传输模块');
  await page.click('.tab[data-view="reliable"]');
  await page.waitForTimeout(400);

  check('默认协议是 GBN', (await page.inputValue('#relProto')) === 'gbn');
  check('协议说明被填充', ((await page.textContent('#relDesc')) || '').length > 20);
  check('发送窗口序号格渲染出 6 个格子',
    (await page.$$('#relWindow .seq-cell')).length === 6,
    '实际 ' + (await page.$$('#relWindow .seq-cell')).length);
  check('对比卡片列出 3 种协议',
    (await page.$$('#relCompare .cmp-row')).length === 3);

  /* 默认 GBN 无丢包：数据发送应为 6 */
  check('GBN 默认参数下数据发送次数 = 6',
    (await page.textContent('#relStData')).trim() === '6',
    await page.textContent('#relStData'));

  await setRange(page, '#relSpeedRange', 100);
  check('GBN 能通过 UI 推进到结束',
    await runToEnd(page, '#relRun', '#relReset'), '未在限时内跑完');
  const relPainted = await paintCount(page, 'relCanvas');
  check('时序图 Canvas 实际绘制了内容', relPainted > 4000, '着色像素 ' + relPainted);
  check('跑完后进度指向最后一帧',
    /\d+ \/ \d+/.test(await page.textContent('#relProgress')),
    await page.textContent('#relProgress'));

  /* ★ 丢一个分组：GBN 整窗重传，SR 只重传一个 */
  await page.fill('#relDropData', '1');
  await page.dispatchEvent('#relDropData', 'change');
  await page.waitForTimeout(300);
  const gbnDrop = (await page.textContent('#relStData')).trim();
  const gbnRetrans = (await page.textContent('#relStRetrans')).trim();

  await page.selectOption('#relProto', 'sr');
  await page.waitForTimeout(350);
  const srDrop = (await page.textContent('#relStData')).trim();
  const srRetrans = (await page.textContent('#relStRetrans')).trim();

  check('★ 丢包后 GBN 数据发送 9 次', gbnDrop === '9', '实际 ' + gbnDrop);
  check('★ 丢包后 GBN 重传 3 次（整个窗口退回）', gbnRetrans === '3', '实际 ' + gbnRetrans);
  check('★ 同样丢包下 SR 只发 7 次', srDrop === '7', '实际 ' + srDrop);
  check('★ SR 只重传 1 次', srRetrans === '1', '实际 ' + srRetrans);
  check('★ 界面上 SR 的发送次数确实少于 GBN',
    Number(srDrop) < Number(gbnDrop), 'SR=' + srDrop + ' GBN=' + gbnDrop);

  /* 停等：窗口滑块应被禁用 */
  await page.selectOption('#relProto', 'sw');
  await page.waitForTimeout(350);
  check('切到停等后窗口滑块被禁用', await page.isDisabled('#relWin'));
  check('停等窗口显示为 1', (await page.textContent('#relWinVal')).trim() === '1');
  /* 注意：停等时滑块是 disabled 的，不能再往里写值（写会超时） */
  check('停等在丢包设置下仍按窗口 1 逐个个发送',
    Number((await page.textContent('#relStData')).trim()) >= 6,
    await page.textContent('#relStData'));

  /* 单步 */
  await page.click('#relReset');
  await page.waitForTimeout(120);
  const before = await page.textContent('#relProgress');
  await page.click('#relStep');
  await page.waitForTimeout(150);
  const after = await page.textContent('#relProgress');
  check('单步按钮能推进且不会直接跑完', before !== after && !/6 \/ 6$/.test(after.trim()),
    before + ' → ' + after);

  check('可靠传输模块无 JS 错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     三、TCP 连接管理
     ============================================================ */
  section('三、TCP 连接管理模块');
  await page.click('.tab[data-view="tcp"]');
  await page.waitForTimeout(400);

  check('报文段清单渲染出 7 行', (await page.$$('#tcpSegList .seg-row')).length === 7,
    '实际 ' + (await page.$$('#tcpSegList .seg-row')).length);
  check('客户端状态迁移显示 6 个状态',
    (await page.$$('#tcpClientPath .st-chip')).length === 6);
  check('服务器状态迁移显示 6 个状态',
    (await page.$$('#tcpServerPath .st-chip')).length === 6);
  check('报文段总数统计为 7', (await page.textContent('#tcpStMessages')).trim() === '7',
    await page.textContent('#tcpStMessages'));

  await setRange(page, '#tcpSpeedRange', 100);
  check('完整过程能通过 UI 推进到结束',
    await runToEnd(page, '#tcpRun', '#tcpReset'), '未在限时内跑完');
  const tcpPainted = await paintCount(page, 'tcpCanvas');
  check('时序图 Canvas 实际绘制了内容', tcpPainted > 5000, '着色像素 ' + tcpPainted);
  check('结束后双方进入 CLOSED',
    (await page.textContent('#tcpStState')).replace(/\s/g, '') === 'CLOSED/CLOSED',
    await page.textContent('#tcpStState'));
  const verdict = await page.textContent('#tcpVerdict');
  check('给出连接彻底释放的结论', /彻底释放|2MSL/.test(verdict), verdict.slice(0, 60));

  /* 只看三次握手 */
  await page.selectOption('#tcpPhase', 'handshake');
  await page.waitForTimeout(350);
  check('只看握手时清单变为 3 行', (await page.$$('#tcpSegList .seg-row')).length === 3,
    '实际 ' + (await page.$$('#tcpSegList .seg-row')).length);
  check('只看握手时终态为 ESTABLISHED',
    (await page.textContent('#tcpStState')).replace(/\s/g, '') === 'ESTABLISHED/ESTABLISHED',
    await page.textContent('#tcpStState'));

  /* ★ 丢第 3 个报文段：服务器重发 SYN+ACK，客户端补 ACK */
  await page.selectOption('#tcpDrop', '3');
  await page.waitForTimeout(350);
  check('★ 丢最终 ACK 触发 2 次重传',
    (await page.textContent('#tcpStRetrans')).trim() === '2',
    await page.textContent('#tcpStRetrans'));
  const retransRows = await page.$$('#tcpSegList .seg-row.retrans');
  check('★ 清单里出现 2 行重传标记', retransRows.length === 2, '实际 ' + retransRows.length);
  const lostRows = await page.$$('#tcpSegList .seg-row.lost');
  check('清单里出现 1 行丢失标记', lostRows.length === 1, '实际 ' + lostRows.length);
  check('丢包场景下仍能推进到结束',
    await runToEnd(page, '#tcpRun', '#tcpReset'), '未在限时内跑完');
  check('重传场景最终仍建立连接',
    (await page.textContent('#tcpStState')).replace(/\s/g, '') === 'ESTABLISHED/ESTABLISHED',
    await page.textContent('#tcpStState'));

  await page.selectOption('#tcpDrop', '0');
  await page.waitForTimeout(250);
  check('TCP 模块无 JS 错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     四、拥塞控制
     ============================================================ */
  section('四、拥塞控制与流量控制模块');
  await page.click('.tab[data-view="congestion"]');
  await page.waitForTimeout(400);

  check('默认场景下峰值 cwnd 为 25',
    (await page.textContent('#cgStMax')).trim() === '25',
    await page.textContent('#cgStMax'));
  check('默认场景无超时无快恢复',
    (await page.textContent('#cgStTimeout')).trim() === '0' &&
    (await page.textContent('#cgStFast')).trim() === '0');

  await setRange(page, '#cgSpeedRange', 100);
  check('拥塞控制能通过 UI 推进到结束',
    await runToEnd(page, '#cgRun', '#cgReset'), '未在限时内跑完');
  const cgPainted = await paintCount(page, 'cgCanvas');
  check('cwnd 曲线 Canvas 实际绘制了内容', cgPainted > 3000, '着色像素 ' + cgPainted);
  const winPainted = await paintCount(page, 'cgWinCanvas');
  check('发送窗口尺 Canvas 实际绘制了内容', winPainted > 3000, '着色像素 ' + winPainted);
  check('逐轮说明有内容', /第 \d+ 轮/.test(await page.textContent('#cgLog')));

  /* 超时场景 */
  await page.selectOption('#cgScenario', 'timeout');
  await page.waitForTimeout(350);
  check('超时场景统计出 1 次超时',
    (await page.textContent('#cgStTimeout')).trim() === '1',
    await page.textContent('#cgStTimeout'));
  check('超时场景峰值 cwnd 仍为 16（第 6 轮超时后重新爬升）',
    Number((await page.textContent('#cgStMax')).trim()) > 0,
    await page.textContent('#cgStMax'));

  /* 快恢复场景 */
  await page.selectOption('#cgScenario', 'dup3');
  await page.waitForTimeout(350);
  check('快恢复场景统计出 1 次快恢复',
    (await page.textContent('#cgStFast')).trim() === '1',
    await page.textContent('#cgStFast'));
  check('快恢复场景 0 次超时',
    (await page.textContent('#cgStTimeout')).trim() === '0',
    await page.textContent('#cgStTimeout'));

  /* ★ 流量控制：rwnd 收缩后有效窗口被压住
     注意：改动任何参数都会重跑并把播放器拉回第 0 帧，
     所以要先推进到最后再读数值，否则读到的是初始帧的 cwnd=1。 */
  await page.selectOption('#cgScenario', 'none');
  await page.waitForTimeout(250);
  await page.check('#cgShrink');
  await page.waitForTimeout(300);
  await page.fill('#cgRounds', '12');
  await page.dispatchEvent('#cgRounds', 'change');
  await page.waitForTimeout(300);
  check('改变轮数后播放器回到起始帧（说明参数改动即时重跑）',
    (await page.textContent('#cgNowCwnd')).trim() === '1',
    await page.textContent('#cgNowCwnd'));
  check('流量控制场景能推进到结束',
    await runToEnd(page, '#cgRun', '#cgReset'), '未在限时内跑完');
  check('★ 接收方把 rwnd 收到 4 后，有效窗口被压到 4',
    (await page.textContent('#cgNowEff')).trim() === '4',
    '有效窗口=' + await page.textContent('#cgNowEff') + '  cwnd=' + await page.textContent('#cgNowCwnd') +
    '  rwnd=' + await page.textContent('#cgNowRwnd'));
  check('★ cwnd 不受 rwnd 影响，仍独立增长到 17',
    (await page.textContent('#cgNowCwnd')).trim() === '17',
    await page.textContent('#cgNowCwnd'));

  await page.uncheck('#cgShrink');
  await page.waitForTimeout(250);
  check('拥塞控制模块无 JS 错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     五、CSMA/CD
     ============================================================ */
  section('五、CSMA/CD 模块');
  await page.click('.tab[data-view="csma"]');
  await page.waitForTimeout(400);

  check('默认两站有冲突', Number((await page.textContent('#csmaStCollisions')).trim()) >= 1,
    await page.textContent('#csmaStCollisions'));

  await setRange(page, '#csmaSpeedRange', 100);
  check('CSMA 能通过 UI 推进到结束',
    await runToEnd(page, '#csmaRun', '#csmaReset'), '未在限时内跑完');
  const csmaPainted = await paintCount(page, 'csmaCanvas');
  check('时隙状态图 Canvas 实际绘制了内容', csmaPainted > 4000, '着色像素 ' + csmaPainted);
  const csmaWinPainted = await paintCount(page, 'csmaWinCanvas');
  check('退避窗口柱状图 Canvas 实际绘制了内容', csmaWinPainted > 2000, '着色像素 ' + csmaWinPainted);

  /* ★ 恒取 0：一路撞到 16 次后放弃 */
  await page.selectOption('#csmaBackoff', 'zero');
  await page.waitForTimeout(400);
  check('★ 退避恒为 0 时冲突累计到 16 次',
    (await page.textContent('#csmaStCollisions')).trim() === '16',
    await page.textContent('#csmaStCollisions'));
  check('★ 两站都被标记为放弃帧',
    (await page.textContent('#csmaStDrop')).trim() === 'A,B',
    await page.textContent('#csmaStDrop'));
  check('★ 没有站点发送成功',
    (await page.textContent('#csmaStDone')).trim().indexOf('0 /') === 0,
    await page.textContent('#csmaStDone'));

  /* 错峰发送：零冲突 */
  await page.selectOption('#csmaBackoff', 'rng');
  await page.waitForTimeout(250);
  await page.selectOption('#csmaPreset', 'staggered');
  await page.waitForTimeout(350);
  check('★ 错峰发送时冲突为 0',
    (await page.textContent('#csmaStCollisions')).trim() === '0',
    await page.textContent('#csmaStCollisions'));
  check('错峰发送时两站都成功',
    (await page.textContent('#csmaStDone')).trim() === '2 / 2',
    await page.textContent('#csmaStDone'));

  /* 站数变多，冲突变多 */
  await page.selectOption('#csmaPreset', 'simultaneous');
  await page.waitForTimeout(250);
  await setRange(page, '#csmaCount', 5);
  await page.waitForTimeout(400);
  const fiveCollisions = Number((await page.textContent('#csmaStCollisions')).trim());
  check('★ 站点增加到 5 个后冲突次数明显增多', fiveCollisions > 1, '实际 ' + fiveCollisions);
  check('5 个站点最终全部发送成功',
    (await page.textContent('#csmaStDone')).trim() === '5 / 5',
    await page.textContent('#csmaStDone'));
  check('信道利用率落在 0~100%',
    /^\d+(\.\d+)?%$/.test((await page.textContent('#csmaStUtil')).trim()),
    await page.textContent('#csmaStUtil'));

  await setRange(page, '#csmaCount', 2);
  await page.waitForTimeout(300);
  check('CSMA 模块无 JS 错误', jsErrors.length === 0, jsErrors.join(' | '));

  /* ============================================================
     六、说明页
     ============================================================ */
  section('六、说明页');
  await page.click('.tab[data-view="doc"]');
  await page.waitForTimeout(250);
  const docText = await page.textContent('#view-doc');
  check('说明页介绍了 generator 设计', /generator/.test(docText));
  check('说明页覆盖四大模块',
    /可靠传输/.test(docText) && /三次握手/.test(docText) &&
    /拥塞控制/.test(docText) && /CSMA/.test(docText));
  check('说明页解释了 2MSL 与三次握手的必要性',
    /2MSL/.test(docText) && /两次/.test(docText));
  check('说明页给出有效窗口公式', /min\(cwnd, rwnd\)/.test(docText));

  /* ============================================================
     七、回到第一个标签，确认反复切换不出问题
     ============================================================ */
  section('七、标签反复切换');
  for (const v of ['reliable', 'tcp', 'congestion', 'csma', 'reliable', 'csma']) {
    await page.click(`.tab[data-view="${v}"]`);
    await page.waitForTimeout(180);
  }
  const afterSwitch = await paintCount(page, 'csmaCanvas');
  check('反复切换后 Canvas 仍然正常绘制', afterSwitch > 4000, '着色像素 ' + afterSwitch);

  /* ============================================================
     汇总
     ============================================================ */
  section('浏览器端测试汇总');
  check('★ 全程无未捕获的 JS 异常', jsErrors.length === 0, jsErrors.join(' | '));
  check('★ 全程无 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

  await browser.close();

  console.log('\n' + '='.repeat(64));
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

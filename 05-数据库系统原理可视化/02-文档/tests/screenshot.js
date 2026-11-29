/**
 * ============================================================================
 * 数据库系统原理可视化 —— 视觉层：生成运行截图
 * ============================================================================
 * 无头浏览器跑不出「动画好不好看」，但能跑出稳定画面供人工逐张核对：
 * 布局有没有塌陷、树有没有画出框、等待图的环描红了没有、
 * 四个格子的并排关系对不对、日志行有没有颜色区分。
 * 这一层抓的是算法层与浏览器层都发现不了的观感问题。
 *
 * 用法：node screenshot.js
 * 输出：04-构建产物/截图-XX-*.png
 * ============================================================================
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, '04-构建产物');
const PAGE_URL = 'file:///' +
  path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/').replace(/%20/g, '%20').replace(/ /g, '%20');

if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

/* range 控件要 fill 之后手动派发 input，否则监听器不触发 */
async function setRange(page, sel, val) {
  await page.fill(sel, String(val));
  await page.dispatchEvent(sel, 'input');
}

/* 点「重置」→「开始」，轮询按钮文案变「重播」作为跑完信号 */
async function runToEnd(page, runSel, resetSel) {
  await page.click(resetSel);
  await page.waitForTimeout(110);
  await page.click(runSel);
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    if ((await page.textContent(runSel)).trim() === '重播') return;
    await page.waitForTimeout(80);
  }
}

/* 单步直到徽标显示指定的帧类型 —— 用来定格「一瞬而过」的画面：
   崩溃帧、死锁牺牲者、当前读被挡住…… */
async function stepUntil(page, badgeSel, want, stepSel, max) {
  await page.click(stepSel.replace('Step', 'Reset'));
  await page.waitForTimeout(110);
  for (let i = 0; i < (max || 80); i++) {
    if ((await page.textContent(badgeSel)).trim() === want) return true;
    await page.click(stepSel);
    await page.waitForTimeout(55);
  }
  return false;
}

/* 每个场景：切到哪个标签/子标签 + 怎么摆布 + 存成什么名字 */
const SHOTS = [

  /* ---------------- B+ 树 ---------------- */
  {
    file: '截图-01-B树-三层树的静态结构.png',
    view: 'btree',
    note: '4 阶插 10 个数：根 [70]，两个内部节点，五个叶子的完整三层结构',
    async setup(page) {
      await page.selectOption('#btPreset', 'build4');
      await setRange(page, '#btSpeedRange', 100);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },
  {
    file: '截图-02-B树-同一批数据换成m7.png',
    view: 'btree',
    note: '同样的数据、阶数改成 7：每节点能装 6 个键，树矮了一层但框宽了一圈',
    async setup(page) {
      await page.selectOption('#btPreset', 'build5');
      await page.selectOption('#btM', '7');
      await page.waitForTimeout(300);
      await setRange(page, '#btSpeedRange', 100);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },
  {
    file: '截图-03-B树-点查询命中路径.png',
    view: 'btree',
    note: '点查询找 40：橙色是走过的搜索路径，绿色是命中的键',
    async setup(page) {
      await page.selectOption('#btPreset', 'point');
      await setRange(page, '#btSpeedRange', 55);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },
  {
    file: '截图-04-B树-范围查询扫叶子.png',
    view: 'btree',
    note: '范围查询 [35, 85]：定位到起点后沿 next 链横扫，绿色框标出被扫的叶子',
    async setup(page) {
      await page.selectOption('#btPreset', 'rangeQ');
      await setRange(page, '#btSpeedRange', 100);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },
  {
    file: '截图-05-B树-删除触发借位.png',
    view: 'btree',
    note: '删除导致下溢：向兄弟借一个键，而不是急着合并',
    async setup(page) {
      await page.selectOption('#btPreset', 'delBorrow');
      await setRange(page, '#btSpeedRange', 70);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },
  {
    file: '截图-06-B树-删除触发合并.png',
    view: 'btree',
    note: '借不动了就合并：两个半满的叶子合成一个，父节点的路标键跟着删掉',
    async setup(page) {
      await page.selectOption('#btPreset', 'delMerge');
      await setRange(page, '#btSpeedRange', 70);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },
  {
    file: '截图-07-B树-删除导致树降层.png',
    view: 'btree',
    note: '根被合并空了 → 树高从 3 降到 2，这是 B+ 树唯一的「变矮」途径',
    async setup(page) {
      await page.selectOption('#btPreset', 'delShrink');
      await setRange(page, '#btSpeedRange', 100);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },
  {
    file: '截图-08-B树-不变量自检面板.png',
    view: 'btree',
    note: '九条不变量对每一帧都跑一遍，分裂到一半的中间态同样是合法的 B+ 树',
    async setup(page) {
      await page.selectOption('#btPreset', 'build4');
      await setRange(page, '#btSpeedRange', 100);
      await runToEnd(page, '#btRun', '#btReset');
    }
  },

  /* ---------------- SQL ---------------- */
  {
    file: '截图-09-SQL-索引点查只要3页.png',
    view: 'query',
    note: '主键等值查：走索引 3 页，全表扫要 50 页',
    async setup(page) {
      await page.selectOption('#sqPreset', 'single');
      await setRange(page, '#sqSpeedRange', 100);
      await runToEnd(page, '#sqRun', '#sqReset');
    }
  },
  {
    file: '截图-10-SQL-选择率一变大就翻车.png',
    view: 'query',
    note: 'score ≥ 90 命中一大半：此时走索引反而不如全表扫 —— 选择率决定一切',
    async setup(page) {
      await page.selectOption('#sqPreset', 'choose');
      await setRange(page, '#sqSpeedRange', 100);
      await runToEnd(page, '#sqRun', '#sqReset');
    }
  },
  {
    file: '截图-11-SQL-谓词下推.png',
    view: 'query',
    note: '下推：把 σ 尽早压到叶子上，中间结果先变小，代价曲线断崖式下降',
    async setup(page) {
      await page.selectOption('#sqPreset', 'pushdown');
      await setRange(page, '#sqSpeedRange', 100);
      await runToEnd(page, '#sqRun', '#sqReset');
    }
  },
  {
    file: '截图-12-SQL-连接顺序全枚举.png',
    view: 'query',
    note: '三表连接把所有顺序都算一遍：驱动表选错，代价量级就变了',
    async setup(page) {
      await page.selectOption('#sqPreset', 'reorder');
      await setRange(page, '#sqSpeedRange', 100);
      await runToEnd(page, '#sqRun', '#sqReset');
    }
  },
  {
    file: '截图-13-SQL-完整查询与结果集.png',
    view: 'query',
    note: '三表连接 + 排序 + 投影：最后一帧给出真实的结果行',
    async setup(page) {
      await page.selectOption('#sqPreset', 'full');
      await setRange(page, '#sqSpeedRange', 100);
      await runToEnd(page, '#sqRun', '#sqReset');
    }
  },
  {
    file: '截图-14-SQL-自定义SQL与索引开关.png',
    view: 'query',
    note: '左下角贴自己的 SQL；「允许使用索引」开关一改就按同一条语句重跑',
    async setup(page) {
      await page.fill('#sqInput', 'SELECT name, dept FROM student WHERE sid = 1234');
      await page.check('#sqUseIdx');
      await page.click('#sqCustomBtn');
      await page.waitForTimeout(500);
      await setRange(page, '#sqSpeedRange', 100);
      await runToEnd(page, '#sqRun', '#sqReset');
    }
  },

  /* ---------------- 事务 ---------------- */
  {
    file: '截图-15-事务-冲突可串行化.png',
    view: 'txn',
    sub: 'sched',
    note: '前趋图一条边、无环 → 这个交错执行的调度等价于某个串行顺序',
    async setup(page) {
      await page.selectOption('#txPreset', 'serial1');
      await setRange(page, '#txSpeedRange', 100);
      await runToEnd(page, '#txRun', '#txReset');
    }
  },
  {
    file: '截图-16-事务-三事务成环.png',
    view: 'txn',
    sub: 'sched',
    note: '三个事务互相依赖成环 → 不可串行化，拓扑排序做不出来',
    async setup(page) {
      await page.selectOption('#txPreset', 'cycle3');
      await setRange(page, '#txSpeedRange', 100);
      await runToEnd(page, '#txRun', '#txReset');
    }
  },
  {
    file: '截图-17-事务-死锁与牺牲者.png',
    view: 'txn',
    sub: 'lock',
    note: '等待图成环 → 挑一个牺牲者回滚，把它的锁全放掉',
    async setup(page) {
      await page.selectOption('#txPreset', 'deadlock');
      await setRange(page, '#txSpeedRange', 100);
      await stepUntil(page, '#txBadge', 'victim', '#txStep');
    }
  },
  {
    file: '截图-18-事务-2PL排队不报错.png',
    view: 'txn',
    sub: 'lock',
    note: '对照场景：会卡住，但不会出错 —— 严格 2PL 下串行化是被保证的',
    async setup(page) {
      await page.selectOption('#txPreset', 'serialize');
      await setRange(page, '#txSpeedRange', 100);
      await runToEnd(page, '#txRun', '#txReset');
    }
  },
  {
    file: '截图-19-事务-不可重复读在RC发生.png',
    view: 'txn',
    sub: 'anomaly',
    note: '同一个剧本、同一个事务：RC 下两次读拿到 100 和 300',
    async setup(page) {
      await page.selectOption('#txPreset', 'nonrep');
      await page.selectOption('#txLevel', 'RC');
      await page.waitForTimeout(300);
      await setRange(page, '#txSpeedRange', 100);
      await runToEnd(page, '#txRun', '#txReset');
    }
  },
  {
    file: '截图-20-事务-不可重复读在RR被挡住.png',
    view: 'txn',
    sub: 'anomaly',
    note: '只把级别换成 RR、剧本一个字没改：两次读都是 100 —— 异常消失了',
    async setup(page) {
      await page.selectOption('#txPreset', 'nonrep');
      await page.selectOption('#txLevel', 'RR');
      await page.waitForTimeout(300);
      await setRange(page, '#txSpeedRange', 100);
      await runToEnd(page, '#txRun', '#txReset');
    }
  },
  {
    file: '截图-21-事务-幻读与隔离级别矩阵.png',
    view: 'txn',
    sub: 'anomaly',
    note: '幻读：范围查询两次数出 2 个人和 3 个人；右侧是 4 级别 × 3 异常的完整矩阵',
    async setup(page) {
      await page.selectOption('#txPreset', 'phantom');
      await page.selectOption('#txLevel', 'RR');
      await page.waitForTimeout(300);
      await setRange(page, '#txSpeedRange', 100);
      await runToEnd(page, '#txRun', '#txReset');
    }
  },

  /* ---------------- MVCC ---------------- */
  {
    file: '截图-22-MVCC-RC每条语句新建快照.png',
    view: 'mvcc',
    sub: 'mvcc',
    note: 'RC：两次快照读各有自己的 Read View，所以能读到别人新提交的 200',
    async setup(page) {
      await page.selectOption('#mvPreset', 'rcSnap');
      await setRange(page, '#mvSpeedRange', 100);
      await runToEnd(page, '#mvRun', '#mvReset');
    }
  },
  {
    file: '截图-23-MVCC-RR共用一个快照.png',
    view: 'mvcc',
    sub: 'mvcc',
    note: '只把级别换成 RR：整个事务复用第一次那个 Read View，两次读都是 100',
    async setup(page) {
      await page.selectOption('#mvPreset', 'rrSnap');
      await setRange(page, '#mvSpeedRange', 100);
      await runToEnd(page, '#mvRun', '#mvReset');
    }
  },
  {
    file: '截图-24-MVCC-版本链上四个值.png',
    view: 'mvcc',
    sub: 'mvcc',
    note: '一条记录同时有四个版本挂在链上；绿色可见、灰色不可见，逐格问下来才定案',
    async setup(page) {
      await page.selectOption('#mvPreset', 'versionChain');
      await setRange(page, '#mvSpeedRange', 100);
      await runToEnd(page, '#mvRun', '#mvReset');
    }
  },
  {
    file: '截图-25-MVCC-快照读vs当前读被挡住.png',
    view: 'mvcc',
    sub: 'mvcc',
    note: '当前读要读链首最新值 + 加行锁，于是被未提交的写挡住；快照读却畅通无阻',
    async setup(page) {
      await page.selectOption('#mvPreset', 'currentRead');
      await setRange(page, '#mvSpeedRange', 100);
      await stepUntil(page, '#mvBadge', 'block', '#mvStep');
    }
  },

  /* ---------------- WAL 与恢复 ---------------- */
  {
    file: '截图-26-WAL-四个格子并排.png',
    view: 'mvcc',
    sub: 'wal',
    note: '崩溃那一刻：日志缓冲区随崩溃丢掉，已落盘的日志和磁盘页留下 —— 四个格子并排看',
    async setup(page) {
      await page.selectOption('#mvPreset', 'walBasic');
      await setRange(page, '#mvSpeedRange', 100);
      await stepUntil(page, '#mvBadge', 'crash', '#mvStep');
    }
  },
  {
    file: '截图-27-WAL-不守WAL的后果.png',
    view: 'mvcc',
    sub: 'wal',
    note: '数据页抢跑（日志还没落盘就写数据页）：磁盘上留下一个未提交的值，且无法恢复',
    async setup(page) {
      await page.selectOption('#mvPreset', 'walNoWal');
      await setRange(page, '#mvSpeedRange', 100);
      await stepUntil(page, '#mvBadge', 'crash', '#mvStep');
    }
  },
  {
    file: '截图-28-ARIES-三阶段恢复完成.png',
    view: 'mvcc',
    sub: 'wal',
    note: 'ARIES 跑完：Analysis 重建 TT/DPT、Redo 连未提交的也重放、Undo 逐条写 CLR',
    async setup(page) {
      await page.selectOption('#mvPreset', 'ariesFull');
      await setRange(page, '#mvSpeedRange', 100);
      await runToEnd(page, '#mvRun', '#mvReset');
    }
  },
  {
    file: '截图-29-ARIES-没有检查点的对照.png',
    view: 'mvcc',
    sub: 'wal',
    note: '忽略检查点：要重扫的日志记录多了一截、Redo 起点也退后，但最终结果完全一致',
    async setup(page) {
      await page.selectOption('#mvPreset', 'ariesNoCkpt');
      await setRange(page, '#mvSpeedRange', 100);
      await runToEnd(page, '#mvRun', '#mvReset');
    }
  },

  /* ---------------- 说明 ---------------- */
  {
    file: '截图-30-说明页.png',
    view: 'doc',
    note: '说明页：四个主题的原理、判据与设计说明',
    async setup() {}
  }
];

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));

  await page.goto(PAGE_URL, { waitUntil: 'load' });
  await page.waitForTimeout(900);

  for (const s of SHOTS) {
    await page.click(`.tab[data-view="${s.view}"]`);
    await page.waitForTimeout(380);
    if (s.sub) {
      await page.click(`#view-${s.view} .subtab[data-sub="${s.sub}"]`);
      await page.waitForTimeout(420);
    }
    await s.setup(page);
    await page.waitForTimeout(650);
    const p = path.join(OUT, s.file);
    await page.screenshot({ path: p, fullPage: true });
    const kb = (fs.statSync(p).size / 1024).toFixed(0);
    console.log('  ✓ ' + s.file + '  (' + kb + ' KB)  ← ' + s.note);
  }

  console.log('\n截图完成，共 ' + SHOTS.length + ' 张，输出目录：' + OUT);
  console.log('运行期 JS 错误：' + errs.length + (errs.length ? '  ' + errs.join(' | ') : ''));
  await browser.close();
})().catch(e => { console.error('截图异常：', e); process.exit(1); });

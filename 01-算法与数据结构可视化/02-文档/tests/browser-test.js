/* ==========================================================================
   浏览器端集成测试
   ---------------------------------------------------------------------------
   用 playwright-core 驱动系统已安装的 Microsoft Edge，加载 index.html，
   验证：
     1. 页面无 JS 报错（含资源加载失败）
     2. 三个模块的 DOM 元素完整存在
     3. 标签页切换正常
     4. Canvas 真的被绘制了（读取像素，确认非空白）
     5. 各算法能实际跑起来并产出预期结果
   ========================================================================== */

const path = require('path');
const fs = require('fs');
const { chromium } = require('C:/Users/29879/.workbuddy/binaries/node/workspace/node_modules/playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PAGE = 'file:///' + path.resolve(__dirname, '../../01-源码/index.html').replace(/\\/g, '/');

let passed = 0, failed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; failures.push({ name, detail }); console.log(`  ✗ ${name}${detail ? '  → ' + detail : ''}`); }
}

function section(t) { console.log(`\n${'='.repeat(60)}\n${t}\n${'='.repeat(60)}`); }

(async () => {
  console.log('启动浏览器…');
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  const errors = [];
  const warnings = [];

  page.on('pageerror', e => errors.push('JS 错误: ' + e.message));
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push('控制台错误: ' + msg.text());
    if (msg.type() === 'warning') warnings.push(msg.text());
  });
  page.on('requestfailed', req => {
    const u = req.url();
    // file:// 下的 favicon 请求失败可以忽略
    if (u.includes('favicon')) return;
    errors.push('资源加载失败: ' + u + ' (' + (req.failure() || {}).errorText + ')');
  });

  /* ==============================================================
     一、页面加载与资源
     ============================================================== */
  section('一、页面加载检查');

  await page.goto(PAGE, { waitUntil: 'load' });
  await page.waitForTimeout(900);

  check('页面标题正确',
    (await page.title()).includes('算法与数据结构'), await page.title());

  check('加载过程中无 JS 错误', errors.length === 0, errors.join(' | '));

  // 四组核心脚本都成功注入（通过全局对象判断）
  const globals = await page.evaluate(() => ({
    sort: typeof window.SortAlgorithms !== 'undefined',
    maze: typeof window.MazeEngine !== 'undefined',
    graph: typeof window.GraphEngine !== 'undefined',
    sortPage: typeof window.SortPage !== 'undefined'
  }));
  check('排序引擎已加载', globals.sort);
  check('迷宫引擎已加载', globals.maze);
  check('图算法引擎已加载', globals.graph);
  check('排序页控制器已初始化', globals.sortPage);

  /* ==============================================================
     二、标签页与 DOM
     ============================================================== */
  section('二、标签页与 DOM 完整性');

  const tabCount = await page.locator('.tab').count();
  check('顶部标签数量为 4', tabCount === 4, `实际 ${tabCount}`);

  // 默认显示排序视图
  check('默认显示排序视图', await page.locator('#view-sort').isVisible());
  check('默认隐藏迷宫视图', !(await page.locator('#view-maze').isVisible()));

  // 三个画布都存在
  for (const id of ['sortCanvas', 'mazeCanvas', 'graphCanvas']) {
    check(`画布 #${id} 存在`, await page.locator('#' + id).count() === 1);
  }

  // 排序算法下拉框应含 9 项
  const algoOpts = await page.locator('#algoSelect option').count();
  check('排序算法下拉框含 9 个选项', algoOpts === 9, `实际 ${algoOpts}`);

  // 复杂度表格应渲染出 9 行
  const complexityRows = await page.locator('#complexityBody tr').count();
  check('复杂度对照表渲染 9 行', complexityRows === 9, `实际 ${complexityRows}`);

  /* ==============================================================
     三、画布绘制验证（读像素）
     ============================================================== */
  section('三、Canvas 实际绘制验证');

  // 排序画布：应能读到非白像素（柱子）
  const sortPainted = await page.evaluate(() => {
    const c = document.getElementById('sortCanvas');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonWhite = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0 && !(d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250)) nonWhite++;
    }
    return { nonWhite, total: d.length / 4 };
  });
  check('排序画布已绘制内容',
    sortPainted.nonWhite > 500,
    `非白像素 ${sortPainted.nonWhite} / ${sortPainted.total}`);

  /* ==============================================================
     四、排序算法端到端运行
     ============================================================== */
  section('四、排序模块端到端运行');

  // 逐个算法实际跑一遍，检查能否正常结束并验证排序结果
  const sortResults = await page.evaluate(async () => {
    const out = [];
    const registry = window.SortAlgorithms.registry;

    for (const meta of registry) {
      // 用固定输入，便于校验
      const input = [42, 17, 93, 8, 66, 25, 71, 3, 88, 54, 12, 39];
      const expect = input.slice().sort((a, b) => a - b);

      const g = meta.fn(input.slice());
      let lastArr = input.slice();
      let steps = 0;
      let res;
      let crashed = null;

      try {
        while (!(res = g.next()).done) {
          lastArr = res.value.arr.slice();
          if (++steps > 200000) { crashed = '步数超限'; break; }
        }
      } catch (e) { crashed = e.message; }

      const sorted = lastArr.every((v, i) => i === 0 || lastArr[i - 1] <= v);
      const sameSet = JSON.stringify(lastArr.slice().sort((a, b) => a - b)) === JSON.stringify(expect);

      out.push({ id: meta.id, name: meta.name, sorted, sameSet, steps, crashed });
    }
    return out;
  });

  for (const r of sortResults) {
    check(`${r.name} 在浏览器中运行正确`,
      r.sorted && r.sameSet && !r.crashed,
      r.crashed || (!r.sorted ? '未排序' : (!r.sameSet ? '元素集合不符' : '')));
  }

  // 通过 UI 交互实际跑一次（点生成 → 点开始 → 等结束）
  await page.selectOption('#algoSelect', 'quick');
  await page.click('#btnNew');
  await page.fill('#speedRange', '96');          // 接近极速挡
  await page.dispatchEvent('#speedRange', 'input');
  await page.waitForTimeout(200);
  await page.click('#btnStart');
  await page.waitForTimeout(3000);

  const sortStat = await page.evaluate(() => ({
    steps: document.getElementById('statSteps').textContent,
    size: document.getElementById('statSize').textContent,
    overlayShown: document.getElementById('overlayMsg').classList.contains('show'),
    overlayText: document.getElementById('overlayMsg').textContent
  }));
  check('UI 交互可驱动排序并产生步数',
    Number(sortStat.steps.replace(/,/g, '')) > 0,
    `步数=${sortStat.steps}, 规模=${sortStat.size}`);

  // 【关键回归测试】排序必须真正跑完，出现「排序完成」提示
  check('排序在高速挡下能完整跑完并提示完成',
    sortStat.overlayShown && sortStat.overlayText.includes('排序完成'),
    `浮层显示=${sortStat.overlayShown}, 文本=${sortStat.overlayText.slice(0, 40)}`);

  /* ==============================================================
     五、迷宫模块端到端运行
     ============================================================== */
  section('五、迷宫模块端到端运行');

  // 切换到迷宫视图
  await page.click('.tab[data-view="maze"]');
  await page.waitForTimeout(400);
  check('可切换到迷宫视图', await page.locator('#view-maze').isVisible());

  const mazeOpts = await page.locator('#mazeGenSelect option').count();
  check('迷宫生成算法下拉含 3 项', mazeOpts === 3, `实际 ${mazeOpts}`);

  const searchOpts = await page.locator('#mazeSearchSelect option').count();
  check('寻路算法下拉含 4 项', searchOpts === 4, `实际 ${searchOpts}`);

  // 点击生成迷宫，等待画布出现墙体
  await page.click('#btnGenMaze');
  await page.waitForTimeout(2200);

  const mazePainted = await page.evaluate(() => {
    const c = document.getElementById('mazeCanvas');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;   // 墙体是深色 #334155
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 100 && d[i + 1] < 100 && d[i + 2] < 120 && d[i + 3] > 0) dark++;
    }
    return dark;
  });
  check('迷宫画布已绘制墙体', mazePainted > 1000, `深色像素 ${mazePainted}`);

  // 依次跑四种寻路算法
  const searchResults = await page.evaluate(async () => {
    const out = [];
    const E = window.MazeEngine;
    const cols = 31, rows = 31;

    // 生成一个 31x31 迷宫
    const g0 = E.generators.find(x => x.id === 'backtracker').fn(cols, rows);
    let res0, last0, guard = 0;
    while (!(res0 = g0.next()).done) { last0 = res0.value; if (++guard > 500000) break; }
    const grid = last0.grid;

    const start = 1 * cols + 1;
    const goal = (rows - 2) * cols + (cols - 2);

    for (const meta of E.searchers) {
      const opts = meta.id === 'astar' ? { heuristic: 'manhattan', weight: 1 } : {};
      const g = meta.fn(grid, cols, rows, start, goal, opts);
      let res, steps = 0, crashed = null;
      try {
        while (!(res = g.next()).done) { if (++steps > 2000000) { crashed = '步数超限'; break; } }
      } catch (e) { crashed = e.message; }
      out.push({
        id: meta.id, name: meta.name, steps, crashed,
        found: res && res.value ? res.value.found : false,
        pathLen: res && res.value && res.value.path ? res.value.path.length : 0,
        expanded: res && res.value ? res.value.expanded : 0
      });
    }
    return out;
  });

  for (const r of searchResults) {
    check(`${r.name} 在浏览器中完成寻路`,
      r.found && !r.crashed,
      r.crashed || `found=${r.found}`);
  }

  // 最短性交叉验证（在浏览器环境里）
  const bfs = searchResults.find(r => r.id === 'bfs');
  const dij = searchResults.find(r => r.id === 'dijkstra');
  const ast = searchResults.find(r => r.id === 'astar');
  if (bfs && dij && ast) {
    check('浏览器中 BFS / Dijkstra / A* 路径长度一致',
      bfs.pathLen === dij.pathLen && dij.pathLen === ast.pathLen,
      `BFS=${bfs.pathLen}, Dijkstra=${dij.pathLen}, A*=${ast.pathLen}`);
    check('A* 扩展节点数少于 Dijkstra',
      ast.expanded < dij.expanded,
      `A*=${ast.expanded}, Dijkstra=${dij.expanded}`);
  }

  // 通过 UI 实际跑一次完整寻路，验证能跑完并出结果
  await page.fill('#mazeSpeedRange', '96');
  await page.dispatchEvent('#mazeSpeedRange', 'input');
  await page.selectOption('#mazeSearchSelect', 'astar');
  await page.waitForTimeout(200);
  await page.click('#btnSearch');
  await page.waitForTimeout(3500);

  const searchStat = await page.evaluate(() => ({
    pathLen: document.getElementById('mPathLen').textContent,
    expanded: document.getElementById('mExpanded').textContent,
    steps: document.getElementById('mSteps').textContent,
    overlayText: document.getElementById('mazeOverlay').textContent
  }));
  check('UI 交互可驱动寻路并得出路径长度',
    searchStat.pathLen !== '—' && Number(searchStat.pathLen) > 0,
    `路径长度=${searchStat.pathLen}, 扩展节点=${searchStat.expanded}`);
  check('寻路完成后给出明确提示',
    searchStat.overlayText.includes('寻路完成') || searchStat.overlayText.includes('路径长度'),
    `浮层文本=${searchStat.overlayText.slice(0, 50)}`);

  /* ==============================================================
     六、图算法模块端到端运行
     ============================================================== */
  section('六、图算法模块端到端运行');

  await page.click('.tab[data-view="graph"]');
  await page.waitForTimeout(400);
  check('可切换到图算法视图', await page.locator('#view-graph').isVisible());

  const graphAlgoCount = await page.locator('#graphAlgoSelect option').count();
  check('图算法下拉含 9 项', graphAlgoCount === 9, `实际 ${graphAlgoCount}`);

  const graphTableRows = await page.locator('#graphTableBody tr').count();
  check('图算法速查表渲染 9 行', graphTableRows === 9, `实际 ${graphTableRows}`);

  // 画布应已绘制预设图
  const graphPainted = await page.evaluate(() => {
    const c = document.getElementById('graphCanvas');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonWhite = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0 && !(d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250)) nonWhite++;
    }
    return nonWhite;
  });
  check('图画布已绘制节点与边', graphPainted > 800, `非白像素 ${graphPainted}`);

  // 逐个图算法实际运行
  const graphResults = await page.evaluate(async () => {
    const out = [];
    const E = window.GraphEngine;
    const p = E.presets.weighted;
    const nodes = p.nodes.map(n => ({ ...n }));
    const edges = p.edges.map((e, i) => ({ ...e, id: 'e' + (i + 1) }));

    for (const meta of E.registry) {
      const directed = meta.onlyDirected === true;
      const src = meta.needsSource ? nodes[0].id : null;
      const g = meta.fn(nodes, edges, src, directed);
      let res, steps = 0, crashed = null;
      try {
        while (!(res = g.next()).done) { if (++steps > 500000) { crashed = '步数超限'; break; } }
      } catch (e) { crashed = e.message; }
      out.push({
        id: meta.id, name: meta.name, steps, crashed,
        hasResult: !!(res && res.value),
        total: res && res.value ? res.value.total : undefined,
        order: res && res.value ? (res.value.order || []).length : undefined
      });
    }
    return out;
  });

  for (const r of graphResults) {
    // 拓扑排序类在无向加权图上应优雅失败（返回 valid:false），不算错误
    const isTopo = r.id.startsWith('topo');
    check(`${r.name} 在浏览器中运行不崩溃`,
      !r.crashed,
      r.crashed || '');
  }

  // 【关键回归测试】每个算法必须真正推进到最后一步，而不是只走一步就停住。
  // 这里通过 UI 实际驱动一次，检查执行步数大于阈值。
  const uiRunResults = [];
  const uiAlgos = [
    { id: 'dijkstra', preset: 'weighted', directed: false, minSteps: 15 },
    { id: 'kruskal',  preset: 'weighted', directed: false, minSteps: 15 },
    { id: 'prim',     preset: 'weighted', directed: false, minSteps: 10 },
    { id: 'bfs',      preset: 'weighted', directed: false, minSteps: 10 },
    { id: 'topo-kahn', preset: 'dag',     directed: true,  minSteps: 15 }
  ];

  await page.fill('#graphSpeedRange', '99');
  await page.dispatchEvent('#graphSpeedRange', 'input');

  for (const a of uiAlgos) {
    await page.selectOption('#graphPresetSelect', a.preset);
    await page.click('#btnLoadPreset');
    await page.waitForTimeout(180);

    // 保证有向性与算法匹配
    if (a.directed) await page.check('#directedCheck');
    else await page.uncheck('#directedCheck').catch(() => {});
    await page.waitForTimeout(180);

    await page.selectOption('#graphAlgoSelect', a.id);
    await page.waitForTimeout(180);
    await page.click('#btnRunGraph');
    await page.waitForTimeout(2600);

    const st = await page.evaluate(() => ({
      steps: Number(document.getElementById('gSteps').textContent.replace(/,/g, '')),
      result: document.getElementById('gResult').textContent
    }));
    uiRunResults.push({ id: a.id, ...st, minSteps: a.minSteps });
  }

  for (const r of uiRunResults) {
    check(`${r.id} 通过 UI 能推进到结束（步数 ${r.steps}）`,
      r.steps >= r.minSteps,
      `实际步数 ${r.steps}，期望至少 ${r.minSteps}（过少说明播放循环或参数传递有问题）`);
  }

  // MST 结果必须非零（防御：参数错位会导致算法立刻返回 0）
  const mstUi = uiRunResults.find(r => r.id === 'kruskal');
  if (mstUi) {
    check('Kruskal 通过 UI 产出非零总权重',
      mstUi.result !== '0' && mstUi.result !== '—',
      `结果摘要 = ${mstUi.result}`);
  }

  // MST 交叉验证
  const kr = graphResults.find(r => r.id === 'kruskal');
  const pr = graphResults.find(r => r.id === 'prim');
  if (kr && pr && kr.total !== undefined && pr.total !== undefined) {
    check('浏览器中 Kruskal / Prim 总权重一致',
      Math.abs(kr.total - pr.total) < 1e-9,
      `Kruskal=${kr.total}, Prim=${pr.total}`);
  }

  /* ==============================================================
     七、UI 交互：图节点增删
     ============================================================== */
  section('七、图交互功能');

  const before = await page.evaluate(() => document.getElementById('gNodes').textContent);

  // 双击画布空白处添加节点
  const box = await page.locator('#graphCanvas').boundingBox();
  await page.mouse.dblclick(box.x + box.width * 0.5, box.y + box.height * 0.85);
  await page.waitForTimeout(300);

  const after = await page.evaluate(() => document.getElementById('gNodes').textContent);
  check('双击画布可添加节点',
    Number(after) === Number(before) + 1,
    `之前 ${before}，之后 ${after}`);

  // 切换有向图
  await page.check('#directedCheck');
  await page.waitForTimeout(200);
  check('可切换为有向图', await page.isChecked('#directedCheck'));

  /* ==============================================================
     八、说明页
     ============================================================== */
  section('八、说明页');

  await page.click('.tab[data-view="about"]');
  await page.waitForTimeout(300);
  check('可切换到说明页', await page.locator('#view-about').isVisible());

  const aboutText = await page.locator('#view-about').innerText();
  check('说明页包含设计原理介绍', aboutText.includes('生成器'));

  /* ==============================================================
     最终汇总
     ============================================================== */
  section('浏览器端测试汇总');

  // 收尾时的错误检查
  check('全程无 JS 运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '));

  console.log(`\n  通过：${passed}`);
  console.log(`  失败：${failed}`);
  if (failures.length) {
    console.log('\n失败明细：');
    for (const f of failures) console.log(`  · ${f.name}${f.detail ? '  → ' + f.detail : ''}`);
  } else {
    console.log('\n  全部浏览器端测试通过 ✓');
  }

  await browser.close();

  // 同时输出来自算法层的全局错误，便于排查
  if (errors.length) {
    console.log('\n捕获到的页面错误：');
    for (const e of errors) console.log('  ' + e);
  }

  process.exitCode = failed > 0 ? 1 : 0;
})().catch(e => {
  console.error('测试运行失败：', e);
  process.exitCode = 1;
});

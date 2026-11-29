/**
 * 算法层回归用例 —— 聚合入口
 * ------------------------------------------------------------------
 * 一次跑完四个引擎用例，统一汇总通过 / 失败数。
 *
 * 用法（在 02-文档/tests/ 目录下，或在任意目录用绝对路径）：
 *     node run-tests.js                 跑全部四个用例，逐个回显输出
 *     node run-tests.js --quiet         只回显失败行和最终汇总表
 *     node run-tests.js --only=btree    只跑一个（btree|query|txn|mvcc）
 *
 * 退出码：全部通过 0，任一失败 1 —— 方便挂到 CI 或批处理里。
 *
 * ---------------------------------------------------------------
 * 为什么要有这一层「聚合入口」
 *
 * 四个用例是四套独立的检查思路，各自的输出格式并不一致
 * （两个写「通过 N，失败 M」，两个写「通过 N / M」），
 * 单独跑的时候看得清楚，但想知道「整个项目算法层到底绿不绿」
 * 就要翻四屏输出、自己数数。这一层只做三件事：
 *   ① 顺序驱动四个子进程，捕获它们的 stdout
 *   ② 把两种格式归一成 { pass, total, fail }
 *   ③ 打一张汇总表，并把失败用例的原始输出原样透传
 *
 * 这一层刻意**不做**任何断言 —— 断言全部留在各自用例内部。
 * 聚合器一旦开始「理解」用例内容，它自己就成了一个需要被验证的东西。
 */
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

/* ------------------------------------------------------------------
 * 用例清单
 *   file   子进程要执行的脚本（与本文件同目录）
 *   name   汇总表里显示的名字
 *   src    它检查的引擎源码（相对项目根），仅用于回显，方便出错时定位
 *   brief  一句话说明这个用例在守什么
 * ------------------------------------------------------------------ */
const CASES = [
  {
    key: 'btree',
    file: 'case-btree.js',
    name: 'B+ 树索引',
    src: '01-源码/js/algorithms/btree.js',
    brief: '9 条不变量 × 每一帧 · 8 算例 · 参照实现比对 · 随机压测',
  },
  {
    key: 'query',
    file: 'case-query.js',
    name: 'SQL 执行与优化',
    src: '01-源码/js/algorithms/query.js',
    brief: '解析拆分 · 谓词下推 · 连接重排 · 代价模型 · 索引开关回归',
  },
  {
    key: 'txn',
    file: 'case-txn.js',
    name: '事务并发控制',
    src: '01-源码/js/algorithms/txn.js',
    brief: '冲突方向性 · 可串行化 · 2PL 队列 · 死锁 · 4 级别 × 3 异常',
  },
  {
    key: 'mvcc',
    file: 'case-mvcc.js',
    name: 'MVCC 与日志恢复',
    src: '01-源码/js/algorithms/mvcc.js',
    brief: 'Read View 5 规则 · RC/RR 之别 · WAL 四格 · ARIES 三阶段',
  },
];

/* ==================================================================
 * 参数解析 —— 只认两个开关，多余的一律当错误处理，
 * 免得写错参数却静默地跑了个默认值。
 * ================================================================== */
function parseArgs(argv) {
  const opts = { quiet: false, only: null };

  for (const a of argv) {
    if (a === '--quiet' || a === '-q') opts.quiet = true;
    else if (a.startsWith('--only=')) opts.only = a.slice('--only='.length).trim();
    else if (a === '--help' || a === '-h') {
      console.log('用法：node run-tests.js [--quiet] [--only=btree|query|txn|mvcc]');
      process.exit(0);
    } else {
      console.error('未知参数：' + a);
      console.error('用法：node run-tests.js [--quiet] [--only=btree|query|txn|mvcc]');
      process.exit(2);
    }
  }

  if (opts.only) {
    const hit = CASES.filter(c => c.key === opts.only);
    if (!hit.length) {
      console.error('没有这个用例：' + opts.only);
      console.error('可选：' + CASES.map(c => c.key).join(' | '));
      process.exit(2);
    }
  }

  return opts;
}

/* ==================================================================
 * 输出解析
 *
 * 四个用例的收尾格式是两套（历史原因，各自看长得都挺顺眼）：
 *     「通过 78，失败 0」        —— btree / query
 *     「通过 176 / 176」         —— txn / mvcc
 * 这里把它们归一成 { pass, total }。
 *
 * 关键点：取**最后一次**匹配。用例正文里可能出现「通过」二字
 * 出现在别的句子里，但收尾汇总行一定是最后一次出现的那一条。
 * ================================================================== */
function parseSummary(text) {
  const out = { pass: null, total: null };

  // 形如：通过 78，失败 0
  const reComma = /通过\s+(\d+)\s*[，,]\s*失败\s+(\d+)/g;
  let m, last = null;
  while ((m = reComma.exec(text)) !== null) last = m;
  if (last) {
    out.pass = Number(last[1]);
    out.total = Number(last[1]) + Number(last[2]);
    return out;
  }

  // 形如：通过 176 / 176
  const reSlash = /通过\s+(\d+)\s*\/\s*(\d+)/g;
  last = null;
  while ((m = reSlash.exec(text)) !== null) last = m;
  if (last) {
    out.pass = Number(last[1]);
    out.total = Number(last[2]);
    return out;
  }

  return out;
}

/* ==================================================================
 * 执行一个用例
 *
 * 有两种跑法，结果等价，按可用性自动降级：
 *
 *   ① 子进程（默认）：spawn 一个 node 去执行用例文件。
 *      隔离最干净 —— 用例里 `process.exit()` 就是真退出，
 *      互不干扰，互不污染。
 *
 *   ② 同进程（降级）：直接 require 用例文件，把 process.exit /
 *      console.log 临时换掉，跑完再换回来。
 *
 * 为什么需要②：某些受管 / 沙箱环境会拦住「自己再启动一个自己」
 * （实测报 EBUSY），子进程根本起不来，但代码一行没错。
 * 这种情况下如果只会 spawn，聚合入口就在那种环境里彻底不可用。
 * 降级路径让「跑不了子进程」和「用例失败」这两件事被区分开 ——
 * 前者不该伪装成后者。
 *
 * 降级路径的正确性依据：用例的判定逻辑是纯计算，
 * `process.exit` 只出现在文件最末一行，所以用异常把它弹出来
 * 不会跳过任何还有意义的代码。
 * ================================================================== */

/* 同进程执行 —— 拦截 io，返回和子进程一致的结构 */
function runInProcess(absFile) {
  const logs = [];
  const toStr = a => a.map(x => (typeof x === 'string' ? x : utilInspect(x))).join(' ');

  const oLog = console.log, oErr = console.error, oWarn = console.warn;
  const oExit = process.exit;

  let exitCode = null;
  let thrown = null;

  console.log = (...a) => logs.push(toStr(a));
  console.warn = (...a) => logs.push(toStr(a));
  console.error = (...a) => logs.push('[stderr] ' + toStr(a));
  process.exit = (code) => {
    exitCode = (typeof code === 'number' ? code : 0);
    const e = new Error('__case_exit__');
    e.__caseExit = true;
    throw e;
  };

  try {
    delete require.cache[require.resolve(absFile)];
    require(absFile);
    if (exitCode === null) exitCode = 0;
  } catch (e) {
    if (e && e.__caseExit) {
      /* 用例主动退出，一切正常 */
    } else {
      thrown = e;
      if (exitCode === null) exitCode = 1;
    }
  } finally {
    console.log = oLog;
    console.error = oErr;
    console.warn = oWarn;
    process.exit = oExit;
  }

  return {
    stdout: logs.join('\n'),
    stderr: '',
    status: exitCode,
    error: thrown ? { message: '用例内抛出未捕获异常：' + (thrown.stack || thrown.message || thrown) } : null,
    mode: 'in-process',
  };
}

/* 轻量 inspect —— 不引 util 只为这一个用途，够用就行 */
function utilInspect(x) {
  if (x === null) return 'null';
  if (x === undefined) return 'undefined';
  if (typeof x === 'object') {
    try { return JSON.stringify(x); } catch (e) { return String(x); }
  }
  return String(x);
}

/* 优先子进程，EBUSY / 权限类错误时降级 */
function executeCase(here, file) {
  const abs = path.join(here, file);

  const r = spawnSync(process.execPath, [abs], {
    cwd: here,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });

  if (!r.error) {
    return {
      stdout: r.stdout || '',
      stderr: r.stderr || '',
      status: r.status,
      error: null,
      mode: 'spawn',
    };
  }

  /* 只有「进程起不来」才降级；用例自己跑出非零退出码不算 */
  const msg = String(r.error.message || r.error);
  const canFallback = /EBUSY|EPERM|EACCES|EMFILE|ENOMEM|EAGAIN|UNKNOWN/i.test(msg);

  if (!canFallback) {
    return { stdout: r.stdout || '', stderr: r.stderr || '', status: null, error: r.error, mode: 'spawn' };
  }

  const fb = runInProcess(abs);
  fb.degraded = true;
  fb.degradedReason = msg;
  return fb;
}

/* 从捕获到的输出里挑出「哪里错了」的行，用于 --quiet 模式 */
function pickFailLines(text) {
  return text
    .split(/\r?\n/)
    .filter(l => /✗|失败项|加载失败/.test(l))
    .map(l => l.replace(/\s+$/, ''))
    .slice(0, 30);
}

/* ==================================================================
 * 主流程
 * ================================================================== */
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const here = __dirname;

  const targets = opts.only
    ? CASES.filter(c => c.key === opts.only)
    : CASES.slice();

  // 先做一遍存在性检查，缺文件就别启动子进程了，直接报清楚
  const missing = targets.filter(c => !fs.existsSync(path.join(here, c.file)));
  if (missing.length) {
    console.error('缺少用例文件：');
    missing.forEach(c => console.error('  ' + path.join(here, c.file)));
    process.exit(2);
  }

  const results = [];

  console.log('');
  console.log('==========================================================');
  console.log('  05-数据库系统原理可视化 · 算法层回归');
  console.log('  引擎是零 DOM 的一次性产帧实现，用 Node vm 加载进沙箱检查');
  console.log('==========================================================');

  for (const c of targets) {
    console.log('');
    console.log('----------------------------------------------------------');
    console.log('  ▶ ' + c.name + '   (' + c.file + ')');
    console.log('    ' + c.brief);
    console.log('    src: ' + c.src);
    console.log('----------------------------------------------------------');

    const t0 = Date.now();
    const r = executeCase(here, c.file);
    const ms = Date.now() - t0;

    const stdout = r.stdout || '';
    const stderr = r.stderr || '';
    const all = stdout + (stderr ? '\n[stderr]\n' + stderr : '');

    if (r.mode === 'in-process') {
      console.log('    ⓘ 子进程起不来（' + String(r.degradedReason).slice(0, 60) + '），已降级为同进程执行');
    }

    if (opts.quiet) {
      const fl = pickFailLines(all);
      if (fl.length) {
        fl.forEach(l => console.log('    ' + l));
      } else {
        console.log('    （无失败行）');
      }
    } else {
      // 缩进四格原样透传，保持各用例自己的排版
      stdout.replace(/\s+$/, '').split(/\r?\n/).forEach(l => console.log('    ' + l));
      if (stderr.trim()) {
        console.log('    [stderr]');
        stderr.replace(/\s+$/, '').split(/\r?\n/).forEach(l => console.log('    ' + l));
      }
    }

    const sum = parseSummary(stdout);

    // 子进程可能因为语法错误等原因直接挂掉（status 为 null 表示被信号杀死）
    let status = 'ok';
    if (r.error) status = 'spawn-error';
    else if (r.status === null) status = 'killed';
    else if (sum.pass === null) status = 'unparsed';
    else if (sum.total !== null && sum.pass !== sum.total) status = 'fail';
    else if (r.status !== 0) status = 'exit' + r.status;

    results.push({
      key: c.key,
      name: c.name,
      file: c.file,
      pass: sum.pass,
      total: sum.total,
      status,
      ms,
      raw: all,
      spawnError: r.error ? String(r.error.message || r.error) : null,
    });
  }

  /* ---------------- 汇总表 ---------------- */
  const NAME_W = 18;
  const pad = (s, w) => {
    // 中文按两格宽计算，让表格在等宽终端里对齐
    let w2 = 0;
    for (const ch of String(s)) w2 += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
    return String(s) + ' '.repeat(Math.max(0, w - w2));
  };

  console.log('');
  console.log('==========================================================');
  console.log('  汇总');
  console.log('==========================================================');
  console.log('  ' + pad('用例', NAME_W) + pad('通过/总数', 14) + pad('耗时', 10) + '状态');
  console.log('  ' + '-'.repeat(52));

  let allPass = 0, allTotal = 0, bad = 0;

  for (const r of results) {
    const cnt = (r.pass === null)
      ? '—'
      : r.pass + ' / ' + (r.total === null ? '?' : r.total);
    console.log('  ' + pad(r.name, NAME_W) + pad(cnt, 14) + pad(r.ms + ' ms', 10) + r.status);

    if (r.pass !== null) allPass += r.pass;
    if (r.total !== null) allTotal += r.total;
    if (r.status !== 'ok') bad++;
  }

  console.log('  ' + '-'.repeat(52));
  console.log('  ' + pad('合计', NAME_W) + pad(allPass + ' / ' + allTotal, 14) + '');

  /* ---------------- 失败详情 ---------------- */
  if (bad) {
    console.log('');
    console.log('==========================================================');
    console.log('  失败详情');
    console.log('==========================================================');
    for (const r of results) {
      if (r.status === 'ok') continue;
      console.log('');
      console.log('  ✗ ' + r.name + '  (' + r.file + ')  状态：' + r.status);
      if (r.spawnError) console.log('    启动失败：' + r.spawnError);
      const fl = pickFailLines(r.raw);
      if (fl.length) fl.forEach(l => console.log('    ' + l));
      else r.raw.replace(/\s+$/, '').split(/\r?\n/).slice(-25).forEach(l => console.log('    ' + l));
    }
    console.log('');
    console.log('  结果：有 ' + bad + ' 个用例未通过');
    console.log('');
    process.exit(1);
  }

  console.log('');
  console.log('  结果：' + results.length + ' 个用例全部通过，共 ' + allPass + ' 项断言');
  console.log('');
  process.exit(0);
}

main();

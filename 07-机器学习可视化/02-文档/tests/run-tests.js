/**
 * 算法层测试总控
 * ============================================================================
 * 用法： node run-tests.js
 * 作用： 依次跑四份案例脚本，汇总通过 / 失败数，任一份失败就整体退出码非 0。
 *        完整输出同时写进 algo-report.txt，方便随文档一起交付。
 * ----------------------------------------------------------------------------
 * 为什么用 require 而不是开子进程：
 *   一开始照搬了另一套脚本的写法，用 child_process.spawnSync(process.execPath, …)
 *   逐个开子进程跑。在本机 Windows 上全部失败，退出码 null，
 *   错误是 `EBUSY: spawnSync …\node.exe` —— node.exe 自己还开着，
 *   没法再 spawn 一份自己。改成 require 之后：
 *     · 不再依赖子进程，也不会踩 EBUSY；
 *     · 顺便能在同一进程里把四份输出完整抓下来写进报告文件。
 *   代价是四份脚本共享一个进程 —— 所以每份脚本都保证「被 require 时绝不 exit」，
 *   并且各自用独立的 vm 沙箱装引擎，一个引擎炸了不会污染别的引擎的结论。
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const nodePath = require('path');

const HERE = __dirname;
const CASES = [
  ['梯度下降    grad.js', 'case-grad.js'],
  ['神经网络    nn.js', 'case-nn.js'],
  ['卷积网络    conv.js', 'case-conv.js'],
  ['经典算法    classic.js', 'case-classic.js']
];

const HEAD = '════════════════════════════════════════════════════════════';
console.log(HEAD);
console.log('  机器学习可视化 · 算法层验证');
console.log(HEAD);

/* 把四份脚本各自的输出原样抓下来，以便写进报告文件 */
const captured = [];
const origLog = console.log;
console.log = function () {
  const line = Array.prototype.map.call(arguments, String).join(' ');
  captured.push(line);
  origLog.apply(console, arguments);
};

let totalPass = 0, totalFail = 0;
const broke = [];
const t0 = Date.now();

for (const [label, file] of CASES) {
  captured.push('', '#'.repeat(66), '# ' + label + '  (' + file + ')', '#'.repeat(66));
  try {
    const mod = require(nodePath.join(HERE, file));
    totalPass += mod.pass;
    totalFail += mod.fail;
    origLog('\n── ' + label + '　通过 ' + mod.pass + '，失败 ' + mod.fail +
            (mod.fail ? '  ✘' : '  ✔'));
  } catch (e) {
    broke.push(label + '（脚本抛错：' + e.message + '）');
    origLog('\n── ' + label + '  ✘ 脚本抛错：' + e.message);
    captured.push('!! 脚本抛错：' + e.message);
    captured.push((e.stack || '').split('\n').slice(0, 8).join('\n'));
  }
}

const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log('\n' + HEAD);
console.log('  合计：通过 ' + totalPass + '，失败 ' + totalFail + '　用时 ' + secs + ' 秒');
if (broke.length) broke.forEach(b => console.log('  ✘ ' + b));
console.log(HEAD);

const report = ['  机器学习可视化 · 算法层验证（完整记录）', '']
  .concat(captured)
  .concat(['', HEAD,
           '  合计：通过 ' + totalPass + '，失败 ' + totalFail + '　用时 ' + secs + ' 秒',
           HEAD])
  .concat(broke.map(b => '  ✘ ' + b));

const outPath = nodePath.join(HERE, 'algo-report.txt');
fs.writeFileSync(outPath, report.join('\n') + '\n', 'utf8');
console.log('  完整记录已写入 algo-report.txt（' + report.join('\n').length + ' 字符）');

process.exit(totalFail || broke.length ? 1 : 0);

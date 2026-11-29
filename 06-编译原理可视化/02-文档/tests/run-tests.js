/**
 * 算法层测试总控
 * ============================================================================
 * 用法： node run-tests.js
 * 作用： 依次跑四份案例脚本，汇总通过 / 失败数，任一份失败就整体退出码非 0。
 * ----------------------------------------------------------------------------
 * 四份脚本各自在独立的 Node 进程里跑，各自建自己的 vm 沙箱 ——
 * 一个引擎炸了不会把别的引擎的结论污染掉。
 * ============================================================================
 */
'use strict';

const nodePath = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const CASES = [
  ['词法分析      lex.js', 'case-lex.js'],
  ['语法分析      parse.js', 'case-parse.js'],
  ['中间代码与优化 ir.js', 'case-ir.js'],
  ['运行时与代码生成 codegen.js', 'case-codegen.js']
];

console.log('════════════════════════════════════════════════════════════');
console.log('  编译原理可视化 · 算法层验证');
console.log('════════════════════════════════════════════════════════════');

let totalPass = 0, totalFail = 0, broke = [];
const t0 = Date.now();

for (const [label, file] of CASES) {
  const r = spawnSync(process.execPath, [nodePath.join(HERE, file)], { encoding: 'utf8' });
  const out = (r.stdout || '') + (r.stderr || '');
  const m = out.match(/通过\s*(\d+)\s*[，,]\s*失败\s*(\d+)/);
  if (!m) {
    broke.push(label + '（没跑到汇总行，退出码 ' + r.status + '）');
    console.log('\n── ' + label + '  ✘ 未能解析汇总');
    console.log(out.split('\n').slice(-14).join('\n'));
    continue;
  }
  const pass = Number(m[1]), fail = Number(m[2]);
  totalPass += pass; totalFail += fail;
  console.log('\n── ' + label + '　通过 ' + pass + '，失败 ' + fail +
    (fail ? '  ✘' : '  ✔'));
}

console.log('\n════════════════════════════════════════════════════════════');
console.log('  合计：通过 ' + totalPass + '，失败 ' + totalFail +
  '　用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒');
if (broke.length) broke.forEach(b => console.log('  ✘ ' + b));
console.log('════════════════════════════════════════════════════════════');

process.exit(totalFail || broke.length ? 1 : 0);

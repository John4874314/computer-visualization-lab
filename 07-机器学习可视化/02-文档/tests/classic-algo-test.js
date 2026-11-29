/* 算法层自动化测试：把 classic.js 放进 vm 沙箱，跑完全部算例并核对帧自检
   源码路径用相对定位，脚本搬到哪台机器都能直接跑。 */
var fs = require('fs'), path = require('path'), vm = require('vm');

var SRC = path.join(__dirname, '..', '..', '01-源码', 'js', 'algorithms', 'classic.js');
var src = fs.readFileSync(SRC, 'utf8');
var sandbox = { console: console };
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'classic.js' });

var E = sandbox.CpClassicEngine;
if (!E) { console.log('!! 未导出 CpClassicEngine'); process.exit(1); }

var keys = E.listKeys();
var TOT = 0, SKIP = 0, FAIL = 0, FRAMES = 0;
var rows = [];
var fails = [];

keys.forEach(function (k) {
  var r = E.run(k, {});
  var n = 0, s = 0, f = 0;
  r.frames.forEach(function (fr) {
    fr.inv.forEach(function (iv) {
      if (iv.skip) { s++; return; }
      n++;
      if (!iv.ok) { f++; if (fails.length < 40) fails.push(k + ' 帧' + fr.i + '(' + fr.phase + ') ' + iv.name + ' —— ' + iv.msg); }
    });
  });
  TOT += n; SKIP += s; FAIL += f; FRAMES += r.frames.length;
  rows.push({
    key: k, name: r.name, frames: r.frames.length, checks: n, skip: s, fail: f,
    params: r.paramText, last: r.frames[r.frames.length - 1].phase
  });
});

console.log('=== 逐算例 ===');
console.log('算例'.padEnd(18) + '帧'.padStart(4) + '检查'.padStart(6) + '跳过'.padStart(6) + '失败'.padStart(6) + '  ' + '参数');
rows.forEach(function (x) {
  console.log(x.key.padEnd(18) + String(x.frames).padStart(4) + String(x.checks).padStart(6) +
              String(x.skip).padStart(6) + String(x.fail).padStart(6) + '  ' + x.params);
});
console.log('');
console.log('合计：' + keys.length + ' 个算例 / ' + FRAMES + ' 帧 / ' +
            TOT + ' 条检查 / ' + SKIP + ' 条跳过 / ' + FAIL + ' 条失败');
if (fails.length) {
  console.log('\n=== 失败明细（前 40 条）===');
  fails.forEach(function (s) { console.log('  ' + s); });
}

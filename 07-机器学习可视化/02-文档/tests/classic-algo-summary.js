/* 语义核对：不看自检，只看「结果对不对、符合不符合教学预期」
   源码路径用相对定位，脚本搬到哪台机器都能直接跑。 */
var fs = require('fs'), path = require('path'), vm = require('vm');
var SRC = path.join(__dirname, '..', '..', '01-源码', 'js', 'algorithms', 'classic.js');
var src = fs.readFileSync(SRC, 'utf8');
var sb = { console: console }; vm.createContext(sb);
vm.runInContext(src, sb, { filename: 'classic.js' });
var E = sb.CpClassicEngine;
function f(v, d) { return Number(v).toFixed(d === undefined ? 4 : d); }
function lastFrames(r) { return r.frames[r.frames.length - 1]; }
/* 按引擎类型取算例 key，而不是把 key 名硬编码在脚本里。
   早先这里写死了 ['knnMoons1', 'knnMoons5', ...]，但这两个 key 根本不存在
   （实际叫 knnNoise1 / knnNoise5），于是脚本跑到 KNN 那一段直接抛
   「未知算例：knnMoons1」崩掉，后面的逻辑回归一整段从没跑出来过，
   留下了一个截断在崩溃现场的 txt。改成按 engine 过滤之后，
   算例被增删改都不会再让脚本莫名断在半路。 */
function keysOf(eng) {
  return E.listKeys().filter(function (k) { return E.PRESETS[k].engine === eng; });
}
console.log('算例分派：K-means ' + keysOf('kmeans').length + ' 个 / 决策树 ' +
            keysOf('tree').length + ' 个 / KNN ' + keysOf('knn').length +
            ' 个 / 逻辑回归 ' + keysOf('logreg').length + ' 个\n');

console.log('=== K-means：目标函数与收敛 ===');
console.log('算例'.padEnd(12) + '帧'.padStart(4) + '轮'.padStart(4) + '收敛'.padStart(6) +
            '末目标函数'.padStart(13) + '各簇点数');
keysOf('kmeans').forEach(function (k) {
  var r = E.run(k, {}); var L = lastFrames(r);
  console.log(k.padEnd(12) + String(r.frames.length).padStart(4) +
              String(L.it).padStart(4) + String(L.converged).padStart(6) +
              f(L.inertia, 4).padStart(13) + '  [' + L.count + ']');
});

console.log('\n=== 决策树：每个节点选了什么特征 ===');
keysOf('tree').forEach(function (k) {
  var r = E.run(k, {});
  var picks = r.frames.filter(function (x) { return x.phase === 'node'; }).map(function (x) {
    return x.featNames[x.chosen] + '(增益' + f(x.chosenGain, 4) + ')';
  });
  var L = lastFrames(r);
  console.log(k.padEnd(18) + '节点数' + L.nodeCount + ' 叶' + L.leafCount +
              ' 深' + L.treeDepth + ' | ' + picks.join(' → '));
});

console.log('\n=== 决策树：蘑菇表在根节点上各特征的增益（斑点应为 0）===');
var rm = E.run('treeMushroom', {});
var root = rm.frames.filter(function (x) { return x.phase === 'node'; })[0];
root.candidates.forEach(function (c) {
  console.log('  ' + c.featName.padEnd(6) + ' 基准 ' + f(c.base, 6) +
              '  加权 ' + f(c.weighted, 6) + '  增益 ' + f(c.gain, 6) +
              (c.feat === root.chosen ? '   ← 选中' : ''));
});

console.log('\n=== KNN：边界「碎不碎」（相邻格异类的比例）===');
keysOf('knn').forEach(function (k) {
  var r = E.run(k, {}); var L = lastFrames(r); var g = L.grid, N = L.gridN;
  var diff = 0, tot = 0;
  for (var j = 0; j < N; j++) for (var i = 0; i < N; i++) {
    if (i + 1 < N) { tot++; if (g[j][i] !== g[j][i + 1]) diff++; }
    if (j + 1 < N) { tot++; if (g[j][i] !== g[j + 1][i]) diff++; }
  }
  console.log(k.padEnd(14) + 'K=' + L.K + '  边界占比 ' + f(diff / tot * 100, 2) + '%');
});

console.log('\n=== 逻辑回归：损失与准确率 ===');
console.log('算例'.padEnd(12) + '末损失'.padStart(10) + '  相对 ln2'.padStart(10) +
            '  准确率'.padStart(9) + '   |w|');
keysOf('logreg').forEach(function (k) {
  var r = E.run(k, {}); var L = lastFrames(r);
  var wn = Math.sqrt(L.w.reduce(function (a, v) { return a + v * v; }, 0));
  console.log(k.padEnd(12) + f(L.loss, 6).padStart(10) +
              f(L.loss / Math.LN2, 4).padStart(10) +
              f(L.accuracy * 100, 1).padStart(9) + '%  ' + f(wn, 4));
});

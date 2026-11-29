/**
 * 内存布局可视化 —— 算法层测试套件
 * ============================================================
 * 用 Node + vm 直接加载算法文件（不依赖浏览器），验证：
 *   一、结构体布局：按 x86-64 LP64 的真实对齐规则对账
 *   二、堆分配器：三种策略确实有区别、合并只能吃掉紧邻块
 *   三、地址空间：堆栈相向增长的碰撞点
 *
 * 关键定量结论：
 *   {char a; int b; char c;}            = 12 字节，填充 6
 *   {int b; char a; char c;}            = 8 字节，填充 2   ← 重排省 4 字节
 *   {char tag; double v; int c; char f;} = 24 字节
 *   {void* next; int key;}               = 16 字节（不是 12）
 *   {char a; int b; char c;} pack(1)     = 6 字节，零填充
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ALGO_DIR = path.resolve(__dirname, '../../01-源码/js/algorithms');

/* ---------- 测试框架 ---------- */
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
function approx(a, b, eps) { return Math.abs(a - b) < (eps || 1e-9); }
function section(t) {
  console.log('\n' + '='.repeat(60));
  console.log(t);
  console.log('='.repeat(60));
}

const sb = {
  window: {}, console, Math, JSON, Array, Object, String, Number,
  isNaN, parseInt, parseFloat, Infinity, Set, Map, Boolean, Error, RegExp
};
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(
  fs.readFileSync(path.join(ALGO_DIR, 'memory.js'), 'utf8'),
  sb, { filename: 'memory.js' }
);
const M = sb.window.MemoryAlgorithms;

/** 便捷：[[名字, 类型], ...] -> layoutStruct 结果 */
function lay(pairs, pack) {
  return M.layoutStruct(pairs.map(function (p) {
    return M.resolveField(p[0], p[1]);
  }), pack);
}

/* ============================================================
   一、结构体布局
   ============================================================ */
section('一、结构体布局（x86-64 LP64）');

(function () {
  const s = lay([['a', 'char'], ['b', 'int'], ['c', 'char']]);

  check('char/int/char = 12 字节', s.size === 12, String(s.size));
  check('对齐值为 4', s.align === 4, String(s.align));
  check('a 在 offset 0', s.pieces[0].offset === 0);
  check('b 在 offset 4', s.pieces[2].offset === 4, String(s.pieces[2].offset));
  check('c 在 offset 8', s.pieces[3].offset === 8, String(s.pieces[3].offset));

  /* 手算：a 占 1 字节（offset 0-0），b 要对齐 4 所以补 3（offset 1-3），
     b 占 4（offset 4-7），c 占 1（offset 8），
     总长 9 但要凑到 align 4 的倍数 → 补 3 到 12。
     合计填充 = 3 + 3 = 6。 */
  check('填充共 6 字节（前 3 + 尾 3）', s.padSum === 6, String(s.padSum));
  check('字段实占 6 字节', s.fieldSum === 6, String(s.fieldSum));
  check('填充率 50%', approx(s.waste, 0.5), (s.waste * 100).toFixed(1) + '%');
})();

(function () {
  const s = lay([['b', 'int'], ['a', 'char'], ['c', 'char']]);

  check('int/char/char = 8 字节', s.size === 8, String(s.size));
  check('重排后只填 2 字节', s.padSum === 2, String(s.padSum));
  check('重排省下 4 字节', lay([['a', 'char'], ['b', 'int'], ['c', 'char']]).size - s.size === 4);
  check('重排后填充率降到 25%', approx(s.waste, 0.25), (s.waste * 100).toFixed(1) + '%');

  /* 这是本项目的核心结论：同样三个字段，换个顺序就省 4 字节。
     1000 万个这样的结构体就是 40 MB。 */
})();

(function () {
  const s = lay([['tag', 'char'], ['value', 'double'], ['count', 'int'], ['flag', 'char']]);

  check('char/double/int/char = 24 字节', s.size === 24, String(s.size));
  check('对齐值为 8（由 double 决定）', s.align === 8, String(s.align));
  check('value 在 offset 8', s.pieces[2].offset === 8, String(s.pieces[2].offset));
  check('count 在 offset 16', s.pieces[3].offset === 16, String(s.pieces[3].offset));
  check('flag 在 offset 20', s.pieces[4].offset === 20, String(s.pieces[4].offset));
  check('填充 10 字节', s.padSum === 10, String(s.padSum));
})();

(function () {
  const s = lay([['next', 'ptr'], ['key', 'int']]);

  /* 指针 8 字节，int 4 字节，加起来 12，但结构体对齐是 8，
     所以总大小必须是 8 的倍数 → 补到 16。
     这就是「链表节点其实占 16 字节」的原因。 */
  check('ptr/int = 16 字节而非 12', s.size === 16, String(s.size));
  check('末尾补 4 字节', s.padSum === 4, String(s.padSum));
  check('对齐 8', s.align === 8);
})();

(function () {
  const s = lay([['s', 'short'], ['c', 'char'], ['i', 'int']]);

  check('short/char/int = 8 字节', s.size === 8, String(s.size));
  check('s 在 0、c 在 2、i 在 4',
    s.pieces[0].offset === 0 && s.pieces[1].offset === 2 && s.pieces[3].offset === 4,
    s.pieces.map(function (p) { return p.name + '@' + p.offset; }).join(','));
  check('填充 1 字节（c 后面的空洞）', s.padSum === 1, String(s.padSum));
})();

/* ---------- pack(n) ---------- */
(function () {
  const base = [['a', 'char'], ['b', 'int'], ['c', 'char']];

  const p1 = lay(base, 1);
  check('pack(1) 压缩到 6 字节', p1.size === 6, String(p1.size));
  check('pack(1) 零填充', p1.padSum === 0);
  check('pack(1) 对齐为 1', p1.align === 1);

  const p2 = lay(base, 2);
  check('pack(2) = 8 字节', p2.size === 8, String(p2.size));
  check('pack(2) 填充 2', p2.padSum === 2, String(p2.padSum));

  const p4 = lay(base, 4);
  check('pack(4) 等价于无 pack（12 字节）', p4.size === 12, String(p4.size));
})();

/* ---------- 预设完整性 ---------- */
(function () {
  check('预设结构体 5 组', M.STRUCT_PRESETS.length === 5);
  let allOk = true;
  M.STRUCT_PRESETS.forEach(function (p) {
    const r = lay(p.fields.map(function (f) { return [f.name, f.type]; }));
    if (!(r.size > 0 && r.size % r.align === 0)) allOk = false;
  });
  check('所有预设的总大小都是对齐值的倍数', allOk);
})();

/* ============================================================
   二、堆分配器
   ============================================================ */
section('二、堆分配器');

(function () {
  /* 基础不变量 */
  const h = M.createHeap(100);
  const r1 = M.heapAlloc(h, 30, 'first');

  check('分配成功', r1.ok === true);
  check('首次分配落在 0', r1.chunk.offset === 0, String(r1.chunk.offset));
  check('剩余空闲 70', M.fragmentation(h).totalFree === 70, String(M.fragmentation(h).totalFree));

  const r2 = M.heapAlloc(h, 30, 'first');
  check('第二次接在后面 offset 30', r2.chunk.offset === 30, String(r2.chunk.offset));

  /* 释放第一块。它右边是 #2（offset 30-59）还在用，
     左边没有空闲块 —— 所以合并不了，空闲块数仍是 2。
     这条测试要证明的是「合并只能吃掉紧邻的空闲块」。 */
  const f = M.heapFree(h, r1.chunk.id);
  check('释放成功', f.ok === true);
  check('释放后是 2 个空闲块（被活块隔开）',
    M.fragmentation(h).freeBlocks === 2, String(M.fragmentation(h).freeBlocks));
  check('总空闲仍是 70', M.fragmentation(h).totalFree === 70);
  check('最大空闲块 40（offset 60-99）', M.fragmentation(h).maxFree === 40,
    String(M.fragmentation(h).maxFree));
})();

(function () {
  /* 相邻空闲块必须合并 */
  const h = M.createHeap(100);
  const a = M.heapAlloc(h, 30, 'first').chunk.id;
  const b = M.heapAlloc(h, 30, 'first').chunk.id;

  M.heapFree(h, a);
  M.heapFree(h, b);

  check('释放两个相邻块后合并成 1 个',
    M.fragmentation(h).freeBlocks === 1, String(M.fragmentation(h).freeBlocks));
  /* 原有 40 空闲（offset 60-99）+ 新释放的 60（offset 0-59）= 100。 */
check('合并后总空闲 100', M.fragmentation(h).totalFree === 100, String(M.fragmentation(h).totalFree));
  /* 释放 #1(0-29) 与 #2(30-59) 后，它们先互相合并成 0-59，
   再与本来就空闲的 60-99 相邻合并 → 整块 0-99 全部空闲。
   所以是 1 块、100 字节 —— 这说明合并是「连锁」的。 */
check('合并后只剩 1 块', M.fragmentation(h).freeBlocks === 1, String(M.fragmentation(h).freeBlocks));
check('合并后最大空闲 100（整块都空了）', M.fragmentation(h).maxFree === 100, String(M.fragmentation(h).maxFree));
})();

(function () {
  /* 分配失败 */
  const h = M.createHeap(50);
  const r = M.heapAlloc(h, 100, 'first');

  check('空间不足时返回失败', r.ok === false);
  check('失败时带错误说明', typeof r.error === 'string' && r.error.length > 0);
  check('失败计数 +1', h.failCount === 1, String(h.failCount));
  check('失败不改动空闲链表', M.fragmentation(h).totalFree === 50);

  /* 释放不存在的 id */
  const bad = M.heapFree(h, 999);
  check('释放不存在的块返回失败', bad.ok === false);
})();

(function () {
  /* 精确填满 */
  const h = M.createHeap(100);
  const r = M.heapAlloc(h, 100, 'first');
  check('刚好填满时成功', r.ok === true);
  check('填满后没有空闲块', M.fragmentation(h).freeBlocks === 0);
  check('利用率 100%', approx(M.fragmentation(h).utilization, 1));

  const r2 = M.heapAlloc(h, 1, 'first');
  check('填满后再分配 1 字节失败', r2.ok === false);
})();

/* ---------- 三种策略必须真的不同 ---------- */
(function () {
  /* 这是本轮最重要的一条：验证演示脚本有区分度。
     脚本分配 100 / 20 / 50 / 20 / 300，再释放 100、50、300 三个块，
     造出三个大小递减排布的洞（100 / 50 / 300），
     然后用一个 40 字节的请求去区分：
       first → 第一个洞 100（offset 0）
       best  → 最小的够用洞 50（offset 120）
       worst → 最大的洞 300（offset 190） */

  /* 探针已经在脚本里了，所以这里**不再额外分配一次** ——
     第一版多分配了一次，导致拿到的 offset 是 40/160/230 而不是 0/120/190。 */
  function probe(strategy) {
    const h = M.createHeap(1000);
    const ids = [];
    let probeOffset = -1;

    M.HEAP_SCRIPT.forEach(function (st) {
      if (st.op === 'alloc') {
        const r = M.heapAlloc(h, st.size, strategy);
        if (r.ok) {
          ids.push(r.chunk.id);
          /* 脚本最后一条就是探针（size === 40 且带 probe 标记）。
             按 size 匹配即可 —— 脚本里只有它是 40 字节。 */
          if (st.size === M.HEAP_PROBE_SIZE) {
            probeOffset = r.chunk.offset;
          }
        }
      } else {
        M.heapFree(h, ids[st.index]);
      }
    });
    return probeOffset;
  }

  const first = probe('first');
  const best = probe('best');
  const worst = probe('worst');

  console.log('  first=' + first + '  best=' + best + '  worst=' + worst);

  check('first 落在第一个洞（offset 0）', first === 0, String(first));
  check('best 落在最小的够用洞（offset 120）', best === 120, String(best));
  check('worst 落在最大的洞（offset 190）', worst === 190, String(worst));
  check('三种策略结果互不相同', first !== best && best !== worst && first !== worst,
    first + '/' + best + '/' + worst);
})();

(function () {
  /* 跑完整脚本后三种策略的堆状态也应当不同 */
  const states = ['first', 'best', 'worst'].map(function (s) {
    const r = M.runHeapScript(s, 1000);
    return r.heap.free.map(function (b) { return b.offset + '+' + b.size; }).join(',');
  });
  check('三种策略跑完后的空闲链表不全相同',
    !(states[0] === states[1] && states[1] === states[2]),
    states.join(' | '));

  /* 至少 worst 与 best 不同（worst 的语义就是「有别于其他」） */
  check('worst 与 best 的堆状态不同', states[1] !== states[2],
    states[1] + ' vs ' + states[2]);
})();

/* ---------- 碎片率定义 ---------- */
(function () {
  const h = M.createHeap(100);
  M.heapAlloc(h, 20, 'first');  /* 0-19 */
  M.heapAlloc(h, 20, 'first');  /* 20-39 */
  M.heapAlloc(h, 20, 'first');  /* 40-59 */
  M.heapFree(h, 2);             /* 空出 20-39 */

  const st = M.fragmentation(h);
  check('空闲两块：20-39 与 60-99', st.freeBlocks === 2, String(st.freeBlocks));
  check('总空闲 60', st.totalFree === 60, String(st.totalFree));
  check('最大空闲 40', st.maxFree === 40, String(st.maxFree));
  check('碎片率 = 1 - 40/60 = 33.3%', approx(st.frag, 1 / 3, 1e-9),
    (st.frag * 100).toFixed(1) + '%');
  /* 分配了 3 块共 60 字节，释放 1 块后活着的是 2 块 = 40 字节。 */
check('利用率 = 40/100（释放后只剩 2 块活着）', approx(st.utilization, 0.4), st.utilization.toFixed(2));

  /* 完全连续时碎片率为 0 */
  const clean = M.createHeap(100);
  M.heapAlloc(clean, 40, 'first');
  check('单一空闲块时碎片率为 0', M.fragmentation(clean).frag === 0);
})();

/* ============================================================
   三、地址空间
   ============================================================ */
section('三、地址空间');

(function () {
  check('五个可增长段之外还有静态段', M.SEGMENTS.length === 7, String(M.SEGMENTS.length));

  const byId = {};
  M.SEGMENTS.forEach(function (s) { byId[s.id] = s; });

  check('有代码段 text', !!byId.text);
  check('有栈 stack', !!byId.stack);
  check('有堆 heap', !!byId.heap);
  check('栈向低地址增长', byId.stack.dir === 'down');
  check('堆向高地址增长', byId.heap.dir === 'up');
  check('栈在最高地址（base 最大）',
    byId.stack.base >= Math.max.apply(null, M.SEGMENTS.map(function (s) { return s.base; })));
})();

(function () {
  const g0 = M.growthCollision(0, 0);
  check('初始状态不碰撞', g0.collide === false);
  check('初始间隙为正', g0.gap > 0);
  check('初始间隙约 2 GB',
    g0.gap > 2.0e9 && g0.gap < 2.2e9, (g0.gap / 1e9).toFixed(2) + ' GB');

  /* 堆顶 = 0x00426000 + heapUsed，栈底 = 0x7fff0000 - stackUsed
     两者相加要超过 0x7fff0000 - 0x00426000 = 0x7FBCA000 ≈ 2.14 GB 才撞上 */
  const g1 = M.growthCollision(0x40000000, 0x40000000);   /* 各 1 GB */
  check('各增长 1 GB 后碰撞', g1.collide === true, String(g1.gap));
  check('碰撞时间隙 <= 0', g1.gap <= 0);

  const g2 = M.growthCollision(0x10000000, 0x10000000);   /* 各 256 MB */
  check('各增长 256 MB 时不碰撞', g2.collide === false, String(g2.gap));

  /* 只堆增长到底 */
  const g3 = M.growthCollision(0x7FBCA000, 0);
  check('堆独占全部间隙时刚好碰撞', g3.collide === true, String(g3.gap));
})();

(function () {
  check('hex32 输出 10 字符', M.hex32(0x00426000).length === 10, M.hex32(0x00426000));
  check('hex32(0) = 0x00000000', M.hex32(0) === '0x00000000', M.hex32(0));
  check('hex32 处理大数', M.hex32(0x7fff0000) === '0x7fff0000', M.hex32(0x7fff0000));
})();

/* ---------- 类型表 ---------- */
(function () {
  check('char 1 字节', M.TYPES.char.size === 1);
  check('int 4 字节', M.TYPES.int.size === 4);
  check('long 8 字节（LP64）', M.TYPES.long.size === 8);
  check('指针 8 字节（64 位）', M.TYPES.ptr.size === 8);
  check('double 8 字节', M.TYPES.double.size === 8);
  check('每种类型的 size 都是 align 的倍数',
    Object.keys(M.TYPES).every(function (k) {
      return M.TYPES[k].size % M.TYPES[k].align === 0;
    }));
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(60));
console.log('测试结果：' + pass + ' 通过，' + fail + ' 失败');
console.log('='.repeat(60));

if (fail > 0) {
  console.log('\n失败项：');
  failures.forEach(function (f, i) { console.log('  ' + (i + 1) + '. ' + f); });
  process.exit(1);
} else {
  console.log('\n全部通过 ✓');
  process.exit(0);
}

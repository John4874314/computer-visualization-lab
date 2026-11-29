/**
 * 内存布局可视化 —— 布局与分配引擎
 * ============================================================
 * 设计要点
 * ------------------------------------------------------------
 * 1. 与项目一（算法）严格分工。01 讲「选哪个算法」，本项目讲
 *    「数据在内存里占几个字节、排在哪儿、为什么这么排」。
 *    同一个结构体，换个字段顺序就从 12 字节变 8 字节 —— 这是 01 不会回答的问题。
 *
 * 2. 三个模块都是**真算**，不是示意：
 *    (a) 结构体布局：按真实对齐规则逐字段排布，sizeof 与每个 padding 都能对上 C
 *    (b) 堆分配器：空闲链表 + 三种策略（首次/最佳/最坏适配），碎片率可量化
 *    (c) 地址空间：五段分区，栈与堆相向增长，能算出碰撞点
 *
 * 3. 对齐规则的依据：每个字段对齐到 min(自身对齐, 打包值)，
 *    结构体整体对齐到「最大字段对齐」，末尾可能补 tail padding。
 */
(function (global) {
  'use strict';

  /* ============================================================
     一、类型表（x86-64 LP64 模型）
     ============================================================ */

  var TYPES = {
    char: { size: 1, align: 1, c: 'char' },
    short: { size: 2, align: 2, c: 'short' },
    int: { size: 4, align: 4, c: 'int' },
    long: { size: 8, align: 8, c: 'long' },
    ptr: { size: 8, align: 8, c: 'void *' },
    double: { size: 8, align: 8, c: 'double' },
    float: { size: 4, align: 4, c: 'float' }
  };

  /* ============================================================
     二、结构体布局
     ============================================================ */

  /**
   * 按真实对齐规则排布一个结构体。
   *
   * 规则（C 标准 + 各 ABI 的实际做法）：
   *   1. 每个字段必须放在「自身对齐值」的整数倍偏移上
   *   2. 字段之间不足处补 padding
   *   3. 结构体总大小必须对齐到「最大字段对齐值」的整数倍（末尾 tail padding）
   *
   * @param {Array} fields  [{name, type, size, align}]
   * @param {number} pack   打包值（#pragma pack(n)），默认 8
   */
  function layoutStruct(fields, pack) {
    var packVal = pack || 8;
    var offset = 0;
    var pieces = [];
    var maxAlign = 1;
    var fieldSum = 0;
    var padSum = 0;

    fields.forEach(function (f) {
      var al = Math.min(f.align, packVal);
      if (al > maxAlign) maxAlign = al;

      /* 前置补齐：让 offset 落在 al 的整数倍 */
      var pad = (al - (offset % al)) % al;
      if (pad > 0) {
        pieces.push({
          kind: 'pad',
          name: 'padding',
          offset: offset,
          size: pad,
          reason: '为了把 ' + f.name + ' 对齐到 ' + al + ' 字节'
        });
        offset += pad;
        padSum += pad;
      }

      pieces.push({
        kind: 'field',
        name: f.name,
        type: f.type,
        offset: offset,
        size: f.size,
        align: al
      });
      offset += f.size;
      fieldSum += f.size;
    });

    /* 末尾补齐：总大小要对齐到最大对齐 */
    var tail = (maxAlign - (offset % maxAlign)) % maxAlign;
    if (tail > 0) {
      pieces.push({
        kind: 'pad',
        name: 'tail padding',
        offset: offset,
        size: tail,
        reason: '让总大小成为 ' + maxAlign + ' 的整数倍，这样数组里每个元素都自然对齐'
      });
      offset += tail;
      padSum += tail;
    }

    return {
      pieces: pieces,
      size: offset,
      align: maxAlign,
      fieldSum: fieldSum,
      padSum: padSum,
      /** 填充占了多少百分比 —— 这是「浪费」的直接量化 */
      waste: offset > 0 ? padSum / offset : 0,
      pack: packVal
    };
  }

  /** 把类型名解析成 {size, align}，也接受直接给 size */
  function resolveField(name, type) {
    var t = TYPES[type];
    if (!t) throw new Error('未知类型：' + type);
    return { name: name, type: type, size: t.size, align: t.align };
  }

  /**
   * 预设结构体。第一组是经典的「同样字段、两种顺序」，
   * 用来演示「排一下顺序就能省 4 字节」。
   */
  var STRUCT_PRESETS = [
    {
      id: 'naive',
      name: '糟糕的排列：char / int / char',
      fields: [
        { name: 'a', type: 'char' },
        { name: 'b', type: 'int' },
        { name: 'c', type: 'char' }
      ]
    },
    {
      id: 'sorted',
      name: '重排后：int / char / char',
      fields: [
        { name: 'b', type: 'int' },
        { name: 'a', type: 'char' },
        { name: 'c', type: 'char' }
      ]
    },
    {
      id: 'mixed',
      name: '混合类型：char / double / int / char',
      fields: [
        { name: 'tag', type: 'char' },
        { name: 'value', type: 'double' },
        { name: 'count', type: 'int' },
        { name: 'flag', type: 'char' }
      ]
    },
    {
      id: 'node',
      name: '链表节点：ptr / int',
      fields: [
        { name: 'next', type: 'ptr' },
        { name: 'key', type: 'int' }
      ]
    },
    {
      id: 'packed',
      name: '激进打包：short / char / int',
      fields: [
        { name: 's', type: 'short' },
        { name: 'c', type: 'char' },
        { name: 'i', type: 'int' }
      ]
    }
  ];

  /* ============================================================
     三、堆分配器
     ============================================================ */

  /**
   * 一个极简的堆：一整块内存，用空闲链表管理。
   *
   * 分配策略：
   *   first  首次适配 —— 找到第一个够大的空闲块就用（快，但会产生小碎片）
   *   best   最佳适配 —— 找够大的块里最小的那个（碎得少，但慢）
   *   worst  最坏适配 —— 找最大的块（留下的大块更大，但会切碎大块）
   */
  function createHeap(totalSize) {
    return {
      total: totalSize,
      free: [{ offset: 0, size: totalSize }],
      allocated: [],
      nextId: 1,
      failCount: 0
    };
  }

  /** 在空闲链表里找合适的位置 */
  function findSlot(heap, size, strategy) {
    var best = -1;
    var bestSize = null;

    for (var i = 0; i < heap.free.length; i++) {
      var blk = heap.free[i];
      if (blk.size < size) continue;

      if (strategy === 'first') return i;

      if (strategy === 'best') {
        if (bestSize === null || blk.size < bestSize) { best = i; bestSize = blk.size; }
      } else { /* worst */
        if (bestSize === null || blk.size > bestSize) { best = i; bestSize = blk.size; }
      }
    }
    return best;
  }

  /** 分配一块，返回新的堆状态与这次分配的位置 */
  function heapAlloc(heap, size, strategy) {
    var idx = findSlot(heap, size, strategy || 'first');

    if (idx < 0) {
      heap.failCount++;
      return {
        ok: false,
        heap: heap,
        error: '没有足够大的空闲块（需要 ' + size + '，最大空闲 ' +
          maxFreeSize(heap) + '）'
      };
    }

    var blk = heap.free[idx];
    var addr = blk.offset;

    /* 从空闲块里切走 size，剩下的继续空闲 */
    if (blk.size === size) {
      heap.free.splice(idx, 1);
    } else {
      blk.offset += size;
      blk.size -= size;
    }

    var chunk = { id: heap.nextId++, offset: addr, size: size, alive: true };
    heap.allocated.push(chunk);

    return { ok: true, heap: heap, chunk: chunk, strategy: strategy };
  }

  /** 释放一块，并立即与相邻空闲块合并（这是真实分配器必须做的） */
  function heapFree(heap, id) {
    var idx = -1;
    for (var i = 0; i < heap.allocated.length; i++) {
      if (heap.allocated[i].id === id && heap.allocated[i].alive) { idx = i; break; }
    }
    if (idx < 0) return { ok: false, heap: heap, error: '找不到这块分配（id=' + id + '）' };

    var chunk = heap.allocated[idx];
    chunk.alive = false;

    /* 先插进空闲链表 */
    heap.free.push({ offset: chunk.offset, size: chunk.size });
    heap.free.sort(function (a, b) { return a.offset - b.offset; });

    /* 再扫一遍合并相邻块 —— 不合并的话碎片会迅速失控 */
    var merged = [];
    heap.free.forEach(function (b) {
      var last = merged[merged.length - 1];
      if (last && last.offset + last.size === b.offset) {
        last.size += b.size;
      } else {
        merged.push({ offset: b.offset, size: b.size });
      }
    });
    heap.free = merged;

    /* 已经释放的块从分配表里移掉，保持界面干净 */
    heap.allocated = heap.allocated.filter(function (c) { return c.alive; });

    return { ok: true, heap: heap, chunk: chunk };
  }

  function maxFreeSize(heap) {
    var m = 0;
    heap.free.forEach(function (b) { if (b.size > m) m = b.size; });
    return m;
  }

  /**
   * 碎片率。定义用「1 - 最大空闲块 / 总空闲」：
   * 总空闲很大但都是碎渣时，这个值趋近 1，正是我们想表达的「碎片」。
   */
  function fragmentation(heap) {
    var totalFree = 0;
    heap.free.forEach(function (b) { totalFree += b.size; });
    var maxFree = maxFreeSize(heap);
    var used = 0;
    heap.allocated.forEach(function (c) { if (c.alive) used += c.size; });

    return {
      freeBlocks: heap.free.length,
      totalFree: totalFree,
      maxFree: maxFree,
      used: used,
      utilization: heap.total > 0 ? used / heap.total : 0,
      frag: totalFree > 0 ? 1 - maxFree / totalFree : 0
    };
  }

  /**
   * 演示脚本：**刻意构造成能区分三种策略**。
   *
   * 第一版脚本没做到这一点 —— 三种策略的碎片率一模一样都是 37.5%，
   * 因为“第一个够大的洞”恰好就是“最小的够大的洞”，first 与 best 自然同解，
   * worst 又刚好没被触发。那样的脚本放在页面上什么都教不了。
   *
   * 现在的构造：造出三个大小递减排布的洞（100 / 50 / 300），
   * 然后用一个 40 字节的请求去区分它们：
   *
   *   first  → 落在第一个洞 100 里（把大洞切碎）
   *   best   → 落在最小的够用洞 50 里（最省）
   *   worst  → 落在最大的洞 300 里（留下 260，还能装下后续大请求）
   *
   * 三个结果互不相同 —— 这才叫“策略有区别”。
   */
  var HEAP_SCRIPT = [
    { op: 'alloc', size: 100 },   /* #1 将来会成为洞 A（100） */
    { op: 'alloc', size: 20 },    /* #2 挡板，防止 A 与 B 合并 */
    { op: 'alloc', size: 50 },    /* #3 将来成为洞 B（50） */
    { op: 'alloc', size: 20 },    /* #4 挡板 */
    { op: 'alloc', size: 300 },   /* #5 将来成为洞 C（300） */
    { op: 'free', index: 0 },     /* 释放 #1 → 洞 0+100 */
    { op: 'free', index: 2 },     /* 释放 #3 → 洞 120+50 */
    { op: 'free', index: 4 },     /* 释放 #5 → 洞 190+300（并与尾部合并成 190+810） */
    /* 关键：这一条必须留在脚本里。
       第一版把探针放在脚本外面单独跑，结果脚本本身跑完三种策略的状态
       完全一样 —— 因为分配阶段空闲链表永远只有尾部一块，
       三种策略没有选择的余地。探针才是唯一的分岔点。 */
    { op: 'alloc', size: 40, probe: true }
  ];

  /** 区分策略的那一次请求（页面上单独演示它落在哪儿） */
  var HEAP_PROBE_SIZE = 40;

  /** 跑一遍脚本，返回最终堆状态与碎片率 */
  function runHeapScript(strategy, totalSize) {
    var heap = createHeap(totalSize || 1000);
    var log = [];
    var ids = [];

    HEAP_SCRIPT.forEach(function (step, i) {
      if (step.op === 'alloc') {
        var r = heapAlloc(heap, step.size, strategy);
        if (r.ok) ids.push(r.chunk.id);
        log.push({
          index: i,
          op: 'alloc ' + step.size,
          ok: r.ok,
          error: r.error || null
        });
      } else {
        var target = ids[step.index];
        if (target !== undefined) {
          var f = heapFree(heap, target);
          log.push({
            index: i,
            op: 'free #' + target,
            ok: f.ok,
            error: f.error || null
          });
        }
      }
    });

    return {
      strategy: strategy,
      heap: heap,
      log: log,
      stats: fragmentation(heap)
    };
  }

  /* ============================================================
     四、地址空间
     ============================================================ */

  /**
   * 一个 64 位进程的典型地址空间（简化成可画的 32 位视图）。
   *
   * 真实的 x86-64 是 0x0000000000400000 起步、0x7fffffffffff 到顶，
   * 这里用 32 位数值只是为了好画好算，比例关系与实际一致。
   */
  var SEGMENTS = [
    {
      id: 'text', name: '代码段 .text', color: '#0f766e', dir: 'low',
      desc: '机器指令，只读可执行。同一程序的所有进程共享同一份物理页。',
      base: 0x00400000, size: 0x00010000, grows: false
    },
    {
      id: 'rodata', name: '只读数据 .rodata', color: '#0891b2', dir: 'low',
      desc: '字符串字面量、const 全局量。写它会触发段错误。',
      base: 0x00410000, size: 0x00008000, grows: false
    },
    {
      id: 'data', name: '已初始化数据 .data', color: '#0284c7', dir: 'low',
      desc: '初始化过的全局变量和静态变量，值来自可执行文件。',
      base: 0x00418000, size: 0x00006000, grows: false
    },
    {
      id: 'bss', name: '未初始化数据 .bss', color: '#6d28d9', dir: 'low',
      desc: '未初始化或初始化为 0 的全局变量。文件里不占空间，加载时清零。',
      base: 0x0041e000, size: 0x00008000, grows: false
    },
    {
      id: 'heap', name: '堆 heap', color: '#a16207', dir: 'up',
      desc: 'malloc / new 的地盘。向高地址增长，与栈相向而行。',
      base: 0x00426000, size: 0x00030000, grows: true
    },
    {
      id: 'mmap', name: '映射区 mmap', color: '#64748b', dir: 'up',
      desc: '动态库、文件映射、大块 malloc。夹在堆和栈之间。',
      base: 0x70000000, size: 0x00100000, grows: true
    },
    {
      id: 'stack', name: '栈 stack', color: '#be123c', dir: 'down',
      desc: '函数调用帧、局部变量。向低地址增长，默认上限 8 MB。',
      base: 0x7fff0000, size: 0x00020000, grows: true
    }
  ];

  /**
   * 堆与栈相向增长 —— 算它们什么时候撞上。
   *
   * 给定堆当前用了多少、栈当前用了多少，返回还剩多少余量。
   */
  function growthCollision(heapUsed, stackUsed) {
    var heapTop = 0x00426000 + heapUsed;
    var stackBottom = 0x7fff0000 - stackUsed;
    var gap = stackBottom - heapTop;

    return {
      heapTop: heapTop,
      stackBottom: stackBottom,
      gap: gap,
      collide: gap <= 0,
      /* 按当前速率能撑多久（假设每帧各长 X 字节） */
      message: gap <= 0
        ? '堆和栈已经撞上了 —— 这就是 stack overflow 的一种'
        : '堆顶 ' + hex32(heapTop) + '，栈底 ' + hex32(stackBottom) +
          '，中间还剩 ' + (gap / 1024).toFixed(1) + ' KB'
    };
  }

  function hex32(n) {
    return '0x' + (n >>> 0).toString(16).padStart(8, '0');
  }

  /* ============================================================
     五、导出
     ============================================================ */

  global.MemoryAlgorithms = {
    TYPES: TYPES,
    STRUCT_PRESETS: STRUCT_PRESETS,
    resolveField: resolveField,
    layoutStruct: layoutStruct,

    createHeap: createHeap,
    heapAlloc: heapAlloc,
    heapFree: heapFree,
    fragmentation: fragmentation,
    maxFreeSize: maxFreeSize,
    runHeapScript: runHeapScript,
    HEAP_SCRIPT: HEAP_SCRIPT,
    HEAP_PROBE_SIZE: HEAP_PROBE_SIZE,

    SEGMENTS: SEGMENTS,
    growthCollision: growthCollision,
    hex32: hex32
  };

})(typeof window !== 'undefined' ? window : globalThis);

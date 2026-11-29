/**
 * 操作系统核心机制模拟 —— 内存管理算法引擎
 * ============================================================
 * 包含两大部分：
 *
 * 一、连续分配方式的动态分区分配
 *     算法：首次适应 FF / 循环首次适应 NF / 最佳适应 BF / 最坏适应 WF
 *     配套：回收时的相邻空闲区合并、内存紧凑（拼接）
 *     产出帧：每一次分配 / 回收 / 紧凑后的内存快照
 *
 * 二、分页式虚拟存储的页面置换
 *     算法：FIFO / LRU / OPT / Clock（二次机会）
 *     产出帧：每一次页面访问后的物理块内容、是否缺页、换出了谁
 *
 * 帧结构与调度模块保持一致的设计哲学：算法只产出「状态」，
 * 渲染层自行决定怎么画，二者完全解耦。
 */
(function (global) {
  'use strict';

  /* ============================================================
     第一部分：动态分区分配
     ============================================================ */

  /** 建立一块初始全空闲的内存 */
  function createMemory(totalSize) {
    return [{ start: 0, size: totalSize, free: true, pid: null }];
  }

  /** 空闲分区总量 */
  function freeTotal(partitions) {
    return partitions.filter(function (p) { return p.free; })
                     .reduce(function (s, p) { return s + p.size; }, 0);
  }

  /** 最大的单个空闲分区大小（用于判断能否装入） */
  function maxFreeBlock(partitions) {
    var m = 0;
    partitions.forEach(function (p) { if (p.free && p.size > m) m = p.size; });
    return m;
  }

  /**
   * 按算法挑选可容纳 size 的空闲分区下标
   * @returns {number} 分区下标，找不到返回 -1
   */
  function pickBlock(partitions, size, algo, cursor) {
    var i, n = partitions.length;

    if (algo === 'bf') {
      /* 最佳适应：容量最小且能满足的 */
      var best = -1;
      for (i = 0; i < n; i++) {
        var p = partitions[i];
        if (p.free && p.size >= size) {
          if (best === -1 || p.size < partitions[best].size ||
              (p.size === partitions[best].size && p.start < partitions[best].start)) best = i;
        }
      }
      return best;
    }

    if (algo === 'wf') {
      /* 最坏适应：直接挑最大的空闲分区；若它都装不下则失败 */
      var worst = -1;
      for (i = 0; i < n; i++) {
        var q = partitions[i];
        if (q.free && (worst === -1 || q.size > partitions[worst].size)) worst = i;
      }
      if (worst !== -1 && partitions[worst].size >= size) return worst;
      return -1;
    }

    if (algo === 'nf') {
      /* 循环首次适应：从上次位置向后循环查找 */
      for (var k = 0; k < n; k++) {
        var idx = (cursor + k) % n;
        if (partitions[idx].free && partitions[idx].size >= size) return idx;
      }
      return -1;
    }

    /* 默认：首次适应——从低地址开始找第一个能满足的 */
    for (i = 0; i < n; i++) {
      if (partitions[i].free && partitions[i].size >= size) return i;
    }
    return -1;
  }

  /**
   * 分配内存
   * @returns {Object} { ok, partitions, cursor, note }
   */
  function allocate(partitions, size, pid, algo, cursor) {
    var parts = partitions.map(function (p) { return Object.assign({}, p); });
    var idx = pickBlock(parts, size, algo, cursor || 0);

    if (idx === -1) {
      return {
        ok: false, partitions: parts, cursor: cursor || 0,
        note: '分配失败：没有任何单个空闲分区能容纳 ' + size + ' KB' +
              '（空闲总量 ' + freeTotal(parts) + ' KB，但最大连续块只有 ' + maxFreeBlock(parts) + ' KB）'
      };
    }

    var blk = parts[idx];
    var note;
    if (blk.size === size) {
      blk.free = false; blk.pid = pid;
      note = '把整个 ' + blk.start + '~' + (blk.start + blk.size) + ' 分区（' + blk.size +
             ' KB）分配给 ' + pid + '，无剩余碎片';
    } else {
      /* 分割：前段给进程，后段留作空闲 */
      var rest = { start: blk.start + size, size: blk.size - size, free: true, pid: null };
      blk.size = size; blk.free = false; blk.pid = pid;
      parts.splice(idx + 1, 0, rest);
      note = '从 ' + blk.start + ' 处的 ' + (size + rest.size) + ' KB 空闲块中切出 ' + size +
             ' KB 给 ' + pid + '，剩余 ' + rest.size + ' KB 成为新空闲块';
    }

    /* 循环首次适应需要记住本次位置 */
    var newCursor = 0;
    if (algo === 'nf') newCursor = pickBlock(parts, size, 'nf', idx) === -1 ? 0 : (idx + 1) % parts.length;

    return { ok: true, partitions: parts, cursor: newCursor, note: note };
  }

  /** 回收进程占用的分区，并与相邻空闲区合并 */
  function freePartition(partitions, pid) {
    var parts = partitions.map(function (p) { return Object.assign({}, p); });
    var found = false;
    parts.forEach(function (p) {
      if (!p.free && p.pid === pid) { p.free = true; p.pid = null; found = true; }
    });
    if (!found) {
      return { ok: false, partitions: parts, note: '回收失败：未找到 ' + pid + ' 占用的分区' };
    }

    /* 相邻空闲分区合并 */
    var merged = [];
    parts.forEach(function (p) {
      var last = merged[merged.length - 1];
      if (last && last.free && p.free && last.start + last.size === p.start) {
        last.size += p.size;
      } else {
        merged.push(p);
      }
    });

    var freedCount = parts.length - merged.length;
    var note = '回收 ' + pid + ' 的内存，共 ' + freeTotal(merged) + ' KB 空闲';
    if (freedCount > 0) note += '，与相邻空闲区合并了 ' + freedCount + ' 次';

    return { ok: true, partitions: merged, note: note, merged: freedCount };
  }

  /** 内存紧凑：把所有占用区向低地址移动，把碎片拼成一个大空闲块 */
  function compact(partitions) {
    var used = partitions.filter(function (p) { return !p.free; })
                         .sort(function (a, b) { return a.start - b.start; });
    var parts = [];
    var cursor = 0;
    used.forEach(function (u) {
      parts.push({ start: cursor, size: u.size, free: false, pid: u.pid });
      cursor += u.size;
    });
    var total = partitions.reduce(function (s, p) { return s + p.size; }, 0);
    if (cursor < total) {
      parts.push({ start: cursor, size: total - cursor, free: true, pid: null });
    }
    return {
      ok: true, partitions: parts,
      note: '紧凑完成：所有作业上移拼接，碎片合并为一块 ' + (total - cursor) + ' KB 的连续空闲区'
    };
  }

  /**
   * 动态分区分配全过程模拟
   * @param {number} totalSize 内存总容量
   * @param {Array}  ops       操作序列 [{type:'alloc'|'free'|'compact', pid, size}]
   * @param {string} algo      分配算法
   * @returns generator，逐帧产出内存快照
   */
  function* runPartitionSim(totalSize, ops, algo) {
    var parts = createMemory(totalSize);
    var cursor = 0;
    var frames = [];

    var init = {
      index: 0, op: 'init', partitions: parts,
      note: '初始状态：内存共 ' + totalSize + ' KB，全部空闲',
      success: true
    };
    frames.push(init); yield init;

    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      var r;
      if (op.type === 'alloc') {
        r = allocate(parts, op.size, op.pid, algo, cursor);
        if (r.ok) { parts = r.partitions; cursor = r.cursor; }
      } else if (op.type === 'free') {
        r = freePartition(parts, op.pid);
        if (r.ok) parts = r.partitions;
      } else {
        r = compact(parts);
        parts = r.partitions;
      }

      var f = {
        index: i + 1,
        op: op.type,
        pid: op.pid,
        size: op.size,
        partitions: parts,
        note: (op.type === 'alloc' ? '申请 ' + op.size + ' KB → ' :
               op.type === 'free' ? '释放 ' + op.pid + ' → ' : '执行紧凑 → ') + r.note,
        success: r.ok !== false
      };
      frames.push(f); yield f;
    }

    return {
      ok: true,
      frames: frames,
      partitions: parts,
      freeTotal: freeTotal(parts),
      /* 最大空闲块占比：衡量外部碎片严重程度的直观指标 */
      largestFree: maxFreeBlock(parts),
      fragmentRatio: 1 - (freeTotal(parts) ? maxFreeBlock(parts) / freeTotal(parts) : 0)
    };
  }

  /* ============================================================
     第二部分：页面置换
     ============================================================ */

  /** 参考串解析：支持 "1,2,3" 或 "1 2 3" 或数组 */
  function parseRef(ref) {
    if (Array.isArray(ref)) return ref.map(Number);
    return String(ref).split(/[\s,，、]+/).filter(function (s) { return s !== ''; })
                      .map(function (s) { return String(s).trim(); });
  }

  function makeReplaceFrame(step, page, frames, fault, victim, note) {
    return {
      step: step, page: page,
      frames: frames.slice(),
      fault: !!fault,
      victim: victim === undefined ? null : victim,
      note: note
    };
  }

  /* ---------- FIFO ---------- */
  function* fifo(ref, frameCount) {
    var pages = parseRef(ref);
    var frames = new Array(frameCount).fill(null);
    var ptr = 0, faults = 0, seq = [];
    var initFrame = makeReplaceFrame(0, '-', frames, false, null,
      '物理块数 = ' + frameCount + '，开始依次访问页面');
    seq.push(initFrame);
    yield initFrame;

    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var hit = frames.indexOf(p) !== -1;
      var victim = null, note;

      if (hit) {
        note = '访问页 ' + p + ' → 命中（已在内存中，FIFO 不改变驻留顺序）';
      } else {
        faults++;
        if (frames.indexOf(null) !== -1) {
          /* 还有空闲块，直接装入 */
          var slot = frames.indexOf(null);
          frames[slot] = p;
          note = '访问页 ' + p + ' → 缺页，有空闲块，直接装入第 ' + (slot + 1) + ' 块';
        } else {
          victim = frames[ptr];
          frames[ptr] = p;
          note = '访问页 ' + p + ' → 缺页，淘汰最先进入内存的页 ' + victim + '（第 ' + (ptr + 1) + ' 块）';
          ptr = (ptr + 1) % frameCount;
        }
      }
      var fr = makeReplaceFrame(i + 1, p, frames, !hit, victim, note);
      seq.push(fr);
      yield fr;
    }
    return { algo: 'FIFO', frames: seq, faults: faults, total: pages.length,
             rate: pages.length ? faults / pages.length : 0, frameCount: frameCount };
  }

  /* ---------- LRU ---------- */
  function* lru(ref, frameCount) {
    var pages = parseRef(ref);
    var frames = new Array(frameCount).fill(null);
    var lastUsed = {};          // 页 → 最近一次被访问的步号
    var faults = 0, seq = [];
    var initFrame = makeReplaceFrame(0, '-', frames, false, null,
      '物理块数 = ' + frameCount + '，开始依次访问页面');
    seq.push(initFrame);
    yield initFrame;

    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var hit = frames.indexOf(p) !== -1;
      var victim = null, note;

      if (hit) {
        lastUsed[p] = i;
        note = '访问页 ' + p + ' → 命中，刷新其「最近使用」时间戳';
      } else {
        faults++;
        var empty = frames.indexOf(null);
        if (empty !== -1) {
          frames[empty] = p;
          lastUsed[p] = i;
          note = '访问页 ' + p + ' → 缺页，有空闲块，直接装入第 ' + (empty + 1) + ' 块';
        } else {
          /* 选最近最久未使用的页换出 */
          var oldest = null, oldestTime = Infinity;
          for (var k = 0; k < frameCount; k++) {
            var fp = frames[k];
            var t = (lastUsed[fp] === undefined ? -1 : lastUsed[fp]);
            if (t < oldestTime) { oldestTime = t; oldest = k; }
          }
          victim = frames[oldest];
          frames[oldest] = p;
          lastUsed[p] = i;
          note = '访问页 ' + p + ' → 缺页，淘汰最久未使用的页 ' + victim +
                 '（第 ' + (oldest + 1) + ' 块，上次使用于第 ' + (oldestTime + 1) + ' 次访问）';
        }
      }
      var fr = makeReplaceFrame(i + 1, p, frames, !hit, victim, note);
      seq.push(fr);
      yield fr;
    }
    return { algo: 'LRU', frames: seq, faults: faults, total: pages.length,
             rate: pages.length ? faults / pages.length : 0, frameCount: frameCount };
  }

  /* ---------- OPT 最佳置换 ---------- */
  function* opt(ref, frameCount) {
    var pages = parseRef(ref);
    var frames = new Array(frameCount).fill(null);
    var faults = 0, seq = [];
    var initFrame = makeReplaceFrame(0, '-', frames, false, null,
      '物理块数 = ' + frameCount + '，开始依次访问页面');
    seq.push(initFrame);
    yield initFrame;

    /** 页 p 在第 i 步之后下一次被访问的位置；不再出现则返回 Infinity */
    function nextUse(p, fromIdx) {
      for (var j = fromIdx + 1; j < pages.length; j++) {
        if (pages[j] === p) return j;
      }
      return Infinity;
    }

    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var hit = frames.indexOf(p) !== -1;
      var victim = null, note;

      if (hit) {
        note = '访问页 ' + p + ' → 命中';
      } else {
        faults++;
        var empty = frames.indexOf(null);
        if (empty !== -1) {
          frames[empty] = p;
          note = '访问页 ' + p + ' → 缺页，有空闲块，直接装入第 ' + (empty + 1) + ' 块';
        } else {
          var far = -1, farTime = -1;
          for (var k = 0; k < frameCount; k++) {
            var t = nextUse(frames[k], i);
            if (t > farTime) { farTime = t; far = k; }
          }
          victim = frames[far];
          frames[far] = p;
          note = '访问页 ' + p + ' → 缺页，淘汰未来最久才用到的页 ' + victim +
                 (farTime === Infinity ? '（它以后不再被访问）'
                                       : '（下一次出现在第 ' + (farTime + 1) + ' 次访问）');
        }
      }
      var fr = makeReplaceFrame(i + 1, p, frames, !hit, victim, note);
      seq.push(fr);
      yield fr;
    }
    return { algo: 'OPT', frames: seq, faults: faults, total: pages.length,
             rate: pages.length ? faults / pages.length : 0, frameCount: frameCount };
  }

  /* ---------- Clock 时钟算法（二次机会） ---------- */
  function* clockAlgo(ref, frameCount) {
    var pages = parseRef(ref);
    var frames = new Array(frameCount).fill(null);
    var refBit = new Array(frameCount).fill(0);   // 引用位
    var hand = 0;                                  // 时钟指针
    var faults = 0, seq = [];
    var initFrame = makeReplaceFrame(0, '-', frames, false, null,
      '物理块数 = ' + frameCount + '，开始依次访问页面（引用位初始为 0）');
    seq.push(initFrame);
    yield initFrame;

    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var pos = frames.indexOf(p);
      var hit = pos !== -1;
      var victim = null, note;

      if (hit) {
        refBit[pos] = 1;   // 命中则置引用位
        note = '访问页 ' + p + ' → 命中，第 ' + (pos + 1) + ' 块引用位置 1';
      } else {
        faults++;
        var empty = frames.indexOf(null);
        if (empty !== -1) {
          frames[empty] = p;
          refBit[empty] = 1;
          note = '访问页 ' + p + ' → 缺页，有空闲块，装入第 ' + (empty + 1) + ' 块并置引用位';
        } else {
          /* 从指针处循环扫描：引用位为 1 则给一次「免死」机会并清零前进 */
          var scanned = [];
          while (true) {
            var cur = frames[hand];
            if (refBit[hand] === 0) {
              victim = cur;
              scanned.push((hand + 1) + ' 号块引用位为 0 → 选中淘汰');
              frames[hand] = p;
              refBit[hand] = 1;
              note = '访问页 ' + p + ' → 缺页，时钟指针扫过 [' + scanned.join('；') +
                     ']，淘汰页 ' + victim + '（第 ' + (hand + 1) + ' 块）';
              hand = (hand + 1) % frameCount;
              break;
            } else {
              scanned.push((hand + 1) + ' 号块引用位为 1 → 清 0 并让指针前进');
              refBit[hand] = 0;
              hand = (hand + 1) % frameCount;
            }
          }
        }
      }
      var fr = makeReplaceFrame(i + 1, p, frames, !hit, victim, note);
      seq.push(fr);
      yield fr;
    }
    return { algo: 'Clock', frames: seq, faults: faults, total: pages.length,
             rate: pages.length ? faults / pages.length : 0, frameCount: frameCount };
  }

  /* ---------- 页面置换注册表 ---------- */
  var replaceRegistry = [
    { id: 'fifo', name: 'FIFO 先进先出', run: fifo,
      desc: '淘汰最先进入内存的页。实现最简单，但可能出现 Belady 异常（物理块增多反而缺页更多）。' },
    { id: 'lru', name: 'LRU 最近最久未使用', run: lru,
      desc: '淘汰最长时间未被访问的页。利用局部性原理，性能接近最优，但需要硬件记录访问时间。' },
    { id: 'opt', name: 'OPT 最佳置换', run: opt,
      desc: '淘汰未来最长时间不再访问的页。理论缺页最少，但需要预知未来，只能作为比较基准。' },
    { id: 'clock', name: 'Clock 时钟算法', run: clockAlgo,
      desc: 'LRU 的近似实现：环形扫描 + 引用位，给最近被访问过的页一次「免死」机会。实际系统最常用。' }
  ];

  /** 跑完某种置换算法，收集全部帧 */
  function runReplace(ref, frameCount, algoId) {
    var meta = null;
    for (var i = 0; i < replaceRegistry.length; i++) {
      if (replaceRegistry[i].id === algoId) meta = replaceRegistry[i];
    }
    if (!meta) throw new Error('未知置换算法: ' + algoId);

    var gen = meta.run(ref, frameCount);
    var step = gen.next();
    var frames = [];
    while (!step.done) { frames.push(step.value); step = gen.next(); }
    return { meta: meta, frames: frames, result: step.value };
  }

  /** 对比全部置换算法 */
  function compareReplace(ref, frameCount) {
    return replaceRegistry.map(function (m) {
      var r = runReplace(ref, frameCount, m.id);
      return { id: m.id, name: m.name, faults: r.result.faults,
               rate: r.result.rate, total: r.result.total };
    }).sort(function (a, b) { return a.faults - b.faults; });
  }

  global.MemoryAlgorithms = {
    /* 动态分区 */
    createMemory: createMemory,
    allocate: allocate,
    freePartition: freePartition,
    compact: compact,
    runPartitionSim: runPartitionSim,
    freeTotal: freeTotal,
    maxFreeBlock: maxFreeBlock,
    /* 页面置换 */
    parseRef: parseRef,
    replaceRegistry: replaceRegistry,
    runReplace: runReplace,
    compareReplace: compareReplace
  };

})(typeof window !== 'undefined' ? window : globalThis);

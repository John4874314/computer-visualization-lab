/**
 * ============================================================================
 * B+ 树索引引擎（数据库系统原理可视化 · 模块一）
 * ============================================================================
 *
 * 【三条约定 —— 后面每一处推演、每一条断言都建立在这上面】
 *
 * ① m 阶 B+ 树，每个节点最多 m-1 个键：
 *    · 内部节点：n 个键 + n+1 个孩子   （n ≤ m-1）
 *    · 叶子节点：n 个键               （n ≤ m-1）
 *    · 非根节点最少 ⌈m/2⌉-1 个键（「半满」条件，B+ 树的平衡就靠它）
 *
 * ② 内部节点的键 = 它「右边那棵子树的最小键」，即 keys[i] === minKey(children[i+1])。
 *    这正是教科书里「叶子分裂时把右边第一个键的副本上移」这句话的来源 ——
 *    上移的那个键，恰好成为它右边那个新叶子的最小键。
 *    于是查找写成：跳过所有 ≤ target 的键，走剩下的第一个孩子。
 *
 * ③ 分裂切分点：
 *    · 叶子分裂：左部取前 ⌈m/2⌉ 个键，右部取剩下的；右部第一个键的「副本」上移
 *    · 内部分裂：上移下标 ⌊m/2⌋ 的键（上移后从本节点删除，内部节点不保留副本）
 *               左部 = keys[0..⌊m/2⌋-1] + children[0..⌊m/2⌋]
 *               右部 = keys[⌊m/2⌋+1..]  + children[⌊m/2⌋+1..]
 *    取这个切分点，能保证左右两侧都恰好不小于「半满」下限（对任意 m 都成立）。
 *
 * 【为什么内部节点分裂取 ⌊m/2⌋ 而不是 ⌈m/2⌉】
 *   拿 m=5 试：上限 4 个键，下限 2 个键。分裂时有 5 个键。
 *     · 上移 keys[3]（⌈5/2⌉+1 的直觉写法）→ 左 3 个、右 1 个，右边只有 1 个 < 下限 2 ✗
 *     · 上移 keys[2]（⌊5/2⌋）        → 左 2 个、右 2 个，两侧都等于下限 ✓
 *   这一条在实现时踩过 —— 一开始按 ⌈m/2⌉ 写，m=4 时看不出问题（正好也是 2），
 *   换成 m=5 才暴露出来。所以本项目专门有「阶数扫描」测试：m=3..8 各建一遍树。
 *
 * 本文件不含任何 DOM 代码，可以被 Node 直接加载做全序列测试。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var _seq = 0;

  /* ==================== 节点与基础工具 ==================== */

  function mkNode(leaf) {
    _seq++;
    return { id: 'n' + _seq, leaf: !!leaf, keys: [], children: [], next: null };
  }

  /**
   * 树快照：自己写递归而不是 JSON.stringify。
   * 因为叶子之间有 next 指针会形成「共享引用」，JSON 会把同一个节点反复展开；
   * 这里把 next 降级成 id 字符串，快照就是一棵干净的树。
   */
  function snapNode(n) {
    var o = { id: n.id, leaf: n.leaf, keys: n.keys.slice() };
    if (n.leaf) {
      o.next = n.next ? n.next.id : null;
    } else {
      o.children = n.children.map(snapNode);
    }
    return o;
  }

  /** 子树最小键（一路向左） */
  function minKey(n) {
    var c = n;
    while (!c.leaf && c.children.length) c = c.children[0];
    return c.keys.length ? c.keys[0] : undefined;
  }

  /** 从上到下、从左到右收集叶子 */
  function leavesOf(n, out) {
    out = out || [];
    if (n.leaf) { out.push(n); return out; }
    for (var i = 0; i < n.children.length; i++) leavesOf(n.children[i], out);
    return out;
  }

  /** 把所有键按叶子顺序拉平 —— 这就是 B+ 树「天然有序」的证据 */
  function flatten(n) {
    var out = [];
    leavesOf(n).forEach(function (l) { out = out.concat(l.keys); });
    return out;
  }

  function heightOf(n) {
    var h = 1, c = n;
    while (!c.leaf) { h++; c = c.children[0]; }
    return h;
  }

  /** 局部重算：把内部节点的键刷新成「右子树最小键」。
   *  跳过 undefined —— 删除过程中某个子树可能暂时被删空，
   *  此刻它的最小键还不存在，不能拿去把父键污染成 undefined。 */
  function refreshNode(n) {
    if (n.leaf) return;
    for (var j = 0; j < n.keys.length; j++) {
      var mk = minKey(n.children[j + 1]);
      if (mk !== undefined) n.keys[j] = mk;
    }
  }

  /* ==================== 引擎 ==================== */

  function Engine(m) {
    this.m = m;
    this.max = m - 1;                       // 键数上限
    this.min = Math.ceil(m / 2) - 1;        // 非根节点的「半满」下限
    this.root = mkNode(true);
    this.frames = [];
    this.quiet = false;
    this.stat = {
      nodeReads: 0, cmp: 0, splits: 0, borrows: 0, merges: 0,
      inserts: 0, removes: 0, shrink: 0
    };
    this.leafCount = 1;
    this._liveLeaves = 1;
  }

  /** 记一帧。帧里带整棵树的快照 —— 这正是「一次性产帧」的好处：
   *  反正最后只发一次，快照做深拷贝完全不心疼。 */
  Engine.prototype.snap = function (kind, action, note, extra) {
    if (this.quiet) return;
    var f = {
      step: this.frames.length,
      kind: kind,
      action: action || '',
      note: note || '',
      tree: snapNode(this.root),
      leafIds: leavesOf(this.root).map(function (l) { return l.id; }),
      height: heightOf(this.root),
      keys: flatten(this.root),
      stat: {
        nodeReads: this.stat.nodeReads, cmp: this.stat.cmp,
        splits: this.stat.splits, borrows: this.stat.borrows,
        merges: this.stat.merges
      }
    };
    if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) f[k] = extra[k];
    this.frames.push(f);
    return f;
  };

  /** 按 id 找到节点（渲染 / 测试用） */
  Engine.prototype.byId = function (id) {
    var found = null;
    (function walk(n) {
      if (found) return;
      if (n.id === id) { found = n; return; }
      if (!n.leaf) n.children.forEach(walk);
    })(this.root);
    return found;
  };

  /* ---------- 查找（产帧：逐层高亮路径） ---------- */

  Engine.prototype.search = function (key) {
    var pathIds = [], cmps = 0, cur = this.root;
    this.stat.cmp = 0;
    this.stat.nodeReads = 0;

    /* 每进一个节点先把它记进路径，再决定往哪个孩子走。
       循环结束时的 pathIds 自然就是「根 → … → 叶」。 */
    while (true) {
      pathIds.push(cur.id);
      if (cur.leaf) break;
      var i = 0;
      while (i < cur.keys.length) { cmps++; if (key < cur.keys[i]) break; i++; }
      cur = cur.children[i];
    }

    var pos = -1;
    for (var j = 0; j < cur.keys.length; j++) {
      cmps++;
      if (cur.keys[j] === key) { pos = j; break; }
      if (cur.keys[j] > key) break;
    }
    this.stat.cmp = cmps;
    this.stat.nodeReads = pathIds.length;

    var hit = pos >= 0;
    this.snap(hit ? 'search-hit' : 'search-miss',
      '查找 ' + key,
      hit
        ? '在叶子 ' + idList(cur.keys) + ' 中命中（第 ' + (pos + 1) + ' 个键）。' +
          '比较 ' + cmps + ' 次，访问 ' + pathIds.length + ' 个节点 —— ' +
          '根常驻内存的话，磁盘 I/O 只有 ' + (pathIds.length - 1 + 1) + ' 次。'
        : '一路走到叶子 ' + idList(cur.keys) + ' 也没找到 —— ' +
          '比较 ' + cmps + ' 次后确认不存在。这就是索引「查不到也很快」的原因。',
      { path: pathIds, activeId: cur.id, cmpCount: cmps, hitKey: hit ? key : null, pos: pos });

    return { hit: hit, pos: pos, leafId: cur.id, path: pathIds, cmp: cmps, key: key };
  };

  function idList(arr) { return arr.length ? arr.join(',') : '（空）'; }

  /* ---------- 范围查找（产帧：沿叶子链扫） ---------- */

  Engine.prototype.range = function (lo, hi) {
    var cmps = 0;
    /* 1) 先按 lo 定位起始叶子 */
    var cur = this.root, pathIds = [];
    while (!cur.leaf) {
      pathIds.push(cur.id);
      var i = 0;
      while (i < cur.keys.length) { cmps++; if (lo < cur.keys[i]) break; i++; }
      cur = cur.children[i];
    }
    pathIds.push(cur.id);

    /* 2) 从起始叶子开始，沿 next 链一路向右扫 */
    var got = [], blocks = 0, visited = [];
    var p = cur;
    while (p) {
      blocks++;
      visited.push(p.id);
      var stopped = false;
      for (var j = 0; j < p.keys.length; j++) {
        cmps++;
        var k = p.keys[j];
        if (k > hi) { stopped = true; break; }
        if (k >= lo) got.push(k);
      }
      if (stopped) break;
      p = p.next;
    }

    this.stat.cmp = cmps;
    this.snap('range',
      '范围查询 [' + lo + ', ' + hi + ']',
      '先沿树找到 ≥ ' + lo + ' 的第一个位置所在的叶子，' +
      '然后顺着叶间链表一路向右扫，遇到 > ' + hi + ' 就停。' +
      '命中 ' + got.length + ' 条，访问 ' + blocks + ' 个叶子块（' + visited.join(' → ') + '）。' +
      '注意：扫叶子链的过程中一次树都不用再爬 —— 这是 B+ 树把「所有键都堆在叶子层并串成链」' +
      '换来的，也是它比 B 树更适合做范围查询的根本原因。',
      { path: pathIds, leafScan: visited, rangeResult: got, blocks: blocks });

    return { values: got, blocks: blocks, leafPath: visited, cmp: cmps, path: pathIds };
  };

  /* ---------- 插入 ---------- */

  Engine.prototype.insert = function (key) {
    var self = this;
    this.stat.cmp = 0;

    /* 1) 下降到叶子，记下路径（每一层记「走了第几个孩子」） */
    var path = [], cur = this.root;
    while (!cur.leaf) {
      var i = 0;
      while (i < cur.keys.length) { self.stat.cmp++; if (key < cur.keys[i]) break; i++; }
      path.push({ node: cur, idx: i });
      cur = cur.children[i];
    }
    self.stat.nodeReads = path.length + 1;

    /* 2) 叶内插入（保持有序） */
    var pos = 0;
    while (pos < cur.keys.length && cur.keys[pos] < key) { self.stat.cmp++; pos++; }
    if (cur.keys[pos] === key) {
      this.snap('dup', '插入 ' + key + '（重复）',
        '叶子 ' + idList(cur.keys) + ' 里已经有 ' + key + ' 了，直接跳过。' +
        '真实数据库里这个位置通常要升成唯一索引冲突。',
        { path: path.map(function (p) { return p.node.id; }).concat([cur.id]) });
      return false;
    }
    cur.keys.splice(pos, 0, key);
    this.stat.inserts++;
    self.snap('insert', '插入 ' + key,
      '落到叶子 ' + idList(cur.keys) + '。' +
      (cur.keys.length > self.max ? '' : '键数 ' + cur.keys.length + ' / 上限 ' + self.max + '，没超，收工。'),
      { path: path.map(function (p) { return p.node.id; }).concat([cur.id]), activeId: cur.id });

    /* 3) 自底向上处理溢出 */
    var node = cur;
    while (node.keys.length > self.max) {
      if (node === self.root) {
        /* 根分裂：造一个新根 */
        var nr = mkNode(false);
        nr.children = [node];
        self.root = nr;
        path.unshift({ node: nr, idx: 0 });
      }
      var pi = path.length - 1;
      /* 找到 node 在父节点里的当前下标（用引用查，避免下标漂移） */
      var parent = path[pi] ? path[pi].node : self.root;
      var ci = parent.children.indexOf(node);
      if (ci < 0) { parent = self.root; ci = parent.children.indexOf(node); }

      var up = self.splitChild(node, parent, ci);
      self.stat.splits++;
      self.snap('split', '节点分裂',
        '节点键数到了 ' + self.max + '+1，超过上限 ' + self.max + '，必须分裂。' +
        (node.leaf
          ? '叶子分裂：左部取前 ⌈' + self.m + '/2⌉ = ' + Math.ceil(self.m / 2) + ' 个键，' +
            '右部带走剩下的；右部第一个键 ' + up + ' 的**副本**上移给父节点（叶子自己保留它）。'
          : '内部节点分裂：把下标 ⌊' + self.m + '/2⌋ = ' + Math.floor(self.m / 2) + ' 的键 ' + up +
            ' 上移并从本节点删除 —— 内部节点的键只是路标，不需要保留副本。'),
        { activeId: parent.id, splitFrom: node.id, upKey: up, parentId: parent.id });

      node = parent;
      path = path.slice(0, pi);
      /* 注意：这里**不能**因为 path 空了就 break。
         根节点溢出时，path 恰好也会在这一轮被清空，而根还必须再造一个新根、
         再分裂一次。当初就是在这里加了一句 `if (path.length === 0) break;`，
         结果「根分裂」这条路径被整个跳过了 —— 表现为插到第 10 个数时
         根节点带着 4 个键直接留在那里（树高卡在 2、根键数超上限）。
         判据：只要 while 条件（键数 > 上限）还成立，就得继续。 */
    }

    return true;
  };

  /**
   * 把一个超限节点分裂，右部挂到 parent 上。
   * 返回上移的键。
   */
  Engine.prototype.splitChild = function (node, parent, ci) {
    var m = this.m, mid = Math.floor(m / 2);
    var right = mkNode(node.leaf);
    var up;

    if (node.leaf) {
      var k = Math.ceil(m / 2);
      right.keys = node.keys.splice(k);
      up = right.keys[0];                    /* 副本上移，叶子保留 */
      /* 维护叶间链 */
      right.next = node.next;
      node.next = right;
    } else {
      up = node.keys[mid];                   /* 上移并从本节点删除 */
      right.keys = node.keys.splice(mid + 1);
      node.keys.splice(mid, 1);
      right.children = node.children.splice(mid + 1);
    }

    parent.keys.splice(ci, 0, up);
    parent.children.splice(ci + 1, 0, right);
    return up;
  };

  /* ---------- 删除 ---------- */

  Engine.prototype.remove = function (key) {
    var self = this;
    this.stat.cmp = 0;

    /* 1) 下降到叶子 */
    var path = [], cur = this.root;
    while (!cur.leaf) {
      var i = 0;
      while (i < cur.keys.length) { self.stat.cmp++; if (key < cur.keys[i]) break; i++; }
      path.push({ node: cur, idx: i });
      cur = cur.children[i];
    }
    self.stat.nodeReads = path.length + 1;

    var pos = cur.keys.indexOf(key);
    if (pos < 0) {
      this.snap('del-miss', '删除 ' + key + '（不存在）',
        '叶子 ' + idList(cur.keys) + ' 里没有 ' + key + '，什么都不用做。',
        { path: path.map(function (p) { return p.node.id; }).concat([cur.id]) });
      return false;
    }

    cur.keys.splice(pos, 1);
    this.stat.removes++;
    this.snap('remove', '删除 ' + key,
      '从叶子 ' + idList(cur.keys) + ' 中摘掉 ' + key + '。' +
      '键数降到 ' + cur.keys.length + '，下限是 ' + this.min + '（⌈' + this.m + '/2⌉-1）。' +
      (cur.keys.length >= this.min ? '没到下溢线，结束。' : '**下溢了**，得向兄弟节点借或者合并。'),
      { path: path.map(function (p) { return p.node.id; }).concat([cur.id]), activeId: cur.id });

    /* 2) 自底向上修：**先**修正父键，再判断下溢。
     *
     * 这个顺序是本项目踩过的一个真 bug，值得写清楚：
     * 一开始把 refreshNode(parent) 放在「借位/合并之后」，结果删掉某个键、叶子变空时，
     * 父节点里指向叶子的那个路标键还留着被删掉的旧值（比如 82），
     * 而紧接着的合并会把这个旧值 push 进左兄弟 —— 于是新节点里凭空多出一个
     * 不属于它的最小值，紧接着的不变量检查就会报
     * 「keys[1] = 82，但它右边子树的最小键是 83」。
     * 判据：**凡是下一步要用到的值，必须在下一步之前修好**。 */
    var node = cur;
    for (var lv = path.length - 1; lv >= 0; lv--) {
      var par = path[lv].node;
      var idx = par.children.indexOf(node);
      if (idx < 0) break;

      /* 刷新两次，缺一不可：
       *   处理**前**刷 —— 借位时要把父节点里那个路标键「下移」进节点，
       *                  用到它，所以它必须先是准的；
       *   处理**后**刷 —— 借位会让**节点自己的最小键**变化（比如原本空的叶子
       *                  从右兄弟那里借来一个 189，它就成了新的最小键），
       *                  而描述它的那个路标键藏在父节点的左边一格，必须补上。
       * 这个「后刷」是踩坑之后加的：只在处理前刷会留下
       * 「keys[0] = 185，但它右边子树的最小键是 189」这种脏值。 */
      refreshNode(par);

      if (node.keys.length < this.min) {
        var leftB = idx > 0 ? par.children[idx - 1] : null;
        var rightB = idx < par.children.length - 1 ? par.children[idx + 1] : null;

        if (rightB && rightB.keys.length > this.min) {
          this.borrowRight(node, rightB, par, idx);
          this.stat.borrows++;
          this.snap('borrow', '向右兄弟借一个',
            '自己只剩 ' + node.keys.length + ' 个键（低于下限 ' + this.min + '），' +
            '右兄弟有 ' + rightB.keys.length + ' 个，借得起 —— ' +
            '把它的第一个键挪过来给自己。' +
            (node.leaf ? '' : '内部节点借位还要把父节点里那个「路标键」下移下来，' +
              '再把右兄弟的第一个孩子过继过来。') +
            ' 父节点里指向右兄弟的路标同步改成 ' + par.keys[idx] + '。',
            { activeId: node.id, fromId: rightB.id, parentId: par.id });
        } else if (leftB && leftB.keys.length > this.min) {
          this.borrowLeft(node, leftB, par, idx);
          this.stat.borrows++;
          this.snap('borrow', '向左兄弟借一个',
            '右兄弟也只剩 ' + (rightB ? rightB.keys.length : 0) + ' 个键，借不出来；' +
            '左兄弟有 ' + leftB.keys.length + ' 个，可以借 —— ' +
            '把它的最后一个键挪过来。' +
            ' 父节点里指向自己的路标同步改成 ' + par.keys[idx - 1] + '。',
            { activeId: node.id, fromId: leftB.id, parentId: par.id });
        } else if (rightB) {
          this.mergeRight(node, rightB, par, idx);
          this.stat.merges++;
          this.snap('merge', '与右兄弟合并',
            '自己 ' + node.keys.length + ' 个键、右兄弟 ' + rightB.keys.length + ' 个，' +
            '两边都不够借（借完对方会下溢）—— 只能合并。' +
            '合并后 ' + node.keys.length + ' 个键，父节点少一个键和一个孩子（' +
            idList(par.keys) + '）。父节点若因此下溢，继续往上传染。',
            { activeId: node.id, fromId: rightB.id, parentId: par.id });
        } else {
          this.mergeLeft(leftB, node, par, idx);
          this.stat.merges++;
          this.snap('merge', '与左兄弟合并',
            '自己是最右边的孩子，只能和左兄弟合并。' +
            '合并后左兄弟持有 ' + leftB.keys.length + ' 个键，父节点少一个键和一个孩子（' +
            idList(par.keys) + '）。',
            { activeId: leftB.id, fromId: node.id, parentId: par.id });
        }
      }

      refreshNode(par);     /* ← 处理完再刷一次，见上面的说明 */
      node = par;
    }

    /* 3) 根的孩子只剩一个 → 树降一层 */
    while (!this.root.leaf && this.root.children.length === 1) {
      this.root = this.root.children[0];
      this.stat.shrink++;
      this.snap('shrink', '树矮了一层',
        '根节点只剩一个孩子了 —— 一个只有一条路可走的根没有任何导航价值，' +
        '把它删掉，让唯一的孩子直接当根。树高降为 ' + heightOf(this.root) + '。',
        { activeId: this.root.id });
    }

    if (!this.root.leaf) refreshNode(this.root);

    /* 重置局部计数器里的 nodeReads，避免被渲染误读 */
    this.stat.cmp = 0;
    return true;
  };

  /* 借位 / 合并 —— 四个操作，都在「②内部键 = 右子树最小键」这个约定下推导 */

  Engine.prototype.borrowRight = function (node, right, parent, ci) {
    if (node.leaf) {
      node.keys.push(right.keys.shift());
      parent.keys[ci] = right.keys[0];
    } else {
      /* 父节点里指向右兄弟的那个路标键，下移给自己当最后一个键 */
      node.keys.push(parent.keys[ci]);
      node.children.push(right.children.shift());
      var v = right.keys.shift();
      parent.keys[ci] = v;        /* v 恰好就是右兄弟过继完孩子后的新最小键 */
    }
  };

  Engine.prototype.borrowLeft = function (node, left, parent, ci) {
    if (node.leaf) {
      node.keys.unshift(left.keys.pop());
      parent.keys[ci - 1] = node.keys[0];
    } else {
      node.keys.unshift(parent.keys[ci - 1]);
      node.children.unshift(left.children.pop());
      parent.keys[ci - 1] = left.keys.pop();   /* 左兄弟让出的最后一个键 = 那个孩子的最小键 */
    }
  };

  Engine.prototype.mergeRight = function (node, right, parent, ci) {
    if (node.leaf) {
      node.keys = node.keys.concat(right.keys);
      node.next = right.next;
    } else {
      node.keys.push(parent.keys[ci]);
      node.keys = node.keys.concat(right.keys);
      node.children = node.children.concat(right.children);
    }
    parent.keys.splice(ci, 1);
    parent.children.splice(ci + 1, 1);
  };

  Engine.prototype.mergeLeft = function (left, node, parent, ci) {
    if (left.leaf) {
      left.keys = left.keys.concat(node.keys);
      left.next = node.next;
    } else {
      left.keys.push(parent.keys[ci - 1]);
      left.keys = left.keys.concat(node.keys);
      left.children = left.children.concat(node.children);
    }
    parent.keys.splice(ci - 1, 1);
    parent.children.splice(ci, 1);
  };

  /* ==================== 结构不变量检查 ====================
   * 这是本项目最重要的一件「机器可验证」武器。
   * B+ 树的删除分支太多（借位 / 合并 / 连锁下溢 / 降层），
   * 靠肉眼核对树形根本靠不住；把所有「什么叫合法 B+ 树」写成代码，
   * 之后只跑随机序列 + 这个检查器，就能把结构性错误一网打尽。
   * ==================================================== */

  function checkInvariants(tree, m) {
    var errs = [];
    var minK = Math.ceil(m / 2) - 1;
    var maxK = m - 1;
    var leafDepth = null;

    function walk(n, depth, lo, hi, isRoot, path) {
      /* ① 键数范围 */
      if (isRoot) {
        if (n.keys.length > maxK) errs.push(path + '：根节点键数 ' + n.keys.length + ' 超过上限 ' + maxK);
        if (!n.leaf && n.keys.length === 0 && n.children.length > 1) {
          errs.push(path + '：根节点键数为 0 却有多于一个孩子');
        }
      } else {
        if (n.keys.length < minK) errs.push(path + '：键数 ' + n.keys.length + ' 低于下限 ' + minK);
        if (n.keys.length > maxK) errs.push(path + '：键数 ' + n.keys.length + ' 超过上限 ' + maxK);
      }

      /* ② 键严格递增 */
      for (var i = 1; i < n.keys.length; i++) {
        if (!(n.keys[i - 1] < n.keys[i])) {
          errs.push(path + '：键没有严格递增（' + n.keys[i - 1] + ' ≥ ' + n.keys[i] + '）');
        }
      }

      if (n.leaf) {
        /* ③ 所有叶子必须在同一层 */
        if (leafDepth === null) leafDepth = depth;
        else if (leafDepth !== depth) errs.push(path + '：叶子深度 ' + depth + ' 与其它叶子 ' + leafDepth + ' 不一致');
        /* ④ 叶子键必须落在父辈给出的区间里 */
        for (var q = 0; q < n.keys.length; q++) {
          if (!(n.keys[q] >= lo && n.keys[q] < hi)) {
            errs.push(path + '：叶子键 ' + n.keys[q] + ' 越出区间 [' + lo + ', ' + hi + ')');
          }
        }
        return;
      }

      /* ⑤ 孩子数 = 键数 + 1 */
      if (n.children.length !== n.keys.length + 1) {
        errs.push(path + '：孩子数 ' + n.children.length + ' ≠ 键数 ' + n.keys.length + ' + 1');
      }

      /* ⑥ 路标键必须精确等于右子树最小键 */
      for (var k = 0; k < n.keys.length; k++) {
        var mk = minKey(n.children[k + 1]);
        if (mk !== n.keys[k]) {
          errs.push(path + '：keys[' + k + '] = ' + n.keys[k] + '，但它右边子树的最小键是 ' + mk);
        }
      }

      /* ⑦ 递归：第 j 个孩子的区间是 [keys[j-1], keys[j]) */
      for (var j = 0; j < n.children.length; j++) {
        var lo2 = (j === 0) ? lo : n.keys[j - 1];
        var hi2 = (j === n.children.length - 1) ? hi : n.keys[j];
        walk(n.children[j], depth + 1, lo2, hi2, false, path + '/' + j);
      }
    }

    walk(tree, 1, -Infinity, Infinity, true, 'root');

    /* ⑧ 叶间链必须与「叶子自然顺序」一致
     *
     * 这里必须同时兼容两种节点表示，否则会踩一个很隐蔽的坑：
     *   · 活树（引擎内部运算时）—— next 直接指向下一个叶子【节点对象】
     *   · 快照树（塞进帧里给页面看的那份）—— next 被降级成 id 【字符串】
     * 为什么快照要降级？因为叶子之间的 next 是一圈共享引用，
     * 直接 JSON 深拷贝会把同一个节点反复展开甚至爆栈。
     *
     * 一开始这里只写了对象比较（ls[a].next !== ls[a+1]），
     * 结果算法层自测全绿（它检查的是活树），而页面拿快照树去撞检查器时
     * 每一帧都报「next 指向 undefined」—— 检查器与快照表示不兼容。
     * 这个缺陷只有「真在浏览器里跑一遍」才暴露得出来。 */
    function linkId(n) {
      var v = n && n.next;
      if (v === null || v === undefined) return null;
      return (typeof v === 'object') ? v.id : v;
    }
    var ls = leavesOf(tree);
    for (var a = 0; a < ls.length - 1; a++) {
      if (linkId(ls[a]) !== ls[a + 1].id) {
        errs.push('叶间链在 ' + ls[a].id + ' 处断开：next 指向 ' +
          linkId(ls[a]) + '，应该是 ' + ls[a + 1].id);
        break;
      }
    }
    if (ls.length && linkId(ls[ls.length - 1]) !== null) {
      errs.push('最后一个叶子 ' + ls[ls.length - 1].id + ' 的 next 不是 null');
    }

    /* ⑨ 叶序拉平必须全局有序（B+ 树对外承诺的第一件事） */
    var flat = flatten(tree);
    for (var b = 1; b < flat.length; b++) {
      if (!(flat[b - 1] < flat[b])) {
        errs.push('叶子拉平后不是全局有序：' + flat[b - 1] + ' 后面跟着 ' + flat[b]);
        break;
      }
    }

    return { ok: errs.length === 0, errors: errs, flat: flat, height: heightOf(tree), leaves: ls.length };
  }

  /* ==================== 预设算例 ====================
   * 建树序列固定为 10,20,…,100（m=4）。手工推演结果：
   *
   *        根 [70]
   *         ├─ 内[30,50] → 叶[10,20] 叶[30,40] 叶[50,60]
   *         └─ 内[90]    → 叶[70,80] 叶[90,100]
   *
   *   推演过程（10 个数、4 次分裂）：
   *     插 10/20/30 → 叶 [10,20,30] 满
   *     插 40       → 叶溢出[10,20,30,40] → 左[10,20] 右[30,40]，上移 30 → 根[30]
   *     插 50       → 叶[30,40,50] 满
   *     插 60       → 溢出 → 左[30,40] 右[50,60]，上移 50 → 根[30,50]
   *     插 70       → 叶[50,60,70] 满
   *     插 80       → 溢出 → 左[50,60] 右[70,80]，上移 70 → 根[30,50,70]
   *     插 90       → 叶[70,80,90] 满
   *     插 100      → 溢出 → 左[70,80] 右[90,100]，上移 90 → 根[30,50,70,90] 溢出！
   *                  → 内部节点分裂：上移 keys[2]=70，左=[30,50]+前 3 个孩子，
   *                    右=[90]+后 2 个孩子 → 新根[70]
   * ==================================================== */

  var BUILD = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  var BUILD5 = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140];

  function opsBuild(list, quiet) {
    return list.map(function (k) {
      var o = { op: 'insert', key: k };
      if (quiet) o.quiet = true;
      return o;
    });
  }

  var PRESETS = {
    build4: {
      name: '从零建树（4 阶，插 10 个数）',
      m: 4,
      desc: '依次插入 10,20,…,100。每一个键都落在最右边的叶子上，' +
            '于是每插满一个叶子就分裂一次，最终长成三层树。' +
            '注意分裂时「上移的是右部第一个键的副本」—— 叶子自己仍然留着它。',
      ops: opsBuild(BUILD)
    },
    build5: {
      name: '换个阶数（5 阶，同一批数据）',
      m: 5,
      desc: '同样的 10 个数，换成 5 阶。每节点能装 4 个键、下限 2 个键，' +
            '分裂次数明显变少、树也更矮 —— 这就是「阶数大一点，树矮一点，磁盘 I/O 少一点」的来源。',
      ops: opsBuild(BUILD)
    },
    point: {
      name: '点查询：找 40 / 找 25',
      m: 4,
      desc: '在已经建好的三层树上，先查一个存在的键（40），再查一个不存在的键（25）。' +
            '两次都是从根一层层往下走，比较次数相差无几 —— 索引的代价取决于树高，而不是数据总量。',
      ops: opsBuild(BUILD, true)
        .concat([{ op: 'note' }, { op: 'search', key: 40 }, { op: 'search', key: 25 }, { op: 'search', key: 95 }])
    },
    rangeQ: {
      name: '范围查询：[35, 85]',
      m: 4,
      desc: '范围查询只做两件事：先用树「定位起点」，再顺着叶间链「一路向右扫」。' +
            '扫链的过程中一次树都不用爬。',
      ops: opsBuild(BUILD, true).concat([{ op: 'range', lo: 35, hi: 85 }])
    },
    delBorrow: {
      name: '删除 · 借位',
      m: 4,
      desc: '先删光最左边那个叶子 [10,20]，它下溢了；右兄弟 [30,40] 有 2 个键、借得起，' +
            '于是把 30 挪过来 —— 这叫「借位」，树形不变、只是键在挪。',
      ops: opsBuild(BUILD, true)
        .concat([{ op: 'note' }, { op: 'remove', key: 10 }, { op: 'remove', key: 20 }])
    },
    delMerge: {
      name: '删除 · 合并',
      m: 4,
      desc: '接着上面继续删 30：叶子又空了，而此刻右兄弟只剩 1 个键、借不出来，' +
            '只能把两个叶子合并成一个，父节点因此少掉一个孩子。',
      ops: opsBuild(BUILD, true)
        .concat([{ op: 'note' },
          { op: 'remove', key: 10 }, { op: 'remove', key: 20 }, { op: 'remove', key: 30 }])
    },
    delShrink: {
      name: '删除 · 树降层',
      m: 4,
      desc: '继续删 40、50。合并会一层层往上传染：叶子合并 → 父节点下溢 → ' +
            '父节点也和它的兄弟合并 → 根节点只剩一个孩子 —— 于是树整体矮一层。',
      ops: opsBuild(BUILD, true)
        .concat([{ op: 'note' },
          { op: 'remove', key: 10 }, { op: 'remove', key: 20 }, { op: 'remove', key: 30 },
          { op: 'remove', key: 40 }, { op: 'remove', key: 50 }])
    },
    delMixed: {
      name: '删除 · 连续 7 次到底',
      m: 4,
      desc: '把左边的键一个个删干净，看这棵树怎么自己「瘦」下去 —— ' +
            '每一次借位/合并都发生在最下面，但影响会一路上传。',
      ops: opsBuild(BUILD, true)
        .concat([{ op: 'note' },
          { op: 'remove', key: 10 }, { op: 'remove', key: 20 }, { op: 'remove', key: 30 },
          { op: 'remove', key: 40 }, { op: 'remove', key: 50 }, { op: 'remove', key: 60 },
          { op: 'remove', key: 70 }])
    }
  };

  /* ==================== 统一入口 ==================== */

  function simulate(cfg) {
    cfg = cfg || {};
    _seq = 0;
    var m = cfg.m || 4;
    var e = new Engine(m);

    e.snap('init', '初始状态',
      '空树：根节点同时就是唯一的叶子。m = ' + m +
      '，所以每个节点最多 ' + (m - 1) + ' 个键、非根节点最少 ' +
      (Math.ceil(m / 2) - 1) + ' 个键。',
      { m: m, minKeys: e.min, maxKeys: e.max, stats: {} });

    (cfg.ops || []).forEach(function (o) {
      if (o.op === 'note') {
        e.snap('ready', '初始树已就绪',
          '先把 10 个数静默插进去，得到下面这棵三层树；接下来只演示我们关心的那几步。',
          {});
        return;
      }
      if (o.quiet) e.quiet = true;
      if (o.op === 'insert') e.insert(o.key);
      else if (o.op === 'remove') e.remove(o.key);
      else if (o.op === 'search') e.search(o.key);
      else if (o.op === 'range') e.range(o.lo, o.hi);
      e.quiet = false;
    });

    var inv = checkInvariants(e.root, m);
    e.snap('done', '全部结束',
      '最终树高 ' + heightOf(e.root) + ' 层、' + leavesOf(e.root).length + ' 个叶子、' +
      flatten(e.root).length + ' 个键。' +
      '结构自检：' + (inv.ok ? '通过（键数范围、孩子数、路标键、区间约束、叶间链、全局有序 全部满足）'
        : '**失败**：' + inv.errors[0]),
      { inv: { ok: inv.ok, errors: inv.errors } });

    return {
      frames: e.frames,
      result: {
        m: m, minKeys: e.min, maxKeys: e.max,
        height: heightOf(e.root),
        leaves: leavesOf(e.root).length,
        keys: flatten(e.root),
        stat: e.stat,
        invariants: inv,
        tree: snapNode(e.root)
      }
    };
  }

  function run(presetKey, opts) {
    var p = PRESETS[presetKey];
    if (!p) throw new Error('未知算例：' + presetKey);
    var cfg = { m: (opts && opts.m) || p.m, ops: p.ops };
    var r = simulate(cfg);
    r.preset = presetKey;
    r.presetName = p.name;
    r.presetDesc = p.desc;
    return r;
  }

  root.BTreeEngine = {
    Engine: Engine,
    PRESETS: PRESETS,
    simulate: simulate,
    run: run,
    checkInvariants: checkInvariants,
    leavesOf: leavesOf,
    flatten: flatten,
    minKey: minKey,
    heightOf: heightOf,
    snapNode: snapNode
  };

})(typeof window !== 'undefined' ? window : this);

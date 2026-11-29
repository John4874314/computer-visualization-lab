/* ==========================================================================
   排序算法引擎
   ---------------------------------------------------------------------------
   设计要点：
   1. 每个排序算法都是一个「生成器函数」(function*)。
      它每执行一步，就 yield 一个「快照帧」，描述当前数组状态与高亮信息。
   2. 可视化层只负责把帧画出来，完全不关心算法内部逻辑。
      好处：算法可单步执行、可暂停、可调速、多个算法可并行跑同一份输入。
   3. 帧的格式统一为：
        { arr: [...当前数组], a: 主要高亮下标, b: 次要高亮下标,
          sorted: [已就位下标...], note: "本步说明" }
   ========================================================================== */

const SortAlgorithms = (() => {

  /* ------------------------------------------------------------------
     工具：把一行「说明文字」和数组状态打包成帧
     ------------------------------------------------------------------ */
  function frame(arr, a, b, sorted, note) {
    return {
      arr: arr.slice(),
      a: a === undefined ? -1 : a,
      b: b === undefined ? -1 : b,
      sorted: sorted ? sorted.slice() : [],
      note: note || ''
    };
  }

  /* ==================================================================
     一、冒泡排序 Bubble Sort
     思路：反复遍历数组，相邻两元素若逆序则交换；每轮结束最大值浮到末尾。
     复杂度：时间 O(n^2) / 空间 O(1) / 稳定
     ================================================================== */
  function* bubble(arr) {
    const n = arr.length;
    const sorted = [];
    for (let i = 0; i < n - 1; i++) {
      let swapped = false;
      for (let j = 0; j < n - 1 - i; j++) {
        // 高亮正在比较的两个相邻元素
        yield frame(arr, j, j + 1, sorted, `比较 a[${j}]=${arr[j]} 与 a[${j+1}]=${arr[j+1]}`);
        if (arr[j] > arr[j + 1]) {
          [arr[j], arr[j + 1]] = [arr[j + 1], arr[j]];
          swapped = true;
          yield frame(arr, j, j + 1, sorted, `逆序 → 交换`);
        }
      }
      sorted.unshift(n - 1 - i);  // 本轮最大值已就位
      yield frame(arr, -1, -1, sorted, `第 ${i + 1} 轮结束，a[${n - 1 - i}] 已就位`);
      if (!swapped) {
        // 优化：一轮下来没发生交换，说明已经有序
        for (let k = 0; k < n - 1 - i; k++) sorted.unshift(k);
        yield frame(arr, -1, -1, sorted, '本轮无交换 → 已有序，提前结束');
        break;
      }
    }
    sorted.length = 0;
    for (let k = 0; k < n; k++) sorted.push(k);
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     二、选择排序 Selection Sort
     思路：每轮在未排序区找到最小值，与未排序区首位交换。
     复杂度：时间 O(n^2) / 空间 O(1) / 不稳定
     ================================================================== */
  function* selection(arr) {
    const n = arr.length;
    const sorted = [];
    for (let i = 0; i < n - 1; i++) {
      let minIdx = i;
      for (let j = i + 1; j < n; j++) {
        yield frame(arr, minIdx, j, sorted, `当前最小 a[${minIdx}]=${arr[minIdx]}，比较 a[${j}]=${arr[j]}`);
        if (arr[j] < arr[minIdx]) {
          minIdx = j;
          yield frame(arr, minIdx, j, sorted, `发现更小值 → 记录 a[${j}]=${arr[j]}`);
        }
      }
      if (minIdx !== i) {
        [arr[i], arr[minIdx]] = [arr[minIdx], arr[i]];
        yield frame(arr, i, minIdx, sorted, `交换 a[${i}] ↔ a[${minIdx}]`);
      }
      sorted.push(i);
      yield frame(arr, -1, -1, sorted, `a[${i}] 已就位`);
    }
    sorted.push(n - 1);
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     三、插入排序 Insertion Sort
     思路：把数组看作「已排序前缀 + 待插入后缀」，逐个把后缀首元素插入前缀正确位置。
     复杂度：时间 O(n^2)（近乎有序时接近 O(n)）/ 空间 O(1) / 稳定
     ================================================================== */
  function* insertion(arr) {
    const n = arr.length;
    const sorted = [0];
    yield frame(arr, -1, -1, sorted, 'a[0] 视为已排序区');
    for (let i = 1; i < n; i++) {
      const key = arr[i];
      let j = i - 1;
      yield frame(arr, i, -1, sorted, `取出 key=${key}，准备插入已排序区`);
      while (j >= 0 && arr[j] > key) {
        arr[j + 1] = arr[j];   // 元素后移
        yield frame(arr, j, j + 1, sorted, `${arr[j]} > ${key} → 后移`);
        j--;
      }
      arr[j + 1] = key;        // 插入到正确位置
      sorted.push(i);
      yield frame(arr, j + 1, -1, sorted, `key=${key} 插入到位置 ${j + 1}`);
    }
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     四、希尔排序 Shell Sort
     思路：按增量 gap 分组做插入排序，逐步缩小 gap 至 1。
     复杂度：时间 O(n^1.3)~O(n^2) / 空间 O(1) / 不稳定
     ================================================================== */
  function* shell(arr) {
    const n = arr.length;
    const sorted = [];
    // Knuth 增量序列：1, 4, 13, 40, ... 取不超过 n/3 的最大值
    let gap = 1;
    while (gap < n / 3) gap = gap * 3 + 1;

    for (; gap >= 1; gap = Math.floor(gap / 3)) {
      yield frame(arr, -1, -1, sorted, `当前增量 gap=${gap}，开始分组插入排序`);
      for (let i = gap; i < n; i++) {
        const key = arr[i];
        let j = i - gap;
        yield frame(arr, i, -1, sorted, `gap=${gap}：取出 a[${i}]=${key}`);
        while (j >= 0 && arr[j] > key) {
          arr[j + gap] = arr[j];
          yield frame(arr, j, j + gap, sorted, `${arr[j]} 后移 ${gap} 位`);
          j -= gap;
        }
        arr[j + gap] = key;
        yield frame(arr, j + gap, -1, sorted, `插入到位置 ${j + gap}`);
      }
    }
    for (let k = 0; k < n; k++) sorted.push(k);
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     五、归并排序 Merge Sort
     思路：分治。递归把数组对半拆开，再两两合并有序子数组。
     复杂度：时间 O(n log n) / 空间 O(n) / 稳定
     ================================================================== */
  function* merge(arr) {
    const n = arr.length;
    const sorted = [];

    // 合并 [lo, mid] 与 [mid+1, hi] 两段有序区间
    function* doMerge(lo, mid, hi) {
      const left  = arr.slice(lo, mid + 1);
      const right = arr.slice(mid + 1, hi + 1);
      let i = 0, j = 0, k = lo;

      yield frame(arr, lo, hi, sorted, `合并区间 [${lo},${mid}] 与 [${mid+1},${hi}]`);

      while (i < left.length && j < right.length) {
        yield frame(arr, lo + i, mid + 1 + j, sorted,
          `比较左 ${left[i]} 与右 ${right[j]}`);
        if (left[i] <= right[j]) {
          arr[k] = left[i++];     // <= 保证了稳定性
        } else {
          arr[k] = right[j++];
        }
        yield frame(arr, k, -1, sorted, `写入 a[${k}]=${arr[k]}`);
        k++;
      }
      while (i < left.length) {
        arr[k] = left[i++];
        yield frame(arr, k, -1, sorted, `左剩余写入 a[${k}]=${arr[k]}`);
        k++;
      }
      while (j < right.length) {
        arr[k] = right[j++];
        yield frame(arr, k, -1, sorted, `右剩余写入 a[${k}]=${arr[k]}`);
        k++;
      }
    }

    // 自底向上：从小到大逐步合并，方便可视化
    for (let width = 1; width < n; width *= 2) {
      for (let lo = 0; lo < n; lo += width * 2) {
        const mid = Math.min(lo + width - 1, n - 1);
        const hi  = Math.min(lo + width * 2 - 1, n - 1);
        if (mid < hi) yield* doMerge(lo, mid, hi);
      }
      yield frame(arr, -1, -1, sorted, `宽度 ${width * 2} 的合并完成`);
    }

    for (let k = 0; k < n; k++) sorted.push(k);
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     六、快速排序 Quick Sort
     思路：分治 + 分区。选基准 pivot，把小于它的放左边、大的放右边，再递归两侧。
     实现：迭代式 + Lomuto 分区 + 三数取中，避免深递归。
     复杂度：时间 O(n log n) 平均 / O(n^2) 最坏 / 空间 O(log n) / 不稳定
     ================================================================== */
  function* quick(arr) {
    const n = arr.length;
    const sorted = [];
    const stack = [[0, n - 1]];

    // 三数取中，把中位数换到区间末尾作为 pivot，缓解最坏情况
    function medianOfThree(lo, hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (arr[mid] < arr[lo]) [arr[lo], arr[mid]] = [arr[mid], arr[lo]];
      if (arr[hi] < arr[lo])  [arr[lo], arr[hi]]  = [arr[hi], arr[lo]];
      if (arr[hi] < arr[mid]) [arr[mid], arr[hi]] = [arr[hi], arr[mid]];
      // 此时 arr[mid] 是中位数，把它换到 hi-0 位置（若 hi != mid）
      [arr[mid], arr[hi]] = [arr[hi], arr[mid]];
      return arr[hi];
    }

    while (stack.length) {
      const [lo, hi] = stack.pop();
      if (lo >= hi) {
        if (lo === hi) { sorted.push(lo); yield frame(arr, lo, -1, sorted, `a[${lo}] 单元素，天然有序`); }
        continue;
      }

      const pivot = medianOfThree(lo, hi);
      yield frame(arr, hi, -1, sorted, `区间 [${lo},${hi}]，基准 pivot=${pivot}（三数取中）`);

      // Lomuto 分区
      let i = lo;
      for (let j = lo; j < hi; j++) {
        yield frame(arr, j, hi, sorted, `比较 a[${j}]=${arr[j]} 与 pivot=${pivot}`);
        if (arr[j] < pivot) {
          if (i !== j) {
            [arr[i], arr[j]] = [arr[j], arr[i]];
            yield frame(arr, i, j, sorted, `小于 pivot → 交换到左区`);
          }
          i++;
        }
      }
      [arr[i], arr[hi]] = [arr[hi], arr[i]];
      yield frame(arr, i, hi, sorted, `pivot 归位到下标 ${i}`);
      sorted.push(i);

      // 先压右区间再压左区间，保证左区间先处理（与递归顺序一致）
      stack.push([i + 1, hi]);
      stack.push([lo, i - 1]);
    }

    sorted.length = 0;
    for (let k = 0; k < n; k++) sorted.push(k);
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     七、堆排序 Heap Sort
     思路：先把数组建成大顶堆，再反复把堆顶（最大值）换到末尾并缩小堆。
     复杂度：时间 O(n log n) / 空间 O(1) / 不稳定
     ================================================================== */
  function* heap(arr) {
    const n = arr.length;
    const sorted = [];

    // 下沉调整：让下标 i 的子树重新满足大顶堆性质
    function* siftDown(i, size) {
      while (true) {
        let largest = i;
        const l = 2 * i + 1;
        const r = 2 * i + 2;
        if (l < size) {
          yield frame(arr, i, l, sorted, `比较父 a[${i}]=${arr[i]} 与左子 a[${l}]=${arr[l]}`);
          if (arr[l] > arr[largest]) largest = l;
        }
        if (r < size) {
          yield frame(arr, i, r, sorted, `比较 a[${largest}]=${arr[largest]} 与右子 a[${r}]=${arr[r]}`);
          if (arr[r] > arr[largest]) largest = r;
        }
        if (largest === i) break;
        [arr[i], arr[largest]] = [arr[largest], arr[i]];
        yield frame(arr, i, largest, sorted, `子节点更大 → 交换，继续下沉`);
        i = largest;
      }
    }

    // 建堆：从最后一个非叶节点开始往前下沉
    yield frame(arr, -1, -1, sorted, '开始建大顶堆');
    for (let i = Math.floor(n / 2) - 1; i >= 0; i--) {
      yield* siftDown(i, n);
    }
    yield frame(arr, -1, -1, sorted, '大顶堆构建完成，堆顶为最大值');

    // 逐个取堆顶放到末尾
    for (let end = n - 1; end > 0; end--) {
      [arr[0], arr[end]] = [arr[end], arr[0]];
      sorted.unshift(end);
      yield frame(arr, 0, end, sorted, `堆顶最大值换到 a[${end}]，已就位`);
      yield* siftDown(0, end);
    }
    sorted.length = 0;
    for (let k = 0; k < n; k++) sorted.push(k);
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     八、计数排序 Counting Sort
     思路：统计每个值出现次数，按值从小到大回填。仅适用于非负整数。
     复杂度：时间 O(n + k) / 空间 O(k) / 稳定
     ================================================================== */
  function* counting(arr) {
    const n = arr.length;
    const sorted = [];
    if (n === 0) { yield frame(arr, -1, -1, sorted, '空数组，无需排序'); return; }
    if (n === 1) { sorted.push(0); yield frame(arr, -1, -1, sorted, '单元素，天然有序'); return; }

    const max = Math.max(...arr);
    const count = new Array(max + 1).fill(0);

    yield frame(arr, -1, -1, sorted, `最大值 ${max}，开设长度 ${max + 1} 的计数数组`);

    for (let i = 0; i < n; i++) {
      count[arr[i]]++;
      yield frame(arr, i, -1, sorted, `统计 a[${i}]=${arr[i]}，其计数变为 ${count[arr[i]]}`);
    }

    // 回填：这里直接按值顺序写回，天然稳定（同值相对顺序由原数组决定）
    let k = 0;
    for (let v = 0; v <= max; v++) {
      while (count[v] > 0) {
        arr[k] = v;
        sorted.push(k);
        yield frame(arr, k, -1, sorted, `回填值 ${v} 到 a[${k}]`);
        count[v]--;
        k++;
      }
    }
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     九、基数排序 Radix Sort（LSD，最低位优先）
     思路：按个位、十位、百位……依次做「桶分配 + 收集」，最终有序。
     复杂度：时间 O(d(n+k)) / 空间 O(n+k) / 稳定
     ================================================================== */
  function* radix(arr) {
    const n = arr.length;
    const sorted = [];
    if (n === 0) { yield frame(arr, -1, -1, sorted, '空数组，无需排序'); return; }
    if (n === 1) { sorted.push(0); yield frame(arr, -1, -1, sorted, '单元素，天然有序'); return; }

    const max = Math.max(...arr);
    let exp = 1;                    // 当前处理的位权：1(个位) 10(十位) 100...

    while (Math.floor(max / exp) > 0) {
      yield frame(arr, -1, -1, sorted, `按 ${exp} 位（${exp === 1 ? '个位' : exp === 10 ? '十位' : exp + ' 位'}）分配`);
      const buckets = Array.from({ length: 10 }, () => []);

      // 分配到 0~9 号桶
      for (let i = 0; i < n; i++) {
        const d = Math.floor(arr[i] / exp) % 10;
        buckets[d].push(arr[i]);
        yield frame(arr, i, -1, sorted, `a[${i}]=${arr[i]} 的当前位为 ${d} → 放入桶 ${d}`);
      }

      // 依次收集回原数组（先入先出 → 保证稳定）
      let k = 0;
      for (let d = 0; d < 10; d++) {
        for (const val of buckets[d]) {
          arr[k] = val;
          yield frame(arr, k, -1, sorted, `从桶 ${d} 取回 ${val} 到 a[${k}]`);
          k++;
        }
      }
      exp *= 10;
    }
    for (let k = 0; k < n; k++) sorted.push(k);
    yield frame(arr, -1, -1, sorted, '排序完成');
  }

  /* ==================================================================
     算法注册表：集中声明元数据，供 UI 读取
     complexity 采用与教材一致的表述
     ================================================================== */
  const registry = [
    { id: 'bubble',    name: '冒泡排序',  fn: bubble,    avg: 'O(n²)',      worst: 'O(n²)',      space: 'O(1)',     stable: true,  color: '#2563eb',
      desc: '相邻比较交换，每轮把最大值冒到末尾。适合教学演示。' },
    { id: 'selection', name: '选择排序',  fn: selection, avg: 'O(n²)',      worst: 'O(n²)',      space: 'O(1)',     stable: false, color: '#8b5cf6',
      desc: '每轮选出未排序区最小值，与区首交换。交换次数最少。' },
    { id: 'insertion', name: '插入排序',  fn: insertion, avg: 'O(n²)',      worst: 'O(n²)',      space: 'O(1)',     stable: true,  color: '#14b8a6',
      desc: '像整理扑克牌，把元素插入已排序区。近乎有序时接近 O(n)。' },
    { id: 'shell',     name: '希尔排序',  fn: shell,     avg: 'O(n^1.3)',   worst: 'O(n²)',      space: 'O(1)',     stable: false, color: '#f59e0b',
      desc: '按增量分组插入排序，逐步缩小增量。插入排序的升级版。' },
    { id: 'merge',     name: '归并排序',  fn: merge,     avg: 'O(n log n)', worst: 'O(n log n)', space: 'O(n)',     stable: true,  color: '#ec4899',
      desc: '分治：拆半后合并有序子数组。最坏情况依然稳定高效。' },
    { id: 'quick',     name: '快速排序',  fn: quick,     avg: 'O(n log n)', worst: 'O(n²)',      space: 'O(log n)', stable: false, color: '#ef4444',
      desc: '分区 + 分治，平均性能最优。本实现含三数取中优化。' },
    { id: 'heap',      name: '堆排序',    fn: heap,      avg: 'O(n log n)', worst: 'O(n log n)', space: 'O(1)',     stable: false, color: '#0ea5e9',
      desc: '建大顶堆后反复取堆顶。原地排序且最坏情况有保证。' },
    { id: 'counting',  name: '计数排序',  fn: counting,  avg: 'O(n+k)',     worst: 'O(n+k)',     space: 'O(k)',     stable: true,  color: '#10b981',
      desc: '统计频次后直接回填。仅适用于非负整数，范围不宜过大。' },
    { id: 'radix',     name: '基数排序',  fn: radix,     avg: 'O(d(n+k))',  worst: 'O(d(n+k))',  space: 'O(n+k)',   stable: true,  color: '#6366f1',
      desc: '按个位、十位、百位依次分配收集。适合定长整数排序。' }
  ];

  return { registry, frame };

})();

// 挂到全局，供页面脚本使用（file:// 下不使用 ES Module，避免跨域限制）
window.SortAlgorithms = SortAlgorithms;

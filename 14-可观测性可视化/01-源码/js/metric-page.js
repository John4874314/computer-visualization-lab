/**
 * 可观测性可视化 —— 指标页面
 */
(function (global) {
  'use strict';

  var O = global.ObsAlgorithms;

  var state = {
    sampCount: 1000,
    tailPct: 1,
    samples: [],
    summary: null,
    buckets: null,
    injectReset: true,
    threshold: 500,
    forDuration: 3
  };

  function init() {
    bindRange('sampCountRange', 'sampCountVal', function (v) {
      state.sampCount = v;
      regen();
    });

    bindRange('tailRange', 'tailVal', function (v) {
      state.tailPct = v;
      regen();
    }, function (v) { return v + '%'; });

    document.getElementById('btnRegenSamp').addEventListener('click', function () {
      /* 换一个 seed 重新采样 */
      state.sampCount = state.sampCount;  /* 保持 */
      regenWithSeed(Math.floor(Math.random() * 1000) + 1);
    });

    document.getElementById('injectReset').addEventListener('change', function () {
      state.injectReset = this.checked;
      renderCounter();
    });

    bindRange('threshRange', 'threshVal', function (v) {
      state.threshold = v;
      renderAlert();
    });

    bindRange('forRange', 'forVal', function (v) {
      state.forDuration = v;
      renderAlert();
    });

    regen();
  }

  var currentSeed = 7;

  function bindRange(id, labelId, cb, fmt) {
    var el = document.getElementById(id);
    var lb = document.getElementById(labelId);
    if (!el) return;

    el.addEventListener('input', function () {
      var v = Number(this.value);
      lb.textContent = fmt ? fmt(v) : v;
      cb(v);
    });
    lb.textContent = fmt ? fmt(Number(el.value)) : el.value;
  }

  function regenWithSeed(seed) {
    currentSeed = seed;
    regen();
  }

  function regen() {
    /* 按长尾比例生成样本 */
    state.samples = genWithTail(state.sampCount, state.tailPct / 100, currentSeed);
    state.summary = O.latencySummary(state.samples);
    state.buckets = O.buildBuckets(state.samples, O.DEFAULT_BUCKETS);

    renderQuantiles();
    renderHistogram();
    renderBuckets();
    renderErrors();
    renderCounter();
    renderAlert();
  }

  /**
   * 按指定长尾比例生成样本。
   * 测试里用的是固定 1%，这里做成可调，能直观看到长尾变粗时 p99 怎么涨。
   */
  function genWithTail(n, tailPct, seed) {
    var rnd = O.makeRandom(seed);
    var out = [];
    var tailCut = 1 - tailPct;
    var slowCut = tailCut - (1 - tailCut) * 0.9;

    for (var i = 0; i < n; i++) {
      var r = rnd();
      if (r < slowCut) {
        out.push(20 + rnd() * 60);          /* 正常：20-80ms */
      } else if (r < tailCut) {
        out.push(80 + rnd() * 320);          /* 慢：80-400ms */
      } else {
        out.push(400 + rnd() * 2600);        /* 极慢：400-3000ms */
      }
    }
    return out;
  }

  /* ---------- 分位数 ---------- */
  function renderQuantiles() {
    var s = state.summary;
    var box = document.getElementById('quantBox');

    /* 条形的分母用 p99，不用 max。
       第一版用 max（2469ms）做分母，p50（52ms）只占 2% 宽，
       条几乎看不见 —— 一张图看不出「平均值骗人」这个核心结论。
       改用 p99 做分母，max 单独标出超出的部分。 */
    var scaleMax = s.p99 || 1;

    var rows = [
      { name: '平均', v: s.mean, color: '#94a3b8' },
      { name: 'p50', v: s.p50, color: '#0e7490' },
      { name: 'p90', v: s.p90, color: '#0891b2' },
      { name: 'p95', v: s.p95, color: '#4338ca' },
      { name: 'p99', v: s.p99, color: '#b45309' },
      { name: 'max', v: s.max, color: '#dc2626' }
    ];

    var html = '';
    rows.forEach(function (r) {
      /* 超过 p99 的值（只有 max）压到 100% 并加斜纹提示 */
      var over = r.v > scaleMax;
      var w = Math.min(100, r.v / scaleMax * 100);
      var bg = over
        ? 'repeating-linear-gradient(45deg,' + r.color + ',' + r.color + ' 6px,' +
          'rgba(220,38,38,.35) 6px, rgba(220,38,38,.35) 12px)'
        : r.color;

      html += '<div class="q-row">' +
        '<span class="q-name" style="color:' + r.color + '">' + r.name + '</span>' +
        '<span class="q-track"><span class="q-fill" style="width:' + w.toFixed(1) +
        '%;background:' + bg + '"></span></span>' +
        '<span class="q-val" style="color:' + r.color + '">' +
        r.v.toFixed(1) + 'ms</span>' +
        '</div>';
    });

    box.innerHTML = html;

    var ratio = s.mean ? (s.p99 / s.mean) : 1;
    var v = document.getElementById('quantVerdict');
    v.className = 'verdict warn';
    v.innerHTML = '平均值 <strong>' + s.mean.toFixed(1) + 'ms</strong>，' +
      'p99 <strong>' + s.p99.toFixed(1) + 'ms</strong> —— ' +
      'p99 是平均值的 <strong>' + ratio.toFixed(1) + ' 倍</strong>。<br>' +
      '只看平均值会以为一切正常，但 1% 的用户在等 ' +
      s.p99.toFixed(0) + 'ms 以上，最慢的甚至 ' + s.max.toFixed(0) + 'ms' +
      '（斜纹条已超出量程）。';
  }

  /* ---------- 直方图 ---------- */
  function renderHistogram() {
    var chart = document.getElementById('histChart');
    var labels = document.getElementById('histLabels');
    var buckets = state.buckets;

    /* 算每个桶的增量 */
    var deltas = [];
    var prev = 0;
    buckets.forEach(function (b) {
      deltas.push(b.count - prev);
      prev = b.count;
    });

    var maxD = Math.max.apply(null, deltas) || 1;
    var html = '';

    deltas.forEach(function (d, i) {
      var h = (d / maxD * 100);
      html += '<div class="hist-bar" style="height:' + Math.max(2, h).toFixed(1) + '%"' +
        ' title="桶 ' + i + '：' + d + ' 个样本"></div>';
    });
    chart.innerHTML = html;

    var lhtml = '';
    buckets.forEach(function (b) {
      var label = b.le === Infinity ? '∞' : String(b.le);
      lhtml += '<span>' + label + '</span>';
    });
    labels.innerHTML = lhtml;
  }

  function renderBuckets() {
    var body = document.getElementById('bucketBody');
    var buckets = state.buckets;
    var html = '';
    var prev = 0;

    buckets.forEach(function (b) {
      var inBucket = b.count - prev;
      html += '<tr>' +
        '<td class="num">' + (b.le === Infinity ? '∞' : b.le) + '</td>' +
        '<td class="num">' + b.count + '</td>' +
        '<td class="num" style="color:' + (inBucket ? 'var(--brand)' : 'var(--text-mute)') +
        ';font-weight:' + (inBucket ? '700' : '400') + '">' + inBucket + '</td>' +
        '</tr>';
      prev = b.count;
    });

    body.innerHTML = html;
  }

  /* ---------- 精确 vs 桶估算 ---------- */
  function renderErrors() {
    var body = document.getElementById('errBody');
    var samples = state.samples;
    var buckets = state.buckets;

    var qs = [0.5, 0.9, 0.95, 0.99];
    var html = '';
    var maxErr = 0;

    qs.forEach(function (q) {
      var exact = O.exactQuantile(samples, q);
      var est = O.histogramQuantile(buckets, q);
      var err = exact ? Math.abs(est - exact) / exact : 0;
      if (err > maxErr) maxErr = err;

      var errCls = err < 0.1 ? 'ok' : (err < 0.3 ? 'warn' : 'bad');

      html += '<tr>' +
        '<td style="font-family:var(--mono);font-weight:700">p' + (q * 100) + '</td>' +
        '<td class="num">' + exact.toFixed(1) + 'ms</td>' +
        '<td class="num">' + (est === null ? '—' : est.toFixed(1) + 'ms') + '</td>' +
        '<td class="num"><span class="tag ' + errCls + '">' +
        (err * 100).toFixed(0) + '%</span></td>' +
        '</tr>';
    });

    body.innerHTML = html;

    document.getElementById('errHint').textContent =
      '最大误差 ' + (maxErr * 100).toFixed(0) + '%';

    var v = document.getElementById('errVerdict');
    v.className = maxErr > 0.3 ? 'verdict warn' : 'verdict info';
    v.innerHTML = '桶估算的最大误差是 <strong>' + (maxErr * 100).toFixed(0) + '%</strong>。' +
      '这是直方图的固有代价 —— 桶内均匀分布的假设并不总成立。<br>' +
      '所以 SLO 关键指标要么用更细的桶，要么用 t-digest / DDSketch 这类算法。';
  }

  /* ---------- Counter ---------- */
  function renderCounter() {
    var body = document.getElementById('counterBody');

    /* 构造一组递增的 counter 点。
       t 用毫秒 —— counterRate 的契约是毫秒时间戳、返回每秒速率。
       第一版这里用秒（t=0,1,2…），却仍乘 1000，结果速率被放大 1000 倍，
       页面上出现「198000/s」这种荒谬数字。 */
    var points = [];
    var v = 0;
    for (var i = 0; i <= 12; i++) {
      v += 80 + Math.floor(Math.abs(Math.sin(i * 1.7)) * 120);
      points.push({ t: i * 1000, v: v });
    }

    /* 在第 6 个点注入重置 */
    if (state.injectReset) {
      points[6] = { t: 6000, v: 40 };
      for (var j = 7; j < points.length; j++) {
        points[j] = {
          t: j * 1000,
          v: points[j - 1].v + 80 + Math.floor(Math.abs(Math.sin(j * 1.7)) * 120)
        };
      }
    }

    var r = O.counterRate(points);
    var rateMap = {};
    r.rates.forEach(function (x) { rateMap[x.t] = x; });

    var html = '';
    points.forEach(function (p, idx) {
      var rt = rateMap[p.t];
      var stateHtml = '';

      if (rt) {
        if (rt.reset) {
          stateHtml = '<span class="tag bad">重置</span>';
        } else {
          stateHtml = '<span class="tag ok">正常</span>';
        }
      } else {
        stateHtml = '<span style="color:var(--text-mute);font-size:10px">起点</span>';
      }

      var rateText = rt ? rt.rate.toFixed(1) : '—';
      var rateColor = rt && rt.rate < 0 ? '#dc2626' : 'var(--text)';

      html += '<tr>' +
        '<td class="num">' + (p.t / 1000) + 's</td>' +
        '<td class="num">' + p.v + '</td>' +
        '<td class="num" style="color:' + rateColor + ';font-weight:700">' +
        rateText + '</td>' +
        '<td>' + stateHtml + '</td>' +
        '</tr>';
    });

    body.innerHTML = html;

    document.getElementById('resetHint').textContent =
      state.injectReset ? ('检测到 ' + r.resets.length + ' 次重置') : '无重置';

    var v2 = document.getElementById('counterVerdict');
    if (state.injectReset) {
      v2.className = 'verdict warn';
      v2.innerHTML = 't=6s 时 counter 从 <strong>' +
        (points[5].v) + '</strong> 掉到 <strong>40</strong> —— 进程重启了。<br>' +
        '如果不做重置检测，直接算 <code>(40 - ' + points[5].v + ') / 1s</code>' +
        ' 会得到 <strong>' + (40 - points[5].v).toFixed(0) + '/s</strong> 这种荒谬值。<br>' +
        '正确处理：当作从 0 涨到 40，速率 = <strong>40/s</strong>。';
    } else {
      v2.className = 'verdict ok';
      v2.innerHTML = '没有重置，counter 单调递增，速率计算正常。' +
        '取消勾选上面的开关对比一下。';
    }
  }

  /* ---------- 告警 ---------- */
  function renderAlert() {
    var body = document.getElementById('alertBody');

    /* 构造一条含尖峰 + 持续超限的序列 */
    var series = [
      { t: 0, v: 120 },
      { t: 1, v: 150 },
      { t: 2, v: 620 },   /* 尖峰 */
      { t: 3, v: 130 },
      { t: 4, v: 140 },
      { t: 5, v: 580 },
      { t: 6, v: 610 },
      { t: 7, v: 640 },
      { t: 8, v: 590 },
      { t: 9, v: 620 },
      { t: 10, v: 130 },
      { t: 11, v: 120 }
    ];

    var r = O.evaluateAlert(series, {
      threshold: state.threshold,
      forDuration: state.forDuration
    });

    var html = '';
    r.states.forEach(function (s) {
      var cls = s.state === 'firing' ? 'bad'
        : (s.state === 'pending' ? 'warn' : 'ok');
      var text = s.state === 'firing' ? 'firing'
        : (s.state === 'pending' ? 'pending' : 'inactive');

      html += '<tr>' +
        '<td class="num">' + s.t + '</td>' +
        '<td class="num" style="color:' + (s.breach ? '#dc2626' : 'var(--text-mute)') +
        ';font-weight:' + (s.breach ? '700' : '400') + '">' + s.v + '</td>' +
        '<td><span class="tag ' + cls + '">' + text + '</span></td>' +
        '</tr>';
    });

    body.innerHTML = html;

    var v = document.getElementById('alertVerdict');
    if (r.everFired) {
      v.className = 'verdict warn';
      v.innerHTML = '告警<strong>触发了</strong>（firing ' + r.firingCount + ' 拍）。<br>' +
        't=2 的单点尖峰被压成 pending 没有响 —— 这就是 <code>for=' +
        state.forDuration + '</code> 的作用。<br>' +
        't=5 之后持续超阈值，' + state.forDuration + ' 拍后正式 firing。';
    } else {
      v.className = 'verdict ok';
      v.innerHTML = '告警<strong>没有触发</strong>。当前 <code>for=' +
        state.forDuration + '</code>，超阈值持续时间不够。<br>' +
        '把 for 调小一点，或者把阈值调低，就能看到它响。';
    }
  }

  global.CGPages = global.CGPages || {};
  global.CGPages.metric = {
    init: init,
    onShow: function () {
      renderQuantiles();
      renderHistogram();
      renderBuckets();
      renderErrors();
      renderCounter();
      renderAlert();
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);

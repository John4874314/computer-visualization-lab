/**
 * ============================================================================
 * TCP 拥塞控制与流量控制引擎
 * ============================================================================
 *
 * 一、拥塞控制（以「轮次 RTT」为推进单位）
 * ---------------------------------------------------------------------------
 * 慢启动：cwnd 每经过一个 RTT 翻倍，直到达到 ssthresh。
 * 拥塞避免：cwnd 每经过一个 RTT 只加 1（线性增长）。
 * 超时     ：ssthresh = max(cwnd / 2, 2)，cwnd 直接打回 1，重新慢启动。
 * 三个重复确认（快重传 + 快恢复）：
 *           ssthresh = max(cwnd / 2, 2)，cwnd = ssthresh，直接进入拥塞避免，
 *           不必像超时那样回到 1 —— 这是快恢复相对超时的关键优势。
 *
 * 本实现采用「不越界」的慢启动写法：翻倍时若会超过 ssthresh，就直接取
 * ssthresh。真实 TCP 由 ACK 到达节奏决定，可能小幅越过阈值，但教学上
 * 这种写法边界清晰、可以逐轮手工推演，更适合对照讲解。
 *
 * 手工推演基准（cwnd 初值 1，ssthresh 初值 8，共 20 轮，无事件）：
 *   轮次 1~4 : 1 → 2 → 4 → 8      （慢启动翻倍）
 *   轮次 5 起: 9 → 10 → 11 → …    （拥塞避免线性加一）
 *
 * 二、流量控制
 * ---------------------------------------------------------------------------
 * 接收方通过 rwnd（接收窗口）通告自己还能收多少，发送方实际可发
 * 「有效窗口 = min(cwnd, rwnd)」。二者取小，正是「拥塞控制看网络、
 * 流量控制看对方」的体现。
 * ============================================================================
 */
(function (root) {
  'use strict';

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  /* 拥塞控制阶段说明（界面图例 / 文档共用） */
  var PHASES = {
    slowstart: {
      key: 'slowstart', name: '慢启动',
      color: '#10b981',
      desc: 'cwnd 从 1 开始，每过一个 RTT 翻倍。增长极快，用来快速探到网络容量。'
    },
    ca: {
      key: 'ca', name: '拥塞避免',
      color: '#4f6ef7',
      desc: 'cwnd 已经接近阈值，改为每 RTT 只加 1，线性增长，缓慢逼近上限。'
    }
  };

  var EVENTS = {
    timeout: { key: 'timeout', name: '超时', color: '#ef4444', desc: '判定为严重拥塞：阈值减半，cwnd 打回 1' },
    tripleDupAck: { key: 'tripleDupAck', name: '三个重复确认', color: '#f59e0b', desc: '网络只是丢了个别报文：快重传 + 快恢复，阈值减半但 cwnd 不必回到 1' }
  };

  /* ------------------------------------------------------------------
   * 主模拟：每轮 yield 一帧
   *   cfg = {
   *     cwnd 初值 / ssthresh 初值
   *     rounds : 模拟多少轮
   *     events : [{round: 6, type: 'timeout' | 'tripleDupAck'}, ...]
   *              表示「第 round 轮结束时」发生该事件
   *     rwnd   : 接收方通告窗口的初值
   *     rwndScript : [{round: 5, value: 4}, ...] 接收方中途调整窗口
   *     mss    : 一个报文段的大小，仅用于展示换算后的字节数
   *   }
   * ------------------------------------------------------------------ */
  function* simulate(cfg) {
    cfg = cfg || {};
    var cwnd = cfg.cwnd === undefined ? 1 : cfg.cwnd;
    var ssthresh = cfg.ssthresh === undefined ? 8 : cfg.ssthresh;
    var rounds = cfg.rounds || 20;
    var events = (cfg.events || []).slice();
    var rwnd = cfg.rwnd === undefined ? 12 : cfg.rwnd;
    var rwndScript = (cfg.rwndScript || []).slice();
    var mss = cfg.mss || 1;

    var t = 0;
    var seq = [];
    var log = [];

    function evOf(r) {
      var e = events.filter(function (x) { return x.round === r; });
      return e.length ? e[0] : null;
    }
    function rwndOf(r) {
      var s = rwndScript.filter(function (x) { return x.round === r; });
      return s.length ? s[s.length - 1].value : null;
    }

    /* 起始帧 */
    var f0 = {
      round: 0, t: 0, cwnd: cwnd, ssthresh: ssthresh, rwnd: rwnd,
      state: cwnd < ssthresh ? 'slowstart' : 'ca',
      event: null, effWin: Math.min(cwnd, rwnd), mss: mss,
      note: '初始：cwnd=' + cwnd + '，ssthresh=' + ssthresh + '，接收方通告 rwnd=' + rwnd,
      log: []
    };
    seq.push(f0);
    yield f0;
    log.push('t=0 ' + f0.note);

    for (var r = 1; r <= rounds; r++) {
      t += 1;

      /* 接收方可能在这一轮调整窗口 */
      var rw = rwndOf(r);
      if (rw !== null) rwnd = rw;

      var state = cwnd < ssthresh ? 'slowstart' : 'ca';
      var ev = evOf(r);

      var note;

      if (ev && ev.type === 'timeout') {
        /* 超时：阈值减半，cwnd 打回 1 */
        var newSs = Math.max(Math.floor(cwnd / 2), 2);
        note = '第 ' + r + ' 轮：报文超时 → 判定严重拥塞。ssthresh ' + ssthresh +
               ' → ' + newSs + '，cwnd 由 ' + cwnd + ' 打回 1，重新慢启动';
        ssthresh = newSs;
        cwnd = 1;
        state = 'slowstart';
      } else if (ev && ev.type === 'tripleDupAck') {
        /* 三个重复确认：阈值减半，cwnd = ssthresh（不回到 1） */
        var ns2 = Math.max(Math.floor(cwnd / 2), 2);
        note = '第 ' + r + ' 轮：收到 3 个重复确认 → 快重传 + 快恢复。ssthresh ' + ssthresh +
               ' → ' + ns2 + '，cwnd 由 ' + cwnd + ' 降为 ' + ns2 + '（未回到 1），转入拥塞避免';
        ssthresh = ns2;
        cwnd = ns2;
        state = 'ca';
      } else {
        var before = cwnd;
        if (state === 'slowstart') {
          var doubled = cwnd * 2;
          cwnd = doubled > ssthresh ? ssthresh : doubled;
          note = '第 ' + r + ' 轮：慢启动，cwnd 由 ' + before + ' 翻倍到 ' + cwnd +
                 (doubled > ssthresh ? '（本应到 ' + doubled + '，但不越过 ssthresh=' + ssthresh + '）' : '');
        } else {
          cwnd = cwnd + 1;
          note = '第 ' + r + ' 轮：拥塞避免，cwnd 由 ' + before + ' 线性加 1 到 ' + cwnd;
        }
      }

      if (rw !== null) {
        note += '；接收方把 rwnd 调整为 ' + rw + '（有效窗口随之变化）';
      }

      var eff = Math.min(cwnd, rwnd);
      if (eff === rwnd && rwnd < cwnd) {
        note += '。此时 rwnd < cwnd，发得多少由接收方说了算';
      } else if (eff === cwnd && cwnd < rwnd) {
        note += '。此时 cwnd < rwnd，发得多少由网络拥塞程度说了算';
      } else {
        note += '。此时 cwnd = rwnd';
      }

      log.push('t=' + t + ' cwnd=' + cwnd + ' ssthresh=' + ssthresh + ' rwnd=' + rwnd);
      if (ev) log.push('   ^ 事件：' + EVENTS[ev.type].name);

      var fr = {
        round: r, t: t,
        cwnd: cwnd, ssthresh: ssthresh, rwnd: rwnd,
        state: state,
        event: ev ? ev.type : null,
        effWin: eff,
        mss: mss,
        note: note,
        log: log.slice()
      };
      seq.push(fr);
      yield fr;
    }

    return {
      rounds: rounds,
      finalCwnd: cwnd,
      finalSsthresh: ssthresh,
      finalRwnd: rwnd,
      maxCwnd: Math.max.apply(null, seq.map(function (f) { return f.cwnd; })),
      timeouts: events.filter(function (e) { return e.type === 'timeout'; }).length,
      fastRecoveries: events.filter(function (e) { return e.type === 'tripleDupAck'; }).length,
      frames: seq
    };
  }

  function run(cfg) {
    var g = simulate(cfg);
    var frames = [];
    var r = g.next();
    while (!r.done) { frames.push(r.value); r = g.next(); }
    r.value.frames = frames;
    return { frames: frames, result: r.value };
  }

  /* 纯函数版：只取某一轮的 cwnd 序列，便于测试与对比 */
  function cwndSeries(cfg) {
    return run(cfg).frames.map(function (f) { return f.cwnd; });
  }

  root.CongestionControl = {
    simulate: simulate,
    run: run,
    cwndSeries: cwndSeries,
    PHASES: PHASES,
    EVENTS: EVENTS
  };

})(typeof window !== 'undefined' ? window : this);

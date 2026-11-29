/**
 * ============================================================================
 * 可靠传输协议引擎 —— 停等协议 / 后退 N 帧 GBN / 选择重传 SR
 * ============================================================================
 *
 * 设计要点
 * ---------------------------------------------------------------------------
 * 整个模拟写成一个 generator，每个时间单位（tick）yield 出一「帧」完整状态。
 * 算法逻辑里不含任何 DOM 代码，因此可以被 Node 直接加载做自动化测试。
 *
 * 时间语义（全项目统一）：
 *   · 第 0 帧是初始状态，尚未发送任何东西。
 *   · 第 t 帧描述「第 t 个时间单位结束后」的系统状态（t >= 1）。
 *   · 单程传播时延 PROP = 1 tick，因此一个数据包 + 一个确认包的最小往返
 *     RTT = 2 tick。
 *
 * 每个 tick 的处理次序（这个次序决定了模拟结果，必须固定）：
 *   ① 数据到达接收方 —— 按序交付 / 乱序丢弃 / 缓存
 *   ② 接收方回送确认（ACK）—— 停等与 GBN 用累积确认，SR 用单独确认
 *   ③ 发送方收到 ACK —— 滑动窗口
 *   ④ 超时检查 —— 重传（GBN 整窗重传，SR 只重传丢失的那个）
 *   ⑤ 窗口允许时发送新包
 *
 * 丢包用「传输序号脚本」精确控制，保证模拟完全确定：
 *   lossData: [1]  表示第 1 次数据发送被丢弃（含重传，按发送次数计数）
 *   lossAck:  [2]  表示第 2 次 ACK 发送被丢弃
 * 这样测试可以手工推演出期望的传输次数。
 * ============================================================================
 */
(function (root) {
  'use strict';

  /* 单程传播时延：数据从发送方到接收方，或 ACK 从接收方回到发送方，各 1 tick */
  var PROP = 1;

  /* 默认超时时间。必须 > RTT(=2)，否则会把正常在途的包误判为超时 */
  var DEFAULT_TIMEOUT = 6;

  /* 模拟最多推进的时间单位，防止丢包脚本导致死循环 */
  var MAX_TICKS = 600;

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  /* ------------------------------------------------------------------
   * 状态初始化
   * ------------------------------------------------------------------ */
  function initState(N) {
    return {
      base: 0,            // 发送窗口左边界：最小的「尚未被确认」的序号
      nextSeq: 0,         // 下一个可用的新序号（从未发送过）
      acked: new Array(N).fill(false),
      sentAt: {},         // 每个序号最近一次发送的时刻，用于超时判断
      inflightData: [],   // 信道中的数据包 {seq, arriveAt, txOrd}
      inflightAck: [],    // 信道中的确认包 {ack, arriveAt, txOrd}
      recvExpected: 0,    // 接收方期待的下一个按序序号（停等 / GBN 用）
      recvBuffer: [],     // 接收缓存（SR 用：乱序到达的包先存起来）
      delivered: [],      // 已经交付给上层应用的序号序列（必须有序、无重复）
      dataLog: [],        // 数据发送流水：{seq, t, lost, kind}，供时序图绘制箭头
      ackLog: [],         // 确认发送流水：{ack, t, lost}
      dataTx: 0,          // 数据包累计发送次数（含重传）
      ackTx: 0,           // ACK 累计发送次数
      retrans: 0,         // 重传次数
      lostData: 0,        // 被丢弃的数据包次数
      lostAck: 0          // 被丢弃的 ACK 次数
    };
  }

  /* ------------------------------------------------------------------
   * 组装一帧状态快照（深拷贝，避免动画读取时被后续 tick 改写）
   * ------------------------------------------------------------------ */
  function makeFrame(st, t, proto, N, W, events, note) {
    return {
      t: t,
      proto: proto,
      n: N,
      windowSize: W,
      base: st.base,
      nextSeq: st.nextSeq,
      acked: st.acked.slice(),
      inflightData: clone(st.inflightData),
      inflightAck: clone(st.inflightAck),
      recvExpected: st.recvExpected,
      recvBuffer: clone(st.recvBuffer),
      delivered: st.delivered.slice(),
      dataLog: clone(st.dataLog),
      ackLog: clone(st.ackLog),
      dataTx: st.dataTx,
      ackTx: st.ackTx,
      retrans: st.retrans,
      lostData: st.lostData,
      lostAck: st.lostAck,
      events: events.slice(),
      note: note || ''
    };
  }

  /* ------------------------------------------------------------------
   * SR 专用：把接收缓存里连续的部分按序交付给上层
   * ------------------------------------------------------------------ */
  function srFlush(st, events) {
    while (st.recvBuffer.indexOf(st.recvExpected) >= 0) {
      st.recvBuffer.splice(st.recvBuffer.indexOf(st.recvExpected), 1);
      st.delivered.push(st.recvExpected);
      events.push('SR 交付 #' + st.recvExpected + '（缓存中已连续，可上交）');
      st.recvExpected++;
    }
  }

  /* ------------------------------------------------------------------
   * 主模拟：返回 generator
   *   cfg = {
   *     protocol : 'sw' | 'gbn' | 'sr'
   *     n        : 要发送的分组数量
   *     windowSize : 发送窗口大小（sw 恒为 1）
   *     timeout  : 超时时间（tick）
   *     lossData : [传输序号...]  数据包丢失脚本
   *     lossAck  : [传输序号...]  ACK 丢失脚本
   *   }
   * ------------------------------------------------------------------ */
  function* simulate(cfg) {
    cfg = cfg || {};
    var proto = cfg.protocol || 'sw';
    var N = cfg.n || 6;
    var W = proto === 'sw' ? 1 : (cfg.windowSize || 3);
    var TIMEOUT = cfg.timeout || DEFAULT_TIMEOUT;
    var lossData = (cfg.lossData || []).slice();
    var lossAck = (cfg.lossAck || []).slice();

    /* SR 的窗口上限是序号空间的一半，避免新旧序号混淆 */
    if (proto === 'sr' && W > Math.floor(N / 2)) {
      W = Math.max(1, Math.floor(N / 2));
    }

    var st = initState(N);
    var seq = [];
    var t = 0;

    var initFrame = makeFrame(st, 0, proto, N, W,
      ['模拟开始：共 ' + N + ' 个分组，窗口大小 ' + W + '，超时 ' + TIMEOUT + ' tick'],
      '准备发送 ' + N + ' 个分组');
    seq.push(initFrame);
    yield initFrame;

    while (t < MAX_TICKS) {
      t++;
      var ev = [];

      /* ---------- ① 数据包到达接收方 ---------- */
      var arrived = st.inflightData.filter(function (p) { return p.arriveAt === t; });
      st.inflightData = st.inflightData.filter(function (p) { return p.arriveAt !== t; });
      arrived.sort(function (a, b) { return a.seq - b.seq; });

      /* 本 tick 需要回送的确认号（去重后送出） */
      var acksToSend = [];

      arrived.forEach(function (p) {
        if (proto === 'sr') {
          if (p.seq < st.recvExpected) {
            ev.push('到达 #' + p.seq + '（重复分组，丢弃）');
            acksToSend.push(p.seq);              // 重复也要再确认一次，帮发送方滑动
          } else if (st.recvBuffer.indexOf(p.seq) >= 0) {
            ev.push('到达 #' + p.seq + '（缓存中已有，丢弃）');
            acksToSend.push(p.seq);
          } else {
            st.recvBuffer.push(p.seq);
            ev.push('到达 #' + p.seq + '（SR：先缓存，' +
              (p.seq === st.recvExpected ? '恰好连续' : '乱序，等前面的补上') + '）');
            acksToSend.push(p.seq);
            srFlush(st, ev);
          }
        } else {
          if (p.seq === st.recvExpected) {
            st.delivered.push(p.seq);
            st.recvExpected++;
            ev.push('到达 #' + p.seq + '（按序，交付上层）');
            acksToSend.push(st.recvExpected - 1);
          } else {
            ev.push('到达 #' + p.seq + '（乱序，' + (proto === 'sw' ? '停等' : 'GBN') +
              ' 直接丢弃，不缓存）');
            /* 累积确认：把「最后一个正确按序收到的」再确认一遍，通知发送方重传 */
            if (st.recvExpected > 0) acksToSend.push(st.recvExpected - 1);
          }
        }
      });

      /* ---------- ② 接收方回送 ACK ---------- */
      var sentThisTick = {};
      acksToSend.forEach(function (a) {
        if (sentThisTick[a]) return;             // 同一 tick 内同一个确认号只发一次
        sentThisTick[a] = true;
        st.ackTx++;
        var ord = st.ackTx;
        var lost = lossAck.indexOf(ord) >= 0;
        st.ackLog.push({ ack: a, t: t, lost: lost, ord: ord });
        if (lost) {
          st.lostAck++;
          ev.push('ACK#' + a + ' 在信道中丢失（第 ' + ord + ' 次 ACK 发送）');
        } else {
          st.inflightAck.push({ ack: a, arriveAt: t + PROP, txOrd: ord });
        }
      });

      /* ---------- ③ 发送方收到 ACK，滑动窗口 ---------- */
      var gotAcks = st.inflightAck.filter(function (p) { return p.arriveAt === t; });
      st.inflightAck = st.inflightAck.filter(function (p) { return p.arriveAt !== t; });
      gotAcks.sort(function (a, b) { return a.ack - b.ack; });

      gotAcks.forEach(function (a) {
        if (proto === 'sr') {
          if (!st.acked[a.ack]) {
            st.acked[a.ack] = true;
            ev.push('收到 ACK#' + a.ack + '（SR：单独确认，只认这一个）');
          } else {
            ev.push('收到 ACK#' + a.ack + '（重复确认，忽略）');
          }
        } else {
          for (var k = st.base; k <= a.ack; k++) st.acked[k] = true;
          var hi = Math.min(a.ack, N - 1);
          ev.push('收到 ACK#' + a.ack + '（累积确认：#' + st.base + '~#' + hi + ' 一并确认）');
        }
      });

      /* 滑动左边界：连续被确认的部分才能划走 */
      while (st.base < N && st.acked[st.base]) st.base++;

      /* ---------- ④ 超时检查与重传 ---------- */
      if (st.base < st.nextSeq) {
        if (proto === 'sr') {
          /* 每个分组一个独立计时器，只重传自己超时的那个 */
          for (var s = st.base; s < st.nextSeq; s++) {
            if (st.acked[s]) continue;
            if (t - st.sentAt[s] >= TIMEOUT) {
              ev.push('#' + s + ' 超时（等待 ' + (t - st.sentAt[s]) + ' tick）→ 重传这一个');
              doSendData(st, s, t, lossData, ev, '重传');
            }
          }
        } else {
          /* 停等与 GBN 共用「最老的未确认分组」计时器 */
          var oldest = st.base;
          if (t - st.sentAt[oldest] >= TIMEOUT) {
            var from = st.base, to = st.nextSeq;
            ev.push(proto === 'sw'
              ? '#' + oldest + ' 超时 → 重传 #' + oldest
              : '#' + oldest + ' 超时 → GBN 把整个窗口 #' + from + '~#' + (to - 1) + ' 全部重传');
            for (var q = from; q < to; q++) {
              if (st.acked[q]) continue;
              doSendData(st, q, t, lossData, ev, '重传');
            }
          }
        }
      }

      /* ---------- ⑤ 窗口允许时发送新分组 ---------- */
      while (st.nextSeq < N && (st.nextSeq - st.base) < W) {
        var s2 = st.nextSeq;
        doSendData(st, s2, t, lossData, ev, '首发');
        st.nextSeq++;
      }

      /* ---------- 组装本 tick 的帧 ---------- */
      var note;
      if (st.base >= N) {
        note = '全部 ' + N + ' 个分组确认完毕，共耗时 ' + t + ' tick';
      } else if (ev.length) {
        note = 't=' + t + '：' + ev[0];
      } else {
        note = 't=' + t + '：信道静默，等待到达或超时';
      }

      var fr = makeFrame(st, t, proto, N, W, ev, note);
      seq.push(fr);
      yield fr;

      if (st.base >= N && st.delivered.length >= N) break;
    }

    return {
      protocol: proto,
      n: N,
      windowSize: W,
      ticks: t,
      dataTransmissions: st.dataTx,
      ackTransmissions: st.ackTx,
      retransmissions: st.retrans,
      lostData: st.lostData,
      lostAck: st.lostAck,
      delivered: st.delivered.slice(),
      complete: st.delivered.length === N,
      frames: seq
    };
  }

  /* ------------------------------------------------------------------
   * 发送一个数据包（统一入口：负责计数、丢包判定、入信道、记录发送时刻）
   * ------------------------------------------------------------------ */
  function doSendData(st, seqNo, t, lossData, ev, kind) {
    st.dataTx++;
    var ord = st.dataTx;
    var lost = lossData.indexOf(ord) >= 0;
    st.sentAt[seqNo] = t;
    st.dataLog.push({ seq: seqNo, t: t, lost: lost, kind: kind, ord: ord });
    if (kind === '重传') st.retrans++;
    if (lost) {
      st.lostData++;
      ev.push((kind === '重传' ? '重传' : '发送') + ' #' + seqNo +
        ' 在信道中丢失（第 ' + ord + ' 次数据发送）');
    } else {
      st.inflightData.push({ seq: seqNo, arriveAt: t + PROP, txOrd: ord });
      ev.push((kind === '重传' ? '重传' : '发送') + ' #' + seqNo);
    }
  }

  /* ------------------------------------------------------------------
   * 跑完整个模拟，返回 { frames, result }
   * ------------------------------------------------------------------ */
  function runReplaceLike(cfg) { return run(cfg); }

  function run(cfg) {
    var g = simulate(cfg);
    var frames = [];
    var r = g.next();
    while (!r.done) { frames.push(r.value); r = g.next(); }
    var res = r.value;
    res.frames = frames;
    return { frames: frames, result: res };
  }

  /* ------------------------------------------------------------------
   * 三种协议的注册表（供界面下拉与测试遍历）
   * ------------------------------------------------------------------ */
  var registry = [
    {
      id: 'sw',
      name: '停等协议 Stop-and-Wait',
      window: 1,
      desc: '发一个分组就停下来等确认，收到确认再发下一个。实现最简单，' +
            '但信道利用率低——RTT 越长，线路越空闲。'
    },
    {
      id: 'gbn',
      name: '后退 N 帧 GBN',
      window: 3,
      desc: '连续发送整个窗口的分组，接收方只按序接收、乱序一律丢弃，' +
            '用累积确认。一旦超时就退回来把整个窗口重传，因此重传代价大。'
    },
    {
      id: 'sr',
      name: '选择重传 SR',
      window: 3,
      desc: '接收方设缓存，乱序到达的分组先存起来；每个分组各自确认、各自计时，' +
            '超时只重传丢的那一个。效率最高，但需要更多缓存与更复杂的逻辑。'
    }
  ];

  /* ------------------------------------------------------------------
   * 同一组参数下横向对比三种协议（供界面「协议对比」卡片使用）
   * ------------------------------------------------------------------ */
  function compare(opts) {
    opts = opts || {};
    return registry.map(function (m) {
      var res = run({
        protocol: m.id,
        n: opts.n || 6,
        windowSize: m.window,
        timeout: opts.timeout || DEFAULT_TIMEOUT,
        lossData: opts.lossData || [],
        lossAck: opts.lossAck || []
      }).result;
      return {
        id: m.id,
        name: m.name,
        transmissions: res.dataTransmissions,
        ticks: res.ticks,
        retransmissions: res.retransmissions,
        complete: res.complete
      };
    });
  }

  root.ReliableProtocols = {
    simulate: simulate,
    run: run,
    registry: registry,
    compare: compare,
    PROP: PROP,
    DEFAULT_TIMEOUT: DEFAULT_TIMEOUT
  };

})(typeof window !== 'undefined' ? window : this);

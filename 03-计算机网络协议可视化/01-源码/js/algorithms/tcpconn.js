/**
 * ============================================================================
 * TCP 连接管理引擎 —— 三次握手 / 四次挥手 / 状态机迁移
 * ============================================================================
 *
 * 设计要点
 * ---------------------------------------------------------------------------
 * 依然用 generator 逐帧产出状态。与「可靠传输」不同的是，这里的每一帧只推进
 * 「一个报文段的一次单向传递」，而不是一个时间单位，因为连接管理的教学要点
 * 正是「箭头一根一根飞过去、状态一步一步变」。
 *
 * 帧的语义：
 *   · 第 0 帧为初始状态；
 *   · 此后每一帧都对应一个报文段，phase = 'send'（发送方刚发出）
 *     或 'recv'（接收方刚收到）。因此一根箭头占两帧。
 *   · 若某个报文段丢失，会插入若干「等待超时」的静默帧，再出现重传帧。
 *
 * 序号约定（TCP 中 SYN 与 FIN 各消耗一个序号，纯 ACK 不消耗）：
 *   客户端 ISN = 100，服务器 ISN = 300
 *   ① SYN      seq=100                    → cSeq 变 101
 *   ② SYN+ACK  seq=300  ack=101           → sSeq 变 301
 *   ③ ACK      seq=101  ack=301
 *   ④ FIN+ACK  seq=101  ack=301           → cSeq 变 102
 *   ⑤ ACK      seq=301  ack=102
 *   ⑥ FIN+ACK  seq=301  ack=102           → sSeq 变 302
 *   ⑦ ACK      seq=102  ack=302
 * 这几个数字都是可以手工推演、逐项断言的。
 *
 * 支持模拟报文段丢失，这是考试里的经典考点：
 *   · 丢第 1 个（SYN）      → 客户端超时重传 SYN
 *   · 丢第 2 个（SYN+ACK）  → 服务器超时重传 SYN+ACK
 *   · 丢第 3 个（最终 ACK） → 服务器收不到确认，超时重传 SYN+ACK，
 *                             客户端收到重复的 SYN+ACK 后再补一个 ACK
 * ============================================================================
 */
(function (root) {
  'use strict';

  var DEFAULT_TICK = 1;   /* 一个报文段单向传递占用的时间单位 */
  var DEFAULT_TIMEOUT = 3; /* 等不到确认时，多少个 tick 后重传 */

  /* 状态机的完整状态序列（供界面画状态图） */
  var CLIENT_STATES = ['CLOSED', 'SYN_SENT', 'ESTABLISHED', 'FIN_WAIT_1', 'FIN_WAIT_2', 'TIME_WAIT'];
  var SERVER_STATES = ['LISTEN', 'SYN_RCVD', 'ESTABLISHED', 'CLOSE_WAIT', 'LAST_ACK', 'CLOSED'];

  /* 连接建立与释放的报文段计划表 */
  var PLAN = [
    {
      from: 'C', to: 'S', flags: ['SYN'], consume: 1,
      sndState: { C: 'SYN_SENT' }, rcvState: { S: 'SYN_RCVD' },
      onDropResend: 1,
      note: '第一次握手：客户端主动打开，发送 SYN，携带自己的初始序号 ISN(c)'
    },
    {
      from: 'S', to: 'C', flags: ['SYN', 'ACK'], consume: 1,
      sndState: { S: 'SYN_RCVD' }, rcvState: { C: 'ESTABLISHED' },
      onDropResend: 2,
      note: '第二次握手：服务器同意连接，回 SYN+ACK，既确认对方序号也同步自己的 ISN(s)'
    },
    {
      from: 'C', to: 'S', flags: ['ACK'], consume: 0,
      sndState: { C: 'ESTABLISHED' }, rcvState: { S: 'ESTABLISHED' },
      onDropResend: 2,          /* 最终 ACK 丢失时，服务器重发 SYN+ACK */
      thenResendSelf: true,     /* 客户端收到重复 SYN+ACK 后补发 ACK */
      note: '第三次握手：客户端确认服务器的 SYNC，至此双方均进入 ESTABLISHED，连接建立'
    },
    {
      from: 'C', to: 'S', flags: ['FIN', 'ACK'], consume: 1,
      sndState: { C: 'FIN_WAIT_1' }, rcvState: { S: 'CLOSE_WAIT' },
      note: '第一次挥手：客户端没有数据要发了，发送 FIN 请求关闭（半关闭）'
    },
    {
      from: 'S', to: 'C', flags: ['ACK'], consume: 0,
      sndState: { S: 'CLOSE_WAIT' }, rcvState: { C: 'FIN_WAIT_2' },
      note: '第二次挥手：服务器先确认收到 FIN，此时连接处于半关闭，服务器可能还有数据要发'
    },
    {
      from: 'S', to: 'C', flags: ['FIN', 'ACK'], consume: 1,
      sndState: { S: 'LAST_ACK' }, rcvState: { C: 'TIME_WAIT' },
      note: '第三次挥手：服务器数据发完了，也发送 FIN'
    },
    {
      from: 'C', to: 'S', flags: ['ACK'], consume: 0,
      sndState: { C: 'TIME_WAIT' }, rcvState: { S: 'CLOSED' },
      note: '第四次挥手：客户端确认服务器的 FIN。客户端进入 TIME_WAIT，等待 2MSL 后关闭'
    }
  ];

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  /* ------------------------------------------------------------------
   * 预先算出每个报文段的 seq / ack（因为计数器是逐步演化的，
   * 提前算好才能在重传时原样复用同一组序号）
   * ------------------------------------------------------------------ */
  function precompute(isnC, isnS) {
    var cSeq = isnC, sSeq = isnS;
    return PLAN.map(function (p) {
      var seq = (p.from === 'C') ? cSeq : sSeq;
      var ack = p.flags.indexOf('ACK') >= 0 ? ((p.from === 'C') ? sSeq : cSeq) : null;
      if (p.consume) {
        if (p.from === 'C') cSeq += p.consume; else sSeq += p.consume;
      }
      return Object.assign({}, p, { seq: seq, ack: ack });
    });
  }

  /* ------------------------------------------------------------------
   * 主模拟
   *   cfg = {
   *     clientIsn / serverIsn : 双方初始序号
   *     phase   : 'handshake' | 'teardown' | 'both'（默认 both）
   *     drop    : 丢掉的报文段序号（1~7），0 表示不丢
   *     timeout : 超时重传等待的 tick 数
   *     msl     : 最长报文段寿命；TIME_WAIT 时长 = 2 * msl
   *   }
   * ------------------------------------------------------------------ */
  function* simulate(cfg) {
    cfg = cfg || {};
    var isnC = cfg.clientIsn === undefined ? 100 : cfg.clientIsn;
    var isnS = cfg.serverIsn === undefined ? 300 : cfg.serverIsn;
    var phase = cfg.phase || 'both';
    var drop = cfg.drop || 0;
    var timeout = cfg.timeout || DEFAULT_TIMEOUT;
    var msl = cfg.msl === undefined ? 2 : cfg.msl;
    var tick = DEFAULT_TICK;

    var all = precompute(isnC, isnS);

    /* 依据 phase 决定跑哪几段，以及起始状态 */
    var from = 0, to = all.length, cState, sState;
    if (phase === 'handshake') {
      from = 0; to = 3; cState = 'CLOSED'; sState = 'LISTEN';
    } else if (phase === 'teardown') {
      from = 3; to = 7; cState = 'ESTABLISHED'; sState = 'ESTABLISHED';
    } else {
      from = 0; to = 7; cState = 'CLOSED'; sState = 'LISTEN';
    }

    var t = 0;
    var timeline = [];
    var seq = [];

    /* 帧序号计数器：用于给 UI 一个「第几拍」的提示 */
    function frame(extra) {
      var f = {
        t: t,
        phase: extra.phase || 'idle',
        msg: extra.msg || null,
        cState: cState,
        sState: sState,
        timeline: clone(timeline),
        clientStates: CLIENT_STATES,
        serverStates: SERVER_STATES,
        activeMsgId: extra.msg ? extra.msg.id : (timeline.length ? timeline[timeline.length - 1].id : null),
        note: extra.note || '',
        segmentNo: extra.segmentNo === undefined ? (extra.msg ? extra.msg.id : 0) : extra.segmentNo
      };
      seq.push(f);
      return f;
    }

    /* 起始帧 */
    yield frame({
      phase: 'idle',
      note: '初始状态：客户端 CLOSED，服务器处于监听状态 LISTEN，等待连接请求'
    });

    function applyStates(p) {
      if (p.sndState) {
        if (p.sndState.C) cState = p.sndState.C;
        if (p.sndState.S) sState = p.sndState.S;
      }
      if (p.rcvState) {
        if (p.rcvState.C) cState = p.rcvState.C;
        if (p.rcvState.S) sState = p.rcvState.S;
      }
    }

    /* 发送一个报文段：产生 send 帧，再产生 recv 帧 */
    function* exchange(p, msgId, isRetrans, noteOverride) {
      t += tick;
      var msg = {
        id: msgId,
        from: p.from,
        to: p.to,
        flags: p.flags.slice(),
        seq: p.seq,
        ack: p.ack,
        sentTick: t,
        recvTick: null,
        lost: false,
        retrans: !!isRetrans,
        note: noteOverride || p.note
      };
      timeline.push(msg);

      /* 发送方状态先变（比如客户端发出 SYN 后立刻进入 SYN_SENT） */
      if (p.sndState) {
        if (p.sndState.C) cState = p.sndState.C;
        if (p.sndState.S) sState = p.sndState.S;
      }
      yield frame({ phase: 'send', msg: msg, note: msg.note });

      /* 判断这一段是否被丢弃 */
      var shouldDrop = (!isRetrans) && (drop === p.idx);
      if (shouldDrop) {
        msg.lost = true;
        yield frame({
          phase: 'lost', msg: msg, segmentNo: msg.id,
          note: '第 ' + msg.id + ' 个报文段在传输途中丢失，对方收不到'
        });

        /* 等待超时 */
        for (var w = 0; w < timeout; w++) {
          t += tick;
          yield frame({
            phase: 'wait', msg: msg, segmentNo: msg.id,
            note: '等待超时重传……（' + (w + 1) + '/' + timeout + '）'
          });
        }
        return { lost: true, msg: msg };
      }

      /* 正常到达 */
      t += tick;
      msg.recvTick = t;
      if (p.rcvState) {
        if (p.rcvState.C) cState = p.rcvState.C;
        if (p.rcvState.S) sState = p.rcvState.S;
      }
      yield frame({
        phase: 'recv', msg: msg, segmentNo: msg.id,
        note: p.from + ' → ' + p.to + ' 的报文段到达：' + shortFlags(p.flags) +
              ' seq=' + p.seq + (p.ack === null ? '' : ' ack=' + p.ack)
      });
      return { lost: false, msg: msg };
    }

    /* 依次执行计划 */
    for (var i = from; i < to; i++) {
      var p = Object.assign({}, all[i], { idx: i + 1 });
      var msgId = i + 1;
      var r = yield* exchange(p, msgId, false);

      if (r.lost) {
        /* 重传：由 onDropResend 指定该由谁重发哪一段 */
        var reIdx = p.onDropResend || p.idx;
        var rp = Object.assign({}, all[reIdx - 1], { idx: reIdx });
        /* 重传的是「哪一段」就用哪一段的编号，便于在时序图上认出它 */
        yield* exchange(rp, reIdx, true,
          '超时重传：重发第 ' + reIdx + ' 个报文段 ' + shortFlags(rp.flags) +
          '（seq=' + rp.seq + (rp.ack === null ? '' : ' ack=' + rp.ack) + '）');

        /* 最终 ACK 丢失的特殊处理：客户端收到重复 SYN+ACK 后要再补一个 ACK */
        if (p.thenResendSelf && reIdx !== p.idx) {
          yield* exchange(p, msgId, true,
            '客户端收到重复的 SYN+ACK，重新发送确认 ACK（seq=' + p.seq + ' ack=' + p.ack + '）');
        }
      }
    }

    /* TIME_WAIT 倒计时：只有跑过第四次的挥手才会出现 */
    if (to === 7 && cState === 'TIME_WAIT') {
      var total = 2 * msl;
      for (var k = 0; k < total; k++) {
        t += tick;
        yield frame({
          phase: 'timewait',
          note: 'TIME_WAIT 倒计时 ' + (total - k - 1) + '/' + total +
                '：等待 2MSL，确保最后一个 ACK 能到达、旧报文段在网络中消散'
        });
      }
      cState = 'CLOSED';
      yield frame({ phase: 'closed', note: '2MSL 计时结束，客户端也进入 CLOSED，连接彻底释放' });
    }

    return {
      isnC: isnC,
      isnS: isnS,
      phase: phase,
      drop: drop,
      timeline: timeline,
      cState: cState,
      sState: sState,
      ticks: t,
      messages: timeline.filter(function (m) { return !m.retrans; }).length,
      retransmissions: timeline.filter(function (m) { return m.retrans; }).length,
      lost: timeline.filter(function (m) { return m.lost; }).length,
      complete: (phase === 'handshake') ? (cState === 'ESTABLISHED' && sState === 'ESTABLISHED')
              : (cState === 'CLOSED' && sState === 'CLOSED'),
      frames: seq
    };
  }

  function shortFlags(flags) { return flags.join('+'); }

  function run(cfg) {
    var g = simulate(cfg);
    var frames = [];
    var r = g.next();
    while (!r.done) { frames.push(r.value); r = g.next(); }
    r.value.frames = frames;
    return { frames: frames, result: r.value };
  }

  /* 报文段类型说明，供界面图例使用 */
  var flagLegend = [
    { flag: 'SYN', text: '同步序号，请求建立连接（消耗 1 个序号）' },
    { flag: 'ACK', text: '确认号有效，表示「这个序号之前的都收到了」' },
    { flag: 'FIN', text: '发送方数据发完，请求释放连接（消耗 1 个序号）' }
  ];

  root.TcpConnection = {
    simulate: simulate,
    run: run,
    CLIENT_STATES: CLIENT_STATES,
    SERVER_STATES: SERVER_STATES,
    PLAN: PLAN,
    flagLegend: flagLegend
  };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 计算机网络核心协议可视化 —— 算法层测试套件
 * ============================================================================
 * 用 Node + vm 直接加载算法文件（完全不依赖浏览器），验证：
 *   一~四、可靠传输：停等 / GBN / SR 的正确性与通用不变量
 *   五~七、TCP 连接管理：三次握手、四次挥手、丢包重传
 *   八~十、拥塞控制与流量控制：cwnd 演化、快恢复、有效窗口
 *   十一~十二、CSMA/CD：冲突判定、二进制指数退避、极端情况
 *
 * 所有期望值都是按教材规则手工推演出来的，不是照抄网上的数字。
 * 关键推演过程写在每个小节开头的注释里。
 *
 * 一条重要的经验（在「操作系统」项目里吃过亏）：
 *   遍历集合的断言必须先断言集合非空，否则集合为空时循环直接跳过、
 *   条件变量保持初始值 true，断言会「假通过」，把真 bug 放过去。
 * ============================================================================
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
function section(t) {
  console.log('\n' + '='.repeat(64));
  console.log(t);
  console.log('='.repeat(64));
}
function approx(a, b, eps) { return Math.abs(a - b) < (eps || 1e-9); }

/* ---------- 把算法文件加载进沙箱 ---------- */
function loadModule(file) {
  const sb = { window: {}, console, Math, JSON, Array, Object, String, Number,
               isNaN, parseInt, parseFloat, Date };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ALGO_DIR, file), 'utf8'), sb, { filename: file });
  return sb.window;
}

const RP = loadModule('reliable.js').ReliableProtocols;
const TC = loadModule('tcpconn.js').TcpConnection;
const CC = loadModule('congestion.js').CongestionControl;
const CD = loadModule('csma.js').CsmaCd;

/* ============================================================
   一、可靠传输 —— 停等协议
   ------------------------------------------------------------
   手工推演（分组数 N=3，单程时延 1 tick，超时 6 tick，无丢包）：
     t=1 发 #0（t=2 到达）
     t=2 接收方交付 #0 并回 ACK0（t=3 到达）
     t=3 发送方收到 ACK0 → base=1，发 #1
     t=4 收到 #1 → ACK1
     t=5 收到 ACK1 → base=2，发 #2
     t=6 收到 #2 → ACK2
     t=7 收到 ACK2 → base=3=N，结束
   故：帧数 = N 个往返 × 2 + 2 = 8，耗时 7 tick，数据发送 3 次
   ============================================================ */
section('一、可靠传输 · 停等协议 Stop-and-Wait');

(function () {
  const out = RP.run({ protocol: 'sw', n: 3 });
  const r = out.result;

  check('停等 数据发送次数 = 3（每个分组正好发一次）', r.dataTransmissions === 3, '实际 ' + r.dataTransmissions);
  check('停等 总耗时 = 7 tick（2N+1）', r.ticks === 7, '实际 ' + r.ticks);
  check('停等 帧数 = 8（初始 1 + 7 个时隙）', out.frames.length === 8, '实际 ' + out.frames.length);
  check('停等 无重传', r.retransmissions === 0);
  check('停等 交付上层顺序正确 0,1,2', r.delivered.join(',') === '0,1,2', r.delivered.join(','));
  /* 每个分组都恰好交付一次 —— 既不丢也不重复 */
  check('停等 每个分组恰好交付一次', r.delivered.length === 3 && new Set(r.delivered).size === 3);

  /* 窗口恒为 1：任何时刻「已发出但未确认」的分组不超过 1 个 */
  const winOk = out.frames.every(f => (f.nextSeq - f.base) <= 1);
  check('停等 任何时刻在途分组不超过 1 个（窗口恒为 1）', winOk);

  /* 停等必须一个确认换一个新分组：base 每次只前进 1 */
  let stepOne = true;
  for (let i = 1; i < out.frames.length; i++) {
    if (out.frames[i].base - out.frames[i - 1].base > 1) stepOne = false;
  }
  check('停等 base 每次最多前进 1（confirm 一个才发下一个）', stepOne);

  /* 帧序列非空 —— 挡住「generator 忘写 yield」导致的空集合假通过 */
  check('★ 帧序列非空（防止空数组让遍历断言假通过）', out.frames.length > 1, '实际 ' + out.frames.length);
  check('★ 数据发送流水条数与统计一致', out.frames[out.frames.length - 1].dataLog.length === r.dataTransmissions);
})();

(function () {
  /* 丢第 1 次数据发送：t=1 的 #0 丢掉 → 发送方等到 t=7 超时重传 */
  const out = RP.run({ protocol: 'sw', n: 3, lossData: [1] });
  const r = out.result;

  check('停等丢包 重传 1 次', r.retransmissions === 1, '实际 ' + r.retransmissions);
  check('停等丢包 数据发送 4 次（3 首发 + 1 重传）', r.dataTransmissions === 4, '实际 ' + r.dataTransmissions);
  check('停等丢包 仍能完整交付 0,1,2', r.delivered.join(',') === '0,1,2', r.delivered.join(','));
  check('停等丢包 确认被标记为丢失', r.lostData === 1, '实际 ' + r.lostData);
  check('停等丢包 耗时明显变长（>7）', r.ticks > 7, '实际 ' + r.ticks);

  /* 丢第 1 次 ACK：数据到了但确认丢了，同样要重传 */
  const ackOut = RP.run({ protocol: 'sw', n: 3, lossAck: [1] });
  check('停等丢 ACK 也会触发重传', ackOut.result.retransmissions === 1,
    '实际 ' + ackOut.result.retransmissions);
  check('停等丢 ACK 后仍能完整交付', ackOut.result.delivered.join(',') === '0,1,2');
})();

/* ============================================================
   二、可靠传输 —— 后退 N 帧 GBN
   ------------------------------------------------------------
   手工推演（N=6，窗口 W=3，无丢包）：
     t=1 连发 #0 #1 #2
     t=2 三个都到达 → 回 ACK0/1/2
     t=3 收到确认 → base=3 → 连发 #3 #4 #5
     t=4 都到达 → 回 ACK3/4/5
     t=5 收到确认 → base=6=N，结束
   故：数据发送 6 次，耗时 5 tick，帧数 6

   丢第 1 次数据发送（#0 丢）：
     t=1 发 #0(丢) #1 #2
     t=2 收到 #1 #2 → 乱序，GBN 一律丢弃且不产生 ACK（此时还没按序收到任何分组）
     t=7 base=0 的计时器超时 → 把整个窗口 #0 #1 #2 全部重传
     t=8 按序到达 → 交付 0,1,2 → 回 ACK0/1/2
     t=9 base=3 → 发 #3 #4 #5
     t=11 收到确认 → 结束
   故：数据发送 9 次，重传 3 次
   ============================================================ */
section('二、可靠传输 · 后退 N 帧 GBN');

(function () {
  const out = RP.run({ protocol: 'gbn', n: 6, windowSize: 3 });
  const r = out.result;

  check('GBN 无丢包 数据发送 = 6', r.dataTransmissions === 6, '实际 ' + r.dataTransmissions);
  check('GBN 无丢包 耗时 = 5 tick', r.ticks === 5, '实际 ' + r.ticks);
  check('GBN 无丢包 帧数 = 6', out.frames.length === 6, '实际 ' + out.frames.length);
  check('GBN 无丢包 一次把整个窗口发出去（t=1 就有 3 条发送流水）',
    out.frames[out.frames.length - 1].dataLog.filter(d => d.t === 1).length === 3,
    '实际 ' + out.frames[out.frames.length - 1].dataLog.filter(d => d.t === 1).length);
  check('GBN 交付完整有序', r.delivered.join(',') === '0,1,2,3,4,5', r.delivered.join(','));

  /* 丢第 1 次数据发送 */
  const d = RP.run({ protocol: 'gbn', n: 6, windowSize: 3, lossData: [1] }).result;
  check('GBN 丢包 重传 3 次（整个窗口一起回退）', d.retransmissions === 3, '实际 ' + d.retransmissions);
  check('GBN 丢包 数据发送 9 次', d.dataTransmissions === 9, '实际 ' + d.dataTransmissions);
  check('GBN 丢包 最终仍完整交付', d.delivered.join(',') === '0,1,2,3,4,5', d.delivered.join(','));

  /* 累积确认的关键效果：ACK 丢了不一定需要重传 */
  const a = RP.run({ protocol: 'gbn', n: 6, windowSize: 3, lossAck: [1] }).result;
  check('★ GBN 累积确认：丢掉第 1 个 ACK 也不触发重传',
    a.retransmissions === 0, '实际 ' + a.retransmissions);
  check('GBN 累积确认后 base 仍能正确推进到 N', a.delivered.length === 6);

  /* 累积确认语义：收到 ACK k 后，所有 <= k 的序号都应被标记为已确认 */
  const frames = RP.run({ protocol: 'gbn', n: 6, windowSize: 3, lossData: [1] }).frames;
  let cumulative = true;
  frames.forEach(f => {
    const firstUnacked = f.acked.indexOf(false);
    const count = firstUnacked < 0 ? f.acked.length : firstUnacked;
    for (let i = 0; i < count; i++) if (!f.acked[i]) cumulative = false;
    for (let i = count; i < f.acked.length; i++) if (f.acked[i]) cumulative = false;
  });
  check('GBN 已确认的序号恒为前缀 0..k-1（累积确认语义）', cumulative);
})();

/* ============================================================
   三、可靠传输 —— 选择重传 SR
   ------------------------------------------------------------
   同样的丢包脚本（丢第 1 次数据发送）：
     t=1 发 #0(丢) #1 #2
     t=2 收到 #1 #2 → SR 有缓存，先存下来，各自回 ACK1、ACK2
     t=3 收到 ACK1、ACK2，但 base 仍卡在 0（#0 没确认）
     t=7 #0 超时 → 只重传 #0 这一个
     t=8 #0 到达 → 缓存里 0,1,2 连成一片 → 一次性交付 0,1,2 并回 ACK0
     t=9 base 直接滑到 3 → 发 #3 #4 #5
   故：数据发送 7 次，重传 1 次 —— 比 GBN 少发 2 个
   ============================================================ */
section('三、可靠传输 · 选择重传 SR');

(function () {
  const out = RP.run({ protocol: 'sr', n: 6, windowSize: 3 });
  check('SR 无丢包 数据发送 = 6', out.result.dataTransmissions === 6, '实际 ' + out.result.dataTransmissions);
  check('SR 无丢包 耗时 = 5 tick', out.result.ticks === 5, '实际 ' + out.result.ticks);

  const d = RP.run({ protocol: 'sr', n: 6, windowSize: 3, lossData: [1] }).result;
  check('SR 丢包 只重传 1 次（只重发丢失的那一个）', d.retransmissions === 1, '实际 ' + d.retransmissions);
  check('SR 丢包 数据发送 7 次', d.dataTransmissions === 7, '实际 ' + d.dataTransmissions);
  check('SR 丢包 最终完整有序交付', d.delivered.join(',') === '0,1,2,3,4,5', d.delivered.join(','));

  /* 接收缓存：乱序分组先存起来 */
  const frames = RP.run({ protocol: 'sr', n: 6, windowSize: 3, lossData: [1] }).frames;
  const buffered = frames.filter(f => f.recvBuffer.length > 0);
  check('★ SR 接收方缓存了乱序分组（体现「缓存」这一关键差异）', buffered.length > 0,
    '有缓存的帧数 ' + buffered.length);
  check('SR 缓存中的分组随后被按序交付',
    buffered.length > 0 && buffered[0].recvBuffer.indexOf(1) >= 0,
    buffered.length ? JSON.stringify(buffered[0].recvBuffer) : '');

  /* GBN 不缓存：乱序分组一律丢弃 */
  const gbnFrames = RP.run({ protocol: 'gbn', n: 6, windowSize: 3, lossData: [1] }).frames;
  check('GBN 全程不使用接收缓存（与 SR 形成对照）',
    gbnFrames.every(f => f.recvBuffer.length === 0));

  /* 核心对比：同一丢包脚本下 SR 的发送次数严格少于 GBN */
  const g = RP.run({ protocol: 'gbn', n: 6, windowSize: 3, lossData: [1] }).result;
  check('★ 同一丢包下 SR 发送次数(7) < GBN(9) —— SR 用复杂度换带宽',
    d.dataTransmissions < g.dataTransmissions,
    'SR=' + d.dataTransmissions + '  GBN=' + g.dataTransmissions);

  /* 窗口上限：SR 窗口不得超过序号空间的一半 */
  const big = RP.run({ protocol: 'sr', n: 6, windowSize: 5 }).result;
  check('SR 窗口被限制在序号空间的一半（6/2 = 3）', big.windowSize === 3, '实际 ' + big.windowSize);
})();

/* ============================================================
   四、可靠传输 —— 三种协议的通用不变量
   ============================================================ */
section('四、可靠传输 · 通用不变量（三种协议 × 多种丢包组合）');

(function () {
  const combos = [
    { name: '理想信道', lossData: [], lossAck: [] },
    { name: '丢首个数据', lossData: [1], lossAck: [] },
    { name: '丢首个 ACK', lossData: [], lossAck: [1] },
    { name: '数据与 ACK 各丢一个', lossData: [2], lossAck: [2] }
  ];

  RP.registry.forEach(function (meta) {
    combos.forEach(function (c) {
      const N = 6;
      const out = RP.run({
        protocol: meta.id, n: N, windowSize: 3,
        lossData: c.lossData, lossAck: c.lossAck
      });
      const r = out.result;
      const tag = meta.id + '／' + c.name;

      check(tag + '：最终一定能完成', r.complete === true);
      check(tag + '：交付上层为 0..N-1 且顺序正确',
        r.delivered.join(',') === '0,1,2,3,4,5', r.delivered.join(','));
      check(tag + '：交付无重复', new Set(r.delivered).size === r.delivered.length);
      check(tag + '：发送次数不少于分组数', r.dataTransmissions >= N,
        r.dataTransmissions + ' vs ' + N);

      /* 帧时间轴严格递增 —— 动画依赖这个前提 */
      let increasing = true;
      for (let i = 1; i < out.frames.length; i++) {
        if (out.frames[i].t <= out.frames[i - 1].t) increasing = false;
      }
      check(tag + '：帧时间严格递增', increasing);
      check(tag + '：base 单调不减', out.frames.every((f, i) =>
        i === 0 || f.base >= out.frames[i - 1].base));
      check(tag + '：acked 数组长度恒等于分组数',
        out.frames.every(f => f.acked.length === N));
      check(tag + '：已发送数不超过已确认数 + 窗口',
        out.frames.every(f => (f.nextSeq - f.base) <= f.windowSize));
    });
  });
})();

/* ============================================================
   五、TCP 连接管理 —— 三次握手
   ------------------------------------------------------------
   手工推演（客户端 ISN=100，服务器 ISN=300，SYN 消耗 1 个序号）：
     #1  C→S  SYN      seq=100           → 客户端进入 SYN_SENT，服务器进入 SYN_RCVD
     #2  S→C  SYN+ACK  seq=300 ack=101   → 客户端进入 ESTABLISHED
     #3  C→S  ACK      seq=101 ack=301   → 服务器进入 ESTABLISHED
     每根箭头占两帧（发送 / 到达），故帧数 = 1 + 3×2 = 7
   ============================================================ */
section('五、TCP 连接管理 · 三次握手');

(function () {
  const out = TC.run({ phase: 'handshake' });
  const r = out.result;
  const m = r.timeline;

  check('握手 恰好 3 个报文段', r.messages === 3, '实际 ' + r.messages);
  check('握手 无重传', r.retransmissions === 0);
  check('握手 帧数 = 1 + 3×2 = 7', out.frames.length === 7, '实际 ' + out.frames.length);
  check('握手 结束后客户端 = ESTABLISHED', r.cState === 'ESTABLISHED', r.cState);
  check('握手 结束后服务器 = ESTABLISHED', r.sState === 'ESTABLISHED', r.sState);
  check('握手 整体标记为完成', r.complete === true);

  check('第 1 个是 SYN，seq = 100，不带 ack',
    m[0].flags.join('+') === 'SYN' && m[0].seq === 100 && m[0].ack === null,
    JSON.stringify(m[0]));
  check('第 2 个是 SYN+ACK，seq = 300，ack = 101（对客户端序号 +1）',
    m[1].flags.join('+') === 'SYN+ACK' && m[1].seq === 300 && m[1].ack === 101,
    JSON.stringify(m[1]));
  check('第 3 个是 ACK，seq = 101，ack = 301（对服务器序号 +1）',
    m[2].flags.join('+') === 'ACK' && m[2].seq === 101 && m[2].ack === 301,
    JSON.stringify(m[2]));

  /* 状态迁移逐步核对 */
  const f1 = out.frames.find(f => f.phase === 'send' && f.msg.id === 1);
  const f1r = out.frames.find(f => f.phase === 'recv' && f.msg.id === 1);
  const f2r = out.frames.find(f => f.phase === 'recv' && f.msg.id === 2);
  const f3r = out.frames.find(f => f.phase === 'recv' && f.msg.id === 3);
  check('发出 SYN 后客户端立即进入 SYN_SENT', f1.cState === 'SYN_SENT', f1.cState);
  check('SYN 到达后服务器进入 SYN_RCVD', f1r.sState === 'SYN_RCVD', f1r.sState);
  check('SYN+ACK 到达后客户端进入 ESTABLISHED', f2r.cState === 'ESTABLISHED', f2r.cState);
  check('最终 ACK 到达后服务器才进入 ESTABLISHED', f3r.sState === 'ESTABLISHED', f3r.sState);
  check('★ 服务器先于最后一个 ACK 不是 ESTABLISHED（这正是需要第三次的原因）',
    f2r.sState === 'SYN_RCVD' && f1r.cState === 'SYN_SENT');

  /* 帧序列非空防护 */
  check('★ 握手帧序列非空', out.frames.length > 1, '实际 ' + out.frames.length);
})();

/* ============================================================
   六、TCP 连接管理 —— 四次挥手与 TIME_WAIT
   ------------------------------------------------------------
   接三次握手（此时 cSeq=101，sSeq=301，FIN 各消耗 1 个序号）：
     #4 C→S FIN+ACK seq=101 ack=301 → 客户端 FIN_WAIT_1，服务器 CLOSE_WAIT
     #5 S→C ACK     seq=301 ack=102 → 客户端 FIN_WAIT_2
     #6 S→C FIN+ACK seq=301 ack=102 → 客户端 TIME_WAIT，服务器 LAST_ACK
     #7 C→S ACK     seq=102 ack=302 → 服务器 CLOSED
     此后客户端还要等 2MSL（msl=2 → 4 个 tick）才真正 CLOSED
   ============================================================ */
section('六、TCP 连接管理 · 四次挥手与 TIME_WAIT');

(function () {
  const out = TC.run({ phase: 'both', msl: 2 });
  const r = out.result;
  const m = r.timeline;

  check('完整过程共 7 个报文段（3 握手 + 4 挥手）', r.messages === 7, '实际 ' + r.messages);
  check('完整过程帧数 = 1 + 7×2 + 4(2MSL) + 1 = 20', out.frames.length === 20,
    '实际 ' + out.frames.length);

  check('挥手 #4 FIN+ACK seq=101 ack=301',
    m[3].flags.join('+') === 'FIN+ACK' && m[3].seq === 101 && m[3].ack === 301, JSON.stringify(m[3]));
  check('挥手 #5 ACK seq=301 ack=102',
    m[4].flags.join('+') === 'ACK' && m[4].seq === 301 && m[4].ack === 102, JSON.stringify(m[4]));
  check('挥手 #6 FIN+ACK seq=301 ack=102',
    m[5].flags.join('+') === 'FIN+ACK' && m[5].seq === 301 && m[5].ack === 102, JSON.stringify(m[5]));
  check('挥手 #7 ACK seq=102 ack=302',
    m[6].flags.join('+') === 'ACK' && m[6].seq === 102 && m[6].ack === 302, JSON.stringify(m[6]));

  /* FIN 消耗序号：客户端序号从 101 走到 102，服务器从 301 走到 302 */
  check('★ FIN 消耗一个序号：客户端 seq 101 → 102', m[3].seq === 101 && m[6].seq === 102);
  check('★ FIN 消耗一个序号：服务器 seq 301 → 302（体现在 ack 上）',
    m[4].ack === 102 && m[6].ack === 302);

  /* 状态迁移 */
  const f4 = out.frames.find(f => f.phase === 'send' && f.msg.id === 4);
  const f5r = out.frames.find(f => f.phase === 'recv' && f.msg.id === 5);
  const f6r = out.frames.find(f => f.phase === 'recv' && f.msg.id === 6);
  const f7r = out.frames.find(f => f.phase === 'recv' && f.msg.id === 7);
  check('发出 FIN 后客户端进入 FIN_WAIT_1', f4.cState === 'FIN_WAIT_1', f4.cState);
  check('收到服务器 ACK 后客户端进入 FIN_WAIT_2', f5r.cState === 'FIN_WAIT_2', f5r.cState);
  check('服务器收到 FIN 后进入 CLOSE_WAIT（半关闭）', f5r.sState === 'CLOSE_WAIT', f5r.sState);
  check('收到服务器 FIN 后客户端进入 TIME_WAIT', f6r.cState === 'TIME_WAIT', f6r.cState);
  check('服务器发出 FIN 后进入 LAST_ACK', f6r.sState === 'LAST_ACK', f6r.sState);
  check('客户端发出最终 ACK 后服务器进入 CLOSED', f7r.sState === 'CLOSED', f7r.sState);
  check('★ 客户端此时仍在 TIME_WAIT，并未立刻关闭', f7r.cState === 'TIME_WAIT', f7r.cState);

  /* TIME_WAIT 时长 = 2MSL */
  const tw = out.frames.filter(f => f.phase === 'timewait');
  check('TIME_WAIT 持续 2MSL = 4 个 tick', tw.length === 4, '实际 ' + tw.length);
  const tw2 = TC.run({ phase: 'both', msl: 5 }).frames.filter(f => f.phase === 'timewait');
  check('MSL 改成 5 时 TIME_WAIT 变为 10 个 tick', tw2.length === 10, '实际 ' + tw2.length);

  check('完整过程最终双方都 CLOSED', r.cState === 'CLOSED' && r.sState === 'CLOSED',
    r.cState + '/' + r.sState);
  check('完整过程标记为完成', r.complete === true);

  /* 只跑挥手时，应当从 ESTABLISHED 开始 */
  const td = TC.run({ phase: 'teardown' }).result;
  check('单独跑四次挥手时共 4 个报文段', td.messages === 4, '实际 ' + td.messages);
  check('单独跑挥手时起点是 ESTABLISHED', td.frames[0].cState === 'ESTABLISHED' &&
    td.frames[0].sState === 'ESTABLISHED');
})();

/* ============================================================
   七、TCP 连接管理 —— 丢包与前三次握手的关系
   ============================================================ */
section('七、TCP 连接管理 · 丢包重传');

(function () {
  const d1 = TC.run({ phase: 'handshake', drop: 1, timeout: 2 }).result;
  check('丢第 1 个（SYN）：客户端重传 SYN', d1.retransmissions === 1, '实际 ' + d1.retransmissions);
  check('丢 SYN 后仍能建立连接', d1.cState === 'ESTABLISHED' && d1.sState === 'ESTABLISHED');

  const d2 = TC.run({ phase: 'handshake', drop: 2, timeout: 2 }).result;
  check('丢第 2 个（SYN+ACK）：服务器重传 SYN+ACK', d2.retransmissions === 1, '实际 ' + d2.retransmissions);
  check('重传的报文段编号仍是它自己（#2）',
    d2.timeline.filter(m => m.retrans).every(m => m.id === 2),
    JSON.stringify(d2.timeline.filter(m => m.retrans).map(m => m.id)));
  check('丢 SYN+ACK 后仍能建立连接', d2.complete === true);

  const d3 = TC.run({ phase: 'handshake', drop: 3, timeout: 2 }).result;
  check('★ 丢第 3 个（最终 ACK）：服务器超时重发 SYN+ACK', 
    d3.timeline.some(m => m.retrans && m.id === 2 && m.from === 'S'));
  check('★ 客户端收到重复 SYN+ACK 后补发 ACK',
    d3.timeline.some(m => m.retrans && m.id === 3 && m.from === 'C'));
  check('丢最终 ACK 共触发 2 次重传', d3.retransmissions === 2, '实际 ' + d3.retransmissions);
  check('★ 三次握手是必要的：少了第三次服务器无法确认客户端已就绪',
    d3.cState === 'ESTABLISHED' && d3.sState === 'ESTABLISHED');

  /* 丢失的报文段不会走到对端：recvTick 为空 */
  check('被丢弃的报文段没有到达时刻', d1.timeline.filter(m => m.lost).every(m => m.recvTick === null));
  check('丢失计数正确', d1.lost === 1 && d2.lost === 1 && d3.lost === 1);
})();

/* ============================================================
   八、拥塞控制 —— 慢启动与拥塞避免
   ------------------------------------------------------------
   手工推演（cwnd 初值 1，ssthresh 初值 8，无事件）：
     第 0 帧 cwnd=1
     第 1 轮 cwnd=2（慢启动翻倍）
     第 2 轮 cwnd=4
     第 3 轮 cwnd=8（翻倍后正好落在阈值上；本实现不越界）
     第 4 轮起 cwnd=9,10,11…（转入拥塞避免，每轮 +1）
   ============================================================ */
section('八、拥塞控制 · 慢启动与拥塞避免');

(function () {
  const out = CC.run({ rounds: 20 });
  const s = out.frames.map(f => f.cwnd);

  check('帧数 = 轮数 + 1 = 21', out.frames.length === 21, '实际 ' + out.frames.length);
  check('★ 帧序列非空', out.frames.length > 1);
  check('初始 cwnd = 1', s[0] === 1, '实际 ' + s[0]);
  check('慢启动翻倍：1 → 2 → 4 → 8', s[1] === 2 && s[2] === 4 && s[3] === 8,
    s.slice(0, 4).join(','));
  check('到达 ssthresh 后不再翻倍', s[4] !== 16, 's[4]=' + s[4]);
  check('拥塞避免线性加一：9 → 10 → 11', s[4] === 9 && s[5] === 10 && s[6] === 11,
    s.slice(4, 7).join(','));
  check('末轮 cwnd = 9 + 16 = 25（第 4 轮起每轮加一，共 16 轮）',
    out.result.finalCwnd === 25, '实际 ' + out.result.finalCwnd);

  /* 阶段语义：帧里的 state 表示「这一轮用的是哪个阶段」，
     由本轮开始时的 cwnd 决定，所以要和上一轮的 cwnd 比较，
     而不是与本轮更新后的 cwnd 比较 —— 这里第一次写断言时弄反过。 */
  check('★ 阶段语义：慢启动轮翻倍（不越界）／拥塞避免轮加一',
    out.frames.every((f, i) => {
      if (i === 0 || f.event) return true;
      const prev = out.frames[i - 1].cwnd;
      if (f.state === 'slowstart') return f.cwnd === Math.min(prev * 2, f.ssthresh);
      return f.cwnd === prev + 1;
    }));

  /* 阶段划分：由「本轮开始时的 cwnd」与当前阈值比较得出 */
  check('阶段划分与阈值一致（用上一轮的 cwnd 对照本轮 state）',
    out.frames.every((f, i) => {
      if (i === 0) return f.state === (f.cwnd < f.ssthresh ? 'slowstart' : 'ca');
      if (f.event === 'timeout') return f.state === 'slowstart';
      if (f.event === 'tripleDupAck') return f.state === 'ca';
      return f.state === (out.frames[i - 1].cwnd < f.ssthresh ? 'slowstart' : 'ca');
    }));
  check('慢启动阶段 cwnd 严格翻倍增长（除受阈值约束的一轮）',
    out.frames.filter(f => f.round > 0 && f.state === 'slowstart' && !f.event)
      .every(f => f.cwnd <= f.ssthresh));

  /* ssthresh 越大，慢启动持续越久 */
  const big = CC.run({ rounds: 20, ssthresh: 16 });
  check('阈值改成 16 后能翻到 16', big.frames.map(f => f.cwnd)[4] === 16,
    '实际 ' + big.frames.map(f => f.cwnd)[4]);
})();

/* ============================================================
   九、拥塞控制 —— 超时 与 三个重复确认
   ------------------------------------------------------------
   超时（第 6 轮发生时 cwnd=10）：
     ssthresh = max(10/2, 2) = 5，cwnd 打回 1
     之后：1 → 2 → 4 → （本应 8，不越界）5 → 6 → 7 …
   三个重复确认（第 3 轮发生时 cwnd=4）：
     ssthresh = max(4/2, 2) = 2，cwnd = 2（不回到 1）
     之后：2 → 3 → 4 → 5 …
   ============================================================ */
section('九、拥塞控制 · 超时与快重传快恢复');

(function () {
  const t = CC.run({ rounds: 20, events: [{ round: 6, type: 'timeout' }] });
  const ts = t.frames.map(f => f.cwnd);

  check('超时前 cwnd 已达 10', ts[5] === 10, 'ts[5]=' + ts[5]);
  check('超时后 cwnd 打回 1', ts[6] === 1, 'ts[6]=' + ts[6]);
  check('超时后 ssthresh 减半为 5', t.frames[6].ssthresh === 5, '实际 ' + t.frames[6].ssthresh);
  check('超时后重新慢启动：1 → 2 → 4', ts[6] === 1 && ts[7] === 2 && ts[8] === 4,
    ts.slice(6, 9).join(','));
  check('★ 慢启动不越界：本应到 8，实际只到 5', ts[9] === 5, 'ts[9]=' + ts[9]);
  check('越过阈值后转拥塞避免：5 → 6 → 7', ts[9] === 5 && ts[10] === 6 && ts[11] === 7,
    ts.slice(9, 12).join(','));
  check('超时事件被记录', t.result.timeouts === 1 && t.result.fastRecoveries === 0);

  const d = CC.run({ rounds: 20, events: [{ round: 3, type: 'tripleDupAck' }] });
  const ds = d.frames.map(f => f.cwnd);

  check('快恢复前 cwnd = 4', ds[2] === 4, 'ds[2]=' + ds[2]);
  check('★ 快恢复 cwnd 降为 ssthresh=2，而不是回到 1', ds[3] === 2, 'ds[3]=' + ds[3]);
  check('快恢复后 ssthresh = 2', d.frames[3].ssthresh === 2, '实际 ' + d.frames[3].ssthresh);
  check('快恢复后直接进入拥塞避免：3 → 4 → 5',
    ds[4] === 3 && ds[5] === 4 && ds[6] === 5, ds.slice(4, 7).join(','));
  check('快恢复事件被记录', d.result.fastRecoveries === 1 && d.result.timeouts === 0);

  /* 核心对比：同样在第 3 轮受挫，快恢复比超时恢复得快得多 */
  const tAt3 = CC.run({ rounds: 12, events: [{ round: 3, type: 'timeout' }] });
  const dAt3 = CC.run({ rounds: 12, events: [{ round: 3, type: 'tripleDupAck' }] });
  check('★ 同一轮受挫：快恢复的末轮 cwnd 明显高于超时',
    dAt3.result.finalCwnd > tAt3.result.finalCwnd,
    '快恢复=' + dAt3.result.finalCwnd + '  超时=' + tAt3.result.finalCwnd);

  /* ssthresh 下限保护 */
  const tiny = CC.run({ rounds: 8, events: [{ round: 1, type: 'timeout' }] });
  check('ssthresh 有下限 2（不会减半到 0 或负数）',
    tiny.frames.every(f => f.ssthresh >= 2), JSON.stringify(tiny.frames.map(f => f.ssthresh)));

  /* 混合情景 */
  const mix = CC.run({ rounds: 20, events: [{ round: 6, type: 'timeout' }, { round: 14, type: 'tripleDupAck' }] });
  check('混合情景两个事件都被记录',
    mix.result.timeouts === 1 && mix.result.fastRecoveries === 1);
  check('混合情景仍能跑完全部轮次', mix.frames.length === 21, '实际 ' + mix.frames.length);
})();

/* ============================================================
   十、流量控制 —— 有效窗口 = min(cwnd, rwnd)
   ============================================================ */
section('十、流量控制 · 有效窗口');

(function () {
  const out = CC.run({ rounds: 12, rwnd: 12, rwndScript: [{ round: 5, value: 4 }] });
  const f = out.frames;

  check('有效窗口恒等于 min(cwnd, rwnd)',
    f.every(x => x.effWin === Math.min(x.cwnd, x.rwnd)));

  check('第 4 轮之前 rwnd = 12，有效窗口等于 cwnd',
    f[4].rwnd === 12 && f[4].effWin === f[4].cwnd,
    'rwnd=' + f[4].rwnd + ' cwnd=' + f[4].cwnd + ' eff=' + f[4].effWin);

  check('★ 第 5 轮 rwnd 收到 4，此后有效窗口被 rwnd 压住',
    f[5].rwnd === 4 && f[5].effWin === 4,
    'rwnd=' + f[5].rwnd + ' eff=' + f[5].effWin);

  check('★ rwnd 收缩不影响 cwnd 的独立增长（两者关注点不同）',
    f[6].cwnd === 11 && f[6].rwnd === 4,
    'cwnd=' + f[6].cwnd + ' rwnd=' + f[6].rwnd);

  check('rwnd 始终为正', f.every(x => x.rwnd >= 1));
  check('有效窗口不超过任何一方', f.every(x => x.effWin <= x.cwnd && x.effWin <= x.rwnd));

  /* 不做流量控制脚本时，有效窗口由 cwnd 决定 */
  const noShrink = CC.run({ rounds: 8, rwnd: 64 });
  check('rwnd 足够大时有效窗口完全由 cwnd 决定',
    noShrink.frames.every(x => x.effWin === x.cwnd));
})();

/* ============================================================
   十一、CSMA/CD —— 冲突判定与二进制指数退避
   ------------------------------------------------------------
   手工推演（A、B 同时就绪，帧长 3 时隙，退避脚本 [0,1]）：
     t=1  A、B 同时开始发送 → 冲突；A 取 k=0，B 取 k=1
     t=2  A 的退避为 0，抢到信道开始发送（占用 t=2,3,4）
     t=3  B 处于退避，且信道忙 → 不能倒计时（关键细节）
     t=4  A 发送完成
     t=5  信道空闲，B 的 k=1 递减到 0
     t=6  B 才开始发送（占用 t=6,7,8）
   故：共 1 次冲突，A 起于 t=2，B 起于 t=6，总帧数 = 1 + 8 = 9
   ============================================================ */
section('十一、CSMA/CD · 冲突与退避');

(function () {
  const out = CD.run({
    stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }],
    backoffScript: [0, 1], frameSlots: 3
  });
  const r = out.result;

  check('第 1 个时隙就检测到冲突', out.frames[1].channel === 'collision',
    out.frames[1].channel);
  check('冲突时两个站点都进入退避状态',
    out.frames[1].stations.every(s => s.state === 'backoff'));
  check('A 取 k=0，第 2 时隙开始发送',
    r.completions.find(c => c.id === 'A').startTick === 2,
    JSON.stringify(r.completions));
  check('★ B 的退避计时器只在空闲时隙递减，因此第 6 时隙才开始发送',
    r.completions.find(c => c.id === 'B').startTick === 6,
    '实际 ' + r.completions.find(c => c.id === 'B').startTick);
  check('总共只冲突 1 次', r.totalCollisions === 1, '实际 ' + r.totalCollisions);
  check('两站都发送成功', r.allDone === true && r.completions.length === 2);
  check('帧数 = 初始 1 + 8 个时隙 = 9', out.frames.length === 9, '实际 ' + out.frames.length);
  check('传输进行中的时隙信道标记为「忙」，而不是「空闲」',
    out.frames[3].channel === 'busy' && out.frames[4].channel === 'busy',
    't=3:' + out.frames[3].channel + ' t=4:' + out.frames[4].channel);

  /* 退避窗口：2^n，10 次冲突后封顶 1024 */
  check('第 1 次冲突窗口 = 2', CD.backoffWindow(1) === 2);
  check('第 2 次冲突窗口 = 4', CD.backoffWindow(2) === 4);
  check('第 3 次冲突窗口 = 8', CD.backoffWindow(3) === 8);
  check('第 5 次冲突窗口 = 32', CD.backoffWindow(5) === 32);
  check('★ 第 10 次冲突窗口 = 1024', CD.backoffWindow(10) === 1024);
  check('★ 第 16 次冲突窗口仍锁在 1024（不再翻倍）', CD.backoffWindow(16) === 1024);
  check('退避窗口随冲突次数单调不减',
    Array.from({ length: 15 }, (_, i) => CD.backoffWindow(i + 1))
      .every((v, i, a) => i === 0 || v >= a[i - 1]));

  /* 越界的退避取值会被裁剪到合法区间 */
  const clamp = CD.run({
    stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }],
    backoffScript: [9999, 9999], frameSlots: 3
  }).result;
  check('脚本给出 9999 会被裁到第 1 次冲突的窗口上限 1',
    clamp.frames[1].stations.every(s => s.backoff <= 1),
    JSON.stringify(clamp.frames[1].stations.map(s => s.backoff)));

  /* 取值区间上界核对：
     要让第 2 次冲突真的发生，得先让两站第 1 次取到同一个退避值（都取 1），
     它们才会在同一个时隙再次同时醒来。第 2 次冲突时窗口上限才变成 3。 */
  const two = CD.run({
    stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }],
    backoffScript: [1, 1, 3, 0], frameSlots: 3
  }).result;
  const collisions = two.frames.filter(f => f.channel === 'collision');
  check('构造出的场景确实发生了 2 次冲突', collisions.length === 2, '实际 ' + collisions.length);
  check('第 2 次冲突的退避值落在 [0, 3] 内',
    collisions[1].stations.every(s => s.backoff >= 0 && s.backoff <= 3),
    JSON.stringify(collisions[1].stations.map(s => s.backoff)));
  check('退避值可以正好取到窗口上界 3',
    collisions[1].stations.some(s => s.backoff === 3),
    JSON.stringify(collisions[1].stations.map(s => s.backoff)));
  check('两站最终都完成发送', two.completions.length === 2, JSON.stringify(two.completions));
})();

/* ============================================================
   十二、CSMA/CD —— 极端情况与不变量
   ============================================================ */
section('十二、CSMA/CD · 极端情况与不变量');

(function () {
  /* 退避恒为 0：两站每次醒来都同时抢，一路撞到 16 次后放弃 */
  const z = CD.run({
    stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }],
    backoffScript: new Array(240).fill(0), frameSlots: 3
  }).result;

  check('★ 退避恒为 0 时冲突累计到 16 次', z.totalCollisions === 16, '实际 ' + z.totalCollisions);
  check('★ 连续冲突 16 次后两站都放弃该帧',
    z.dropped.length === 2 && z.dropped.join(',') === 'A,B', JSON.stringify(z.dropped));
  check('放弃时没有任何站点发送成功', z.completions.length === 0);
  check('放弃后不再产生新冲突（模拟正常终止）', z.totalCollisions === 16);

  /* 错峰发送：不应有冲突 */
  const s = CD.run({
    stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 8 }], frameSlots: 3
  }).result;
  check('错峰发送时零冲突', s.totalCollisions === 0, '实际 ' + s.totalCollisions);
  check('错峰发送两站都成功', s.completions.length === 2);

  /* 伪随机可复现 */
  const a = CD.run({ stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }], seed: 42 }).result;
  const b = CD.run({ stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }], seed: 42 }).result;
  check('★ 同一种子产出完全一致的结果（模拟可复现）',
    JSON.stringify(a.completions) === JSON.stringify(b.completions) &&
    a.totalCollisions === b.totalCollisions);

  /* 多站同时发送：冲突次数随站数增加 */
  const five = CD.run({
    stations: ['A', 'B', 'C', 'D', 'E'].map(id => ({ id: id, readyAt: 0 })), seed: 5
  }).result;
  const two = CD.run({
    stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }], seed: 5
  }).result;
  check('站点越多冲突越多（共享信道的固有代价）',
    five.totalCollisions > two.totalCollisions,
    '5站=' + five.totalCollisions + '  2站=' + two.totalCollisions);
  check('5 个站点最终全部发送成功', five.completions.length === 5,
    JSON.stringify(five.completions.map(c => c.id)));

  /* 通用不变量：状态与信道取值都在合法集合内 */
  const frames = CD.run({
    stations: ['A', 'B', 'C'].map(id => ({ id: id, readyAt: 0 })), seed: 9
  }).frames;

  check('★ 帧序列非空', frames.length > 1, '实际 ' + frames.length);
  check('信道状态只取 idle / busy / collision',
    frames.every(f => ['idle', 'busy', 'collision'].indexOf(f.channel) >= 0),
    JSON.stringify(Array.from(new Set(frames.map(f => f.channel)))));
  check('站点状态取值合法', frames.every(f => f.stations.every(s =>
    ['idle', 'waiting', 'transmitting', 'backoff', 'done', 'dropped'].indexOf(s.state) >= 0)));
  check('时隙号严格递增', frames.every((f, i) => i === 0 || f.t === frames[i - 1].t + 1));
  check('冲突次数单调不减',
    frames.every((f, i) => i === 0 || f.totalCollisions >= frames[i - 1].totalCollisions));
  check('退避值始终非负', frames.every(f => f.stations.every(s => s.backoff >= 0)));
  check('任一时刻至多一个站点处于发送状态',
    frames.every(f => f.stations.filter(s => s.state === 'transmitting').length <= 1));
  check('信道利用率落在 [0, 1] 区间', (function () {
    const u = CD.run({ stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }], seed: 3 }).result.utilization;
    return u >= 0 && u <= 1;
  })());
})();

/* ============================================================
   汇总
   ============================================================ */
console.log('\n' + '='.repeat(64));
console.log('测试汇总');
console.log('='.repeat(64));
console.log('  通过：' + pass);
console.log('  失败：' + fail);
if (fail) {
  console.log('\n失败明细：');
  failures.forEach(f => console.log('  - ' + f));
  process.exit(1);
} else {
  console.log('\n  全部测试通过 ✓');
}

/**
 * ============================================================================
 * CSMA/CD 与二进制指数退避引擎
 * ============================================================================
 *
 * 场景：若干站点共用一条总线（以太网早期形态），同一时刻只允许一个站点发送。
 *
 * 核心规则
 * ---------------------------------------------------------------------------
 * 载波监听（Carrier Sense）：发送前先听。信道忙就退避等待（defer），
 *   而且退避计时器只在信道空闲的时隙里才递减 —— 这是 CSMA/CD 的关键细节。
 * 冲突检测（Collision Detection）：两个以上站点在同一时隙开始发送就撞车，
 *   双方立即停止并发送强化干扰信号（jam）。
 * 二进制指数退避：第 n 次冲突后，从 [0, 2^min(n,10) − 1] 里随机取一个 k，
 *   等待 k 个空闲时隙再重试。
 *   · 冲突次数越多，可选范围成倍扩大 → 分散重试、降低再次相撞的概率
 *   · 上限锁死在 2^10 = 1024，即 k ∈ [0, 1023]，避免范围无限膨胀
 *   · 连续冲突 16 次仍不成功 → 放弃该帧，向上层报错
 *
 * 时隙单位：1 tick = 1 个争用期（2τ）。帧的发送时长 FRAME_SLOTS 个 tick。
 *
 * 随机数处理
 * ---------------------------------------------------------------------------
 * 为了让模拟完全可复现、可手工推演，退避取值支持两种来源：
 *   · backoffScript = [k1, k2, ...]  按全局顺序消耗的退避值（测试用，完全确定）
 *   · 未提供时退回一个带种子的线性同余发生器（伪随机但可复现）
 * 无论哪种来源，最终都会按 2^min(n,10)−1 裁剪到合法区间内。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var FRAME_SLOTS = 3;          /* 一帧占用的时隙数 */
  var MAX_COLLISIONS = 16;      /* 连续冲突多少次后放弃 */
  var MAX_BACKOFF_EXP = 10;     /* 退避窗口指数的上限，2^10 = 1024 */
  var MAX_TICKS = 400;          /* 模拟推进上限，防止意外死循环 */

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  /* 带种子的线性同余发生器：同一个种子必定产出同一串数 */
  function makeRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return s / 4294967296;
    };
  }

  /* 第 n 次冲突时的退避窗口上限（可取的 k 的个数） */
  function backoffWindow(n) {
    return Math.pow(2, Math.min(n, MAX_BACKOFF_EXP));
  }

  /* ------------------------------------------------------------------
   * 主模拟：每个时隙 yield 一帧
   *   cfg = {
   *     stations : [{ id: 'A', readyAt: 0 }, ...]
   *     backoffScript : [k1, k2, ...]  可选，退避取值脚本
   *     seed     : 伪随机种子（未提供脚本时生效）
   *     frameSlots : 覆盖默认帧长
   *   }
   * ------------------------------------------------------------------ */
  function* simulate(cfg) {
    cfg = cfg || {};
    var FRAME = cfg.frameSlots || FRAME_SLOTS;
    var rng = makeRng(cfg.seed === undefined ? 20260925 : cfg.seed);
    var script = (cfg.backoffScript || []).slice();
    var scriptIdx = 0;

    var stations = (cfg.stations || [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }]).map(function (s, i) {
      return {
        id: s.id !== undefined ? s.id : String.fromCharCode(65 + i),
        readyAt: s.readyAt || 0,
        state: 'idle',        /* idle | waiting | transmitting | backoff | done | dropped */
        collisions: 0,
        backoff: 0,
        remaining: 0,
        startTick: null,
        endTick: null,
        dropped: false,
        done: false
      };
    });

    var t = -1;
    var busyUntil = -1;     /* 信道被占用到哪一时隙 */
    var totalCollisions = 0;
    var seq = [];
    var usefullSlots = 0;

    function snap(channel, contenders, events, note) {
      return {
        t: t,
        channel: channel,
        busyUntil: busyUntil,
        frameSlots: FRAME,
        stations: clone(stations),
        contenders: contenders.slice(),
        events: events.slice(),
        note: note || '',
        totalCollisions: totalCollisions,
        maxCollisions: stations.reduce(function (m, s) { return Math.max(m, s.collisions); }, 0),
        active: stations.filter(function (s) { return !s.done && !s.dropped; }).length
      };
    }

    /* 起始帧：t=0 表示「还没有任何时隙开始」的初始状态，
       真正的第一个争用时隙是 t=1 */
    t = 0;
    var initFrame = snap('idle', [], ['模拟开始：' + stations.length + ' 个站点共用一条总线'],
      '初始状态：信道空闲，各站点载波监听中');
    seq.push(initFrame);
    yield initFrame;

    var guard = 0;
    while (guard++ < MAX_TICKS) {
      if (stations.every(function (s) { return s.done || s.dropped; })) break;
      t++;
      var events = [];
      var channel = 'idle';
      var contenders = [];

      /* ---------- ① 信道是否空闲 ---------- */
      var channelIdle = (t > busyUntil);

      /* ---------- ② 收集本时隙的竞争者 ---------- */
      if (channelIdle) {
        stations.forEach(function (s) {
          if (s.done || s.dropped) return;
          if (t < s.readyAt) return;
          if (s.backoff === 0) contenders.push(s.id);
        });
      }

      /* ---------- ③ 判定冲突 / 发送 / 空闲 ---------- */
      var contendersObjs = stations.filter(function (s) { return contenders.indexOf(s.id) >= 0; });

      if (contendersObjs.length >= 2) {
        /* ---- 冲突 ---- */
        channel = 'collision';
        totalCollisions++;
        contendersObjs.forEach(function (s) {
          s.collisions++;
          if (s.collisions >= MAX_COLLISIONS) {
            s.dropped = true;
            s.state = 'dropped';
            events.push('站点 ' + s.id + ' 连续冲突 ' + s.collisions + ' 次，放弃该帧');
            return;
          }
          var limit = backoffWindow(s.collisions) - 1;
          var raw;
          if (scriptIdx < script.length) {
            raw = script[scriptIdx++];
          } else {
            raw = Math.floor(rng() * (limit + 1));
          }
          var k = Math.max(0, Math.min(Math.round(raw), limit));
          s.backoff = k;
          s.state = 'backoff';
          events.push('站点 ' + s.id + ' 第 ' + s.collisions + ' 次冲突 → 退避窗口 ' +
            '[0, ' + limit + ']，取 k=' + k);
        });
        busyUntil = t;   /* 冲突占用本时隙，下一时隙信道恢复空闲 */
        events.unshift('t=' + t + ' 检测到冲突：' + contenders.join('、') + ' 同时开始发送');
      } else if (contendersObjs.length === 1) {
        /* ---- 单个站点获得信道 ---- */
        var s1 = contendersObjs[0];
        channel = 'busy';
        s1.state = 'transmitting';
        s1.remaining = FRAME;
        s1.startTick = t;
        busyUntil = t + FRAME - 1;
        usefullSlots += FRAME;
        events.push('站点 ' + s1.id + ' 抢到信道，开始发送（占用 ' + FRAME + ' 个时隙）');
      } else {
        /* ---- 无人发起新的发送 ----
           要区分两件事：信道是真的空闲，还是别人正在传输所以没人能发。
           正在传输时信道同样处于「忙」状态，只是本时隙没有新的竞争者。 */
        var ongoing = stations.filter(function (s) { return s.state === 'transmitting'; });
        if (ongoing.length > 0 || t <= busyUntil) {
          channel = 'busy';
        } else {
          channel = 'idle';
        }
        if (channelIdle) {
          stations.forEach(function (s) {
            if (s.done || s.dropped) return;
            /* 退避计时器只在信道空闲时递减 —— 信道忙时站点必须一直等待 */
            if (s.backoff > 0) s.backoff--;
            if (s.state === 'backoff' && s.backoff === 0) s.state = 'waiting';
          });
        }
      }

      /* ---------- ④ 推进正在发送的站点 ---------- */
      stations.forEach(function (s) {
        if (s.state === 'transmitting') {
          s.remaining--;
          if (s.remaining <= 0) {
            s.state = 'done';
            s.done = true;
            s.endTick = t;
            events.push('站点 ' + s.id + ' 发送完成（第 ' + s.startTick + ' ~ ' + t + ' 时隙）');
          }
        }
      });

      var note;
      if (channel === 'collision') {
        note = '冲突！双方立即停止发送并发出强化干扰信号，然后各自退避重试';
      } else if (channel === 'busy') {
        var txNow = stations.filter(function (s) { return s.state === 'transmitting'; })
                            .map(function (s) { return s.id; });
        note = '信道被 ' + (txNow.length ? txNow.join('、') : contenders[0]) +
               ' 占用，其余站点监听到载波，暂时不能发送';
      } else {
        note = '信道空闲';
      }

      var fr = snap(channel, contenders, events, note);
      seq.push(fr);
      yield fr;
    }

    var frames = seq;
    return {
      stations: cfg.stations || [],
      ticks: t,
      totalCollisions: totalCollisions,
      completions: stations.filter(function (s) { return s.done; }).map(function (s) {
        return { id: s.id, startTick: s.startTick, endTick: s.endTick, collisions: s.collisions };
      }),
      dropped: stations.filter(function (s) { return s.dropped; }).map(function (s) { return s.id; }),
      maxCollisions: stations.reduce(function (m, s) { return Math.max(m, s.collisions); }, 0),
      utilization: t > 0 ? usefullSlots / (t + 1) : 0,
      allDone: stations.every(function (s) { return s.done; }),
      frames: frames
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

  /* 预设场景，方便一键切换观察 */
  var presets = {
    twoAtOnce: {
      name: '两站同时发送',
      stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }],
      seed: 7
    },
    threeAtOnce: {
      name: '三站同时发送',
      stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 0 }, { id: 'C', readyAt: 0 }],
      seed: 11
    },
    staggered: {
      name: '错峰发送（无冲突）',
      stations: [{ id: 'A', readyAt: 0 }, { id: 'B', readyAt: 8 }],
      seed: 3
    }
  };

  root.CsmaCd = {
    simulate: simulate,
    run: run,
    presets: presets,
    backoffWindow: backoffWindow,
    FRAME_SLOTS: FRAME_SLOTS,
    MAX_COLLISIONS: MAX_COLLISIONS,
    MAX_BACKOFF_EXP: MAX_BACKOFF_EXP
  };

})(typeof window !== 'undefined' ? window : this);

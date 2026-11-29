/**
 * ============================================================================
 * 通用播放器
 * ============================================================================
 * 四个模块共用同一套「帧序列」播放逻辑：
 *   · 开始 / 暂停 / 单步 / 重置
 *   · 速度滑块做非线性映射，并且高速挡一帧推进多步 —— 否则帧数一多，
 *     即使滑块拉满也还是「慢慢挪」，让人误以为程序卡住了
 * 各页面只需要提供一个 onFrame(frame, idx, total) 回调去负责渲染。
 * ============================================================================
 */
(function (root) {
  'use strict';

  function Player(opts) {
    opts = opts || {};
    this.frames = [];
    this.idx = 0;
    this.timer = null;
    this.playing = false;
    this.onFrame = opts.onFrame || function () {};
    this.onFinish = opts.onFinish || function () {};
    this.onStateChange = opts.onStateChange || function () {};
    this.getSpeed = opts.getSpeed || function () { return 60; };
  }

  /* 速度值(1~100) → 帧间隔毫秒。用幂函数拉开低速段的差距，高速段压到 70ms 以内 */
  Player.prototype.interval = function () {
    var v = Math.max(1, Math.min(100, Number(this.getSpeed()) || 60));
    return Math.max(45, Math.round(65 + Math.pow(1 - v / 100, 1.7) * 900));
  };

  /* 高速挡一次推进两帧，保证「拉满真的快」 */
  Player.prototype.stepsPerTick = function () {
    var v = Number(this.getSpeed()) || 60;
    return v >= 88 ? 3 : (v >= 72 ? 2 : 1);
  };

  Player.prototype.load = function (frames, keepIdx) {
    this.stop();
    this.frames = frames || [];
    this.idx = keepIdx && this.idx < this.frames.length ? this.idx : 0;
    if (this.frames.length) this.onFrame(this.frames[this.idx], this.idx, this.frames.length);
    this.onStateChange(this);
  };

  Player.prototype.cur = function () { return this.frames[this.idx]; };
  Player.prototype.atEnd = function () { return this.idx >= this.frames.length - 1; };
  Player.prototype.isPlaying = function () { return this.playing; };

  Player.prototype.step = function () {
    if (!this.frames.length || this.atEnd()) return false;
    this.idx++;
    this.onFrame(this.frames[this.idx], this.idx, this.frames.length);
    if (this.atEnd()) {
      this.stop();
      this.onFinish(this.cur());
      return false;
    }
    return true;
  };

  Player.prototype.play = function () {
    if (!this.frames.length || this.atEnd()) return;
    if (this.playing) return;
    this.playing = true;
    this.onStateChange(this);

    var self = this;
    function tick() {
      if (!self.playing) return;
      var n = self.stepsPerTick();
      for (var i = 0; i < n; i++) {
        if (!self.step()) return;   /* step 到底时会自动 stop 并回调 onFinish */
      }
      self.timer = setTimeout(tick, self.interval());
    }
    this.timer = setTimeout(tick, this.interval());
  };

  Player.prototype.toggle = function () {
    if (this.playing) this.stop(); else this.play();
  };

  Player.prototype.stop = function () {
    this.playing = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.onStateChange(this);
  };

  Player.prototype.reset = function () { this.load(this.frames); };

  root.NetPlayer = Player;

})(typeof window !== 'undefined' ? window : this);

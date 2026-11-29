/**
 * ============================================================================
 * 共用工具：画布初始化、几何绘制、时间轴换算
 * ============================================================================
 * 所有可视化都用原生 Canvas 自绘，不引入任何第三方图表库，
 * 保证「整个文件夹拷到任何机器、断网也能跑」。
 * ============================================================================
 */
(function (root) {
  'use strict';

  var COLOR = {
    brand: '#4f6ef7',
    brandSoft: '#eef1fe',
    brandDark: '#3b56d4',
    ok: '#10b981',
    okSoft: '#d1fae5',
    warn: '#f59e0b',
    warnSoft: '#fef3c7',
    danger: '#ef4444',
    dangerSoft: '#fee2e2',
    purple: '#8b5cf6',
    cyan: '#06b6d4',
    teal: '#14b8a6',
    pink: '#ec4899',
    text: '#1f2937',
    /* dim / mute 必须和 main.css 里的 --text-dim / --text-mute 保持同一个值 ——
       画布上写的字和面板里写的字是同一段话的两半，颜色对不上会很扎眼。
       这两个值是按 WCAG 反推的：白底上对比度 dim 7.6、mute 4.9。
       原来用的 #9aa4b2 只有 2.5，小字根本看不清。 */
    dim: '#4b5563',
    mute: '#6b7280',
    border: '#e3e8ef',
    border2: '#d5dbe4',
    panel: '#ffffff',
    panel2: '#f8fafc'
  };

  var MONO = '"Cascadia Code","JetBrains Mono",Consolas,"Courier New",monospace';
  var FONT = '"PingFang SC","Microsoft YaHei","Hiragino Sans GB",system-ui,sans-serif';

  /**
   * 准备画布：按设备像素比放大，避免高分屏发虚。
   * 返回 { ctx, W, H }，其中 W/H 是 CSS 像素尺寸，绘制时直接用即可。
   */
  function prepare(cv, cssHeight) {
    var dpr = root.devicePixelRatio || 1;
    var parent = cv.parentNode;
    var w = cv.clientWidth || (parent ? parent.clientWidth : 0) || 600;
    w = Math.max(240, Math.floor(w));
    var h = Math.max(80, Math.floor(cssHeight));
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.height = h + 'px';
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.textBaseline = 'middle';
    return { ctx: ctx, W: w, H: h };
  }

  /* ---------- 基本图形 ---------- */

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  /**
   * 画一个带箭头的连线（用于时序图）。
   *   dash = true 时画虚线，用来表示「丢失 / 未送达」
   */
  function arrow(ctx, x1, y1, x2, y2, color, width, dash) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width || 1.6;
    if (dash) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);

    var ang = Math.atan2(y2 - y1, x2 - x1);
    var len = 8;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - len * Math.cos(ang - 0.42), y2 - len * Math.sin(ang - 0.42));
    ctx.lineTo(x2 - len * Math.cos(ang + 0.42), y2 - len * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  /** 画一个红叉，表示这个包在信道上丢失了 */
  function cross(ctx, x, y, size, color) {
    ctx.save();
    ctx.strokeStyle = color || COLOR.danger;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - size, y - size);
    ctx.lineTo(x + size, y + size);
    ctx.moveTo(x + size, y - size);
    ctx.lineTo(x - size, y + size);
    ctx.stroke();
    ctx.restore();
  }

  function text(ctx, str, x, y, opts) {
    opts = opts || {};
    ctx.save();
    ctx.fillStyle = opts.color || COLOR.text;
    ctx.font = (opts.weight || '') + ' ' + (opts.size || 12) + 'px ' + (opts.mono ? MONO : FONT);
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = opts.baseline || 'middle';
    if (opts.rotated) {
      ctx.translate(x, y);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(str, 0, 0);
    } else {
      ctx.fillText(str, x, y);
    }
    ctx.restore();
  }

  /** 在矩形里居中写文字，超出宽度时自动省略 */
  function textIn(ctx, str, x, y, w, opts) {
    opts = opts || {};
    ctx.save();
    ctx.fillStyle = opts.color || '#fff';
    ctx.font = (opts.weight || '600') + ' ' + (opts.size || 11) + 'px ' + (opts.mono ? MONO : FONT);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var s = String(str);
    if (ctx.measureText(s).width > w - 2) {
      while (s.length > 1 && ctx.measureText(s + '…').width > w - 2) s = s.slice(0, -1);
      s = s + '…';
    }
    ctx.fillText(s, x + w / 2, y);
    ctx.restore();
  }

  function line(ctx, x1, y1, x2, y2, color, width, dash) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width || 1;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* ---------- 文本 → HTML ---------- */

  /** 转义 HTML 特殊字符。所有往 innerHTML 里塞的字符串都必须先过这里 */
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * 极简行内标记：**粗体** 与 `代码`。
   * 引擎产出的 note / desc 是带这两种标记的纯文本 —— 直接塞进 innerHTML
   * 会在页面上露出一堆星号和反引号。这里先转义再替换，顺序不能反：
   * 反过来的话，用户文本里的尖括号会被当成标签留着。
   */
  function md(s) {
    return esc(s)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  /** 帧序号 -> 纵坐标（统一用「时间向下」的约定） */
  function makeScale(top, bottom, maxT) {
    var usable = bottom - top;
    var n = Math.max(1, maxT);
    var step = usable / n;
    return {
      step: step,
      y: function (t) { return top + t * step; }
    };
  }

  root.CpUtil = {
    COLOR: COLOR,
    MONO: MONO,
    FONT: FONT,
    prepare: prepare,
    roundRect: roundRect,
    arrow: arrow,
    cross: cross,
    text: text,
    textIn: textIn,
    line: line,
    clamp: clamp,
    esc: esc,
    md: md,
    makeScale: makeScale
  };

})(typeof window !== 'undefined' ? window : this);

/**
 * ============================================================================
 * 页面主控：标签切换 + 各页面控制器初始化
 * ============================================================================
 * 这里有两个容易踩的坑：
 *   ① 隐藏视图的容器宽度为 0，Canvas 在其中无法按正确尺寸绘制。
 *      所以切成某个视图时必须通知它重绘，而且要等 requestAnimationFrame
 *      之后（此刻浏览器已经完成布局）再去读宽度。
 *   ② 窗口尺寸变化时要重绘当前视图，否则 Canvas 会与实际宽度脱节。
 * ============================================================================
 */
(function () {
  'use strict';

  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  var views = Array.prototype.slice.call(document.querySelectorAll('.view'));
  var pages = window.NetPages || {};
  var inited = {};
  var current = null;

  function initPage(name) {
    if (inited[name]) return;
    var page = pages[name];
    if (!page) { inited[name] = true; return; }
    if (typeof page.init === 'function') {
      /* init() 返回 false 表示该视图所需的 DOM 不存在，无需重试 */
      inited[name] = (page.init() !== false);
    } else {
      inited[name] = true;
    }
  }

  function show(name) {
    tabs.forEach(function (t) {
      t.classList.toggle('active', t.dataset.view === name);
    });
    views.forEach(function (v) {
      v.classList.toggle('active', v.id === 'view-' + name);
    });

    current = name;
    initPage(name);

    var page = pages[name];
    if (page && typeof page.onShow === 'function') {
      requestAnimationFrame(function () { page.onShow(); });
    }
  }

  tabs.forEach(function (t) {
    t.addEventListener('click', function () { show(t.dataset.view); });
  });

  /* 先把所有页面初始化一遍，这样引擎里的错误会在加载阶段就暴露出来，
     而不是等用户点到那个标签才炸 */
  Object.keys(pages).forEach(initPage);

  var active = tabs.filter(function (t) { return t.classList.contains('active'); })[0];
  if (active) {
    requestAnimationFrame(function () { show(active.dataset.view); });
  }

  /* 窗口尺寸变化 → 重绘当前视图 */
  var timer = null;
  window.addEventListener('resize', function () {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      var page = pages[current];
      if (page && page.onShow) page.onShow();
    }, 120);
  });

})();

/**
 * 计算机图形学可视化 —— 页面主控
 * ============================================================
 * 注意点与其余六个项目一致：视图隐藏时容器宽度为 0，
 * Canvas 无法正确计算尺寸，所以切回某个视图时必须通知它重绘。
 */
(function () {
  'use strict';

  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  var views = Array.prototype.slice.call(document.querySelectorAll('.view'));

  function show(name) {
    tabs.forEach(function (t) {
      t.classList.toggle('active', t.dataset.view === name);
    });
    views.forEach(function (v) {
      v.classList.toggle('active', v.id === 'view-' + name);
    });

    var page = window.CGPages && window.CGPages[name];
    if (page && typeof page.onShow === 'function') {
      /* 等浏览器完成布局后再重绘，否则读到的是切换前的宽度 */
      requestAnimationFrame(function () { page.onShow(); });
    }
  }

  tabs.forEach(function (t) {
    t.addEventListener('click', function () { show(t.dataset.view); });
  });

  /* 初始化所有页面一次（此时视图可能是隐藏的，但 Canvas 尺寸由 width/height 属性决定，
     不受 CSS 隐藏影响，所以初始化是安全的；onShow 只负责在切回时补一次重绘） */
  if (window.CGPages) {
    Object.keys(window.CGPages).forEach(function (k) {
      var p = window.CGPages[k];
      if (p && typeof p.init === 'function') {
        try {
          p.init();
        } catch (e) {
          console.error('初始化视图失败：' + k, e);
        }
      }
    });
  }

  /* 初始视图同步一次 */
  var active = tabs.filter(function (t) { return t.classList.contains('active'); })[0];
  if (active) {
    requestAnimationFrame(function () {
      var page = window.CGPages && window.CGPages[active.dataset.view];
      if (page && page.onShow) page.onShow();
    });
  }

})();

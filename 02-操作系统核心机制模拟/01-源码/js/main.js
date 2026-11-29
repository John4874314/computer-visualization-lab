/**
 * 页面主控：标签切换
 * ============================================================
 * 注意点：当某个视图处于隐藏状态时，其容器宽度为 0，
 * 此时 Canvas 无法正确计算尺寸。因此切换回某个视图时，
 * 必须通知对应的页面控制器重绘一次。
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

    var page = window.OSPages && window.OSPages[name];
    if (page && typeof page.onShow === 'function') {
      /* 等浏览器完成布局后再重绘，否则读到的是切换前的宽度 */
      requestAnimationFrame(function () { page.onShow(); });
    }
  }

  tabs.forEach(function (t) {
    t.addEventListener('click', function () { show(t.dataset.view); });
  });

  /* 初始视图同步一次 */
  var active = tabs.filter(function (t) { return t.classList.contains('active'); })[0];
  if (active) {
    requestAnimationFrame(function () {
      var page = window.OSPages && window.OSPages[active.dataset.view];
      if (page && page.onShow) page.onShow();
    });
  }

})();

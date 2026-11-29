/**
 * 体系结构与汇编可视化 —— 页面主控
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
      requestAnimationFrame(function () { page.onShow(); });
    }
  }

  tabs.forEach(function (t) {
    t.addEventListener('click', function () { show(t.dataset.view); });
  });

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

  var active = tabs.filter(function (t) { return t.classList.contains('active'); })[0];
  if (active) {
    requestAnimationFrame(function () {
      var page = window.CGPages && window.CGPages[active.dataset.view];
      if (page && page.onShow) page.onShow();
    });
  }

})();

/* مستر جو — تسجيل الـ service worker + دعوة التثبيت */
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    });
  }

  var standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  var banner = null;

  function buildBanner(text, actionLabel, onAction, hint) {
    if (standalone || document.getElementById('installBar')) return null;
    var bar = document.createElement('div');
    bar.id = 'installBar';
    bar.style.cssText = 'position:fixed;inset-inline:12px;bottom:12px;z-index:60;background:#141b30;border:1px solid #27314f;' +
      'border-radius:16px;padding:12px 14px;display:flex;gap:12px;align-items:center;box-shadow:0 12px 30px rgba(0,0,0,.45)';
    bar.innerHTML = '<div style="width:40px;height:40px;border-radius:11px;background:#f5b524;color:#121a2e;display:grid;place-items:center;font-weight:900;font-size:17px;flex:0 0 auto">جو</div>' +
      '<div style="flex:1;min-width:0"><div style="font-size:14px;font-weight:700">' + text + '</div>' +
      (hint ? '<div style="font-size:12px;color:#93a0c2;line-height:1.6">' + hint + '</div>' : '') + '</div>' +
      '<button id="installGo" style="background:#f5b524;color:#121a2e;border:0;border-radius:10px;padding:9px 13px;font-weight:700;font-family:inherit;font-size:13px">' + actionLabel + '</button>' +
      '<button id="installNo" aria-label="إغلاق" style="background:transparent;border:0;color:#93a0c2;font-size:20px;line-height:1;padding:4px 2px">×</button>';
    document.body.appendChild(bar);
    document.getElementById('installGo').onclick = onAction;
    document.getElementById('installNo').onclick = function () { bar.remove(); };
    return bar;
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    window.__mjInstall = e;
    banner = buildBanner('ثبّت المنصة على موبايلك', 'تثبيت', async function () {
      if (!window.__mjInstall) return;
      window.__mjInstall.prompt();
      await window.__mjInstall.userChoice;
      window.__mjInstall = null;
      if (banner) banner.remove();
    }, 'بتفتح زي أي تطبيق، من غير شريط المتصفح');
  });

  window.addEventListener('appinstalled', function () { if (banner) banner.remove(); });

  // iPhone/iPad: Safari has no install prompt, so show the share-sheet hint once
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS && !standalone && !localStorage.getItem('mj-ios-hint')) {
    setTimeout(function () {
      buildBanner('ثبّت المنصة على الآيفون', 'تمام', function () {
        localStorage.setItem('mj-ios-hint', '1');
        var b = document.getElementById('installBar'); if (b) b.remove();
      }, 'من زر المشاركة في سفاري اختار «إضافة إلى الشاشة الرئيسية»');
    }, 1400);
  }
})();

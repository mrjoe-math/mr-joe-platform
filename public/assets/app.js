/* مستر جو platform — front-end glue */
(function () {
  var qs = new URLSearchParams(location.search);
  var LESSON_ID = qs.get('l') || 'prep3-term2-l1';

  function $(s) { return document.querySelector(s); }
  function api(path, opts) {
    return fetch(path, Object.assign({ credentials: 'same-origin' }, opts || {}))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }

  /* ---------- landing page: course cards from the API ---------- */
  var list = $('#courseList');
  if (list) {
    api('/api/courses').then(function (res) {
      if (!res.ok || !res.body.courses) return;
      var covers = ['c1', 'c2', 'c3'];
      var gl = document.getElementById('statGrades');
      if (gl) gl.textContent = res.body.courses.length;
      var ll = document.getElementById('statLessons');
      if (ll) {
        var ready = res.body.courses.reduce(function (n, c) { return n + (c.ready || 0); }, 0);
        ll.textContent = ready > 0 ? ready : '—';
      }
      list.innerHTML = res.body.courses.map(function (c, i) {
        var n = c.ready > 0 ? (c.ready === 1 ? 'درس واحد متاح' : c.ready + ' دروس متاحة')
                            : (c.lessons ? 'الترم جاي، الدروس بتتحمّل' : 'لسه مفيش دروس');
        return '<article class="course">' +
          '<div class="cover ' + covers[i % 3] + '">' + (c.grade || 'كورس') + '</div>' +
          '<div class="body"><h3>' + c.title + '</h3>' +
          '<div class="sub">' + n + '</div>' +
          '<div class="foot"><span class="tag">' + (c.ready > 0 ? 'متاح' : 'بيتملي') + '</span>' +
          '<span class="price">' + c.price + ' ج.م</span></div></div></article>';
      }).join('');
    });
  }

  /* ---------- landing page: login ---------- */
  var form = $('#loginForm');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var code = ($('#code').value || '').trim().toUpperCase();
      var msg = $('#loginMsg');
      msg.className = 'msg';
      if (!code) { msg.className = 'msg err'; msg.textContent = 'اكتب الكود الأول'; return; }
      api('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code })
      }).then(function (res) {
        if (res.ok) {
          msg.className = 'msg ok';
          msg.textContent = 'تمام يا ' + res.body.name + ' — بنفتحلك الدرس...';
          setTimeout(function () { location.href = '/lesson.html'; }, 600);
        } else {
          msg.className = 'msg err';
          msg.textContent = res.body.error || 'الكود مش صح';
        }
      }).catch(function () {
        msg.className = 'msg err'; msg.textContent = 'في مشكلة في الاتصال، جرّب تاني';
      });
    });
  }

  /* ---------- lesson page ---------- */
  var player = $('#player');
  if (player) {
    var lock = $('#lock');
    var lsKey = 'mj-progress-' + LESSON_ID;

    api('/api/me').then(function (me) {
      var outLink = $('#logout');
      if (outLink && !me.ok) outLink.style.display = 'none';
      if (me.ok && me.body.name) $('#navName').textContent = me.body.name;
      return api('/api/lesson/' + LESSON_ID);
    }).then(function (res) {
      if (!res.ok) {
        lock.classList.add('show');
        player.removeAttribute('src');
        return;
      }
      if (res.body.notReady) {
        lock.classList.add('show');
        var lh = lock.querySelector('h3'), lp = lock.querySelector('p');
        if (lh) lh.textContent = 'الدرس ده لسه مش مرفوع';
        if (lp) lp.textContent = 'مستر جو بينزل الدروس أول بأول. الدرس ده هيتفتح أول ما الفيديو ينزل.';
        player.removeAttribute('src');
        if (res.body.title) {
          var h0 = document.querySelector('.lesson-head h1');
          if (h0) h0.textContent = res.body.title;
        }
        return;
      }
      lock.classList.remove('show');
      // lesson list in the sidebar comes from the server, so admin-added lessons appear
      if (res.body.course) {
        api('/api/lessons?course=' + encodeURIComponent(res.body.course)).then(function (lr) {
          var ul = document.querySelector('.lesson-list');
          if (!ul || !lr.ok || !lr.body.lessons) return;
          ul.innerHTML = lr.body.lessons.map(function (l, i) {
            var on = l.id === LESSON_ID ? ' class="active"' : '';
            var soon = l.ready ? '' : ' <span style="font-size:11px;color:#93a0c2">(قريب)</span>';
            return '<li><a' + on + ' href="/lesson.html?l=' + encodeURIComponent(l.id) + '">' +
              '<span class="st"></span>' + (l.order || i + 1) + '. ' + l.title + soon + '</a></li>';
          }).join('');
        });
      }
      if (res.body.title) {
        var h1 = document.querySelector('.lesson-head h1');
        if (h1) h1.textContent = res.body.title;
        document.title = res.body.title + ' | مستر جو';
      }
      player.src = res.body.videoUrl;
      var seek = qs.get('t');
      if (seek) {
        var tries = 0;
        var iv = setInterval(function () {
          if (player.readyState >= 2) {
            try { player.currentTime = parseFloat(seek); player.pause(); } catch (e) {}
            clearInterval(iv);
          } else if (++tries > 60) { clearInterval(iv); }
        }, 100);
      }
      var saved = parseFloat(localStorage.getItem(lsKey) || '0');
      if (saved > 2 && res.body.duration) player.currentTime = saved;
      player.addEventListener('timeupdate', function () {
        if (player.currentTime > 2) localStorage.setItem(lsKey, player.currentTime);
        if (res.body.duration) {
          var pct = Math.min(100, Math.round(player.currentTime / res.body.duration * 100));
          var bar = $('#prog'); if (bar) bar.style.width = pct + '%';
          var txt = $('#progTxt'); if (txt) txt.textContent = 'اتفرجت على ' + pct + '% من الدرس';
        }
      });
    }).catch(function () {
      lock.classList.add('show');
    });

    var out = $('#logout');
    if (out) out.addEventListener('click', function (e) {
      e.preventDefault();
      api('/api/logout', { method: 'POST' }).then(function () { location.href = '/'; });
    });
  }
})();

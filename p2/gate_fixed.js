/* VibeGate (ai-automations-course) — مبني على PyGate — قفل دروس كورس بايثون داخل منصة SmarTech (TEST).
   الهوية من جلسة Firebase على نفس الأصل (التطبيق بيسجّل دخوله بنفس المشروع)،
   والدور من users/{uid}.role، والتقدّم في dsaiCourseProgress/{uid}.
   الأدوار المفتوحة (كل الدروس متاحة): admin, teacher, assistant, parent (ولي الأمر قراءة فقط).
   الطالب: درس يتفتح بعد إتمام اللي قبله؛ الإتمام = المشاهدة للنهاية + حل كل التمارين.
   بدون جلسة (زائر/معاينة): يُعامل كطالب جديد — قراءة فقط ولا يُحفظ أي تقدّم. */
(function () {
  'use strict';
  var CFG = {
    apiKey: 'AIzaSyAwJpINiwnOaG7x5oroMMcRnXC7RvBOcgE',
    authDomain: 'smartech-academy-391d2.firebaseapp.com',
    projectId: 'smartech-academy-391d2',
    storageBucket: 'smartech-academy-391d2.firebasestorage.app',
    messagingSenderId: '153967304991',
    appId: '1:153967304991:web:d0059a2c6d7d030961902a'
  };
  var SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  var OPEN_ROLES = { admin: 1 }; /* المدير فقط — المدرّس زي الطالب (2026-12-05) */

  /* ===== الدور والتقدّم محفوظين محليًا لكل مستخدم =====
     السبب (2026-12-10): القفل كان بيقفل على المدير نفسه لما قراءة users/{uid}
     تفشل (429 من فايربيز) أو تتأخر، لأن الدور بيرجع 'student' والـdone فاضي.
     القاعدة: الدور من توكن الدخول لو موجود، وإلا آخر دور معروف محفوظ هنا،
     وفايربيز تبقى تحديث في الخلفية — مش شرط لفتح الدرس. */
  function _ckRole(uid) { return 'aigate_role_' + uid; }
  function _ckDone(uid) { return 'aigate_done_' + uid; }
  function _cget(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function _cset(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function applyRole(uid, role) {
    if (!uid || !role) return false;
    G.role = role; G.openAll = !!OPEN_ROLES[role];
    G.readOnly = role === 'admin'; /* المدير مش بيسجّل تقدّم؛ أي حد تاني بيسجّل */
    _cset(_ckRole(uid), role);
    return true;
  }
  function applyDone(uid, slugs) {
    if (!uid || !slugs) return;
    slugs.forEach(function (k) { if (k) G.done[k] = { done: true }; });
    _cset(_ckDone(uid), Object.keys(G.done));
  }
  function hydrate(uid) {
    if (!uid) return;
    applyRole(uid, _cget(_ckRole(uid)));
    applyDone(uid, _cget(_ckDone(uid)) || []);
  }

  var G = window.PyGate = window.VibeGate = window.AiGate = {
    role: 'student', uid: '', openAll: false, readOnly: true,
    done: {}, order: [], ready: null,
    signedIn: function () { return !!G.uid; }
  };

  function load(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  }

  function loadFirebase() {
    if (window.firebase && firebase.firestore) return Promise.resolve();
    return load(SDK + 'firebase-app-compat.js')
      .then(function () { return load(SDK + 'firebase-auth-compat.js'); })
      .then(function () { return load(SDK + 'firebase-firestore-compat.js'); });
  }

  /* ترتيب الدروس المسطّح عبر المستويات (يُملأ من صفحة الهَب بقراءة course.json) */
  G.setOrder = function (slugs) { G.order = slugs.slice(); };

  G.isDone = function (slug) { return !!G.done[slug]; };

  G.isUnlocked = function (slug) {
    if (G.openAll) return true;
    var i = G.order.indexOf(slug);
    if (i < 0) return false;
    if (i === 0) return true;
    return !!G.done[G.order[i - 1]];
  };

  G.firstOpenSlug = function () {
    for (var i = 0; i < G.order.length; i++) {
      if (!G.isUnlocked(G.order[i])) break;
      if (!G.isDone(G.order[i])) return G.order[i];
    }
    return G.order[Math.max(0, Math.min(i - 1, G.order.length - 1))];
  };

  G.markDone = function (slug) {
    if (G.done[slug]) return Promise.resolve(false);
    G.done[slug] = { done: true, at: new Date().toISOString() };
    try { window.parent && window.parent.postMessage({ type: 'ai-course-progress', slug: slug }, '*'); } catch (e) {}
    if (G.idt && !G.readOnly && G.uid) return restMarkDone(slug, G.done[slug].at).then(function () { return true; }, function () { return true; });
    if (G.readOnly || !G.uid || !(window.firebase && firebase.firestore)) return Promise.resolve(true);
    var upd = { lessons: {} };
    upd.lessons[slug] = { done: true, at: G.done[slug].at };
    return firebase.firestore().collection('dsaiCourseProgress').doc(G.uid)
      .set(upd, { merge: true })
      .then(function () { return true; })
      .catch(function () { return true; }); /* فشل الحفظ لا يمنع الطالب من المتابعة */
  };

  /* ===== دخول بالـ token من التطبيق (APK WebView): #idt=<Firebase ID token> =====
     الدور بيتقرا من Firestore بالـtoken نفسه، والـrules هي اللي بتتحقق، فمفيش دور بيتاخد من الـURL. */
  var FS = 'https://firestore.googleapis.com/v1/projects/' + CFG.projectId + '/databases/(default)/documents/';
  function readToken() {
    try {
      var m = /#idt=([^&#?]+)/.exec(location.hash) || /[?&]idt=([^&#?]+)/.exec(location.search);
      var _lu = ''; try { _lu = localStorage.getItem('aigate_idt_uid') || ''; } catch (e0) {}
      var t = m ? decodeURIComponent(m[1]) : (sessionStorage.getItem('aigate_idt') || (_lu ? localStorage.getItem('aigate_idt_' + _lu) : '') || '');
      if (!t) return null;
      var p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (m) { try { history.replaceState(null, '', location.pathname + location.search.replace(/[?&]idt=[^&]*/, '')); } catch (e) {} }
      if (p.aud !== CFG.projectId || !p.exp || p.exp * 1000 < Date.now() + 30000) { sessionStorage.removeItem('aigate_idt'); return null; }
      sessionStorage.setItem('aigate_idt', t);
      /* التوكن محفوظ باسم صاحبه: aigate_idt_<uid> — مش مفتاح مشترك للجهاز */
      try { var _u0 = p.user_id || p.sub || ''; if (_u0) { localStorage.setItem('aigate_idt_' + _u0, t); localStorage.setItem('aigate_idt_uid', _u0); } localStorage.removeItem('aigate_idt'); } catch (e) {}
      return { t: t, uid: p.user_id || p.sub, role: (typeof p.role === 'string' ? p.role : '') };
    } catch (e) { return null; }
  }
  function fsGet(path, t) {
    return fetch(FS + path, { headers: { Authorization: 'Bearer ' + t } }).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('fs ' + r.status);
      return r.json();
    });
  }
  function tokenAuth(tk) {
    return Promise.all([fsGet('users/' + tk.uid, tk.t), fsGet('dsaiCourseProgress/' + tk.uid, tk.t)]).then(function (rs) {
      var f = rs[0] && rs[0].fields;
      G.uid = tk.uid; G.idt = tk.t;
      try { localStorage.removeItem('aigate_idt'); } catch (e) {}
      var role = tk.role || (f && f.role && f.role.stringValue) || _cget(_ckRole(tk.uid)) || 'student';
      applyRole(tk.uid, role);
      var L = rs[1] && rs[1].fields && rs[1].fields.lessons && rs[1].fields.lessons.mapValue && rs[1].fields.lessons.mapValue.fields || {};
      var _doneSlugs = [];
      Object.keys(L).forEach(function (k) {
        var d = L[k].mapValue && L[k].mapValue.fields && L[k].mapValue.fields.done;
        if (d && d.booleanValue) _doneSlugs.push(k);
      });
      applyDone(tk.uid, _doneSlugs);
    });
  }
  function restMarkDone(slug, at) {
    var q = 'updateMask.fieldPaths=' + encodeURIComponent('lessons.`' + slug + '`.done') + '&updateMask.fieldPaths=' + encodeURIComponent('lessons.`' + slug + '`.at');
    var one = { mapValue: { fields: { done: { booleanValue: true }, at: { stringValue: at } } } };
    var fields = { lessons: { mapValue: { fields: {} } } }; fields.lessons.mapValue.fields[slug] = one;
    return fetch(FS + 'dsaiCourseProgress/' + G.uid + '?' + q, { method: 'PATCH', headers: { Authorization: 'Bearer ' + G.idt, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fields }) });
  }

  var TK = readToken();
  if (TK && TK.uid) { hydrate(TK.uid); if (TK.role) applyRole(TK.uid, TK.role); }

  function sdkReady() { return loadFirebase().then(function () {
    firebase.initializeApp(CFG);
    return new Promise(function (resolve) {
      var settled = false;
      var to = setTimeout(function () { if (!settled) { settled = true; resolve(); } }, 6000);
      firebase.auth().onAuthStateChanged(function (u) {
        if (settled) return;
        if (!u) { settled = true; clearTimeout(to); resolve(); return; }
        G.uid = u.uid;
        try { localStorage.removeItem('aigate_idt'); } catch (e) {}
        hydrate(u.uid); /* الكاش يفتح الدرس فورًا؛ فايربيز تحديث بعده */
        var db = firebase.firestore();
        Promise.all([
          db.collection('users').doc(u.uid).get().catch(function () { return null; }),
          db.collection('dsaiCourseProgress').doc(u.uid).get().catch(function () { return null; })
        ]).then(function (rs) {
          hydrate(u.uid);
          var _fRole = rs[0] && rs[0].exists ? (rs[0].data().role || '') : '';
          var role = _fRole || _cget(_ckRole(u.uid)) || 'student';
          applyRole(u.uid, role);
          var lessons = rs[1] && rs[1].exists ? (rs[1].data().lessons || {}) : {};
          applyDone(u.uid, Object.keys(lessons).filter(function (k) { return lessons[k] && lessons[k].done; }));
          settled = true; clearTimeout(to); resolve();
        });
      });
    });
  }).catch(function () {
    /* الشبكة أو الـCDN اتمنعوا: منمسحش دور معروف من الكاش.
       لو مفيش كاش خالص، وضع آمن زي الأول: طالب جديد، قراءة فقط. */
    if (!G.uid || !_cget(_ckRole(G.uid))) { G.role = 'student'; G.openAll = false; G.readOnly = true; }
  }); }
  G.ready = (TK ? tokenAuth(TK) : Promise.reject()).catch(function () { return sdkReady(); });


  /* ===== XP المعامل: ai_lab_N في localStorage + رسائل ai-lab-xp ===== */
  G.labs = {};
  G.scanLabs = function () {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i), m = /^ai_lab_([\w-]+)$/.exec(k || '');
        if (m && !G.labs[m[1]]) G.labs[m[1]] = { xp: +localStorage.getItem(k) || 0 };
      }
    } catch (e) {}
  };
  function restMarkLab(lab, xp, at) {
    if (!G.idt) return Promise.resolve(false);
    var q = 'updateMask.fieldPaths=' + encodeURIComponent('labs.`' + lab + '`.xp') + '&updateMask.fieldPaths=' + encodeURIComponent('labs.`' + lab + '`.at');
    var one = { mapValue: { fields: { xp: { integerValue: String(xp) }, at: { stringValue: at } } } };
    var fields = { labs: { mapValue: { fields: {} } } }; fields.labs.mapValue.fields[lab] = one;
    return fetch(FS + 'dsaiCourseProgress/' + G.uid + '?' + q, { method: 'PATCH', headers: { Authorization: 'Bearer ' + G.idt, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fields }) }).then(function(){return true;},function(){return true;});
  }
  G.markLab = function (lab, xp) {
    if (G.labs[lab]) return;
    var at = new Date().toISOString();
    G.labs[lab] = { xp: xp, at: at };
    if (G.readOnly || !G.uid) return;
    if (G.idt) { restMarkLab(lab, xp, at); return; }
    if (window.firebase && firebase.firestore) {
      var upd = {};
      upd['labs.' + lab + '.xp'] = xp;
      upd['labs.' + lab + '.at'] = at;
      firebase.firestore().collection('dsaiCourseProgress').doc(G.uid).set(upd, { merge: true }).catch(function () {});
    }
  };
  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (d && d.type === 'ai-lab-xp' && d.lab != null) G.markLab(String(d.lab), +d.xp || 0);
  });
  /* ===== صفحة الدرس: حجب + تتبّع الإتمام ===== */
  G.guardLesson = function (slug, hubUrl) {
    G.scanLabs();
    var orderP = fetch(hubUrl + 'course.json').then(function (r) { return r.json(); }).then(function (C) {
      var flat = [];
      C.levels.forEach(function (L) {
        if (!L.units) return;
        L.units.forEach(function (u) { u.lessons.forEach(function (l) { if (l.ready) flat.push(l.slug); }); });
      });
      G.setOrder(flat);
    }).catch(function () {});
    var veil = document.createElement('div');
    veil.id = 'vibegate-veil';
    veil.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0b1220;color:#fff;display:flex;align-items:center;justify-content:center;font-family:inherit;font-size:15px;direction:rtl;text-align:center;padding:20px';
    veil.textContent = 'بنجهّز صلاحياتك…';
    (document.body || document.documentElement).appendChild(veil);

    var _safetyTo = setTimeout(function () {
      if (window.__gateSettled) return;
      try { var _sb = document.createElement('div'); _sb.style.cssText = 'max-width:360px'; veil.innerHTML = ''; veil.appendChild(_sb); _sb.innerHTML = '<div style="font-size:44px;margin-bottom:12px">⏳</div>' +
        '<div style="font-weight:800;font-size:18px;margin-bottom:10px">مقدرناش نتأكد من حسابك</div>' +
        '<div style="opacity:.82;line-height:1.8;margin-bottom:18px">النت كان بطيء. الدرس مقفول لحد ما نتأكد من حسابك — دوس «حاول تاني».</div>' +
        '<button onclick="location.reload()" style="background:#2dd4bf;color:#06211e;border:0;padding:12px 24px;border-radius:12px;font-weight:800;font-size:15px;cursor:pointer">حاول تاني</button>'; } catch (e) {}
      if (window.stop) { try { window.stop(); } catch (e) { } }
    }, 12000);
    Promise.all([G.ready, orderP]).then(function () {
      window.__gateSettled = true; clearTimeout(_safetyTo);
      if (G.isUnlocked(slug)) { veil.remove(); watchCompletion(slug); return; }
      veil.innerHTML = '';
      var box = document.createElement('div');
      box.style.cssText = 'max-width:340px';
      box.innerHTML = '<div style="font-size:44px;margin-bottom:12px">🔒</div>' +
        '<div style="font-weight:800;font-size:18px;margin-bottom:8px">الدرس ده لسه مقفول</div>' +
        '<div style="opacity:.8;line-height:1.7;margin-bottom:18px">خلّص الدرس اللي قبله الأول (شاهده للآخر وحلّ تمارينه) وهيتفتح ده لوحده.</div>';
      var a = document.createElement('a');
      a.href = hubUrl; a.textContent = 'ارجع لصفحة الكورس';
      a.style.cssText = 'display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:10px 22px;border-radius:12px;font-weight:700';
      box.appendChild(a);
      veil.appendChild(box);
      if (window.stop) try { window.stop(); } catch (e) {}
    });

    function watchCompletion(s) {
      if (G.readOnly) return; /* الأدوار المفتوحة لا تسجّل تقدّمًا */
      var iv = setInterval(function () {
        var L = window.__lesson;
        if (!L || !L.total) return;
        var played = L.t >= L.total - 0.05;
        var dots = document.querySelectorAll('.dot');
        var exOk = true;
        for (var i = 0; i < dots.length; i++) {
          if (dots[i].className.indexOf('done') < 0) { exOk = false; break; }
        }
        if (played && exOk) {
          clearInterval(iv);
          G.markDone(s).then(function () { toast('✓ الدرس خلص! اتفتح اللي بعده'); });
        }
      }, 1500);
      setTimeout(function () { clearInterval(iv); }, 3 * 60 * 60 * 1000);
    }
  };


  /* ===== صفحة الامتحان: امتحان المستوى N يتفتح بعد إتمام آخر درس جاهز في المستوى N ===== */
  G.guardExam = function (levelId, hubUrl) {
    G.scanLabs();
    var lastSlug = null;
    var orderP = fetch(hubUrl + 'course.json').then(function (r) { return r.json(); }).then(function (C) {
      var flat = [];
      C.levels.forEach(function (L) {
        if (!L.units) return;
        L.units.forEach(function (u) { u.lessons.forEach(function (l) { if (l.ready) { flat.push(l.slug); if (L.id === levelId) lastSlug = l.slug; } }); });
      });
      G.setOrder(flat);
    }).catch(function () {});
    var veil = document.createElement('div');
    veil.id = 'vibegate-veil';
    veil.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0b1220;color:#fff;display:flex;align-items:center;justify-content:center;font-family:inherit;font-size:15px;direction:rtl;text-align:center;padding:20px';
    veil.textContent = 'بنجهّز صلاحياتك…';
    (document.body || document.documentElement).appendChild(veil);
    Promise.all([G.ready, orderP]).then(function () {
      if (G.openAll || (lastSlug && G.isDone(lastSlug))) { veil.remove(); return; }
      veil.innerHTML = '';
      var box = document.createElement('div');
      box.style.cssText = 'max-width:340px';
      box.innerHTML = '<div style="font-size:44px;margin-bottom:12px">🔒</div>' +
        '<div style="font-weight:800;font-size:18px;margin-bottom:8px">امتحان المستوى ' + levelId + ' لسه مقفول</div>' +
        '<div style="opacity:.8;line-height:1.7;margin-bottom:18px">خلّص كل دروس المستوى ده وهيتفتح الامتحان لوحده.</div>';
      var a = document.createElement('a');
      a.href = hubUrl; a.textContent = 'ارجع لصفحة الكورس';
      a.style.cssText = 'display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:10px 22px;border-radius:12px;font-weight:700';
      box.appendChild(a);
      veil.appendChild(box);
      if (window.stop) try { window.stop(); } catch (e) {}
    });
  };

  function toast(msg) {
    var t = document.createElement('div');
    t.style.cssText = 'position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:#16a34a;color:#fff;padding:12px 22px;border-radius:14px;font-weight:800;z-index:99999;direction:rtl;box-shadow:0 8px 30px rgba(0,0,0,.35)';
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 4200);
  }
  G.toast = toast;
})();

window.DsGate = window.PyGate;

// SmarTech — إثبات تنزيل الكورس كامل أوفلاين (Playwright / GitHub Actions)
//
// السيناريو بالترتيب (كل مرحلة بتتسجل في report.json):
//   أ) أول زيارة: متصفح جديد تمامًا (كاش وSW فاضيين) يفتح درس مباشرة — من غير صفحة كورس ومن غير reload.
//      المطلوب: التنزيل يبدأ لوحده خلال FIRST_START_SECONDS.
//   ب) التنزيل يكمل لحد done (أو MAX_MINUTES).
//   ج) قياس فعلي من Cache API: عدد الملفات والحجم بالبايت لكل كاش.
//   د) قطع الشبكة (context.setOffline(true)):
//      - إعادة فتح الدرس: المحتوى يظهر، ومش شاشة «مفيش إنترنت».
//      - تشغيل ملف صوت فعلي من الكورس: الصوت بيتقدم (currentTime > 0) من غير نت.
//      - فتح صفحة امتحان: الأسئلة بتظهر (الامتحانات صفحة HTML مستقلة وفيها أسئلتها جواها).
//   هـ) ٣ سكرين شوت + report.json، والـjob بيفشل لو أي شرط من الشروط مش متحقق.
//
// التشغيل: node course-offline-e2e.mjs   (أو من الـworkflow بـworkflow_dispatch)
// المتغيرات (env): BASE_URL, COURSE_KEY, LESSON_PATH, LESSON_JSON, EXAM_PATH, MAX_MINUTES, FIRST_START_SECONDS, OUT_DIR

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const BASE_URL = process.env.BASE_URL || 'https://smartech-academy-test.pages.dev';
const COURSE_KEY = process.env.COURSE_KEY || 'python';
// لازم يكون درس مفتوح للطالب (أول درس في الكورس). الدروس المقفولة بتظهر شاشة قفل مش المحتوى.
const LESSON_PATH = process.env.LESSON_PATH || '/labs/lesson-python-why/';
const LESSON_JSON = process.env.LESSON_JSON || (LESSON_PATH.replace(/\/$/, '') + '/lesson.json');
const EXAM_PATH = process.env.EXAM_PATH || '/labs/lesson-python-exam-l1/';
const MAX_MINUTES = Number(process.env.MAX_MINUTES || 20);
const FIRST_START_SECONDS = Number(process.env.FIRST_START_SECONDS || 90);
const OUT_DIR = process.env.OUT_DIR || 'artifacts';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function swStatus(page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || !reg.active) return { error: 'no-active-sw' };
    return await new Promise((res) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => res(e.data);
      reg.active.postMessage({ type: 'smx-course-status' }, [ch.port2]);
      setTimeout(() => res({ error: 'status-timeout' }), 8000);
    });
  });
}

async function cacheReport(page) {
  return page.evaluate(async () => {
    const out = { caches: {}, files: 0, bytes: 0 };
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      const reqs = await cache.keys();
      let bytes = 0;
      for (const req of reqs) {
        try {
          const res = await cache.match(req);
          if (res) bytes += (await res.clone().blob()).size;
        } catch (_) {}
      }
      out.caches[name] = { files: reqs.length, bytes };
      out.files += reqs.length;
      out.bytes += bytes;
    }
    out.bytesMB = Math.round(out.bytes / 1048576);
    return out;
  });
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  // متصفح جديد = جهاز جديد: مفيش كاش، مفيش Service Worker، مفيش localStorage.
  const context = await browser.newContext({ viewport: { width: 900, height: 1300 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  const report = { base_url: BASE_URL, course: COURSE_KEY, steps: [] };
  const step = (name, data) => {
    report.steps.push({ step: name, at: new Date().toISOString(), ...data });
    console.log(name, JSON.stringify(data));
  };

  try {
    // ---------- أ) أول زيارة: درس مباشرة على جهاز جديد ----------
    const t0 = Date.now();
    await page.goto(BASE_URL + LESSON_PATH, { waitUntil: 'load', timeout: 60000 });
    step('first-visit-open-lesson', { url: page.url() });

    let started = false;
    let firstStatus = null;
    while ((Date.now() - t0) / 1000 < FIRST_START_SECONDS) {
      await sleep(5000);
      const st = await swStatus(page);
      const c = st.courses ? st.courses[COURSE_KEY] : null;
      if (c && (c.lessons > 0 || (c.audioTotal || 0) > 0)) {
        started = true;
        firstStatus = c;
        break;
      }
    }
    step('first-visit-download-started', {
      started,
      seconds: Math.round((Date.now() - t0) / 1000),
      status: firstStatus,
      controller: await page.evaluate(() => !!navigator.serviceWorker.controller),
    });
    await page.screenshot({ path: path.join(OUT_DIR, '01-first-visit-lesson.png'), fullPage: true });

    // ---------- ب) التنزيل يكمل ----------
    const deadline = Date.now() + MAX_MINUTES * 60000;
    let last = firstStatus;
    let done = false;
    while (Date.now() < deadline) {
      await sleep(10000);
      const st = await swStatus(page);
      const c = st.courses ? st.courses[COURSE_KEY] : null;
      if (c) {
        last = c;
        console.log('progress', JSON.stringify(c));
        if (c.done) { done = true; break; }
        if (c.waiting === 'wifi' && c.lessons === 0) { step('waiting-for-wifi', { course: c }); break; }
      }
    }
    step('download-finished', { done, course: last });

    // ---------- ج) قياس من Cache API ----------
    const measured = await cacheReport(page);
    step('cache-measured', measured);

    // ---------- د) قطع الشبكة ----------
    await context.setOffline(true);
    step('offline-on', {});

    // د1) إعادة فتح الدرس
    let lessonOk = false;
    let jsonBytes = 0;
    try {
      await page.goto(BASE_URL + LESSON_PATH, { waitUntil: 'load', timeout: 60000 });
      await sleep(2500);
      const dom = await page.evaluate(async (jsonUrl) => {
        const text = (document.body.innerText || '').trim();
        const flutterEl = !!document.querySelector('flt-glass-pane, flutter-view, flt-scene-host, canvas');
        let jsonLen = 0;
        let jsonOk = false;
        try {
          const r = await fetch(jsonUrl, { cache: 'default' });
          const t = await r.text();
          jsonLen = t.length;
          jsonOk = r.status === 200 && t.trim().startsWith('{');
        } catch (_) {}
        return { text, flutterEl, jsonLen, jsonOk, title: document.title };
      }, LESSON_JSON);
      jsonBytes = dom.jsonLen;
      const isOfflineScreen = /مفيش إنترنت/.test(dom.text) || /مفيش إنترنت/.test(dom.title);
      lessonOk = !isOfflineScreen && (dom.text.length > 300 || (dom.flutterEl && dom.jsonOk) || jsonBytes > 500);
      step('offline-lesson', {
        ok: lessonOk,
        chars: dom.text.length,
        title: dom.title,
        isOfflineScreen,
        flutter_canvas: dom.flutterEl,
        lesson_json_bytes: jsonBytes,
        lesson_json_ok: dom.jsonOk,
        sample: dom.text.slice(0, 160),
      });
    } catch (e) {
      step('offline-lesson', { ok: false, error: String(e).slice(0, 200) });
    }
    await page.screenshot({ path: path.join(OUT_DIR, '02-offline-lesson.png'), fullPage: true });

    // د2) تشغيل صوت فعلي من الكاش
    let audioResult = { ok: false };
    try {
      audioResult = await page.evaluate(async (jsonUrl) => {
        // أول ملف صوت في الدرس من lesson.json المتخزن
        let segId = null;
        try {
          const r = await fetch(jsonUrl, { cache: 'default' });
          const j = await r.json();
          const segs = j.segments || [];
          const first = segs.find((s) => s && s.id);
          if (first) segId = first.id;
        } catch (_) {}
        if (!segId) return { ok: false, error: 'no-segments-in-cached-lesson-json' };
        const src = jsonUrl.replace(/lesson\.json$/, '') + 'audio/' + segId + '.mp3';
        const a = new Audio();
        a.preload = 'auto';
        a.src = src;
        const played = await new Promise((res) => {
          let settled = false;
          const done = (v) => { if (!settled) { settled = true; res(v); } };
          a.addEventListener('error', () => done({ ok: false, error: 'audio-error', code: a.error && a.error.code }));
          a.addEventListener('timeupdate', () => { if (a.currentTime > 0.2) done({ ok: true, currentTime: a.currentTime }); });
          setTimeout(() => done({ ok: false, error: 'timeout', currentTime: a.currentTime }), 15000);
          a.play().catch((e) => done({ ok: false, error: 'play-rejected: ' + e.message }));
        });
        try { a.pause(); } catch (_) {}
        return Object.assign({ src, duration: a.duration || null }, played);
      }, LESSON_JSON);
    } catch (e) {
      audioResult = { ok: false, error: String(e).slice(0, 200) };
    }
    step('offline-audio-play', audioResult);

    // د3) صفحة امتحان أوفلاين
    let examOk = false;
    let examInfo = {};
    try {
      await page.goto(BASE_URL + EXAM_PATH, { waitUntil: 'load', timeout: 60000 });
      await sleep(2500);
      examInfo = await page.evaluate(() => {
        const text = (document.body.innerText || '').trim();
        const tasks = document.querySelectorAll('#tasks .t').length;
        const isOfflineScreen = /مفيش إنترنت/.test(text) || /مفيش إنترنت/.test(document.title);
        return { tasks, isOfflineScreen, chars: text.length, sample: text.slice(0, 160), title: document.title };
      });
      examOk = !examInfo.isOfflineScreen && examInfo.tasks > 0;
    } catch (e) {
      examInfo = { error: String(e).slice(0, 200) };
    }
    step('offline-exam', Object.assign({ ok: examOk }, examInfo));
    await page.screenshot({ path: path.join(OUT_DIR, '03-offline-exam.png'), fullPage: true });

    report.result = {
      course: COURSE_KEY,
      first_visit_started: started,
      download_done: done,
      cache_files: measured.files,
      cache_mb: measured.bytesMB,
      per_cache: measured.caches,
      offline_lesson_ok: lessonOk,
      offline_audio_ok: !!audioResult.ok,
      offline_audio_detail: audioResult,
      offline_exam_ok: examOk,
      offline_exam_detail: examInfo,
      console_errors: consoleErrors.slice(0, 10),
    };
    report.pass = started && done && lessonOk && !!audioResult.ok && examOk;
  } catch (e) {
    report.error = String(e).slice(0, 500);
    report.pass = false;
  } finally {
    await fs.writeFile(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
    console.log('\n==== RESULT ====');
    console.log(JSON.stringify(report.result || { error: report.error }, null, 2));
    console.log('PASS =', report.pass);
    await browser.close();
  }
  process.exit(report.pass ? 0 : 1);
}

main();

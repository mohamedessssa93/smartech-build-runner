// SmarTech — إثبات تنزيل الكورس كامل أوفلاين (Playwright / GitHub Actions)
//
// بيعمل إيه بالترتيب:
//   ١. يفتح صفحة الكورس، يستنى الـService Worker يتفعّل، ويعمل reload (عشان الصفحة تبقى متحكَّم فيها).
//   ٢. يستنى لحد ما محرك الكاش يخلّص تنزيل الكورس كله (بيقرا حالته من الرسائل بتاعة الـSW).
//   ٣. يقرا من Cache API: عدد الملفات + الحجم الحقيقي بالبايت لكل كاش.
//   ٤. يقفل الشبكة (context.setOffline(true)) ويعمل reload لدرس من الكورس.
//   ٥. يتأكد إن الدرس ظهر من الكاش (مش شاشة «مفيش إنترنت») وياخد سكرين شوت قبل وبعد.
//
// التشغيل: node course-offline-e2e.mjs   (أو من الـworkflow بـworkflow_dispatch)
// المتغيرات (env): BASE_URL, COURSE_KEY, COURSE_PAGE, LESSON_PATH, LESSON_JSON, MAX_MINUTES, OUT_DIR

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const BASE_URL = process.env.BASE_URL || 'https://smartech-academy-test.pages.dev';
const COURSE_KEY = process.env.COURSE_KEY || 'python';
const COURSE_PAGE = process.env.COURSE_PAGE || '/labs/python-course/';
// لازم يكون درس مفتوح للطالب (أول درس في الكورس). الدروس المقفولة بتظهر شاشة قفل مش المحتوى.
const LESSON_PATH = process.env.LESSON_PATH || '/labs/lesson-python-why/';
const LESSON_JSON = process.env.LESSON_JSON || (LESSON_PATH.replace(/\/$/, '') + '/lesson.json');
const MAX_MINUTES = Number(process.env.MAX_MINUTES || 20);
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
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 900, height: 1300 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  const report = { base_url: BASE_URL, course: COURSE_KEY, steps: [] };
  const step = (name, data) => { report.steps.push({ step: name, at: new Date().toISOString(), ...data }); console.log(name, JSON.stringify(data)); };

  try {
    // ١) أول فتح + تفعيل المحرك
    await page.goto(BASE_URL + COURSE_PAGE, { waitUntil: 'load', timeout: 60000 });
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true)).catch(() => false);
    step('open-course', { url: page.url() });

    // reload عشان الصفحة تبقى متحكَّم فيها بالـSW
    await page.goto(BASE_URL + COURSE_PAGE, { waitUntil: 'load', timeout: 60000 });
    const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
    step('sw-controls-page', { controlled });
    await page.screenshot({ path: path.join(OUT_DIR, '01-course-page.png'), fullPage: true });

    // ٢) استنى التنزيل يخلص
    const before = await swStatus(page);
    step('status-at-start', { course: before.courses ? before.courses[COURSE_KEY] : before });

    const deadline = Date.now() + MAX_MINUTES * 60000;
    let last = null;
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

    // ٣) قياس فعلي من Cache API
    const measured = await cacheReport(page);
    step('cache-measured', measured);
    await page.screenshot({ path: path.join(OUT_DIR, '02-after-download.png'), fullPage: true });

    // ٤) قفل الشبكة وفتح درس
    await context.setOffline(true);
    step('offline-on', {});
    let offlineOk = false;
    let lessonText = '';
    let jsonBytes = 0;
    let flutter = false;
    try {
      await page.goto(BASE_URL + LESSON_PATH, { waitUntil: 'load', timeout: 60000 });
      await sleep(2500);
      // الموقع Flutter web: النص ممكن ميبانش في DOM، فبناخد أكتر من دليل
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
      lessonText = dom.text;
      jsonBytes = dom.jsonLen;
      flutter = dom.flutterEl;
      const isOfflineScreen = /مفيش إنترنت/.test(lessonText) || /مفيش إنترنت/.test(dom.title);
      offlineOk = !isOfflineScreen && (lessonText.length > 300 || (dom.flutterEl && dom.jsonOk) || jsonBytes > 500);
      step('lesson-offline', {
        opened: true,
        chars: lessonText.length,
        title: dom.title,
        isOfflineScreen,
        flutter_canvas: dom.flutterEl,
        lesson_json_bytes: jsonBytes,
        lesson_json_ok: dom.jsonOk,
        sample: lessonText.slice(0, 160),
      });
    } catch (e) {
      step('lesson-offline', { opened: false, error: String(e).slice(0, 200) });
    }
    await page.screenshot({ path: path.join(OUT_DIR, '03-lesson-offline.png'), fullPage: true });

    report.result = {
      course: COURSE_KEY,
      download_done: done,
      cache_files: measured.files,
      cache_mb: measured.bytesMB,
      per_cache: measured.caches,
      offline_lesson_opened: offlineOk,
      offline_lesson_json_bytes: jsonBytes,
      offline_flutter_canvas: flutter,
      console_errors: consoleErrors.slice(0, 10),
    };
    report.pass = done && offlineOk;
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

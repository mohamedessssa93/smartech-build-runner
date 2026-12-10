import { chromium } from 'playwright';
import fs from 'fs';
const base = process.argv[2] || 'https://smartech-academy-test.pages.dev';
fs.mkdirSync('shots', { recursive: true });
const out = { base, steps: [], ok: false };
function log(step, data) { out.steps.push({ step, at: new Date().toISOString(), ...data }); console.log(JSON.stringify({ step, ...data })); }
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
const page = await ctx.newPage();
const cacheState = async () => page.evaluate(async () => {
  const keys = await caches.keys(); const counts = {};
  for (const k of keys) { const c = await caches.open(k); counts[k] = (await c.keys()).length; }
  let state = null;
  try { const m = await caches.open('smx-meta-v1'); const r = await m.match('/__smx_course/python'); if (r) state = await r.json(); } catch (e) {}
  return { counts, state };
});
try {
  await page.goto(`${base}/labs/python-course/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);
  const first = await cacheState();
  log('opened-course', { counts: first.counts, lessons: first.state?.lessons ?? null, total: first.state?.total ?? null });
  await page.screenshot({ path: 'shots/1-course.png' });
  let last = first; const deadline = Date.now() + 9 * 60 * 1000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(15000); last = await cacheState();
    log('progress', { lessons: last.state?.lessons ?? null, total: last.state?.total ?? null, done: !!last.state?.done, counts: last.counts });
    if (last.state?.done) break;
  }
  await ctx.setOffline(true);
  log('offline-on', { lessons: last.state?.lessons ?? null, total: last.state?.total ?? null });
  const r1 = await page.goto(`${base}/labs/lesson-python-why/`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
  await page.waitForTimeout(6000);
  const t1 = (await page.evaluate(() => document.body.innerText || '')).trim();
  const hasAudio = await page.evaluate(() => !!document.querySelector('audio, .audio-player, [class*=audio]'));
  log('offline-lesson', { status: r1 ? r1.status() : 'offline-nav', chars: t1.length, sample: t1.slice(0, 120), hasAudioElement: hasAudio });
  await page.screenshot({ path: 'shots/2-offline-lesson.png' });
  const r2 = await page.goto(`${base}/labs/lesson-python-print/`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
  await page.waitForTimeout(5000);
  const t2 = (await page.evaluate(() => document.body.innerText || '')).trim();
  log('offline-lesson-2', { status: r2 ? r2.status() : 'offline-nav', chars: t2.length, sample: t2.slice(0, 120) });
  await page.screenshot({ path: 'shots/3-offline-lesson2.png' });
  out.ok = t1.length > 200 && t2.length > 200;
  log('result', { ok: out.ok });
} catch (e) { log('error', { message: String(e) }); try { await page.screenshot({ path: 'shots/error.png' }); } catch (_) {} }
finally { fs.writeFileSync('shots/report.json', JSON.stringify(out, null, 2)); await browser.close(); process.exit(out.ok ? 0 : 1); }

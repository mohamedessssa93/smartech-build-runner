import { chromium } from 'playwright';
import fs from 'fs';
const base = 'http://127.0.0.1:8099';
const live = 'https://smartech-academy-2.pages.dev';
const courses = JSON.parse(fs.readFileSync('/tmp/p2_pages.json', 'utf8'));
fs.mkdirSync('shots', { recursive: true });
const out = { app: {}, packs: {}, pages: [] };
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
const blocked = {};
await ctx.route('**/*', (route) => {
  const u = new URL(route.request().url());
  if (u.hostname === '127.0.0.1') return route.continue();
  blocked[u.hostname] = (blocked[u.hostname] || 0) + 1;
  return route.abort();
});
const page = await ctx.newPage();
const errs = [], fallbacks = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => errs.push('pageerror ' + String(e).slice(0, 200)));
page.on('response', async (r) => {
  const u = r.url(); const ct = r.headers()['content-type'] || '';
  if (u.startsWith(base) && /\.(js|json|png|jpg|wasm|mp3|css|woff2?|ttf)(\?|$)/.test(u) && ct.includes('text/html')) fallbacks.push(u.replace(base, ''));
});
await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(9000);
out.app.flutter = await page.evaluate(() => !!document.querySelector('flt-glass-pane'));
out.app.sw = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
out.app.version = await page.evaluate(async () => (await (await fetch('/version.json')).json()));
await page.screenshot({ path: 'shots/app-home.png' });
for (let k = 0; k < 2; k++) { await page.mouse.click(32, 14); await page.waitForTimeout(1500); }
await page.waitForTimeout(3000);
await page.screenshot({ path: 'shots/app-after-skip.png' });
out.app.consoleErrors = errs.slice(0, 15);
out.app.htmlFallbackForAssets = [...new Set(fallbacks)].slice(0, 40);
// packs absent: what the app's asset loader would see
out.packs = await page.evaluate(async () => {
  const res = {};
  for (const p of ['assets/assets/tahdir_questions/lessons/Christian_Education_Prep1_T1__map.json', 'assets/assets/tahdir_sources/lessons/Christian_Education_Prep1_T1__map.json', 'assets/assets/tahdir_questions/Christian_Education_Prep1_T1.json', 'assets/assets/tahdir_questions/index.json', 'assets/assets/book_instructions.json']) {
    const r = await fetch('/' + p); const t = await r.text();
    let parsed = true; try { JSON.parse(t); } catch (e) { parsed = false; }
    res[p] = { status: r.status, type: r.headers.get('content-type'), bytes: t.length, parsesAsJson: parsed };
  }
  return res;
});
for (const c of courses) {
  const rec = { path: c };
  const cerrs = [];
  const p2 = await ctx.newPage();
  p2.on('pageerror', (e) => cerrs.push(String(e).slice(0, 150)));
  try {
    const r = await p2.goto(base + c, { waitUntil: 'load', timeout: 45000 });
    await p2.waitForTimeout(2500);
    rec.status = r.status();
    rec.title = await p2.title();
    rec.chars = (await p2.evaluate(() => document.body.innerText || '')).length;
    const local = await (await fetch(base + c)).text();
    const liveBody = await (await fetch(live + c)).text();
    rec.identicalToLiveP2 = local === liveBody;
    rec.pageErrors = cerrs.slice(0, 3);
    if (rec.pageErrors.length === 0 && c.endsWith('/')) await p2.screenshot({ path: 'shots/' + c.replace(/[^a-z0-9]/gi, '_') + '.png' });
  } catch (e) { rec.error = String(e).slice(0, 200); }
  await p2.close();
  out.pages.push(rec);
}
out.examBank = await page.evaluate(async () => {
  const r = await fetch('/assets/assets/exam_bank/index.json');
  const t = await r.text(); let idx = null; try { idx = JSON.parse(t); } catch (e) {}
  const books = idx && idx.books ? Object.keys(idx.books) : [];
  const sample = [];
  for (const b of books) {
    const L = idx.books[b].lessons || {};
    const codes = Object.keys(L);
    for (const c of codes.slice(0, 1)) {
      const rr = await fetch('/assets/assets/exam_bank/' + L[c].file);
      const tt = await rr.text(); let ok = false, qs = 0;
      try { const j = JSON.parse(tt); ok = true; qs = Array.isArray(j.questions) ? j.questions.length : (Array.isArray(j) ? j.length : 0); } catch (e) {}
      sample.push({ book: b, lesson: c, status: rr.status, bytes: tt.length, parses: ok, questions: qs, declared: L[c].count });
    }
  }
  return { indexStatus: r.status, books: books.length, perBook: books.map(b => [b, Object.keys(idx.books[b].lessons || {}).length, idx.books[b].totalQuestions]), sample };
});
out.blockedExternalHosts = blocked;
fs.writeFileSync('shots/probe.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify({ flutter: out.app.flutter, sw: out.app.sw, packs: out.packs, blocked, pages: out.pages.map(p => [p.path, p.status, p.identicalToLiveP2, p.chars, p.error || (p.pageErrors || []).length]) }, null, 1));
await browser.close();

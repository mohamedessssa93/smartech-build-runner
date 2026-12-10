import { chromium } from 'playwright';
import fs from 'fs';
const base = process.argv[2];
const paths = (process.argv[3] || '').split(',').filter(Boolean);
fs.mkdirSync('shots', { recursive: true });
const out = { base, pages: [] };
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
const page = await ctx.newPage();
// لازم نفتح صفحة الكورس الأول عشان شاشة الترحيب بتظهر مرة واحدة وبتحجب الدرس
await page.goto(base + '/labs/python-course/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(6000);
let i = 0;
for (const p of paths) {
  i++;
  const rec = { path: p };
  try {
    const r = await page.goto(base + p, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    for (let k = 0; k < 3; k++) {
      await page.mouse.click(28, 18);
      await page.waitForTimeout(1500);
      await page.mouse.click(215, 890);
      await page.waitForTimeout(2500);
    }
    await page.waitForTimeout(6000);
    rec.status = r ? r.status() : null;
    rec.url = page.url();
    rec.text = (await page.evaluate(() => document.body.innerText || '')).slice(0, 400);
    rec.chars = rec.text.length;
    rec.audio = await page.evaluate(() => {
      const a = document.querySelectorAll('audio, video, [class*=audio], [class*=player], flt-semantics[aria-label*="صوت"]');
      return { count: a.length, labels: Array.from(a).slice(0, 5).map(e => (e.getAttribute('aria-label') || e.className || e.tagName).toString().slice(0, 60)) };
    });
    rec.flutterCanvas = await page.evaluate(() => !!document.querySelector('flt-glass-pane, flt-scene-host, flutter-view'));
    await page.screenshot({ path: `shots/${i}-${p.replace(/[^a-z0-9]/gi, '_')}.png`, fullPage: false });
  } catch (e) { rec.error = String(e); }
  out.pages.push(rec);
  console.log(JSON.stringify(rec));
}
fs.writeFileSync('shots/probe.json', JSON.stringify(out, null, 2));
await browser.close();

// Checks every screen at phone, tablet and PC widths for sideways scrolling; saves screenshots.
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs';
import http from 'http'; import fs from 'fs'; import path from 'path';
const src = fs.readFileSync('ui.mjs', 'utf8');
const mockSrc = src.slice(src.indexOf('const mock = () => {'), src.indexOf('const browser ='));
const mock = eval('(' + mockSrc.replace('const mock = ', '').trim().replace(/;$/, '') + ')');
const root = path.resolve('../shared/www');
const srv = http.createServer((q, r) => { const u = decodeURIComponent(q.url.split('?')[0]); const f = path.join(root, u === '/' ? 'index.html' : u); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html' }); r.end(fs.readFileSync(f)); }).listen(8766);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let bad = 0;
for (const [w, h, name] of [[360, 760, 'phone-small'], [412, 900, 'phone'], [768, 1024, 'tablet'], [1366, 768, 'pc']]) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, bypassCSP: true, isMobile: w < 800, hasTouch: w < 800 });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.addInitScript(mock); await page.goto('http://localhost:8766/');
  await page.fill('#lockPw', 'testpass123'); await page.fill('#lockPw2', 'testpass123'); await page.click('#lockBtn'); await page.waitForTimeout(1500);
  await page.selectOption('#mode', 'paper'); await page.waitForTimeout(300);
  await page.click('#tabs [data-tab=chat]'); await page.fill('#chatIn', 'long btc 10x $10 tp 2% sl 1%'); await page.press('#chatIn', 'Enter'); await page.waitForTimeout(500);
  await page.click('.msg.bot .acts .primary'); await page.waitForTimeout(800);
  const tabs = w > 900 ? ['chat', 'scalp', 'flow', 'more'] : ['home', 'chat', 'scalp', 'flow', 'more'];
  const subs = ['rules', 'history', 'screen', 'learn', 'settings'];
  for (const t of [...tabs, ...subs]) {
    if (tabs.includes(t)) await page.click(`#tabs [data-tab=${t}]`); else { await page.click('#tabs [data-tab=more]'); await page.click(`.menu [data-go=${t}]`); }
    await page.waitForTimeout(t === 'flow' ? 700 : 250);
    const r = await page.evaluate(() => {
      const W = document.documentElement.clientWidth, over = [];
      document.querySelectorAll('body *').forEach(el => { const b = el.getBoundingClientRect(); if (b.width && b.right > W + 1 && getComputedStyle(el).position !== 'fixed' && el.offsetParent !== null) over.push((el.id || el.className || el.tagName) + ':' + Math.round(b.right)); });
      return { sw: document.documentElement.scrollWidth, W, over: over.slice(0, 5) };
    });
    if (r.sw > r.W || r.over.length) { bad++; console.log(`OVERFLOW ${name} ${t}: scrollWidth ${r.sw} > ${r.W}`, r.over); }
    if (['home', 'chat', 'scalp', 'flow', 'more', 'settings'].includes(t)) await page.screenshot({ path: `/tmp/ui-${name}-${t}.png` });
  }
  console.log(name, 'done', errs.length ? errs : '');
  await page.close();
}
console.log(bad ? `${bad} overflow problems` : 'No sideways scrolling on any screen');
await browser.close(); srv.close();

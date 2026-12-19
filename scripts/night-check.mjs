// Night check for RG HQ. Every night it's the quick one: the pages that matter most (Home, Directory, the Photo Scrubber
// with its found and clean screens, its Help, Books) in WebKit (Safari's engine, every iPhone browser) on an
// iPhone 15, plus the site-wide link, picture and offline checks: about two minutes. FULL=1 (or Run workflow with "full"
// ticked) is the whole sweep: every page in the repo, WebKit and Firefox, iPhone 15, 360 wide and laptop, and screenshots
// next to last time's. Run by .github/workflows/night-check.yml; runs the same on any computer:
//   node scripts/night-check.mjs
//   FULL=1 node scripts/night-check.mjs
//   CHECK_BASE=http://localhost:3150 PAGES=/scrub/,/directory/ node scripts/night-check.mjs
//
// What it checks, per page, per browser, per screen: the page answers; no page errors; no file on the site fails to load;
// the page isn't wider than its screen; the top bar fits; no text under 12px; no line of text sitting on another; the page really scrolls (a mouse wheel where
// there is one, the page's own scroll settings on phones); at the bottom of the page every link and button can be tapped
// (nothing like a floating bar sitting on top of it).
// Once a night: every link and picture on the site answers, every share card is there and 1200×630, removed pages stay
// gone, the Photo Scrubber's offline copy has every file, and its found and clean screens pass the same checks. And a screenshot of each page next to last night's.
// It only reads the live site. It writes into OUT_DIR: report.md, title.txt, summary.json, and the screenshots.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const BASE = (process.env.CHECK_BASE || 'https://doomswitch541-prog.github.io').replace(/\/$/, '');
const ORIGIN = new URL(BASE).origin;
const OUT = path.resolve(process.env.OUT_DIR || 'night-check-out');
const LAST = path.resolve(process.env.LAST_DIR || 'night-check-last');
const FULL = !!process.env.FULL;
// the quick nightly list: the pages that change most and matter most
const QUICK = ['/', '/directory/', '/scrub/', '/scrub/help/', '/archive/books/'];
const ENGINES = (process.env.ENGINES || (FULL ? 'webkit,firefox' : 'webkit')).split(',').map((s) => s.trim()).filter(Boolean);
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

// pages that live in another repo (rgmeteo: hands off), aren't public (365), or don't need checking (the radio stations)
const SKIP = [/^\/rgmeteo(\/|$)/, /^\/365(\/|$)/, /^\/music\/broadcast\/stations\//];
// small text that's part of a piece's picture, left on purpose
const SMALL_OK = { '/slamviz/': '.hud-top, .data-stream, .metric-bar, .map-label' };
// addresses that were taken off the site and must stay gone
const GONE = ['/deepseek-site/', '/resonance-sample/', '/assets/thumbs/castle.jpg', '/assets/thumbs/deepseek.jpg',
  '/assets/thumbs/resonance.jpg', '/assets/og/deepseek.jpg', '/scrub/fonts/cormorant-italic-600.woff2'];

const SCREENS = {
  webkit: [
    ['iPhone 15', { ...pw.devices['iPhone 15'], deviceScaleFactor: 1 }],
    ['360 wide', { ...pw.devices['iPhone 15'], viewport: { width: 360, height: 760 }, deviceScaleFactor: 1 }],
    ['laptop', { viewport: { width: 1280, height: 900 } }],
  ],
  firefox: [
    ['iPhone 15', { viewport: { width: 393, height: 852 } }],
    ['360 wide', { viewport: { width: 360, height: 760 } }],
    ['laptop', { viewport: { width: 1280, height: 900 } }],
  ],
};
const ENGINE_NAME = { webkit: 'WebKit', firefox: 'Firefox' };

fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
const problems = []; // { page, screen, what, how }
const notes = [];    // warnings: { page, screen, what, how }
const passed = {};
const bad = (page, screen, what, how) => problems.push({ page, screen, what, how });
const warn = (page, screen, what, how) => notes.push({ page, screen, what, how });

// ---------- which pages ----------
const pathOf = (href) => { try { const u = new URL(href, BASE + '/'); return u.origin === ORIGIN ? u.pathname : null; } catch { return null; } };
const isPage = (p) => p && !/\.[a-z0-9]{2,5}$/i.test(p) && !SKIP.some((re) => re.test(p));
const norm = (p) => (p.endsWith('/') ? p : p + '/');
async function pageList() {
  if (process.env.PAGES) return process.env.PAGES.split(',').map((p) => norm(p.trim()));
  if (!FULL) return QUICK;
  // every page in this repo: each index.html git knows about (other repos on the same address, like rgmeteo and
  // rg-player, aren't in here, so they're never checked)
  try {
    const files = execFileSync('git', ['ls-files', '*index.html'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean);
    const fromGit = files.map((f) => '/' + f.replace(/index\.html$/, '')).filter(isPage).map(norm);
    if (fromGit.length) return [...new Set(fromGit)].sort();
  } catch {}
  const set = new Set(['/', '/scrub/help/']);
  const nav = fs.readFileSync(path.join(REPO, 'js', 'site-nav.js'), 'utf8');
  for (const m of nav.matchAll(/\[\s*'(\/[^']*)'\s*,\s*(?:'[^']*'|"[^"]*")\s*(,\s*'[^']*')?\s*\]/g)) if (!m[2]) set.add(m[1]);
  for (const m of nav.matchAll(/href:\s*'(\/[^']*)'/g)) set.add(m[1]);
  // everything the Directory points at, so a new page is checked the night it's added there
  try {
    const html = await (await fetch(BASE + '/directory/')).text();
    for (const m of html.matchAll(/href="([^"#?]+)/g)) { const p = pathOf(m[1]); if (p) set.add(p); }
  } catch {}
  return [...set].filter(isPage).map(norm).filter((p, i, a) => a.indexOf(p) === i).sort();
}

// ---------- one page on one screen ----------
const allLinks = new Map(); // url -> set of pages that link to it
const allImages = new Map();
const shareCards = new Map();
const forwards = new Map();
async function checkPage(browser, engine, screen, opts, page) {
  const ctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' });
  const tab = await ctx.newPage();
  const where = `${screen}, ${ENGINE_NAME[engine]}`;
  const errors = [], failed = [];
  tab.on('pageerror', (e) => errors.push(String(e.message || e).split('\n')[0].slice(0, 140)));
  tab.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(ORIGIN)) failed.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  try {
    const res = await tab.goto(BASE + page, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => ({ status: () => 0, err: e }));
    if (!res || res.status() >= 400 || res.status() === 0) { bad(page, where, `The page doesn't open (${res ? res.status() || 'no answer' : 'no answer'})`, 'loaded in the browser'); return; }
    await tab.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
    await tab.waitForTimeout(1500);
    // a page that only forwards somewhere else (an old address): note where it lands; that page is checked on its own
    const landed = norm(new URL(tab.url()).pathname);
    if (landed !== page) { forwards.set(page, new URL(tab.url()).origin === ORIGIN ? landed : tab.url()); return; }

    await screenChecks(tab, page, where, opts);
    if (page === '/scrub/') await scrubberScreens(tab, page, where, opts);

    if (errors.length) bad(page, where, `Page error: ${[...new Set(errors)].slice(0, 2).join(' · ')}`, 'the browser reported it');
    if (failed.length) bad(page, where, `Files that didn't load: ${[...new Set(failed)].slice(0, 4).join(', ')}`, 'the site answered 400 or more');

    // once per page: links, pictures, share card, and the screenshots to compare with tomorrow
    if (engine === 'webkit' && screen === (FULL ? 'laptop' : 'iPhone 15')) {
      const found = await tab.evaluate(() => ({
        links: [...document.querySelectorAll('a[href]')].map((a) => a.href),
        imgs: [...document.querySelectorAll('img')].map((i) => i.currentSrc || i.src).filter(Boolean),
        og: document.querySelector('meta[property="og:image"]')?.content || '',
      }));
      for (const l of found.links) { const p = pathOf(l); if (p && !SKIP.some((re) => re.test(p))) { const u = ORIGIN + p; (allLinks.get(u) || allLinks.set(u, new Set()).get(u)).add(page); } }
      for (const s of found.imgs) { if (s.startsWith(ORIGIN)) (allImages.get(s) || allImages.set(s, new Set()).get(s)).add(page); }
      if (found.og) shareCards.set(page, found.og);
    }
    if (FULL && engine === 'webkit' && (screen === 'iPhone 15' || screen === 'laptop')) {
      await tab.evaluate(() => scrollTo(0, 0)); await tab.waitForTimeout(400);
      const slug = (page.replace(/\//g, '_').replace(/^_|_$/g, '') || 'home') + '__' + screen.replace(/\s+/g, '-');
      await tab.screenshot({ path: path.join(OUT, 'shots', slug + '.png') });
    }
  } catch (e) {
    bad(page, where, `The check itself failed: ${String(e.message || e).split('\n')[0].slice(0, 120)}`, 'night-check.mjs');
  } finally { await ctx.close(); }
}

// ---------- the checks for whatever is on screen right now ----------
async function screenChecks(tab, page, where, opts) {
  await tab.evaluate(() => scrollTo(0, 0)); await tab.waitForTimeout(300);
  const m = await tab.evaluate(({ smallOk }) => {
    const vis = (el) => { const cs = getComputedStyle(el), r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.05 && r.width > 0 && r.height > 0; };
    let small = 0, smallest = 99;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const t = w.currentNode; if (!t.textContent.trim()) continue;
      const e = t.parentElement; if (!e || e.closest('svg, script, style, noscript, [aria-hidden="true"], [hidden]')) continue;
      if (smallOk && e.closest(smallOk)) continue;
      if (!vis(e)) continue;
      const fs = parseFloat(getComputedStyle(e).fontSize); if (fs < 11.95) { small++; smallest = Math.min(smallest, fs); }
    }
    const nav = document.querySelector('.navbar');
    const html = getComputedStyle(document.documentElement).overflowY, body = getComputedStyle(document.body).overflowY;
    const tall = document.documentElement.scrollHeight > innerHeight + 80;
    const locked = tall && (html === 'hidden' || html === 'clip' || (html === 'visible' && (body === 'hidden' || body === 'clip')));
    // text over text, measured from the top of the page, leaving out anything fixed or sticky (a floating bar over a list is normal)
    const boxes = [];
    const fixedUp = (e) => { for (let x = e; x && x !== document.body; x = x.parentElement) { const p = getComputedStyle(x).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (tw.nextNode()) {
      const t = tw.currentNode; if (!t.textContent.trim()) continue;
      const e = t.parentElement; if (!e || e.closest('svg, script, style, noscript, [aria-hidden="true"], [hidden], .sr-only')) continue;
      if (!vis(e) || parseFloat(getComputedStyle(e).fontSize) > 24 || fixedUp(e)) continue;
      const r = document.createRange(); r.selectNodeContents(t);
      for (const q of r.getClientRects()) if (q.width > 2 && q.height > 2) boxes.push([e, q.left, q.top + scrollY, q.right, q.bottom + scrollY]);
    }
    const nameOf = (e) => (e.id ? '#' + e.id : '') || (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/)[0] : e.tagName.toLowerCase());
    const clash = new Set();
    for (let i = 0; i < boxes.length && clash.size < 5; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j]; if (A[0] === B[0] || A[0].contains(B[0]) || B[0].contains(A[0])) continue;
      const w = Math.min(A[3], B[3]) - Math.max(A[1], B[1]), h = Math.min(A[4], B[4]) - Math.max(A[2], B[2]);
      if (w > 4 && h > 4) clash.add(nameOf(A[0]) + ' on ' + nameOf(B[0]));
    }
    return { clash: [...clash], wide: document.documentElement.scrollWidth > innerWidth + 1, wideBy: document.documentElement.scrollWidth - innerWidth,
      navOver: nav ? nav.scrollWidth > nav.clientWidth + 1 : false, small, smallest, tall, locked, html, body };
  }, { smallOk: SMALL_OK[page] || '' });
  for (const c of m.clash) bad(page, where, `Text sits on top of other text: ${c}`, 'the two lines\' boxes overlap on screen');
  if (m.wide) bad(page, where, `The page is ${m.wideBy}px wider than the screen`, 'page width vs screen width');
  if (m.navOver) bad(page, where, 'The top bar spills over', 'top bar width vs its content');
  if (m.small) bad(page, where, `${m.small} pieces of text under 12px (smallest ${m.smallest.toFixed(1)}px)`, 'font sizes on the rendered page');
  if (m.locked) bad(page, where, "The page won't scroll", `html overflow ${m.html}, body overflow ${m.body}`);
  else if (m.tall && !opts.isMobile) {
    await tab.mouse.move((opts.viewport?.width || 800) / 2, (opts.viewport?.height || 600) / 2);
    await tab.mouse.wheel(0, 600); await tab.waitForTimeout(500);
    const y = await tab.evaluate(() => scrollY);
    if (y < 50) bad(page, where, "The page won't scroll", `600px of mouse wheel moved it ${Math.round(y)}px`);
  }

  // at the very bottom of the page: can every link and button in the lower part of the screen be tapped?
  await tab.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await tab.waitForTimeout(700);
  const covered = await tab.evaluate(() => {
    const out = [];
    const name = (e) => (e.id ? '#' + e.id : '') || (e.getAttribute('aria-label') ? `"${e.getAttribute('aria-label')}"` : '') || (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/)[0] : e.tagName.toLowerCase());
    for (const e of document.querySelectorAll('a[href], button, [role="button"], label.lit, summary')) {
      if (e.closest('[inert], [aria-hidden="true"], [hidden]') || e.disabled) continue;
      const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05 || cs.pointerEvents === 'none') continue;
      const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 4) continue;
      if (r.top < innerHeight * 0.55 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) continue;
      // a button scrolled out of view inside its own scrolling panel isn't covered, it's just scrolled away
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      let clipped = false;
      for (let x = e.parentElement; x && x !== document.body; x = x.parentElement) {
        const o = getComputedStyle(x); if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
        const b = x.getBoundingClientRect(); if (cx < b.left || cx > b.right || cy < b.top || cy > b.bottom) { clipped = true; break; }
      }
      if (clipped) continue;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || hit === e || e.contains(hit) || hit.contains(e)) continue;
      out.push(`${name(e)} under ${name(hit)}`);
    }
    return out.slice(0, 6);
  });
  for (const c of covered) bad(page, where, `Can't be tapped at the bottom of the page: ${c}`, 'a tap at the button\'s center lands on something else');

}

// the Photo Scrubber's two screens that only exist after a photo is chosen: the sample photo, then cleaned
async function scrubberScreens(tab, page, where, opts) {
  try {
    await tab.evaluate(() => scrollTo(0, 0));
    await tab.click('#sample'); await tab.waitForSelector('#results:not([hidden])', { timeout: 15000 }); await tab.waitForTimeout(800);
    await screenChecks(tab, page, where + ', found screen', opts);
    await tab.evaluate(() => scrollTo(0, 0));
    await tab.click('#go'); await tab.waitForSelector('#results[data-phase="clean"]', { timeout: 15000 }); await tab.waitForTimeout(1000);
    await screenChecks(tab, page, where + ', clean screen', opts);
  } catch (e) { bad(page, where, `The sample photo didn't go through: ${String(e.message || e).split('\n')[0].slice(0, 100)}`, 'pressed Try a sample, then Clean'); }
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } }));
}

// ---------- once-a-night checks ----------
async function status(url, method = 'HEAD') {
  try { let r = await fetch(url, { method, redirect: 'follow' }); if (r.status === 405 && method === 'HEAD') r = await fetch(url, { redirect: 'follow' }); return r.status; }
  catch { return 0; }
}
function imageSize(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    for (let i = 2; i < buf.length - 9;) {
      if (buf[i] !== 0xff) { i++; continue; }
      const mk = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
      i += 2 + len;
    }
  }
  return null;
}

// ---------- run ----------
const started = Date.now();
const pages = await pageList();
console.log(`Night check (${FULL ? 'full' : 'quick'}): ${pages.length} pages × ${ENGINES.length} browser(s) × ${FULL ? 3 : 1} screen(s) on ${BASE}`);
for (const engine of ENGINES) {
  const browser = await pw[engine].launch();
  const screens = FULL ? SCREENS[engine] : SCREENS[engine].slice(0, 1);
  const jobs = pages.flatMap((p) => screens.map(([screen, opts]) => [screen, opts, p]));
  await pool(jobs, 4, ([screen, opts, p]) => checkPage(browser, engine, screen, opts, p));
  await browser.close();
  console.log(`  ${ENGINE_NAME[engine]} done`);
}
passed.pages = pages.length;

const linkBad = [];
await pool([...allLinks.keys()], 8, async (u) => { const s = await status(u); if (s === 0 || s >= 400) linkBad.push([u, s]); });
for (const [u, s] of linkBad) bad([...allLinks.get(u)][0], 'every screen', `Broken link to ${new URL(u).pathname} (${s || 'no answer'})`, `linked from ${allLinks.get(u).size} page(s)`);
passed.links = allLinks.size - linkBad.length;

const imgBad = [];
await pool([...allImages.keys()], 8, async (u) => { const s = await status(u); if (s === 0 || s >= 400) imgBad.push([u, s]); });
for (const [u, s] of imgBad) bad([...allImages.get(u)][0], 'every screen', `Missing picture ${new URL(u).pathname} (${s || 'no answer'})`, 'requested it');
passed.pictures = allImages.size - imgBad.length;

let cardsOk = 0;
await pool([...shareCards.entries()], 6, async ([page, url]) => {
  try {
    const r = await fetch(url); if (!r.ok) { bad(page, 'link previews', `Share card missing (${r.status})`, new URL(url).pathname); return; }
    const size = imageSize(Buffer.from(await r.arrayBuffer()));
    if (!size || size[0] !== 1200 || size[1] !== 630) warn(page, 'link previews', `Share card is ${size ? size.join('×') : 'unreadable'}, not 1200×630`, new URL(url).pathname);
    else cardsOk++;
  } catch { bad(page, 'link previews', 'Share card missing (no answer)', url); }
});
passed.cards = cardsOk;

for (const g of GONE) { const s = await status(BASE + g); if (s !== 404) bad(g, 'every screen', `Should be gone but answers ${s}`, 'a page or file that was taken off the site'); }
passed.gone = GONE.length;

try {
  const sw = await (await fetch(BASE + '/scrub/sw.js')).text();
  const version = (sw.match(/VERSION\s*=\s*'([^']+)'/) || [])[1];
  const files = [...(sw.match(/FILES\s*=\s*\[([\s\S]*?)\]/) || [, ''])[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const missing = [];
  await pool(files, 6, async (f) => { const s = await status(BASE + f, 'GET'); if (s !== 200) missing.push(`${f} (${s})`); });
  if (!version || !files.length) bad('/scrub/', 'offline', "The offline copy's file list can't be read", '/scrub/sw.js');
  else if (missing.length) bad('/scrub/', 'offline', `The offline copy is missing ${missing.length} of ${files.length} files: ${missing.slice(0, 3).join(', ')}`, `/scrub/sw.js ${version}`);
  else passed.offline = `${version}, ${files.length} files`;
} catch { bad('/scrub/', 'offline', "The offline list didn't answer", '/scrub/sw.js'); }

// screenshots next to last night's (compared inside the browser, no extra libraries)
const sha = process.env.GITHUB_SHA || '';
fs.writeFileSync(path.join(OUT, 'shots', 'sha.txt'), sha);
const lastSha = fs.existsSync(path.join(LAST, 'sha.txt')) ? fs.readFileSync(path.join(LAST, 'sha.txt'), 'utf8').trim() : '';
const pushed = lastSha && sha && lastSha !== sha;
const shots = fs.readdirSync(path.join(OUT, 'shots')).filter((f) => f.endsWith('.png'));
const pairs = shots.filter((f) => fs.existsSync(path.join(LAST, f)));
let compared = 0;
if (pairs.length) {
  const browser = await pw.webkit.launch(); const tab = await browser.newPage();
  for (const f of pairs) {
    const a = 'data:image/png;base64,' + fs.readFileSync(path.join(OUT, 'shots', f)).toString('base64');
    const b = 'data:image/png;base64,' + fs.readFileSync(path.join(LAST, f)).toString('base64');
    const changed = await tab.evaluate(async ([a, b]) => {
      const load = (s) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = s; });
      const [x, y] = await Promise.all([load(a), load(b)]);
      if (x.width !== y.width || x.height !== y.height) return 100;
      const w = Math.max(1, Math.round(x.width / 4)), h = Math.max(1, Math.round(x.height / 4));
      const px = (img) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; };
      const p = px(x), q = px(y); let n = 0;
      for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 48) n++;
      return (n / (w * h)) * 100;
    }, [a, b]);
    compared++;
    if (changed > 25) {
      const [slug, screen] = f.replace('.png', '').split('__');
      const page = slug === 'home' ? '/' : '/' + slug.replace(/_/g, '/') + '/';
      warn(page, screen.replace(/-/g, ' '), `Looks ${Math.round(changed)}% different from last night`, pushed ? 'after a push' : 'with no push since: something outside changed, or the page moves on its own');
    }
  }
  await browser.close();
}
passed.screenshots = FULL ? `${shots.length} screenshots, ${compared} compared with last time` : '';

// ---------- report ----------
const day = new Date().toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric' });
const mins = Math.round((Date.now() - started) / 60000);
const title = problems.length ? `Night check, ${day}: ${problems.length} problem${problems.length > 1 ? 's' : ''}` : `Night check, ${day}: all clear`;
const esc = (s) => String(s).replace(/\|/g, '\\|');
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
let md = `## 🌙 ${title}\n\n`;
md += `${FULL ? 'Full sweep' : 'Quick check'} of ${BASE}${sha ? ` at \`${sha.slice(0, 7)}\`` : ''}: ${pages.length} pages in ${ENGINES.map((e) => ENGINE_NAME[e]).join(' and ')}, ${FULL ? 'on an iPhone 15, a 360-wide phone and a laptop' : 'on an iPhone 15'} (${mins} min).\n\n`;
if (problems.length) {
  md += '| | Page | Screen | What\'s wrong | How it knows |\n|---|---|---|---|---|\n';
  for (const p of problems) md += `| ❌ | ${esc(p.page)} | ${esc(p.screen)} | ${esc(p.what)} | ${esc(p.how)} |\n`;
  md += '\n';
}
if (notes.length) {
  md += '| | Page | Screen | Worth a look | Why |\n|---|---|---|---|---|\n';
  for (const p of notes) md += `| ⚠️ | ${esc(p.page)} | ${esc(p.screen)} | ${esc(p.what)} | ${esc(p.how)} |\n`;
  md += '\n';
}
md += `**What passed:** ${passed.pages - forwards.size} pages opened ${FULL ? 'on every screen' : 'on the iPhone'}${forwards.size ? ` (and ${forwards.size} old addresses forward on: ${[...forwards.keys()].join(', ')})` : ''} · ${passed.links} links answer · ${passed.pictures} pictures load · ${passed.cards} share cards at 1200×630 · ${passed.gone} removed addresses still gone${passed.offline ? ` · Photo Scrubber offline copy ${passed.offline}` : ''}${passed.screenshots ? ' · ' + passed.screenshots : ''}.\n`;
if (runUrl) md += FULL ? `\nScreenshots for every page, this time's and last time's: ${runUrl} (kept 30 days).\n` : `\nThe run: ${runUrl}\n`;

fs.writeFileSync(path.join(OUT, 'report.md'), md);
fs.writeFileSync(path.join(OUT, 'title.txt'), title);
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ title, problems, notes, passed, pages }, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `problems=${problems.length}\n`);
console.log('\n' + md);

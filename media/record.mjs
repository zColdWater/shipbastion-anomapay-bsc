/**
 * Records the demo video's frames from the built page in ../docs, in headless Chromium.
 *   node media/record.mjs OUT_DIR
 *
 * Every frame of the page is a real screenshot of the real page after a real click, scroll or
 * paste. Nothing is added to the page: the mouse pointer, the camera moves and the captions are
 * drawn later by compose.py. The lookup on BNB Chain is a live, read-only request.
 * The only screen that is not the product is the closing card (endcard.html).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..', 'docs');
const OUT = path.resolve(process.argv[2] ?? path.join(HERE, 'frames'));
const FPS = 30;
const VIEW = { width: 1280, height: 593 };
const READ = 14; // characters per second a caption may ask of the reader, at most
/** The private payment behind the page's first button, made by a stranger on 28 December 2026 (web/src/components/Opening.tsx). */
const EXAMPLE_PAYMENT = '0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11';

fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const file = path.join(SITE, rel === '/' ? 'index.html' : rel);
  if (!file.startsWith(SITE) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 3, locale: 'en-GB', timezoneId: process.env.VIDEO_TZ ?? 'UTC' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

// ---------- the timeline ----------
const timeline = [];
const seen = new Set();
let cur = { x: 640, y: 300 };
let cam = { x: VIEW.width / 2, y: VIEW.height / 2, z: 1 };
let cap = '';
let fade = 0;

const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const mix = (a, b, t) => a + (b - a) * t;
const frames = (sec) => Math.max(1, Math.round(sec * FPS));

async function grab(target = page) {
  const png = await target.screenshot({ animations: 'allow', caret: 'initial' });
  const name = `${createHash('sha1').update(png).digest('hex').slice(0, 16)}.png`;
  if (!seen.has(name)) {
    fs.writeFileSync(path.join(OUT, 'img', name), png);
    seen.add(name);
  }
  return name;
}
function push(img, n = 1, extra = {}) {
  timeline.push({ img, n, cur: [cur.x, cur.y], cam: [cam.x, cam.y, cam.z], cap, ...(fade ? { fade } : {}), ...extra });
  fade = 0;
}
let capStart = 0;
const now = () => timeline.reduce((s, t) => s + t.n, 0);
function say(text) {
  cap = text;
  capStart = now();
}
/** Stays on the picture for `sec`, and longer if the caption still needs reading time. */
async function settle(sec) {
  const left = Math.ceil((cap.length / READ) * FPS) - (now() - capStart);
  push(await grab(), Math.max(frames(sec), left));
}
const cut = (n = 10) => void (fade = n);
async function hold(sec) {
  push(await grab(), frames(sec));
}
async function boxOf(...locators) {
  const boxes = await Promise.all(locators.map((l) => l.boundingBox()));
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.width)) - x, h: Math.max(...boxes.map((b) => b.y + b.height)) - y };
}
/** The camera position that fits a box, never closer than the capture allows. */
function fit(b, pad = 36, max = 1.75) {
  const z = Math.min(max, VIEW.width / (b.w + 2 * pad), VIEW.height / (b.h + 2 * pad));
  const [hw, hh] = [VIEW.width / z / 2, VIEW.height / z / 2];
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  return { x: clamp(b.x + b.w / 2, hw, VIEW.width - hw), y: clamp(b.y + b.h / 2, hh, VIEW.height - hh), z: Math.max(1, z) };
}
const WIDE = { x: VIEW.width / 2, y: VIEW.height / 2, z: 1 };
async function camera(to, sec = 1) {
  const from = cam;
  const img = await grab();
  const n = frames(sec);
  for (let i = 1; i <= n; i++) {
    const t = ease(i / n);
    cam = { x: mix(from.x, to.x, t), y: mix(from.y, to.y, t), z: mix(from.z, to.z, t) };
    push(img);
  }
}
async function point(locator, sec = 0.8, dx = 0.5, dy = 0.5) {
  const b = await locator.boundingBox();
  await glide({ x: b.x + Math.min(b.width * dx, b.width - 4), y: b.y + b.height * dy }, sec);
}
async function glide(to, sec = 0.7) {
  const from = cur;
  const n = frames(sec);
  for (let i = 1; i <= n; i++) {
    const t = ease(i / n);
    cur = { x: mix(from.x, to.x, t), y: mix(from.y, to.y, t) };
    await page.mouse.move(cur.x, cur.y);
    push(await grab());
  }
}
/** Moves there, pauses, and really clicks. The ring is drawn by compose.py. */
async function click(locator, sec = 0.8, dx, dy) {
  await point(locator, sec, dx, dy);
  await hold(0.25);
  const hit = await locator.evaluate((el, at) => {
    const top = document.elementFromPoint(at.x, at.y);
    return Boolean(top) && (el === top || el.contains(top) || top.closest('label')?.contains(el) === true);
  }, cur);
  if (!hit) throw new Error(`the click at ${Math.round(cur.x)},${Math.round(cur.y)} would miss ${locator}`);
  const img = await grab();
  for (let i = 0; i < 5; i++) push(img, 1, { ring: i / 12 });
  await page.mouse.down();
  await page.mouse.up();
}
async function scrollTo(y, sec = 1) {
  const from = await page.evaluate(() => scrollY);
  const n = frames(sec);
  for (let i = 1; i <= n; i++) {
    await page.evaluate((v) => window.scrollTo(0, v), mix(from, y, ease(i / n)));
    push(await grab());
  }
}
/** The scroll position that puts an element's top (or bottom) edge at `at` in the window. */
const scrollFor = (locator, at, edge = 'top') =>
  locator.evaluate((el, [y, side]) => scrollY + el.getBoundingClientRect()[side] - y, [at, edge]);
/** Steps through the page's own "ink" animation frame by frame, at its real speed. */
async function ink() {
  await page.evaluate(() => document.getAnimations().forEach((a) => a.pause()));
  for (let t = 0; t <= 230; t += 1000 / FPS) {
    await page.evaluate((ms) => document.getAnimations().forEach((a) => (a.currentTime = ms)), t);
    push(await grab());
  }
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
}

// ---------- the page's own controls ----------
const tryIt = page.getByTestId('try-example');
const create = page.getByTestId('create');
const paper = page.getByTestId('paper');
const viewer = (v) => page.locator(`label.viewer:has(input[value=${v}])`);
const results = page.getByRole('heading', { name: /who could see it/ });

// ---------- 1. The first screen: the same invoice, paid two ways ----------
await page.goto(base);
await page.getByTestId('saved-empty').waitFor();
const switchTo = (name) => page.locator('.switch label').filter({ hasText: name });
await switchTo('an ordinary transfer').click();
await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
await page.evaluate(() => window.scrollTo(0, 0));
cur = { x: 1180, y: 330 };
await page.mouse.move(cur.x, cur.y);
say('An ordinary USDC payment shows everyone both wallets and the amount.');
await hold(3.6);
await click(switchTo('AnomaPay'), 0.8);
if (await page.getByRole('radio', { name: 'an ordinary transfer' }).isChecked()) throw new Error('the page still shows the ordinary transfer');
say('Paid through AnomaPay, this is all the public sees.');
await ink();
await settle(3);

// ---------- 2. A real private payment, looked up live ----------
say('One button checks a real private payment on BNB Chain. A stranger made it.');
await hold(2.6);
await click(page.getByTestId('live-check'), 0.8);
const asked = Date.now();
const checking = await grab();
await page.getByText('This payment is private.').waitFor({ timeout: 30_000 });
const lookupMs = Date.now() - asked;
push(checking, frames(Math.max(0.3, lookupMs / 1000))); // the real wait, not shortened
cut(5);
say('Answered live: it’s private. The public can’t see who paid, who got paid or how much.');
const found = page.getByTestId('chain-result');
await glide({ x: 640, y: 560 }, 0.4); // off the text
await scrollTo(await scrollFor(found, 560, 'bottom'), 0.6);
await camera(fit(await boxOf(found), 24, 1.5), 0.8);
await settle(4.5);

// ---------- 2b. The practice invoice ----------
await camera(WIDE, 0.5);
await scrollTo(0, 0.5);
say('Now the demo. This makes a practice invoice: no sign-up, no wallet.');
await settle(2);
await click(tryIt, 0.9);
await page.getByRole('heading', { name: 'Your invoice is ready' }).waitFor();
cut();
say('The whole invoice is inside the link. We keep no copy on a server.');
await hold(3.6);
await click(page.getByTestId('open-as-client'), 0.9);

// ---------- 3. The client pays ----------
await page.getByTestId('practice-total').waitFor(); // the payment is built and its fee is on the screen
cut();
say('Your client opens the link and pays. This demo payment is practice: no real money moves.');
await glide({ x: 300, y: 500 });
await settle(3);
await click(page.getByTestId('pay'), 0.9);
await results.waitFor();
const resultUrl = page.url();
await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
cut();

// ---------- 4. Who can see it ----------
say('AnomaPay’s own SDK just built and signed that payment in the browser. So who could see it?');
await hold(3.6);
await scrollTo(await scrollFor(paper, 20), 1);
await camera(fit(await boxOf(page.locator('.viewers'), paper), 18), 0.8);
await settle(0.5);
say('Anyone online: some private payment happened. Not who paid, how much, or what for.');
await settle(5);
for (const [who, text, sec] of [
  ['freelancer', 'You see your whole invoice.', 2.2],
  ['client', 'Your client sees the invoice, but not your balance or your other clients.', 4],
  ['anomapay', 'AnomaPay’s service sees both accounts and the amount. The invoice isn’t sent to it.', 5],
  ['accountant', 'Your accountant sees only the receipt you choose to share.', 2],
]) {
  await click(viewer(who), 0.6, 0.62, 0.5);
  if (!(await viewer(who).locator('input').isChecked())) throw new Error(`${who} is not selected`);
  say(text);
  await ink();
  await settle(sec);
}

// ---------- 5. What the receipt can show, and what it can't ----------
const openReceipt = page.getByTestId('open-receipt');
const receiptLink = await openReceipt.getAttribute('href');
await camera(WIDE, 0.7);
await scrollTo(await scrollFor(openReceipt, 540, 'bottom'), 0.7);
await click(openReceipt, 0.7);
await page.getByRole('heading', { name: 'Amount, currency and account fit the payment code' }).waitFor();
cut();
say('Amount, currency and account must fit the receipt’s code. Number and date can’t be checked.');
await settle(5);
const changed = await page.evaluate((href) => {
  // A receipt that says 9,200 next to the code for 1,200. The link gets a new check sum too: with the old one
  // the page wouldn't open it, and would say that the link is incomplete or was changed.
  const body = href.split('#receipt=')[1].split('.')[0];
  const value = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  value.amount = '9200';
  const b = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) { h ^= b.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${href.split('#')[0]}#receipt=${b}.${(h >>> 0).toString(36)}`;
}, receiptLink);
await page.goto(changed);
await page.getByRole('heading', { name: 'This receipt doesn’t fit its payment code' }).waitFor();
cut();
say('Now a receipt says 9,200 next to the code for 1,200. It doesn’t fit.');
await settle(5);

// ---------- 6. A real invoice: one button in AnomaPay, and a check afterwards ----------
await page.goto(base);
await tryIt.waitFor();
const account = await page.evaluate(() => /"address":"([^"]+)"/.exec(Object.values(localStorage).join(' '))?.[1]);
const real = page.getByRole('radio', { name: /My AnomaPay account/ });
await page.evaluate((y) => window.scrollTo(0, y), await scrollFor(real, 405));
cut(14);
cur = { x: 640, y: 330 };
await page.mouse.move(cur.x, cur.y);
say('For a real payment the example goes. Write your own, and paste your AnomaPay address.');
await hold(0.7);
await click(real, 0.7);
await hold(0.8);
await click(page.getByLabel('Your name or business'), 0.6, 0.3);
for (const text of ['Your Studio', 'Your Client Ltd', 'Logo design', '800']) {
  await page.keyboard.insertText(text);
  await hold(0.3);
  if (text !== '800') await page.keyboard.press('Tab');
}
const target = page.getByLabel(/request link or address/);
await click(target, 0.6, 0.4);
await target.fill(account); // a throwaway sample account
await hold(0.9);
await scrollTo(await scrollFor(create, 560, 'bottom'), 0.6);
await click(create, 0.7);
const asClient = page.getByTestId('open-as-client');
await asClient.waitFor();
const sent = page.url();
await page.goto(await asClient.getAttribute('href'));
await page.getByTestId('mark-paid').waitFor();
cut();
say('Your client needs an AnomaPay account with money in it. This button opens it, filled in.');
await point(page.getByTestId('pay-in-app'), 0.9, 0.8);
await settle(4);

// Back on the invoice, the same stranger's payment is looked up again. It is older than this invoice, and the page says so.
await page.goto(sent);
await asClient.waitFor();
const code = page.getByLabel(/Check a payment on BNB Chain/);
await page.evaluate((y) => window.scrollTo(0, y), await scrollFor(page.locator('#afterwards'), 60));
cut();
cur = { x: 640, y: 420 };
await page.mouse.move(cur.x, cur.y);
say('Afterwards, paste a payment’s code here. We try the stranger’s payment again.');
await click(code, 0.8, 0.3);
await code.fill(EXAMPLE_PAYMENT);
await settle(1.4);
await click(page.getByTestId('chain-check'), 0.8);
const askedAgain = Date.now();
const checkingAgain = await grab();
await found.waitFor({ timeout: 30_000 });
push(checkingAgain, frames(Math.max(0.3, (Date.now() - askedAgain) / 1000))); // the real wait, not shortened
await page.getByText('It is older than this invoice.').waitFor();
cut(5);
say('It is private, but older than this invoice. The page warns you.');
await glide({ x: 900, y: 200 }, 0.4); // off the text
await scrollTo(await scrollFor(found, 560, 'bottom'), 0.6);
await camera(fit(await boxOf(found), 24, 1.5), 0.8);
await settle(3.5);
await camera(WIDE, 0.4);

// ---------- 7. What isn't private, and the details ----------
await page.goto(resultUrl);
await results.waitFor();
await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
const everyone = page.locator('section[aria-labelledby=everyone]');
await page.evaluate((y) => window.scrollTo(0, y), await scrollFor(everyone, 30));
cut(14);
cam = WIDE;
cur = { x: 1200, y: 300 };
await page.mouse.move(cur.x, cur.y);
say('It also says what is not private, like moving money in or out of AnomaPay.');
await hold(2.6);
await scrollTo(await scrollFor(page.locator('section[aria-labelledby=careful]'), 60), 1.2);
await settle(3);
const details = page.locator('.tech summary');
await click(details, 0.8, 0.5);
await page.locator('.tech').getByText('Valid', { exact: true }).waitFor();
say('For the technical reader: what the SDK built, what was checked, and that nothing was sent.');
await scrollTo(await scrollFor(details, 40), 1);
await settle(4);

// ---------- 8. Closing card ----------
await page.goto(base);
await page.getByTestId('create').waitFor();
const live = (await page.getByRole('link', { name: /our own private payment/ }).count()) > 0;
const card = await context.newPage();
await card.goto(new URL(`endcard.html${live ? '?live' : ''}`, import.meta.url).href);
await card.evaluate(() => document.fonts.ready);
cut(14);
say('What works today, and what doesn’t yet. Demo and source code: links below the video.');
cam = WIDE;
push(await grab(card), frames(7), { cur: null });

if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
fs.writeFileSync(path.join(OUT, 'timeline.json'), JSON.stringify({ fps: FPS, view: VIEW, live, lookupMs, timeline }));
const total = timeline.reduce((s, t) => s + t.n, 0);
console.log(`${total} frames, ${(total / FPS).toFixed(1)} s, ${seen.size} different screenshots, lookup ${lookupMs} ms, own live payment: ${live}`);

await browser.close();
await new Promise((ok) => server.close(ok));

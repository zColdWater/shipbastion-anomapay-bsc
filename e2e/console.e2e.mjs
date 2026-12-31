/**
 * Browser test of the invoice page, at 1440x900 and 390x844.
 *   node --test e2e/console.e2e.mjs
 * BROWSERS   chromium (default), firefox, webkit; several with commas. A browser that
 *            Playwright has not installed fails: npx playwright install firefox webkit
 * SITE_DIR   folder with the built page (default ../docs)
 * SHOTS_DIR  save screenshots here (default: none)
 * FIXTURES   default ../test/fixtures/settlements.json
 * Needs Playwright, `npm run build` and `npm run web:install`. Uses only a local server. BNB Chain
 * nodes, the wallet and AnomaPay's service are simulated, and a request to any other host fails the test.
 *
 * "Pay from your wallet" is not on the published page. Its two tests build a copy of the page that has it,
 * in a temporary folder.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Resource, calculateLabelRef, decodePayAddress, encodePayAddress } from '@anomaorg/anoma-app-sdk';
import { toBase64 } from '@anomaorg/anoma-app-sdk/primitives';
import { BSC_ANOMA_ERC20_FORWARDER, BSC_TOKENS, accountSeal, buildRequestLink, createPersonaIdentity, initAnomaArmNode, readRequestLink } from '../dist/node.js';
import { openFork } from '../test/helpers/fork.mjs';

const playwright = createRequire(import.meta.url)('playwright');
const BROWSERS = (process.env.BROWSERS ?? 'chromium').split(',').map((b) => b.trim());
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(process.env.SITE_DIR ?? path.join(HERE, '..', 'docs'));
const SHOTS = process.env.SHOTS_DIR;
const CHAIN = JSON.parse(fs.readFileSync(process.env.FIXTURES ?? path.join(HERE, '..', 'test', 'fixtures', 'settlements.json'), 'utf8'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const BANNED = /\b(encrypt\w*|decrypt\w*|nullifiers?|commitments?|zero.?knowledge|zk|proofs?|shielded|hash(es)?|keccak\w*|wasm|signatures?|keyring|cryptograph\w*|merkle|witness)\b/i;

function serve(site = SITE) {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/app\//, '/');
    const file = path.join(site, rel === '/' ? 'index.html' : rel);
    if (!file.startsWith(site) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, base: `http://127.0.0.1:${server.address().port}/app/` })));
}

/** Closes both, also when no browser ever started. An open server would keep the test run waiting for ever instead of failing. */
async function stop(browser, server) {
  try {
    await browser?.close();
  } finally {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  }
}

/** The page with "Pay from your wallet" switched on (web/src/lib/switches.ts). Never the published one. */
let walletSite;
function siteWithWallet() {
  if (!walletSite) {
    walletSite = fs.mkdtempSync(path.join(os.tmpdir(), 'with-wallet-'));
    process.on('exit', () => fs.rmSync(walletSite, { recursive: true, force: true }));
    execFileSync('npm', ['--prefix', 'web', 'run', 'build', '--', '--outDir', walletSite, '--emptyOutDir'], {
      cwd: path.join(HERE, '..'), env: { ...process.env, PAY_FROM_WALLET: 'on' }, stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
  return walletSite;
}

/** Reads an invoice or receipt link, and writes one the way anybody could: with any content and a matching check sum. */
const readLink = (href) => JSON.parse(Buffer.from(href.split('=')[1].split('.')[0], 'base64url').toString());
function writeLink(base, route, value) {
  const body = Buffer.from(JSON.stringify(value)).toString('base64url');
  let h = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) { h ^= body.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${base}#${route}=${body}.${(h >>> 0).toString(36)}`;
}

/** The same receipt for 777 USDT to somebody else, with a new code made to fit. Everything this needs is in the receipt link. */
function forge(receipt) {
  const labelRef = toBase64(new Uint8Array(calculateLabelRef(BSC_ANOMA_ERC20_FORWARDER, BSC_TOKENS.USDT.address).toBytes()));
  const opening = { ...receipt.opening, labelRef, ...accountSeal(SOMEONE) };
  const code = Resource.decode({ ...opening, isEphemeral: false, quantity: 777n * 10n ** 18n }).commitment().toHex();
  return { ...receipt, amount: '777', currency: 'USDT', paidTo: SOMEONE, code, opening };
}

/** The freelancer's own words. The page makes no real invoice with the example's names in it. */
const OWN = { from: 'My Studio', client: 'My Client Ltd', work: 'Logo design' };
async function writeOwn(page, amount) {
  await page.getByLabel('Your name or business').fill(OWN.from);
  await page.getByLabel('Client', { exact: true }).fill(OWN.client);
  await page.getByLabel('What was the work?').fill(OWN.work);
  await page.getByLabel('Amount', { exact: true }).fill(amount);
}

/** Titles of the receipt page. Neither says that a receipt is the original, because the page can't know. */
const FITS = 'Amount, currency and account fit the payment code', DOES_NOT_FIT = 'This receipt doesn’t fit its payment code';

/** Throwaway AnomaPay accounts, made for this run. */
await initAnomaArmNode();
const [PAYEE, SOMEONE] = ['payee', 'someone'].map((id) => createPersonaIdentity({ id, label: id, role: 'owner', randomize: true }).payAddress);

const PHONE = { width: 390, height: 844 };
/** Firefox has no phone mode in Playwright, and only Chromium lets a test read the clipboard. */
const options = (kind, viewport) => ({
  viewport,
  ...(viewport === PHONE && kind !== 'firefox' ? { isMobile: true, hasTouch: true } : {}),
  ...(kind === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
});

for (const kind of BROWSERS) for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', PHONE]]) {
  test(`invoice flow, ${kind}, ${name}`, async () => {
    const { server, base } = await serve();
    let browser;
    try {
      browser = await playwright[kind].launch();
      const context = await browser.newContext(options(kind, viewport));
      const page = await context.newPage();
      const problems = [];
      const outside = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
      page.on('request', (r) => !r.url().startsWith(base.replace('/app/', '')) && !r.url().startsWith('data:') && outside.push(r.url()));
      const prefix = kind === 'chromium' ? name : `${kind}-${name}`;
      const shot = async (n, fullPage = false) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(SHOTS, `${prefix}-${n}.png`), fullPage });
      };
      const calm = async (where) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(wide <= 0, `${where}: page scrolls sideways by ${wide}px`);
        const text = await page.evaluate(() => {
          const c = document.body.cloneNode(true);
          c.querySelectorAll('details').forEach((d) => d.remove());
          return c.innerText ?? c.textContent;
        });
        assert.equal(BANNED.exec(text)?.[0], undefined, `${where}: cryptography word on the main path`);
      };
      const readable = async (where) => {
        const low = await page.evaluate(() => {
          const lum = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
          const rgba = (t) => { const m = t.match(/[\d.]+/g).map(Number); return m.length === 4 ? m : [...m, 1]; };
          const behind = (el) => {
            const layers = [];
            for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break; }
            return layers.reverse().reduce((under, c) => under.map((v, i) => c[i] * c[3] + v * (1 - c[3])), [255, 255, 255]);
          };
          return [...document.querySelectorAll('body *')].filter((e) => e.offsetParent && !e.closest(':disabled') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).flatMap((e) => {
            const [a, b] = [lum(rgba(getComputedStyle(e).color).slice(0, 3)), lum(behind(e))];
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            return ratio < 4.5 ? [`${ratio.toFixed(2)} ${e.className || e.tagName} "${e.textContent.slice(0, 30)}"`] : [];
          });
        });
        assert.deepEqual(low, [], `${where}: text contrast under 4.5:1`);
      };
      const small = async (where) => {
        if (name !== 'mobile') return;
        const bad = await page.$$eval('.btn, .field input, .field select, .viewer, .switch label', (els) =>
          els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => e.outerHTML.slice(0, 90)));
        assert.deepEqual(bad, [], `${where}: touch targets under 44px`);
      };

      // Empty state
      await page.goto(base);
      await page.getByTestId('saved-empty').waitFor();
      await calm('create'); await small('create'); await readable('create');
      await shot('1-create');

      // The first screen: a finished example beside its public copy, and one switch between two ways to pay
      const [mine, theirs] = [page.locator('.pair .paper').first(), page.getByTestId('public-copy')];
      const inked = ['1,200', 'USDC', 'Sample Studio', 'Example Client', 'Landing page', 'INV-'];
      for (const s of inked) assert.ok((await mine.innerText()).includes(s), `the example shows ${s}`);
      for (const s of inked) assert.ok(!(await theirs.innerText()).includes(s), `the public copy shows ${s}`);
      await page.getByRole('radio', { name: 'an ordinary transfer' }).check();
      const bare = await theirs.innerText();
      assert.ok(bare.includes('1,200.00') && bare.includes('Full wallet address') && !bare.includes('Landing page'));
      await readable('create, ordinary transfer');
      await page.getByRole('radio', { name: 'AnomaPay', exact: true }).check();
      assert.match(await page.locator('.opening').innerText(), /says whether the public can see that payment, and whether it is older than your invoice/);
      const top = async (id) => { const b = await page.getByTestId(id).boundingBox(); return b.y >= 0 && b.y + b.height <= viewport.height; };
      assert.ok((await top('live-check')) && (await top('try-example')), 'both buttons are on the first screen');

      // Its button runs the real check in place. Nothing was asked before the press.
      assert.deepEqual(outside, [], 'requests to other hosts before the first check');
      let down = true;
      await context.route('https://bsc-dataseed*/**', (route) => {
        if (down) return route.abort();
        const { method, params } = route.request().postDataJSON();
        if (method === 'eth_getTransactionReceipt') assert.equal(params[0], CHAIN.private.hash);
        const result = method === 'eth_getBlockByNumber' ? { timestamp: '0x6a51b2c0' } : CHAIN.private.receipt;
        return route.fulfill({ json: { jsonrpc: '2.0', id: 1, result }, headers: { 'access-control-allow-origin': '*' } });
      });
      await page.getByTestId('live-check').click();
      await page.getByText('Couldn’t reach BNB Chain').waitFor();
      down = false;
      await page.getByTestId('live-check').click();
      const found = page.getByTestId('chain-result');
      await found.waitFor();
      assert.deepEqual(await found.locator('strong').allInnerTexts(), ['This payment is private.', 'It isn’t ours.']);
      assert.match(await found.innerText(), new RegExp(`block ${Number(CHAIN.private.receipt.blockNumber)}\\b.*read live in \\d+\\.\\d s`, 's'));
      await calm('first check'); await readable('first check'); await shot('1-create-checked');
      await context.unroute('https://bsc-dataseed*/**');
      problems.length = outside.length = 0; // the simulated outage logs a network error

      // Missing fields, then amounts and dates that would be misread
      await page.getByRole('button', { name: 'Clear and write your own' }).click();
      assert.equal(await page.evaluate(() => document.activeElement.id), 'from');
      await page.getByTestId('create').click();
      assert.equal(await page.locator('.field-error').count(), 4);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'from');
      await readable('create with errors');
      await shot('1-create-errors', true);
      await page.getByRole('button', { name: 'Fill in the example' }).click();
      assert.equal(await page.locator('.field-error').count(), 0);
      await page.getByLabel('Amount', { exact: true }).fill('1,5');
      await page.getByLabel(/Due date/).fill('2020-01-01');
      await page.getByTestId('create').click();
      assert.equal(await page.locator('.field-error').count(), 2);
      await page.getByLabel(/Due date/).fill('');

      // A real invoice can't carry the example: what is left of it goes, and its names are refused when typed again
      await page.getByLabel('Amount', { exact: true }).fill('1,200');
      const four = () => Promise.all(['Your name or business', 'Client', 'What was the work?', 'Amount'].map((l) => page.getByLabel(l, { exact: true }).inputValue()));
      await page.getByRole('radio', { name: /My AnomaPay account/ }).check();
      assert.deepEqual(await four(), ['', '', '', '1,200'], 'only the amount was typed by hand');
      await page.getByText('so the example is gone').waitFor();
      await page.getByText('they need an account there with money in it').waitFor();
      await calm('create for real'); await readable('create for real'); await shot('1-create-real', true);
      await page.getByLabel(/request link or address/).fill(PAYEE);
      await page.getByTestId('create').click();
      assert.equal(await page.locator('.field-error').count(), 3);
      await writeOwn(page, '1,200');
      await page.getByText('so the example is gone').waitFor({ state: 'detached' });
      await page.getByLabel('Your name or business').fill('Sample Studio');
      await page.getByLabel('Client', { exact: true }).fill(' Example Client Ltd ');
      await page.getByTestId('create').click();
      assert.deepEqual(await page.locator('.field-error').allInnerTexts(), ['That is the example’s name. Enter your own.', 'That is the example’s client. Enter your own.']);
      assert.equal(new URL(page.url()).hash, '', 'no invoice was made');
      assert.equal(await page.evaluate(() => localStorage.length), 0, 'and none was saved');
      await page.getByRole('button', { name: 'Clear and write your own' }).click();
      assert.equal(await page.getByRole('button', { name: 'Fill in the example' }).count(), 0, 'no way back to the example for real money');

      // A public wallet address, a foreign link and a damaged address are all refused
      await writeOwn(page, '1,200');
      for (const [value, want] of [['0x55d398326f99059fF775485246999027B3197955', /ordinary wallet address/], ['https://anomapay.app.example.com/r/1', /isn’t from anomapay\.app/], ['abc123', /isn’t a complete/]]) {
        await page.getByLabel(/request link or address/).fill(value);
        await page.getByTestId('create').click();
        await page.locator('.field-error', { hasText: want }).waitFor();
      }

      // The payment tool fails to load: say so, keep what was typed, then recover
      await context.route('**/*.wasm', (r) => r.abort());
      await page.reload();
      await page.getByTestId('try-example').click();
      await page.getByRole('alert').getByText('The payment tool didn’t load').waitFor();
      await page.getByTestId('create').click();
      await page.locator('.form').getByRole('alert').waitFor();
      assert.equal(await page.getByLabel('Client', { exact: true }).inputValue(), 'Example Client Ltd');
      await shot('1-create-offline', true);
      await context.unroute('**/*.wasm');
      problems.length = 0;
      await page.getByTestId('create').click();

      // Send
      await page.getByRole('heading', { name: 'Your invoice is ready' }).waitFor();
      const link = await page.getByTestId('invoice-link').inputValue();
      await page.getByRole('button', { name: 'Copy invoice link' }).click();
      await page.getByRole('button', { name: 'Copied' }).waitFor();
      if (kind === 'chromium') assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link);
      await calm('send'); await small('send');
      await shot('2-send');

      // Pay
      await page.getByTestId('open-as-client').click();
      await page.getByRole('heading', { name: 'Sample Studio sent you an invoice' }).waitFor();
      await page.getByTestId('practice-total').getByText('made-up fee of 0.05, 1,200.05 USDC').waitFor();
      await page.getByText('Demo mode.', { exact: true }).waitFor();
      await calm('pay'); await small('pay'); await readable('pay');
      await shot('3-pay');

      // The payment tool fails to load here: nothing is paid, and trying again works
      await context.route('**/*.wasm', (r) => r.abort());
      await page.reload();
      await page.getByRole('alert').getByText('Nothing was paid').waitFor();
      assert.equal(await page.getByTestId('pay').count(), 0);
      await small('pay offline'); await readable('pay offline');
      await shot('3-pay-offline');
      await context.unroute('**/*.wasm');
      problems.length = 0;
      await page.getByRole('button', { name: 'Try again' }).click();
      await page.getByTestId('pay').click();

      // Who can see it: hidden things must be missing from that person's copy, not just covered
      await page.getByRole('heading', { name: /who could see it/ }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1', 'focus moves to the new heading');
      const paper = page.getByTestId('paper');
      const see = async (v) => { await page.locator(`.viewer input[value=${v}]`).check(); await readable(v); return paper.innerText(); };
      let t = await see('public');
      for (const s of ['1,200', 'USDC', 'Sample Studio', 'Example Client', 'Landing page', 'INV-']) assert.ok(!t.includes(s), `public sees ${s}`);
      await page.getByText('a stranger’s account couldn’t open').waitFor();
      await calm('result'); await small('result');
      await shot('4-public');
      await page.getByLabel('Show an ordinary transfer instead').check();
      t = await paper.innerText();
      assert.ok(t.includes('1,200.00') && t.includes('Full wallet address') && !t.includes('Landing page'));
      await shot('4-public-ordinary');
      t = await see('freelancer');
      for (const s of ['1,200.00', 'Sample Studio', 'Example Client Ltd', 'Landing page']) assert.ok(t.includes(s));
      await page.getByText('the payment note opened with Sample Studio’s account').waitFor();
      await shot('4-freelancer');
      assert.ok((await see('client')).includes('Landing page'));
      await shot('4-client');
      t = await see('anomapay');
      assert.ok(t.includes('1,200.00') && !t.includes('Sample Studio') && !t.includes('Landing page'));
      await shot('4-anomapay');
      t = await see('accountant');
      assert.ok(t.includes('1,200.00') && !t.includes('Example Client'));
      await shot('4-accountant');
      const receipt = await page.getByTestId('open-receipt').getAttribute('href');
      await page.getByLabel('Add names and what the work was').check();
      const fullReceipt = await page.getByTestId('open-receipt').getAttribute('href');
      await see('public');
      await shot('4-full', true);
      await page.locator('.tech summary').click();
      await page.locator('.tech').getByText('Valid', { exact: true }).waitFor();
      await page.locator('.tech').getByText(/Reference demo-[0-9a-f]{12}\. It reported validating, proofGeneration, completed without making a proof/).waitFor();
      await page.locator('.tech').getByText(/^None\. Nothing was sent/).waitFor();
      await shot('5-technical', true);

      // Reload keeps the result; the list shows it
      await page.reload();
      await page.getByRole('heading', { name: /who could see it/ }).waitFor();
      await page.getByRole('link', { name: 'New invoice' }).click();
      await page.getByTestId('saved-list').getByText('Practice paid').waitFor();
      await shot('6-saved', true);

      // Receipts: clean, with details, and edited by hand. The page says what it compared, and what it can't check.
      const open = async (href) => { const p = await context.newPage(); await p.goto(href); return p; };
      let r = await open(receipt);
      const says = async (title, limits) => {
        await r.getByRole('heading', { name: title }).waitFor();
        const text = await r.locator('main section').innerText();
        assert.ok(!/(hasn’t|has not|wasn’t|was not) (been )?(changed|edited)|original receipt|genuine/i.test(text), `claims too much: ${text}`);
        assert.equal(await r.getByTestId('receipt-limits').count(), limits ? 1 : 0);
        if (limits) assert.equal(await r.getByTestId('receipt-limits').innerText(), `What it can’t check. ${limits} on this receipt could have been changed. One part of the account address isn’t in the code, so a change there isn’t noticed. Someone who also makes a new code to fit can change the amount, the currency and the account without being caught.`);
        assert.match(text, /No money moved, so this doesn’t show that anyone was paid/);
      };
      await says(FITS, 'The invoice number and the date');
      await calm('receipt'); await readable('receipt');
      assert.ok(!(await r.locator('body').innerText()).includes('Example Client'));
      if (SHOTS) await r.screenshot({ path: path.join(SHOTS, `${prefix}-7-receipt.png`) });
      await r.close();
      r = await open(fullReceipt);
      await r.getByText('Example Client Ltd').waitFor();
      await says(FITS, 'The invoice number, the names, the work and the date');
      await r.close();
      // Nothing on the page can notice another number, date or name, so it must say so instead of vouching for them
      const whole = readLink(fullReceipt);
      r = await open(writeLink(base, 'receipt', { ...whole, number: 'INV-9999', paidOn: '2027-01-01', details: { ...whole.details, client: 'Somebody Else' } }));
      await r.getByText('Somebody Else').waitFor();
      await says(FITS, 'The invoice number, the names, the work and the date');
      await r.close();
      r = await open(writeLink(base, 'receipt', { ...readLink(receipt), amount: '9200' }));
      await says(DOES_NOT_FIT, null);
      await r.getByText('What doesn’t fit: the amount or the payment code. Ask for the original link.').waitFor();
      if (SHOTS) await r.screenshot({ path: path.join(SHOTS, `${prefix}-7-receipt-changed.png`) });
      await r.close();
      // Two changes that still fit. The page's own words cover both: a part of the account that isn't in the code, and a new code
      const was = readLink(receipt);
      const paidTo = encodePayAddress({ ...decodePayAddress(was.paidTo), discoveryPublicKey: decodePayAddress(SOMEONE).discoveryPublicKey });
      assert.notEqual(paidTo.slice(-6), was.paidTo.slice(-6));
      for (const [change, printed] of [[{ ...was, paidTo }, paidTo.slice(-6)], [forge(was), '777.00 USDT']]) {
        r = await open(writeLink(base, 'receipt', change));
        await says(FITS, 'The invoice number and the date');
        assert.ok((await r.getByTestId('paper').innerText()).includes(printed));
        await r.close();
      }
      // The same edit by hand, with the old check sum left at the end of the link: the page doesn't open it
      const oldSum = receipt.split('.').at(-1);
      r = await open(writeLink(base, 'receipt', { ...was, amount: '9200' }).replace(/[^.]+$/, oldSum));
      await r.getByRole('heading', { name: 'This receipt link is incomplete or was changed' }).waitFor();
      await r.close();

      // A link cut short in a chat app
      r = await open(link.slice(0, -40));
      await r.getByRole('heading', { name: 'This invoice link is incomplete or was changed' }).waitFor();
      if (SHOTS) await r.screenshot({ path: path.join(SHOTS, `${prefix}-8-broken-link.png`) });
      await r.close();

      // A client on another device, with nothing saved, can open and pay the same link
      const other = await browser.newContext({ viewport });
      const op = await other.newPage();
      await op.goto(link);
      await op.getByTestId('pay').click();
      await op.getByRole('heading', { name: /who could see it/ }).waitFor();
      await other.close();

      // Real mode: the link goes to AnomaPay, and the page does not claim it was paid
      const bill = async (target, amount = '1,200') => {
        await page.getByRole('radio', { name: /My AnomaPay account/ }).check();
        await writeOwn(page, amount);
        await page.getByLabel(/request link or address/).fill(target);
        await page.getByTestId('create').click();
      };
      const go = page.getByRole('link', { name: 'Pay 1,200.00 USDC in AnomaPay' });

      // With an address, the page writes AnomaPay's request link itself: one button, account and amount filled in
      await bill(PAYEE);
      const needs = page.getByTestId('client-needs');
      assert.match(await needs.innerText(), /^To pay in AnomaPay, My Client Ltd needs an account there with at least 1,200\.00 USDC in it\./);
      await shot('9-address-send', true);
      await page.getByTestId('open-as-client').click();
      await page.getByRole('heading', { name: 'My Studio sent you an invoice' }).waitFor();
      assert.match(await needs.innerText(), /^To pay in AnomaPay, you need an account there with at least 1,200\.00 USDC in it\. Without one, AnomaPay asks you to sign up first\./);
      assert.ok((await needs.boundingBox()).y < (await go.boundingBox()).y, 'said before the button');
      const request = await go.getAttribute('href');
      assert.deepEqual(readRequestLink(request), { payAddress: PAYEE, symbol: 'USDC', amount: '1200' });
      assert.deepEqual(await page.locator('.account code').allInnerTexts(), [PAYEE.slice(0, 10), PAYEE.slice(-10)]);
      assert.equal(await page.getByRole('button', { name: 'Copy account' }).isVisible(), false);
      await calm('pay an address'); await small('pay an address'); await readable('pay an address'); await shot('9-address-pay');
      await page.getByText('AnomaPay didn’t fill it in?').click();
      await page.getByRole('button', { name: 'Copy account' }).click();
      await page.getByRole('button', { name: 'Copied' }).waitFor();
      if (kind === 'chromium') assert.equal(await page.evaluate(() => navigator.clipboard.readText()), PAYEE);
      await small('pay an address, by hand'); await shot('9-address-pay-by-hand', true);

      // A pasted request link must ask for what the invoice says
      await page.getByRole('link', { name: 'New invoice' }).click();
      await bill(request, '1,250');
      await page.locator('.field-error', { hasText: 'That link asks for 1200 USDC, and this invoice is for 1250 USDC. Get the right one from AnomaPay.' }).waitFor();
      await page.getByLabel('Amount', { exact: true }).fill('1,200.00');
      await page.getByTestId('create').click();
      await page.getByTestId('open-as-client').click();
      assert.equal(await go.getAttribute('href'), request);
      await calm('pay for real'); await small('pay for real');
      await shot('9-real-pay');
      await page.getByTestId('mark-paid').click();
      await page.getByRole('heading', { name: 'Marked as paid. Here’s who can see it.' }).waitFor();
      assert.equal(await page.locator('.viewer').count(), 4);
      await calm('marked'); await small('marked'); await readable('marked'); await shot('9-real-marked');

      // Optional check on BNB Chain: nothing is asked until the button is pressed
      assert.deepEqual(outside, [], 'requests to other hosts before the check');
      let answer = 'offline';
      await context.route('https://bsc-dataseed*/**', (route) => {
        if (answer === 'offline') return route.abort();
        const { method } = route.request().postDataJSON();
        const result = method === 'eth_getBlockByNumber' ? { timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}` } : answer;
        return route.fulfill({ json: { jsonrpc: '2.0', id: 1, result }, headers: { 'access-control-allow-origin': '*' } });
      });
      const field = page.getByLabel(/Check a payment on BNB Chain/);
      await field.fill('0x1234');
      await page.getByTestId('chain-check').click();
      await page.getByText('Paste the whole code.').waitFor();
      await field.fill(`https://bscscan.com/tx/${CHAIN.private.hash}`);
      const real = CHAIN.private.receipt;
      for (const [next, want] of [
        ['offline', /Couldn’t reach BNB Chain/],
        [null, /no record of this code/],
        [{ ...real, status: '0x0' }, /This transaction failed/],
        [{ ...real, logs: [] }, /isn’t an AnomaPay payment/],
        [CHAIN.deposit.receipt, /This moved money into AnomaPay/],
        [real, /This payment is private/],
      ]) {
        answer = next;
        await page.getByTestId('chain-check').click();
        await page.getByText(want).waitFor();
        if (next === null) await shot('9-chain-not-found');
      }
      await calm('chain check'); await shot('9-chain-private');
      problems.length = 0; // the simulated outage logs a network error
      assert.ok(outside.length > 0 && outside.every((u) => u.startsWith('https://bsc-dataseed')));
      outside.length = 0;
      await page.getByRole('button', { name: /Not paid yet/ }).click();
      await page.getByTestId('mark-paid').waitFor();

      // Remove all
      await page.getByRole('link', { name: 'New invoice' }).click();
      await page.getByRole('button', { name: 'Remove all' }).click();
      await page.getByRole('button', { name: 'Remove', exact: true }).click();
      await page.getByTestId('saved-empty').waitFor();

      assert.deepEqual(problems, [], 'page errors');
      assert.deepEqual(outside, [], 'requests to other hosts');
    } finally {
      await stop(browser, server);
    }
  });
}

/** A withdrawal: the recorded deposit with the direction of its token transfer turned round. */
const withdrawal = structuredClone(CHAIN.deposit.receipt);
for (const log of withdrawal.logs) if (log.topics.length === 3) log.topics = [log.topics[0], log.topics[2], log.topics[1]];

for (const kind of BROWSERS) {
  test(`private or public, before or after the invoice, ${kind}`, async () => {
    const { server, base } = await serve();
    let browser;
    try {
      browser = await playwright[kind].launch();
      for (const [name, viewport] of [['desktop', { width: 1280, height: 720 }], ['mobile', PHONE]]) {
        const context = await browser.newContext(options(kind, viewport));
        const page = await context.newPage();
        let receipt, paidAt;
        await context.route('https://bsc-dataseed*/**', (route) => {
          const { method } = route.request().postDataJSON();
          const result = method === 'eth_getBlockByNumber' ? paidAt && { timestamp: `0x${Math.floor(paidAt / 1000).toString(16)}` } : receipt;
          return route.fulfill({ json: { jsonrpc: '2.0', id: 1, result }, headers: { 'access-control-allow-origin': '*' } });
        });
        await page.goto(base);
        await page.getByRole('radio', { name: /My AnomaPay account/ }).check();
        await writeOwn(page, '1,200');
        await page.getByLabel(/request link or address/).fill('https://anomapay.app/');
        await page.getByTestId('create').click();
        await page.getByTestId('open-as-client').click();
        await page.getByTestId('mark-paid').click();

        const HOUR = 3_600_000;
        const PRIVATE = 'This payment is private.', PUBLIC = 'This payment is public.';
        const TOO_OLD = 'It is older than this invoice.', UNPROVEN = 'This doesn’t show that it was for this invoice.';
        for (const [what, next, when, first, second, warns] of [
          ['private-before', CHAIN.private.receipt, -20 * HOUR, PRIVATE, TOO_OLD, [false, true]],
          ['private-after', CHAIN.private.receipt, 0, PRIVATE, UNPROVEN, [false, false]],
          ['public-before', withdrawal, -20 * HOUR, PUBLIC, TOO_OLD, [true, true]],
          ['public-after', withdrawal, 0, PUBLIC, UNPROVEN, [true, false]],
          // Earlier on the same day is still too old, and an unknown time is never taken for a good one.
          ['private-one-hour-before', CHAIN.private.receipt, -HOUR, PRIVATE, TOO_OLD, [false, true]],
          ['private-time-unknown', CHAIN.private.receipt, null, PRIVATE, 'We couldn’t read when it was made.', [false, true]],
          ['deposit-after', CHAIN.deposit.receipt, 0, 'This moved money into AnomaPay.', 'This doesn’t show who it was for.', [true, true]],
        ]) {
          receipt = next;
          paidAt = when === null ? null : Date.now() + when;
          const where = `${name}, ${what}`;
          const field = page.getByLabel(/Check a payment on BNB Chain/);
          await field.fill(''); // typing clears the last answer
          await page.getByTestId('chain-result').waitFor({ state: 'detached' });
          await field.fill(CHAIN.private.hash);
          await page.getByTestId('chain-check').click();
          const answer = page.getByTestId('chain-result');
          await answer.waitFor();
          assert.deepEqual(await answer.locator('strong').allInnerTexts(), [first, second], `${where}: privacy first, then this invoice`);
          assert.deepEqual(await answer.locator(':scope > div').evaluateAll((parts) => parts.map((p) => p.classList.contains('bad'))), warns, `${where}: red parts`);
          assert.equal(await answer.evaluate((e) => e.classList.contains('warn')), warns.includes(true), `${where}: red frame`);
          const text = await answer.innerText();
          assert.match(text, new RegExp(`block ${Number(next.blockNumber)}\\b`), `${where}: names the block`);
          assert.equal(text.includes('doesn’t show who paid'), first === PRIVATE, `${where}: what the public sees`);
          assert.ok(!/invoice (is|was) paid|payment went through|paid in full/i.test(text), `${where}: never says the invoice is paid`);
          await answer.scrollIntoViewIfNeeded();
          const box = await answer.boundingBox();
          assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, `${where}: both answers fit on one screen`);
          if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true });
            await page.screenshot({ path: path.join(SHOTS, `${kind === 'chromium' ? '' : `${kind}-`}${name}-check-${what}.png`) });
          }
        }
        await context.close();
      }
    } finally {
      await stop(browser, server);
    }
  });
}

/**
 * Real-money path, with pretend money: the page talks to a local copy of BNB Chain (test/helpers/fork.mjs)
 * through a wallet with a throwaway key, and to a stand-in for AnomaPay's service.
 */
const PAYEE_WALLET = `0x${'22'.repeat(20)}`;
const USDC = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';
const cents = (n) => BigInt(Math.round(n * 100)) * 10n ** 16n;

for (const kind of BROWSERS) for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', PHONE]]) {
  test(`pay from a wallet, on a copy of BNB Chain, ${kind}, ${name}`, async () => {
    const { server, base } = await serve(siteWithWallet());
    let browser;
    try {
      browser = await playwright[kind].launch();
      const fork = await openFork();
      const context = await browser.newContext(options(kind, viewport));
      const problems = [], outside = [];
      let wallet, service, node = (method, params) => fork.node(method, params);
      await context.exposeFunction('testWallet', async (request) => {
        try { return { result: (await wallet.request(request)) ?? null }; } catch (e) { return { error: { code: e.code, message: e.message } }; }
      });
      const withWallet = () => {
        window.ethereum = { request: async (r) => { const { result, error } = await window.testWallet(r); if (error) throw Object.assign(new Error(error.message), { code: error.code }); return result; } };
      };
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
      await context.route('https://pay.v2.prod.heliax.app/**', async (route) => {
        const r = route.request();
        const { status, body } = await service.handle(r.method(), new URL(r.url()).pathname, r.postDataJSON() ?? undefined);
        return route.fulfill({ status, json: body, headers: cors });
      });
      await context.route('https://bsc-dataseed*/**', async (route) => {
        const { method, params } = route.request().postDataJSON();
        return route.fulfill({ json: { jsonrpc: '2.0', id: 1, result: await node(method, params) }, headers: cors });
      });
      context.on('request', (r) => { if (!r.url().startsWith(base.replace('/app/', '')) && !r.url().startsWith('data:')) outside.push(new URL(r.url()).host); });
      const watch = (p) => { p.on('pageerror', (e) => problems.push(e.message)); return p; };
      const shot = async (p, n, fullPage = true) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOTS, { recursive: true });
        await p.waitForTimeout(300);
        await p.screenshot({ path: path.join(SHOTS, `${kind === 'chromium' ? '' : `${kind}-`}${name}-${n}.png`), fullPage });
      };
      const plain = async (p, where) => {
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${where}: scrolls sideways`);
        const text = await p.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll('details').forEach((d) => d.remove()); return c.innerText ?? c.textContent; });
        assert.equal(BANNED.exec(text)?.[0], undefined, `${where}: cryptography word`);
      };

      /** The freelancer makes a real invoice; the client opens the link in a browser of their own. */
      const freelancer = watch(await context.newPage());
      const invoice = async (amount) => {
        await freelancer.goto(base);
        await freelancer.getByRole('radio', { name: /My AnomaPay account/ }).check();
        await writeOwn(freelancer, amount);
        await freelancer.getByLabel(/request link or address/).fill(PAYEE);
        await freelancer.getByTestId('create').click();
        const link = await freelancer.getByTestId('invoice-link').inputValue();
        await freelancer.evaluate(() => { location.hash = ''; });
        return link;
      };
      const client = async (link, { rules, serviceRules, funds = 10, hasWallet = true } = {}) => {
        const p = watch(await context.newPage());
        wallet = fork.wallet(rules);
        service = fork.service(serviceRules);
        await fork.fund(USDC, wallet.address, cents(funds));
        if (hasWallet) await p.addInitScript(withWallet);
        await p.goto(link);
        await p.getByRole('heading', { name: /Pay from your wallet/ }).waitFor();
        return p;
      };
      const button = (p) => p.getByTestId('wallet-pay');

      // Above the limit there is nothing to press
      let page = await client(await invoice('5.01'));
      await page.getByText('This invoice is above that.').waitFor();
      assert.equal(await button(page).count(), 0);
      await page.close();

      // The whole way: connect, read the terms, allow, sign, done
      const link = await invoice('3.25');
      page = await client(link, { rules: { chainId: '0x1' } });
      assert.deepEqual(wallet.asked, [], 'the wallet is not touched before the press');
      assert.deepEqual(outside, [], 'and nobody else is asked');
      await button(page).click();
      const terms = page.getByTestId('wallet-terms');
      await terms.waitFor();
      const read = await terms.innerText();
      for (const s of ['3.25 USDC', '0.00 USDC', 'Your wallet and the amount', `That it went to ${OWN.from}, or what for`]) assert.ok(read.includes(s), `the terms say ${s}`);
      assert.equal(wallet.asked.some((m) => /send|sign/i.test(m)), false, 'nothing to agree to before the terms');
      await plain(page, 'wallet terms'); await shot(page, '10-wallet-terms');
      await button(page).click();
      await page.getByRole('heading', { name: 'Paid from your wallet. Here’s who can see it.' }).waitFor({ timeout: 30_000 });
      assert.equal(await fork.balance(USDC, wallet.address), cents(6.75));
      const paper = await page.getByTestId('paper').innerText();
      assert.ok(paper.includes('3.25') && paper.includes('Full wallet address'), 'the public copy shows wallet and amount');
      assert.ok(!paper.includes(OWN.from) && !paper.includes(OWN.work));
      await plain(page, 'wallet result'); await shot(page, '10-wallet-paid');
      const receipt = await page.getByTestId('open-receipt').first().getAttribute('href');
      await page.reload();
      await page.getByRole('heading', { name: /Paid from your wallet/ }).waitFor();
      await page.close();

      // The freelancer opens the receipt: the page finds the payment and their own invoice on the chain
      const open = async (href) => { const p = watch(await context.newPage()); await p.goto(href); await p.getByTestId('receipt-title').getByText(/payment code/).waitFor(); return p; };
      const verdict = async (p) => { await p.getByTestId('receipt-check').click(); await p.getByTestId('receipt-title').getByText(/was paid|doesn’t show/).waitFor(); return p.locator('main section').innerText(); };
      const before = outside.length;
      page = await open(receipt);
      assert.equal(outside.length, before, 'nothing is asked before the press');
      const paid = await verdict(page);
      assert.match(paid, /This invoice was paid/);
      assert.match(paid, /3\.25 USDC reached the account on this receipt/);
      assert.ok(paid.includes(PAYEE.slice(0, 10)) && paid.includes(PAYEE.slice(-10)) && paid.includes(`the invoice you made for ${OWN.client}`));
      assert.match(paid, /What it can’t check\. The date on this receipt could have been changed\. One part of the account address isn’t in the code, so a change there isn’t noticed\.$/m);
      await plain(page, 'paid receipt'); await shot(page, '11-receipt-paid');
      await page.close();

      // Edited receipts and other transactions are refused
      const edit = (href, { chain, ...rest }) => {
        const was = readLink(href);
        return writeLink(base, 'receipt', { ...was, ...rest, chain: { ...was.chain, ...chain } });
      };
      for (const change of [{ amount: '4.25' }, { currency: 'USDT' }, { paidTo: SOMEONE }]) {
        page = await open(edit(receipt, change));
        await page.getByRole('heading', { name: DOES_NOT_FIT }).waitFor();
        assert.equal(await page.getByTestId('receipt-check').count(), 0);
        await page.close();
      }
      const elsewhere = await fork.send({ from: PAYEE_WALLET, to: USDC, data: `0x70a08231${'0'.repeat(64)}` });
      for (const [change, want] of [
        [{ number: 'INV-1' }, /made for another invoice/],
        [{ chain: { hash: elsewhere.hash } }, /this payment isn’t in it/],
        [{ chain: { hash: `0x${'cd'.repeat(32)}` } }, /no record of the transaction/],
      ]) {
        page = await open(edit(receipt, change));
        const text = await verdict(page);
        assert.match(text, want);
        assert.equal(await page.getByTestId('receipt-title').innerText(), 'This receipt doesn’t show a payment');
        if (change.number) { await plain(page, 'refused receipt'); await shot(page, '11-receipt-refused'); }
        await page.close();
      }

      // Everything that can stop it before the hand-over says so, and moves nothing
      for (const [what, setup, want] of [
        ['no-wallet', { hasWallet: false }, /No wallet found in this browser/],
        ['region', { serviceRules: { status: 451 } }, /AnomaPay isn’t offered where you are/],
        ['down', { serviceRules: { status: 503 } }, /service didn’t accept it/],
        ['fee', { serviceRules: { fee: { baseFee: '1', percentageFee: '0' } } }, /now asks a fee/],
        ['empty', { funds: 1 }, /doesn’t hold 3\.25 USDC/],
        ['refused', { rules: { refuse: 'eth_signTypedData_v4' } }, /You said no in your wallet/],
      ]) {
        page = await client(await invoice('3.25'), setup);
        await button(page).click();
        await page.getByTestId('wallet-terms').or(page.getByRole('alert')).first().waitFor();
        if (await page.getByTestId('wallet-terms').count()) await button(page).click();
        await page.getByRole('alert').getByText(want).waitFor();
        assert.equal(await fork.balance(USDC, wallet.address), cents(setup.funds ?? 10), `${what}: nothing moved`);
        if (what === 'refused') await shot(page, '10-wallet-refused');
        await page.close();
      }

      // The answer is lost after the hand-over: the page never offers to pay again, also after a reload
      page = await client(await invoice('3.25'), { serviceRules: { loseReply: true } });
      await button(page).click();
      await page.getByTestId('wallet-terms').waitFor();
      await button(page).click();
      await page.getByRole('heading', { name: 'Don’t pay this again yet' }).waitFor();
      await plain(page, 'waiting'); await shot(page, '10-wallet-waiting');
      await page.reload();
      await page.getByRole('heading', { name: 'Don’t pay this again yet' }).waitFor();
      assert.equal(await page.getByRole('button', { name: /Pay again/ }).count(), 0);
      assert.equal(await button(page).count(), 0);
      await page.close();

      assert.deepEqual(problems, [], 'page errors');
      assert.deepEqual([...new Set(outside)].filter((h) => h !== 'pay.v2.prod.heliax.app' && !h.startsWith('bsc-dataseed')), [], 'requests to other hosts');
    } finally {
      await stop(browser, server);
    }
  });
}

/** The published page, opened with links that somebody wrote by hand. */
const WALLET_CALLS = () => {
  window.asked = [];
  const provider = { request: async (r) => { window.asked.push(r.method); throw new Error('no'); } };
  window.ethereum = provider;
  window.addEventListener('eip6963:requestProvider', () => window.asked.push('eip6963') && window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { provider } })));
};

for (const kind of BROWSERS) for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', PHONE]]) {
  test(`links written by hand, ${kind}, ${name}`, async () => {
    const { server, base } = await serve();
    let browser;
    try {
      browser = await playwright[kind].launch();
      const context = await browser.newContext(options(kind, viewport));
      const outside = [], problems = [];
      context.on('request', (r) => { if (!r.url().startsWith(base.replace('/app/', '')) && !r.url().startsWith('data:')) outside.push(r.url()); });
      await context.addInitScript(WALLET_CALLS);
      const open = async (href) => { const p = await context.newPage(); p.on('pageerror', (e) => problems.push(e.message)); await p.goto(href); return p; };
      const invoice = {
        id: 'a1', number: 'INV-1', from: 'Sample Studio', client: 'Example Client Ltd', work: 'Landing page', amount: '3.25', currency: 'USDC',
        issued: '2026-12-30', madeAt: '2026-12-30T10:00:00.000Z', payTo: { kind: 'address', address: PAYEE },
      };
      const shot = async (p, n) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOTS, { recursive: true });
        await p.screenshot({ path: path.join(SHOTS, `${kind === 'chromium' ? '' : `${kind}-`}${name}-12-${n}.png`), fullPage: true });
      };

      // A small invoice for a real account, in a browser with a wallet: AnomaPay is the way to pay, and the wallet is never asked
      for (const href of [writeLink(base, 'pay', invoice), writeLink(`${base}?PAY_FROM_WALLET=on&wallet=1`, 'pay', { ...invoice, wallet: true, payFromWallet: 'on' })]) {
        const p = await open(href);
        await p.getByTestId('pay-in-app').waitFor();
        await p.waitForTimeout(600);
        const text = await p.locator('main').innerText();
        assert.ok(!/from your wallet|from this wallet|connect wallet|ordinary wallet|beta/i.test(text), 'the page offers to pay from a wallet');
        assert.match(text, /Pay from your AnomaPay balance and the public won’t see who paid, who was paid, how much or what for\. Adding money to that balance does show your wallet and the amount you add\./);
        assert.equal(await p.getByTestId('wallet-pay').count(), 0);
        assert.deepEqual(await p.evaluate(() => window.asked), [], 'the wallet was asked');
        await shot(p, 'pay');
        await p.close();
      }

      // An account that isn't one, or an AnomaPay link that asks for something else. The same with the payment tool blocked.
      const request = (address, amount) => buildRequestLink({ payAddress: address, symbol: 'USDC', amount });
      for (const down of [false, true]) {
        if (down) await context.route('**/*.wasm', (r) => r.abort());
        for (const [payTo, why] of [
          [{ kind: 'address', address: 'abc' }, /isn’t a valid AnomaPay account\./],
          [{ kind: 'address', address: `${PAYEE.slice(0, -1)}${PAYEE.at(-1) === 'x' ? 'y' : 'x'}` }, /isn’t a valid AnomaPay account\./],
          [{ kind: 'address', address: USDC }, /isn’t a valid AnomaPay account\./],
          [{ kind: 'practice', address: 'abc' }, /isn’t a valid AnomaPay account\./],
          [{ kind: 'link', url: 'https://anomapay.app/personal/pay/abc' }, /AnomaPay link on it is incomplete or damaged\./],
          [{ kind: 'link', url: request(PAYEE, '325') }, /asks for 325 USDC, and this invoice is for 3\.25 USDC\./],
        ]) for (const route of ['pay', 'send']) {
          const p = await open(writeLink(base, route, { ...invoice, payTo }));
          await p.getByRole('heading', { name: 'This invoice can’t be paid' }).waitFor();
          const text = await p.locator('main').innerText();
          assert.match(text, why);
          assert.match(text, /Don’t send any money\. Ask Sample Studio for a new invoice\./);
          assert.equal(await p.locator('main a[href*="anomapay.app"], main input, main code').count(), 0, 'nothing to pay or to copy');
          if (!down && payTo.address === 'abc' && payTo.kind === 'address' && route === 'pay') await shot(p, 'refused');
          await p.close();
        }
      }
      await context.unroute('**/*.wasm');
      for (const payTo of [{ kind: 'link', url: 'https://anomapay.app.example.com/personal/pay/abc' }, { kind: 'wallet', address: PAYEE }]) {
        const p = await open(writeLink(base, 'pay', { ...invoice, payTo }));
        await p.getByRole('heading', { name: 'This invoice link is incomplete or was changed' }).waitFor();
        await p.close();
      }

      // A receipt that claims a payment from a wallet
      let p = await open(base);
      await p.getByTestId('try-example').click();
      await p.getByTestId('open-as-client').click();
      await p.getByTestId('practice-total').waitFor();
      await p.getByTestId('pay').click();
      await p.locator('.viewer input[value=accountant]').check();
      const practice = readLink(await p.getByTestId('open-receipt').getAttribute('href'));
      await p.close();
      p = await open(writeLink(base, 'receipt', { ...practice, chain: { hash: CHAIN.deposit.hash, seal: `0x${'11'.repeat(32)}`, tie: { wallet: PAYEE_WALLET, key: 'AA', randSeed: 'AA' } } }));
      await p.getByRole('heading', { name: 'This receipt can’t be checked here' }).waitFor();
      assert.ok(!/was paid|reached the account/i.test(await p.locator('main').innerText()));
      await p.close();

      // The freelancer's side: the check is under the invoice they sent, and knows how old the invoice is
      assert.deepEqual(outside, [], 'requests to other hosts');
      await context.route('https://bsc-dataseed*/**', (route) => {
        const { method } = route.request().postDataJSON();
        const result = method === 'eth_getBlockByNumber' ? { timestamp: `0x${(Date.parse(invoice.madeAt) / 1000 - 3600).toString(16)}` } : CHAIN.private.receipt;
        return route.fulfill({ json: { jsonrpc: '2.0', id: 1, result }, headers: { 'access-control-allow-origin': '*' } });
      });
      p = await open(writeLink(base, 'send', invoice));
      await p.getByRole('heading', { name: 'Once Example Client Ltd has paid' }).waitFor();
      await p.getByLabel(/Check a payment on BNB Chain/).fill(CHAIN.private.hash);
      await p.getByTestId('chain-check').click();
      await p.getByTestId('chain-result').waitFor();
      assert.deepEqual(await p.getByTestId('chain-result').locator('strong').allInnerTexts(), ['This payment is private.', 'It is older than this invoice.']);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'scrolls sideways');
      await shot(p, 'send-checked');
      assert.deepEqual(problems, [], 'page errors');
      assert.ok(outside.every((u) => u.startsWith('https://bsc-dataseed')));
    } finally {
      await stop(browser, server);
    }
  });
}

/** What a browser's page translation does: each text node is moved into <font><font>…</font></font>, again after every change. */
const translatePage = () => {
  const wrap = () => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const found = [];
    while (walker.nextNode()) if (walker.currentNode.nodeValue.trim() && !walker.currentNode.parentElement.closest('font,code,pre')) found.push(walker.currentNode);
    for (const node of found) {
      const outer = document.createElement('font');
      outer.append(document.createElement('font'));
      node.replaceWith(outer);
      outer.firstChild.append(node.nodeValue);
    }
  };
  const options = { childList: true, subtree: true, characterData: true };
  const observer = new MutationObserver(() => { observer.disconnect(); wrap(); observer.observe(document.body, options); });
  wrap();
  observer.observe(document.body, options);
};

for (const kind of BROWSERS) {
  test(`a newcomer on a phone, ${kind}`, async () => {
    const { server, base } = await serve();
    let browser;
    try {
      browser = await playwright[kind].launch();
      const context = await browser.newContext(options(kind, PHONE));
      const fresh = async () => { const p = await context.newPage(); await p.goto(base); await p.getByTestId('create').waitFor(); return p; };
      const done = (p) => p.getByRole('heading', { name: /who could see it/ }).waitFor();

      // Three taps and no scrolling, from the first screen to the finished view
      let page = await fresh();
      const inView = async (locator) => { const b = await locator.boundingBox(); assert.ok(b.y >= 0 && b.y + b.height <= PHONE.height, `${locator} is off the screen`); await locator.click(); };
      await inView(page.getByTestId('try-example'));
      await page.getByTestId('open-as-client').waitFor();
      await inView(page.getByTestId('open-as-client'));
      await page.getByTestId('practice-total').waitFor();
      await inView(page.getByTestId('pay'));
      await done(page);
      const small = await page.evaluate(() => [...document.querySelectorAll('.brand, .new, .check, .link-button, .tech summary, .bottom a')].filter((e) => {
        const extra = parseFloat(getComputedStyle(e, '::after').height);
        return e.getClientRects().length && !(extra >= 44);
      }).map((e) => e.textContent));
      assert.deepEqual(small, [], 'tap targets under 44px');
      await page.close();

      // Keyboard only. Safari's engine reaches links and buttons with Option+Tab unless a setting is on.
      page = await fresh();
      let keys = 0;
      const press = async (key) => { await page.keyboard.press(key); keys++; };
      const tabTo = async (locator) => {
        for (let i = 0; i < 20; i++) { if (await locator.evaluate((e) => e === document.activeElement)) return; await press(kind === 'webkit' ? 'Alt+Tab' : 'Tab'); }
        assert.fail(`Tab never reached ${locator}`);
      };
      for (const step of [page.getByTestId('try-example'), page.getByTestId('open-as-client'), page.getByTestId('pay')]) {
        await step.waitFor();
        await tabTo(step);
        await page.waitForFunction((e) => !e.hasAttribute('aria-disabled'), await step.elementHandle());
        await press('Enter');
      }
      await done(page);
      assert.ok(keys <= 12, `${keys} key presses`);
      await page.getByRole('link', { name: 'New invoice' }).click();
      await page.waitForFunction(() => document.activeElement.tagName === 'H1');
      await page.close();

      // A browser that translates the page moves React's text. Typing and switching people must still work.
      page = await fresh();
      await page.evaluate(translatePage);
      const amount = page.getByLabel('Amount', { exact: true });
      await page.locator('.form .form-head button').click();
      await amount.pressSequentially('$1200.50', { delay: 20 });
      await page.waitForFunction(() => /1,200\.50/.test(document.querySelector('.split [data-testid=paper-total]')?.textContent));
      await page.getByTestId('try-example').click();
      await page.getByTestId('open-as-client').click();
      await page.getByTestId('practice-total').waitFor();
      await page.getByTestId('pay').click();
      for (const v of ['freelancer', 'client', 'public', 'anomapay', 'accountant', 'client', 'freelancer', 'public']) {
        await page.locator(`.viewer input[value=${v}]`).check();
        await page.waitForTimeout(40);
        assert.equal(await page.locator('.viewer').count(), 5, `the page broke at ${v}`);
      }
      await page.close();

      // Inside a chat app that blocks copying: the older way first, then the text itself
      page = await context.newPage();
      await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
      await page.goto(base);
      await page.getByTestId('try-example').click();
      await page.getByRole('button', { name: 'Copy invoice link' }).click();
      await page.getByRole('button', { name: 'Copied' }).waitFor();
      await page.getByTestId('open-as-client').click();
      await page.getByTestId('practice-total').waitFor();
      await page.getByTestId('pay').click();
      await page.locator('.viewer input[value=accountant]').check();
      await page.evaluate(() => { document.execCommand = () => false; });
      await page.getByRole('button', { name: 'Copy receipt link' }).click();
      assert.equal(await page.getByLabel('Receipt link').inputValue(), await page.getByTestId('open-receipt').evaluate((a) => a.href));
    } finally {
      await stop(browser, server);
    }
  });
}

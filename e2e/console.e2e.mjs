/**
 * Browser test of the invoice page, at 1440x900 and 390x844.
 *   node --test e2e/console.e2e.mjs
 * BROWSERS   chromium (default), firefox, webkit; several with commas. A browser that
 *            Playwright has not installed fails: npx playwright install firefox webkit
 * SITE_DIR   folder with the built page (default ../docs)
 * SHOTS_DIR  save screenshots here (default: none)
 * FIXTURES   default ../test/fixtures/settlements.json
 * Needs Playwright and `npm run build`. Uses only a local server. BNB Chain nodes are
 * simulated, and a request to any other host fails the test.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPersonaIdentity, initAnomaArmNode, readRequestLink } from '../dist/node.js';

const playwright = createRequire(import.meta.url)('playwright');
const BROWSERS = (process.env.BROWSERS ?? 'chromium').split(',').map((b) => b.trim());
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(process.env.SITE_DIR ?? path.join(HERE, '..', 'docs'));
const SHOTS = process.env.SHOTS_DIR;
const CHAIN = JSON.parse(fs.readFileSync(process.env.FIXTURES ?? path.join(HERE, '..', 'test', 'fixtures', 'settlements.json'), 'utf8'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const BANNED = /\b(encrypt\w*|decrypt\w*|nullifiers?|commitments?|zero.?knowledge|zk|proofs?|shielded|hash(es)?|keccak\w*|wasm|signatures?|keyring|cryptograph\w*|merkle|witness)\b/i;

function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/app\//, '/');
    const file = path.join(SITE, rel === '/' ? 'index.html' : rel);
    if (!file.startsWith(SITE) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, base: `http://127.0.0.1:${server.address().port}/app/` })));
}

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
    const browser = await playwright[kind].launch();
    try {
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

      // A public wallet address, a foreign link and a damaged address are all refused
      await page.getByLabel('Amount', { exact: true }).fill('1,200');
      await page.getByRole('radio', { name: /My AnomaPay account/ }).check();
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

      // Who can see it: hidden things must be missing from the page, not just covered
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

      // Receipts: clean, with details, and edited by hand
      const open = async (href) => { const p = await context.newPage(); await p.goto(href); return p; };
      let r = await open(receipt);
      await r.getByRole('heading', { name: 'This receipt hasn’t been changed' }).waitFor();
      assert.ok(!(await r.locator('body').innerText()).includes('Example Client'));
      if (SHOTS) await r.screenshot({ path: path.join(SHOTS, `${prefix}-7-receipt.png`) });
      await r.close();
      r = await open(fullReceipt);
      await r.getByText('Example Client Ltd').waitFor();
      await r.close();
      const forged = await page.evaluate((href) => {
        const d = href.split('#receipt=')[1].split('.')[0];
        const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(d.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
        v.amount = '9200';
        const b = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        let h = 0x811c9dc5;
        for (let i = 0; i < b.length; i++) { h ^= b.charCodeAt(i); h = Math.imul(h, 0x01000193); }
        return `${href.split('#')[0]}#receipt=${b}.${(h >>> 0).toString(36)}`;
      }, receipt);
      r = await open(forged);
      await r.getByRole('heading', { name: 'This receipt was changed' }).waitFor();
      if (SHOTS) await r.screenshot({ path: path.join(SHOTS, `${prefix}-7-receipt-changed.png`) });
      await r.close();

      // A link cut short in a chat app
      r = await open(link.slice(0, -40));
      await r.getByRole('heading', { name: 'This invoice link is incomplete' }).waitFor();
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
      const bill = async (target) => {
        await page.getByRole('radio', { name: /My AnomaPay account/ }).check();
        await page.getByLabel(/request link or address/).fill(target);
        await page.getByTestId('create').click();
      };
      const go = page.getByRole('link', { name: 'Pay 1,200.00 USDC in AnomaPay' });

      // With an address, the page writes AnomaPay's request link itself: one button, account and amount filled in
      await bill(PAYEE);
      await page.getByTestId('open-as-client').click();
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
      await page.getByLabel('Amount', { exact: true }).fill('1,250');
      await bill(request);
      await page.locator('.field-error', { hasText: 'That link asks for 1200 USDC, and this invoice is for 1250 USDC.' }).waitFor();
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
        [CHAIN.deposit.receipt, /This is a public deposit, not a payment/],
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
      await browser.close();
      await new Promise((ok) => server.close(ok));
    }
  });
}

/** A withdrawal: the recorded deposit with the direction of its token transfer turned round. */
const withdrawal = structuredClone(CHAIN.deposit.receipt);
for (const log of withdrawal.logs) if (log.topics.length === 3) log.topics = [log.topics[0], log.topics[2], log.topics[1]];

for (const kind of BROWSERS) {
  test(`private or public, before or after the invoice, ${kind}`, async () => {
    const { server, base } = await serve();
    const browser = await playwright[kind].launch();
    try {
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
        await page.getByLabel(/request link or address/).fill('https://anomapay.app/');
        await page.getByTestId('create').click();
        await page.getByTestId('open-as-client').click();
        await page.getByTestId('mark-paid').click();

        const HOUR = 3_600_000;
        const PRIVATE = 'This payment is private.', PUBLIC = 'This payment is public.';
        const TOO_OLD = 'It can’t be the payment for this invoice.', UNPROVEN = 'This doesn’t show that it was for this invoice.';
        for (const [what, next, when, first, second, warns] of [
          ['private-before', CHAIN.private.receipt, -20 * HOUR, PRIVATE, TOO_OLD, [false, true]],
          ['private-after', CHAIN.private.receipt, 0, PRIVATE, UNPROVEN, [false, false]],
          ['public-before', withdrawal, -20 * HOUR, PUBLIC, TOO_OLD, [true, true]],
          ['public-after', withdrawal, 0, PUBLIC, UNPROVEN, [true, false]],
          // Earlier on the same day is still too old, and an unknown time is never taken for a good one.
          ['private-one-hour-before', CHAIN.private.receipt, -HOUR, PRIVATE, TOO_OLD, [false, true]],
          ['private-time-unknown', CHAIN.private.receipt, null, PRIVATE, 'We couldn’t read when it was made.', [false, true]],
          ['deposit-after', CHAIN.deposit.receipt, 0, 'This is a public deposit, not a payment.', 'The invoice still needs to be paid.', [true, true]],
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
      await browser.close();
      await new Promise((ok) => server.close(ok));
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
    const browser = await playwright[kind].launch();
    try {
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
      await browser.close();
      await new Promise((ok) => server.close(ok));
    }
  });
}

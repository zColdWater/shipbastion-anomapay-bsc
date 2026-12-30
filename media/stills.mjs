/**
 * Cover, gallery images (1280x720) and logo, made from the built page in ../docs.
 *   node media/stills.mjs
 * The screenshots are the real page. Only the cover adds a headline and labels around two of them.
 */
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..', 'docs');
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
const out = (name) => path.join(HERE, name);

const browser = await chromium.launch();
const options = { viewport: { width: 1280, height: 720 }, locale: 'en-GB', timezoneId: 'UTC' };
const page = await (await browser.newContext(options)).newPage();
const still = () => page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));

await page.goto(base);
await page.getByTestId('saved-empty').waitFor();
await still(); // the ink on the public copy is an animation
await page.screenshot({ path: out('image-1-create.png') });
await page.getByTestId('try-example').click();
await page.getByTestId('open-as-client').click();
await page.getByTestId('pay').click();
await page.getByRole('heading', { name: /who could see it/ }).waitFor();
await still();
await page.screenshot({ path: out('image-2-who-can-see-it.png') });

// Two copies of the same invoice for the cover, at twice the size so they stay sharp.
const big = await (await browser.newContext({ ...options, deviceScaleFactor: 2, storageState: await page.context().storageState() })).newPage();
await big.goto(page.url());
await big.getByTestId('paper').waitFor();
await big.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
const copy = async () => `data:image/png;base64,${(await big.getByTestId('paper').screenshot()).toString('base64')}`;
const after = await copy();
await big.getByLabel('Show an ordinary transfer instead').check();
await big.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
const before = await copy();

await page.locator('.viewer input[value=accountant]').check();
await page.getByTestId('open-receipt').click();
await page.getByRole('heading', { name: 'Amount, currency and account fit the payment code' }).waitFor();
await page.screenshot({ path: out('image-3-receipt.png') });

const LOGO = `<svg viewBox="0 0 28 28" width="100%" height="100%"><rect x="9" y="8" width="16" height="19" fill="#f7c6cf" stroke="#17204a" stroke-width="1.5"/><rect x="6" y="4.5" width="16" height="19" fill="#fbe88a" stroke="#17204a" stroke-width="1.5"/><rect x="3" y="1" width="16" height="19" fill="#fff" stroke="#17204a" stroke-width="1.5"/><rect x="6" y="6" width="10" height="3" fill="#17204a"/><rect x="6" y="12" width="6" height="3" fill="#17204a"/></svg>`;
await page.setContent(`<style>
  *{box-sizing:border-box;margin:0} body{width:1280px;height:720px;padding:40px 64px 0;background:#dfe5ec;color:#17204a;font-family:'Avenir Next','Segoe UI',system-ui,sans-serif;overflow:hidden}
  h1{font-size:58px;line-height:1.05;letter-spacing:-.025em;white-space:nowrap} .row{display:grid;grid-template-columns:1fr 1fr;gap:48px;margin-top:34px}
  h2{font-size:38px;line-height:1.2;margin-bottom:14px} img{width:100%;display:block}
</style><h1>Get paid without publishing your income</h1>
<div class="row"><div><h2>Ordinary payment</h2><img src="${before}"></div><div><h2>Through AnomaPay</h2><img src="${after}"></div></div>`);
await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
await page.screenshot({ path: out('cover.png') });

await page.setViewportSize({ width: 512, height: 512 });
await page.setContent(`<body style="margin:0;background:#dfe5ec;display:grid;place-items:center;height:512px"><div style="width:380px;height:380px">${LOGO}</div></body>`);
await page.screenshot({ path: out('logo.png') });

await browser.close();
await new Promise((ok) => server.close(ok));

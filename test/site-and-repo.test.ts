import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ANOMAPAY_SERVICE_URL } from '../dist/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');
const SUBPATH = '/any-repo-name/';

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

/** Serves docs/ the way GitHub Pages does: only under /<repo>/, and 404 at the domain root. */
async function withSubpathServer(run: (base: string) => Promise<void>): Promise<void> {
  const server = http.createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    const rel = url.startsWith(SUBPATH) ? url.slice(SUBPATH.length) || 'index.html' : null;
    const file = rel === null ? null : path.join(DOCS, rel);
    if (!file || !file.startsWith(DOCS) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}${SUBPATH}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('Static site in docs/', () => {
  it('loads every file it needs from a GitHub Pages subpath', async () => {
    assert.ok(fs.existsSync(path.join(DOCS, '.nojekyll')), 'docs/.nojekyll is missing');
    await withSubpathServer(async (base) => {
      const page = await fetch(base);
      assert.equal(page.status, 200);
      const html = await page.text();
      const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      const local = refs.filter((r) => !/^(https?:|data:|#|mailto:)/.test(r));
      assert.ok(local.some((r) => r.endsWith('.js')), 'index.html loads no script');
      for (const ref of local) {
        assert.ok(!ref.startsWith('/'), `${ref} is an absolute path and breaks under a subpath`);
        assert.equal((await fetch(new URL(ref, base))).status, 200, `${ref} does not load`);
      }

      // The script loads the WebAssembly file relative to its own address.
      const wasmRefs = local
        .filter((r) => r.endsWith('.js'))
        .flatMap((r) => {
          const code = fs.readFileSync(path.join(DOCS, r), 'utf8');
          return [...code.matchAll(/["'`]([^"'`\s]*\.wasm)["'`]/g)].map((m) => ({ script: r, wasm: m[1] }));
        })
        .filter(({ wasm }) => /-[\w-]{8}\.wasm$/.test(wasm));
      assert.ok(wasmRefs.length > 0, 'the built script does not reference the AnomaPay WebAssembly file');
      for (const { script, wasm } of wasmRefs) {
        assert.ok(!wasm.startsWith('/'), `${wasm} is an absolute path and breaks under a subpath`);
        const res = await fetch(new URL(path.basename(wasm), new URL(script, base)));
        assert.equal(res.status, 200, `${wasm} does not load`);
        assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString('hex'), '0061736d');
      }
    });
  });

  it('is built without "Pay from your wallet": no wallet request, no service address, no button', () => {
    const assets = path.join(DOCS, 'assets');
    const built = fs.readdirSync(assets).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(assets, f), 'utf8')).join('\n');
    const used = ['src/constants.ts', 'src/walletPayment.ts', 'web/src/components/PayFromWallet.tsx', 'web/src/lib/wallet.ts']
      .map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'))
      .join('\n');
    for (const text of [new URL(ANOMAPAY_SERVICE_URL).host, 'eth_requestAccounts', 'eth_sendTransaction', 'eth_signTypedData_v4', 'eip6963:requestProvider', 'Connect wallet']) {
      assert.ok(used.includes(text), `${text} is no longer how the wallet payment works, so this test checks nothing`);
      assert.equal(built.includes(text), false, `docs/ contains ${text}: build it without PAY_FROM_WALLET`);
    }
  });
});

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'LICENSES', '.secrets', 'coverage']);
const TEXT = /\.(ts|tsx|js|mjs|cjs|json|md|html|css|svg|txt|yml|yaml)$|^(LICENSE|\.gitignore|\.env[^/]*)$/;

function* textFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* textFiles(full);
    } else if (TEXT.test(entry.name)) {
      yield full;
    }
  }
}

const FORBIDDEN: Array<[string, RegExp]> = [
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['cloud or API key', /\b(AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9_-]{24,}|xox[abprs]-[A-Za-z0-9-]{10,})/],
  ['key or seed assigned in code', /\b(private_?key|mnemonic|seed_?phrase|api_?key|secret|password)["']?\s*[:=]\s*["'](0x)?[A-Za-z0-9+/ ]{24,}["']/i],
  ['home folder path', /\/(Users|home)\/(?!runner\b)[a-z][\w.-]+\//],
  ['e-mail address', /\b[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9-]+\.(com|net|org|io|dev|me|ai)\b/],
];

describe('Repository is safe to publish', () => {
  it('contains no keys, tokens, home folder paths or e-mail addresses', () => {
    const hits: string[] = [];
    for (const file of textFiles(ROOT)) {
      const rel = path.relative(ROOT, file);
      if (path.basename(file).startsWith('.env')) hits.push(`${rel}: environment file`);
      const text = fs.readFileSync(file, 'utf8');
      for (const [label, pattern] of FORBIDDEN) {
        if (pattern.test(text)) hits.push(`${rel}: ${label}`);
      }
    }
    assert.deepEqual(hits, []);
  });

  it('has the licence files the README points to, and no broken relative links', () => {
    for (const doc of ['README.md', 'THIRD_PARTY_NOTICES.md']) {
      const text = fs.readFileSync(path.join(ROOT, doc), 'utf8');
      const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1].split('#')[0]);
      for (const link of links.filter((l) => l && !/^https?:/.test(l))) {
        assert.ok(fs.existsSync(path.join(ROOT, link)), `${doc} links to missing file ${link}`);
      }
    }
    assert.match(fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8'), /^MIT License/);
  });
});

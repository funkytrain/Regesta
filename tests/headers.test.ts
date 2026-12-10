import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerSecurityHeaders } from '../src/server/headers.ts';

let app: FastifyInstance;

before(async () => {
  app = Fastify({ logger: false });
  registerSecurityHeaders(app);
  app.get('/page', async (_r, reply) => reply.type('text/html').send('<p>'));
  app.get('/saved', async (_r, reply) =>
    reply.type('text/html').header('content-security-policy', 'sandbox').send('<p>'));
  app.get('/data', async () => ({}));
  await app.ready();
});

after(() => app.close());

test('the pages of the application only run its own scripts', async () => {
  const policy = String((await app.inject({ url: '/page' })).headers['content-security-policy']);
  assert.match(policy, /default-src 'self'/);
  assert.doesNotMatch(policy.match(/script-src[^;]*/)![0], /'unsafe-|http/);
});

test('a saved web page keeps its own policy, which is stricter', async () => {
  const r = await app.inject({ url: '/saved' });
  assert.equal(r.headers['content-security-policy'], 'sandbox');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('what is not a page has none', async () => {
  const r = await app.inject({ url: '/data' });
  assert.equal(r.headers['content-security-policy'], undefined);
});

test('the interface asks nothing of other sites', () => {
  for (const file of readdirSync('src/web').filter((f) => /\.(html|css|js)$/.test(f))) {
    const text = readFileSync(join('src/web', file), 'utf8');
    assert.doesNotMatch(text, /(?:src|href)="https?:|url\(["']?https?:|@import|fetch\(["'`]https?:/, file);
  }
  const css = readFileSync('src/web/style.css', 'utf8');
  for (const [, font] of css.matchAll(/url\("\/(fonts\/[^"]+)"\)/g)) {
    assert.ok(readFileSync(join('src/web', font!)).length > 1000, font);
  }
});

test('.env is read, without overriding what is already set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'regesta-env-'));
  try {
    writeFileSync(join(dir, '.env'), 'REGESTA_ONE=file\nREGESTA_TWO=file\n');
    writeFileSync(
      join(dir, 'print.mts'),
      `import '${pathToFileURL(resolve('src/env.ts')).href}';
       console.log(process.env.REGESTA_ONE, process.env.REGESTA_TWO);`,
    );
    const run = () =>
      spawnSync(
        process.execPath,
        ['--import', pathToFileURL(resolve('node_modules/tsx/dist/esm/index.mjs')).href, 'print.mts'],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, REGESTA_TWO: 'shell' } },
      );
    assert.equal(run().stdout.trim(), 'file shell', run().stderr);
    rmSync(join(dir, '.env'));
    assert.equal(run().stdout.trim(), 'undefined shell', run().stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';

/** The viewer asks for pieces of a large PDF rather than for all of it. */

let app: FastifyInstance;
let bd: DatabaseSync;
let root: string;

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'regesta-range-'));
  writeFileSync(join(root, 'a.pdf'), '0123456789');

  bd = new DatabaseSync(':memory:');
  bd.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  bd.prepare("INSERT INTO setting (key, value) VALUES ('document_root', ?)").run(root);
  bd.prepare(
    "INSERT INTO document (path, name, bytes, hash, present) VALUES ('a.pdf', 'a.pdf', 10, 'h', 1)",
  ).run();

  app = Fastify({ logger: false });
  registerApi(app, { db: bd, thumbnailDir: '/tmp/no-usado', gramps: null });
  await app.ready();
});

after(async () => {
  await app.close();
  bd.close();
  rmSync(root, { recursive: true, force: true });
});

test('serves the piece that is asked for', async () => {
  const cases: Array<[string | undefined, number, string]> = [
    [undefined, 200, '0123456789'],
    ['bytes=2-4', 206, '234'],
    ['bytes=7-', 206, '789'],
    ['bytes=-2', 206, '89'],
    ['bytes=5-99', 206, '56789'],
    ['bytes=20-30', 416, ''],
  ];
  for (const [range, status, body] of cases) {
    const r = await app.inject({ method: 'GET', url: '/file/1', headers: range ? { range } : {} });
    assert.equal(r.statusCode, status, range);
    assert.equal(r.body, body, range);
  }
});

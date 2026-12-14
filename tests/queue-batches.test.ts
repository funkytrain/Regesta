import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import type { GrampsReader } from '../src/server/gramps.ts';

/**
 * Both queues come in batches, and what is skipped stays in them. Each batch
 * has to start where the previous one ended, whatever was decided meanwhile.
 */

let app: FastifyInstance;
let db: DatabaseSync;

/** Everybody in the tree is baptised in 1700. */
const gramps = {
  open: () => true,
  person: () => null,
  people: () => [],
  eventsWithPerson: () => [
    { event_id: 'E1', type: 'Baptism', type_code: 15, date: '1700', year: 1700, place: null, person_id: 'I1', person: 'Juan Garcia', citations: 0 },
  ],
} as unknown as GrampsReader;

beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: '/tmp/unused', gramps });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

function add(status: string, confidence: number, year: number | null): number {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM document').get() as { n: number }).n;
  const id = Number(
    db.prepare("INSERT INTO document (path, name, bytes, hash) VALUES (?, 'x', 1, ?)").run(`${n}`, `${n}`)
      .lastInsertRowid,
  );
  db.prepare(
    "INSERT INTO suggestion (document_id, record_type, name, year, confidence, status) VALUES (?, 'baptism', 'JUAN GARCIA', ?, ?, ?)",
  ).run(id, year, confidence, status);
  return id;
}

const get = async (url: string) => JSON.parse((await app.inject({ method: 'GET', url })).body);

/** Goes through a whole queue without deciding on anything. */
async function skipAll(url: string, key: string, limit: number): Promise<number[]> {
  const seen: number[] = [];
  for (let i = 0; i < 50; i++) {
    const after = seen.length ? `&after=${seen.at(-1)}` : '';
    const { results } = await get(`${url}?limit=${limit}${after}`);
    if (results.length === 0) return seen;
    seen.push(...results.map((r: Record<string, number>) => r[key]!));
  }
  throw new Error('the queue never ends');
}

describe('review queue in batches', () => {
  test('skipping everything goes through it once, in order', async () => {
    // Ties in reliability and year, and records with no year, all at once.
    for (const [confidence, year] of [
      [0.5, 1700], [0.9, null], [0.9, 1800], [0.9, 1800], [0.5, null], [0.9, 1700], [0.7, 1650], [0.5, 1700],
    ] as const) add('pending', confidence, year);

    const whole = (await get('/api/review/queue?limit=50')).results.map((r: { id: number }) => r.id);
    assert.equal(whole.length, 8);
    for (const limit of [1, 2, 3, 8]) {
      assert.deepEqual(await skipAll('/api/review/queue', 'id', limit), whole, `by ${limit}`);
    }
  });

  test('deciding on some does not make it miss others', async () => {
    const ids = [1, 2, 3, 4, 5, 6].map(() => add('pending', 0.9, 1700));
    const first = (await get('/api/review/queue?limit=3')).results.map((r: { id: number }) => r.id);
    assert.deepEqual(first, ids.slice(0, 3));

    // Including the last one, which is where the next batch starts from.
    await app.inject({ method: 'POST', url: '/api/review/accept', payload: { documents: [ids[0], ids[2]] } });
    const next = await get(`/api/review/queue?limit=3&after=${ids[2]}`);
    assert.deepEqual(next.results.map((r: { id: number }) => r.id), ids.slice(3));
    assert.equal(next.total, 4, 'the one that was skipped still counts');
  });
});

describe('people queue in batches', () => {
  test('skipping everything goes through it once, in order', async () => {
    for (let i = 0; i < 5; i++) add('accepted', 0.9, 1700);
    const whole = (await get('/api/matches/queue?limit=50')).results.map((r: { document: number }) => r.document);
    assert.equal(whole.length, 5);
    for (const limit of [1, 2, 5]) {
      assert.deepEqual(await skipAll('/api/matches/queue', 'document', limit), whole, `by ${limit}`);
    }
  });

  test('linking some does not make it miss others', async () => {
    const ids = [1, 2, 3, 4].map(() => add('accepted', 0.9, 1700));
    await app.inject({
      method: 'POST',
      url: '/api/matches/accept',
      payload: { links: [{ document: ids[1], gramps_id: 'I1', name: 'Juan Garcia', role: 'subject' }] },
    });
    const next = await get(`/api/matches/queue?limit=2&after=${ids[1]}`);
    assert.deepEqual(next.results.map((r: { document: number }) => r.document), ids.slice(2));
    assert.equal(next.total, 3);
  });
});

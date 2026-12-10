import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { EVENT, type GrampsReader } from '../src/server/gramps.ts';

/** The list of what is missing: whole, and as a file to take to the archive. */

let app: FastifyInstance;
let db: DatabaseSync;

const event = (n: number, code: number, year: number, place: string | null) => ({
  event_id: `E${n}`, type: 'x', type_code: code, date: String(year), year, place,
  person_id: `I${n}`, person: `Person; ${n}`, citations: 0,
});

before(async () => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  const events = [
    ...Array.from({ length: 600 }, (_, i) => event(i, EVENT.BAPTISM, 1700 + (i % 100), 'Ayora')),
    event(1000, EVENT.MARRIAGE, 1750, null),
    event(1001, EVENT.BURIAL, 1760, 'Alcoy'),
  ];
  const gramps = {
    open: () => true, person: () => null, people: () => [], eventsWithPerson: () => events,
  } as unknown as GrampsReader;
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: '/tmp/unused', gramps });
  await app.ready();
});

after(async () => {
  await app.close();
  db.close();
});

test('nothing of what is missing is left out of the list', async () => {
  const r = (await app.inject({ url: '/api/gaps' })).json() as { total: number; gaps: unknown[] };
  assert.equal(r.gaps.length, 602);
  assert.equal(r.total, 602);
});

test('it can be downloaded, in the order of a visit', async () => {
  const r = await app.inject({ url: '/api/gaps/csv' });
  assert.match(String(r.headers['content-type']), /text\/csv/);
  assert.match(String(r.headers['content-disposition']), /regesta-missing-.*\.csv/);

  const lines = r.body.trim().split('\r\n');
  assert.equal(lines.length, 603);
  assert.match(lines[0]!, /Place;Record to find;Year/);
  assert.match(lines[1]!, /^Alcoy;burial;1760;1760;"Person; 1001";I1001;/);
  assert.match(lines[2]!, /^Ayora;baptism;1700;/);
  assert.match(lines.at(-1)!, /^;marriage;1750;/, 'the ones with no place go last');
});

test('it can be narrowed to one kind of record', async () => {
  const r = await app.inject({ url: '/api/gaps/csv?type=marriage' });
  assert.equal(r.body.trim().split('\r\n').length, 2);
});

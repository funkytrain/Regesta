import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Fastify from 'fastify';
import { registerApi } from '../src/server/api.js';
import { openDb } from '../src/server/db.js';
import { documentsCsv, documentText } from '../src/server/export.js';

test('the person an older record held is moved over once, and exported', () => {
  const dir = mkdtempSync(join(tmpdir(), 'regesta-links-'));
  const path = join(dir, 'regesta.db');

  let db = openDb(path);
  const id = Number(
    db
      .prepare("INSERT INTO document (path, name, hash, bytes) VALUES ('a.pdf', 'a.pdf', 'h', 1)")
      .run().lastInsertRowid,
  );
  db.prepare("INSERT INTO description (document_id, gramps_id) VALUES (?, 'I0001')").run(id);
  db.close();

  db = openDb(path);
  const linked = () => db.prepare('SELECT COUNT(*) AS n FROM document_person').get() as { n: number };
  assert.equal(linked().n, 1);
  assert.match(documentsCsv(db), /I0001/);
  assert.match(documentText(db, id)!, /In Gramps:\s+I0001 \[I0001\]/);

  // Removed afterwards, it must not come back at the next start.
  db.exec('DELETE FROM document_person');
  db.close();
  db = openDb(path);
  assert.equal(linked().n, 0);

  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('people who are not in the tree, and both spouses, are exported too', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO document (id, path, name, hash, bytes) VALUES (1, 'a.pdf', 'a.pdf', 'h', 1);
    INSERT INTO suggestion (document_id, name, name_2) VALUES (1, 'JUAN PEREZ', 'ANA LOPEZ');
    INSERT INTO person (id, gramps_id, name) VALUES (1, 'I0001', 'Juan Perez'), (2, NULL, 'Un Testigo');
    INSERT INTO document_person (document_id, person_id) VALUES (1, 1), (1, 2);
  `);

  const [header, row] = documentsCsv(db).split('\r\n').map((l) => l.split(';'));
  const column = (name: string) => row![header!.findIndex((h) => h.endsWith(name))];
  assert.equal(column('Linked people'), 'Juan Perez [I0001] | Un Testigo');
  assert.equal(column('Gramps id'), 'I0001');
  assert.equal(column('People'), 'JUAN PEREZ / ANA LOPEZ');

  const text = documentText(db, 1)!;
  assert.match(text, /In Gramps:\s+Juan Perez \[I0001\]/);
  assert.match(text, /Linked person:\s+Un Testigo/);
  assert.match(text, /People:\s+JUAN PEREZ \/ ANA LOPEZ/);
  assert.doesNotMatch(text, /null/);

  // What was described overrides what was read, even if it is no one.
  db.exec("INSERT INTO description (document_id, people) VALUES (1, '')");
  assert.doesNotMatch(documentsCsv(db), /ANA LOPEZ/);
  db.close();
});

test('the years covered reach the current one, whichever it is', async () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO document (id, path, name, hash, bytes) VALUES (1, 'a', 'a', 'a', 1), (2, 'b', 'b', 'b', 1);
    INSERT INTO suggestion (document_id, year) VALUES (1, 1750), (2, 2031);
  `);
  const app = Fastify({ logger: false });
  mock.timers.enable({ apis: ['Date'], now: new Date('2031-06-01') });
  try {
    registerApi(app, { db, thumbnailDir: 'unused' });
    const { range } = (await app.inject({ url: '/api/summary' })).json();
    assert.deepEqual(range, { first_year: 1750, last_year: 2031 });
  } finally {
    mock.timers.reset();
    await app.close();
    db.close();
  }
});

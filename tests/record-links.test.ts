import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDb, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';
import { index } from '../src/indexer/indexer.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';
// @ts-expect-error - browser module in plain JavaScript, no types
import { buildCitation } from '../src/web/citation.js';
import { DEMO_PROFILE, describeDemo, writeDemoArchive, type DemoLanguage } from '../src/demo/archive.ts';

/**
 * The archive made up for trying the program out. It is only worth having if
 * it shows what the program does: so it is read the way a person's archive
 * is, and the things it is there to show have to be found.
 */

for (const language of ['es', 'en'] as DemoLanguage[]) {
  describe(`the demo archive in ${language === 'es' ? 'Spanish' : 'English'}`, () => {
    let home: string;
    let db: DB;
    let app: FastifyInstance;
    let written = 0;

    before(async () => {
      home = mkdtempSync(join(tmpdir(), 'regesta-demo-'));
      setProfile(loadProfileFrom(join(process.cwd(), 'profiles', `${DEMO_PROFILE[language]}.json`)));
      written = await writeDemoArchive(join(home, 'archive'), language);
      db = openDb(join(home, 'regesta.db'));
      await index(db, { root: join(home, 'archive'), thumbnailDir: join(home, 'thumbnails'), thumbnails: false });
      describeDemo(db, language);
      app = Fastify({ logger: false });
      registerApi(app, { db, thumbnailDir: join(home, 'thumbnails'), gramps: null });
      await app.ready();
    });

    after(async () => {
      setProfile(null);
      await app.close();
      db.close();
      rmSync(home, { recursive: true, force: true });
    });

    test('every file is indexed', () => {
      const n = (db.prepare('SELECT COUNT(*) AS n FROM document WHERE present = 1').get() as { n: number }).n;
      assert.equal(n, written);
    });

    test('there is exactly one duplicate to find', () => {
      const groups = db
        .prepare('SELECT hash FROM document WHERE present = 1 GROUP BY hash HAVING COUNT(*) > 1')
        .all();
      assert.equal(groups.length, 1);
    });

    test('names are read, and part of them wait in the review queue', () => {
      const read = (db.prepare("SELECT COUNT(*) AS n FROM suggestion WHERE record_type IS NOT NULL AND record_type <> 'unknown'").get() as { n: number }).n;
      const pending = (db.prepare("SELECT COUNT(*) AS n FROM suggestion WHERE status = 'pending'").get() as { n: number }).n;
      assert.ok(read >= 8, `only ${read} read`);
      assert.ok(pending >= 4, `only ${pending} to review`);
      // What the home screen counts as waiting for a decision.
      const doubtful = (db.prepare("SELECT COUNT(*) AS n FROM suggestion WHERE status = 'pending' AND confidence < 0.9").get() as { n: number }).n;
      assert.ok(doubtful >= 2, `only ${doubtful} doubtful`);
    });

    test('the described documents come with everything a citation needs', async () => {
      const described = db.prepare('SELECT document_id AS id FROM description').all() as Array<{ id: number }>;
      assert.equal(described.length, 4);
      for (const { id } of described) {
        const record = (await app.inject({ method: 'GET', url: `/api/document/${id}` })).json();
        const c = buildCitation(record, language, new Date('2026-12-19T00:00:00Z'));
        assert.deepEqual(c.missing, [], record.name);
        assert.match(c.text, language === 'es' ? /Consultado el julio de 2024\./ : /Accessed July 2024\./);
      }
    });

    test('the family can be followed from document to document', () => {
      // The surname that links the marriage, the baptisms and the burial.
      const surname = language === 'es' ? 'SOLER' : 'MARLOWE';
      const n = (db.prepare('SELECT COUNT(*) AS n FROM document WHERE UPPER(name) LIKE ?').get(`%${surname}%`) as { n: number }).n;
      assert.ok(n >= 8, `${n} documents with ${surname}`);
    });

    test('a text and a PDF are there to be searched inside', () => {
      const kinds = db
        .prepare("SELECT extension FROM document WHERE extension IN ('.pdf', '.txt')")
        .all()
        .map((r) => (r as { extension: string }).extension)
        .sort();
      assert.deepEqual(kinds, ['.pdf', '.txt']);
    });
  });
}

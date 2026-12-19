import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import {
  bundledProfiles,
  chooseProfile,
  previewChange,
  profileSource,
  savedProfile,
  useSavedProfile,
} from '../src/server/profile-setting.ts';
import { loadProfileFrom, profile, profileEpoch, setProfile } from '../src/indexer/profile.ts';
import { matchKey, parseName } from '../src/indexer/filename-parser.ts';
import { readSetting } from '../src/server/db.ts';

/**
 * Choosing the archive profile from Settings. The files are invented: it is
 * what a change does to the readings and the keys that is under test.
 */

let db: DatabaseSync;
let app: FastifyInstance;
const originalEnv = process.env.REGESTA_PROFILE;

const use = (id: string) => setProfile(loadProfileFrom(join(process.cwd(), 'profiles', `${id}.json`)));

function addDocument(name: string, status: 'pending' | 'accepted'): number {
  const id = Number(
    db
      .prepare('INSERT INTO document (path, name, bytes, hash, present) VALUES (?, ?, 1, ?, 1)')
      .run(name, name, name).lastInsertRowid,
  );
  const n = parseName(name);
  db.prepare(
    `INSERT INTO suggestion (document_id, record_type, name, name_2, place, year, end_year, page,
                             confidence, warnings, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, n.recordType, n.name, n.secondName, n.place, n.year, n.endYear, n.page, n.confidence,
    JSON.stringify(n.warnings), status,
  );
  return id;
}

const suggestionOf = (id: number) => {
  const row = db.prepare('SELECT record_type, name, status FROM suggestion WHERE document_id = ?').get(id);
  return row ? { ...row } as { record_type: string; name: string | null; status: string } : undefined;
};

before(async () => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: '/tmp/unused', gramps: null });
  await app.ready();
});

beforeEach(() => {
  delete process.env.REGESTA_PROFILE;
  db.exec('DELETE FROM suggestion; DELETE FROM document; DELETE FROM person; DELETE FROM place; DELETE FROM setting;');
  use('es-parish');
});

after(async () => {
  setProfile(null);
  if (originalEnv === undefined) delete process.env.REGESTA_PROFILE;
  else process.env.REGESTA_PROFILE = originalEnv;
  await app.close();
  db.close();
});

describe('the profiles on offer', () => {
  test('the bundled ones are listed, the one in daily use first', () => {
    const list = bundledProfiles();
    assert.deepEqual(
      list.map((p) => p.id),
      ['es-parish', 'ca-parish', 'en-parish', 'pt-parish'],
    );
    assert.deepEqual(list.map((p) => p.tested), [true, false, false, false]);
  });
});

describe('where the profile in use comes from', () => {
  test('nothing saved: the default, or the variable when there is one', () => {
    assert.equal(profileSource(db), 'default');
    process.env.REGESTA_PROFILE = 'en-parish';
    assert.equal(profileSource(db), 'env');
  });

  test('what is saved wins over the variable', () => {
    process.env.REGESTA_PROFILE = 'es-parish';
    chooseProfile(db, 'en-parish');
    assert.equal(profileSource(db), 'setting');
    assert.equal(profile().id, 'en-parish');
  });

  test('on starting, the saved profile is put in use', () => {
    db.prepare("INSERT INTO setting (key, value) VALUES ('profile', 'pt-parish')").run();
    assert.equal(useSavedProfile(db), 'pt-parish');
    assert.equal(profile().id, 'pt-parish');
  });

  test('a saved value that names no bundled profile is ignored, never read as a path', () => {
    for (const bad of ['../profiles/es-parish', '/etc/passwd', 'nope', '']) {
      db.prepare("INSERT OR REPLACE INTO setting (key, value) VALUES ('profile', ?)").run(bad);
      assert.equal(savedProfile(db), null, bad);
      assert.equal(useSavedProfile(db), null, bad);
    }
    assert.equal(profile().id, 'es-parish');
  });
});

describe('changing the profile', () => {
  test('looking at what would change writes nothing', () => {
    const pending = addDocument('BAUTISMO ANA GIL 1700.jpg', 'pending');
    const before = suggestionOf(pending);
    const epoch = profileEpoch();

    const change = previewChange(db, 'en-parish');

    assert.ok(change && change.readings >= 1);
    assert.deepEqual(suggestionOf(pending), before);
    assert.equal(readSetting(db, 'profile'), null);
    assert.equal(profile().id, 'es-parish');
    // It is not a change of profile: what was worked out is still good.
    assert.equal(profileEpoch(), epoch);
  });

  test('pending readings are read again, what was decided is not touched', () => {
    const pending = addDocument('BAUTISMO ANA GIL 1700.jpg', 'pending');
    const accepted = addDocument('BAUTISMO LUIS GIL 1701.jpg', 'accepted');
    assert.equal(suggestionOf(pending)?.record_type, 'baptism');

    const change = chooseProfile(db, 'en-parish');

    assert.ok(change && change.readings >= 1);
    assert.notEqual(suggestionOf(pending)?.record_type, 'baptism');
    assert.deepEqual(suggestionOf(accepted), { record_type: 'baptism', name: 'LUIS GIL', status: 'accepted' });
    assert.equal(readSetting(db, 'profile'), 'en-parish');
  });

  test('the match keys of people and places follow the profile, the names do not', () => {
    // The Spanish rules fold Z into S; the English ones do not.
    assert.equal(matchKey('ZACK'), matchKey('SACK'));
    db.prepare('INSERT INTO person (name, match_key) VALUES (?, ?)').run('ZACK', matchKey('ZACK'));
    db.prepare('INSERT INTO place (name, match_key) VALUES (?, ?)').run('ZAMORA', matchKey('ZAMORA'));

    const change = chooseProfile(db, 'en-parish');

    assert.ok(change && change.people === 1);
    const person = db.prepare('SELECT name, match_key FROM person').get() as { name: string; match_key: string };
    assert.equal(person.name, 'ZACK');
    assert.equal(person.match_key, matchKey('ZACK'));
    assert.notEqual(person.match_key, 'SACK');
  });

  test('a profile that does not exist is refused and nothing is saved', () => {
    assert.equal(chooseProfile(db, '../es-parish'), null);
    assert.equal(chooseProfile(db, 'nope'), null);
    assert.equal(previewChange(db, 'nope'), null);
    assert.equal(readSetting(db, 'profile'), null);
    assert.equal(profile().id, 'es-parish');
  });

  test('changing makes what depends on the profile be worked out again', () => {
    const epoch = profileEpoch();
    chooseProfile(db, 'en-parish');
    assert.ok(profileEpoch() > epoch);
  });
});

describe('the API', () => {
  test('lists the profiles and the one in use', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/profiles' });
    const body = r.json();
    assert.equal(r.statusCode, 200);
    assert.equal(body.active.id, 'es-parish');
    assert.equal(body.active.source, 'default');
    assert.equal(body.active.bundled, true);
    assert.equal(body.profiles.length, 4);
  });

  test('previews and changes it', async () => {
    addDocument('BAUTISMO ANA GIL 1700.jpg', 'pending');
    const preview = await app.inject({ method: 'POST', url: '/api/profile/preview', payload: { id: 'en-parish' } });
    assert.equal(preview.statusCode, 200);
    assert.ok(preview.json().readings >= 1);

    const put = await app.inject({ method: 'PUT', url: '/api/profile', payload: { id: 'en-parish' } });
    assert.equal(put.statusCode, 200);
    const after = (await app.inject({ method: 'GET', url: '/api/profiles' })).json();
    assert.equal(after.active.id, 'en-parish');
    assert.equal(after.active.source, 'setting');
  });

  test('refuses what is not a bundled profile', async () => {
    for (const id of ['nope', '../es-parish', '']) {
      const r = await app.inject({ method: 'PUT', url: '/api/profile', payload: { id } });
      assert.equal(r.statusCode, 400, id);
    }
  });
});

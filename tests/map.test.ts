import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDb, type DB } from '../src/server/db.ts';
import { registerApi } from '../src/server/api.ts';
import { GrampsReader } from '../src/server/gramps.ts';
import { index } from '../src/indexer/indexer.ts';
import { pendingTexts, readText } from '../src/indexer/text-reader.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';
import { DEMO_PROFILE, describeDemo, writeDemoArchive, type DemoLanguage } from '../src/demo/archive.ts';
import { writeDemoTree } from '../src/demo/tree.ts';
// @ts-expect-error - browser module in plain JavaScript, no types
import { layout } from '../src/web/map-layout.js';

/** What the demo archive and its tree have to say of each other. */

const WHO = {
  es: { gaspar: 'Gaspar Vidal', pedro: 'Pedro Soler', ana: 'Ana Miró', rosa: 'Rosa Soler', isabel: 'Isabel Vidal', wedding: /MATRIMONIO PEDRO/, place: 'Valverde' },
  en: { gaspar: 'Gaspard Ward', pedro: 'Peter Marlowe', ana: 'Anne Hale', rosa: 'Rose Marlowe', isabel: 'Isabel Ward', wedding: /MARRIAGE PETER/, place: 'Marlow Green' },
};

for (const language of ['es', 'en'] as DemoLanguage[]) {
  describe(`the map of the demo in ${language}`, () => {
    const who = WHO[language];
    let home: string;
    let db: DB;
    let app: FastifyInstance;
    let gramps: GrampsReader;

    before(async () => {
      home = mkdtempSync(join(tmpdir(), 'regesta-map-'));
      setProfile(loadProfileFrom(join(process.cwd(), 'profiles', `${DEMO_PROFILE[language]}.json`)));
      await writeDemoArchive(join(home, 'archive'), language);
      db = openDb(join(home, 'regesta.db'));
      await index(db, { root: join(home, 'archive'), thumbnailDir: join(home, 'thumbnails'), thumbnails: false });
      for (const t of pendingTexts(db)) await readText(db, join(home, 'archive'), t);
      describeDemo(db, language);
      writeDemoTree(join(home, 'tree.db'), language);
      gramps = new GrampsReader(join(home, 'tree.db'));
      app = Fastify({ logger: false });
      registerApi(app, { db, thumbnailDir: join(home, 'thumbnails'), gramps });
      await app.ready();
    });

    after(async () => {
      setProfile(null);
      await app.close();
      gramps.close();
      db.close();
      rmSync(home, { recursive: true, force: true });
    });

    const get = async (url: string) => {
      const r = await app.inject({ url });
      return { code: r.statusCode, body: JSON.parse(r.body) };
    };
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
    const findings = async () => (await get('/api/map/findings')).body;
    const idOf = (name: string): string => gramps.people().find((p) => p.name === name)!.gramps_id;
    const around = async (name: string) => (await get(`/api/map/around?person=${idOf(name)}`)).body;
    const names = (people: Array<{ name: string }>) => people.map((p) => p.name).sort();

    test('the witness of one wedding is found again with the same couple', async () => {
      const { together } = await findings();
      assert.equal(together.total, 1);
      assert.deepEqual(names(together.list[0].people), [who.ana, who.gaspar, who.pedro].sort());
      // Whom the tree does not explain goes first.
      assert.equal(together.list[0].people[0].name, who.gaspar);
      // The copy of the wedding is the same document, and does not count twice.
      assert.deepEqual(together.list[0].documents.map((d: { year: number }) => d.year), [1599, 1601, 1625]);
      assert.equal(together.list[0].doubtful, false);
    });

    test('a study of the family is no coincidence', async () => {
      const { together } = await findings();
      const retype = db.prepare('UPDATE description SET record_type = ? WHERE document_id = ?');
      const [wedding] = together.list[0].documents;
      retype.run('research', wedding.id);
      assert.equal((await findings()).together.list[0].documents.length, 2);
      retype.run('marriage', wedding.id);
    });

    test('whoever is named where the tree does not place them', async () => {
      const { places } = await findings();
      assert.deepEqual(places.list.map((p: { person: { name: string } }) => p.person.name), [who.rosa]);
    });

    test('around a person: their documents, who else is in them, and their kinship', async () => {
      const map = await around(who.gaspar);
      assert.equal(map.nodes.filter((n: { ring: number }) => n.ring === 1).length, 3);
      const kin = Object.fromEntries(map.nodes.map((n: { label: string; kin: string }) => [n.label, n.kin]));
      assert.equal(kin[who.pedro], null);
      assert.equal(kin[who.isabel], 'child');
      // What the card of each says.
      const doc = map.nodes.find((n: { label: string }) => who.wedding.test(n.label));
      assert.ok(doc.names.includes(who.pedro) && doc.abstract && doc.place);
      assert.equal(map.center.documents, 3);
      const first = map.lines.find((l: { from: string }) => l.from === map.center.key);
      assert.equal(first.linked, false);
      assert.ok(first.why.length > 0);
      assert.ok(first.excerpt.includes(who.gaspar));
    });

    test('the role is known for whom the file name is about, and not for who is only named', async () => {
      const roleIn = async (name: string) => {
        const { check } = await around(name);
        return check.find((c: { node: { label: string } }) => who.wedding.test(c.node.label)).role;
      };
      assert.equal(await roleIn(who.pedro), 'spouse');
      assert.equal(await roleIn(who.gaspar), null);
    });

    test('around a document and a place', async () => {
      const map = await around(who.gaspar);
      const doc = map.nodes.find((n: { label: string }) => who.wedding.test(n.label));
      const wedding = (await get(`/api/map/around?document=${doc.id}`)).body;
      assert.equal(wedding.nodes.filter((n: { ring: number; kind: string }) => n.ring === 1 && n.kind === 'person').length, 5);
      const place = (await get(`/api/map/around?place=${encodeURIComponent(who.place)}`)).body;
      assert.ok(place.nodes.some((n: { label: string }) => n.label === who.gaspar));
    });

    test('nothing is drawn from or to what is not there', async () => {
      for (const map of [await around(who.gaspar), await around(who.pedro)]) {
        const keys = new Set([map.center, ...map.nodes].map((n: { key: string }) => n.key));
        for (const l of map.lines) assert.ok(keys.has(l.from) && keys.has(l.to), `${l.from} ${l.to}`);
        const { at } = layout([map.center, ...map.nodes], map.lines);
        const spots = [...at.values()].map((p: { x: number; y: number }) => `${p.x} ${p.y}`);
        assert.equal(new Set(spots).size, keys.size, 'two on the same spot');
      }
    });

    test('what does not fit in the drawing is listed, and still to be checked', async () => {
      // Twenty more documents naming him than the three of the demo.
      const add = db.prepare(
        "INSERT INTO document (path, name, bytes, hash) VALUES (?, ?, 1, ?) RETURNING id",
      );
      const note = db.prepare('INSERT INTO entry (document_id, notes) VALUES (?, ?)');
      const added = Array.from({ length: 20 }, (_, i) => {
        const { id } = add.get(`extra/${i}`, `extra ${i}`, `extra ${i}`) as { id: number };
        note.run(id, `${who.gaspar}.`);
        return id;
      });

      try {
        const map = await around(who.gaspar);
        const keys = new Set(map.nodes.map((n: { key: string }) => n.key));
        assert.equal(map.nodes.filter((n: { ring: number }) => n.ring === 1).length, 14);
        const left = map.left.filter((n: { kind: string }) => n.kind === 'document');
        assert.equal(left.length, 9);
        assert.ok(left.every((n: { id: string }) => !keys.has(`d${n.id}`)), 'drawn and left out at once');
        // Deduced, and to be judged, whether drawn or not.
        assert.equal(map.check.length, 23);
        // Asked for, all of it is drawn.
        const full = (await get(`/api/map/around?person=${idOf(who.gaspar)}&all=1`)).body;
        assert.equal(full.nodes.filter((n: { ring: number }) => n.ring === 1).length, 23);
        assert.deepEqual(full.left, []);
      } finally {
        const remove = db.prepare('DELETE FROM document WHERE id = ?');
        for (const id of added) remove.run(id);
      }
    });

    test('what ties two people: the shortest chain, and others', async () => {
      const path = async (a: string, b: string) => get(`/api/map/path?from=${idOf(a)}&to=${idOf(b)}`);
      const { body } = await path(who.gaspar, who.pedro);
      assert.equal(body.kin, null);
      // One for each document they share, none of them twice.
      assert.deepEqual(body.routes.map((r: object[]) => r.length), [1, 1, 1]);
      assert.equal(new Set(body.routes.flat().map((s: { document: { id: number } }) => s.document.id)).size, 3);

      // Never in the same document: through somebody who is in both.
      const joan = gramps.people().find((p) => p.gramps_id === 'I0004')!.name;
      const far = (await path(joan, who.isabel)).body.routes[0];
      assert.equal(far.length, 2);
      assert.equal(far[0].from.name, joan);
      assert.equal(far[0].to.id, far[1].from.id);
      assert.equal(far[1].to.name, who.isabel);

      // Two centuries apart, nothing does.
      assert.deepEqual((await path(who.pedro, who.rosa)).body.routes, []);
      assert.equal((await path(who.pedro, who.pedro)).code, 404);
      assert.equal((await get('/api/map/path?from=I9999&to=I0000')).code, 404);
    });

    test('ruling out and linking change the map', async () => {
      const id = idOf(who.gaspar);
      const lines = async () => {
        const map = await around(who.gaspar);
        return map.lines.filter((l: { from: string }) => l.from === map.center.key);
      };
      const doc = Number((await lines())[0].to.slice(1));
      await post('/api/matches/reject', { document: doc, gramps_ids: [id] });
      assert.equal((await lines()).length, 2);
      await post('/api/matches/reject', { document: doc, gramps_ids: [id], undo: true });
      assert.equal((await lines()).length, 3);

      await post('/api/matches/accept', {
        links: [{ document: doc, gramps_id: id, name: who.gaspar, role: 'witness', certainty: 'certain' }],
      });
      const linked = (await lines()).filter((l: { linked: boolean }) => l.linked);
      assert.deepEqual(linked.map((l: { to: string }) => l.to), [`d${doc}`]);
      assert.match(linked[0].excerpt, new RegExp(who.gaspar), 'the passage is still shown');
      assert.ok((await findings()).unlinked.list.every((x: { document: { id: number } }) => x.document.id !== doc));
    });

    test('what does not exist is said', async () => {
      assert.equal((await get('/api/map/around?person=I9999')).code, 404);
      assert.equal((await get('/api/map/around?document=999')).code, 404);
      assert.equal((await get('/api/map/around')).code, 404);
    });
  });
}

test('without a tree there is no map', async () => {
  const db = openDb(':memory:');
  const app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: 'none', gramps: null });
  assert.equal((await app.inject({ url: '/api/map/findings' })).statusCode, 503);
  await app.close();
  db.close();
});

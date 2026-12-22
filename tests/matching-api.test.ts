import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import type { GrampsReader } from '../src/server/gramps.ts';

/**
 * The match queue and accepting from it.
 *
 * What needs protecting here is not the matching itself -- that lives in
 * matching.ts and has its own tests -- but the rules of the API: that
 * accepting creates the entry that was missing, that what is already linked
 * is not offered again, and that an unreviewed record never enters the
 * queue.
 */

let app: FastifyInstance;
let bd: DatabaseSync;

/** Fake tree with two baptised people and one marriage. */
const gramps = {
  open: () => true,
  person: () => null,
  eventsWithPerson: () => [
    { event_id: 'E1', type: 'Bautismo', type_code: 15, date: '1681', year: 1681, place: null, person_id: 'I1', person: 'Abelardo Martinez Molto', citations: 0 },
    { event_id: 'E2', type: 'Bautismo', type_code: 15, date: '1750', year: 1750, place: null, person_id: 'I2', person: 'Adela Serrano Sanchez', citations: 0 },
    { event_id: 'E3', type: 'Matrimonio', type_code: 1, date: '1894', year: 1894, place: null, person_id: 'I3', person: 'Jose Campos Alvarez', citations: 0 },
    { event_id: 'E3', type: 'Matrimonio', type_code: 1, date: '1894', year: 1894, place: null, person_id: 'I4', person: 'Bernardina Rodriguez Piñol', citations: 0 },
  ],
} as unknown as GrampsReader;

before(async () => {
  bd = new DatabaseSync(':memory:');
  bd.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  app = Fastify({ logger: false });
  registerApi(app, { db: bd, thumbnailDir: '/tmp/no-usado', gramps });
  await app.ready();
});

after(async () => {
  await app.close();
  bd.close();
});

/** Documento con su ficha ya revisada, que es lo que entra en la queue. */
function document(
  name: string,
  person: string,
  year: number | null,
  recordType: string,
  opciones: { person2?: string; status?: string } = {},
): number {
  const id = Number(
    bd
      .prepare('INSERT INTO document (path, name, bytes, hash, present) VALUES (?, ?, ?, ?, 1)')
      .run(`c/${name}`, name, 1, `h-${name}`).lastInsertRowid,
  );
  bd.prepare(
    'INSERT INTO suggestion (document_id, record_type, name, name_2, year, confidence, status) VALUES (?, ?, ?, ?, ?, 0.9, ?)',
  ).run(id, recordType, person, opciones.person2 ?? null, year, opciones.status ?? 'accepted');
  return id;
}

const queue = async (query = '') => {
  const r = await app.inject({ method: 'GET', url: `/api/matches/queue${query}` });
  return { code: r.statusCode, data: JSON.parse(r.body) };
};

const aceptar = (links: unknown) =>
  app.inject({ method: 'POST', url: '/api/matches/accept', payload: { links } as any });

const aceptarSeguras = () =>
  app.inject({ method: 'POST', url: '/api/matches/accept-certain' });

describe('queue de matches', () => {
  test('proposes the tree person when the name and the year fit', async () => {
    const id = document('baptism-abelardo.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');
    const { code, data } = await queue();

    assert.equal(code, 200);
    const row = data.results.find((r: any) => r.document === id);
    assert.ok(row, 'the document must be in the queue');
    assert.equal(row.role, 'subject', 'el role se deduce del record');
    assert.equal(row.people[0].candidates[0].gramps_id, 'I1');
    assert.equal(row.people[0].candidates[0].certainty, 'certain');
  });

  test('an unreviewed record enters the queue, marked and never certain', async () => {
    const id = document('sin-revisar.jpg', 'ADELA SERRANO SANCHEZ', 1750, 'baptism', {
      status: 'pending',
    });
    const { data } = await queue();
    const row = data.results.find((r: any) => r.document === id);
    assert.ok(row, 'the unreviewed record is offered');
    assert.equal(row.unreviewed, true);
    assert.equal(row.people[0].candidates[0].gramps_id, 'I2');
    assert.equal(row.people[0].candidates[0].certainty, 'probable');
  });

  test('the bulk link leaves unreviewed records alone', async () => {
    const id = document('sin-revisar-2.jpg', 'ADELA SERRANO SANCHEZ', 1750, 'baptism', {
      status: 'pending',
    });
    await aceptarSeguras();
    const { data } = await queue();
    assert.ok(data.results.some((r: any) => r.document === id), 'still waiting');
  });

  test('a record with no year is offered by name, as probable and apart from the bulk link', async () => {
    const id = document('sin-ano.jpg', 'ABELARDO MARTINEZ MOLTO', null, 'baptism');
    const { data } = await queue();
    const row = data.results.find((r: any) => r.document === id);
    assert.ok(row, 'the undated record is offered');
    assert.equal(row.year, null);
    const c = row.people[0].candidates[0];
    assert.equal(c.gramps_id, 'I1');
    assert.notEqual(c.certainty, 'certain');

    await aceptarSeguras();
    const after = await queue();
    assert.ok(after.data.results.some((r: any) => r.document === id), 'still waiting');
  });

  test('a record with no year and of a type with no events is not offered', async () => {
    const id = document('sin-ano-censo.jpg', 'ABELARDO MARTINEZ MOLTO', null, 'census');
    const { data } = await queue();
    assert.equal(data.results.some((r: any) => r.document === id), false);
  });

  test('a rejected reading never enters the queue', async () => {
    const id = document('rechazado.jpg', 'ADELA SERRANO SANCHEZ', 1750, 'baptism', {
      status: 'rejected',
    });
    const { data } = await queue();
    assert.equal(data.results.some((r: any) => r.document === id), false);
  });

  test('a name absent from the tree produces no row', async () => {
    const id = document('unknown.jpg', 'NADIE DE ESTE MUNDO', 1700, 'baptism');
    const { data } = await queue();
    assert.equal(data.results.some((r: any) => r.document === id), false);
  });

  test('both spouses are proposed together', async () => {
    const id = document('boda.jpg', 'JOSE CAMPOS ALVAREZ', 1894, 'marriage', {
      person2: 'BERNARDINA RODRIGUEZ PIÑOL',
    });
    const { data } = await queue();
    const row = data.results.find((r: any) => r.document === id);

    assert.equal(row.couple, true, 'ambos llevan al mismo marriage');
    assert.equal(row.people.length, 2);
    assert.equal(row.role, 'spouse');
    assert.ok(row.people.every((p: any) => p.candidates[0].certainty === 'certain'));
  });

  test('the certain-only filter leaves out the doubtful', async () => {
    document('cercano.jpg', 'ADELA SERRANO SANCHEZ', 1752, 'baptism');
    const { data } = await queue('?certainty=certain');
    assert.ok(
      data.results.every((r: any) =>
        r.people.some((p: any) => p.candidates.some((c: any) => c.certainty === 'certain')),
      ),
    );
  });
});

describe('aceptar matches', () => {
  test('creates the missing entry and leaves the link', async () => {
    const id = document('aceptar-1.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');

    const r = await aceptar([
      { document: id, gramps_id: 'I1', name: 'Abelardo Martinez Molto', role: 'subject', certainty: 'certain' },
    ]);
    assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).saved, 1);

    const v = bd
      .prepare(
        `SELECT v.role, v.certainty, p.gramps_id, a.document_id, a.record_type
         FROM link v JOIN person p ON p.id = v.person_id
         JOIN entry a ON a.id = v.entry_id
         WHERE a.document_id = ?`,
      )
      .get(id) as any;

    assert.equal(v.gramps_id, 'I1');
    assert.equal(v.role, 'subject');
    assert.equal(v.certainty, 'certain');
    assert.equal(v.record_type, 'baptism', 'la record hereda el record del document');
  });

  test('what is already linked leaves the queue', async () => {
    const id = document('aceptar-2.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');
    assert.ok((await queue()).data.results.some((r: any) => r.document === id));

    await aceptar([{ document: id, gramps_id: 'I1', name: 'Abelardo Martinez Molto', role: 'subject' }]);
    assert.equal(
      (await queue()).data.results.some((r: any) => r.document === id),
      false,
      'already settled: it must not be offered again',
    );
  });

  test('accepting twice does not duplicate the link', async () => {
    const id = document('aceptar-3.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');
    const v = { document: id, gramps_id: 'I1', name: 'Abelardo Martinez Molto', role: 'subject' };

    await aceptar([v]);
    await aceptar([{ ...v, certainty: 'probable' }]);

    const n = bd
      .prepare(
        `SELECT COUNT(*) AS n FROM link v JOIN entry a ON a.id = v.entry_id
         WHERE a.document_id = ?`,
      )
      .get(id) as { n: number };
    assert.equal(n.n, 1);
  });

  test('reuses the entry if the document already had one marked', async () => {
    const id = document('con-record.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');
    const entry = Number(
      bd.prepare("INSERT INTO entry (document_id, record_type) VALUES (?, 'baptism')").run(id)
        .lastInsertRowid,
    );

    await aceptar([{ document: id, gramps_id: 'I1', name: 'Abelardo Martinez Molto', role: 'subject' }]);

    const rows = bd.prepare('SELECT id FROM entry WHERE document_id = ?').all(id);
    assert.equal(rows.length, 1, 'it must not create a parallel entry');
    assert.equal((rows[0] as { id: number }).id, entry);
  });

  test('rechaza un role o una certainty que no existen', async () => {
    const id = document('malo.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');
    const base = { document: id, gramps_id: 'I1', name: 'Abelardo Martinez Molto' };

    assert.equal((await aceptar([{ ...base, role: 'inventado' }])).statusCode, 400);
    assert.equal((await aceptar([{ ...base, certainty: 'certísima' }])).statusCode, 400);
  });

  test('with no links it does nothing', async () => {
    assert.equal((await aceptar([])).statusCode, 400);
  });
});

describe('vincular all las seguras de golpe', () => {
  test('it reaches beyond the batch on screen', async () => {
    // The real bug: the button only acted on the 25 loaded, so it had to be
    // pressed once per batch until the archive ran out.
    const ids = [];
    for (let i = 0; i < 30; i++) {
      ids.push(document(`lote-${i}.jpg`, 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism'));
    }

    const { data } = await queue('?limit=25');
    assert.equal(data.results.length, 25, 'the batch stops at 25');
    assert.ok(data.certain_count >= 30, 'pero el recuento de seguras abarca el archivo entero');

    const r = await aceptarSeguras();
    assert.equal(r.statusCode, 200);
    assert.ok(JSON.parse(r.body).saved >= 30);

    const sinVincular = ids.filter(
      (id) =>
        !bd
          .prepare(
            `SELECT 1 FROM link v JOIN entry a ON a.id = v.entry_id
             WHERE a.document_id = ?`,
          )
          .get(id),
    );
    assert.deepEqual(sinVincular, [], 'none must be left unlinked');
  });

  test('it does not touch anything that admits doubt', async () => {
    const dudoso = document('dudoso.jpg', 'ADELA SERRANO SANCHEZ', 1752, 'baptism');
    await aceptarSeguras();

    const v = bd
      .prepare(
        `SELECT 1 FROM link v JOIN entry a ON a.id = v.entry_id WHERE a.document_id = ?`,
      )
      .get(dudoso);
    assert.equal(v, undefined, 'a probable identification is for the user to decide');
  });
});

describe('corrected people', () => {
  test('the match uses the People field, not the names in the file name', async () => {
    const id = document('boda-mal-leida.jpg', 'NOBODY KNOWN', 1894, 'marriage');
    bd.prepare('INSERT INTO description (document_id, people) VALUES (?, ?)').run(
      id,
      'Jose Campos Alvarez · Bernardina Rodriguez Piñol',
    );

    const { data } = await queue('?limit=50');
    const row = data.results.find((r: any) => r.document === id);
    assert.ok(row, 'the corrected names must be matched');
    assert.deepEqual(
      row.people.map((p: any) => p.candidates[0]?.gramps_id),
      ['I3', 'I4'],
    );
  });
});

describe('linked from the record', () => {
  test('is not offered again, nor linked in bulk, until the link is removed', async () => {
    const id = document('bautismo-ya-enlazado.jpg', 'ADELA SERRANO SANCHEZ', 1750, 'baptism');
    const offered = async () =>
      (await queue('?limit=50')).data.results.some((r: any) => r.document === id);
    const link = async (grampsId: string, remove = false) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/gramps/link',
        payload: { document: id, gramps_id: grampsId, remove },
      });
      assert.equal(r.statusCode, 200);
      return r.json().linked.map((p: any) => p.gramps_id);
    };
    assert.equal(await offered(), true);

    await link('I2');
    assert.equal(await offered(), false);

    await aceptarSeguras();
    const entries = bd.prepare('SELECT COUNT(*) AS n FROM entry WHERE document_id = ?').get(id);
    assert.equal((entries as { n: number }).n, 0);

    await link('I2', true);
    assert.equal(await offered(), true);
  });

  test('holds several people, each added and removed on its own', async () => {
    const id = document('testamento-de-dos.pdf', 'ADELA SERRANO SANCHEZ', 1760, 'baptism');
    const link = async (grampsId: string, remove = false) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/gramps/link',
        payload: { document: id, gramps_id: grampsId, remove },
      });
      return r.json().linked.map((p: any) => p.gramps_id);
    };

    assert.deepEqual(await link('I1'), ['I1']);
    assert.deepEqual(await link('I2'), ['I1', 'I2']);
    assert.deepEqual(await link('I2'), ['I1', 'I2'], 'linking twice adds nothing');

    for (const person of ['I1', 'I2']) {
      const docs = (await app.inject({ url: `/api/gramps/documents/${person}` })).json();
      assert.ok(docs.some((d: any) => d.id === id), person);
    }

    assert.deepEqual(await link('I1', true), ['I2']);
  });

  test('holds people who are not in the tree, reused by name across documents', async () => {
    const a = document('padron-local-a.pdf', 'ADELA SERRANO SANCHEZ', 1770, 'baptism');
    const b = document('padron-local-b.pdf', 'ADELA SERRANO SANCHEZ', 1771, 'baptism');
    const link = async (doc: number, payload: object) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/gramps/link',
        payload: { document: doc, ...payload },
      });
      assert.equal(r.statusCode, 200);
      return r.json().linked as Array<{ id: number; name: string; gramps_id: string | null }>;
    };

    const first = await link(a, { name: 'Jaume Vila' });
    assert.equal(first.length, 1);
    assert.equal(first[0].name, 'Jaume Vila');
    assert.equal(first[0].gramps_id, null);

    // The same name on another document is the same person.
    const second = await link(b, { name: '  jaume vila ' });
    assert.equal(second[0].id, first[0].id);

    // Suggested by the autocomplete, and linkable by id.
    const found = (await app.inject({ url: '/api/people?q=vila' })).json();
    assert.ok(found.some((p: any) => p.id === first[0].id && p.gramps_id === null));

    // Mixed with a person of the tree, and removed on its own by id.
    const mixed = await link(a, { gramps_id: 'I1' });
    assert.deepEqual(mixed.map((p) => p.gramps_id), [null, 'I1']);
    const left = await link(a, { person_id: first[0].id, remove: true });
    assert.deepEqual(left.map((p) => p.gramps_id), ['I1']);

    const r = await app.inject({
      method: 'POST',
      url: '/api/gramps/link',
      payload: { document: a, person_id: 999999 },
    });
    assert.equal(r.statusCode, 404);
  });
});

describe('several people in one document', () => {
  const offered = async (id: number) =>
    (await queue('?limit=50')).data.results.find((r: any) => r.document === id);

  test('a couple with one spouse linked stays for the other', async () => {
    const id = document('boda-a-medias.jpg', 'JOSE CAMPOS ALVAREZ', 1894, 'marriage', {
      person2: 'BERNARDINA RODRIGUEZ PIÑOL',
    });
    await aceptar([{ document: id, gramps_id: 'I3', name: 'Jose Campos Alvarez', role: 'spouse' }]);

    const row = await offered(id);
    assert.ok(row, 'the spouse left out must still be pending');
    assert.deepEqual(row.people.map((p: any) => p.candidates[0].gramps_id), ['I4']);

    await aceptar([{ document: id, gramps_id: 'I4', name: 'Bernardina Rodriguez Piñol', role: 'spouse' }]);
    assert.equal(await offered(id), undefined, 'with both linked it leaves');
  });

  test('more than two names are each matched on their own', async () => {
    const id = document('censo.jpg', 'NOBODY', 1681, 'baptism');
    bd.prepare('INSERT INTO description (document_id, people) VALUES (?, ?)').run(
      id,
      'Abelardo Martinez Molto · Nadie Conocido · Adela Serrano Sanchez',
    );
    const row = await offered(id);
    assert.equal(row.people.length, 3);
    assert.equal(row.couple, false);
    assert.equal(row.people[0].candidates[0].gramps_id, 'I1');
    assert.equal(row.people[1].candidates.length, 0);
  });
});

describe('ruled out', () => {
  const reject = (document: number, gramps_ids: string[], undo = false) =>
    app.inject({ method: 'POST', url: '/api/matches/reject', payload: { document, gramps_ids, undo } });
  const offered = async (id: number) =>
    (await queue('?limit=50')).data.results.find((r: any) => r.document === id);

  test('is not proposed for that document again, only for that one, until undone', async () => {
    const id = document('not-him.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');
    const other = document('him.jpg', 'ABELARDO MARTINEZ MOLTO', 1681, 'baptism');

    assert.equal((await reject(id, ['I1'])).statusCode, 200);
    assert.equal(await offered(id), undefined);
    assert.ok(await offered(other));
    await aceptarSeguras();
    assert.equal(bd.prepare('SELECT COUNT(*) AS n FROM entry WHERE document_id = ?').get(id)!.n, 0);

    await reject(id, ['I1'], true);
    assert.ok(await offered(id));
  });

  test('one spouse ruled out leaves the other on offer', async () => {
    const id = document('half-wrong.jpg', 'JOSE CAMPOS ALVAREZ', 1894, 'marriage', {
      person2: 'BERNARDINA RODRIGUEZ PIÑOL',
    });
    await reject(id, ['I3']);
    const row = await offered(id);
    assert.deepEqual(row.people.map((p: any) => p.name), ['BERNARDINA RODRIGUEZ PIÑOL']);
    assert.equal(row.couple, false);
  });

  test('needs a document and someone', async () => {
    assert.equal((await reject(999999, ['I1'])).statusCode, 404);
    assert.equal((await reject(1, [])).statusCode, 400);
  });
});

describe('a link made on the People screen', () => {
  const record = async (id: number) =>
    JSON.parse((await app.inject({ method: 'GET', url: `/api/document/${id}` })).body).linked;
  const ofPerson = async (grampsId: string) =>
    JSON.parse((await app.inject({ method: 'GET', url: `/api/gramps/documents/${grampsId}` })).body);

  test('shows on the record and can be removed from it', async () => {
    const id = document('BAUTISMO ADELA SERRANO 1750 bis.jpg', 'Adela Serrano Sanchez', 1750, 'baptism');
    await aceptar([{ document: id, gramps_id: 'I2', name: 'Adela Serrano Sanchez', role: 'subject' }]);

    assert.deepEqual((await record(id)).map((p: any) => p.gramps_id), ['I2']);
    assert.ok((await ofPerson('I2')).some((d: any) => d.id === id));

    const r = await app.inject({
      method: 'POST',
      url: '/api/gramps/link',
      payload: { document: id, gramps_id: 'I2', remove: true },
    });
    assert.deepEqual(JSON.parse(r.body).linked, []);
    assert.deepEqual(await record(id), []);
  });

  test('leaves the people of a marked entry with their entry', async () => {
    const id = document('LIBRO con region.jpg', 'Abelardo Martinez Molto', 1681, 'baptism');
    const marked = Number(
      bd
        .prepare('INSERT INTO entry (document_id, crop_x, crop_y, crop_w, crop_h) VALUES (?, 0, 0, 1, 0.5)')
        .run(id).lastInsertRowid,
    );
    await app.inject({
      method: 'POST',
      url: `/api/entry/${marked}/people`,
      payload: { name: 'Un Padrino', role: 'godfather' },
    });
    assert.deepEqual(await record(id), []);

    await aceptar([{ document: id, gramps_id: 'I1', name: 'Abelardo Martinez Molto', role: 'subject' }]);
    assert.deepEqual((await record(id)).map((p: any) => p.gramps_id), ['I1']);
  });
});

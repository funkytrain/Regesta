import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { registerApi } from '../src/server/api.ts';
import { EVENT, type GrampsReader } from '../src/server/gramps.ts';
import { loadProfileFrom, setProfile } from '../src/indexer/profile.ts';

/**
 * Places found in the names of folders and files, offered by how sure they
 * are, and linked a whole folder at a time.
 */

const TREE = [
  { gramps_id: 'P1', name: 'Villaverde', also: [] },
  { gramps_id: 'P2', name: 'Robledo de Arriba', also: ['Robledo'] },
  { gramps_id: 'P3', name: 'Fuentesauco', also: [] },
  { gramps_id: 'P4', name: 'Kingsford', also: [] },
];

let app: FastifyInstance;
let db: DatabaseSync;

/** Acts of the tree: who, what, when and where. */
type Act = { person: string; id: string; type: number; year: number; place: string | null; event?: string };
let acts: Act[] = [];

function events() {
  return acts.map((a, i) => ({
    event_id: a.event ?? `E${i}`, type: String(a.type), type_code: a.type, date: `${a.year}`,
    year: a.year, place: TREE.find((p) => p.gramps_id === a.place)?.name ?? null, place_id: a.place,
    person_id: a.id, person: a.person, citations: 0,
  }));
}

async function start(profile: string, tree: Act[] = []) {
  acts = tree;
  const all = events();
  setProfile(loadProfileFrom(join(process.cwd(), 'profiles', `${profile}.json`)));
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
  const gramps = {
    open: () => true, places: () => TREE, eventsWithPerson: () => all, people: () => [],
  } as unknown as GrampsReader;
  app = Fastify({ logger: false });
  registerApi(app, { db, thumbnailDir: '/tmp/unused', gramps });
  await app.ready();
}

async function stop() {
  await app.close();
  db.close();
  setProfile(null);
}

function file(path: string): number {
  const name = path.split(/[\\/]/).pop()!;
  return Number(
    db
      .prepare('INSERT INTO document (path, name, bytes, hash, present) VALUES (?, ?, 1, ?, 1)')
      .run(path, name, `h-${path}`).lastInsertRowid,
  );
}

const offered = async () => (await app.inject({ method: 'GET', url: '/api/place-links' })).json();
const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });
const placeOf = (id: number) =>
  (db.prepare('SELECT place FROM description WHERE document_id = ?').get(id) as { place: string } | undefined)?.place ?? null;

describe('places in the names of folders', () => {
  before(() => start('es-parish'));
  after(stop);

  test('folders are read the same with Windows separators', async () => {
    const id = file('Otros\\ROBLEDO DE ARRIBA\\uno.jpg');
    const { folders } = await offered();
    const group = folders.find((f: { documents: number[] }) => f.documents.includes(id));
    assert.equal(group.place, 'Robledo de Arriba');
    assert.equal(group.reason, 'folder_is_place');
    assert.equal(group.folder, 'Otros/ROBLEDO DE ARRIBA');
  });

  test('a folder called after a known place is certain, and decided whole', async () => {
    const ids = [file('Pueblos/VILLAVERDE/uno.jpg'), file('Pueblos/VILLAVERDE/dos.jpg'), file('Pueblos/VILLAVERDE/sub/tres.jpg')];
    const { folders } = await offered();
    const group = folders.find((f: { place: string }) => f.place === 'Villaverde');
    assert.equal(group.level, 'certain');
    assert.equal(group.reason, 'folder_is_place');
    assert.equal(group.folder, 'Pueblos/VILLAVERDE');
    assert.deepEqual([...group.documents].sort(), ids.sort());

    const r = await post('/api/place-links/accept', { folders: [{ folder: group.folder, place: group.place }] });
    assert.equal(r.json().accepted, 3);
    assert.deepEqual(ids.map(placeOf), ['Villaverde', 'Villaverde', 'Villaverde']);
    // The place joins the catalogue, linked to the tree.
    const p = db.prepare("SELECT gramps_id FROM place WHERE name = 'Villaverde'").get() as { gramps_id: string };
    assert.equal(p.gramps_id, 'P1');
    assert.ok(!(await offered()).folders.some((f: { place: string }) => f.place === 'Villaverde'));

    // Undone in one go, and offered again.
    await post('/api/place-links/undo', { batch: r.json().batch });
    assert.deepEqual(ids.map(placeOf), [null, null, null]);
    assert.ok((await offered()).folders.some((f: { place: string }) => f.place === 'Villaverde'));
  });

  test('a province carrying the name of its capital is doubtful', async () => {
    file('PROVINCIA VILLAVERDE/carta.jpg');
    const g = (await offered()).folders.find((f: { folder: string }) => f.folder === 'PROVINCIA VILLAVERDE');
    assert.deepEqual([g.level, g.reason], ['doubtful', 'region']);
  });

  test('the town of an archive is doubtful', async () => {
    file('Visitas/ARCHIVO DIOCESANO ROBLEDO/notas.txt');
    const g = (await offered()).folders.find((f: { folder: string }) => f.folder.endsWith('ROBLEDO'));
    assert.deepEqual([g.level, g.reason], ['doubtful', 'archive']);
  });

  test('a folder naming two places is doubtful', async () => {
    file('Revistas/VILLAVERDE Y FUENTESAUCO/numero 3.pdf');
    const g = (await offered()).folders.find((f: { folder: string }) => f.folder.endsWith('FUENTESAUCO'));
    assert.deepEqual([g.level, g.reason], ['doubtful', 'several']);
  });

  test('a file naming another place than its folder is decided apart', async () => {
    const own = file('Pueblos/FUENTESAUCO/BAUTISMO ANA GIL 1802, VILLAVERDE - SAN JUAN.jpg');
    file('Pueblos/FUENTESAUCO/otro.jpg');
    const { folders, documents } = await offered();
    const g = folders.find((f: { folder: string }) => f.folder === 'Pueblos/FUENTESAUCO');
    assert.equal(g.level, 'certain');
    assert.ok(!g.documents.includes(own));
    const d = documents.find((x: { id: number }) => x.id === own);
    assert.deepEqual([d.level, d.reason], ['doubtful', 'several']);
  });
});

describe('places in the names of files', () => {
  before(() => start('es-parish'));
  after(stop);

  test('cited after the year, it is certain', async () => {
    const id = file('Partidas/BAUTISMO TOMAS VIDAL 1632, ROBLEDO DE ARRIBA - SAN PEDRO.jpg');
    const d = (await offered()).documents.find((x: { id: number }) => x.id === id);
    assert.deepEqual([d.place, d.level, d.reason], ['Robledo de Arriba', 'certain', 'cited']);
  });

  test('among the people, it may be a surname', async () => {
    const id = file('Partidas/BAUTISMO JUAN VILLAVERDE SOLER 1760.jpg');
    const d = (await offered()).documents.find((x: { id: number }) => x.id === id);
    assert.deepEqual([d.level, d.reason], ['doubtful', 'surname']);
  });

  test('after a word such as «parroquia de», it is certain', async () => {
    const id = file('Varios/NOTAS PARROQUIA DE VILLAVERDE.txt');
    const d = (await offered()).documents.find((x: { id: number }) => x.id === id);
    assert.deepEqual([d.level, d.reason], ['certain', 'marker']);
  });

  test('in a title, it is what the work is about', async () => {
    const id = file('Varios/comerciantes-en-villaverde-siglo-xviii.pdf');
    const d = (await offered()).documents.find((x: { id: number }) => x.id === id);
    assert.deepEqual([d.level, d.reason], ['probable', 'topic']);
  });

  test('a census of a town not yet known offers it as new', async () => {
    const id = file('Varios/CENSO VALDELOBOS 1752.pdf');
    const d = (await offered()).documents.find((x: { id: number }) => x.id === id);
    assert.deepEqual([d.place, d.level, d.reason], ['VALDELOBOS', 'probable', 'new_place']);
  });

  test('turned down, it is not offered again until undone', async () => {
    const id = file('Varios/plano de fuentesauco.jpg');
    const r = await post('/api/place-links/dismiss', { documents: [id] });
    assert.ok(!(await offered()).documents.some((x: { id: number }) => x.id === id));
    await post('/api/place-links/undo', { batch: r.json().batch });
    assert.ok((await offered()).documents.some((x: { id: number }) => x.id === id));
  });

  test('a place already written is never overwritten, nor offered', async () => {
    const id = file('Pueblos/VILLAVERDE/con lugar.jpg');
    db.prepare("INSERT INTO description (document_id, place) VALUES (?, 'Otro sitio')").run(id);
    const { folders } = await offered();
    assert.ok(!folders.some((f: { documents: number[] }) => f.documents.includes(id)));
  });

  test('every certain one can be accepted at once', async () => {
    const r = await post('/api/place-links/accept', { level: 'certain' });
    assert.ok(r.json().accepted > 0);
    const { folders, documents } = await offered();
    assert.ok(![...folders, ...documents].some((x: { level: string }) => x.level === 'certain'));
  });
});

describe('places in English names', () => {
  before(() => start('en-parish'));
  after(stop);

  test('after «parish of», certain; in a county folder, doubtful', async () => {
    const a = file('Notes/NOTES PARISH OF KINGSFORD.txt');
    file('KINGSFORD COUNTY/letter.jpg');
    const { folders, documents } = await offered();
    const d = documents.find((x: { id: number }) => x.id === a);
    assert.deepEqual([d.level, d.reason], ['certain', 'marker']);
    const g = folders.find((f: { folder: string }) => f.folder === 'KINGSFORD COUNTY');
    assert.deepEqual([g.level, g.reason], ['doubtful', 'region']);
  });

  test('a record office after the place may be only where it is', async () => {
    file('Visits/KINGSFORD RECORD OFFICE/list.txt');
    const g = (await offered()).folders.find((f: { folder: string }) => f.folder === 'Visits/KINGSFORD RECORD OFFICE');
    assert.deepEqual([g.level, g.reason], ['doubtful', 'archive']);
  });
});

describe('places from the acts of the tree', () => {
  before(() => start('es-parish', [
    { person: 'Ana Gil Roca', id: 'I1', type: EVENT.BAPTISM, year: 1802, place: 'P1' },
    { person: 'Luis Puig Bas', id: 'I2', type: EVENT.BAPTISM, year: 1805, place: 'P1' },
    { person: 'Pedro Soler', id: 'I3', type: EVENT.BAPTISM, year: 1800, place: 'P1' },
    { person: 'Pedro Soler', id: 'I4', type: EVENT.BAPTISM, year: 1801, place: 'P3' },
    { person: 'Tomas Vidal', id: 'I5', type: EVENT.BAPTISM, year: 1632, place: 'P1' },
    { person: 'Rosa Bas', id: 'I6', type: EVENT.BURIAL, year: 1850, place: 'P3' },
    { person: 'Juana Mas', id: 'I7', type: EVENT.BAPTISM, year: 1840, place: null },
  ]));
  after(stop);

  test('a certificate is placed where the tree has its act, a folder at a time', async () => {
    const ids = [file('Certificados/BAUTISMO ANA GIL ROCA 1802.jpg'), file('Certificados/BAUTISMO LUIS PUIG BAS 1805.jpg')];
    const { folders } = await offered();
    const g = folders.find((f: { folder: string }) => f.folder === 'Certificados');
    assert.deepEqual([g.place, g.via, g.level, g.reason], ['Villaverde', 'event', 'certain', 'event']);
    assert.deepEqual([...g.documents].sort(), ids.sort());

    const r = await post('/api/place-links/accept', { folders: [{ folder: g.folder, place: g.place, via: g.via, level: g.level }] });
    assert.equal(r.json().accepted, 2);
    assert.deepEqual(ids.map(placeOf), ['Villaverde', 'Villaverde']);
  });

  test('namesakes in different places leave it doubtful', async () => {
    const id = file('Otros/BAUTISMO PEDRO SOLER 1800.jpg');
    const { folders } = await offered();
    const g = folders.find((f: { documents: number[] }) => f.documents.includes(id));
    assert.deepEqual([g.level, g.reason], ['doubtful', 'namesakes']);
  });

  test('the tree against the file is decided apart', async () => {
    const id = file('Otros/BAUTISMO TOMAS VIDAL 1632, FUENTESAUCO.jpg');
    const d = (await offered()).documents.find((x: { id: number }) => x.id === id);
    assert.deepEqual([d.level, d.reason], ['doubtful', 'several']);
  });

  test('the tree agreeing with the folder makes it certain, with the folder', async () => {
    const id = file('Pueblos/FUENTESAUCO/DEFUNCION ROSA BAS 1850.jpg');
    const g = (await offered()).folders.find((f: { documents: number[] }) => f.documents.includes(id));
    assert.deepEqual([g.folder, g.via, g.level, g.reason], ['Pueblos/FUENTESAUCO', 'folder', 'certain', 'confirmed']);
  });

  test('nothing from the tree for an act with no place, or of the wrong kind', async () => {
    const a = file('Otros/BAUTISMO JUANA MAS 1840.jpg');
    const b = file('Otros/BAUTISMO ROSA BAS 1850.jpg');
    const { folders, documents } = await offered();
    const all = [...folders.flatMap((f: { documents: number[] }) => f.documents), ...documents.map((d: { id: number }) => d.id)];
    assert.ok(!all.includes(a));
    assert.ok(!all.includes(b));
  });
});

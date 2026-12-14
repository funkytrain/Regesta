/**
 * Places.
 *
 * They are written down in two ways: as text in the description of a document,
 * and as a record of their own in each entry. To whoever uses the application
 * they are the same thing, so what is done to a place here is done to both.
 */

import type { FastifyInstance } from 'fastify';
import type { DB } from './db.js';
import { inTransaction } from './db.js';
import { indexDocument } from './search-index.js';
import { facetDocuments, OWN, type Filters } from './facets.js';
import { matchKey } from '../indexer/filename-parser.js';

const DETAILS = ['type', 'municipality', 'province', 'country', 'notes'] as const;

type PlaceRow = { id: number; name: string; gramps_id: string | null } & Record<
  (typeof DETAILS)[number],
  string | null
>;

/** Case, accents and spacing do not make two places out of one. */
export function placeKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** The places in use, by key, with the documents on view that mention them. */
export function placeIndex(db: DB): Map<string, { name: string; documents: Set<number> }> {
  const rows = db
    .prepare(
      `SELECT x.document_id, x.name
       FROM (SELECT document_id, place AS name FROM description
             UNION ALL
             SELECT a.document_id, l.name FROM entry a JOIN place l ON l.id = a.place_id) x
       JOIN document d ON d.id = x.document_id AND d.present = 1`,
    )
    .all() as Array<{ document_id: number; name: string | null }>;

  const places = new Map<string, { name: string; documents: Set<number> }>();
  for (const row of rows) {
    const key = placeKey(row.name ?? '');
    if (!key) continue;
    if (!places.has(key)) places.set(key, { name: row.name!.trim(), documents: new Set() });
    places.get(key)!.documents.add(row.document_id);
  }
  return places;
}

/**
 * Returns the place corresponding to a name, creating it if needed.
 *
 * Matching is by normalised key, not literal text: that way 'Ayora' and 'AYORA'
 * are the same place from the outset, without forcing a merge later. A new
 * spelling of an already known place is stored as a variant.
 */
export function ensurePlace(db: DB, name: string): number {
  const clean = name.trim();

  const known = db
    .prepare(
      `SELECT id, name FROM place WHERE match_key = ? AND match_key <> ''
       UNION SELECT l.id, l.name FROM place l
         JOIN place_variant vl ON vl.place_id = l.id WHERE vl.spelling = ?
       LIMIT 1`,
    )
    .get(matchKey(clean), clean) as { id: number; name: string } | undefined;
  if (!known) return createPlace(db, clean);

  if (placeKey(known.name) !== placeKey(clean)) {
    db.prepare('INSERT OR IGNORE INTO place_variant (place_id, spelling) VALUES (?, ?)').run(
      known.id,
      clean,
    );
  }
  return known.id;
}

function createPlace(db: DB, name: string): number {
  // A name with no letters to compare is only the same as itself.
  const key = matchKey(name) || placeKey(name);
  const r = db.prepare('INSERT INTO place (name, match_key) VALUES (?, ?)').run(name, key);
  return Number(r.lastInsertRowid);
}

/**
 * Forgets a place an entry has just let go of, if that leaves it with nothing
 * but its name. Entries save themselves as they are typed, and 'Ay' and 'Ayo'
 * would stay for ever on the way to 'Ayora'.
 */
export function forgetIfUnused(db: DB, id: number): void {
  db.prepare(
    `DELETE FROM place WHERE id = ? AND gramps_id IS NULL
       AND ${DETAILS.map((f) => `${f} IS NULL`).join(' AND ')}
       AND NOT EXISTS (SELECT 1 FROM entry WHERE place_id = place.id)
       AND NOT EXISTS (SELECT 1 FROM place_variant WHERE place_id = place.id)`,
  ).run(id);
}

const allPlaces = (db: DB): PlaceRow[] => db.prepare('SELECT * FROM place ORDER BY id').all() as PlaceRow[];

/** Spellings of a place in the descriptions. */
function writtenAs(db: DB, key: string): string[] {
  const texts = db.prepare('SELECT DISTINCT place AS text FROM description WHERE place IS NOT NULL').all();
  return (texts as Array<{ text: string }>).map((t) => t.text).filter((t) => placeKey(t) === key);
}

/**
 * Everything recorded under one name becomes recorded under another, whether
 * or not the other was in use already. Returns the number of entries and of
 * descriptions it changed. `keep` is the record to stay with, out of those of
 * the same name.
 */
function moveName(
  db: DB,
  from: string,
  to: string,
  keep?: number,
): { entries: number; descriptions: number } {
  const [fromKey, toKey] = [placeKey(from), placeKey(to)];
  const rows = allPlaces(db).filter((p) => [fromKey, toKey].includes(placeKey(p.name)));
  const target =
    rows.find((p) => p.id === keep) ??
    rows.find((p) => p.name === to) ??
    rows.find((p) => placeKey(p.name) === toKey) ??
    rows[0];

  const touched = new Set<number>();
  let entries = 0;

  if (target) {
    for (const p of rows) {
      if (p === target) continue;
      for (const { id } of db
        .prepare('UPDATE entry SET place_id = ? WHERE place_id = ? RETURNING document_id AS id')
        .all(target.id, p.id) as Array<{ id: number }>) {
        touched.add(id);
        entries++;
      }
      db.prepare(
        `INSERT OR IGNORE INTO place_variant (place_id, spelling)
         SELECT ?, spelling FROM place_variant WHERE place_id = ?`,
      ).run(target.id, p.id);

      // What was known about one is known about the other.
      for (const f of ['gramps_id', ...DETAILS] as const) target[f] ||= p[f];
      if (p.notes && p.notes !== target.notes) target.notes = `${target.notes}\n${p.notes}`;
      db.prepare('DELETE FROM place WHERE id = ?').run(p.id);
    }

    for (const { id } of db
      .prepare('SELECT document_id AS id FROM entry WHERE place_id = ?')
      .all(target.id) as Array<{ id: number }>) {
      touched.add(id);
    }
    db.prepare(
      `UPDATE place SET name = ?, match_key = ?, gramps_id = ?, ${DETAILS.map((f) => `${f} = ?`).join(', ')}
       WHERE id = ?`,
    ).run(to, matchKey(to) || toKey, target.gramps_id, ...DETAILS.map((f) => target[f]), target.id);
    db.prepare('DELETE FROM place_variant WHERE place_id = ? AND spelling = ?').run(target.id, to);
  }

  let descriptions = 0;
  for (const text of writtenAs(db, fromKey)) {
    for (const { id } of db
      .prepare(
        `UPDATE description SET place = ?, updated_at = datetime('now')
         WHERE place = ? RETURNING document_id AS id`,
      )
      .all(to, text) as Array<{ id: number }>) {
      touched.add(id);
      descriptions++;
    }
  }

  for (const id of touched) indexDocument(db, id);
  return { entries, descriptions };
}

/** Merges a place into another, which keeps the spelling of the first. */
function merge(db: DB, from: string, into: string, keep?: number): ReturnType<typeof moveName> {
  const same = placeKey(from) === placeKey(into);
  // Without a record there would be nowhere to keep the spelling.
  if (!allPlaces(db).some((p) => placeKey(p.name) === placeKey(into))) createPlace(db, into);
  const moved = moveName(db, from, into, keep);
  if (!same) {
    const { id } = allPlaces(db).find((p) => p.id === keep || (!keep && p.name === into))!;
    db.prepare('INSERT OR IGNORE INTO place_variant (place_id, spelling) VALUES (?, ?)').run(id, from);
  }
  return moved;
}

export interface ListedPlace extends Partial<Record<(typeof DETAILS)[number], string | null>> {
  name: string;
  /** Documents on view. */
  documents: number;
  /** Everything that mentions it, including documents whose file is missing. */
  uses: number;
  /** Other spellings. */
  spellings: string[];
  /** The same for names that sound the same. */
  sound: string;
}

/** Every place, in use or not, one by name. */
export function listPlaces(db: DB): ListedPlace[] {
  const places = new Map<string, ListedPlace>();
  const place = (name: string): ListedPlace => {
    const key = placeKey(name);
    let p = places.get(key);
    if (!p) {
      p = { name: name.trim(), documents: 0, uses: 0, spellings: [], sound: matchKey(name) || key };
      places.set(key, p);
    }
    return p;
  };

  const rows = db
    .prepare('SELECT l.*, (SELECT COUNT(*) FROM entry e WHERE e.place_id = l.id) AS uses FROM place l ORDER BY id')
    .all() as Array<PlaceRow & { uses: number }>;
  const names = new Map<number, string>();
  for (const row of rows) {
    names.set(row.id, row.name);
    const p = place(row.name);
    p.uses += row.uses;
    for (const f of DETAILS) p[f] ||= row[f];
  }
  const variants = db.prepare('SELECT place_id, spelling FROM place_variant ORDER BY spelling').all();
  for (const v of variants as Array<{ place_id: number; spelling: string }>) {
    const name = names.get(v.place_id);
    if (name) place(name).spellings.push(v.spelling);
  }

  const texts = db
    .prepare('SELECT place AS name, COUNT(*) AS n FROM description WHERE place IS NOT NULL GROUP BY place ORDER BY n DESC')
    .all() as Array<{ name: string; n: number }>;
  for (const t of texts) if (placeKey(t.name)) place(t.name).uses += t.n;

  for (const [key, { documents }] of placeIndex(db)) places.get(key)!.documents = documents.size;
  return [...places.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function registerPlaces(app: FastifyInstance, db: DB): void {
  const asId = (value: string): number => Number.parseInt(value, 10);
  const find = (name: unknown): ListedPlace | undefined =>
    listPlaces(db).find((p) => placeKey(p.name) === placeKey(String(name ?? '')));

  /** Changes to the details of a place, from the body of a request. */
  const saveDetails = (id: number, body: Record<string, unknown>): void => {
    const changes = Object.entries(body).filter(([k]) => (DETAILS as readonly string[]).includes(k));
    if (changes.length === 0) return;
    db.prepare(`UPDATE place SET ${changes.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
      ...changes.map(([, v]) => String(v ?? '').trim() || null),
      id,
    );
  };

  /** Places named in descriptions and entries, with how many documents each. */
  app.get<{ Querystring: Filters }>('/api/tree/places', async (request) => {
    // Under filters, each place counts only what passes them. Those left with
    // nothing stay (with 0) and go last.
    const docs = facetDocuments(db, request.query, OWN.places);
    const places = [...placeIndex(db).values()].map((p) => ({
      name: p.name,
      documents: docs ? [...p.documents].filter((id) => docs.has(id)).length : p.documents.size,
    }));
    return places.sort(
      (a, b) => (docs ? Number(a.documents === 0) - Number(b.documents === 0) : 0) || a.name.localeCompare(b.name),
    );
  });

  /**
   * Places already used anywhere (descriptions and entries) that match what is
   * being typed, most used first. Case, accents and spacing do not make two
   * suggestions out of one. Free entry stays possible: these are only offers.
   */
  app.get<{ Querystring: { q?: string } }>('/api/places/suggest', async (request) => {
    const key = placeKey(request.query.q ?? '');
    if (key.length < 1) return [];
    return [...placeIndex(db).entries()]
      .filter(([k]) => k.includes(key))
      .map(([k, p]) => ({ name: p.name, documents: p.documents.size, starts: k.startsWith(key) }))
      .sort(
        (a, b) =>
          Number(b.starts) - Number(a.starts) ||
          b.documents - a.documents ||
          a.name.localeCompare(b.name),
      )
      .slice(0, 15)
      .map(({ name, documents }) => ({ name, documents }));
  });

  /* ---------- By name: what the Places screen uses ---------- */

  app.get('/api/places/list', async () => listPlaces(db));

  /** Renames a place, wherever it is written down, and completes its details. */
  app.put<{ Body: Record<string, string> }>('/api/places/list', async (request, reply) => {
    const { name, new_name: newName, ...details } = request.body ?? {};
    const place = find(name);
    if (!place) return reply.code(404).send({ error: 'No such place' });
    const to = newName === undefined ? place.name : newName.trim();
    if (!to) return reply.code(400).send({ error: 'The place needs a name' });

    if (placeKey(to) !== placeKey(place.name) && find(to)) {
      return reply.code(409).send({ error: 'There is already a place with that name', exists: true });
    }

    inTransaction(db, () => {
      if (to !== place.name) moveName(db, place.name, to);
      const filled = DETAILS.some((f) => String(details[f] ?? '').trim());
      const row = allPlaces(db).find((p) => placeKey(p.name) === placeKey(to));
      if (row || filled) saveDetails(row?.id ?? createPlace(db, to), details);
    });
    return find(to);
  });

  /** Merges several places into one. Their names are kept as spellings of it. */
  app.post<{ Body: { from?: string[]; into?: string } }>('/api/places/join', async (request, reply) => {
    const into = find(request.body?.into);
    const asked = request.body?.from;
    const from = Array.isArray(asked) ? asked.map(find) : [];
    if (!into || from.length === 0 || from.some((p) => !p || p.name === into.name)) {
      return reply.code(400).send({ error: 'Two different places are required' });
    }
    inTransaction(db, () => {
      for (const p of from) merge(db, p!.name, into.name);
    });
    return find(into.name);
  });

  /** Deletes places nothing refers to any more. */
  app.post<{ Body: { names?: string[] } }>('/api/places/delete', async (request, reply) => {
    const asked = request.body?.names;
    if (!Array.isArray(asked)) return reply.code(400).send({ error: 'Missing names' });
    const places = asked.map(find);
    const used = places.find((p) => p && p.uses > 0);
    if (used) {
      return reply.code(409).send({ error: 'That place is in use. Merge it into another instead.', detail: used.name });
    }

    const keys = new Set(places.flatMap((p) => (p ? [placeKey(p.name)] : [])));
    inTransaction(db, () => {
      const remove = db.prepare('DELETE FROM place WHERE id = ?');
      for (const p of allPlaces(db)) if (keys.has(placeKey(p.name))) remove.run(p.id);
    });
    return { deleted: keys.size };
  });

  /* ---------- By record: the places of the entries ---------- */

  /**
   * Places already recorded, with how many entries use each. With `q` it
   * filters by match key, so that 'Utiel' also finds 'Utiel (Valencia)'.
   */
  app.get<{ Querystring: { q?: string } }>('/api/places', async (request) => {
    const q = (request.query.q ?? '').trim();
    const uses = `(SELECT COUNT(*) FROM entry a WHERE a.place_id = l.id) AS uses`;

    if (!q) {
      return db.prepare(`SELECT l.*, ${uses} FROM place l ORDER BY uses DESC, l.name`).all();
    }
    return db
      .prepare(
        `SELECT l.*, ${uses} FROM place l
         WHERE l.match_key LIKE ? OR l.name LIKE ?
            OR EXISTS (SELECT 1 FROM place_variant vl
                        WHERE vl.place_id = l.id AND vl.spelling LIKE ?)
         ORDER BY uses DESC, l.name LIMIT 15`,
      )
      .all(`%${matchKey(q)}%`, `%${q}%`, `%${q}%`);
  });

  /** Creates or updates a place with its administrative data. */
  app.post<{ Body: Record<string, string> }>('/api/places', async (request, reply) => {
    const name = (request.body?.name ?? '').trim();
    if (!name) return reply.code(400).send({ error: 'The place needs a name' });

    const id = ensurePlace(db, name);
    saveDetails(id, request.body);
    return db.prepare('SELECT * FROM place WHERE id = ?').get(id);
  });

  app.put<{ Params: { id: string }; Body: Record<string, string> }>(
    '/api/place/:id',
    async (request, reply) => {
      const id = asId(request.params.id);
      if (!db.prepare('SELECT 1 FROM place WHERE id = ?').get(id)) {
        return reply.code(404).send({ error: 'No such place' });
      }

      const body = request.body ?? {};
      const name = String(body.name ?? '').trim();
      if ('name' in body && !name) {
        return reply.code(400).send({ error: 'The place needs a name' });
      }

      inTransaction(db, () => {
        saveDetails(id, body);
        if (!name) return;
        db.prepare('UPDATE place SET name = ?, match_key = ? WHERE id = ?').run(name, matchKey(name), id);
        for (const d of db
          .prepare('SELECT DISTINCT document_id AS id FROM entry WHERE place_id = ?')
          .all(id) as Array<{ id: number }>) {
          indexDocument(db, d.id);
        }
      });

      return db.prepare('SELECT * FROM place WHERE id = ?').get(id);
    },
  );

  /**
   * Merges two places into one.
   *
   * 'Ayora' and 'Villa de Ayora' are the same place written by two different
   * clerks. On merging, the absorbed spelling is kept as a variant: how the
   * document named it is not lost.
   */
  app.post<{ Body: { from?: number; into?: number } }>(
    '/api/places/merge',
    async (request, reply) => {
      const { from, into } = request.body ?? {};
      if (!from || !into || from === into) {
        return reply.code(400).send({ error: 'Two different places are required' });
      }
      const [a, b] = [from, into].map((id) => allPlaces(db).find((p) => p.id === id));
      if (!a || !b) return reply.code(404).send({ error: 'One of the places does not exist' });

      const moved = inTransaction(db, () => merge(db, a.name, b.name, b.id));
      return { fundido: true, entries_moved: moved.entries };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/place/:id', async (request, reply) => {
    const id = asId(request.params.id);
    const uses = db.prepare('SELECT COUNT(*) AS n FROM entry WHERE place_id = ?').get(id) as {
      n: number;
    };
    if (uses.n > 0) {
      return reply.code(409).send({ error: 'That place is in use. Merge it into another instead.' });
    }
    db.prepare('DELETE FROM place WHERE id = ?').run(id);
    return { deleted: true };
  });
}

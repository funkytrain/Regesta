/** The entries of a document: where they are on the page, and who appears in each. */

import type { FastifyInstance } from 'fastify';
import type { ApiContext } from './api.js';
import { inTransaction } from './db.js';
import { indexDocument } from './search-index.js';
import { ensurePlace, forgetIfUnused } from './places.js';
import { facetDocuments, OWN, idList, type Filters } from './facets.js';
import { CERTAINTIES, ensurePerson, PERSON_DOCUMENTS } from './people.js';
import { matchKey, roles } from '../indexer/filename-parser.js';
import { nameSearch } from './name-search.js';

export function registerEntries(app: FastifyInstance, ctx: ApiContext): void {
  const { db } = ctx;

  /** Entries marked within a document, with who appears in each one. */
  app.get<{ Params: { id: string } }>('/api/entries/:id', async (request) => {
    const entries = db
      .prepare(
        `SELECT a.*, l.name AS place_name
         FROM entry a LEFT JOIN place l ON l.id = a.place_id
         WHERE a.document_id = ? ORDER BY a.crop_y, a.id`,
      )
      .all(Number.parseInt(request.params.id, 10)) as Array<{ id: number }>;

    const sql = db.prepare(
      `SELECT v.id, v.person_id, v.role, v.certainty, v.notes,
              p.name, p.gramps_id
       FROM link v JOIN person p ON p.id = v.person_id
       WHERE v.entry_id = ? ORDER BY v.id`,
    );

    return entries.map((a) => ({ ...a, people: sql.all(a.id) }));
  });

  /**
   * Saves a crop: the region of the folio where one particular entry sits.
   *
   * A folio holds five or six entries; marking the one of interest saves
   * having to find it again every time the document is opened. The
   * coordinates are proportions (0..1) so they stay valid even if the image
   * resolution changes.
   */
  app.post<{
    Params: { id: string };
    Body: {
      record_type?: string;
      folio?: string;
      date?: string;
      abstract?: string;
      transcription?: string;
      crop?: { x: number; y: number; w: number; h: number; page?: number };
    };
  }>('/api/entries/:id', async (request, reply) => {
    const docId = Number.parseInt(request.params.id, 10);
    if (!db.prepare('SELECT 1 FROM document WHERE id = ?').get(docId)) {
      return reply.code(404).send({ error: 'No such document' });
    }

    const r = request.body?.crop;
    if (r && [r.x, r.y, r.w, r.h].some((v) => typeof v !== 'number' || v < 0 || v > 1)) {
      return reply.code(400).send({ error: 'The crop must be given as proportions from 0 to 1' });
    }

    const res = db
      .prepare(
        `INSERT INTO entry
           (document_id, record_type, folio, date, abstract, transcription,
            crop_x, crop_y, crop_w, crop_h, crop_page)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        docId,
        request.body?.record_type ?? null,
        request.body?.folio ?? null,
        request.body?.date ?? null,
        request.body?.abstract ?? null,
        request.body?.transcription ?? null,
        r?.x ?? null,
        r?.y ?? null,
        r?.w ?? null,
        r?.h ?? null,
        r?.page ?? null,
      );

    indexDocument(db, docId);
    return db.prepare('SELECT * FROM entry WHERE id = ?').get(Number(res.lastInsertRowid));
  });

  /** Changes the data of an entry already marked. */
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/api/entry/:id',
    async (request, reply) => {
      const id = Number.parseInt(request.params.id, 10);
      const FIELDS = ['record_type', 'folio', 'date', 'abstract', 'transcription', 'notes'] as const;
      const body = { ...(request.body ?? {}) };

      const before = db.prepare('SELECT place_id FROM entry WHERE id = ?').get(id) as
        | { place_id: number | null }
        | undefined;

      // The place arrives as text and is normalised against the `place`
      // table: that way one place name written across twenty records is a
      // single entry and not twenty.
      if ('place' in body) {
        const name = String(body.place ?? '').trim();
        body.place_id = name ? ensurePlace(db, name) : null;
        delete body.place;
      }

      const changes = Object.entries(body).filter(
        ([k]) => (FIELDS as readonly string[]).includes(k) || k === 'place_id',
      );
      if (changes.length === 0) return reply.code(400).send({ error: 'Nothing to save' });

      const set = changes.map(([k]) => `${k} = ?`).join(', ');
      db.prepare(`UPDATE entry SET ${set}, updated_at = datetime('now') WHERE id = ?`).run(
        ...changes.map(([, v]) => (v === '' ? null : (v as string | number | null))),
        id,
      );

      if ('place_id' in body && before?.place_id && before.place_id !== body.place_id) {
        forgetIfUnused(db, before.place_id);
      }

      const entry = db
        .prepare(
          `SELECT a.*, l.name AS place_name FROM entry a
           LEFT JOIN place l ON l.id = a.place_id WHERE a.id = ?`,
        )
        .get(id) as { document_id: number } | undefined;
      // What is transcribed by hand is exactly what one wants to find.
      if (entry) indexDocument(db, entry.document_id);
      return entry;
    },
  );

  app.delete<{ Params: { id: string } }>('/api/entry/:id', async (request) => {
    const entry = db
      .prepare('DELETE FROM entry WHERE id = ? RETURNING document_id')
      .get(Number.parseInt(request.params.id, 10)) as { document_id: number } | undefined;
    if (entry) indexDocument(db, entry.document_id);
    return { deleted: true };
  });

  /* ---------- Who appears in each entry, in what role, how certain ---------- */

  // The roles come from the archive profile: a civil registry has no
  // godparents, and a notarial archive has grantors instead of spouses.
  const ROLES = roles();

  /** The roles that can be assigned, so the interface does not repeat them. */
  app.get('/api/roles', async () => ({ roles: ROLES, certezas: CERTAINTIES }));

  /**
   * Links a person to an entry, stating what part they played.
   *
   * The person comes from the Gramps tree when they are in it; when they are
   * not -- a godparent who will never enter the tree -- they are stored here
   * by name. The `certainty` field exists because in genealogy many
   * attributions are probable, and without recording that, a hypothesis ends
   * up passing for a fact.
   */
  app.post<{
    Params: { id: string };
    Body: { gramps_id?: string | null; name?: string; role?: string; certainty?: string; notes?: string };
  }>('/api/entry/:id/people', async (request, reply) => {
    const entryId = Number.parseInt(request.params.id, 10);
    const entry = db.prepare('SELECT document_id FROM entry WHERE id = ?').get(entryId) as
      | { document_id: number }
      | undefined;
    if (!entry) return reply.code(404).send({ error: 'No such entry' });

    const role = (request.body?.role ?? '').trim();
    if (!role) return reply.code(400).send({ error: 'Missing the role of the person' });

    const certainty = request.body?.certainty ?? 'certain';
    if (!CERTAINTIES.includes(certainty)) {
      return reply.code(400).send({ error: 'Unknown certainty' });
    }

    const grampsId = request.body?.gramps_id?.trim() || null;
    let name = (request.body?.name ?? '').trim();

    if (grampsId) {
      const p = ctx.gramps?.person(grampsId);
      if (p) name = [p.name, p.surname].filter(Boolean).join(' ').trim();
    }
    if (!name) return reply.code(400).send({ error: 'Missing the name of the person' });

    return inTransaction(db, () => {
      const personId = ensurePerson(db, name, grampsId);

      // Matching may have recognised someone already recorded under a
      // different spelling ('Isabel Jimenez' is the 'Ysabel Ximenez' of
      // another entry). This is said out loud, because otherwise the user
      // sees a name on screen they did not type and cannot tell where it
      // came from.
      const registered = db.prepare('SELECT name FROM person WHERE id = ?').get(personId) as {
        name: string;
      };
      const cotejada = registered.name !== name ? name : null;

      const res = db
        .prepare(
          `INSERT INTO link (person_id, entry_id, role, certainty, notes)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(person_id, entry_id, role)
           DO UPDATE SET certainty = excluded.certainty, notes = excluded.notes`,
        )
        .run(personId, entryId, role, certainty, request.body?.notes || null);
      indexDocument(db, entry.document_id);

      // With ON CONFLICT the returned identifier is useless if there was
      // a clash: the link is looked up by its real key.
      void res;
      const fila = db
        .prepare(
          `SELECT v.id, v.person_id, v.role, v.certainty, v.notes, p.name, p.gramps_id
           FROM link v JOIN person p ON p.id = v.person_id
           WHERE v.entry_id = ? AND v.person_id = ? AND v.role = ?`,
        )
        .get(entryId, personId, role) as Record<string, unknown>;

      return { ...fila, matched_from: cotejada };
    });
  });

  /** Changes the role, the certainty or the notes of a link. */
  app.put<{ Params: { id: string }; Body: { role?: string; certainty?: string; notes?: string } }>(
    '/api/link/:id',
    async (request, reply) => {
      const id = Number.parseInt(request.params.id, 10);
      const link = db.prepare('SELECT person_id, entry_id FROM link WHERE id = ?').get(id) as
        | { person_id: number; entry_id: number }
        | undefined;
      if (!link) return reply.code(404).send({ error: 'No such link' });

      const body = request.body ?? {};
      if (body.certainty && !CERTAINTIES.includes(body.certainty)) {
        return reply.code(400).send({ error: 'Unknown certainty' });
      }
      if ('role' in body && !String(body.role ?? '').trim()) {
        return reply.code(400).send({ error: 'Missing the role of the person' });
      }
      const taken = db.prepare('SELECT 1 FROM link WHERE person_id = ? AND entry_id = ? AND role = ? AND id <> ?');
      if (body.role && taken.get(link.person_id, link.entry_id, body.role, id)) {
        return reply.code(409).send({ error: 'That person already has that role in this entry' });
      }

      const changes = Object.entries(body).filter(([k]) =>
        ['role', 'certainty', 'notes'].includes(k),
      );
      if (changes.length === 0) return reply.code(400).send({ error: 'Nothing to save' });

      const set = changes.map(([k]) => `${k} = ?`).join(', ');
      db.prepare(`UPDATE link SET ${set} WHERE id = ?`).run(
        ...changes.map(([, v]) => (v === '' ? null : (v as string))),
        id,
      );

      return db
        .prepare(
          `SELECT v.id, v.person_id, v.role, v.certainty, v.notes, p.name, p.gramps_id
           FROM link v JOIN person p ON p.id = v.person_id WHERE v.id = ?`,
        )
        .get(id);
    },
  );

  app.delete<{ Params: { id: string } }>('/api/link/:id', async (request) => {
    const link = db
      .prepare(
        `DELETE FROM link WHERE id = ?
         RETURNING (SELECT document_id FROM entry WHERE id = entry_id) AS document_id`,
      )
      .get(Number.parseInt(request.params.id, 10)) as { document_id: number } | undefined;
    if (link) indexDocument(db, link.document_id);
    return { deleted: true };
  });

  /**
   * People already used in links, to suggest them while typing.
   *
   * This complements the Gramps search: the witnesses and godparents that
   * exist only in the archive show up here too.
   */
  app.get<{ Querystring: { q?: string } }>('/api/people', async (request) => {
    const q = (request.query.q ?? '').trim();
    if (!q) return [];
    const people = db
      .prepare(
        `SELECT p.id, p.name, p.gramps_id, p.match_key,
                (SELECT COUNT(*) FROM link v WHERE v.person_id = p.id) AS uses
         FROM person p
         ORDER BY uses DESC, p.name`,
      )
      .all() as Array<{ id: number; name: string; gramps_id: string | null; match_key: string | null; uses: number }>;

    // By the name as written, or by its key, which evens out old spellings.
    const byName = nameSearch(q);
    const byKey = nameSearch(matchKey(q));
    const found = people.flatMap(({ match_key, ...person }) => {
      const rank = byName(person.name) ?? byKey(match_key ?? '');
      return rank === null ? [] : [{ person, rank }];
    });
    found.sort((a, b) => a.rank - b.rank);
    return found.slice(0, 15).map((f) => f.person);
  });

  /**
   * Everyone already linked to a document, whether from the document record
   * or from an entry within it.
   */
  app.get<{ Querystring: Filters }>('/api/people/linked', async (request) => {
    const people = db
      .prepare(
        `SELECT pe.id, pe.name, pe.gramps_id, COUNT(DISTINCT x.document_id) AS documents
         FROM (${PERSON_DOCUMENTS}) x
         JOIN person pe ON pe.id = x.person_id
         JOIN document d ON d.id = x.document_id AND d.present = 1
         GROUP BY pe.id
         ORDER BY pe.name COLLATE NOCASE`,
      )
      .all() as Array<{ id: number; name: string; gramps_id: string | null; documents: number }>;

    // Under filters, each person counts only what passes them. Whoever has
    // nothing left stays in the list with 0, and goes last.
    const docs = facetDocuments(db, request.query, OWN.people);
    if (!docs) return people;
    const left = new Map(
      (
        db
          .prepare(
            `SELECT x.person_id, COUNT(DISTINCT x.document_id) AS n
             FROM (${PERSON_DOCUMENTS}) x
             WHERE x.document_id IN (SELECT value FROM json_each(?))
             GROUP BY x.person_id`,
          )
          .all(idList(docs)) as Array<{ person_id: number; n: number }>
      ).map((r) => [r.person_id, r.n]),
    );
    return people
      .map((p) => ({ ...p, documents: left.get(p.id) ?? 0 }))
      .sort((a, b) => Number(a.documents === 0) - Number(b.documents === 0));
  });

  /** All that is known of a person in the archive: where they appear and in what role. */
  app.get<{ Params: { id: string } }>('/api/person/:id', async (request, reply) => {
    const id = Number.parseInt(request.params.id, 10);
    const p = db.prepare('SELECT * FROM person WHERE id = ?').get(id);
    if (!p) return reply.code(404).send({ error: 'No such person' });

    const apariciones = db
      .prepare(
        `SELECT v.role, v.certainty, a.id AS entry_id, a.record_type, a.date, a.folio,
                d.id AS document_id, d.name AS file, d.thumbnail,
                l.name AS place_name
         FROM link v
         JOIN entry a ON a.id = v.entry_id
         JOIN document d ON d.id = a.document_id
         LEFT JOIN place l ON l.id = a.place_id
         WHERE v.person_id = ?
         ORDER BY a.date, d.name`,
      )
      .all(id);

    return { ...p, apariciones };
  });
}

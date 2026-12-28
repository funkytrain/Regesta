/** What is asked of the Gramps tree: people, what is missing, and who is who. */

import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ApiContext } from './api.js';
import type { DB } from './db.js';
import { readSetting, writeSetting, inTransaction } from './db.js';
import { gapsCsv } from './export.js';
import { typeSql, yearSql } from './effective.js';
import { EVENT, NotATreeError } from './gramps.js';
import { grampsRoots, isAllowedPath } from './folders.js';
import type { GrampsReader } from './gramps.js';
import { MatchIndex, suggestedRole } from './matching.js';
import { profileEpoch } from '../indexer/profile.js';
import type { Candidate } from './matching.js';
import { indexDocument } from './search-index.js';
import { registerConnections } from './connections.js';
import { CERTAINTIES, ensurePerson, linkedPeople, linkPerson, RECORD_PEOPLE, takeNamesFromTree } from './people.js';
import { roles } from '../indexer/filename-parser.js';

/** A document pending matching, with the candidates for each person. */
interface MatchRow {
  document: number;
  file: string;
  thumbnail: string | null;
  extension: string | null;
  unit_title: string | null;
  record_type: string | null;
  /** None when the document gives no date: then only the name is crossed. */
  year: number | null;
  /** The year read from the file name, which is what the queue is sorted by. */
  read_year: number | null;
  role: string;
  couple: boolean;
  /** The reading of the file name has not been reviewed yet. */
  unreviewed: boolean;
  people: Array<{ name: string; candidates: Candidate[] }>;
}

/**
 * An identification beyond possible doubt: every person named in the document
 * has a certain candidate. This is the only thing that can be linked in bulk
 * without anyone looking at it.
 */
function isFullyCertain(s: MatchRow): boolean {
  return s.people.every((p) => p.candidates[0]?.certainty === 'certain');
}

/**
 * Who is already linked to each document, by either route: from an entry or,
 * when `fromRecord` is set, from the record itself.
 */
function linkedByDocument(
  db: DB,
  fromRecord: boolean,
): Map<number, { ids: Set<string>; count: number }> {
  const rows = db
    .prepare(
      `SELECT x.document_id, pe.gramps_id FROM (
         SELECT a.document_id, v.person_id FROM link v JOIN entry a ON a.id = v.entry_id
         ${fromRecord ? 'UNION SELECT document_id, person_id FROM document_person' : ''}
       ) x JOIN person pe ON pe.id = x.person_id`,
    )
    .all() as Array<{ document_id: number; gramps_id: string | null }>;
  const out = new Map<number, { ids: Set<string>; count: number }>();
  for (const r of rows) {
    const e = out.get(r.document_id) ?? { ids: new Set<string>(), count: 0 };
    e.count++;
    if (r.gramps_id) e.ids.add(r.gramps_id);
    out.set(r.document_id, e);
  }
  return out;
}

/** Who has been ruled out for each document. */
function rejectedByDocument(db: DB): Map<number, Set<string>> {
  const rows = db.prepare('SELECT document_id, gramps_id FROM match_rejection').all() as Array<{
    document_id: number;
    gramps_id: string;
  }>;
  const out = new Map<number, Set<string>>();
  for (const r of rows) {
    const ids = out.get(r.document_id) ?? new Set<string>();
    out.set(r.document_id, ids.add(r.gramps_id));
  }
  return out;
}

/**
 * Matches against the tree everything that is described and not yet linked.
 *
 * It walks the whole archive, not one batch: both the queue and the bulk
 * acceptance need the same list, and splitting it would mean the 'accept the
 * certain ones' button acted only on what fitted on screen.
 *
 * Linked means linked by either route: from an entry, or from the record. The
 * latter are only walked on request.
 */
function matchPending(
  db: DB,
  idx: MatchIndex,
  { withRecordLinks = false } = {},
): MatchRow[] {
  const rows = db
    .prepare(
      `SELECT d.id, d.name AS file, p.status, d.thumbnail, d.extension,
              ${typeSql('de')} AS record_type,
              p.name AS name_1, p.name_2, de.people,
              ${yearSql('de')} AS year, p.year AS read_year,
              u.title AS unit_title
       FROM document d
       JOIN suggestion p ON p.document_id = d.id
       LEFT JOIN description de ON de.document_id = d.id
       LEFT JOIN unit u ON u.id = d.unit_id
       WHERE d.present = 1
         AND p.status IN ('accepted', 'pending')
       ORDER BY p.year, d.id`,
    )
    .all() as Array<{
    id: number;
    file: string;
    status: string;
    thumbnail: string | null;
    extension: string | null;
    record_type: string | null;
    name_1: string | null;
    name_2: string | null;
    people: string | null;
    year: number | null;
    read_year: number | null;
    unit_title: string | null;
  }>;

  const linked = linkedByDocument(db, !withRecordLinks);
  const rejected = rejectedByDocument(db);
  const out: MatchRow[] = [];

  for (const f of rows) {
    // The People field of the description overrides the names in the file
    // name. It is one text: '·' is what the form suggests between people and
    // '/' what accepting a suggestion writes. It holds as many people as the
    // document names: twins, a census page, a list of witnesses.
    const described = (f.people ?? '').split(/[·;/]/).map((n) => n.trim()).filter(Boolean);
    // An empty text is a deliberate "no one": it does not fall back either.
    const names =
      described.length > 0 || f.people !== null
        ? described
        : [f.name_1, f.name_2].filter((n): n is string => !!n);
    if (names.length === 0) continue;

    // Only a marriage with two names is a couple, where both leading to the
    // same event is what firms the match up. Anyone else named together
    // (twins, a census) is matched on their own.
    let blocks: Array<{ name: string; candidates: Candidate[] }>;
    let event: string | null = null;
    if (names.length === 2 && f.record_type === 'marriage') {
      const [n1, n2] = names as [string, string];
      const r = idx.forCouple(n1, n2, f.year || null, f.record_type);
      blocks = [
        { name: n1, candidates: r.first },
        { name: n2, candidates: r.second },
      ];
      event = r.event;
    } else {
      blocks = names.map((n) => ({
        name: n,
        candidates: f.year ? idx.for(n, f.year, f.record_type) : idx.forUndated(n, f.record_type),
      }));
    }
    // Whoever was ruled out for this document is not proposed for it again. A
    // name left with nobody for that reason leaves the screen: saying it is not
    // in the tree would be wrong.
    const no = rejected.get(f.id);
    if (no) {
      blocks = blocks.flatMap((b) => {
        const candidates = b.candidates.filter((c) => !no.has(c.gramps_id));
        return candidates.length === 0 && b.candidates.length > 0 ? [] : [{ ...b, candidates }];
      });
    }
    if (blocks.every((b) => b.candidates.length === 0)) continue;

    // Nobody has confirmed what the file name says, so however well it fits
    // nothing is certain: it stays for a person to look at and never goes in
    // with the bulk link.
    const unreviewed = f.status !== 'accepted';
    if (unreviewed) {
      for (const b of blocks) {
        b.candidates = b.candidates.map((c) =>
          c.certainty === 'certain' ? { ...c, certainty: 'probable' as const } : c,
        );
      }
    }

    // A document with some of its people already linked stays in the queue
    // for the rest: whoever was left out is still waiting. Those linked leave
    // the screen. A person counts as linked when one of their candidates is,
    // or when as many people are linked as the document names (someone chosen
    // by hand from the record, who was not among the candidates).
    let pending = blocks;
    const l = linked.get(f.id);
    if (l) {
      if (l.count >= names.length) continue;
      pending = blocks.filter((b) => !b.candidates.some((c) => l.ids.has(c.gramps_id)));
      if (!pending.some((b) => b.candidates.length > 0)) continue;
    }

    out.push({
      document: f.id,
      file: f.file,
      thumbnail: f.thumbnail,
      extension: f.extension,
      unit_title: f.unit_title,
      record_type: f.record_type,
      year: f.year,
      read_year: f.read_year,
      role: suggestedRole(f.record_type),
      couple: event !== null && pending.length === names.length,
      unreviewed,
      people: pending,
    });
  }

  return out;
}

export function registerGramps(app: FastifyInstance, ctx: ApiContext): void {
  const { db } = ctx;
  const ROLES = roles();

  /**
   * Index of tree names for matching, built on demand.
   *
   * Walking the thirteen thousand events takes a few seconds, so it is cached
   * and discarded when the copy is refreshed: a new tree means new names.
   */
  let indice: MatchIndex | null = null;
  // Its keys come from the profile: another profile, another index.
  let indiceDelPerfil = profileEpoch();
  const indiceSugerencias = (): MatchIndex | null => {
    if (!ctx.gramps?.open()) return null;
    if (indiceDelPerfil !== profileEpoch()) {
      indice = null;
      indiceDelPerfil = profileEpoch();
    }
    return (indice ??= new MatchIndex(ctx.gramps));
  };
  const olvidarIndice = (): void => {
    indice = null;
  };

  // The same matches as the People screen, linked or not: the map must not say
  // something else about the same document.
  registerConnections(app, ctx, () => {
    const idx = indiceSugerencias();
    return idx && { tree: idx, pending: () => matchPending(db, idx, { withRecordLinks: true }) };
  });

  /** State of the connection to the Gramps tree. */
  app.get('/api/gramps/status', async () => {
    const path = readSetting(db, 'gramps_path');
    const copied_at = readSetting(db, 'gramps_copied_at');
    if (!path) return { configured: false };

    const summary = ctx.gramps?.summary() ?? null;
    // A file that is no tree still opens, and has nobody in it.
    return { configured: true, path, copied_at, summary, available: !!summary?.people };
  });

  /** Brings in a copy of the tree. If it cannot, all stays as it was. */
  const bringIn = async (gramps: GrampsReader, path: string, reply: FastifyReply) => {
    try {
      const { copied_at } = await gramps.refresh(path);
      const sameTree = readSetting(db, 'gramps_path') === path;
      writeSetting(db, 'gramps_path', path);
      writeSetting(db, 'gramps_copied_at', copied_at);
      olvidarIndice();
      // Another tree may use the same identifiers for other people.
      if (sameTree) takeNamesFromTree(db, gramps.people());
      return { ok: true, copied_at, summary: gramps.summary() };
    } catch (e) {
      if (e instanceof NotATreeError) {
        return reply.code(422).send({
          error:
            'The copy does not contain a readable tree. Check that the path points to the Gramps sqlite.db.',
        });
      }
      return reply.code(400).send({ error: 'Could not read the copy', detail: String(e).slice(0, 160) });
    }
  };

  /**
   * Points at where the Gramps sqlite.db lives and brings in a copy.
   *
   * The original file is never opened: Gramps may have it open, and working
   * over a copy makes it impossible for this application to corrupt it.
   *
   * Only where whoever runs the server allows it. Refreshing is not limited:
   * it takes no path, just the one saved.
   */
  app.post<{ Body: { path?: string } }>('/api/gramps/connect', async (request, reply) => {
    const asked = String(request.body?.path ?? '').trim();
    if (!asked) return reply.code(400).send({ error: 'Missing path to the tree' });
    if (!ctx.gramps) return reply.code(503).send({ error: 'Gramps reader not available' });
    const path = resolve(asked);
    if (!(await isAllowedPath(await grampsRoots(db), path))) {
      return reply.code(403).send({
        error:
          'A Gramps tree cannot be read from that folder. Add the folder to REGESTA_GRAMPS_ROOTS and restart Regesta.',
      });
    }
    return bringIn(ctx.gramps, path, reply);
  });

  /** Refreshes the copy with the current state of the tree. */
  app.post('/api/gramps/refresh', async (_request, reply) => {
    const path = readSetting(db, 'gramps_path');
    if (!path || !ctx.gramps) {
      return reply.code(400).send({ error: 'No tree has been configured' });
    }
    return bringIn(ctx.gramps, path, reply);
  });

  /** Searches people in the tree, to link them to a document. */
  app.get<{ Querystring: { q?: string } }>('/api/gramps/people', async (request) => {
    const q = (request.query.q ?? '').trim();
    if (!q || !ctx.gramps) return [];
    return ctx.gramps.searchPeople(q, 20);
  });

  /** Context of a person: their events with participants, notes and citations. */
  app.get<{ Params: { id: string } }>('/api/gramps/person/:id', async (request, reply) => {
    if (!ctx.gramps) return reply.code(503).send({ error: 'Reader not available' });

    const p = ctx.gramps.person(request.params.id);
    if (!p) return reply.code(404).send({ error: 'Not in the tree' });

    return { ...p, events: ctx.gramps.eventsOfPerson(p.handle) };
  });

  /** What tells a person from their namesakes: dates, parents and spouses. */
  app.get<{ Params: { id: string } }>('/api/gramps/person/:id/portrait', async (request, reply) => {
    if (!ctx.gramps) return reply.code(503).send({ error: 'Reader not available' });
    const portrait = ctx.gramps.portrait(request.params.id);
    return portrait ?? reply.code(404).send({ error: 'Not in the tree' });
  });

  /**
   * Adds a person to a document, or removes them. A document can have
   * several: a marriage, a will or a census names more than one.
   *
   * The person is one of the tree (`gramps_id`), one already recorded here
   * (`person_id`), or a new one that exists only in Regesta (`name`).
   *
   * The link is stored in Regesta, never in Gramps.
   */
  app.post<{
    Body: {
      document?: number;
      gramps_id?: string;
      person_id?: number;
      name?: string;
      remove?: boolean;
    };
  }>(
    '/api/gramps/link',
    async (request, reply) => {
      const docId = request.body?.document;
      if (!docId) return reply.code(400).send({ error: 'Missing document' });

      const grampsId = request.body?.gramps_id?.trim() || null;
      const personId = Number(request.body?.person_id) || null;
      const localName = request.body?.name?.trim() || null;
      if (!grampsId && !personId && !localName) {
        return reply.code(400).send({ error: 'Missing the person' });
      }
      if (!db.prepare('SELECT 1 FROM document WHERE id = ?').get(docId)) {
        return reply.code(404).send({ error: 'No such document' });
      }
      if (personId && !db.prepare('SELECT 1 FROM person WHERE id = ?').get(personId)) {
        return reply.code(404).send({ error: 'No such person' });
      }

      inTransaction(db, () => {
        if (request.body.remove) {
          // Both routes onto the record, or the card would stay where it is.
          const who = 'COALESCE(?, (SELECT id FROM person WHERE gramps_id = ?))';
          db.prepare(
            `DELETE FROM document_person WHERE document_id = ? AND person_id = ${who}`,
          ).run(docId, personId, grampsId);
          db.prepare(
            `DELETE FROM link
             WHERE entry_id IN (SELECT id FROM entry WHERE document_id = ? AND crop_x IS NULL)
               AND person_id = ${who}`,
          ).run(docId, personId, grampsId);
          indexDocument(db, docId);
          return;
        }

        let id: number;
        if (grampsId) {
          // The person is recorded here only as a pointer: their genealogy
          // lives in Gramps and is not copied.
          const p = ctx.gramps?.person(grampsId);
          const name = p ? [p.name, p.surname].filter(Boolean).join(' ') : grampsId;
          id = ensurePerson(db, name, grampsId);
        } else if (personId) {
          id = personId;
        } else {
          // Someone who is not in the tree: witnesses, godparents, relatives
          // not yet researched. Reused when the same name was recorded before.
          id = ensurePerson(db, localName!, null);
        }
        db.prepare(
          'INSERT OR IGNORE INTO document_person (document_id, person_id) VALUES (?, ?)',
        ).run(docId, id);
        // A linked document counts as described.
        db.prepare('INSERT OR IGNORE INTO description (document_id) VALUES (?)').run(docId);
        indexDocument(db, docId);
      });

      return { ok: true, linked: linkedPeople(db, docId) };
    },
  );

  /**
   * Documents linked to a person in the tree.
   *
   * This is that person's documentary trail: everything held about them,
   * gathered in one place, without having to search by their name.
   */
  app.get<{ Params: { id: string } }>('/api/gramps/documents/:id', async (request) => {
    return db
      .prepare(
        `SELECT d.id, d.name, d.thumbnail, d.extension,
                ${typeSql()} AS record_type,
                ${yearSql()} AS year,
                COALESCE(des.title, des.people, p.name) AS person
         FROM (${RECORD_PEOPLE}) r
         JOIN person pe ON pe.id = r.person_id
         JOIN document d ON d.id = r.document_id
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id
         WHERE pe.gramps_id = ? AND d.present = 1
         ORDER BY year, d.name`,
      )
      .all(request.params.id);
  });

  /**
   * Documentary gaps: facts in the tree with no document backing them up.
   *
   * This is the one part of the application that looks not at what is held
   * but at what is missing: it turns the archive into a work plan for the
   * next archive visit.
   *
   * An event counts as covered when there is a document linked to that
   * person whose record type and year fit the event.
   */
  type GapsQuery = { type?: string; from?: string; to?: string; place?: string };
  type Gap = ReturnType<GrampsReader['eventsWithPerson']>[number] & { expected_record: string };

  const findGaps = (gramps: GrampsReader, query: GapsQuery): { covered: number; gaps: Gap[] } => {
    const eventos = gramps.eventsWithPerson();
    if (eventos.length === 0) return { covered: 0, gaps: [] };

    // Documents already linked, grouped by person.
    const linked = db
      .prepare(
        `SELECT pe.gramps_id AS person,
                ${typeSql()} AS record,
                ${yearSql()} AS year
         FROM document_person dp
         JOIN person pe ON pe.id = dp.person_id AND pe.gramps_id IS NOT NULL
         JOIN document d ON d.id = dp.document_id AND d.present = 1
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id`,
      )
      .all() as Array<{ person: string; record: string | null; year: number | null }>;

    const porPersona = new Map<string, Array<{ record: string | null; year: number | null }>>();
    const note = (person: string, record: string | null, year: number | null): void => {
      if (!porPersona.has(person)) porPersona.set(person, []);
      porPersona.get(person)!.push({ record, year });
    };
    for (const e of linked) note(e.person, e.record, e.year);

    // Today's link: whoever appears as the subject of a record. A godparent
    // or a witness does not cover their own event, only someone else's.
    const links = db
      .prepare(
        `SELECT pe.gramps_id AS person,
                COALESCE(NULLIF(a.record_type, 'unknown'), ${typeSql()}) AS record,
                COALESCE(CAST(substr(a.date, 1, 4) AS INTEGER), ${yearSql()}) AS year
         FROM link v
         JOIN person pe ON pe.id = v.person_id AND pe.gramps_id IS NOT NULL
         JOIN entry a ON a.id = v.entry_id
         JOIN document d ON d.id = a.document_id AND d.present = 1
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id
         WHERE v.role IN ('subject', 'deceased', 'spouse', 'other')`,
      )
      .all() as Array<{ person: string; record: string | null; year: number | null }>;
    for (const v of links) note(v.person, v.record, v.year);

    // What is not yet linked but identified beyond doubt by name and date
    // is also paper that is held: there is no point sending anyone to look
    // elsewhere for what is already in the archive waiting for the link to
    // be confirmed.
    const idx = indiceSugerencias();
    if (idx) {
      // A marriage whose record links only one spouse still has to count
      // for the other one.
      for (const s of matchPending(db, idx, { withRecordLinks: true })) {
        if (!isFullyCertain(s)) continue;
        for (const p of s.people) {
          const c = p.candidates[0];
          if (c) note(c.gramps_id, s.record_type, s.year);
        }
      }
    }

    // Which Regesta record type corresponds to each Gramps event type.
    const EQUIVALENT: Record<number, string> = {
      [EVENT.BIRTH]: 'baptism', // a birth is documented by the baptism entry
      [EVENT.DEATH]: 'burial',
      [EVENT.BAPTISM]: 'baptism',
      [EVENT.MARRIAGE]: 'marriage',
      [EVENT.CONFIRMATION]: 'confirmation',
      [EVENT.BURIAL]: 'burial',
    };

    const { type, from, to } = query;
    const anyoDesde = from ? Number.parseInt(from, 10) : null;
    const anyoHasta = to ? Number.parseInt(to, 10) : null;

    const gaps: Gap[] = [];
    const yaVistos = new Set<string>();
    let covered = 0;

    // Recent records cannot be consulted: parish and civil archives apply
    // closure periods, and asking for an entry from ten years ago leads
    // nowhere. What cannot be looked for is left out.
    const LIMITE_CONSULTABLE = new Date().getFullYear() - 25;

    for (const ev of eventos) {
      const esperado = EQUIVALENT[ev.type_code];
      // Only facts documented by a record are counted: a residence or an
      // occupation has no entry to look for.
      if (!esperado) continue;
      if (ev.year !== null && ev.year > LIMITE_CONSULTABLE) continue;

      const suyos = porPersona.get(ev.person_id) ?? [];
      // One year of tolerance is allowed: a baptism is usually days after
      // the birth, and register dates do not always agree with the tree.
      const cubierto = suyos.some(
        (d) =>
          (d.record === esperado || (esperado === 'baptism' && d.record === 'birth')) &&
          (ev.year === null || d.year === null || Math.abs(d.year - ev.year) <= 1),
      );

      if (cubierto) {
        covered++;
        continue;
      }

      if (type && esperado !== type) continue;
      if (anyoDesde !== null && (ev.year ?? 0) < anyoDesde) continue;
      if (anyoHasta !== null && (ev.year ?? 9999) > anyoHasta) continue;

      // The same fact can arrive by several routes -- spouses sharing a
      // marriage, or two references to the same death -- and repeating it
      // in the list gives a false impression of how much is missing.
      const clave = `${ev.person_id}|${esperado}|${ev.year ?? ''}`;
      if (yaVistos.has(clave)) continue;
      yaVistos.add(clave);

      gaps.push({ ...ev, expected_record: esperado });
    }

    // Most recent first: what is closer in time is usually the most
    // accessible in the archives and the first worth closing.
    gaps.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));

    return { covered, gaps };
  };

  app.get<{ Querystring: GapsQuery }>('/api/gaps', async (request, reply) => {
    if (!ctx.gramps) return reply.code(503).send({ error: 'Gramps is not connected' });
    const { covered, gaps } = findGaps(ctx.gramps, request.query);

    const byType = new Map<string, number>();
    for (const l of gaps) byType.set(l.expected_record, (byType.get(l.expected_record) ?? 0) + 1);

    return {
      total: covered + gaps.length,
      covered,
      gaps,
      byType: [...byType.entries()].map(([t, n]) => ({ type: t, n })).sort((a, b) => b.n - a.n),
    };
  });

  /** The same list, to take to the archive. */
  app.get<{ Querystring: GapsQuery }>('/api/gaps/csv', async (request, reply) => {
    if (!ctx.gramps) return reply.code(503).send({ error: 'Gramps is not connected' });
    let { gaps } = findGaps(ctx.gramps, request.query);
    // A single place, to take to that archive; an empty one is "no place given".
    const place = request.query.place;
    if (place !== undefined) gaps = gaps.filter((g) => (g.place ?? '') === place);

    const date = new Date().toISOString().slice(0, 10);
    return reply
      .type('text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="regesta-missing-${date}.csv"`)
      .send(gapsCsv(gaps));
  });

  /* ---------- Matching against the tree: person candidates ---------- */

  /**
   * Queue of documents whose person can be identified in the tree.
   *
   * Records not yet reviewed get in too, but marked as such and never
   * certain: the reading of the file name is only a guess until someone
   * confirms it, and the person linking can see that.
   *
   * `after` is the last document of the previous batch, as in the review.
   */
  app.get<{ Querystring: { limit?: string; after?: string; certainty?: string } }>(
    '/api/matches/queue',
    async (request, reply) => {
      const idx = indiceSugerencias();
      if (!idx) return reply.code(503).send({ error: 'No tree is connected' });

      const limit = Math.min(50, Math.max(1, Number.parseInt(request.query.limit ?? '20', 10)));
      const soloSeguras = request.query.certainty === 'certain';

      const all = matchPending(db, idx);
      const filtered = soloSeguras ? all.filter(isFullyCertain) : all;

      const after = Number.parseInt(request.query.after ?? '', 10) || null;
      const last = after
        ? (db.prepare('SELECT year FROM suggestion WHERE document_id = ?').get(after) as
            | { year: number | null }
            | undefined)
        : undefined;
      const upcoming = last
        ? filtered.filter((r) => {
            const [year, lastYear] = [r.read_year ?? -1, last.year ?? -1];
            return year > lastYear || (year === lastYear && r.document > after!);
          })
        : filtered;

      // An empty queue means something different when nothing has been
      // reviewed yet, and the screen has to be able to say which.
      const reviewed = (
        db
          .prepare(
            `SELECT COUNT(DISTINCT p.document_id) AS n FROM suggestion p
             JOIN document d ON d.id = p.document_id
             WHERE p.status = 'accepted' AND d.present = 1`,
          )
          .get() as { n: number }
      ).n;

      // Only for what goes on screen: reading the whole tree's people would
      // cost far more than the batch needs.
      const results = upcoming.slice(0, limit).map((row) => ({
        ...row,
        people: row.people.map((p) => ({
          ...p,
          candidates: p.candidates.map((c) => ({
            ...c,
            portrait: ctx.gramps?.portrait?.(c.gramps_id) ?? null,
          })),
        })),
      }));

      return {
        results,
        total: filtered.length,
        certain_count: all.filter(isFullyCertain).length,
        reviewed,
      };
    },
  );

  /**
   * Links in one go everything whose identification admits no doubt.
   *
   * It is kept apart from the queue because it spans the whole archive, not
   * the batch currently on screen: pressing it twenty times to work through
   * the batches would be exactly the labour this screen exists to avoid.
   */
  app.post('/api/matches/accept-certain', async (_request, reply) => {
    const idx = indiceSugerencias();
    if (!idx) return reply.code(503).send({ error: 'No tree is connected' });

    const certain_count = matchPending(db, idx).filter(isFullyCertain);
    let saved = 0;

    inTransaction(db, () => {
      for (const s of certain_count) {
        for (const p of s.people) {
          const c = p.candidates[0];
          if (c?.certainty !== 'certain') continue;
          linkPerson(db, s.document, c.gramps_id, c.name, s.role, 'certain');
          saved++;
        }
      }
    });

    return { saved, documents: certain_count.length };
  });

  /**
   * Rules tree people out for a document, or with `undo` takes that back.
   * Kept in Regesta: nothing is written to Gramps.
   */
  app.post<{ Body: { document?: number; gramps_ids?: string[]; undo?: boolean } }>(
    '/api/matches/reject',
    async (request, reply) => {
      const { document, gramps_ids: ids, undo } = request.body ?? {};
      if (!Array.isArray(ids) || ids.length === 0 || ids.some((i) => typeof i !== 'string' || !i)) {
        return reply.code(400).send({ error: 'Missing the person' });
      }
      if (!db.prepare('SELECT 1 FROM document WHERE id = ?').get(document ?? 0)) {
        return reply.code(404).send({ error: 'No such document' });
      }

      const statement = db.prepare(
        undo
          ? 'DELETE FROM match_rejection WHERE document_id = ? AND gramps_id = ?'
          : 'INSERT OR IGNORE INTO match_rejection (document_id, gramps_id) VALUES (?, ?)',
      );
      inTransaction(db, () => {
        for (const id of ids) statement.run(document!, id);
      });
      return { ok: true };
    },
  );

  /**
   * Confirms suggested links.
   *
   * Each one creates, if needed, the entry representing the record within the
   * document: until now that only existed once marked by hand over the image,
   * and here the whole document is taken to be that entry.
   */
  app.post<{
    Body: {
      links?: Array<{
        document: number;
        gramps_id: string;
        name: string;
        role?: string;
        certainty?: string;
      }>;
    };
  }>('/api/matches/accept', async (request, reply) => {
    const list = request.body?.links ?? [];
    if (!Array.isArray(list) || list.length === 0) {
      return reply.code(400).send({ error: 'No links to save' });
    }
    for (const v of list) {
      if (v.certainty && !CERTAINTIES.includes(v.certainty)) {
        return reply.code(400).send({ error: `Unknown certainty: ${v.certainty}` });
      }
      if (v.role && !ROLES.includes(v.role)) {
        return reply.code(400).send({ error: `Unknown role: ${v.role}` });
      }
    }

    let saved = 0;

    inTransaction(db, () => {
      for (const v of list) {
        if (linkPerson(db, v.document, v.gramps_id, v.name, v.role, v.certainty)) saved++;
      }
    });

    return { saved };
  });
}

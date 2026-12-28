/**
 * Query API.
 *
 * Serves records, searches, thumbnails and the documents themselves to the
 * browser. Everything that touches the user's disk does so read-only.
 */

import { stat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { DB } from './db.js';
import { readSetting, writeSetting, inTransaction } from './db.js';
import { registerBadRequests } from './bad-requests.js';
import { allowedRoots, isAllowedPath } from './folders.js';
import { indexDocument } from './search-index.js';
import { placeIndex, placeKey, registerPlaces } from './places.js';
import { registerPlaceLinks } from './place-links.js';
import { registerProvenances } from './provenances.js';
import { registerEntries } from './entries.js';
import { registerPeople } from './people-api.js';
import { registerExport } from './export-api.js';
import { registerProfileApi } from './profile-setting.js';
import { registerBackups } from './backups-api.js';
import { imagePages, registerFiles } from './files.js';
import { registerGramps } from './gramps-api.js';
import { linkedPeople, PERSON_DOCUMENTS, RECORD_PEOPLE } from './people.js';
import { DOCUMENTS_PER_UNIT, registerScheme, unitPath } from './scheme.js';
import { buildFilter, facetDocuments, idList, OWN, type Filters } from './facets.js';
import type { Backups } from './backup.js';
import type { GrampsReader } from './gramps.js';
import {
  typeSql, yearSql, endDateSql, plausibleYearSql, isPlausibleYear, openWarnings,
  peopleSql, secondPersonSql, placeSql, isNonRecordType, NON_RECORD_SQL, titleFromFileName,
} from './effective.js';

export interface ApiContext {
  db: DB;
  thumbnailDir: string;
  watcher?: {
    state: {
      active: boolean;
      pending: number;
      processed: number;
      lastChange: string | null;
      lastSweep: string | null;
      sweeping: boolean;
      text?: { reading: boolean; pending: number; unreadable: number };
    };
    sweep: () => Promise<void>;
    changeRoot?: (next: string) => Promise<void>;
  } | null;
  /** Reader for the Gramps tree. Read-only, and over a copy. */
  gramps?: GrampsReader | null;
  /** The backups of the catalogue. */
  backups?: Pick<Backups, 'status' | 'list' | 'runNow' | 'setKeep'> | null;
}

export function registerApi(app: FastifyInstance, ctx: ApiContext): void {
  const { db } = ctx;
  registerBadRequests(app);
  registerPlaces(app, db);
  registerPlaceLinks(app, db, ctx.gramps);
  registerProvenances(app, db);
  registerScheme(app, db);
  registerEntries(app, ctx);
  registerPeople(app, ctx);
  registerGramps(app, ctx);
  registerFiles(app, ctx);
  registerExport(app, ctx);
  registerProfileApi(app, db);
  registerBackups(app, ctx);

  /** Summary for the home screen. */
  app.get('/api/summary', async () => {
    const docs = db.prepare('SELECT COUNT(*) AS n FROM document WHERE present = 1').get() as { n: number };
    const byType = db
      .prepare(
        `SELECT ${typeSql()} AS type, COUNT(*) AS n
         FROM document d
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id
         WHERE d.present = 1 AND ${typeSql()} IS NOT NULL
         GROUP BY type ORDER BY n DESC`,
      )
      .all();
    const review = db
      .prepare(
        // Present documents only, like the review queue itself: without this,
        // suggestions for files that are gone kept adding up for ever.
        `SELECT COUNT(*) AS n FROM suggestion p JOIN document d ON d.id = p.document_id
         WHERE p.status = 'pending' AND p.confidence < 0.9 AND d.present = 1`,
      )
      .get() as { n: number };
    // Plausible years only: some names carry bundle reference codes or
    // download identifiers that look like dates.
    const range = db
      .prepare(
        `SELECT MIN(${yearSql()}) AS first_year, MAX(${yearSql()}) AS last_year
         FROM document d
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id
         WHERE ${plausibleYearSql()} AND d.present = 1`,
      )
      .get();
    const duplicates = db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT hash FROM document WHERE present = 1 GROUP BY hash HAVING COUNT(*) > 1
         )`,
      )
      .get() as { n: number };

    // Breakdown by format family, for the interface filter.
    const byFormat = db
      .prepare(
        `SELECT CASE
                  WHEN extension IN ('.jpg','.jpeg','.png','.gif','.bmp','.tif','.tiff','.webp') THEN 'image'
                  WHEN extension = '.pdf' THEN 'pdf'
                  WHEN extension IN ('.txt','.md') THEN 'text'
                  WHEN extension IN ('.html','.htm') THEN 'html'
                  WHEN extension IN ('.doc','.docx','.odt','.rtf') THEN 'document'
                  ELSE 'otro'
                END AS format,
                COUNT(*) AS n
         FROM document WHERE present = 1
         GROUP BY format ORDER BY n DESC`,
      )
      .all();
    const ultima = db
      .prepare('SELECT * FROM index_run ORDER BY id DESC LIMIT 1')
      .get();

    return {
      documents: docs.n,
      byType,
      byFormat,
      toReview: review.n,
      range,
      duplicates: duplicates.n,
      ultimaPasada: ultima,
      // The archive made up for trying the program out (npm run demo).
      demo: readSetting(db, 'demo') === '1',
    };
  });

  /**
   * The indexed folder and what the mount contains.
   *
   * The container only sees what has been mounted into it, so the available
   * folders are listed: that is how the user can tell what they may choose
   * without having to guess paths.
   */
  app.get('/api/folder', async () => {
    const root = readSetting(db, 'document_root');
    const docs = (
      db.prepare('SELECT COUNT(*) AS n FROM document WHERE present = 1').get() as { n: number }
    ).n;

    // Candidates: the folders that may be indexed and what hangs off them.
    const candidates: Array<{ path: string; entries: number }> = [];
    const offer = (path: string, entries: number): void => {
      if (!candidates.some((c) => c.path === path)) candidates.push({ path, entries });
    };
    for (const base of await allowedRoots(db)) {
      try {
        const hijas = await readdir(base, { withFileTypes: true });
        const folders = hijas.filter((h) => h.isDirectory() && !h.name.startsWith('.'));
        offer(base, folders.length);
        for (const c of folders.slice(0, 40)) offer(join(base, c.name), -1);
      } catch {
        /* not there at the moment: it cannot be chosen */
      }
    }

    return { root, documents: docs, candidates };
  });

  /**
   * Changes the indexed folder.
   *
   * Documents from the previous folder are flagged missing rather than
   * deleted: if the user switches back, the description is still there.
   * Deleting them is not offered here at all: with no accounts, one request
   * from anywhere on the network would be enough to lose the whole catalogue.
   */
  app.post<{ Body: { path?: string } }>(
    '/api/folder',
    async (request, reply) => {
      const asked = String(request.body?.path ?? '').trim();
      if (!asked) return reply.code(400).send({ error: 'Missing path' });
      const path = resolve(asked);

      if (!(await isAllowedPath(await allowedRoots(db), path))) {
        return reply.code(403).send({
          error:
            'That folder cannot be indexed from here. Index it from the command line, or add it to REGESTA_ROOTS.',
        });
      }

      try {
        const info = await stat(path);
        if (!info.isDirectory()) {
          return reply.code(400).send({ error: 'That path is not a folder' });
        }
      } catch {
        return reply.code(404).send({
          error:
            'The container cannot see that folder. Check docker-compose.yml: only what is mounted exists.',
        });
      }

      const anterior = readSetting(db, 'document_root');
      if (anterior === path) return { ok: true, sinCambios: true };

      inTransaction(db, () => {
        // What was in the previous folder stops being present, but its
        // record is kept: changing folder must not destroy years of
        // description.
        db.prepare('UPDATE document SET present = 0').run();
        writeSetting(db, 'document_root', path);
      });

      // Watching follows the new folder and sweeps it. The sweep is not
      // awaited: over thousands of files it takes minutes, and the interface
      // queries the state in the meantime.
      void ctx.watcher?.changeRoot?.(path);

      return { ok: true, path, anterior, indexando: true };
    },
  );

  /** State of the folder watching. */
  app.get('/api/watch', async () => {
    if (!ctx.watcher) return { active: false, available: false };
    return { ...ctx.watcher.state, available: true };
  });

  /** Launches a full sweep at the user's request. */
  app.post('/api/watch/sweep', async (_request, reply) => {
    if (!ctx.watcher) {
      return reply.code(503).send({ error: 'Watching is not active' });
    }
    if (ctx.watcher.state.sweeping) return { alreadyRunning: true };

    // It is not awaited: a sweep over thousands of files takes a while, and
    // the interface queries the state in the meantime.
    void ctx.watcher.sweep();
    return { started: true };
  });

  /** Search with filters. */
  app.get<{
    Querystring: {
      q?: string;
      type?: string;
      from?: string;
      to?: string;
      unit?: string;
      format?: string;
      tag?: string;
      century?: string;
      review?: string;
      person?: string;
      place?: string;
      page?: string;
      perPage?: string;
      sort?: string;
    };
  }>('/api/search', async (request) => {
    const { sort, unit, person, tag } = request.query;
    const page = Math.max(1, Number.parseInt(request.query.page ?? '1', 10) || 1);
    // The high cap allows the 'all' option in the selector. The query is
    // instant at any size; what costs is the browser painting those
    // thumbnails, and lazy image loading absorbs that.
    const perPage = Math.min(
      50000,
      Math.max(1, Number.parseInt(request.query.perPage ?? '60', 10) || 60),
    );

    const { where: donde, values, text } = buildFilter(db, request.query);

    const total = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM document d
           LEFT JOIN suggestion p ON p.document_id = d.id
           LEFT JOIN description des ON des.document_id = d.id
           WHERE ${donde}`,
        )
        .get(...values) as { n: number }
    ).n;

    // 'best' puts well-read records with an image first: that is what the
    // home screen shows, where ordering by year would surface the handful of
    // documents whose year was misread.
    const ordenSql =
      sort === 'best'
        ? `p.confidence DESC, d.thumbnail IS NULL, ${yearSql()} DESC`
        : `${yearSql()} IS NULL, ${yearSql()}, d.name`;

    // If something was searched for, the snippet of the document where it
    // appears is fetched too: without seeing it, a content hit does not say
    // why it is there.
    const fragmentos = new Map<number, string>();
    if (text?.contents) {
      try {
        const found = db
          .prepare(
            `SELECT document_id, snippet(document_search, 0, '[', ']', '...', 18) AS snippet
             FROM document_search WHERE document_search MATCH ? LIMIT 400`,
          )
          .all(text.contents) as Array<{ document_id: number; snippet: string }>;
        for (const f of found) fragmentos.set(f.document_id, f.snippet);
      } catch {
        // A query FTS5 cannot parse must not bring the search down.
      }
    }

    const rows = db
      .prepare(
        `SELECT d.id, d.path, d.name, d.mime, d.bytes, d.thumbnail, d.width, d.height,
                d.unit_id, d.extension,
                -- Lo descrito a mano manda sobre lo deducido del name.
                ${typeSql()} AS record_type,
                ${peopleSql()} AS person,
                ${secondPersonSql()} AS person_2,
                ${yearSql()} AS year,
                des.title, ${endDateSql()} AS end_date,
                des.place, des.abstract,
                p.page, p.confidence, p.warnings,
                des.record_type AS described_type, des.people AS described_people,
                des.date AS described_date,
                des.document_id IS NOT NULL AS described,
                p.status AS suggestion_status,
                u.title AS unit_title,
                -- Copies of the same content in other folders: flagged in
                -- the preview so the same document is not opened twice.
                -- Resolved with an up-front aggregation rather than a
                -- per-row subquery, which took seconds across thousands of
                -- results.
                COALESCE(h.n, 1) - 1 AS copies
         FROM document d
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id
         LEFT JOIN unit u ON u.id = d.unit_id
         LEFT JOIN (
           SELECT hash, COUNT(*) AS n FROM document
           WHERE present = 1 GROUP BY hash HAVING COUNT(*) > 1
         ) h ON h.hash = d.hash
         WHERE ${donde}
         ORDER BY ${ordenSql}
         LIMIT ? OFFSET ?`,
      )
      .all(...values, perPage, (page - 1) * perPage);

    // Tags of the returned documents, in a single query. The ids go as one
    // list: SQLite takes no more than 32,766 values, and there may be more.
    const ids = new Set((rows as Array<{ id: number }>).map((f) => f.id));
    const etiquetasPorDoc = new Map<number, Array<{ id: number; name: string; color: string | null }>>();
    if (ids.size > 0) {
      const marcas = db
        .prepare(
          `SELECT de.document_id, e.id, e.name, e.color
           FROM document_tag de JOIN tag e ON e.id = de.tag_id
           WHERE de.document_id IN (SELECT value FROM json_each(?))
           ORDER BY e.position, e.name`,
        )
        .all(idList(ids)) as Array<{ document_id: number; id: number; name: string; color: string | null }>;

      for (const m of marcas) {
        if (!etiquetasPorDoc.has(m.document_id)) etiquetasPorDoc.set(m.document_id, []);
        etiquetasPorDoc.get(m.document_id)!.push({ id: m.id, name: m.name, color: m.color });
      }
    }

    // People linked from the record, also in a single query.
    const linkedByDoc = new Map<number, Array<{ name: string; gramps_id: string | null }>>();
    if (ids.size > 0) {
      const links = db
        .prepare(
          `SELECT r.document_id, pe.name, pe.gramps_id
           FROM (${RECORD_PEOPLE}) r JOIN person pe ON pe.id = r.person_id
           WHERE r.document_id IN (SELECT value FROM json_each(?))
           ORDER BY r.via, r.n`,
        )
        .all(idList(ids)) as Array<{ document_id: number; name: string; gramps_id: string | null }>;

      for (const l of links) {
        if (!linkedByDoc.has(l.document_id)) linkedByDoc.set(l.document_id, []);
        linkedByDoc.get(l.document_id)!.push({ name: l.name, gramps_id: l.gramps_id });
      }
    }

    // Each result gets the snippet where what was searched for appears.
    const results = (rows as Array<Record<string, any>>).map((row) => ({
      ...withOpenWarnings(row),
      snippet: fragmentos.get(row.id) ?? null,
      tags: etiquetasPorDoc.get(row.id) ?? [],
      linked: linkedByDoc.get(row.id) ?? [],
    }));

    // What the filters that arrive as an identifier are called, to say so on
    // screen.
    const nameOf = (sql: string, id: string | undefined): string | null =>
      id ? ((db.prepare(sql).get(Number.parseInt(id, 10)) as { name: string } | undefined)?.name ?? null) : null;
    const names = {
      unit: nameOf('SELECT title AS name FROM unit WHERE id = ?', unit),
      person: nameOf('SELECT name FROM person WHERE id = ?', person),
      tags: (tag?.split(',') ?? []).map((id) => ({
        id,
        name: nameOf('SELECT name FROM tag WHERE id = ?', id),
      })),
    };

    // What each pattern with wildcards was taken to mean.
    return { total, page, perPage, names, results, expanded: text?.expanded ?? [] };
  });

  /** Full record of a document. */
  app.get<{ Params: { id: string } }>('/api/document/:id', async (request, reply) => {
    const id = Number.parseInt(request.params.id, 10);
    const doc = db
      .prepare(
        `SELECT d.*, p.record_type, p.name AS person, p.name_2 AS person_2,
                p.year, p.page, p.confidence, p.warnings, p.status AS suggestion_status
         FROM document d LEFT JOIN suggestion p ON p.document_id = d.id
         WHERE d.id = ?`,
      )
      .get(id);

    if (!doc) return reply.code(404).send({ error: 'No such document' });

    const unit = (doc as { unit_id: number | null }).unit_id;
    const path_to_root = unit ? unitPath(db, unit) : [];
    const twins = db
      .prepare('SELECT id, path FROM document WHERE hash = ? AND id != ? AND present = 1')
      .all((doc as { hash: string }).hash, id);

    const tags = db
      .prepare(
        `SELECT e.id, e.name, e.color FROM document_tag de
         JOIN tag e ON e.id = de.tag_id
         WHERE de.document_id = ? ORDER BY e.position, e.name`,
      )
      .all(id);

    const description = db
      .prepare(
        `SELECT d.*, pr.name AS provenance_name,
                pr.source_archive AS provenance_archive,
                pr.original_reference AS provenance_reference,
                pr.consulted_on AS provenance_consulted_on,
                pr.url AS provenance_url
         FROM description d
         LEFT JOIN provenance pr ON pr.id = d.provenance_id
         WHERE d.document_id = ?`,
      )
      .get(id);

    const effective = db
      .prepare(
        `SELECT ${typeSql()} AS record_type,
                ${peopleSql()} AS person,
                ${secondPersonSql()} AS person_2,
                ${placeSql()} AS place,
                ${yearSql()} AS year,
                ${endDateSql()} AS end_date
         FROM document d
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id
         WHERE d.id = ?`,
      )
      .get(id) as Record<string, unknown>;

    return {
      ...doc,
      ...effective,
      warnings: openWarnings(
        (doc as { warnings: string | null }).warnings,
        (description ?? {}) as Record<string, string | null>,
      ),
      path_to_root,
      duplicates: twins,
      image_pages: await imagePages(db, id),
      tags,
      linked: linkedPeople(db, id),
      recorded: db
        .prepare(
          `SELECT pe.id, pe.name, pe.gramps_id, v.role, v.certainty
           FROM entry a
           JOIN link v ON v.entry_id = a.id
           JOIN person pe ON pe.id = v.person_id
           WHERE a.document_id = ? ORDER BY a.id, v.id`,
        )
        .all(id),
      description: description ?? null,
    };
  });

  /**
   * Folder tree for the side panel, with what hangs off each one.
   *
   * The count is cumulative: a folder also shows what is in its subfolders,
   * which is what one expects when looking at a tree.
   */
  app.get<{ Querystring: Filters }>('/api/tree/folders', async (request) => {
    // With filters active, each folder counts only what passes them (leaving
    // the folder itself out: the other folders stay to be chosen).
    const docs = facetDocuments(db, request.query, OWN.folders);
    const nodes = db
      .prepare(
        docs
          ? `SELECT u.id, u.parent_id, u.level, u.title, COALESCE(c.n, 0) AS own
             FROM unit u LEFT JOIN (
               SELECT unit_id, COUNT(*) AS n FROM document
               WHERE present = 1 AND id IN (SELECT value FROM json_each(?)) GROUP BY unit_id
             ) c ON c.unit_id = u.id
             ORDER BY u.position, u.title`
          : `SELECT u.id, u.parent_id, u.level, u.title, COALESCE(c.n, 0) AS own
             FROM unit u LEFT JOIN (${DOCUMENTS_PER_UNIT}) c ON c.unit_id = u.id
             ORDER BY u.position, u.title`,
      )
      .all(...(docs ? [idList(docs)] : [])) as Array<{
      id: number;
      parent_id: number | null;
      title: string;
      own: number;
    }>;

    // Cumulative count, from the leaves towards the root.
    const hijos = new Map<number | null, number[]>();
    for (const n of nodes) {
      const k = n.parent_id;
      if (!hijos.has(k)) hijos.set(k, []);
      hijos.get(k)!.push(n.id);
    }
    const porId = new Map(nodes.map((n) => [n.id, n]));
    const total = new Map<number, number>();

    const sumar = (id: number): number => {
      if (total.has(id)) return total.get(id)!;
      const n = porId.get(id)!;
      let t = n.own;
      for (const h of hijos.get(id) ?? []) t += sumar(h);
      total.set(id, t);
      return t;
    };
    for (const n of nodes) sumar(n.id);

    return nodes.map((n) => ({ ...n, documents: total.get(n.id) ?? 0 }));
  });

  /** Tree by record type and century, to walk the archive chronologically. */
  app.get<{ Querystring: Filters }>('/api/tree/record-types', async (request) => {
    const count = (docs: Set<number> | null) =>
      db
        .prepare(
          `SELECT ${typeSql()} AS type,
                  CASE WHEN ${plausibleYearSql()}
                       THEN (${yearSql()} / 100) * 100 END AS century,
                  COUNT(*) AS n
           FROM document d
           LEFT JOIN suggestion p ON p.document_id = d.id
           LEFT JOIN description des ON des.document_id = d.id
           WHERE d.present = 1 AND ${typeSql()} IS NOT NULL
             ${docs ? 'AND d.id IN (SELECT value FROM json_each(?))' : ''}
           GROUP BY type, century
           ORDER BY type, century`,
        )
        .all(...(docs ? [idList(docs)] : [])) as Array<{
        type: string;
        century: number | null;
        n: number;
      }>;

    const all = count(null);
    // Under filters every type and century stays in the list, with what is
    // left of it: one that has nothing left shows 0 instead of vanishing.
    const docs = facetDocuments(db, request.query, OWN.recordTypes);
    const left = docs ? new Map(count(docs).map((r) => [`${r.type}|${r.century}`, r.n])) : null;

    const byType = new Map<string, { type: string; total: number; centuries: Array<{ century: number | null; n: number }> }>();
    for (const f of all) {
      const n = left ? (left.get(`${f.type}|${f.century}`) ?? 0) : f.n;
      if (!byType.has(f.type)) byType.set(f.type, { type: f.type, total: 0, centuries: [] });
      const t = byType.get(f.type)!;
      t.total += n;
      t.centuries.push({ century: f.century, n });
    }
    return [...byType.values()].sort((a, b) => b.total - a.total);
  });

  const DESCRIPTION_FIELDS = [
    'title', 'record_type', 'date', 'end_date', 'folio',
    'people', 'place', 'abstract', 'transcription', 'notes',
    'creator', 'medium', 'condition', 'reference_code',
  ] as const;

  /**
   * Writes some fields of the description of a document. Must run inside a
   * transaction: it is shared by the single and the batch endpoints.
   */
  const writeDescription = (id: number, changes: Array<[string, string | null]>): void => {
    db.prepare('INSERT OR IGNORE INTO description (document_id) VALUES (?)').run(id);

    const set = changes.map(([k]) => `${k} = ?`).join(', ');
    db.prepare(`UPDATE description SET ${set}, updated_at = datetime('now') WHERE document_id = ?`)
      // People is the one field with a fallback (the name read from the
      // file): there NULL means "never described" and '' "deliberately empty",
      // as for a geography volume that is about no one.
      .run(...changes.map(([k, v]) => (v === '' && k !== 'people' ? null : v)), id);

    // Text described by hand enters the search: an abstract or a
    // transcription is exactly what one wants to be able to find.
    indexDocument(db, id);

    // Describing by hand any of the fields the review decides on settles that
    // review: what the user writes overrides what was read from the name.
    // Without this the suggestion would stay pending forever and the
    // document would reappear in the queue after being corrected.
    if (changes.some(([k]) => k === 'record_type' || k === 'people' || k === 'date')) {
      settleReview(id, changes.find(([k]) => k === 'record_type')?.[1]);
    }
  };

  /**
   * Settles the review of a document described by hand, as what its type
   * says it is. A book or a photograph is «not a record», whatever else is
   * written about it: clearing its People, or naming who is in the photograph,
   * must not turn it into one. Choosing a record type for a document dismissed
   * earlier says that it is one after all.
   */
  const settleReview = (id: number, typeWritten: string | null | undefined): void => {
    const s = db
      .prepare('SELECT status, copied FROM suggestion WHERE document_id = ?')
      .get(id) as { status: string; copied: string | null } | undefined;
    if (!s) return;
    const { record_type: type } = db
      .prepare('SELECT record_type FROM description WHERE document_id = ?')
      .get(id) as { record_type: string | null };

    if (isNonRecordType(type)) {
      if (s.status === 'rejected') return;
      // What accepting it as a record copied from the file name was about an
      // act it is not: it goes, unless the user changed it since.
      if (s.status === 'accepted' && s.copied) removeCopied(id, s.copied);
      db.prepare(
        `UPDATE suggestion SET status = 'rejected', batch = NULL, copied = NULL,
                decided_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
         WHERE document_id = ?`,
      ).run(id);
      return;
    }

    const madeRecord = Boolean(typeWritten) && typeWritten !== 'unknown';
    if (s.status === 'pending' || (s.status === 'rejected' && madeRecord)) {
      db.prepare(
        `UPDATE suggestion SET status = 'accepted', batch = NULL, copied = NULL,
                decided_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
         WHERE document_id = ?`,
      ).run(id);
    }
  };

  /**
   * Takes out of the description what a review decision wrote into it, field
   * by field, where it still holds what was written: anything the user
   * changed afterwards stays.
   */
  const removeCopied = (id: number, copied: string): void => {
    const fields = JSON.parse(copied) as Record<string, string>;
    for (const field of ['record_type', 'people', 'place', 'date', 'end_date', 'title']) {
      if (fields[field] === undefined) continue;
      db.prepare(
        `UPDATE description SET ${field} = NULL, updated_at = datetime('now')
         WHERE document_id = ? AND ${field} = ?`,
      ).run(id, fields[field]);
    }
  };

  /**
   * Saves the description of a document.
   *
   * Only the fields that arrive are touched, so the interface can save a
   * single field as it is typed without dragging the rest along.
   */
  app.put<{ Params: { id: string }; Body: Record<string, string | null> }>(
    '/api/description/:id',
    async (request, reply) => {
      const id = Number.parseInt(request.params.id, 10);
      const exists = db.prepare('SELECT 1 FROM document WHERE id = ?').get(id);
      if (!exists) return reply.code(404).send({ error: 'No such document' });

      const changes = Object.entries(request.body ?? {}).filter(([k]) =>
        (DESCRIPTION_FIELDS as readonly string[]).includes(k),
      ) as Array<[string, string | null]>;
      if (changes.length === 0) return reply.code(400).send({ error: 'Nothing to save' });

      inTransaction(db, () => writeDescription(id, changes));

      return db.prepare('SELECT * FROM description WHERE document_id = ?').get(id);
    },
  );

  /**
   * Batch editing. Only the fields that make sense to share between many
   * documents can be written this way: what identifies one document (title,
   * people, transcription, notes...) stays out of reach.
   */
  const BATCH_FIELDS = ['record_type', 'place', 'date', 'end_date', 'creator'] as const;

  /**
   * What the selected documents have in common: for each field its value if
   * they all agree, and for each tag how many of them carry it. The interface
   * shows "<multiple values>" and partial tags from this.
   */
  app.post<{ Body: { documents?: number[] } }>('/api/batch/state', async (request, reply) => {
    const ids = new Set((request.body?.documents ?? []).map(Number).filter(Boolean));
    if (ids.size === 0) return reply.code(400).send({ error: 'No documents' });

    const rows = db
      .prepare(
        `SELECT d.id, ${typeSql()} AS record_type, des.place, des.date, des.end_date, des.creator,
                d.unit_id, des.provenance_id
         FROM document d
         LEFT JOIN suggestion p ON p.document_id = d.id
         LEFT JOIN description des ON des.document_id = d.id
         WHERE d.id IN (SELECT value FROM json_each(?))`,
      )
      .all(idList(ids)) as Array<Record<string, string | number | null>>;

    const fields: Record<string, { same: boolean; value: string | number | null }> = {};
    for (const f of [...BATCH_FIELDS, 'unit_id', 'provenance_id']) {
      const values = new Set(rows.map((r) => r[f] ?? null));
      fields[f] = { same: values.size <= 1, value: values.size === 1 ? [...values][0] ?? null : null };
    }

    const tags = db
      .prepare(
        `SELECT tag_id AS id, COUNT(*) AS n FROM document_tag
         WHERE document_id IN (SELECT value FROM json_each(?)) GROUP BY tag_id`,
      )
      .all(idList(ids));

    return { count: rows.length, fields, tags };
  });

  /**
   * Writes the same values to many documents. Only the fields sent are
   * touched, and only these ones: everything else keeps what each document
   * had. All or nothing.
   */
  app.post<{ Body: { documents?: number[]; fields?: Record<string, string | null> } }>(
    '/api/batch/describe',
    async (request, reply) => {
      const ids = new Set((request.body?.documents ?? []).map(Number).filter(Boolean));
      if (ids.size === 0) return reply.code(400).send({ error: 'No documents' });

      const changes = Object.entries(request.body?.fields ?? {}).filter(([k]) =>
        (BATCH_FIELDS as readonly string[]).includes(k),
      ) as Array<[string, string | null]>;
      if (changes.length === 0) return reply.code(400).send({ error: 'Nothing to save' });

      const found = db
        .prepare('SELECT id FROM document WHERE id IN (SELECT value FROM json_each(?))')
        .all(idList(ids)) as Array<{ id: number }>;

      inTransaction(db, () => {
        for (const { id } of found) writeDescription(id, changes);
      });

      return { affected: found.length };
    },
  );

  /**
   * Accepts the record read from the file name as a good description.
   *
   * This is the fast path of the review: most suggestions are correct and
   * only need confirming.
   */
  app.post<{ Body: { documents?: number[]; batch?: string } }>(
    '/api/review/accept',
    async (request, reply) => {
      const ids = request.body?.documents ?? [];
      if (!Array.isArray(ids) || ids.length === 0) {
        return reply.code(400).send({ error: 'Missing documents' });
      }
      const batch = typeof request.body?.batch === 'string' ? request.body.batch.slice(0, 40) : null;

      let hechos = 0;
      inTransaction(db, () => {
        for (const id of ids) {
          const p = db
            .prepare('SELECT record_type, name, name_2, place, year, end_year, page FROM suggestion WHERE document_id = ?')
            .get(id) as
            | { record_type: string | null; name: string | null; name_2: string | null; place: string | null; year: number | null; end_year: number | null; page: number | null }
            | undefined;
          if (!p) continue;

          const people = [p.name, p.name_2].filter(Boolean).join(' / ');
          const incoming = {
            // 'unknown' and a page number read as a year are not data: they
            // must not reach the description, which is what gets exported.
            record_type: p.record_type === 'unknown' ? null : p.record_type,
            people: people || null,
            place: p.place || null,
            date: isPlausibleYear(p.year) ? String(p.year) : null,
            end_date:
              isPlausibleYear(p.year) && isPlausibleYear(p.end_year) ? String(p.end_year) : null,
          };

          db.prepare('INSERT OR IGNORE INTO description (document_id) VALUES (?)').run(id);

          // Only what the acceptance really writes (the fields that were
          // empty) is recorded, so that undoing never erases anything the
          // user wrote.
          const before = db
            .prepare('SELECT record_type, people, place, date, end_date FROM description WHERE document_id = ?')
            .get(id) as {
            record_type: string | null;
            people: string | null;
            place: string | null;
            date: string | null;
            end_date: string | null;
          };
          const copied: Record<string, string> = {};
          for (const [k, v] of Object.entries(incoming)) {
            if (v !== null && (before as Record<string, string | null>)[k] == null) copied[k] = v;
          }

          db.prepare(
            `UPDATE description
             SET record_type = COALESCE(record_type, ?),
                 people  = COALESCE(people, ?),
                 place    = COALESCE(place, ?),
                 date     = COALESCE(date, ?),
                 end_date = COALESCE(end_date, ?),
                 updated_at = datetime('now')
             WHERE document_id = ?`,
          ).run(incoming.record_type, incoming.people, incoming.place, incoming.date, incoming.end_date, id);

          db.prepare(
            `UPDATE suggestion SET status = 'accepted', batch = ?, copied = ?,
                    decided_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
             WHERE document_id = ?`,
          ).run(batch, JSON.stringify(copied), id);
          hechos++;
        }
      });

      return { accepted: hechos };
    },
  );

  /**
   * Undoes review decisions: the card goes back to the queue and whatever the
   * decision had written is removed from the description (unless the user
   * changed it afterwards).
   */
  app.post<{ Body: { documents?: number[]; batch?: string } }>(
    '/api/review/undo',
    async (request, reply) => {
      const batch = request.body?.batch;
      let ids = request.body?.documents ?? [];
      if (typeof batch === 'string' && batch) {
        ids = (
          db.prepare('SELECT document_id AS id FROM suggestion WHERE batch = ?').all(batch) as {
            id: number;
          }[]
        ).map((f) => f.id);
      }
      if (!Array.isArray(ids) || ids.length === 0) {
        return reply.code(400).send({ error: 'Missing documents' });
      }

      let undone = 0;
      inTransaction(db, () => {
        for (const id of ids) {
          const p = db
            .prepare(
              'SELECT status, copied FROM suggestion WHERE document_id = ? AND decided_at IS NOT NULL',
            )
            .get(id) as { status: string; copied: string | null } | undefined;
          if (!p) continue;

          // Accepting copies what was read from the name; dismissing as a
          // book or a photograph writes that type and a title.
          if (p.copied) {
            removeCopied(id, p.copied);
            indexDocument(db, id);
          }

          db.prepare(
            "UPDATE suggestion SET status = 'pending', batch = NULL, copied = NULL, decided_at = NULL WHERE document_id = ?",
          ).run(id);
          undone++;
        }
      });

      return { undone };
    },
  );

  /** What was decided recently in the review, so it can be gone back over. */
  app.get('/api/review/recent', async () => {
    const individual = db
      .prepare(
        `SELECT d.id, d.name, d.thumbnail, p.status, p.decided_at,
                ${typeSql('de')} AS record_type,
                ${peopleSql('de')} AS person,
                ${yearSql('de')} AS year
         FROM suggestion p
         JOIN document d ON d.id = p.document_id
         LEFT JOIN description de ON de.document_id = d.id
         WHERE p.decided_at IS NOT NULL AND p.batch IS NULL
         ORDER BY p.decided_at DESC LIMIT 40`,
      )
      .all();

    const batches = db
      .prepare(
        `SELECT batch, COUNT(*) AS n, MAX(decided_at) AS decided_at
         FROM suggestion WHERE batch IS NOT NULL
         GROUP BY batch ORDER BY MAX(decided_at) DESC LIMIT 10`,
      )
      .all();

    return { individual, batches };
  });

  /**
   * Dismisses a suggestion: the document is not a documentary record.
   *
   * With `record_type` it also says what it is instead (a book, a press
   * clipping), and its file name becomes its title. Both are noted as what
   * the decision wrote, so that undoing it takes them away again.
   */
  app.post<{ Body: { documents?: number[]; record_type?: string } }>(
    '/api/review/dismiss',
    async (request, reply) => {
      const ids = request.body?.documents ?? [];
      if (!Array.isArray(ids) || ids.length === 0) {
        return reply.code(400).send({ error: 'Missing documents' });
      }
      const type = request.body?.record_type;
      if (type !== undefined && !isNonRecordType(type)) {
        return reply.code(400).send({ error: 'Not a type of document that is not a record' });
      }

      inTransaction(db, () => {
        for (const id of ids) {
          const written: Record<string, string> = {};
          const d = db
            .prepare(
              `SELECT d.name, des.record_type, des.title FROM document d
               LEFT JOIN description des ON des.document_id = d.id WHERE d.id = ?`,
            )
            .get(id) as { name: string; record_type: string | null; title: string | null } | undefined;
          if (d && type) {
            db.prepare('INSERT OR IGNORE INTO description (document_id) VALUES (?)').run(id);
            if (d.record_type === null || d.record_type === 'unknown') written.record_type = type;
            const title = d.title === null ? titleFromFileName(d.name) : null;
            if (title) written.title = title;
            for (const [field, value] of Object.entries(written)) {
              db.prepare(
                `UPDATE description SET ${field} = ?, updated_at = datetime('now') WHERE document_id = ?`,
              ).run(value, id);
            }
            if (written.title) indexDocument(db, id);
          }
          db.prepare(
            `UPDATE suggestion SET status = 'rejected', batch = NULL, copied = ?,
                    decided_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
             WHERE document_id = ?`,
          ).run(Object.keys(written).length ? JSON.stringify(written) : null, id);
        }
      });

      return { dismissed: ids.length };
    },
  );

  /**
   * Next batch of documents to review, with everything needed to decide
   * without asking for anything else.
   *
   * `after` is the last document of the previous batch. What is skipped stays
   * in the queue, so without it the same batch would come back for ever; and
   * a position would not do, because what gets decided leaves the queue.
   */
  app.get<{ Querystring: { after?: string; limit?: string } }>(
    '/api/review/queue',
    async (request) => {
      const limit = Math.min(50, Math.max(1, Number.parseInt(request.query.limit ?? '20', 10)));
      const after = Number.parseInt(request.query.after ?? '', 10) || null;

      // A document already described by hand has been reviewed, even if it
      // was described before the application recorded that. These are closed
      // here so they do not stay pending forever: as not a record if that is
      // what its type says, and otherwise as a record.
      db.prepare(
        `UPDATE suggestion SET status = 'rejected'
         WHERE status = 'pending' AND document_id IN (
           SELECT document_id FROM description WHERE record_type IN (${NON_RECORD_SQL})
         )`,
      ).run();
      db.prepare(
        `UPDATE suggestion SET status = 'accepted'
         WHERE status = 'pending' AND document_id IN (
           SELECT document_id FROM description
           WHERE record_type IS NOT NULL OR people IS NOT NULL OR date IS NOT NULL
         )`,
      ).run();

      const total = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM suggestion p JOIN document d ON d.id = p.document_id
             WHERE p.status = 'pending' AND d.present = 1`,
          )
          .get() as { n: number }
      ).n;

      const rows = db
        .prepare(
          `-- What was described by hand overrides what was read from the
           -- file name: if the user
           -- already corrected something, the record must show their
           -- version, not the old one.
           SELECT d.id, d.name, d.path, d.extension, d.mime, d.thumbnail, d.bytes,
                  ${typeSql('de')} AS record_type,
                  ${peopleSql('de')} AS person,
                  ${secondPersonSql('de')} AS person_2,
                  ${placeSql('de')} AS place,
                  ${yearSql('de')} AS year,
                  p.page, p.confidence, p.warnings,
                  de.record_type AS described_type, de.people AS described_people,
                  de.date AS described_date,
                  u.title AS unit_title
           FROM suggestion p
           JOIN document d ON d.id = p.document_id
           LEFT JOIN description de ON de.document_id = d.id
           LEFT JOIN unit u ON u.id = d.unit_id
           WHERE p.status = 'pending' AND d.present = 1
             ${after === null
               ? ''
               : `AND (-p.confidence, COALESCE(p.year, -1), d.id) > (
                    SELECT -confidence, COALESCE(year, -1), document_id
                    FROM suggestion WHERE document_id = ? LIMIT 1)`}
           -- From most reliable to most doubtful: that way many good
           -- records are confirmed in a row before reaching the ones that
           -- require thought.
           ORDER BY p.confidence DESC, p.year, d.id
           LIMIT ?`,
        )
        .all(...(after === null ? [] : [after]), limit);

      return {
        total,
        results: (rows as Array<Record<string, any>>).map(withOpenWarnings),
      };
    },
  );

  /** Tags with the number of documents carrying each one. */
  app.get<{ Querystring: Filters }>('/api/tags', async (request) => {
    const docs = facetDocuments(db, request.query, OWN.tags);
    const tags = db
      .prepare(
        `SELECT e.id, e.name, e.color, e.notes,
                (SELECT COUNT(*) FROM document_tag de
                  JOIN document d ON d.id = de.document_id
                  WHERE de.tag_id = e.id AND d.present = 1
                    ${docs ? 'AND d.id IN (SELECT value FROM json_each(?))' : ''}) AS documents
         FROM tag e ORDER BY e.position, e.name`,
      )
      .all(...(docs ? [idList(docs)] : [])) as Array<{ documents: number }>;
    // Under filters, what has nothing left goes last (it stays, dimmed).
    return docs ? [...tags].sort((a, b) => Number(a.documents === 0) - Number(b.documents === 0)) : tags;
  });

  app.post<{ Body: { name?: string; color?: string } }>(
    '/api/tags',
    async (request, reply) => {
      const name = (request.body?.name ?? '').trim();
      if (!name) return reply.code(400).send({ error: 'A name is required' });
      if (name.length > 60) return reply.code(400).send({ error: 'The name is too long' });

      try {
        const r = db
          .prepare('INSERT INTO tag (name, color) VALUES (?, ?)')
          .run(name, request.body?.color ?? null);
        return { id: Number(r.lastInsertRowid), name };
      } catch {
        return reply.code(409).send({ error: 'A tag with that name already exists' });
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/api/tags/:id', async (request) => {
    // Only the tag is deleted: the documents are left alone.
    db.prepare('DELETE FROM tag WHERE id = ?').run(Number.parseInt(request.params.id, 10));
    return { borrada: true };
  });

  /** Adds or removes a tag on one or several documents. */
  app.post<{ Body: { documents?: number[]; tag?: number; apply?: boolean } }>(
    '/api/tag',
    async (request, reply) => {
      const ids = request.body?.documents ?? [];
      const tag = request.body?.tag;
      if (!Array.isArray(ids) || ids.length === 0 || !tag) {
        return reply.code(400).send({ error: 'Missing documents or tag' });
      }

      const apply = request.body?.apply !== false;
      inTransaction(db, () => {
        const sql = apply
          ? 'INSERT OR IGNORE INTO document_tag (document_id, tag_id) VALUES (?, ?)'
          : 'DELETE FROM document_tag WHERE document_id = ? AND tag_id = ?';
        const stmt = db.prepare(sql);
        for (const id of ids) stmt.run(id, tag);
      });

      return { affected: ids.length, puesta: apply };
    },
  );

  /** Groups of identical files. */
  app.get('/api/duplicates', async () => {
    const grupos = db
      .prepare(
        `SELECT hash, COUNT(*) AS copies FROM document
         WHERE present = 1 GROUP BY hash HAVING COUNT(*) > 1
         ORDER BY COUNT(*) DESC LIMIT 200`,
      )
      .all() as Array<{ hash: string; copies: number }>;

    return grupos.map((g) => ({
      ...g,
      files: db
        .prepare('SELECT id, path, name, bytes, thumbnail FROM document WHERE hash = ? AND present = 1')
        .all(g.hash),
    }));
  });

  /** Records read from file names that are worth reviewing. */
  app.get('/api/review', async () => {
    return db
      .prepare(
        `SELECT p.*, d.path, d.name AS file, d.thumbnail
         FROM suggestion p JOIN document d ON d.id = p.document_id
         WHERE p.status = 'pending' AND p.confidence < 0.9 AND d.present = 1
         ORDER BY p.confidence ASC LIMIT 300`,
      )
      .all();
  });

}

/**
 * Replaces the stored reading warnings of a row with those still open, and
 * drops the `described_*` columns fetched only to work that out.
 */
function withOpenWarnings(row: Record<string, any>): Record<string, any> {
  const { described_type, described_people, described_date, ...rest } = row;
  return {
    ...rest,
    warnings: openWarnings(rest.warnings, {
      record_type: described_type,
      people: described_people,
      date: described_date,
    }),
  };
}

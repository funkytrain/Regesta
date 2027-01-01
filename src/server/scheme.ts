/** The classification scheme: fonds, sections, series, and what hangs from them. */

import type { FastifyInstance } from 'fastify';
import type { DB } from './db.js';
import { inTransaction } from './db.js';
import { typeSql, yearSql } from './effective.js';

/**
 * Documents in each folder, counted in a single pass. As a subquery per folder
 * it took seconds over an archive of a few thousand files.
 */
export const DOCUMENTS_PER_UNIT =
  'SELECT unit_id, COUNT(*) AS n FROM document WHERE present = 1 GROUP BY unit_id';

const UNDESCRIBED_UNIT = `COALESCE(
  NULLIF(TRIM(u.reference_code), ''), NULLIF(TRIM(u.start_date), ''),
  NULLIF(TRIM(u.end_date), ''), NULLIF(TRIM(u.extent), ''),
  NULLIF(TRIM(u.creator), ''), NULLIF(TRIM(u.admin_history), ''),
  NULLIF(TRIM(u.scope_content), ''), NULLIF(TRIM(u.access), ''),
  NULLIF(TRIM(u.medium), ''), NULLIF(TRIM(u.condition), ''),
  NULLIF(TRIM(u.notes), '')
) IS NULL`;

/**
 * Units that hold no present documents and no ISAD(G) description, from the
 * leaves upwards so that a parent whose children are all empty is included too.
 *
 * When the archive has registered documents and none of them is present on disk
 * (an unplugged drive, a folder switch still sweeping), nothing is treated as
 * empty: every folder looks empty then, and cleaning up would wipe the scheme.
 */
function emptyUnits(db: DB): Array<{ id: number; parent_id: number | null }> {
  const docs = db
    .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(present), 0) AS present FROM document')
    .get() as { total: number; present: number };
  if (docs.total > 0 && docs.present === 0) return [];

  const rows = db
    .prepare(
      `SELECT u.id, u.parent_id, COALESCE(c.n, 0) AS documents,
              CASE WHEN ${UNDESCRIBED_UNIT} THEN 1 ELSE 0 END AS undescribed
       FROM unit u LEFT JOIN (${DOCUMENTS_PER_UNIT}) c ON c.unit_id = u.id`,
    )
    .all() as Array<{
    id: number;
    parent_id: number | null;
    documents: number;
    undescribed: number;
  }>;

  const remainingChildren = new Map<number, number>();
  for (const r of rows) {
    if (r.parent_id !== null) {
      remainingChildren.set(r.parent_id, (remainingChildren.get(r.parent_id) ?? 0) + 1);
    }
  }

  const removed = new Set<number>();
  const ordered: Array<{ id: number; parent_id: number | null }> = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      if (removed.has(r.id)) continue;
      if (r.documents > 0 || !r.undescribed) continue;
      if ((remainingChildren.get(r.id) ?? 0) > 0) continue;
      removed.add(r.id);
      ordered.push({ id: r.id, parent_id: r.parent_id });
      if (r.parent_id !== null) {
        remainingChildren.set(r.parent_id, (remainingChildren.get(r.parent_id) ?? 1) - 1);
      }
      grew = true;
    }
  }
  return ordered;
}

/** Path from the root of the scheme to a unit, for the breadcrumbs. */
export function unitPath(db: DB, id: number): Array<{ id: number; title: string; level: string }> {
  const path_to_root: Array<{ id: number; title: string; level: string }> = [];
  let actual: number | null = id;
  const vistos = new Set<number>();

  while (actual !== null && !vistos.has(actual)) {
    vistos.add(actual);
    const u = db.prepare('SELECT id, parent_id, title, level FROM unit WHERE id = ?').get(actual) as
      | { id: number; parent_id: number | null; title: string; level: string }
      | undefined;
    if (!u) break;
    path_to_root.unshift({ id: u.id, title: u.title, level: u.level });
    actual = u.parent_id;
  }

  return path_to_root;
}

export function registerScheme(app: FastifyInstance, db: DB): void {
  /** The complete classification scheme. */
  app.get('/api/classification', async () => {
    const empty = new Set(emptyUnits(db).map((u) => u.id));
    const rows = db
      .prepare(
        `SELECT u.id, u.parent_id, u.level, u.title, u.reference_code, u.position,
                u.start_date, u.end_date, u.extent, u.creator, u.scope_content,
                COALESCE(c.n, 0) AS documents
         FROM unit u LEFT JOIN (${DOCUMENTS_PER_UNIT}) c ON c.unit_id = u.id
         ORDER BY u.parent_id IS NOT NULL, u.position, u.title`,
      )
      .all() as Array<Record<string, unknown> & { id: number }>;
    return rows.map((r) => ({ ...r, empty: empty.has(r.id) }));
  });

  /** Removes every empty unit with no ISAD(G) description, from the leaves upwards. */
  app.delete('/api/classification/empty', async () => {
    const empty = emptyUnits(db);
    if (empty.length === 0) return { deleted: 0 };

    // Missing documents (present = 0) are never deleted: like in single-unit
    // deletion, their reference moves up to whichever ancestor survives.
    const moveDocs = db.prepare('UPDATE document SET unit_id = ? WHERE unit_id = ?');
    const dropUnit = db.prepare('DELETE FROM unit WHERE id = ?');
    inTransaction(db, () => {
      for (const u of empty) {
        moveDocs.run(u.parent_id, u.id);
        dropUnit.run(u.id);
      }
    });

    return { deleted: empty.length };
  });

  /** Full ISAD(G) record of a unit, with its path to the root. */
  app.get<{ Params: { id: string } }>('/api/unit/:id', async (request, reply) => {
    const id = Number.parseInt(request.params.id, 10);
    const u = db.prepare('SELECT * FROM unit WHERE id = ?').get(id);
    if (!u) return reply.code(404).send({ error: 'No such unit' });

    const documents = db
      .prepare(
        `SELECT COUNT(*) AS n FROM document WHERE unit_id = ? AND present = 1`,
      )
      .get(id) as { n: number };

    return { ...u, path_to_root: unitPath(db, id), documents: documents.n };
  });

  const LEVELS = [
    'fonds', 'section', 'subsection', 'series', 'subseries',
    'item', 'grouping',
  ];

  const UNIT_FIELDS = [
    'title', 'level', 'reference_code', 'start_date', 'end_date', 'extent',
    'creator', 'admin_history', 'scope_content', 'access', 'medium', 'condition',
    'notes',
  ] as const;

  /**
   * Creates a node of the scheme.
   *
   * The scheme is seeded from the folders on disk, but that structure is a
   * starting point, not an archival classification. This is where the fonds
   * and series the archive really has get created.
   */
  app.post<{ Body: Record<string, unknown> }>('/api/unit', async (request, reply) => {
    const body = request.body ?? {};
    const title = String(body.title ?? '').trim();
    if (!title) return reply.code(400).send({ error: 'The unit needs a title' });

    const level = String(body.level ?? 'series');
    if (!LEVELS.includes(level)) return reply.code(400).send({ error: 'Unknown level' });

    const padreId = body.parent_id == null ? null : Number(body.parent_id);
    if (padreId !== null && !db.prepare('SELECT 1 FROM unit WHERE id = ?').get(padreId)) {
      return reply.code(400).send({ error: 'The parent unit does not exist' });
    }

    // Placed after its siblings, which is where something newly created is
    // expected to appear.
    const ultimo = db
      .prepare(
        padreId === null
          ? 'SELECT MAX(position) AS o FROM unit WHERE parent_id IS NULL'
          : 'SELECT MAX(position) AS o FROM unit WHERE parent_id = ?',
      )
      .get(...(padreId === null ? [] : [padreId])) as { o: number | null };

    const res = db
      .prepare('INSERT INTO unit (parent_id, level, title, reference_code, position) VALUES (?, ?, ?, ?, ?)')
      .run(padreId, level, title, (body.reference_code as string) || null, (ultimo.o ?? -1) + 1);

    return db.prepare('SELECT * FROM unit WHERE id = ?').get(Number(res.lastInsertRowid));
  });

  /** Changes the data of a unit, or moves it within the scheme. */
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/api/unit/:id',
    async (request, reply) => {
      const id = Number.parseInt(request.params.id, 10);
      if (!db.prepare('SELECT 1 FROM unit WHERE id = ?').get(id)) {
        return reply.code(404).send({ error: 'No such unit' });
      }

      const body = request.body ?? {};
      if ('level' in body && !LEVELS.includes(String(body.level))) {
        return reply.code(400).send({ error: 'Unknown level' });
      }
      if ('title' in body && !String(body.title ?? '').trim()) {
        return reply.code(400).send({ error: 'The unit needs a title' });
      }

      // Moving: a unit must be prevented from ending up hanging off itself,
      // which would leave an orphan branch invisible in the scheme.
      if ('parent_id' in body) {
        const nuevoPadre = body.parent_id == null ? null : Number(body.parent_id);
        if (nuevoPadre !== null) {
          if (nuevoPadre === id) {
            return reply.code(400).send({ error: 'A unit cannot hang from itself' });
          }
          if (!db.prepare('SELECT 1 FROM unit WHERE id = ?').get(nuevoPadre)) {
            return reply.code(400).send({ error: 'The parent unit does not exist' });
          }
          if (unitPath(db, nuevoPadre).some((c) => c.id === id)) {
            return reply.code(400).send({ error: 'A unit cannot be moved inside itself' });
          }
        }
        db.prepare('UPDATE unit SET parent_id = ? WHERE id = ?').run(nuevoPadre, id);
      }

      const changes = Object.entries(body).filter(([k]) =>
        (UNIT_FIELDS as readonly string[]).includes(k),
      );
      if (changes.length > 0) {
        const set = changes.map(([k]) => `${k} = ?`).join(', ');
        db.prepare(`UPDATE unit SET ${set}, updated_at = datetime('now') WHERE id = ?`).run(
          ...changes.map(([, v]) => (v === '' || v == null ? null : String(v))),
          id,
        );
      }

      if (typeof body.position === 'number') {
        db.prepare('UPDATE unit SET position = ? WHERE id = ?').run(body.position, id);
      }

      return db.prepare('SELECT * FROM unit WHERE id = ?').get(id);
    },
  );

  /**
   * Deletes a unit from the scheme.
   *
   * It never takes documents with it: they end up unclassified, but they are
   * still there. Deleting a whole branch by accident would cost the work of
   * describing it.
   */
  app.delete<{ Params: { id: string }; Querystring: { reassign?: string } }>(
    '/api/unit/:id',
    async (request, reply) => {
      const id = Number.parseInt(request.params.id, 10);
      const u = db.prepare('SELECT parent_id FROM unit WHERE id = ?').get(id) as
        | { parent_id: number | null }
        | undefined;
      if (!u) return reply.code(404).send({ error: 'No such unit' });

      const hijos = db.prepare('SELECT COUNT(*) AS n FROM unit WHERE parent_id = ?').get(id) as {
        n: number;
      };
      const docs = db.prepare('SELECT COUNT(*) AS n FROM document WHERE unit_id = ?').get(id) as {
        n: number;
      };

      inTransaction(db, () => {
        // Las units hijas suben un level en place de desaparecer.
        db.prepare('UPDATE unit SET parent_id = ? WHERE parent_id = ?').run(u.parent_id, id);
        db.prepare('UPDATE document SET unit_id = ? WHERE unit_id = ?').run(u.parent_id, id);
        db.prepare('DELETE FROM unit WHERE id = ?').run(id);
      });

      return { deleted: true, children_relocated: hijos.n, documents_relocated: docs.n };
    },
  );

  /** Classifies documents: hangs them from a unit of the scheme. */
  app.post<{ Body: { documents?: number[]; unit?: number | null } }>(
    '/api/classification/assign',
    async (request, reply) => {
      const ids = (request.body?.documents ?? []).filter((n) => Number.isInteger(n));
      if (ids.length === 0) return reply.code(400).send({ error: 'No documents given' });

      const unit = request.body?.unit ?? null;
      if (unit !== null && !db.prepare('SELECT 1 FROM unit WHERE id = ?').get(unit)) {
        return reply.code(400).send({ error: 'No such unit' });
      }

      const sql = db.prepare('UPDATE document SET unit_id = ? WHERE id = ?');
      inTransaction(db, () => {
        for (const id of ids) sql.run(unit, id);
      });

      return { classified: ids.length, unit };
    },
  );

  /** Documents hanging from a unit, to see them on opening it. */
  app.get<{ Params: { id: string } }>('/api/unit/:id/documents', async (request) => {
    return db
      .prepare(
        `SELECT d.id, d.name, d.path, d.thumbnail, d.extension,
                ${typeSql()} AS record_type,
                ${yearSql()} AS year
         FROM document d
         LEFT JOIN description des ON des.document_id = d.id
         LEFT JOIN suggestion p ON p.document_id = d.id
         WHERE d.unit_id = ? AND d.present = 1
         ORDER BY year, d.name
         LIMIT 500`,
      )
      .all(Number.parseInt(request.params.id, 10));
  });
}

/** Provenances: which archive, visit or donation each document came from. */

import type { FastifyInstance } from 'fastify';
import type { DB } from './db.js';
import { inTransaction } from './db.js';

const DETAILS = ['source_archive', 'original_reference', 'consulted_on', 'acquisition', 'url', 'notes'] as const;
const ACQUISITIONS = ['own_photo', 'download', 'donation', 'official_copy', 'purchase', 'unknown'];

type Provenance = { id: number; name: string } & Record<(typeof DETAILS)[number], string | null>;

export function registerProvenances(app: FastifyInstance, db: DB): void {
  const find = (id: unknown): Provenance | undefined =>
    db.prepare('SELECT * FROM provenance WHERE id = ?').get(Number(id) || 0) as Provenance | undefined;

  /** What a request says of a provenance, cleaned up, or what is wrong with it. */
  const read = (body: Record<string, unknown>): Array<[string, string | null]> | string => {
    const given = Object.entries(body)
      .filter(([k]) => k === 'name' || (DETAILS as readonly string[]).includes(k))
      .map(([k, v]): [string, string | null] => [k, String(v ?? '').trim() || null]);
    const values = Object.fromEntries(given);
    if ('name' in values && !values.name) return 'A name is required';
    if (values.acquisition && !ACQUISITIONS.includes(values.acquisition)) {
      return 'No such way of acquiring it';
    }
    return given;
  };

  /** Registered provenances, to choose from when describing. */
  app.get('/api/provenances', async () => {
    return db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM description d WHERE d.provenance_id = p.id) AS documents
         FROM provenance p ORDER BY p.name`,
      )
      .all();
  });

  app.post<{ Body: Record<string, string> }>('/api/provenances', async (request, reply) => {
    const given = read({ ...request.body, name: request.body?.name });
    if (typeof given === 'string') return reply.code(400).send({ error: given });

    const r = db
      .prepare(
        `INSERT INTO provenance (${given.map(([k]) => k).join(', ')})
         VALUES (${given.map(() => '?').join(', ')})`,
      )
      .run(...given.map(([, v]) => v));
    const { id, name } = find(r.lastInsertRowid)!;
    return { id, name };
  });

  app.put<{ Params: { id: string }; Body: Record<string, string> }>(
    '/api/provenance/:id',
    async (request, reply) => {
      const provenance = find(request.params.id);
      if (!provenance) return reply.code(404).send({ error: 'No such provenance' });
      const given = read(request.body ?? {});
      if (typeof given === 'string') return reply.code(400).send({ error: given });
      if (given.length === 0) return reply.code(400).send({ error: 'Nothing to save' });

      db.prepare(`UPDATE provenance SET ${given.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
        ...given.map(([, v]) => v),
        provenance.id,
      );
      return find(provenance.id);
    },
  );

  /** Merges several provenances into one, which keeps what each one knew. */
  app.post<{ Body: { from?: number[]; into?: number } }>(
    '/api/provenances/merge',
    async (request, reply) => {
      const into = find(request.body?.into);
      const asked = request.body?.from;
      const from = Array.isArray(asked) ? asked.map(find) : [];
      if (!into || from.length === 0 || from.some((p) => !p || p.id === into.id)) {
        return reply.code(400).send({ error: 'Two different provenances are required' });
      }

      inTransaction(db, () => {
        for (const p of from as Provenance[]) {
          db.prepare('UPDATE description SET provenance_id = ? WHERE provenance_id = ?').run(into.id, p.id);
          db.prepare('UPDATE document SET provenance_id = ? WHERE provenance_id = ?').run(into.id, p.id);
          for (const f of DETAILS) into[f] ||= p[f];
          if (p.notes && p.notes !== into.notes) into.notes = `${into.notes}\n${p.notes}`;
          db.prepare('DELETE FROM provenance WHERE id = ?').run(p.id);
        }
        db.prepare(`UPDATE provenance SET ${DETAILS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`).run(
          ...DETAILS.map((f) => into[f]),
          into.id,
        );
      });
      return find(into.id);
    },
  );

  /** Deletes a provenance. The documents that had it are left without one. */
  app.delete<{ Params: { id: string } }>('/api/provenance/:id', async (request, reply) => {
    const provenance = find(request.params.id);
    if (!provenance) return reply.code(404).send({ error: 'No such provenance' });
    inTransaction(db, () => {
      db.prepare('UPDATE description SET provenance_id = NULL WHERE provenance_id = ?').run(provenance.id);
      db.prepare('UPDATE document SET provenance_id = NULL WHERE provenance_id = ?').run(provenance.id);
      db.prepare('DELETE FROM provenance WHERE id = ?').run(provenance.id);
    });
    return { deleted: true };
  });

  /** Assigns a provenance to several documents at once. */
  app.post<{ Body: { documents?: number[]; provenance?: number | null } }>(
    '/api/provenances/assign',
    async (request, reply) => {
      const ids = request.body?.documents ?? [];
      if (!Array.isArray(ids) || ids.length === 0) {
        return reply.code(400).send({ error: 'Missing documents' });
      }
      const provenance = request.body.provenance ?? null;
      if (provenance !== null && !find(provenance)) {
        return reply.code(400).send({ error: 'No such provenance' });
      }

      inTransaction(db, () => {
        const create = db.prepare('INSERT OR IGNORE INTO description (document_id) VALUES (?)');
        const apply = db.prepare(
          "UPDATE description SET provenance_id = ?, updated_at = datetime('now') WHERE document_id = ?",
        );
        for (const id of ids) {
          create.run(id);
          apply.run(provenance, id);
        }
      });

      return { affected: ids.length };
    },
  );
}

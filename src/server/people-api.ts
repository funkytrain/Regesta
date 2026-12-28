/**
 * Putting in order the people recorded here: correcting a name, turning
 * several into one, and saying who someone turned out to be in the tree.
 *
 * Only those who are not in the tree are changed. The others are pointers to
 * Gramps, and what is wrong with them is corrected there.
 */

import type { FastifyInstance } from 'fastify';
import type { ApiContext } from './api.js';
import { inTransaction } from './db.js';
import { ensurePerson, mergePerson, PERSON_DOCUMENTS, renamePerson } from './people.js';
import { matchKey } from '../indexer/filename-parser.js';

interface ListedPerson {
  id: number;
  name: string;
  gramps_id: string | null;
  /** Documents on view. */
  documents: number;
  /** All of them, including those whose file is missing. */
  uses: number;
  /** Other spellings. */
  spellings: string[];
}

export function registerPeople(app: FastifyInstance, ctx: ApiContext): void {
  const { db } = ctx;

  const find = (id: unknown) =>
    Number.isInteger(id)
      ? (db.prepare('SELECT id, name, gramps_id FROM person WHERE id = ?').get(id as number) as
          | Pick<ListedPerson, 'id' | 'name' | 'gramps_id'>
          | undefined)
      : undefined;

  /** Everyone linked to a document, and whoever is recorded only here and no longer is. */
  app.get('/api/people/list', async () => {
    const spellings = new Map<number, string[]>();
    for (const v of db.prepare('SELECT person_id, spelling FROM name_variant ORDER BY spelling').all() as Array<{
      person_id: number; spelling: string;
    }>) {
      spellings.set(v.person_id, [...(spellings.get(v.person_id) ?? []), v.spelling]);
    }
    const people = db
      .prepare(
        `SELECT pe.id, pe.name, pe.gramps_id, COUNT(x.document_id) AS uses,
                COUNT(CASE WHEN d.present = 1 THEN 1 END) AS documents
         FROM person pe
         LEFT JOIN (${PERSON_DOCUMENTS}) x ON x.person_id = pe.id
         LEFT JOIN document d ON d.id = x.document_id
         GROUP BY pe.id
         HAVING uses > 0 OR pe.gramps_id IS NULL`,
      )
      .all() as unknown as ListedPerson[];
    return people
      .map((p) => ({ ...p, spellings: spellings.get(p.id) ?? [] }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  });

  /** Corrects a name, in every document at once. */
  app.put<{ Params: { id: string }; Body: { name?: string } }>('/api/person/:id', async (request, reply) => {
    const person = find(Number(request.params.id));
    if (!person) return reply.code(404).send({ error: 'No such person' });
    if (person.gramps_id) {
      return reply.code(409).send({ error: 'That person is in the tree: correct the name in Gramps' });
    }
    const name = request.body?.name?.trim();
    if (!name) return reply.code(400).send({ error: 'Missing the name of the person' });

    // Names recorded here are told apart by their key and nothing else: two
    // with the same one would be taken for each other from then on.
    const taken = db
      .prepare('SELECT id, name FROM person WHERE match_key = ? AND gramps_id IS NULL AND id <> ? LIMIT 1')
      .get(matchKey(name), person.id) as { id: number; name: string } | undefined;
    if (taken && name !== person.name) {
      return reply.code(409).send({ error: 'That name is already recorded', detail: taken.name, exists: taken });
    }

    inTransaction(db, () => renamePerson(db, person.id, name));
    return find(person.id);
  });

  /**
   * Turns people recorded only here into another one, recorded here (`into`)
   * or of the tree (`gramps_id`), whether or not they had documents already.
   */
  app.post<{ Body: { from?: number[]; into?: number; gramps_id?: string } }>(
    '/api/people/merge',
    async (request, reply) => {
      const { from: asked, into, gramps_id: grampsId } = request.body ?? {};
      const from = Array.isArray(asked) ? [...new Set(asked)].map(find) : [];
      const target = find(into);
      if (from.length === 0 || from.some((p) => !p || p.id === target?.id) || (!target && !grampsId)) {
        return reply.code(400).send({ error: 'Two different people are required' });
      }
      if (from.some((p) => p!.gramps_id)) {
        return reply.code(409).send({ error: 'People of the tree can only be merged in Gramps' });
      }
      const inTree = target ? null : ctx.gramps?.person(grampsId!);
      if (!target && !inTree) return reply.code(404).send({ error: 'Not in the tree' });

      const id = inTransaction(db, () => {
        const kept =
          target?.id ??
          ensurePerson(db, [inTree!.name, inTree!.surname].filter(Boolean).join(' ') || grampsId!, grampsId!);
        for (const p of from) mergePerson(db, p!.id, kept);
        return kept;
      });
      return find(id);
    },
  );

  /** Forgets people recorded only here that no document is linked to any more. */
  app.post<{ Body: { people?: number[] } }>('/api/people/delete', async (request, reply) => {
    const asked = request.body?.people;
    if (!Array.isArray(asked)) return reply.code(400).send({ error: 'Missing the person' });
    const people = asked.map(find).filter((p) => p !== undefined);
    const linked = db.prepare(`SELECT 1 FROM (${PERSON_DOCUMENTS}) WHERE person_id = ? LIMIT 1`);
    const used = people.find((p) => p.gramps_id || linked.get(p.id));
    if (used) {
      return reply.code(409).send({ error: 'That person is linked to documents or is in the tree', detail: used.name });
    }
    inTransaction(db, () => {
      for (const p of people) db.prepare('DELETE FROM person WHERE id = ?').run(p.id);
    });
    return { deleted: people.length };
  });
}

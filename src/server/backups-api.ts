/** The backups of the catalogue, seen and set from the interface. */

import type { FastifyInstance } from 'fastify';
import { readSetting, writeSetting } from './db.js';
import type { ApiContext } from './api.js';
import { MOST_COPIES, validCopies } from './backup.js';

const SETTING = 'backups_keep';

export function registerBackups(app: FastifyInstance, ctx: ApiContext): void {
  const { db } = ctx;

  /** Where the number of copies kept comes from. */
  const source = (): 'setting' | 'env' | 'default' => {
    if (validCopies(readSetting(db, SETTING)) !== null) return 'setting';
    return process.env.REGESTA_BACKUPS !== undefined && process.env.REGESTA_BACKUPS !== '' ? 'env' : 'default';
  };

  const describe = async () => ({
    available: true,
    ...(await ctx.backups!.status()),
    most: MOST_COPIES,
    source: source(),
    files: await ctx.backups!.list(),
  });

  app.get('/api/backups', async () => (ctx.backups ? describe() : { available: false }));

  /** How many copies are kept. 0 turns the automatic ones off. */
  app.put<{ Body: { keep?: unknown } }>('/api/backups', async (request, reply) => {
    if (!ctx.backups) return reply.code(503).send({ error: 'Backups are not available' });
    const keep = validCopies(request.body?.keep);
    if (keep === null) return reply.code(400).send({ error: 'Not a number of copies' });
    writeSetting(db, SETTING, String(keep));
    ctx.backups.setKeep(keep);
    return describe();
  });

  /** A copy now. It is awaited: it takes seconds, and what the user wants to know is whether it worked. */
  app.post('/api/backups/now', async (_request, reply) => {
    if (!ctx.backups) return reply.code(503).send({ error: 'Backups are not available' });
    const made = await ctx.backups.runNow();
    const status = await describe();
    if (!made) {
      return reply.code(500).send({ error: 'The copy could not be made', detail: status.error ?? undefined });
    }
    return status;
  });
}

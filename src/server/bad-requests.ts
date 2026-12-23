/**
 * What to answer when a request asks for something that cannot be.
 *
 * The routes read the fields they need and store them. Data of the wrong kind,
 * or that clashes with what is stored, used to come out as a 500: a failure of
 * the server, with a message from inside it. It is told here once for all of
 * them, and the errors that are really the server's are left as they were.
 */

import type { FastifyInstance } from 'fastify';

/** Fields that are lists of numbers or texts, wherever they appear. */
const LISTS = ['documents', 'names', 'gramps_ids'];
/** Fields that are lists of objects. */
const OBJECT_LISTS = ['links', 'folders'];
/** Fields that are texts, and are handled as such before being stored. */
const TEXTS = ['name', 'gramps_id', 'role'];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether the fields are of the kind the routes take for granted. */
function isWellFormed(body: unknown): boolean {
  if (body === undefined || body === null) return true; // each route says what it lacks
  if (!isObject(body)) return false;

  const every = (keys: string[], ok: (v: unknown) => boolean): boolean =>
    keys.every((k) => body[k] === undefined || body[k] === null || ok(body[k]));
  return (
    every(LISTS, (v) => Array.isArray(v) && v.every((x) => typeof x === 'number' || typeof x === 'string')) &&
    every(OBJECT_LISTS, (v) => Array.isArray(v) && v.every(isObject)) &&
    every(TEXTS, (v) => typeof v === 'string')
  );
}

/** The primary result code of SQLite for a constraint, and the extended ones that matter. */
const CONSTRAINT = 19;
const FOREIGN_KEY = 787;
const UNIQUE = [2067, 1555];

/** It has to be called before the routes are added: a hook only reaches the ones that come after. */
export function registerBadRequests(app: FastifyInstance): void {
  app.addHook('preValidation', async (request, reply) => {
    if (!isWellFormed(request.body)) return reply.code(400).send({ error: 'The data sent is not valid' });
  });

  app.setErrorHandler((error: Error & { code?: string; errcode?: number }, request, reply) => {
    const { code, errcode = 0, message } = error;

    if (code === 'ERR_SQLITE_ERROR' && (errcode & 0xff) === CONSTRAINT) {
      request.log.warn({ err: error }, 'refused by the database');
      if (errcode === FOREIGN_KEY) {
        return reply.code(404).send({ error: 'It refers to something that no longer exists' });
      }
      if (UNIQUE.includes(errcode)) {
        return reply.code(409).send({ error: 'That is already there' });
      }
      return reply.code(400).send({ error: 'The data sent is not valid' });
    }

    // A list or an object where a text or a number goes.
    if (
      (code === 'ERR_INVALID_ARG_TYPE' && message.includes('SQLite parameter')) ||
      (code === 'ERR_INVALID_STATE' && message.startsWith('Unknown named parameter'))
    ) {
      request.log.warn({ err: error }, 'data that cannot be stored');
      return reply.code(400).send({ error: 'The data sent is not valid' });
    }

    return reply.send(error);
  });
}

/**
 * Which archive profile is in use, chosen from the interface.
 *
 * The profile used to come only from the REGESTA_PROFILE variable, which
 * someone using the interface in English had no way to know about. Now the
 * choice is a setting of the archive, kept in the database:
 *
 *   1. the profile chosen in Settings,
 *   2. otherwise REGESTA_PROFILE,
 *   3. otherwise es-parish.
 *
 * It belongs to the archive and not to the interface language. The language
 * of the screen is the browser's, one for each person; the profile is the
 * server's, used by the indexer, the watcher and the matching with the tree.
 * Two people on different languages must not see different readings of the
 * same files.
 *
 * Only the bundled profiles can be chosen here. A profile of your own is a
 * file, and the one in REGESTA_PROFILE keeps working; what the database holds
 * is an id, never a path.
 */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { DB } from './db.js';
import { inTransaction, readSetting, writeSetting } from './db.js';
import {
  loadProfileFrom,
  profile,
  profilesDir,
  setProfile,
  withProfile,
  type ArchiveProfile,
} from '../indexer/profile.js';
import { refreshPendingReadings } from '../indexer/indexer.js';
import { matchKey } from '../indexer/filename-parser.js';
import { rebuildSearch } from './search-index.js';

const SETTING = 'profile';

export interface ProfileInfo {
  id: string;
  name: string;
  language: string | null;
  /** Used against a real archive. The others are worked examples. */
  tested: boolean;
}

/** The profiles that come with the application. */
export function bundledProfiles(): ProfileInfo[] {
  const dir = profilesDir();
  if (!existsSync(dir)) return [];
  const found: ProfileInfo[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    try {
      const p = loadProfileFrom(join(dir, file));
      // The id is the file name: it is what the setting stores, and what is
      // looked up, so the two cannot disagree.
      if (p.id !== file.slice(0, -'.json'.length)) continue;
      found.push({ id: p.id, name: p.name, language: p.language ?? null, tested: p.tested === true });
    } catch {
      /* a draft that does not validate is not offered */
    }
  }
  // The tested one first, then by id.
  return found.sort((a, b) => Number(b.tested) - Number(a.tested) || a.id.localeCompare(b.id));
}

function loadBundled(id: string): ArchiveProfile | null {
  // Looked up in the list, never joined into a path: what comes from the
  // browser or the database must not be able to name a file.
  if (!bundledProfiles().some((p) => p.id === id)) return null;
  return loadProfileFrom(join(profilesDir(), `${id}.json`));
}

/** Where the profile in use comes from. */
export type ProfileSource = 'setting' | 'env' | 'default';

export function savedProfile(db: DB): string | null {
  const id = readSetting(db, SETTING);
  return id && bundledProfiles().some((p) => p.id === id) ? id : null;
}

export function profileSource(db: DB): ProfileSource {
  if (savedProfile(db)) return 'setting';
  return process.env.REGESTA_PROFILE ? 'env' : 'default';
}

/**
 * Puts the saved profile in use. Called when the server or the indexer
 * starts, once the database is open. With nothing saved it does nothing, and
 * the profile is the one the environment names.
 */
export function useSavedProfile(db: DB): string | null {
  const id = savedProfile(db);
  const p = id ? loadBundled(id) : null;
  if (!p) return null;
  setProfile(p);
  return p.id;
}

/** What changing to a profile would do. Nothing is written. */
export interface ProfileChange {
  /** Pending readings that would come out different, or leave the queue. */
  readings: number;
  /** People whose match key would change. */
  people: number;
  places: number;
}

function keysThatChange(db: DB, table: 'person' | 'place'): Array<{ id: number; key: string }> {
  const rows = db.prepare(`SELECT id, name, match_key FROM ${table}`).all() as Array<{
    id: number;
    name: string;
    match_key: string | null;
  }>;
  const changed: Array<{ id: number; key: string }> = [];
  for (const r of rows) {
    // A place whose name has no letters the key can use is keyed otherwise
    // (by places.ts), and that does not depend on the profile.
    const key = matchKey(r.name);
    if (key && key !== (r.match_key ?? '')) changed.push({ id: r.id, key });
  }
  return changed;
}

export function previewChange(db: DB, id: string): ProfileChange | null {
  const target = loadBundled(id);
  if (!target) return null;
  return withProfile(target, () => ({
    readings: refreshPendingReadings(db, { dryRun: true }),
    people: keysThatChange(db, 'person').length,
    places: keysThatChange(db, 'place').length,
  }));
}

/**
 * Chooses the profile, and brings up to date what depends on it: the readings
 * nobody has settled yet, and the match keys of people and places. What was
 * accepted, corrected or dismissed is not touched, and neither is any name.
 */
export function chooseProfile(db: DB, id: string): ProfileChange | null {
  const target = loadBundled(id);
  if (!target) return null;

  const before = profile();
  let result: ProfileChange;
  try {
    result = inTransaction(db, () => {
      writeSetting(db, SETTING, id);
      setProfile(target);
      const readings = refreshPendingReadings(db, { inTransaction: true });
      const update = (table: 'person' | 'place') => {
        const changed = keysThatChange(db, table);
        const stmt = db.prepare(`UPDATE ${table} SET match_key = ? WHERE id = ?`);
        for (const c of changed) stmt.run(c.key, c.id);
        return changed.length;
      };
      return { readings, people: update('person'), places: update('place') };
    });
  } catch (e) {
    // The database rolled back: the profile in memory must go back with it.
    setProfile(before);
    throw e;
  }

  if (result.readings) rebuildSearch(db);
  return result;
}

export function registerProfileApi(app: FastifyInstance, db: DB): void {
  /** The profiles on offer, and the one in use with where it comes from. */
  app.get('/api/profiles', async () => {
    const active = profile();
    return {
      profiles: bundledProfiles(),
      active: {
        id: active.id,
        name: active.name,
        language: active.language ?? null,
        source: profileSource(db),
        // One of the bundled ones, or a file of the user's own.
        bundled: bundledProfiles().some((p) => p.id === active.id),
      },
    };
  });

  /** What changing to a profile would do, before it is done. */
  app.post<{ Body: { id?: string } }>('/api/profile/preview', async (request, reply) => {
    const change = previewChange(db, String(request.body?.id ?? ''));
    if (!change) return reply.code(400).send({ error: 'No such profile' });
    return change;
  });

  app.put<{ Body: { id?: string } }>('/api/profile', async (request, reply) => {
    const change = chooseProfile(db, String(request.body?.id ?? ''));
    if (!change) return reply.code(400).send({ error: 'No such profile' });
    return change;
  });
}

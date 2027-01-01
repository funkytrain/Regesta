/**
 * The scheme as it grows out of the folders: which unit stands for each one.
 *
 * Each unit remembers the folder it came from. Going by its title instead, a
 * unit the user renamed or moved was no longer recognised, and the next file
 * copied to its folder created it all over again.
 */

import type { DB } from '../server/db.js';
import { inTransaction } from '../server/db.js';

/** The folders a file is in, from the top: 'A/B/x.jpg' gives 'A' and 'A/B'. */
function foldersOf(relativePath: string): string[] {
  const parts = relativePath.split(/[\\/]/).filter(Boolean).slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

const titleOf = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1);
const levelOfDepth = (depth: number): string =>
  depth === 0 ? 'fonds' : depth === 1 ? 'section' : 'series';

/** The unit a folder was turned into, if it still exists. */
function unitOf(db: DB, folder: string): number | null {
  const unit = db
    .prepare('SELECT id FROM unit WHERE folder = ? ORDER BY id LIMIT 1')
    .get(folder) as { id: number } | undefined;
  return unit?.id ?? null;
}

/** The unit of the folder a file is in. Null for one that is in none. */
export function findUnitForFolder(db: DB, relativePath: string): number | null {
  const folder = foldersOf(relativePath).at(-1);
  return folder === undefined ? null : unitOf(db, folder);
}

/** Whether a document still carries the unit its folder gave it. */
export function cameFromFolder(db: DB, relativePath: string, unitId: number | null): boolean {
  const folder = foldersOf(relativePath).at(-1);
  // A file inside a subfolder always gets a unit from it: if it has none, the
  // user took it out of the scheme, even if that folder's unit was later removed.
  if (folder === undefined) return unitId === null;
  return unitId !== null && unitId === unitOf(db, folder);
}

/**
 * Seeds the classification scheme from the folder structure. It does not
 * invent a canonical archival hierarchy: it mirrors the one the user already
 * has, so they can correct it instead of starting from an empty screen.
 */
export function ensureUnitForFolder(db: DB, relativePath: string): number | null {
  let parentId: number | null = null;

  for (const [i, folder] of foldersOf(relativePath).entries()) {
    const known = unitOf(db, folder);
    if (known !== null) {
      parentId = known;
      continue;
    }

    // One created by hand, with the name and in the place it would be given.
    const title = titleOf(folder);
    const same = db
      .prepare('SELECT id FROM unit WHERE title = ? AND parent_id IS ? AND folder IS NULL')
      .get(title, parentId) as { id: number } | undefined;
    if (same) {
      db.prepare('UPDATE unit SET folder = ? WHERE id = ?').run(folder, same.id);
      parentId = same.id;
      continue;
    }

    const level = levelOfDepth(i);
    const r: { lastInsertRowid: number | bigint } = db
      .prepare('INSERT INTO unit (parent_id, level, title, position, folder) VALUES (?, ?, ?, ?, ?)')
      .run(parentId, level, title, i, folder);
    parentId = Number(r.lastInsertRowid);
  }

  return parentId;
}

/**
 * Removes units that were seeded from folders on disk and now sit empty after
 * their files were moved elsewhere.
 *
 * Nothing the user has touched is removed: not a unit created by hand, renamed,
 * moved or given another level in the scheme, nor one with any ISAD(G) field
 * filled in. A unit still referenced by missing documents (such as when a drive
 * is unplugged) or whose folder on disk still holds present files is kept too.
 */
export function pruneEmptyFolderUnits(db: DB): number {
  const leafQuery = db.prepare(
    `SELECT u.id, u.parent_id, u.level, u.title, u.folder, p.folder AS parent_folder
     FROM unit u
     LEFT JOIN unit p ON p.id = u.parent_id
     WHERE u.folder IS NOT NULL
       AND COALESCE(
             u.reference_code, u.start_date, u.end_date, u.extent,
             u.creator, u.admin_history, u.scope_content,
             u.access, u.medium, u.condition, u.notes
           ) IS NULL
       AND NOT EXISTS (SELECT 1 FROM document d WHERE d.unit_id = u.id)
       AND NOT EXISTS (SELECT 1 FROM unit c WHERE c.parent_id = u.id)`,
  );

  type Candidate = {
    id: number;
    parent_id: number | null;
    level: string;
    title: string;
    folder: string;
    parent_folder: string | null;
  };

  const untouched = (u: Candidate): boolean => {
    if (u.title !== titleOf(u.folder)) return false;
    const slash = u.folder.lastIndexOf('/');
    const depth = slash === -1 ? 0 : u.folder.split('/').length - 1;
    if (u.level !== levelOfDepth(depth)) return false;
    return slash === -1
      ? u.parent_id === null
      : u.parent_folder === u.folder.slice(0, slash);
  };

  let activeFolders: Set<string> | null = null;
  const foldersOnDisk = (): Set<string> => {
    if (!activeFolders) {
      activeFolders = new Set<string>();
      const docs = db
        .prepare('SELECT path FROM document WHERE present = 1')
        .all() as Array<{ path: string }>;
      for (const d of docs) {
        for (const f of foldersOf(d.path)) activeFolders.add(f);
      }
    }
    return activeFolders;
  };

  const findLeaves = (): Candidate[] =>
    (leafQuery.all() as Candidate[]).filter(
      (u) => untouched(u) && !foldersOnDisk().has(u.folder),
    );

  let batch = findLeaves();
  if (batch.length === 0) return 0;

  let removed = 0;
  inTransaction(db, () => {
    const drop = db.prepare('DELETE FROM unit WHERE id = ?');
    while (batch.length > 0) {
      for (const u of batch) removed += Number(drop.run(u.id).changes);
      batch = findLeaves();
    }
  });
  return removed;
}

/**
 * Works out, in a database from before it was written down, which folder each
 * unit came from. Must run inside a transaction.
 */
export function noteUnitFolders(db: DB): void {
  const units = new Map(
    (
      db.prepare('SELECT id, parent_id, title FROM unit ORDER BY id').all() as Array<{
        id: number;
        parent_id: number | null;
        title: string;
      }>
    ).map((u) => [u.id, u]),
  );
  const documents = db.prepare('SELECT path, unit_id FROM document').all() as Array<{
    path: string;
    unit_id: number | null;
  }>;

  const folders = new Set<string>();
  /** The units the documents right inside each folder are in. */
  const unitsIn = new Map<string, Set<number | null>>();
  for (const d of documents) {
    const own = foldersOf(d.path);
    for (const f of own) folders.add(f);
    const last = own.at(-1);
    if (last === undefined) continue;
    if (!unitsIn.has(last)) unitsIn.set(last, new Set());
    unitsIn.get(last)!.add(d.unit_id);
  }

  const folderOf = new Map<number, string>();
  const taken = new Set<string>();
  const assign = (unit: number, folder: string): boolean => {
    if (folderOf.has(unit) || taken.has(folder)) return false;
    folderOf.set(unit, folder);
    taken.add(folder);
    return true;
  };

  // The ones still called as their folder.
  for (const u of units.values()) {
    const titles = [u.title];
    for (let p = u.parent_id; p !== null && titles.length < 100; ) {
      const parent = units.get(p);
      if (!parent) break;
      titles.unshift(parent.title);
      p = parent.parent_id;
    }
    const path = titles.join('/');
    if (folders.has(path)) assign(u.id, path);
  }

  // The renamed ones: everything in the folder is still in the same unit. The
  // folders above it may have been renamed instead, so it goes on upwards.
  for (const [folder, inside] of unitsIn) {
    const [only] = inside;
    if (inside.size !== 1 || only == null) continue;
    let unit: number | null = only;
    let path = folder;
    while (unit !== null && assign(unit, path) && path.includes('/')) {
      path = path.slice(0, path.lastIndexOf('/'));
      unit = units.get(unit)?.parent_id ?? null;
    }
  }

  const write = db.prepare('UPDATE unit SET folder = ? WHERE id = ?');
  for (const [unit, folder] of folderOf) write.run(folder, unit);
}

/**
 * The scheme as it grows out of the folders: which unit stands for each one.
 *
 * Each unit remembers the folder it came from. Going by its title instead, a
 * unit the user renamed or moved was no longer recognised, and the next file
 * copied to its folder created it all over again.
 */

import { sep } from 'node:path';
import type { DB } from '../server/db.js';

/** The folders a file is in, from the top: 'A/B/x.jpg' gives 'A' and 'A/B'. */
function foldersOf(relativePath: string): string[] {
  const parts = relativePath.split(sep).filter(Boolean).slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

const titleOf = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1);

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

    const level = i === 0 ? 'fonds' : i === 1 ? 'section' : 'series';
    const r: { lastInsertRowid: number | bigint } = db
      .prepare('INSERT INTO unit (parent_id, level, title, position, folder) VALUES (?, ?, ?, ?, ?)')
      .run(parentId, level, title, i, folder);
    parentId = Number(r.lastInsertRowid);
  }

  return parentId;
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

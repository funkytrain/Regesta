/**
 * Which folders may be indexed from the interface, and where a Gramps tree
 * may be read from.
 *
 * Whatever is indexed can be read through `/file/:id` by anyone who reaches
 * the application, and there are no accounts. So the folder is not free text:
 * only what whoever runs the server has made available can be chosen. Without
 * this, any machine on the network could point the index at any folder of the
 * server and read what is in it. The same goes for the path of the tree.
 */

import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DB } from './db.js';
import { readSetting } from './db.js';

/** The usual mount points of the container, and failing that where it runs. */
const USUAL_ROOTS = ['/documents', '/data/documents', process.cwd()];

/** True if `target` is `base` or hangs from it. */
function isInside(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The folders listed in an environment variable. */
function declaredIn(variable: string): string[] {
  const paths = (process.env[variable] ?? '').split(delimiter).map((p) => p.trim()).filter(Boolean);
  return [...new Set(paths.map((p) => resolve(p)))];
}

/**
 * The folders that can be indexed, along with anything inside them.
 *
 * REGESTA_ROOTS, if set, is the whole list. Otherwise: the first usual mount
 * point that exists, plus the folders indexed before -- from the command line,
 * for instance -- so that it is always possible to switch back to them.
 */
export async function allowedRoots(db: DB): Promise<string[]> {
  const declared = declaredIn('REGESTA_ROOTS');
  if (declared.length > 0) return declared;

  const roots: string[] = [];
  for (const base of USUAL_ROOTS) {
    try {
      await readdir(base);
      roots.push(resolve(base));
      break; // the first one that exists is enough
    } catch {
      /* that mount point does not exist */
    }
  }

  const current = readSetting(db, 'document_root');
  if (current) roots.push(resolve(current));
  const before = db.prepare('SELECT DISTINCT root FROM index_run').all() as Array<{ root: string }>;
  roots.push(...before.map((r) => resolve(r.root)));

  return [...new Set(roots)];
}

/** Where Gramps usually keeps its trees, and where the container mounts them. */
function usualTreeFolders(): string[] {
  const home = homedir();
  const { APPDATA, LOCALAPPDATA, XDG_DATA_HOME } = process.env;
  return [
    ...[APPDATA, LOCALAPPDATA, XDG_DATA_HOME, join(home, '.local', 'share'), join(home, 'Library', 'Application Support')]
      .filter((base): base is string => !!base)
      .map((base) => join(base, 'gramps', 'grampsdb')),
    join(home, '.gramps', 'grampsdb'),
    '/gramps',
    '/datos/gramps',
  ];
}

/**
 * The folders a Gramps tree can be read from, along with anything inside them.
 *
 * REGESTA_GRAMPS_ROOTS, if set, is the whole list. Otherwise: where Gramps
 * usually keeps its trees, the folder of the one already connected, and those
 * that can be indexed, which can be read from the network anyway.
 */
export async function grampsRoots(db: DB): Promise<string[]> {
  const declared = declaredIn('REGESTA_GRAMPS_ROOTS');
  if (declared.length > 0) return declared;

  const roots = usualTreeFolders();
  const current = readSetting(db, 'gramps_path');
  if (current) roots.push(dirname(resolve(current)));
  return [...new Set([...roots.map((r) => resolve(r)), ...(await allowedRoots(db))])];
}

/**
 * Whether a folder or a file is inside one of those. Symbolic links are
 * followed first: a link inside an allowed folder must not lead out of it.
 */
export async function isAllowedPath(roots: string[], path: string): Promise<boolean> {
  const target = resolve(path);
  // Checked before touching the disk, so that the answer does not reveal
  // what exists elsewhere on the server.
  if (!roots.some((r) => isInside(r, target))) return false;

  let real: string;
  try {
    real = await realpath(target);
  } catch {
    return true; // it does not exist: the caller says so
  }
  for (const root of roots) {
    try {
      if (isInside(await realpath(root), real)) return true;
    } catch {
      /* that root does not exist */
    }
  }
  return false;
}

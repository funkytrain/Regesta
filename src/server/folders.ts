/**
 * Which folders may be indexed from the interface.
 *
 * Whatever is indexed can be read through `/file/:id` by anyone who reaches
 * the application, and there are no accounts. So the folder is not free text:
 * only what whoever runs the server has made available can be chosen. Without
 * this, any machine on the network could point the index at any folder of the
 * server and read what is in it.
 */

import { readdir, realpath } from 'node:fs/promises';
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path';
import type { DB } from './db.js';
import { readSetting } from './db.js';

/** The usual mount points of the container, and failing that where it runs. */
const USUAL_ROOTS = ['/documents', '/data/documents', process.cwd()];

/** True if `target` is `base` or hangs from it. */
function isInside(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The folders that can be indexed, along with anything inside them.
 *
 * REGESTA_ROOTS, if set, is the whole list. Otherwise: the first usual mount
 * point that exists, plus the folders indexed before -- from the command line,
 * for instance -- so that it is always possible to switch back to them.
 */
export async function allowedRoots(db: DB): Promise<string[]> {
  const declared = (process.env.REGESTA_ROOTS ?? '')
    .split(delimiter)
    .map((p) => p.trim())
    .filter(Boolean);
  if (declared.length > 0) return [...new Set(declared.map((p) => resolve(p)))];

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

/**
 * Whether a folder may be indexed. Symbolic links are followed first: a link
 * inside an allowed folder must not lead out of it.
 */
export async function isAllowedFolder(roots: string[], path: string): Promise<boolean> {
  const target = resolve(path);
  // Checked before touching the disk, so that the answer does not reveal
  // which folders exist elsewhere on the server.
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

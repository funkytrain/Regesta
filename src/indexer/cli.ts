/**
 * Command-line launcher for the indexer.
 *
 *   npm run index -- --root "/path/to/archive" [--no-thumbnails]
 */

import '../env.js';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { openDb, writeSetting } from '../server/db.js';
import { index, findDuplicates } from './indexer.js';
import { useSavedProfile } from '../server/profile-setting.js';

const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    // The same files as the server, which in the container are not in data/.
    db: { type: 'string', default: process.env.REGESTA_DB ?? 'data/regesta.db' },
    thumbnails: { type: 'string', default: process.env.REGESTA_THUMBNAILS ?? 'data/thumbnails' },
    'no-thumbnails': { type: 'boolean', default: false },
  },
});

if (!values.root) {
  console.error('Missing --root: the folder to index.');
  console.error('Example: npm run index -- --root "/path/to/archive"');
  process.exit(1);
}

const root = resolve(values.root);
const db = openDb(resolve(values.db), console.log);
// The same profile as the server: the one chosen in Settings, if any.
useSavedProfile(db);
writeSetting(db, 'document_root', root);

console.log(`Indexing ${root}`);
console.log('Files are only read: nothing is moved, renamed or deleted.\n');

let lastPercent = -1;

const summary = await index(db, {
  root,
  thumbnailDir: resolve(values.thumbnails),
  thumbnails: !values['no-thumbnails'],
  onProgress: (seen, total) => {
    const pct = Math.floor((seen / total) * 100);
    if (pct !== lastPercent && pct % 5 === 0) {
      lastPercent = pct;
      process.stdout.write(`\r  ${pct}%  ${seen}/${total}`);
    }
  },
});

const seconds = (summary.ms / 1000).toFixed(1);
console.log(`\n\nFinished in ${seconds} s`);
console.log(`  documents found     : ${summary.total}`);
console.log(`  added               : ${summary.added}`);
console.log(`  updated             : ${summary.updated}`);
console.log(`  missing (gone)      : ${summary.missing}`);
console.log(`  errors              : ${summary.errors}`);

const duplicates = findDuplicates(db);
if (duplicates.length > 0) {
  console.log(`\n${duplicates.length} groups of files with identical content:`);
  for (const g of duplicates.slice(0, 5)) {
    console.log(`  · ${g.paths.length} copies`);
    for (const p of g.paths) console.log(`      ${p}`);
  }
  if (duplicates.length > 5) console.log(`  … and ${duplicates.length - 5} more groups`);
}

const toReview = db
  .prepare("SELECT COUNT(*) AS n FROM suggestion WHERE confidence < 0.9 AND status = 'pending'")
  .get() as { n: number };
console.log(`\nRecords read from file names: ${summary.added}`);
console.log(`  of those, to review: ${toReview.n}`);

db.close();

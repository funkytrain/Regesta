/**
 * Extracts the text of the documents and indexes their content.
 *
 *   npm run index-text [-- --redo] [--limit 100]
 *
 * The server does this on its own while it watches the folder. By hand it is
 * useful with watching turned off, or to try again the documents that could
 * not be read. It can be repeated as often as needed, because it only
 * processes what is missing.
 */

import '../env.js';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { openDb, readSetting } from '../server/db.js';
import { pendingTexts, readText } from './text-reader.js';

const { values } = parseArgs({
  options: {
    db: { type: 'string', default: process.env.REGESTA_DB ?? 'data/regesta.db' },
    redo: { type: 'boolean', default: false },
    limit: { type: 'string' },
  },
});

const db = openDb(resolve(values.db), console.log);
const root = readSetting(db, 'document_root');
if (!root) {
  console.error('No folder has been indexed yet. Run "npm run index" first.');
  process.exit(1);
}

const pending = pendingTexts(db, { retry: true, redo: values.redo });
const list = values.limit ? pending.slice(0, Number(values.limit)) : pending;

console.log(`${list.length} documents to process`);
if (list.length === 0) {
  db.close();
  process.exit(0);
}

const t0 = Date.now();
const count = { read: 0, 'no-text': 0, failed: 0, unavailable: 0, cancelled: 0 };
const problems: string[] = [];

for (const [i, d] of list.entries()) {
  const pct = Math.floor(((i + 1) / list.length) * 100);
  process.stdout.write(`\r  ${pct}%  ${i + 1}/${list.length}  ${d.extension.padEnd(5)}`);

  const outcome = await readText(db, root, d);
  count[outcome]++;
  if (outcome === 'failed' || outcome === 'unavailable') problems.push(d.path);
}

const seconds = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\n\nFinished in ${seconds} s`);
console.log(`  with text          : ${count.read}`);
console.log(`  without text layer : ${count['no-text']}  (scans: these would need OCR)`);
console.log(`  could not be read  : ${problems.length}`);
for (const path of problems.slice(0, 20)) console.log(`      ${path}`);
if (problems.length > 20) console.log(`      … and ${problems.length - 20} more`);

db.close();

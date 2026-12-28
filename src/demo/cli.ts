/**
 * Regesta with an archive made up for trying it out.
 *
 *   npm run demo                 in the language of this machine
 *   npm run demo -- --lang en    or es
 *   npm run demo -- --fresh      make it again from scratch
 *   npm run demo -- --port 9000  (8081 otherwise)
 *
 * It does not touch your own archive: the demo has its own folder of
 * documents, its own database and its own port, all in a demo/ folder next to
 * your database (data/demo/).
 */

import '../env.js';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { openDb, writeSetting } from '../server/db.js';
import { index } from '../indexer/indexer.js';
import { GrampsReader } from '../server/gramps.js';
import { writeDemoTree } from './tree.js';
import { DEMO_PROFILE, describeDemo, writeDemoArchive, type DemoLanguage } from './archive.js';

const { values } = parseArgs({
  options: {
    lang: { type: 'string' },
    fresh: { type: 'boolean', default: false },
    port: { type: 'string', default: '8081' },
  },
});

const systemLanguage = (process.env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale ?? 'en').slice(0, 2);
const language: DemoLanguage = (values.lang ?? systemLanguage) === 'es' ? 'es' : 'en';
if (values.lang && !['es', 'en'].includes(values.lang)) {
  console.error('The demo comes in Spanish (--lang es) and in English (--lang en).');
  process.exit(1);
}

// Next to the database of the installation (data/ here, /data in the container),
// where there is room to write.
const home = join(dirname(resolve(process.env.REGESTA_DB ?? 'data/regesta.db')), 'demo', language);
const archive = join(home, 'archive');
const database = join(home, 'regesta.db');
const thumbnails = join(home, 'thumbnails');

if (values.fresh) await rm(home, { recursive: true, force: true });

if (!existsSync(database)) {
  console.log(`Making the demo archive (${language === 'es' ? 'Spanish' : 'English'})…`);
  await mkdir(archive, { recursive: true });
  const files = await writeDemoArchive(archive, language);

  const db = openDb(database);
  writeSetting(db, 'document_root', archive);
  // The profile that reads these names, chosen the way a person would.
  writeSetting(db, 'profile', DEMO_PROFILE[language]);
  writeSetting(db, 'demo', '1');
  // The indexer reads names with the profile in use.
  const { useSavedProfile } = await import('../server/profile-setting.js');
  useSavedProfile(db);
  const summary = await index(db, { root: archive, thumbnailDir: thumbnails });
  describeDemo(db, language);

  // Its Gramps tree, brought in the way a person's own is: a copy.
  const tree = join(home, 'gramps', 'sqlite.db');
  await mkdir(dirname(tree), { recursive: true });
  writeDemoTree(tree, language);
  const { copied_at } = await new GrampsReader(join(home, 'gramps-copy.db')).refresh(tree);
  writeSetting(db, 'gramps_path', tree);
  writeSetting(db, 'gramps_copied_at', copied_at);
  db.close();
  console.log(`  ${files} documents written, ${summary.added} indexed.`);
}

// What the server reads when it starts, so it must be set before it loads.
process.env.REGESTA_DB = database;
process.env.REGESTA_THUMBNAILS = thumbnails;
process.env.REGESTA_PORT = values.port;
process.env.REGESTA_ROOTS = archive;
process.env.REGESTA_BACKUPS = '0';

console.log(`\nThe demo archive is at http://localhost:${values.port}\n`);
await import('../server/main.js');

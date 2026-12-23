/** Getting out of Regesta everything written in it. */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { readSetting, writeSetting } from './db.js';
import type { ApiContext } from './api.js';
import {
  documentsCsv,
  entriesCsv,
  tagsCsv,
  provenancesCsv,
  classificationCsv,
  linksCsv,
  placesCsv,
  documentText,
  describedIds,
  safeFileName,
} from './export.js';

export function registerExport(app: FastifyInstance, ctx: ApiContext): void {
  const { db } = ctx;

  /** What there is to export, so it can be shown before launching it. */
  app.get('/api/export/summary', async () => {
    const n = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
    return {
      documents: n('SELECT COUNT(*) AS n FROM document'),
      described: n('SELECT COUNT(*) AS n FROM description'),
      entries: n('SELECT COUNT(*) AS n FROM entry'),
      tags: n('SELECT COUNT(*) AS n FROM tag'),
      provenances: n('SELECT COUNT(*) AS n FROM provenance'),
      units: n('SELECT COUNT(*) AS n FROM unit'),
      links: n('SELECT COUNT(*) AS n FROM link'),
      people: n('SELECT COUNT(*) AS n FROM person'),
      places: n('SELECT COUNT(*) AS n FROM place'),
      last: readSetting(db, 'last_export'),
      backup: (await ctx.backups?.status()) ?? null,
    };
  });

  /** A single CSV, to download from the browser. */
  app.get<{ Params: { which: string } }>('/api/export/csv/:which', async (request, reply) => {
    const generadores: Record<string, () => string> = {
      documents: () => documentsCsv(db),
      entries: () => entriesCsv(db),
      tags: () => tagsCsv(db),
      provenances: () => provenancesCsv(db),
      classification: () => classificationCsv(db),
      links: () => linksCsv(db),
      places: () => placesCsv(db),
    };

    const generar = generadores[request.params.which];
    if (!generar) return reply.code(404).send({ error: 'No such export' });

    const date = new Date().toISOString().slice(0, 10);
    return reply
      .type('text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="regesta-${request.params.which}-${date}.csv"`)
      .send(generar());
  });

  /**
   * Dumps everything to the data folder.
   *
   * This is what really protects the work: the files end up beside the
   * database, on the server, where the backup already reaches. A download to
   * the browser only saves what is on whichever machine happens to be
   * looking.
   */
  app.post('/api/export', async (_request, reply) => {
    const target = join(dirname(readSetting(db, 'db_path') ?? '/data/regesta.db'), 'exportacion');

    try {
      await mkdir(join(target, 'documents'), { recursive: true });

      const files: Array<[string, string]> = [
        ['documents.csv', documentsCsv(db)],
        ['entries.csv', entriesCsv(db)],
        ['tags.csv', tagsCsv(db)],
        ['provenances.csv', provenancesCsv(db)],
        ['classification-scheme.csv', classificationCsv(db)],
        ['people-in-entries.csv', linksCsv(db)],
        ['places.csv', placesCsv(db)],
      ];

      for (const [name, contents] of files) {
        await writeFile(join(target, name), contents, 'utf8');
      }

      // One text file per described document: a long transcription fits
      // badly in a CSV cell, and this way it can be read with anything.
      const ids = describedIds(db);
      let written = 0;
      for (const id of ids) {
        const text = documentText(db, id);
        if (!text) continue;
        const path = (db.prepare('SELECT path FROM document WHERE id = ?').get(id) as { path: string }).path;
        await writeFile(join(target, 'documents', `${safeFileName(path, id)}.txt`), text, 'utf8');
        written++;
      }

      await writeFile(
        join(target, 'README.txt'),
        [
          'REGESTA EXPORT',
          '==================',
          '',
          `Generated on ${new Date().toISOString().slice(0, 19).replace('T', ' ')}.`,
          '',
          'These files hold the cataloguing work in formats that can be read',
          'without Regesta: the CSVs with any spreadsheet, the .txt files',
          'with any editor.',
          '',
          '  documents.csv              One document per row, with its description',
          '  entries.csv                Entries marked within the folios',
          '  tags.csv                   Which tag each document carries',
          '  provenances.csv            Where each document came from',
          '  classification-scheme.csv  The hierarchy of fonds, sections and series',
          '  people-in-entries.csv      Who appears in each entry, in what role',
          '  places.csv                 Normalised places and their other spellings',
          '  documents/                 One .txt per described document',
          '',
          'The CSVs use a semicolon as separator, which is what spreadsheets',
          'expect in locales where the comma is the decimal separator. The',
          '"Path" column says where the original file sits inside the archive',
          'folder.',
          '',
          'The original documents are NOT here: they are where they always',
          'were, in your own folder. This is only the description.',
          '',
        ].join('\n'),
        'utf8',
      );

      const when = new Date().toISOString();
      writeSetting(db, 'last_export', when);

      return { ok: true, target, files: files.length + 1, texts: written, when };
    } catch (e) {
      return reply.code(500).send({ error: 'Could not export', detail: String(e).slice(0, 160) });
    }
  });
}

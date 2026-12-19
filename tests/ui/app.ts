/**
 * Regesta running for real, over an archive made up for the occasion, with a
 * browser in front of it.
 *
 *   npx playwright install chromium    (only once)
 *   npm run test:ui
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import sharp from 'sharp';
import { openDb, writeSetting, type DB } from '../../src/server/db.ts';
import { index } from '../../src/indexer/indexer.ts';

export interface App {
  url: string;
  page: Page;
  db: DB;
  /** Whatever went wrong in the browser since the last time it was asked. */
  troubles: () => string[];
  close: () => Promise<void>;
}

/** A PDF with the given text on each page. */
export function pdf(pages: string[]): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const [i, text] of pages.entries()) {
    const content = `BT /F1 24 Tf 60 700 Td (${text}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${5 + i * 2} 0 R
          /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return String(at).padStart(10, '0');
  });
  const start = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${o} 00000 n \n`).join('');
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

async function writeArchive(root: string): Promise<void> {
  const write = (path: string, data: Buffer | string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), data);
  };
  const image = sharp({ create: { width: 300, height: 400, channels: 3, background: '#ddd2bb' } });
  const jpeg = await image.clone().jpeg().toBuffer();
  const names = ['ANA GIL', 'JUAN MOLINA', 'ROSA PEREZ', 'LUIS GARCIA', 'INES SOTO', 'PEDRO RUIZ'];
  for (const [i, name] of names.entries()) {
    const type = i % 2 ? 'MATRIMONIO' : 'BAUTISMO';
    // Each with a different content, or they would be duplicates.
    write(
      `${i < 4 ? 'Parroquia' : 'Juzgado'}/${type} ${name} ${1750 + i * 10}.jpg`,
      Buffer.concat([jpeg, Buffer.from(String(i))]),
    );
  }
  write('Varios/plano.tif', await image.clone().tiff().toBuffer());
  write('Varios/libro.pdf', pdf(Array.from({ length: 200 }, (_, i) =>
    i === 179 ? 'Testamento de Gaspar Molina' : `Pagina ${i + 1}`)));
  write('Varios/carta.txt', 'Sepan cuantos esta carta vieren como yo Gaspar Molina');
  write('Varios/pagina.html', '<h1>Pagina guardada</h1><p>Con su texto</p>');
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

/**
 * `unindexed` is a new installation: the folder is there to be chosen, and
 * nothing has been read from it.
 */
export async function startApp(options: { unindexed?: boolean } = {}): Promise<App> {
  const dir = mkdtempSync(join(tmpdir(), 'regesta-ui-'));
  const root = join(dir, 'archive');
  await writeArchive(root);

  const dbPath = join(dir, 'regesta.db');
  const thumbnailDir = join(dir, 'thumbnails');
  const db = openDb(dbPath);
  if (!options.unindexed) {
    writeSetting(db, 'document_root', root);
    await index(db, { root, thumbnailDir });
  }

  const port = await freePort();
  const url = `http://127.0.0.1:${port}/`;
  const server: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/server/main.ts'],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env, REGESTA_PORT: String(port), REGESTA_DB: dbPath,
        REGESTA_THUMBNAILS: thumbnailDir, REGESTA_BACKUPS: '0', REGESTA_LOG: 'error',
        ...(options.unindexed ? { REGESTA_ROOTS: root } : {}),
        NODE_NO_WARNINGS: '1',
      },
    },
  );

  let browser: Browser | null = null;
  const close = async (): Promise<void> => {
    await browser?.close();
    const gone = new Promise((r) => server.once('exit', r));
    server.kill();
    await gone;
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  try {
    for (let i = 0; ; i++) {
      const up = await fetch(`${url}api/watch`).then((r) => r.json()).catch(() => null);
      if (up && !up.sweeping && !up.text?.reading) break;
      if (i > 200 || server.exitCode !== null) throw new Error('the server did not start');
      await new Promise((r) => setTimeout(r, 100));
    }

    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'en-GB' });
    page.setDefaultTimeout(10_000);
    let seen: string[] = [];
    page.on('pageerror', (e) => seen.push(`error: ${e.message}`));
    // What the security policy blocks is reported here.
    page.on('console', (m) => {
      // 503 is how the server says that Gramps is not connected.
      if (m.type() === 'error' && !/status of 503/.test(m.text())) seen.push(`console: ${m.text()}`);
    });
    page.on('request', (r) => {
      if (!/^(data|blob|about):/.test(r.url()) && !r.url().startsWith(url)) {
        seen.push(`outside request: ${r.url()}`);
      }
    });
    const troubles = () => {
      const now = seen;
      seen = [];
      return now;
    };
    return { url, page, db, troubles, close };
  } catch (e) {
    await close();
    throw e;
  }
}

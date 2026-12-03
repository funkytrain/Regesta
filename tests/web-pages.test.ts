import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { DatabaseSync } from 'node:sqlite';
import { registerApi } from '../src/server/api.ts';
import { extractText } from '../src/indexer/extract-text.js';

/**
 * Saved web pages: obituaries and newspaper articles. Their text must be
 * searchable, and since they are somebody else's code, opening one must not
 * run anything.
 */

let dir: string;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'regesta-html-'));
});

after(() => rmSync(dir, { recursive: true, force: true }));

describe('text of a saved web page', () => {
  test('keeps the words and drops markup, styles and scripts', async () => {
    const path = join(dir, 'obituary.html');
    writeFileSync(
      path,
      `<!doctype html><meta charset="utf-8"><style>p{color:red}</style>
       <!-- saved page --><script>var hidden = 1;</script>
       <h1>Obituary</h1><p title="a > b">Jos&eacute; Mu&ntilde;oz &amp; family &#8212; 1915</p>
       <img src="data:image/png;base64,AAAA">`,
    );
    const r = await extractText(path, '.html');
    assert.equal(r?.text, 'Obituary José Muñoz & family — 1915');
  });

  test('honours the encoding the page declares', async () => {
    const path = join(dir, 'old.htm');
    writeFileSync(
      path,
      Buffer.from('<meta charset="iso-8859-1"><p>Esquela de MUÑOZ en el periódico</p>', 'latin1'),
    );
    assert.equal((await extractText(path, '.htm'))?.text, 'Esquela de MUÑOZ en el periódico');
  });
});

describe('serving a saved web page', () => {
  test('it is sandboxed, so it cannot run or call the application', async () => {
    writeFileSync(join(dir, 'page.html'), '<script>fetch("/api/summary")</script>');
    const bd = new DatabaseSync(':memory:');
    bd.exec(readFileSync(join(process.cwd(), 'src/server/schema.sql'), 'utf8'));
    bd.prepare("INSERT INTO setting (key, value) VALUES ('document_root', ?)").run(dir);
    bd.prepare(
      "INSERT INTO document (id, path, name, extension, mime, bytes, hash) VALUES (1, 'page.html', 'page.html', '.html', 'text/html', 1, 'h')",
    ).run();
    const app = Fastify({ logger: false });
    registerApi(app, { db: bd, thumbnailDir: dir, gramps: null });

    const r = await app.inject({ method: 'GET', url: '/file/1' });
    const policy = String(r.headers['content-security-policy']);
    assert.match(policy, /^sandbox allow-same-origin; default-src 'none'/);
    // With its own origin, letting it run scripts would undo the sandbox.
    assert.doesNotMatch(policy, /allow-scripts|script-src/);

    await app.close();
    bd.close();
  });
});

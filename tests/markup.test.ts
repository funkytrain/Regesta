import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractFromHtml } from '../src/indexer/extract-text.ts';
import { replaceComments, replaceElements, replaceTags } from '../src/indexer/markup.ts';
import { sanitizeHtml } from '../src/server/sanitize.ts';

/**
 * Markup that opens and never closes. A page like that, of 60 KB, used to
 * leave the server unresponsive for ten seconds.
 */

let dir: string;
before(() => { dir = mkdtempSync(join(tmpdir(), 'regesta-markup-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

/** Far above what it takes, for a busy machine, and far below what it took. */
const LIMIT_MS = 3000;

describe('markup that is never closed is read in no time', () => {
  for (const unit of [
    '<!--', '<style>', '<script></script', '<style><script>', '<a ', '<a "', `<a "'`, `<a '"'`, '</', '&a', '&#1', '<!--<style><a ',
  ]) {
    const text = unit.repeat(300_000 / unit.length);

    test(`${unit} in a saved page`, async () => {
      const path = join(dir, 'page.html');
      writeFileSync(path, text);
      const start = performance.now();
      await extractFromHtml(path);
      assert.ok(performance.now() - start < LIMIT_MS, `${Math.round(performance.now() - start)} ms`);
    });

    test(`${unit} in a Word document`, () => {
      const start = performance.now();
      const left = sanitizeHtml(text);
      assert.ok(performance.now() - start < LIMIT_MS, `${Math.round(performance.now() - start)} ms`);
      assert.ok(!left.includes('<'));
    });
  }
});

describe('taking the markup out', () => {
  const NAMES = ['script', 'style', 'svg'];

  test('gives what the regular expressions it replaces gave', () => {
    const pieces = [
      '<', '>', '"', "'", ' ', 'a', '\n', '/', '!', '--', '-', '<!--', '-->', '<a ', '</a>', '<p title="', '3 < 4',
      '<script', '<script>', '</script>', '</SCRIPT >', '</script', '<style>', '</style\n>', '<styles>', '<svg/', '</svg>',
    ];
    // Always the same sequence, so that a failure can be repeated.
    let seed = 7;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;

    for (let i = 0; i < 40_000; i++) {
      const html = Array.from({ length: 1 + next(14) }, () => pieces[next(pieces.length)]).join('');
      assert.equal(replaceComments(html, '_'), html.replace(/<!--[\s\S]*?-->/g, '_'), html);
      assert.equal(
        replaceElements(html, NAMES, '_'),
        html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, '_'),
        html,
      );
      assert.equal(replaceTags(html, '_'), html.replace(/<[a-z/!?](?:[^>"']|"[^"]*"|'[^']*')*>/gi, '_'), html);
    }
  });

  test('something unclosed does not hide the text around it', async () => {
    const path = join(dir, 'broken.html');
    writeFileSync(path, '<p>Before</p><!-- never closed <p>Baptism of Ana</p><style>p{} <b>After</b>');
    const { text } = await extractFromHtml(path);
    for (const word of ['Before', 'Baptism of Ana', 'After']) assert.ok(text.includes(word), text);
  });
});

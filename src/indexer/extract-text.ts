/**
 * Extraction of the text inside documents, so they can be searched.
 *
 * An archive typically holds notarial records, censuses, population rolls and
 * articles in PDF, as well as transcriptions and visit plans. Without this,
 * searching for a surname only looks at file names, and everything written
 * inside those documents stays out of reach.
 *
 * Only text that is already digital is extracted: a scanned PDF with no text
 * layer returns nothing, and that is recorded so it can be told apart from a
 * failure.
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { replaceComments, replaceElements, replaceTags } from './markup.js';

export interface ExtractedText {
  text: string;
  pages: number | null;
  /** A scanned PDF with no text layer: not an error, it simply has none. */
  noTextLayer: boolean;
}

/** Server-side PDF.js. Loaded once, and only if needed. */
let pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs') | null = null;

async function loadPdfjs() {
  pdfjs ??= await import(
    pathToFileURL(resolve('node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href
  );
  return pdfjs!;
}

/** Cap per document. Text beyond this adds nothing to the search. */
const CHARACTER_CAP = 400_000;

export async function extractFromPdf(path: string): Promise<ExtractedText> {
  const lib = await loadPdfjs();
  const data = new Uint8Array(await readFile(path));

  const doc = await lib.getDocument({
    data,
    // An archive holds PDFs downloaded from many places: nothing they carry
    // inside is executed.
    isEvalSupported: false,
    // Without this, every PDF using non-embedded standard fonts warns on the
    // console. Under Node a disk path with a trailing slash is accepted.
    standardFontDataUrl: resolve('node_modules/pdfjs-dist/standard_fonts') + '/',
  }).promise;

  const chunks: string[] = [];
  const pages = doc.numPages;
  let total = 0;

  try {
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      page.cleanup();
      const line = content.items
        .map((i) => ('str' in i ? i.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (line) {
        chunks.push(line);
        total += line.length;
        if (total > CHARACTER_CAP) break;
      }

      // Under Node PDF.js works without pausing: a long book would leave the
      // server unresponsive until its last page.
      await nextTurn();
    }
  } finally {
    await doc.destroy();
  }

  const text = chunks.join('\n').slice(0, CHARACTER_CAP);
  return {
    text,
    pages,
    // A scan with no text layer returns a few stray characters or none at
    // all; it is flagged so they can be counted and not mistaken for
    // failures.
    noTextLayer: text.replace(/\s/g, '').length < 20,
  };
}

export async function extractFromDocx(path: string): Promise<ExtractedText> {
  const mammoth = await import('mammoth');
  const r = await mammoth.extractRawText({ path });
  const text = r.value.replace(/\s+/g, ' ').trim().slice(0, CHARACTER_CAP);
  return { text, pages: null, noTextLayer: text.length < 20 };
}

export async function extractFromPlainText(path: string): Promise<ExtractedText> {
  const raw = await readFile(path);
  // Transcriptions are often written on Windows over many years: some in
  // UTF-8 and others in Latin-1.
  let text: string;
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    text = new TextDecoder('utf-8').decode(raw.subarray(3));
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      text = new TextDecoder('windows-1252').decode(raw);
    }
  }
  text = text.replace(/\s+/g, ' ').trim().slice(0, CHARACTER_CAP);
  return { text, pages: null, noTextLayer: text.length < 20 };
}

/** Named entities for punctuation; accented letters are composed below. */
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  ordf: 'ª', ordm: 'º', deg: '°', iexcl: '¡', iquest: '¿', szlig: 'ß',
};

const ACCENTS: Record<string, string> = {
  acute: '\u0301', grave: '\u0300', circ: '\u0302', tilde: '\u0303',
  uml: '\u0308', cedil: '\u0327', ring: '\u030a',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const hex = name[1] === 'x' || name[1] === 'X';
      const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const accented = /^([a-z])(acute|grave|circ|tilde|uml|cedil|ring)$/i.exec(name);
    if (accented) return (accented[1]! + ACCENTS[accented[2]!.toLowerCase()]).normalize('NFC');
    return ENTITIES[name] ?? whole;
  });
}

/**
 * The encoding a saved page declares, or the same guess as for plain text.
 * Old pages are often Latin-1 and say so in a meta tag.
 */
function decodeHtml(raw: Buffer): string {
  const declared = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(
    raw.subarray(0, 4096).toString('latin1'),
  )?.[1];
  if (declared) {
    try {
      return new TextDecoder(declared).decode(raw);
    } catch {
      /* an encoding nobody knows: guess instead */
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return new TextDecoder('windows-1252').decode(raw);
  }
}

/** Elements whose content is not text to be read. */
const NOT_TEXT = ['script', 'style', 'noscript', 'template', 'svg'];

/**
 * The visible text of a saved web page. Nothing in it is run or fetched: the
 * markup is simply stripped, along with the blocks whose content is not text.
 * A page saved with SingleFile carries its images inline, inside attributes,
 * so they go with the tags.
 */
export async function extractFromHtml(path: string): Promise<ExtractedText> {
  const page = replaceComments(decodeHtml(await readFile(path)), ' ');
  const markup = replaceTags(replaceElements(page, NOT_TEXT, ' '), ' ');

  const text = decodeEntities(markup).replace(/\s+/g, ' ').trim().slice(0, CHARACTER_CAP);
  return { text, pages: null, noTextLayer: text.length < 20 };
}

/** Picks the extractor by extension. Returns null if there is none. */
export async function extractText(path: string, extension: string): Promise<ExtractedText | null> {
  switch (extension.toLowerCase()) {
    case '.pdf':
      return extractFromPdf(path);
    case '.docx':
      return extractFromDocx(path);
    case '.txt':
    case '.md':
      return extractFromPlainText(path);
    case '.html':
    case '.htm':
      return extractFromHtml(path);
    default:
      return null;
  }
}

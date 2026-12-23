/**
 * Cleaning of the HTML a Word document is converted to.
 *
 * The result is inserted into the page, and a .docx is a file that may come
 * from anywhere: although Mammoth does not emit scripts, it is unwise to rely
 * on that.
 */

import { replaceElements } from '../indexer/markup.js';

/** Tags that give the document its structure. All of them without attributes. */
const ALLOWED = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 'sub', 'sup',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'blockquote', 'hr',
]);

/** Those that go with what they hold, which is not text meant to be read. */
const DROPPED = ['script', 'style', 'iframe', 'object', 'embed'];

const TAG = /<(\/?)([a-z][a-z0-9]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi;

/** Only inline data: an external address would leak that it is being read. */
const IMAGE = /\ssrc\s*=\s*"(data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=]+)"/i;

/**
 * Keeps only the structural tags and the embedded images.
 *
 * Nothing is removed from the original until it looks safe, which is how
 * filters of this kind are slipped past: a browser finds tags where the
 * filter saw none. It goes the other way round. The tags that are allowed are
 * written anew, and every other '<' ceases to be one, so there is no way for
 * any other tag to come out of here.
 */
export function sanitizeHtml(html: string): string {
  const source = replaceElements(html, DROPPED, '');

  let out = '';
  let from = 0;
  for (const m of source.matchAll(TAG)) {
    out += escape(source.slice(from, m.index));
    from = m.index + m[0].length;

    const [, slash, tag, attributes] = m as unknown as [string, string, string, string];
    const name = tag.toLowerCase();
    if (ALLOWED.has(name)) out += `<${slash}${name}>`;
    else if (name === 'img' && !slash) {
      const image = IMAGE.exec(attributes);
      if (image) out += `<img src="${image[1]}" alt="">`;
    }
  }
  return out + escape(source.slice(from));
}

const escape = (text: string): string => text.replaceAll('<', '&lt;');

/**
 * Search inside the open document.
 *
 * The results list knows where the searched word is and shows it in the
 * preview, but on opening the document that position was lost and had to be
 * found again by eye. This module recovers it: it highlights every match,
 * lets you step through them and scrolls the view to the first.
 *
 * What is typed is read as in the search box: `%` or `*` stand for any
 * letters, `?` or `_` for one, `O`, `OR` or `|` between words marks either,
 * and text in quotes is found as it is. A word left out (`-word`) has nothing
 * to show inside a document, so it is passed over. Without any of these, the
 * text is found as it is typed, spaces included.
 *
 * There are two distinct cases. In text and Word files the content is made of
 * document nodes and matches are marked by wrapping them. In a PDF the
 * content is painted on a canvas, so PDF.js is asked for the position of each
 * word and a box is drawn on top.
 */

/** Normalises for comparison: no diacritics, lowercase. */
function normalise(s) {
  return s
    // A line break in the source of a web page reads as a space on screen.
    .replace(/\s/g, ' ')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

const LETTER = '[\\p{L}\\p{N}]';
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A word with wildcards as a pattern of whole words: 'gar%a' is not inside 'garzas'. */
function wildcard(word) {
  const body = [...normalise(word)]
    .map((c) => (c === '%' || c === '*' ? `${LETTER}*` : c === '?' || c === '_' ? LETTER : /[\p{L}\p{N}]/u.test(c) ? escape(c) : ''))
    .join('');
  return `(?<!${LETTER})${body}(?!${LETTER})`;
}

/** Whether what was typed asks for more than finding it as it is. */
const hasOperators = (term) => /[%*?_|"]/.test(term) || /(^|\s)-\S/.test(term) || /\s(o|or)\s/i.test(term);

/**
 * Where the text fits what was typed: [start, end) pairs over the text as
 * normalised. Null if nothing was typed that can be found.
 */
export function matcher(term) {
  const typed = normalise(term ?? '').trim();
  if (!typed) return null;

  const parts = [];
  if (!hasOperators(term)) {
    parts.push(escape(typed));
  } else {
    let leftOut = false;
    for (const m of term.matchAll(/"([^"]*)"|\||[^\s"|]+/g)) {
      const isPhrase = m[1] !== undefined;
      const text = m[1] ?? m[0];
      if (!isPhrase && (['o', 'or', '|'].includes(text.toLowerCase()) || text === 'AND')) continue;
      if (!isPhrase && text.startsWith('-')) {
        // '-' alone leaves out the phrase that follows.
        leftOut = text === '-';
        continue;
      }
      if (leftOut) {
        leftOut = false;
        continue;
      }
      const flat = normalise(text).trim();
      if (!/[\p{L}\p{N}]/u.test(flat)) continue;
      parts.push(!isPhrase && /[%*?_]/.test(text) ? wildcard(text) : escape(flat));
    }
  }
  if (parts.length === 0) return null;

  const pattern = new RegExp(parts.join('|'), 'gu');
  return (flat) =>
    [...flat.matchAll(pattern)].filter((m) => m[0].length > 0).map((m) => [m.index, m.index + m[0].length]);
}

/* ---------- Text, Word and web pages: marking over the nodes ---------- */

/**
 * Wraps each occurrence of the term inside an element in <mark>.
 * Returns the marks created, in the order they appear.
 */
export function markInNodes(container, term) {
  clearMarks(container);
  if (!term) return [];

  const find = matcher(term);
  if (!find) return [];

  // Text nodes are collected first: modifying them while walking the tree
  // would invalidate the walk.
  const nodes = [];
  // The container may belong to a frame, which has a document of its own.
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeValue.trim() && isReadable(n.parentElement)) nodes.push(n);
  }

  const marks = [];
  for (const node of nodes) {
    const text = node.nodeValue;
    const found = find(normalise(text));
    if (found.length === 0) continue;

    const fragment = doc.createDocumentFragment();
    let cursor = 0;

    for (const [start, end] of found) {
      if (start > cursor) {
        fragment.appendChild(doc.createTextNode(text.slice(cursor, start)));
      }
      const mark = doc.createElement('mark');
      mark.dataset.find = '';
      // Sliced from the original text, not the normalised one, so the accents
      // and capitals stay exactly as they are in the document.
      mark.textContent = text.slice(start, end);
      fragment.appendChild(mark);
      marks.push(mark);
      cursor = end;
    }

    if (cursor < text.length) {
      fragment.appendChild(doc.createTextNode(text.slice(cursor)));
    }
    node.parentNode.replaceChild(fragment, node);
  }

  return marks;
}

/**
 * A saved page carries text that is never on screen: styles, scripts, hidden
 * menus. A match there could not be shown, and marking inside a style block
 * would break it.
 */
function isReadable(element) {
  if (element.closest('script, style, noscript, template, title, svg')) return false;
  return element.checkVisibility?.() ?? true;
}

/** Undoes the marking and rejoins the split text nodes. */
export function clearMarks(container) {
  // Only our own marks: a web page may have highlights of its own.
  for (const mark of container.querySelectorAll('mark[data-find]')) {
    mark.replaceWith(container.ownerDocument.createTextNode(mark.textContent));
  }
  container.normalize();
}

/* ---------- PDF: boxes over the canvas ---------- */

/**
 * Searches the text of a page and places a box over each occurrence.
 *
 * PDF.js delivers the text fragments with their position in the PDF
 * coordinate system; they have to be carried over to the one of the page. The
 * boxes are placed in proportion to the page, so that they stay in their
 * place whatever size it is shown at.
 */
export function markOnPage(content, viewport, sheet, term) {
  const find = matcher(term);
  if (!find) return [];

  const across = (n) => `${(n / viewport.width) * 100}%`;
  const down = (n) => `${(n / viewport.height) * 100}%`;
  const marks = [];

  for (const chunk of content.items) {
    if (!('str' in chunk) || !chunk.str) continue;
    const found = find(normalise(chunk.str));
    if (found.length === 0) continue;

    // The fragment matrix composed with the viewport one: it carries the PDF
    // coordinates over to those of the page. In it, m[4] and m[5] are the
    // corner of the fragment and hypot(m[2], m[3]) its line height.
    const m = compose(viewport.transform, chunk.transform);
    const left = m[4];
    const bottom = m[5];
    const height = Math.hypot(m[2], m[3]);
    const perCharacter = chunk.width / Math.max(1, chunk.str.length);

    for (const [pos, end] of found) {
      const mark = document.createElement('div');
      mark.className = 'pdf-mark';
      mark.style.left = across(left + pos * perCharacter);
      // The PDF vertical origin sits at the baseline; the one of the page at
      // the top, so the line height has to be subtracted.
      mark.style.top = down(bottom - height);
      mark.style.width = across((end - pos) * perCharacter);
      mark.style.height = down(height);
      sheet.appendChild(mark);
      marks.push(mark);
    }
  }

  return marks;
}

/** Multiplies two PDF transformation matrices. */
function compose(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

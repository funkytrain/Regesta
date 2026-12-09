/**
 * Dates typed by hand.
 *
 * The archive stores partial ISO-8601 ('1876', '1876-10', '1876-10-11'): it
 * sorts, it filters by year and it is unambiguous. People do not type it. This
 * module reads what they type and says what it could mean, so the field can
 * offer the normalised readings instead of silently keeping free text.
 *
 * Nothing here decides for the user. '11/10/1876' is the 11th of October in
 * most of the world and the 10th of November in the United States: both
 * readings are returned, the one the user's chosen order prefers first, and
 * the caller shows them so one can be picked.
 *
 * The format a date is *shown* in is a preference (`formatDate`); what is
 * *stored* is always ISO.
 */

/** Reading and display orders offered to the user. */
export const DATE_ORDERS = {
  DMY: { label: 'Day / Month / Year', example: '11/10/1876' },
  MDY: { label: 'Month / Day / Year', example: '10/11/1876' },
  YMD: { label: 'Year-Month-Day', example: '1876-10-11' },
};

/** Month names and abbreviations (English, Spanish, Catalan, Portuguese), without accents. */
const MONTH_WORDS = {
  1: ['january', 'jan', 'enero', 'ene', 'gener', 'gen', 'janeiro', 'janv'],
  2: ['february', 'feb', 'febrero', 'febrer', 'febr', 'fevereiro', 'fev'],
  3: ['march', 'mar', 'marzo', 'marc', 'marco'],
  4: ['april', 'apr', 'abril', 'abr'],
  5: ['may', 'mayo', 'maig', 'maio', 'mai'],
  6: ['june', 'jun', 'junio', 'juny', 'junho'],
  7: ['july', 'jul', 'julio', 'juliol', 'julho'],
  8: ['august', 'aug', 'agosto', 'agost', 'ago'],
  9: ['september', 'sep', 'sept', 'setiembre', 'septiembre', 'setembre', 'setembro', 'set'],
  10: ['october', 'oct', 'octubre', 'outubro', 'out'],
  11: ['november', 'nov', 'noviembre', 'novembre', 'novembro'],
  12: ['december', 'dec', 'diciembre', 'des', 'desembre', 'dezembro', 'dez'],
};

const MONTH_BY_WORD = new Map();
for (const [n, words] of Object.entries(MONTH_WORDS)) {
  for (const w of words) MONTH_BY_WORD.set(w, Number(n));
}

/** Words that only join the parts: '11 de octubre de 1876', 'October the 11th'. */
const FILLER = new Set(['de', 'del', 'd', 'of', 'the', 'en', 'a', 'el', 'dia', 'day']);

const pad = (n, width = 2) => String(n).padStart(width, '0');

function daysIn(month, year) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function validDay(d, m, y) {
  return Number.isInteger(d) && m >= 1 && m <= 12 && d >= 1 && d <= daysIn(m, y);
}

const iso = (y, m, d) =>
  `${pad(y, 4)}${m ? `-${pad(m)}${d ? `-${pad(d)}` : ''}` : ''}`;

/** True if the text is already a partial ISO-8601 date with real values. */
export function isIsoDate(text) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(String(text ?? '').trim());
  if (!m) return false;
  const year = Number(m[1]);
  if (year < 1) return false;
  if (m[2] === undefined) return true;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return false;
  if (m[3] === undefined) return true;
  return validDay(Number(m[3]), month, year);
}

/**
 * Reads a typed date.
 *
 * Returns:
 *   empty       - nothing typed
 *   isIso       - it is already stored-form ISO: nothing to offer
 *   recognised  - at least one valid reading exists
 *   ambiguous   - more than one valid reading exists
 *   candidates  - the readings, [{ iso, precision }], preferred one first
 *
 * `order` ('DMY' | 'MDY' | 'YMD') only breaks ties between readings: it never
 * makes an invalid date valid.
 */
export function parseDate(text, order = 'DMY') {
  const raw = String(text ?? '').trim();
  if (!raw) return { empty: true, isIso: false, recognised: false, ambiguous: false, candidates: [] };

  if (isIsoDate(raw)) {
    const p = raw.length === 4 ? 'year' : raw.length === 7 ? 'month' : 'day';
    return { empty: false, isIso: true, recognised: true, ambiguous: false, candidates: [{ iso: raw, precision: p }] };
  }

  const plain = raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    // 11th, 1st, 2nd, 3rd: the suffix says nothing the number does not
    .replace(/(\d)(st|nd|rd|th|o|a|er)\b/g, '$1');

  const tokens = (plain.match(/\d+|[a-z]+/g) ?? []).filter((t) => !FILLER.has(t));

  const numbers = [];
  const kinds = []; // 'n' number, 'm' month word
  for (const t of tokens) {
    if (/^\d+$/.test(t)) {
      numbers.push(Number(t));
      kinds.push('n');
    } else if (MONTH_BY_WORD.has(t)) {
      numbers.push(MONTH_BY_WORD.get(t));
      kinds.push('m');
    } else {
      return none();
    }
  }

  const found = new Map();
  const add = (y, m, d) => {
    if (y < 1 || y > 9999) return;
    if (m !== null && (m < 1 || m > 12)) return;
    if (d !== null && !validDay(d, m, y)) return;
    const value = iso(y, m ?? 0, d ?? 0);
    if (!found.has(value)) {
      found.set(value, { iso: value, precision: d ? 'day' : m ? 'month' : 'year' });
    }
  };

  const shape = kinds.join('');
  const [a, b, c] = numbers;
  const four = (n) => n >= 1000 && n <= 9999;

  if (shape === 'n') {
    if (four(a)) add(a, null, null);
  } else if (shape === 'nn') {
    // '10/1876' or '1876/10'
    if (four(b) && a >= 1 && a <= 12) add(b, a, null);
    else if (four(a) && b >= 1 && b <= 12) add(a, b, null);
  } else if (shape === 'nnn') {
    if (four(a) && !four(b) && !four(c)) {
      add(a, b, c); // 1876-10-11 written with other separators
    } else if (four(c) && !four(a) && !four(b)) {
      if (order === 'MDY') {
        add(c, a, b);
        add(c, b, a);
      } else {
        add(c, b, a);
        add(c, a, b);
      }
    }
  } else if (shape === 'nmn') {
    if (four(c) && !four(a)) add(c, b, a); // 11 October 1876
    else if (four(a) && !four(c)) add(a, b, c); // 1876 October 11
  } else if (shape === 'mnn') {
    if (four(c) && !four(b)) add(c, a, b); // October 11, 1876
  } else if (shape === 'mn') {
    if (four(b)) add(b, a, null); // October 1876
  } else if (shape === 'nm') {
    if (four(a)) add(a, b, null); // 1876 October
  }

  const candidates = [...found.values()];
  return {
    empty: false,
    isIso: false,
    recognised: candidates.length > 0,
    ambiguous: candidates.length > 1,
    candidates,
  };
}

function none() {
  return { empty: false, isIso: false, recognised: false, ambiguous: false, candidates: [] };
}

/**
 * A stored ISO date, written the way the user chose to read dates. Anything
 * that is not ISO is returned as it is: nothing typed is ever hidden.
 */
export function formatDate(value, order = 'DMY') {
  const text = String(value ?? '').trim();
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(text);
  if (!m || !isIsoDate(text)) return text;
  const [, y, mo, d] = m;
  if (order === 'YMD') return text;
  if (!mo) return y;
  if (!d) return `${mo}/${y}`;
  return order === 'MDY' ? `${mo}/${d}/${y}` : `${d}/${mo}/${y}`;
}

/** The reading order the user's browser or system language suggests. */
export function guessOrder(locale) {
  try {
    const parts = new Intl.DateTimeFormat(locale || undefined).formatToParts(new Date(2001, 10, 22));
    const names = parts.filter((p) => ['day', 'month', 'year'].includes(p.type)).map((p) => p.type);
    const key = names.map((n) => n[0].toUpperCase()).join('');
    return key in DATE_ORDERS ? key : 'DMY';
  } catch {
    return 'DMY';
  }
}

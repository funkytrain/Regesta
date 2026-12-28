/** What is on screen, and what every screen needs. */

import { locale, tr } from './i18n.js';

export const main = document.getElementById('main');
export const viewer = document.getElementById('viewer');

export function readPreference(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : Number(v);
  } catch {
    // In a private window storage can fail; that is no reason for the
    // application to stop working.
    return fallback;
  }
}

export function writePreference(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* with no storage, the preference only lasts this session */
  }
}

export const state = {
  section: 'home',
  query: '',
  page: 1,
  perPage: readPreference('regesta.perPage', 60),
  results: [],
  indiceAbierto: -1,
  /** Which of its two lists People and Places are showing. */
  peopleView: 'queue',
  placesView: 'places',
  /** What the map is drawn around, as 'person:I0001'; null shows where to look. */
  mapAt: null,
  zoom: 1,
  // Offset of the image within the canvas, in screen pixels.
  desplazado: { x: 0, y: 0 },
};

export const RECORD_TYPES = {
  birth: tr('Birth'),
  baptism: tr('Baptism'),
  marriage: tr('Marriage'),
  burial: tr('Burial'),
  marriage_licence: tr('Marriage licence'),
  confirmation: tr('Confirmation'),
  nuptial_blessing: tr('Nuptial blessing'),
  index: tr('Index'),
  record: tr('Record'),
  census: tr('Census or roll'),
  notarial: tr('Notarial record'),
  lawsuit: tr('Lawsuit'),
  other: tr('Other'),
  photograph: tr('Photograph'),
  book: tr('Book'),
  article: tr('Article or magazine'),
  press_clipping: tr('Press clipping'),
  research: tr('Research paper'),
  letter: tr('Letter'),
  other_document: tr('Other document'),
  unknown: tr('Unclassified'),
};

/**
 * What a document can be when it is not a record. Choosing one settles the
 * review as «not a record». The server keeps the same list.
 */
export const NON_RECORD_TYPES = [
  'photograph', 'book', 'article', 'press_clipping', 'research', 'letter', 'other_document',
];

export const WARNINGS = {
  no_year: tr('no year'),
  year_out_of_range: tr('impossible year'),
  unrecognised_type: tr('record type not recognised'),
  no_name: tr('no name'),
  typo_in_type: tr('typo in the record type'),
  flagged_by_user: tr('flagged by you'),
};

/**
 * Whether a key press is meant for something else than a one-key shortcut: a
 * browser command (Ctrl+C), a field, or a button that Enter is about to press.
 */
export function keyIsTaken(e) {
  if (e.ctrlKey || e.altKey || e.metaKey) return true;
  if (e.target.matches?.('input, textarea, select')) return true;
  return e.key === 'Enter' && Boolean(e.target.closest?.('button, a, summary, [role="button"]'));
}

/**
 * A year read from the file name is only presented as a date if it can be
 * one. Archives hold page numbers and bundle reference codes that the reader
 * picks up as years; showing those under "Year" would pass them off as good
 * data.
 */
export function isDoubtfulYear(year) {
  return year !== null && year !== undefined && (year < 1400 || year > new Date().getFullYear());
}

export function readableYear(year) {
  if (year === null || year === undefined) return '—';
  if (isDoubtfulYear(year)) {
    return `<span class="doubtful-value">${year}</span> <span class="tag">${tr('not a date')}</span>`;
  }
  return String(year);
}

export function fileSize(bytes) {
  if (!bytes) return '';
  const u = ['B', 'kB', 'MB', 'GB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString(locale, { maximumFractionDigits: i === 0 ? 0 : 1 })} ${u[i]}`;
}

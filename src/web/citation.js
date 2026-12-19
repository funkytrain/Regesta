/**
 * The citation of a document: where it is, ready to paste into a report or
 * into Gramps.
 *
 * Nothing here is invented. Every part comes from the record and, when the
 * record does not have it, the part is left out and reported in `missing`, so
 * that a citation never reads as complete when it is not.
 *
 * It has its own words in Spanish and English instead of using the
 * dictionary of the interface: the language of a citation is that of the
 * report it goes into, and a test has to be able to ask for either.
 */

const WORDS = {
  en: {
    reference: 'ref.',
    folio: 'fol.',
    accessed: 'Accessed',
    of: 'of',
    and: 'and',
    source: 'Source',
    page: 'Volume/Page',
    date: 'Date',
    months: [
      'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
      'September', 'October', 'November', 'December',
    ],
    types: {
      birth: 'Birth', baptism: 'Baptism', marriage: 'Marriage', burial: 'Burial',
      marriage_licence: 'Marriage licence', confirmation: 'Confirmation',
      nuptial_blessing: 'Nuptial blessing', index: 'Index', record: 'Record',
      census: 'Census', notarial: 'Notarial record', lawsuit: 'Lawsuit',
    },
  },
  es: {
    reference: 'sig.',
    folio: 'f.',
    accessed: 'Consultado el',
    of: 'de',
    and: 'y',
    source: 'Fuente',
    page: 'Volumen/Página',
    date: 'Fecha',
    months: [
      'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
      'septiembre', 'octubre', 'noviembre', 'diciembre',
    ],
    types: {
      birth: 'Nacimiento', baptism: 'Bautismo', marriage: 'Matrimonio', burial: 'Entierro',
      marriage_licence: 'Licencia matrimonial', confirmation: 'Confirmación',
      nuptial_blessing: 'Velación', index: 'Índice', record: 'Partida',
      census: 'Padrón', notarial: 'Protocolo notarial', lawsuit: 'Pleito',
    },
  },
};

/** Words that stay in lower case inside a name. */
const PARTICLES = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'i', 'da', 'do', 'dos', 'van', 'von']);

/**
 * File names are written in capitals; a citation in capitals shouts. Only a
 * name that is entirely in capitals is changed: one typed by hand is left
 * exactly as it was typed.
 */
export function readableName(name) {
  const text = String(name ?? '').trim();
  if (!text || text !== text.toUpperCase() || text === text.toLowerCase()) return text;
  return text
    .toLowerCase()
    .split(/(\s+)/)
    .map((part, i) =>
      i > 0 && PARTICLES.has(part)
        ? part
        : part.replace(/(^|[-'’])(\p{L})/gu, (m, before, letter) => before + letter.toUpperCase()),
    )
    .join('');
}

/** '1802-05-14' → '14 May 1802' / '14 de mayo de 1802'. Anything else is left as is. */
export function citationDate(value, lang = 'en') {
  const text = String(value ?? '').trim();
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(text);
  if (!m) return text;
  const w = WORDS[lang] ?? WORDS.en;
  const [, year, month, day] = m;
  if (!month) return year;
  const name = w.months[Number(month) - 1];
  if (!name) return text;
  if (lang === 'es') return `${day ? `${Number(day)} de ` : ''}${name} de ${year}`;
  return `${day ? `${Number(day)} ` : ''}${name} ${year}`;
}

/** The folio as it was written, with the abbreviation only when it is a bare number. */
function folioText(folio, w) {
  const text = String(folio ?? '').trim();
  if (!text) return '';
  return /^(f|fol|folio|fols|ff|p|pp|pág|pag|page|pages)\b\.?/i.test(text) ? text : `${w.folio} ${text}`;
}

const clean = (v) => String(v ?? '').trim();

/**
 * @param d     the record of the document, as /api/document/:id gives it
 * @param lang  'es' | 'en'
 * @param today the date of the consultation when the provenance has none
 * @param options.consulted 'provenance' (the default): the day it was consulted at the
 *        archive when the provenance says it; 'today': always today's date
 * @returns {{
 *   source: string, page: string, date: string, note: string,
 *   gramps: string, text: string, accessed: string, missing: string[]
 * }}
 */
export function buildCitation(d, lang = 'en', today = new Date(), options = {}) {
  const w = WORDS[lang] ?? WORDS.en;
  const v = d.description ?? {};

  const archive = clean(v.provenance_archive);
  const hierarchy = (d.path_to_root ?? []).map((c) => clean(c.title)).filter(Boolean);
  const reference = clean(v.reference_code) || clean(v.provenance_reference);
  const folio = folioText(v.folio, w);
  const url = clean(v.provenance_url);

  // What the record is: its own title, else the type and the people.
  const people = [d.person, d.person_2].map(readableName).filter(Boolean);
  const type = w.types[d.record_type] ?? '';
  const title =
    clean(v.title) ||
    [type, people.length ? `${w.of} ${people.join(` ${w.and} `)}` : ''].filter(Boolean).join(' ') ||
    clean(d.name);

  const recordDate = clean(v.date) || (d.year ? String(d.year) : '');
  const endDate = clean(v.end_date);
  const shownDate = [citationDate(recordDate, lang), citationDate(endDate, lang)]
    .filter(Boolean)
    .join('–');
  const place = clean(v.place);

  // The consultation: the day it was made at the archive when it is known;
  // otherwise today, which is when it is being looked at in the catalogue.
  const consulted = options.consulted === 'today' ? '' : clean(v.provenance_consulted_on);
  const accessed = citationDate(consulted || today.toISOString().slice(0, 10), lang);

  const refText = reference ? `${w.reference} ${reference}` : '';
  const source = [archive, ...hierarchy].filter(Boolean).join(', ') || clean(v.provenance_name);
  const page = [refText, folio].filter(Boolean).join(', ');

  // Free text, in the order of a footnote: where, what, when.
  const where = [source, refText, folio].filter(Boolean).join(', ');
  const what = [`«${title}»`, shownDate, place].filter(Boolean).join(', ');
  let text = [[where, what].filter(Boolean).join(': '), url, `${w.accessed} ${accessed}`]
    .filter(Boolean)
    .join('. ');
  if (!text.endsWith('.')) text += '.';

  // Gramps keeps a source and, apart, where in it: one citation of that source.
  // A span of years is not a date Gramps can take, so it goes only in the note.
  const date = recordDate && !endDate ? recordDate : '';
  let note = [title, shownDate && !date ? shownDate : '', url, `${w.accessed} ${accessed}`]
    .filter(Boolean)
    .join('. ');
  if (!note.endsWith('.')) note += '.';
  const gramps = [
    [w.source, source],
    [w.page, page],
    [w.date, date],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .concat(note)
    .join('\n');

  const missing = [];
  if (!archive) missing.push('archive');
  if (!reference) missing.push('reference');
  if (!folio) missing.push('folio');
  if (!recordDate) missing.push('date');

  return { source, page, date, note, gramps, text, accessed, missing };
}

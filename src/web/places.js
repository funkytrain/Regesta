/**
 * Places and provenances: putting in order the names that pile up while
 * describing. The same list for both: correct one, merge several, delete.
 */

import { fetchJson, sendJson } from './common.js';
import { plural, tr } from './i18n.js';
import { showList } from './manage-list.js';
import { showPlaceLinks } from './place-links.js';

const ACQUISITIONS = {
  own_photo: tr('Photographed by me'),
  download: tr('Downloaded'),
  donation: tr('Donated'),
  official_copy: tr('Official copy'),
  purchase: tr('Bought'),
  unknown: tr('Not known'),
};

/** The two lists. Each turns what the server sends into items of one shape. */
const LISTS = {
  places: {
    tab: tr('Places'),
    count: (n) => plural(n, '{0} place', '{0} places'),
    empty: tr('No places yet. They come from the Place field of the records.'),
    load: async () =>
      (await fetchJson('/api/places/list')).map((p) => ({
        ...p,
        key: p.name,
        detail: [p.type, p.municipality, p.province, p.country].filter(Boolean).join(' · '),
        also: p.spellings,
        link: `#/search?place=${encodeURIComponent(p.name)}`,
      })),
    fields: [
      ['name', tr('Name')],
      ['type', tr('Type'), { hint: tr('Parish, town, province…') }],
      ['municipality', tr('Municipality')],
      ['province', tr('Province')],
      ['country', tr('Country')],
      ['notes', tr('Notes'), { long: true }],
    ],
    save: async (item, { name, ...details }) => {
      try {
        await sendJson('PUT', '/api/places/list', { name: item.name, new_name: name, ...details });
      } catch (e) {
        if (!e.told?.exists) throw e;
        if (!confirm(`${e.message}\n\n${tr('Merge "{0}" into it? This cannot be undone.', item.name)}`)) throw e;
        await sendJson('POST', '/api/places/join', { from: [item.name], into: name });
      }
    },
    merge: (from, into) =>
      sendJson('POST', '/api/places/join', { from: from.map((p) => p.name), into: into.name }),
    mergeNotice: (from, into) =>
      plural(
        from.reduce((n, p) => n + p.uses, 0),
        '{1} will become "{2}" in {0} record. This cannot be undone.',
        '{1} will become "{2}" in {0} records. This cannot be undone.',
        from.map((p) => `"${p.name}"`).join(', '),
        into.name,
      ),
    remove: (items) => sendJson('POST', '/api/places/delete', { names: items.map((p) => p.name) }),
    removable: (p) => p.uses === 0,
    removeNotice: (items) =>
      items.length === 1
        ? tr('Delete the place "{0}"? Nothing mentions it.', items[0].name)
        : tr('Delete {0} places that nothing mentions?', items.length),
  },

  provenances: {
    tab: tr('Provenances'),
    count: (n) => plural(n, '{0} provenance', '{0} provenances'),
    empty: tr('No provenances yet: the archive, visit or donation your documents came from.'),
    load: async () =>
      (await fetchJson('/api/provenances')).map((p) => ({
        ...p,
        key: String(p.id),
        detail: [p.source_archive, p.original_reference, p.consulted_on, ACQUISITIONS[p.acquisition]]
          .filter(Boolean).join(' · '),
        also: [],
      })),
    fields: [
      ['name', tr('Name'), { hint: tr('Diocesan Archive, visit July 2024') }],
      ['source_archive', tr('Archive')],
      ['original_reference', tr('Its reference there')],
      ['consulted_on', tr('Consulted on'), { hint: '2024-07' }],
      ['acquisition', tr('How it was acquired'), { options: ACQUISITIONS }],
      ['url', tr('Web address')],
      ['notes', tr('Notes'), { long: true }],
    ],
    create: (values) => sendJson('POST', '/api/provenances', values),
    save: (item, values) => sendJson('PUT', `/api/provenance/${item.id}`, values),
    merge: (from, into) =>
      sendJson('POST', '/api/provenances/merge', { from: from.map((p) => p.id), into: into.id }),
    mergeNotice: (from, into) =>
      plural(
        from.reduce((n, p) => n + p.documents, 0),
        '{1} will become "{2}" in {0} document. This cannot be undone.',
        '{1} will become "{2}" in {0} documents. This cannot be undone.',
        from.map((p) => `"${p.name}"`).join(', '),
        into.name,
      ),
    remove: async (items) => {
      for (const p of items) await fetchJson(`/api/provenance/${p.id}`, { method: 'DELETE' });
    },
    removable: () => true,
    removeNotice: ([p]) =>
      tr('Delete the provenance "{0}"?', p.name) +
      (p.documents
        ? `\n\n${plural(p.documents, '{0} document will be left without one.', '{0} documents will be left without one.')}`
        : ''),
  },
};

/** The tabs: the two lists, and the documents waiting for a place. */
const TABS = { places: LISTS.places.tab, provenances: LISTS.provenances.tab, detect: tr('To link') };

const tabs = (view) => `
  <nav class="people-switch">
    ${Object.entries(TABS).map(([name, tab]) =>
      `<button data-places-view="${name}" ${name === view ? 'class="active" aria-current="page"' : ''}>${tab}</button>`,
    ).join('')}
  </nav>`;

/** Puts the list on the screen. `changed` is called when something in it does. */
export async function showPlaces(main, view, changed) {
  if (view !== 'detect') return showList(main, LISTS[view], tabs(view), changed);
  main.innerHTML = `<div class="manage" tabindex="-1"><p class="loading">${tr('Loading…')}</p></div>`;
  return showPlaceLinks(main.firstElementChild, tabs(view), changed);
}

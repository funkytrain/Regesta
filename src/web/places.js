/**
 * Places and provenances: putting in order the names that pile up while
 * describing. The same list for both: correct one, merge several, delete.
 */

import { counted, esc, fetchJson, formatNumber, sendJson } from './common.js';

const ACQUISITIONS = {
  own_photo: 'Photographed by me',
  download: 'Downloaded',
  donation: 'Donated',
  official_copy: 'Official copy',
  purchase: 'Bought',
  unknown: 'Not known',
};

/** The two lists. Each turns what the server sends into items of one shape. */
const LISTS = {
  places: {
    tab: 'Places',
    count: (n) => counted(n, 'place'),
    empty: 'No places yet. They come from the Place field of the records.',
    load: async () =>
      (await fetchJson('/api/places/list')).map((p) => ({
        ...p,
        key: p.name,
        detail: [p.type, p.municipality, p.province, p.country].filter(Boolean).join(' · '),
        also: p.spellings,
        link: `#/search?place=${encodeURIComponent(p.name)}`,
      })),
    fields: [
      ['name', 'Name'],
      ['type', 'Type', { hint: 'Parish, town, province…' }],
      ['municipality', 'Municipality'],
      ['province', 'Province'],
      ['country', 'Country'],
      ['notes', 'Notes', { long: true }],
    ],
    save: async (item, { name, ...details }) => {
      try {
        await sendJson('PUT', '/api/places/list', { name: item.name, new_name: name, ...details });
      } catch (e) {
        if (!e.told?.exists) throw e;
        if (!confirm(`${e.message}\n\nMerge "${item.name}" into it? This cannot be undone.`)) throw e;
        await sendJson('POST', '/api/places/join', { from: [item.name], into: name });
      }
    },
    merge: (from, into) =>
      sendJson('POST', '/api/places/join', { from: from.map((p) => p.name), into: into.name }),
    mergeNotice: (from, into) =>
      `${from.map((p) => `"${p.name}"`).join(', ')} will become "${into.name}" in ` +
      `${counted(from.reduce((n, p) => n + p.uses, 0), 'record')}.`,
    remove: (items) => sendJson('POST', '/api/places/delete', { names: items.map((p) => p.name) }),
    removable: (p) => p.uses === 0,
    removeNotice: (items) =>
      items.length === 1
        ? `Delete the place "${items[0].name}"? Nothing mentions it.`
        : `Delete ${items.length} places that nothing mentions?`,
  },

  provenances: {
    tab: 'Provenances',
    count: (n) => counted(n, 'provenance'),
    empty: 'No provenances yet: the archive, visit or donation your documents came from.',
    load: async () =>
      (await fetchJson('/api/provenances')).map((p) => ({
        ...p,
        key: String(p.id),
        detail: [p.source_archive, p.original_reference, p.consulted_on, ACQUISITIONS[p.acquisition]]
          .filter(Boolean).join(' · '),
        also: [],
      })),
    fields: [
      ['name', 'Name', { hint: 'Diocesan Archive, visit July 2024' }],
      ['source_archive', 'Archive'],
      ['original_reference', 'Its reference there'],
      ['consulted_on', 'Consulted on', { hint: '2024-07' }],
      ['acquisition', 'How it was acquired', { options: ACQUISITIONS }],
      ['url', 'Web address'],
      ['notes', 'Notes', { long: true }],
    ],
    create: (values) => sendJson('POST', '/api/provenances', values),
    save: (item, values) => sendJson('PUT', `/api/provenance/${item.id}`, values),
    merge: (from, into) =>
      sendJson('POST', '/api/provenances/merge', { from: from.map((p) => p.id), into: into.id }),
    mergeNotice: (from, into) =>
      `${from.map((p) => `"${p.name}"`).join(', ')} will become "${into.name}" in ` +
      `${counted(from.reduce((n, p) => n + p.documents, 0), 'document')}.`,
    remove: async (items) => {
      for (const p of items) await fetchJson(`/api/provenance/${p.id}`, { method: 'DELETE' });
    },
    removable: () => true,
    removeNotice: ([p]) =>
      `Delete the provenance "${p.name}"?` +
      (p.documents ? `\n\n${counted(p.documents, 'document')} will be left without one.` : ''),
  },
};

/** Puts the list on the screen. `changed` is called when something in it does. */
export async function showPlaces(main, view, changed) {
  const list = LISTS[view];
  main.innerHTML = '<div class="manage" tabindex="-1"><p class="loading">Loading…</p></div>';
  const root = main.firstElementChild;

  let items = [];
  /** Ticked, by key. */
  const chosen = new Set();
  /** Key of the one being edited; '' for a new one. */
  let editing = null;
  let wanted = '';

  const load = async () => {
    items = await list.load();
    for (const key of chosen) if (!items.some((p) => p.key === key)) chosen.delete(key);
  };

  const form = (item) => `
    <form class="mg-form">
      ${list.fields.map(([name, label, { hint, long, options } = {}]) => {
        const value = esc(item?.[name]);
        const common = `name="${name}" ${hint ? `placeholder="${esc(hint)}"` : ''} autocomplete="off"`;
        return `
          <label class="field ${long ? 'mg-long' : ''}"><span>${label}</span>${
            long
              ? `<textarea ${common} rows="2">${value}</textarea>`
              : options
                ? `<select ${common}><option value=""></option>${Object.entries(options)
                    .map(([v, text]) => `<option value="${v}" ${item?.[name] === v ? 'selected' : ''}>${text}</option>`)
                    .join('')}</select>`
                : `<input ${common} value="${value}" ${name === 'name' ? 'required' : ''}>`
          }</label>`;
      }).join('')}
      <div class="mg-long mg-buttons">
        <button type="submit">Save</button>
        <button type="button" data-mg="cancel">Cancel</button>
        <p class="form-status" role="status"></p>
      </div>
    </form>`;

  const row = (p) => `
    <li class="mg-row" data-key="${esc(p.key)}">
      <input type="checkbox" data-mg="choose" aria-label="Select ${esc(p.name)}" ${chosen.has(p.key) ? 'checked' : ''}>
      <div class="mg-name">
        <strong>${esc(p.name)}</strong>
        ${p.detail ? `<span>${esc(p.detail)}</span>` : ''}
        ${p.also.length ? `<span>also written ${p.also.map((s) => `«${esc(s)}»`).join(', ')}</span>` : ''}
        ${/^https?:/.test(p.url ?? '') ? `<a href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(p.url)}</a>` : ''}
      </div>
      ${
        p.link && p.documents
          ? `<a class="mg-count" href="${esc(p.link)}">${counted(p.documents, 'document')}</a>`
          : `<span class="mg-count">${p.uses && !p.documents ? 'only missing files' : counted(p.documents, 'document')}</span>`
      }
      <span class="mg-actions">
        <button type="button" data-mg="edit" aria-label="Edit ${esc(p.name)}">Edit</button>
        ${list.removable(p) ? `<button type="button" data-mg="delete" aria-label="Delete ${esc(p.name)}">Delete</button>` : ''}
      </span>
      ${editing === p.key ? form(p) : ''}
    </li>`;

  /** Names that sound the same: clerks spelled by ear. */
  const alike = () => {
    const groups = new Map();
    for (const p of items) {
      if (p.sound) groups.set(p.sound, [...(groups.get(p.sound) ?? []), p]);
    }
    return [...groups.values()].filter((g) => g.length > 1);
  };

  const bar = () => {
    const picked = items.filter((p) => chosen.has(p.key));
    if (picked.length < 2) {
      return `<p>${picked.length ? 'Tick another to merge them.' : 'Tick two or more to merge them into one.'}</p>`;
    }
    const most = picked.reduce((a, b) => (b.documents > a.documents ? b : a));
    return `
      <label>Merge the ${formatNumber(picked.length)} ticked into
        <select id="mg-into">${picked
          .map((p) => `<option value="${esc(p.key)}" ${p === most ? 'selected' : ''}>${esc(p.name)}</option>`)
          .join('')}</select></label>
      <button type="button" data-mg="merge">Merge</button>
      <button type="button" data-mg="none">Untick all</button>`;
  };

  const filter = () => {
    for (const li of root.querySelectorAll('.mg-row')) {
      const name = li.querySelector('.mg-name')?.textContent.toLowerCase() ?? '';
      li.hidden = !li.querySelector('form') && !name.includes(wanted);
    }
  };

  const paintBar = () => {
    root.querySelector('.mg-merge').innerHTML = bar();
  };

  const paint = () => {
    const unused = items.filter((p) => p.uses === 0);
    const groups = alike();
    root.innerHTML = `
      <nav class="people-switch">
        ${Object.entries(LISTS).map(([name, l]) =>
          `<button data-places-view="${name}" ${name === view ? 'class="active" aria-current="page"' : ''}>${l.tab}</button>`,
        ).join('')}
      </nav>
      <div class="mg-head">
        <p class="search-summary"><strong>${list.count(items.length)}</strong></p>
        ${items.length ? `<input class="mg-filter" placeholder="Filter by name…" autocomplete="off" aria-label="Filter by name" value="${esc(wanted)}">` : ''}
        ${list.create ? '<button type="button" data-mg="new">New…</button>' : ''}
        ${unused.length ? `<button type="button" data-mg="unused">Delete the ${counted(unused.length, 'unused one')}</button>` : ''}
      </div>
      ${groups.length ? `
        <details class="mg-alike">
          <summary>${counted(groups.length, 'name')} that may be written in more than one way</summary>
          <ul>${groups.map((g) => `<li>
            <button type="button" data-mg="alike" data-keys="${esc(JSON.stringify(g.map((p) => p.key)))}">${g
              .map((p) => `${esc(p.name)} (${formatNumber(p.documents)})`).join(' / ')}</button></li>`).join('')}</ul>
        </details>` : ''}
      ${editing === '' ? `<div class="mg-row" data-key="">${form(null)}</div>` : ''}
      <div class="mg-bar">
        <div class="mg-merge">${items.length > 1 ? bar() : ''}</div>
        <p class="form-status mg-status" role="status"></p>
      </div>
      ${items.length ? `<ul class="mg-list">${items.map(row).join('')}</ul>` : `<p>${list.empty}</p>`}`;
    filter();
  };

  const focusOn = (key, what) =>
    [...root.querySelectorAll('.mg-row')].find((li) => li.dataset.key === key)?.querySelector(what)?.focus();

  /** Does something to the list, shows how it is left and stays on an item. */
  const act = async (what, said, stayOn = () => false) => {
    try {
      await what();
      await load();
      if (!root.isConnected) return;
      editing = null;
      paint();
      changed();
      const item = items.find(stayOn);
      if (item) focusOn(item.key, '[data-mg="edit"]');
      else root.focus({ preventScroll: true });
      const status = root.querySelector('.mg-status');
      status.textContent = said;
      status.classList.add('ok');
    } catch (e) {
      const status = root.querySelector('.mg-form .form-status') ?? root.querySelector('.mg-status');
      status.textContent = e.message;
      status.classList.add('error');
    }
  };

  const openForm = (key) => {
    const before = editing;
    editing = key;
    paint();
    if (key !== null) focusOn(key, 'form input');
    else if (before) focusOn(before, '[data-mg="edit"]');
    else root.querySelector('[data-mg="new"]')?.focus();
  };

  root.addEventListener('click', (e) => {
    const button = e.target.closest('[data-mg]');
    if (!button) return;
    const key = button.closest('.mg-row')?.dataset.key;
    const item = items.find((p) => p.key === key);

    switch (button.dataset.mg) {
      case 'new': openForm(''); break;
      case 'edit': openForm(editing === key ? null : key); break;
      case 'cancel': openForm(null); break;
      case 'none':
        chosen.clear();
        paint();
        break;
      case 'alike':
        chosen.clear();
        editing = null;
        for (const k of JSON.parse(button.dataset.keys)) chosen.add(k);
        wanted = '';
        paint();
        root.querySelector('.mg-bar').scrollIntoView({ block: 'nearest' });
        root.querySelector('#mg-into').focus();
        break;
      case 'delete':
        if (confirm(list.removeNotice([item]))) void act(() => list.remove([item]), 'Deleted');
        break;
      case 'unused': {
        const unused = items.filter((p) => p.uses === 0);
        if (confirm(list.removeNotice(unused))) void act(() => list.remove(unused), 'Deleted');
        break;
      }
      case 'merge': {
        const into = items.find((p) => p.key === root.querySelector('#mg-into').value);
        const from = items.filter((p) => chosen.has(p.key) && p !== into);
        if (!confirm(`${list.mergeNotice(from, into)} This cannot be undone.`)) break;
        chosen.clear();
        void act(() => list.merge(from, into), `Merged into "${into.name}"`);
        break;
      }
      default:
    }
  });

  root.addEventListener('change', (e) => {
    if (e.target.dataset.mg !== 'choose') return;
    const { key } = e.target.closest('.mg-row').dataset;
    if (e.target.checked) chosen.add(key);
    else chosen.delete(key);
    paintBar();
  });

  root.addEventListener('input', (e) => {
    if (!e.target.matches('.mg-filter')) return;
    wanted = e.target.value.trim().toLowerCase();
    filter();
  });

  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.target));
    const { key } = e.target.closest('.mg-row').dataset;
    const item = items.find((p) => p.key === key);
    const { id } = item ?? {};
    void act(() => (item ? list.save(item, values) : list.create(values)), 'Saved',
      (p) => (id ? p.id === id : p.name === values.name));
  });

  await load();
  if (root.isConnected) paint();
}

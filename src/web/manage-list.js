/** A list to put in order: correct one, merge several, delete. */

import { esc, fold } from './common.js';
import { formatNumber, plural, tr } from './i18n.js';

const documentCount = (n) => plural(n, '{0} document', '{0} documents');

/**
 * Puts a list on the screen, under its `tabs`. `changed` is called when
 * something in it does.
 *
 * Besides what every list says, one may leave out what cannot be edited
 * (`editable`), which of the ticked ones may be the one that stays (`targets`,
 * with `noTarget` for when none may) and look elsewhere for what an item
 * really is (`search`).
 */
export async function showList(main, list, tabs, changed) {
  main.innerHTML = `<div class="manage" tabindex="-1"><p class="loading">${tr('Loading…')}</p></div>`;
  const root = main.firstElementChild;

  let items = [];
  /** Ticked, by key. */
  const chosen = new Set();
  /** Key of the one being edited; '' for a new one. */
  let editing = null;
  let wanted = '';
  /** What the last search elsewhere found, by key. */
  let found = new Map();

  const label = (p) => list.label?.(p) ?? p.name;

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
      ${item && list.search ? `
        <div class="mg-long mg-search">
          <label class="field"><span>${list.search.label}</span>
            <input type="search" placeholder="${esc(list.search.hint)}" autocomplete="off"></label>
          <div class="mg-found gramps-results"></div>
        </div>` : ''}
      <div class="mg-long mg-buttons">
        <button type="submit">${tr('Save')}</button>
        <button type="button" data-mg="cancel">${tr('Cancel')}</button>
        <p class="form-status" role="status"></p>
      </div>
    </form>`;

  const row = (p) => `
    <li class="mg-row" data-key="${esc(p.key)}">
      <input type="checkbox" data-mg="choose" aria-label="${tr('Select {0}', esc(p.name))}" ${chosen.has(p.key) ? 'checked' : ''}>
      <div class="mg-name">
        <strong>${esc(p.name)}</strong>
        ${p.detail ? `<span>${esc(p.detail)}</span>` : ''}
        ${p.also.length ? `<span>${tr('also written {0}', p.also.map((s) => `«${esc(s)}»`).join(', '))}</span>` : ''}
        ${/^https?:/.test(p.url ?? '') ? `<a href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(p.url)}</a>` : ''}
      </div>
      ${
        p.link && p.documents
          ? `<a class="mg-count" href="${esc(p.link)}">${documentCount(p.documents)}</a>`
          : `<span class="mg-count">${p.uses && !p.documents ? tr('only missing files') : documentCount(p.documents)}</span>`
      }
      <span class="mg-actions">
        ${list.editable?.(p) ?? true ? `<button type="button" data-mg="edit" aria-label="${tr('Edit {0}', esc(p.name))}">${tr('Edit')}</button>` : ''}
        ${list.removable(p) ? `<button type="button" data-mg="delete" aria-label="${tr('Delete {0}', esc(p.name))}">${tr('Delete')}</button>` : ''}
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
      return `<p>${picked.length ? tr('Tick another to merge them.') : tr('Tick two or more to merge them into one.')}</p>`;
    }
    const targets = list.targets?.(picked) ?? picked;
    if (!targets.length) {
      return `<p>${list.noTarget}</p><button type="button" data-mg="none">${tr('Untick all')}</button>`;
    }
    const most = targets.reduce((a, b) => (b.documents > a.documents ? b : a));
    return `
      <label>${tr('Merge the {0} ticked into', formatNumber(picked.length))}
        <select id="mg-into">${targets
          .map((p) => `<option value="${esc(p.key)}" ${p === most ? 'selected' : ''}>${esc(label(p))}</option>`)
          .join('')}</select></label>
      <button type="button" data-mg="merge">${tr('Merge')}</button>
      <button type="button" data-mg="none">${tr('Untick all')}</button>`;
  };

  const filter = () => {
    for (const li of root.querySelectorAll('.mg-row')) {
      const name = li.querySelector('.mg-name')?.textContent ?? '';
      li.hidden = !li.querySelector('form') && !fold(name).includes(wanted);
    }
  };

  const paintBar = () => {
    root.querySelector('.mg-merge').innerHTML = bar();
  };

  const paint = () => {
    const unused = items.filter((p) => p.uses === 0);
    const groups = alike();
    root.innerHTML = `
      ${tabs}
      <div class="mg-head">
        <p class="search-summary"><strong>${list.count(items.length)}</strong></p>
        ${items.length ? `<input class="mg-filter" placeholder="${tr('Filter by name…')}" autocomplete="off" aria-label="${tr('Filter by name')}" value="${esc(wanted)}">` : ''}
        ${list.create ? `<button type="button" data-mg="new">${tr('New…')}</button>` : ''}
        ${unused.length ? `<button type="button" data-mg="unused">${plural(unused.length, 'Delete the {0} unused one', 'Delete the {0} unused ones')}</button>` : ''}
      </div>
      ${groups.length ? `
        <details class="mg-alike">
          <summary>${plural(groups.length, '{0} name that may be written in more than one way', '{0} names that may be written in more than one way')}</summary>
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
      if (item) focusOn(item.key, (list.editable?.(item) ?? true) ? '[data-mg="edit"]' : 'input');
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

  /** Looks elsewhere for what the item being edited really is. */
  const look = async (field) => {
    const text = field.value.trim();
    const results = text.length < 2 ? [] : await list.search.find(text).catch(() => []);
    // An answer that arrives late must not replace that of what is written now.
    if (!field.isConnected || field.value.trim() !== text) return;
    found = new Map(results.map((p) => [p.gramps_id, p]));
    field.closest('.mg-search').querySelector('.mg-found').innerHTML = results.length
      ? results.map((p) => `
          <button type="button" class="gramps-op" data-mg="found" data-tree-person="${esc(p.gramps_id)}">
            <span class="go-name">${esc(p.name)}</span>
            <span class="go-data">
              ${p.dates ? `<span class="go-fechas">${esc(p.dates)}</span>` : ''}
              <code>${esc(p.gramps_id)}</code>
            </span>
          </button>`).join('')
      : text.length < 2 ? '' : `<p>${list.search.none}</p>`;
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
        if (confirm(list.removeNotice([item]))) void act(() => list.remove([item]), tr('Deleted'));
        break;
      case 'unused': {
        const unused = items.filter((p) => p.uses === 0);
        if (confirm(list.removeNotice(unused))) void act(() => list.remove(unused), tr('Deleted'));
        break;
      }
      case 'merge': {
        const into = items.find((p) => p.key === root.querySelector('#mg-into').value);
        const from = items.filter((p) => chosen.has(p.key) && p !== into);
        if (!confirm(list.mergeNotice(from, into))) break;
        chosen.clear();
        void act(() => list.merge(from, into), tr('Merged into "{0}"', label(into)), (p) => p.key === into.key);
        break;
      }
      case 'found': {
        const into = found.get(button.dataset.treePerson);
        if (!confirm(list.search.notice(item, into))) break;
        void act(() => list.search.choose(item, into), tr('Merged into "{0}"', label(into)),
          (p) => list.search.is(p, into));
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

  let waiting = null;
  root.addEventListener('input', (e) => {
    if (e.target.matches('.mg-search input')) {
      clearTimeout(waiting);
      waiting = setTimeout(() => void look(e.target), 250);
    }
    if (!e.target.matches('.mg-filter')) return;
    wanted = fold(e.target.value.trim());
    filter();
  });

  // Looking for who it is must not save the name as it stands.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.mg-search input')) e.preventDefault();
  });

  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.target));
    const { key } = e.target.closest('.mg-row').dataset;
    const item = items.find((p) => p.key === key);
    const { id } = item ?? {};
    void act(() => (item ? list.save(item, values) : list.create(values)), tr('Saved'),
      (p) => (id ? p.id === id : p.name === values.name));
  });

  await load();
  if (root.isConnected) paint();
}

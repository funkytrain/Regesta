/**
 * Side browser.
 *
 * The classification scheme used to be a screen of its own: you either saw
 * the tree or you saw the documents. The browser puts it next to the results,
 * which is how an archive is actually used: you walk a branch and look at
 * what is inside without losing sight of where you are.
 *
 * Five ways through the same material:
 *   - Folders      - the real structure on disk, the one the user knows.
 *   - Record types - baptisms, marriages and burials, by century.
 *   - Places       - the parishes and towns written in the records.
 *   - People       - the people linked to documents (Gramps or the archive).
 *   - Tags         - the user's own marks, not a classification but a way of
 *                    working.
 */

import { esc } from './common.js';
import { formatNumber, plural, tr } from './i18n.js';

const CENTURIES = {
  1500: tr('16th century'),
  1600: tr('17th century'),
  1700: tr('18th century'),
  1800: tr('19th century'),
  1900: tr('20th century'),
  2000: tr('21st century'),
};

/** '18th century', for the hundred it starts in; 'none' for those with no date. */
export const centuryName = (century) =>
  century === 'none' ? tr('no readable date') : (CENTURIES[century] ?? String(century));

/** Expanded branches, so they do not collapse on repaint. */
const expanded = new Set();

/**
 * Whether the lists are being counted under filters. Then an item with nothing
 * left is dimmed: it can still be chosen, but it is clear it leads nowhere.
 */
let faceted = false;
export const setFaceted = (on) => {
  faceted = on;
};
const dim = (n) => (faceted && n === 0 ? 'zero' : '');

/* ---------- Folder tree ---------- */

export function renderFolders(nodes, selection) {
  const children = new Map();
  for (const n of nodes) {
    const k = n.parent_id ?? 0;
    if (!children.has(k)) children.set(k, []);
    children.get(k).push(n);
  }

  const branch = (parent, level) => {
    const list = children.get(parent) ?? [];
    if (list.length === 0) return '';

    return list
      .map((n) => {
        const hasChildren = (children.get(n.id) ?? []).length > 0;
        const open = expanded.has(`c${n.id}`) || level === 0;
        const active = selection?.type === 'unit' && selection.id === n.id;

        return `
          <div>
            <button class="node-exp ${active ? 'active' : ''} ${open ? 'open' : ''} ${dim(n.documents)}"
                    data-unit-exp="${n.id}" data-key="c${n.id}" ${hasChildren ? `aria-expanded="${open}"` : ''}
                    data-title="${esc(n.title)}"
                    title="${esc(n.title)} - ${plural(n.documents, '{0} document', '{0} documents')}">
              <span class="arrow ${hasChildren ? '' : 'hollow'}">▶</span>
              <span class="lbl">${esc(n.title)}</span>
              <span class="count">${formatNumber(n.documents)}</span>
            </button>
            ${
              hasChildren
                ? `<div class="br-branch" data-branch="c${n.id}" ${open ? '' : 'hidden'}>
                     ${branch(n.id, level + 1)}
                   </div>`
                : ''
            }
          </div>`;
      })
      .join('');
  };

  const html = branch(0, 0);
  return html || `<p class="br-empty">${tr('No folders indexed yet.')}</p>`;
}

/* ---------- Tree by record type and century ---------- */

const RECORD_TYPE_NAMES = {
  birth: tr('Births'),
  baptism: tr('Baptisms'),
  marriage: tr('Marriages'),
  burial: tr('Burials'),
  marriage_licence: tr('Marriage licences'),
  confirmation: tr('Confirmations'),
  nuptial_blessing: tr('Nuptial blessings'),
  index: tr('Indexes'),
  record: tr('Records'),
  census: tr('Censuses and rolls'),
  notarial: tr('Notarial records'),
  lawsuit: tr('Lawsuits'),
  other: tr('Other'),
  photograph: tr('Photographs'),
  book: tr('Books'),
  article: tr('Articles and magazines'),
  press_clipping: tr('Press clippings'),
  research: tr('Research papers'),
  letter: tr('Letters'),
  other_document: tr('Other documents'),
  unknown: tr('Unclassified'),
};

export function renderRecordTypes(types, selection) {
  if (!types.length) return `<p class="br-empty">${tr('No record types recognised yet.')}</p>`;

  return types
    .map((t) => {
      const key = `a${t.type}`;
      const open = expanded.has(key);
      const active = selection?.type === 'record' && selection.id === t.type && !selection.century;

      // Centuries run oldest to most recent; the unreadable years go last,
      // grouped apart so they do not clutter the chronology.
      const withCentury = t.centuries.filter((c) => c.century !== null).sort((a, b) => a.century - b.century);
      const withoutCentury = t.centuries.find((c) => c.century === null);

      const branches = [
        ...withCentury.map((c) => {
          const act =
            selection?.type === 'record' && selection.id === t.type && selection.century === String(c.century);
          return `
            <button class="node-exp ${act ? 'active' : ''} ${dim(c.n)}"
                    data-record-exp="${esc(t.type)}" data-century="${c.century}"
                    data-title="${esc(RECORD_TYPE_NAMES[t.type] ?? t.type)} - ${esc(CENTURIES[c.century] ?? c.century)}">
              <span class="arrow hollow">▶</span>
              <span class="lbl">${esc(CENTURIES[c.century] ?? c.century)}</span>
              <span class="count">${formatNumber(c.n)}</span>
            </button>`;
        }),
        withoutCentury
          ? `<button class="node-exp ${
              selection?.type === 'record' && selection.id === t.type && selection.century === 'none'
                ? 'active'
                : ''
            } ${dim(withoutCentury.n)}" data-record-exp="${esc(t.type)}" data-century="none"
                     data-title="${tr('{0} with no date', esc(RECORD_TYPE_NAMES[t.type] ?? t.type))}">
               <span class="arrow hollow">▶</span>
               <span class="lbl" style="font-style:italic">${tr('no readable date')}</span>
               <span class="count">${formatNumber(withoutCentury.n)}</span>
             </button>`
          : '',
      ].join('');

      return `
        <div>
          <button class="node-exp ${active ? 'active' : ''} ${open ? 'open' : ''} ${dim(t.total)}"
                  data-record-exp="${esc(t.type)}" data-key="${key}" aria-expanded="${open}"
                  data-title="${esc(RECORD_TYPE_NAMES[t.type] ?? t.type)}"
                  title="${esc(RECORD_TYPE_NAMES[t.type] ?? t.type)} - ${plural(t.total, '{0} document', '{0} documents')}">
            <span class="arrow">▶</span>
            <span class="lbl">${esc(RECORD_TYPE_NAMES[t.type] ?? t.type)}</span>
            <span class="count">${formatNumber(t.total)}</span>
          </button>
          <div class="br-branch" data-branch="${key}" ${open ? '' : 'hidden'}>${branches}</div>
        </div>`;
    })
    .join('');
}

/* ---------- Filter boxes of People and Places ---------- */

/**
 * What was typed in each filter box. It lives here and not in the box itself
 * because choosing an item repaints the whole list: the text has to survive
 * that, or whoever searches a surname would have to type it again for every
 * person they look at.
 */
const typed = { 'br-people-filter': '', 'br-places-filter': '' };

const fits = (id, name) => {
  const wanted = typed[id].trim().toLowerCase();
  return !wanted || name.toLowerCase().includes(wanted);
};

const filterBox = (id, label) => `
  <div class="br-filter-row">
    <input class="br-filter" id="${id}" placeholder="${tr('Filter by name…')}"
           value="${esc(typed[id])}" autocomplete="off" aria-label="${label}">
    <button class="br-filter-clear" data-clear-filter="${id}" ${typed[id] ? '' : 'hidden'}
            title="${tr('Clear the filter')}" aria-label="${tr('Clear the filter')}">×</button>
  </div>`;

/** Whether an id is one of the filter boxes. */
export const isBrowserFilter = (id) => id in typed;

/** Sets what a filter box holds and shows only what fits it. */
export function setBrowserFilter(id, text) {
  typed[id] = text;
  const items = id === 'br-people-filter' ? '[data-person-exp]' : '[data-place-exp]';
  for (const b of document.querySelectorAll(`#br-body ${items}`)) {
    b.hidden = !fits(id, b.querySelector('.lbl')?.textContent ?? b.textContent);
  }
  const box = document.getElementById(id);
  if (box && box.value !== text) box.value = text;
  const clear = document.querySelector(`[data-clear-filter="${id}"]`);
  if (clear) clear.hidden = !text;
}

/* ---------- Places ---------- */

export function renderPlaces(places, selection) {
  if (!places.length) {
    return `<p class="br-empty">${tr('No places yet. They come from the Place field of the records.')}</p>`;
  }

  const filter = filterBox('br-places-filter', tr('Filter places by name'));

  return filter + places
    .map(
      (p) => `
        <button class="node-exp ${selection?.type === 'place' && selection.id === p.name ? 'active' : ''} ${dim(p.documents)}"
                ${fits('br-places-filter', p.name) ? '' : 'hidden'} data-place-exp="${esc(p.name)}"
                title="${esc(p.name)} - ${plural(p.documents, '{0} document', '{0} documents')}">
          <span class="arrow hollow">▶</span>
          <span class="lbl">${esc(p.name)}</span>
          <span class="count">${formatNumber(p.documents)}</span>
        </button>`,
    )
    .join('')
    .concat(`<button class="br-manage" data-go="places">${tr('Tidy up the places…')}</button>`);
}

/* ---------- People (linked) ---------- */

export function renderPeople(people, selection) {
  if (!people.length) {
    return `<p class="br-empty">${tr('Nobody linked yet. Link a document to a person from its record.')}</p>`;
  }

  return `
    ${filterBox('br-people-filter', tr('Filter people by name'))}
    ${people
      .map(
        (p) => `
        <button class="node-exp ${
          selection?.type === 'person' && String(selection.id) === String(p.id) ? 'active' : ''
        } ${dim(p.documents)}" ${fits('br-people-filter', p.name) ? '' : 'hidden'} data-person-exp="${p.id}" data-title="${esc(p.name)}"
                title="${esc(p.name)}${p.gramps_id ? ` (${esc(p.gramps_id)})` : ''} - ${plural(p.documents, '{0} document', '{0} documents')}">
          <span class="arrow hollow">▶</span>
          <span class="lbl">${esc(p.name)}</span>
          <span class="count">${formatNumber(p.documents)}</span>
        </button>`,
      )
      .join('')}`;
}

/* ---------- Tags ---------- */

export function renderTags(tags, selection) {
  const list = tags.length
    ? tags
        .map((t) => {
          const active = selection?.type === 'tag' && selection.ids.includes(t.id);
          return `
            <div class="tag-row">
              <input type="checkbox" class="tag-check" data-tag-toggle="${t.id}"
                     ${active ? 'checked' : ''}
                     title="${tr('Combine with the other ticked tags')}"
                     aria-label="${tr('Also filter by {0}', esc(t.name))}">
              <button class="node-exp ${active ? 'active' : ''} ${dim(t.documents)}"
                      data-tag-exp="${t.id}" data-title="${esc(t.name)}"
                      title="${esc(t.name)}">
                <span class="tag-dot" ${t.color ? `style="background:${esc(t.color)}"` : ''}></span>
                <span class="lbl">${esc(t.name)}</span>
                <span class="count">${formatNumber(t.documents)}</span>
              </button>
              <button class="remove-tag" data-remove-tag="${t.id}"
                      data-name="${esc(t.name)}" data-count="${t.documents}"
                      title="${tr('Delete the tag &quot;{0}&quot;', esc(t.name))}"
                      aria-label="${tr('Delete the tag {0}', esc(t.name))}">✕</button>
            </div>`;
        })
        .join('')
    : `<p class="br-empty">
         ${tr(`No tags yet. They are for marking what you are working through:
         "reviewed", "request a copy at the archive", "maternal line"…`)}
       </p>`;

  return `
    <form class="br-new" id="form-tag">
      <input id="new-tag" placeholder="${tr('New tag…')}" maxlength="60" autocomplete="off">
      <button type="submit" aria-label="${tr('Create the tag')}">+</button>
    </form>
    ${list}`;
}

/** Opens or closes a branch of the tree. */
export function toggleBranch(key) {
  const branch = document.querySelector(`[data-branch="${CSS.escape(key)}"]`);
  const button = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  if (!branch) return false;

  const open = branch.hidden;
  branch.hidden = !open;
  button?.classList.toggle('open', open);
  button?.setAttribute('aria-expanded', String(open));
  if (open) expanded.add(key);
  else expanded.delete(key);
  return true;
}

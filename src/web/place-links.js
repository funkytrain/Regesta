/**
 * Documents with no place yet, and the place their folder or file name
 * points to. Whole folders are decided at once; what a folder does not
 * settle is offered one document at a time. Only a place that is missing
 * is written, and a batch can be taken back.
 */

import { esc, fetchJson, sendJson } from './common.js';
import { formatNumber, plural, tr } from './i18n.js';

const LEVELS = {
  certain: { label: tr('Sure'), tag: 'cert-certain' },
  probable: { label: tr('Likely'), tag: 'cert-probable' },
  doubtful: { label: tr('Doubtful'), tag: 'cert-uncertain' },
};

const REASONS = {
  folder_is_place: tr('The folder is called that'),
  folder_mentions: tr('The folder names it among other words'),
  name_is_place: tr('The file is called that'),
  marker: tr('Named as the place of the act ("parish of"…)'),
  cited: tr('Cited after the year, or as the town of a census'),
  agree: tr('The folder and the file agree'),
  mentioned: tr('Named in the file name'),
  topic: tr('It is the subject of a title'),
  new_place: tr('Not known yet: it would be added'),
  surname: tr('It may be a surname'),
  archive: tr('It may be where an archive is'),
  region: tr('It may be a province or a region'),
  several: tr('More than one place is named'),
  event: tr('Your tree has this act, and says where it was'),
  confirmed: tr('Your tree agrees with the folder or the file'),
  namesakes: tr('Namesakes in your tree, in different places'),
};

const documentCount = (n) => plural(n, '{0} document', '{0} documents');

/** The last batch linked or turned down, to take it back. */
let lastBatch = null;

/** Puts the queue on the screen, under the tabs `nav`. */
export async function showPlaceLinks(root, nav, changed) {
  let data = null;
  let level = '';

  const load = async () => {
    data = await fetchJson('/api/place-links');
  };

  const tag = (l) => `<span class="tag ${LEVELS[l].tag}">${LEVELS[l].label}</span>`;

  const placeName = (p) =>
    `<strong>${esc(p.place)}${p.gramps_id ? ` <span class="pl-tree">· ${tr('in your tree')}</span>` : ''}</strong>`;

  const buttons = (what) => `
    <span class="mg-actions">
      ${what}
      <button type="button" data-pl="link">${tr('Link it')}</button>
      <button type="button" data-pl="dismiss">${tr('Not this place')}</button>
    </span>`;

  const folderRow = (f, i) => `
    <li class="mg-row pl-row" data-level="${f.level}" data-folder-i="${i}">
      ${tag(f.level)}
      <div class="mg-name">
        ${placeName(f)}
        <span class="pl-path">${esc(f.folder)}</span>
        <span>${REASONS[f.reason] ?? ''}</span>
        <details class="pl-sample"><summary>${documentCount(f.documents.length)}</summary>
          <ul>${f.sample.map((s) => `<li>${esc(s)}</li>`).join('')}${
            f.documents.length > f.sample.length ? '<li>…</li>' : ''}</ul></details>
      </div>
      ${buttons('')}
    </li>`;

  const documentRow = (d) => `
    <li class="mg-row pl-row" data-level="${d.level}" data-document="${d.id}">
      ${tag(d.level)}
      <div class="mg-name">
        ${placeName(d)}
        <span class="pl-path">${esc(d.path)}</span>
        <span>${REASONS[d.reason] ?? ''}</span>
      </div>
      ${buttons(`<button type="button" data-doc="${d.id}">${tr('View')}</button>`)}
    </li>`;

  const sure = () =>
    data.folders.filter((f) => f.level === 'certain').reduce((n, f) => n + f.documents.length, 0) +
    data.documents.filter((d) => d.level === 'certain').length;

  const filter = () => {
    for (const li of root.querySelectorAll('.pl-row')) li.hidden = Boolean(level) && li.dataset.level !== level;
    for (const section of root.querySelectorAll('.pl-section')) {
      section.hidden = ![...section.querySelectorAll('.pl-row')].some((li) => !li.hidden);
    }
  };

  const paint = () => {
    const total = data.folders.reduce((n, f) => n + f.documents.length, 0) + data.documents.length;
    const certain = sure();
    root.innerHTML = `
      ${nav}
      <div class="mg-head">
        <p class="search-summary"><strong>${plural(total, '{0} document without a place has one to offer',
          '{0} documents without a place have one to offer')}</strong>
          · ${tr('known places: {0}', formatNumber(data.known))}</p>
      </div>
      <p class="pl-intro">${tr('Only documents with no place are touched, and what is linked in one go can be undone.')}</p>
      <div class="mg-bar pl-bar">
        ${certain ? `<button type="button" data-pl="sure">${plural(certain, 'Link the {0} sure one', 'Link all {0} sure ones')}</button>` : ''}
        ${lastBatch ? `<button type="button" class="minor-button" data-pl="undo">${tr('Undo the batch')}</button>` : ''}
        ${total ? `<label class="pl-level">${tr('Show')}
          <select data-pl="level">
            <option value="">${tr('All')}</option>
            ${Object.entries(LEVELS).map(([k, l]) => `<option value="${k}" ${k === level ? 'selected' : ''}>${l.label}</option>`).join('')}
          </select></label>` : ''}
        <p class="form-status mg-status" role="status"></p>
      </div>
      ${total ? '' : `<p>${tr('Nothing to link: no document without a place names one that is known.')}</p>`}
      ${data.folders.length ? `
        <section class="pl-section">
          <h3>${tr('Folders')}</h3>
          <ul class="mg-list">${data.folders.map(folderRow).join('')}</ul>
        </section>` : ''}
      ${data.documents.length ? `
        <section class="pl-section">
          <h3>${tr('One by one')}</h3>
          <ul class="mg-list">${data.documents.map(documentRow).join('')}</ul>
        </section>` : ''}`;
    filter();
  };

  const say = (text, ok = true) => {
    const status = root.querySelector('.mg-status');
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('ok', ok);
    status.classList.toggle('error', !ok);
  };

  /** Sends a decision, then shows what is left. */
  const act = async (send, said) => {
    try {
      const answer = await send();
      if (answer?.batch) lastBatch = answer.batch;
      if (answer && 'undone' in answer) lastBatch = null;
      await load();
      if (!root.isConnected) return;
      paint();
      changed();
      root.focus({ preventScroll: true });
      say(said(answer));
    } catch (e) {
      say(e.message, false);
    }
  };

  const choice = (li) => {
    if (li.dataset.document) return { documents: [Number(li.dataset.document)] };
    const f = data.folders[Number(li.dataset.folderI)];
    return { folders: [{ folder: f.folder, place: f.place, via: f.via, level: f.level }] };
  };

  root.addEventListener('click', (e) => {
    const button = e.target.closest('[data-pl]');
    if (!button || button.tagName === 'SELECT') return;
    const li = button.closest('.pl-row');
    const linked = (a) => plural(a.accepted, 'Linked {0} document', 'Linked {0} documents');
    switch (button.dataset.pl) {
      case 'sure':
        void act(() => sendJson('POST', '/api/place-links/accept', { level: 'certain' }), linked);
        break;
      case 'link':
        void act(() => sendJson('POST', '/api/place-links/accept', choice(li)), linked);
        break;
      case 'dismiss':
        void act(() => sendJson('POST', '/api/place-links/dismiss', choice(li)),
          (a) => plural(a.dismissed, 'Not offered again for {0} document', 'Not offered again for {0} documents'));
        break;
      case 'undo':
        void act(() => sendJson('POST', '/api/place-links/undo', { batch: lastBatch }), () => tr('Undone'));
        break;
      default:
    }
  });

  root.addEventListener('change', (e) => {
    if (e.target.dataset.pl !== 'level') return;
    level = e.target.value;
    filter();
  });

  await load();
  if (root.isConnected) paint();
}


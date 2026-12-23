/** Settings: what belongs to the archive and not to one person's screen. */

import { plural, tr } from './i18n.js';
import { esc, fetchJson, sendJson } from './common.js';
import { DATE_ORDERS, formatDate } from './dates.js';
import { writePreference } from './state.js';
import { renderExport, renderFolder, renderGrampsStatus, getDateOrder } from './app.js';
import { CITATION_STYLES, CITATION_DATE_RULES, chosenStyle, setCitationStyle, citationDateRule, setCitationDateRule } from './cite.js';

/**
 * The profiles that come with the application, said in the language of the
 * interface. One of the user's own is shown under the name its file gives.
 */
export function profileName(p) {
  return nameOf(p);
}

function nameOf(p) {
  return (
    {
      'es-parish': tr('Spanish parish registers'),
      'en-parish': tr('English parish registers and civil registration'),
      'ca-parish': tr('Catalan parish and family registers'),
      'pt-parish': tr('Portuguese parish registers'),
    }[p.id] ?? p.name
  );
}

function sourceText(active) {
  if (active.source === 'setting') return tr('chosen here');
  if (active.source === 'env') return tr('set by the REGESTA_PROFILE variable');
  return tr('the default');
}

/** What changing would do, said before it is done. */
function changeText(c) {
  const parts = [
    plural(
      c.readings,
      '<strong>{0}</strong> suggested record would be read again.',
      '<strong>{0}</strong> suggested records would be read again.',
    ),
    c.people + c.places > 0
      ? plural(
          c.people + c.places,
          '<strong>{0}</strong> name of a person or place would be matched in a new way.',
          '<strong>{0}</strong> names of people and places would be matched in a new way.',
        )
      : '',
  ];
  return parts.filter(Boolean).join(' ');
}

export async function showSettings(main) {
  main.innerHTML = `<p class="loading">${tr('Loading…')}</p>`;
  const data = await fetchJson('/api/profiles');
  const paint = (message = '') => {
    const own = !data.active.bundled;
    main.innerHTML = `
      <div class="settings">
        <h1>${tr('Settings')}</h1>

        <section>
          <h2>${tr('The archive')}</h2>
          <div id="folder-panel"></div>
          <h3>${tr('Language of the file names')}</h3>
          <p class="search-summary">
            ${tr(`The profile is the vocabulary of your file names: which word says
            <em>baptism</em>, which misspellings to tolerate, which letters count as the
            same when comparing names. It belongs to the archive, not to your screen: the
            language of the interface is chosen apart, at the top.`)}
          </p>
          <p class="settings-now">
            ${tr('In use: <strong>{0}</strong>, {1}.', esc(nameOf(data.active)), sourceText(data.active))}
            ${own ? tr('It is a file of your own; choosing one below replaces it.') : ''}
          </p>

          <div class="profile-list" role="radiogroup" aria-label="${tr('Language of the file names')}">
            ${data.profiles
              .map(
                (p) => `
              <label class="profile-option${p.id === data.active.id ? ' chosen' : ''}">
                <input type="radio" name="profile" value="${esc(p.id)}"${p.id === data.active.id && !own ? ' checked' : ''}>
                <span class="profile-name">${esc(nameOf(p))}</span>
                <span class="profile-tag${p.tested ? ' tested' : ''}">${
                  p.tested ? tr('In daily use') : tr('Worked example, not tried on a real archive')
                }</span>
              </label>`,
              )
              .join('')}
          </div>

          <div id="profile-change" class="profile-change" role="status" aria-live="polite">${message}</div>
          <div id="gramps-state"></div>
        </section>

        <section>
          <h2>${tr('Your work')}</h2>
          <div id="backup-panel"></div>
          <div id="export-panel"></div>
        </section>

        <section>
          <h2>${tr('In this browser')}</h2>
          <p class="search-summary">${tr('These choices are kept in this browser only: another person or another computer keeps its own.')}</p>
          <div class="prefs">
            <label class="field"><span>${tr('Read and show dates as')}</span>
              <select id="pref-date-order">${dateOrderOptions()}</select>
              <small id="pref-date-example">${dateExample()}</small></label>
            <label class="field"><span>${tr('Citation style')}</span>
              <select id="pref-citation-style">${choices(CITATION_STYLES, chosenStyle())}</select></label>
            <label class="field"><span>${tr('Date of consultation in a citation')}</span>
              <select id="pref-citation-date">${choices(CITATION_DATE_RULES, citationDateRule())}</select></label>
          </div>
        </section>

        <section>
          <h2>${tr('Help')}</h2>
          <p class="search-summary">${tr('A guided tour of the main parts of the archive, pointing at each one on the screen. You can take it again whenever you like.')}</p>
          <p><button type="button" data-tour-start>${tr('Take the tour')}</button></p>
        </section>
      </div>`;
    fillPanels();
  };

  view = { data, paint };
  paint();
}


function choices(list, chosen) {
  const label = {
    gramps: 'Gramps',
    text: tr('Free text'),
    provenance: tr('The date in the provenance, or today if it has none'),
    today: tr('Always today'),
  };
  return list
    .map((k) => '<option value="' + k + '"' + (k === chosen ? ' selected' : '') + '>' + esc(label[k]) + '</option>')
    .join('');
}

function dateOrderOptions() {
  const now = getDateOrder();
  return Object.entries(DATE_ORDERS)
    .map(([k, o]) => '<option value="' + k + '"' + (k === now ? ' selected' : '') + '>' + esc(tr(o.label)) + ' (' + o.example + ')</option>')
    .join('');
}

function dateExample() {
  return tr('Example: {0}', formatDate('1876-10-11', getDateOrder()));
}

function fillPanels() {
  void renderFolder();
  void renderGrampsStatus();
  void renderBackups();
  void renderExport();
}

const MB = 1024 * 1024;
function sizeText(bytes) {
  return bytes >= MB ? (bytes / MB).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

/** The backups: how many are kept, the latest, one now, and the list. */
export async function renderBackups(message = '') {
  const box = document.getElementById('backup-panel');
  if (!box) return;
  let b;
  try {
    b = await fetchJson('/api/backups');
  } catch (err) {
    box.innerHTML = '<p class="form-status error">' + esc(err.message) + '</p>';
    return;
  }
  if (!document.getElementById('backup-panel') || !b.available) {
    if (box.isConnected) box.innerHTML = '';
    return;
  }
  const steps = [0, 3, 7, 14, 30, 60, 90];
  if (!steps.includes(b.keep)) steps.push(b.keep);
  steps.sort((x, y) => x - y);
  const options = steps
    .map((n) => '<option value="' + n + '"' + (n === b.keep ? ' selected' : '') + '>' + (n === 0 ? esc(tr('None: no automatic copies')) : n) + '</option>')
    .join('');
  const last = b.last ? tr('The latest copy: {0}.', esc(formatDate(b.last.slice(0, 10), getDateOrder()) + ' ' + b.last.slice(11, 16))) : tr('There is no copy yet.');
  box.innerHTML = '<div class="gramps-panel">'
    + '<h3>' + tr('Backups') + '</h3>'
    + '<p class="search-summary">' + tr('A copy of the catalogue is made every day, and the most recent ones are kept. Your documents are not copied: they are never touched.') + '</p>'
    + '<p><label>' + tr('Copies to keep') + ' <select id="backup-keep">' + options + '</select></label> '
    + '<button type="button" id="backup-now">' + tr('Make a copy now') + '</button></p>'
    + (b.source === 'env' ? '<p class="search-summary">' + tr('The starting number comes from the REGESTA_BACKUPS variable; what you choose here wins over it.') + '</p>' : '')
    + '<p class="settings-now">' + last + ' ' + plural(b.copies, '{0} copy kept.', '{0} copies kept.') + '</p>'
    + (b.error ? '<p class="form-status error">' + esc(b.error) + '</p>' : '')
    + (message || '')
    + (b.files.length
      ? '<details><summary>' + tr('See the copies') + '</summary><ul class="backup-files">'
        + b.files.slice().reverse().map((f) => '<li>' + esc(f.name) + ' · ' + sizeText(f.bytes) + (f.before_update ? ' · ' + tr('before an update') : '') + '</li>').join('')
        + '</ul></details>'
      : '')
    + '<p class="search-summary">' + tr('Restoring is done by hand: stop Regesta, replace regesta.db with one of these copies and start it again. The manual explains it.') + '</p>'
    + '</div>';
}

document.addEventListener('change', async (e) => {
  const id = e.target.id;
  if (id === 'pref-date-order') {
    writePreference('regesta.dateOrder', e.target.value);
    const ex = document.getElementById('pref-date-example');
    if (ex) ex.textContent = dateExample();
  } else if (id === 'pref-citation-style') {
    setCitationStyle(e.target.value);
  } else if (id === 'pref-citation-date') {
    setCitationDateRule(e.target.value);
  } else if (id === 'backup-keep') {
    try {
      await sendJson('PUT', '/api/backups', { keep: Number(e.target.value) });
      await renderBackups('<p class="form-status ok">' + tr('Saved.') + '</p>');
    } catch (err) {
      await renderBackups('<p class="form-status error">' + esc(err.message) + '</p>');
    }
  }
});

document.addEventListener('click', async (e) => {
  const now = e.target.closest('#backup-now');
  if (!now) return;
  now.disabled = true;
  now.textContent = tr('Working…');
  try {
    await sendJson('POST', '/api/backups/now', {});
    await renderBackups('<p class="form-status ok">' + tr('Copy made.') + '</p>');
  } catch (err) {
    await renderBackups('<p class="form-status error">' + esc(err.message) + '</p>');
  }
});

/** What is on screen, for the handlers below, which are put in place once. */
let view = null;

document.addEventListener('change', async (e) => {
  if (!view || !e.target.matches('input[name="profile"]')) return;
  const { data } = view;
  const id = e.target.value;
  const box = document.getElementById('profile-change');
  if (id === data.active.id && data.active.source === 'setting') {
    box.innerHTML = '';
    return;
  }
  box.textContent = tr('Checking what would change…');
  try {
    const c = await sendJson('POST', '/api/profile/preview', { id });
    const p = data.profiles.find((x) => x.id === id);
    box.innerHTML = `
      <p>${tr('Change to <strong>{0}</strong>?', esc(nameOf(p)))} ${changeText(c)}
         ${tr('What you accepted, corrected or dismissed is not touched, and no document or name is changed.')}</p>
      <p>
        <button type="button" id="profile-apply" data-id="${esc(id)}">${tr('Change profile')}</button>
        <button type="button" id="profile-cancel">${tr('Cancel')}</button>
      </p>`;
  } catch (err) {
    box.innerHTML = `<p class="form-status error">${esc(err.message)}</p>`;
  }
});

document.addEventListener('click', async (e) => {
  if (!view) return;
  if (e.target.closest('#profile-cancel')) {
    view.paint();
    return;
  }
  const apply = e.target.closest('#profile-apply');
  if (!apply) return;
  apply.disabled = true;
  apply.textContent = tr('Working…');
  try {
    const c = await sendJson('PUT', '/api/profile', { id: apply.dataset.id });
    Object.assign(view.data, await fetchJson('/api/profiles'));
    view.paint(`<p class="form-status ok">${tr('Profile changed.')} ${changeText(c)}</p>`);
  } catch (err) {
    document.getElementById('profile-change').innerHTML =
      `<p class="form-status error">${esc(err.message)}</p>`;
  }
});

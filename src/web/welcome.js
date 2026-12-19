/**
 * What a new installation shows on the home screen.
 *
 * With nothing indexed yet, Home would be four zeros. Instead it walks
 * through the three things that have to be decided, in the order they have
 * to be: the profile first, because the first indexing reads the file names
 * with it; then the folder; then it waits while it is read, and says where to
 * go next.
 *
 * In the demo archive (`npm run demo`) it says instead that what is on
 * screen is made up, and what is worth trying.
 */

import { formatNumber, language, plural, tr } from './i18n.js';
import { esc, fetchJson, sendJson } from './common.js';

const CLOSED = 'regesta.welcomeClosed';

const closed = () => {
  try {
    return localStorage.getItem(CLOSED) === '1';
  } catch {
    return false;
  }
};

/** The profile that goes with the language of the screen, as a first suggestion. */
const SUGGESTED = { es: 'es-parish', en: 'en-parish', ca: 'ca-parish', pt: 'pt-parish' };

/** The profiles, said in the language of the interface. */
const PROFILE_NAMES = () => ({
  'es-parish': tr('Spanish parish registers'),
  'en-parish': tr('English parish registers and civil registration'),
  'ca-parish': tr('Catalan parish and family registers'),
  'pt-parish': tr('Portuguese parish registers'),
});

/** Whether the profile was decided in this guide, as opposed to being the default. */
let profileDone = false;
let timer = null;
/** When the folder was chosen: the reading takes a moment to start. */
let folderChosenAt = 0;

export async function renderWelcome(summary) {
  const slot = document.getElementById('welcome');
  if (!slot) return;
  clearTimeout(timer);

  if (summary.demo) {
    slot.innerHTML = `
      <div class="welcome demo">
        <h2>${tr('This is a demo archive')}</h2>
        <p>${tr(`Everything here is made up: the people, the parish and the documents.
        Nothing you do changes your own archive. Things worth trying:`)}</p>
        <ol>
          <li>${tr('Open a document and press <strong>Cite</strong>: the reference comes out ready to paste.')}</li>
          <li>${tr('Go to <strong>Review</strong>: the file names it was not sure about wait for a decision.')}</li>
          <li>${tr('Look at <strong>Duplicates</strong>, and at <strong>People</strong> for who appears where.')}</li>
        </ol>
        <p class="gramps-pista">${tr('To work on your own documents, stop this and start Regesta as usual.')}</p>
      </div>`;
    return;
  }

  if (closed()) return;
  if (summary.documents > 0 && !slot.dataset.guide) return;
  slot.dataset.guide = '1';
  await step(slot, summary);
}

function close(slot) {
  try {
    localStorage.setItem(CLOSED, '1');
  } catch {
    /* it only lasts this time */
  }
  slot.innerHTML = '';
  delete slot.dataset.guide;
}

async function step(slot, summary) {
  const [profiles, folder, watch] = await Promise.all([
    fetchJson('/api/profiles'),
    fetchJson('/api/folder'),
    fetchJson('/api/watch').catch(() => ({})),
  ]);
  if (!slot.isConnected) return;

  const names = PROFILE_NAMES();
  const header = (n, title, text) => `
    <p class="welcome-step">${tr('Step {0} of 3', n)}</p>
    <h2>${title}</h2>
    <p>${text}</p>`;
  const skip = `<button type="button" class="link" data-welcome="close">${tr('Close this guide')}</button>`;

  if (!profileDone && profiles.active.source !== 'setting') {
    // Where the interface is in one language the archive is probably in it:
    // only as the first suggestion, and the choice is still theirs.
    const wanted = SUGGESTED[language] ?? profiles.active.id;
    const first = profiles.profiles.some((p) => p.id === wanted) ? wanted : profiles.active.id;
    slot.innerHTML = `
      <div class="welcome">
        ${header(
          1,
          tr('What language are your file names in?'),
          tr(`Regesta reads the name of each file as a record: <em>BAUTISMO ANA GIL 1700</em>
          or <em>BAPTISM ANN GILL 1700</em>. Which words mean what depends on the language of the
          names, which can differ from the language of this screen. You can change it later in
          Settings.`),
        )}
        <p>
          <select id="welcome-profile">
            ${profiles.profiles
              .map(
                (p) =>
                  `<option value="${esc(p.id)}"${p.id === first ? ' selected' : ''}>${esc(names[p.id] ?? p.name)}</option>`,
              )
              .join('')}
          </select>
          <button type="button" data-welcome="profile">${tr('Continue')}</button>
          ${skip}
        </p>
        <p class="gramps-pista">${tr('Want to see it working first? Run <code>npm run demo</code>.')}</p>
      </div>`;
    return;
  }

  if (!folder.root) {
    slot.innerHTML = `
      <div class="welcome">
        ${header(
          2,
          tr('Where are your documents?'),
          tr(`Choose the folder with your scans. Regesta only reads it: your files are never
          moved, renamed or changed.`),
        )}
        ${
          folder.candidates?.length
            ? `<p>
                <select id="welcome-folder">
                  ${folder.candidates.map((c) => `<option value="${esc(c.path)}">${esc(c.path)}</option>`).join('')}
                </select>
                <button type="button" data-welcome="folder">${tr('Use this folder')}</button>
                ${skip}
              </p>`
            : `<p class="gramps-pista">${tr(`No folder can be seen. Mount your documents in
              <code>docker-compose.yml</code> and restart, or index them from the command line.`)}</p>`
        }
        <p class="gramps-error" id="welcome-error"></p>
      </div>`;
    return;
  }

  // Reading: wait for it, and then say where to go.
  const reading = watch.sweeping || (summary.documents === 0 && Date.now() - folderChosenAt < 10000);
  if (reading) {
    slot.innerHTML = `
      <div class="welcome">
        ${header(3, tr('Reading your documents…'), tr('This can take a few minutes with thousands of files. You can leave this page.'))}
        <p class="watching working"><span class="dot"></span>
          ${plural(summary.documents, '{0} document so far', '{0} documents so far')}</p>
      </div>`;
    timer = setTimeout(async () => {
      if (!slot.isConnected) return;
      const fresh = await fetchJson('/api/summary').catch(() => null);
      if (fresh && slot.isConnected) await step(slot, fresh);
    }, 2000);
    return;
  }

  if (summary.documents === 0) {
    slot.innerHTML = `
      <div class="welcome">
        ${header(3, tr('Nothing found yet'), tr('There are no documents in <code>{0}</code>. Check that it is the right folder.', esc(folder.root)))}
        <p>${skip}</p>
      </div>`;
    return;
  }

  slot.innerHTML = `
    <div class="welcome done">
      ${header(
        3,
        tr('Ready'),
        plural(
          summary.documents,
          '<strong>{0}</strong> document is in the catalogue.',
          '<strong>{0}</strong> documents are in the catalogue.',
        ),
      )}
      <ul>
        <li>${tr('<strong>Review</strong>: {0} records the file names suggest wait for a decision, one keypress each.', formatNumber(summary.toReview))}
          <button type="button" data-go="review">${tr('Go to Review')}</button></li>
        <li>${tr('<strong>Search</strong>: by name, place or year, in the names and inside the documents.')}
          <button type="button" data-go="search">${tr('Go to Search')}</button></li>
        <li>${tr('<strong>Scheme</strong>: your folders as fonds, sections and series.')}
          <button type="button" data-go="classification">${tr('Go to Scheme')}</button></li>
      </ul>
      <p>${skip}</p>
    </div>`;
}

document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-welcome]');
  const slot = document.getElementById('welcome');
  if (!button || !slot) return;
  const what = button.dataset.welcome;

  if (what === 'close') return close(slot);

  button.disabled = true;
  try {
    if (what === 'profile') {
      await sendJson('PUT', '/api/profile', { id: document.getElementById('welcome-profile').value });
      profileDone = true;
    } else if (what === 'folder') {
      await sendJson('POST', '/api/folder', { path: document.getElementById('welcome-folder').value });
      folderChosenAt = Date.now();
    }
    await step(slot, await fetchJson('/api/summary'));
  } catch (err) {
    button.disabled = false;
    const box = document.getElementById('welcome-error');
    if (box) box.textContent = err.message;
  }
});


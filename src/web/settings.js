/** Settings: what belongs to the archive and not to one person's screen. */

import { plural, tr } from './i18n.js';
import { esc, fetchJson, sendJson } from './common.js';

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
          <h2>${tr('Language of the file names')}</h2>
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
        </section>

        <section>
          <h2>${tr('Help')}</h2>
          <p class="search-summary">${tr('A guided tour of the main parts of the archive, pointing at each one on the screen. You can take it again whenever you like.')}</p>
          <p><button type="button" data-tour-start>${tr('Take the tour')}</button></p>
        </section>
      </div>`;
  };


  view = { data, paint };
  paint();
}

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

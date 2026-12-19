/**
 * What Home says before anything has been read: where to start.
 *
 * The folder is chosen in Settings, which is where the other things that
 * belong to the archive are. Here it is only pointed at, with the one thing
 * to check before the first reading: the language the file names are read in.
 */

import { tr } from './i18n.js';
import { esc, fetchJson } from './common.js';
import { profileName } from './settings.js';

export async function renderGettingStarted(summary) {
  const slot = document.getElementById('getting-started');
  if (!slot || summary.demo) return;
  // Once something has been read, or is being, there is nothing to start.
  if (summary.documents > 0 || summary.ultimaPasada) return;

  const profiles = await fetchJson('/api/profiles').catch(() => null);
  if (!slot.isConnected) return;

  slot.innerHTML = `
    <div class="getting-started">
      <h2>${tr('Nothing is indexed yet')}</h2>
      <p>${tr('Choose the folder with your documents in <a href="#/settings" data-go="settings">Settings</a>.')}</p>
      ${
        profiles
          ? `<p>${tr(
              'Before indexing, check there the language of your file names. Now: <strong>{0}</strong>.',
              esc(profileName(profiles.active)),
            )}</p>`
          : ''
      }
      <p>
        <button type="button" data-go="settings">${tr('Go to Settings')}</button>
        ${tr('New here? <button type="button" class="tour-link" data-tour-start>Take the tour</button>.')}
      </p>
    </div>`;
}

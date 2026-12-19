/**
 * The notice on Home of the archive made up for trying Regesta out
 * (`npm run demo`): everything in it is invented, and it says so.
 */

import { tr } from './i18n.js';

export function renderDemoNotice(summary) {
  const slot = document.getElementById('demo-notice');
  if (!slot || !summary.demo) return;
  slot.innerHTML = `
    <div class="demo-notice">
      <h2>${tr('This is a demo archive')}</h2>
      <p>${tr(`Everything here is made up: the people, the parish and the documents.
      Nothing you do changes your own archive. Things worth trying:`)}</p>
      <ol>
        <li>${tr('Open a document and press <strong>Cite</strong>: the reference comes out ready to paste.')}</li>
        <li>${tr('Go to <strong>Review</strong>: the file names it was not sure about wait for a decision.')}</li>
        <li>${tr('Look at <strong>Duplicates</strong>, and at <strong>People</strong> for who appears where.')}</li>
      </ol>
      <p><button type="button" data-tour-start>${tr('Start the tour')}</button></p>
      <p class="gramps-pista">${tr('To work on your own documents, stop this and start Regesta as usual.')}</p>
    </div>`;
}

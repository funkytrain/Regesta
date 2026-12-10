/**
 * Saving what is typed, a moment after it stops being typed.
 *
 * Closing the tab within that moment used to lose it, and so did moving on to
 * another record: there was a single delayed save per field, whatever the
 * record it belonged to.
 */

import { tr } from './i18n.js';

const DELAY = 600;
/** How long to wait before trying again when the server does not answer. */
const RETRY = 5000;
/** The browser refuses to finish longer requests once the page is gone. */
const MAX_LEAVING = 60_000;

/** What has been typed and is not safe yet, by record and field. */
const drafts = new Map();

/**
 * Saves a field shortly after typing stops.
 *
 * `saved` is called with the answer of the server, and `failed` with the
 * error, every time it is tried.
 */
export function saveLater(url, field, value, { saved, failed } = {}) {
  const key = `${url} ${field}`;
  let d = drafts.get(key);
  if (!d) {
    d = { key, url, field, sending: null, unsent: false, atRisk: false };
    drafts.set(key, d);
  }
  Object.assign(d, { value, saved, failed, unsent: true });
  clearTimeout(d.timer);
  d.timer = setTimeout(() => void send(d), DELAY);
}

/** Saves at once whatever was waiting. Resolves when everything is settled. */
export async function saveNow() {
  await Promise.all([...drafts.values()].map((d) => send(d)));
}

function send(d, leaving = false) {
  clearTimeout(d.timer);
  if (!d.unsent) return d.sending ?? Promise.resolve();

  // The same field is sent once at a time: an earlier value must not arrive
  // after a later one. On leaving there is no time left for that.
  const earlier = leaving ? null : d.sending;
  const sending = attempt(d, earlier, leaving).finally(() => {
    if (d.sending !== sending) return;
    d.sending = null;
    if (!d.unsent) drafts.delete(d.key);
  });
  d.sending = sending;
  return sending;
}

async function attempt(d, earlier, leaving) {
  if (earlier) await earlier;
  if (!d.unsent) return;

  const body = JSON.stringify({ [d.field]: d.value });
  const tooLong = new Blob([body]).size > MAX_LEAVING;
  d.unsent = false;
  // If the page goes away now, this will not be saved.
  if (tooLong) d.atRisk = true;

  let answer;
  try {
    const r = await fetch(d.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body,
      keepalive: leaving && !tooLong,
    });
    if (r.status >= 500) throw new Error(tr('Could not save. Trying again…'));
    answer = await r.json().catch(() => null);
    d.atRisk = false;
    if (!r.ok) {
      // What the server does not accept it will not accept later either.
      d.failed?.(new Error(tr(answer?.error ?? 'Could not save')));
      return;
    }
  } catch (e) {
    d.atRisk = true;
    d.failed?.(e instanceof TypeError ? new Error(tr('Could not save. Trying again…')) : e);
    // If something else has been typed since, that is already on its way.
    if (!d.unsent) {
      d.unsent = true;
      d.timer = setTimeout(() => void send(d), RETRY);
    }
    return;
  }
  d.saved?.(answer);
}

function sendAllLeaving() {
  for (const d of [...drafts.values()]) void send(d, true);
}

window.addEventListener('pagehide', sendAllLeaving);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) sendAllLeaving();
});
window.addEventListener('beforeunload', (e) => {
  sendAllLeaving();
  // Only for what cannot be saved behind the user's back.
  if ([...drafts.values()].some((d) => d.atRisk)) e.preventDefault();
});

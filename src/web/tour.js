/**
 * The tour: a walk through the main parts of the application, pointing at each
 * one on the real screen.
 *
 * It adapts to what there is. With documents indexed it goes through the
 * archive itself, opening the first document to show the viewer and the
 * citation. With nothing indexed it shows only what does not need documents
 * (the top bar, where the folder is chosen, Settings) and says that the rest
 * comes once a folder has been read. It never creates anything: no documents
 * of its own are mixed into the archive.
 *
 * Started from Settings, from the reminder on Home before the first reading,
 * and from the notice of the demo archive.
 */

import { tr } from './i18n.js';
import { fetchJson } from './common.js';
import { closeViewer, goTo, openDocument } from './app.js';
import { state } from './state.js';

/**
 * Each step points at something (`target`, a selector) on a screen (`screen`)
 * and says why it matters. `documents` steps need something indexed;
 * `optional` ones are skipped when what they point at is not there (the
 * image adjustments of a document that is not an image).
 */
const STEPS = () => [
  {
    target: '#form-search',
    title: tr('Search'),
    text: tr(`Type a name, a place or a year. It searches the file names and what is inside
    the documents. Quotes search a phrase, <code>%</code> stands for any letters and
    <code>-word</code> leaves one out.`),
  },
  {
    target: '.sections',
    title: tr('The screens'),
    text: tr(`Each one answers a different question about your archive: what there is, how it
    is classified, what is waiting for a decision, who appears in it, what is missing.`),
  },
  {
    target: '#sel-language',
    title: tr('Language of the screen'),
    text: tr(`This is only yours, and only the interface. The language of your <em>file
    names</em> is another matter, and is chosen in Settings.`),
  },
  {
    screen: 'settings',
    target: '#folder-panel .gramps-panel',
    title: tr('Your folder'),
    text: tr(`Regesta reads this folder and never changes it. What you add to it later is
    picked up on its own.`),
  },
  {
    screen: 'home',
    documents: true,
    target: '.figures',
    title: tr('What the archive holds'),
    text: tr('How many documents, which years they cover, what waits to be reviewed. The figures are buttons.'),
  },
  {
    screen: 'home',
    documents: true,
    target: '#browser',
    title: tr('The side browser'),
    text: tr(`Go through the archive by folder, type of record, place, person or tag. Tick
    several documents and describe them at once.`),
  },
  {
    screen: 'classification',
    documents: true,
    target: '#main h1',
    title: tr('The scheme'),
    text: tr(`Your folders as fonds, sections and series, the way archives describe them
    (ISAD(G)). It starts from your folders and from then on it is yours to edit.`),
  },
  {
    screen: 'review',
    documents: true,
    target: '#main',
    title: tr('Review'),
    text: tr(`Each file name is read as a record, with a figure for how sure it is. You accept
    it, correct it or say it is not a record: one keypress each.`),
  },
  {
    viewer: true,
    documents: true,
    target: '#viewer-record',
    title: tr('The viewer'),
    text: tr(`The document on one side, its record on the other. <strong>Edit</strong> turns
    the record into a form that saves as you type.`),
  },
  {
    viewer: true,
    documents: true,
    optional: true,
    target: '#viewer-panel',
    title: tr('Reading difficult handwriting'),
    text: tr(`Contrast, brightness, negative, rotation. They change only what you see: the
    file is never touched.`),
  },
  {
    viewer: true,
    documents: true,
    target: '#record-cite',
    title: tr('Citing'),
    text: tr(`<strong>Cite</strong> gives the reference of the document, ready to paste into
    a report or into Gramps. What the record lacks is said, not invented.`),
  },
  {
    screen: 'people',
    target: '#main',
    title: tr('People'),
    text: tr(`Ties each document to whoever it is about in your Gramps tree. The tree is only
    read, from a copy: Regesta never writes to it.`),
  },
  {
    screen: 'map',
    documents: true,
    target: '#main',
    title: tr('Map'),
    text: tr(`What your documents connect: who appears with whom, and where. It starts with
    what may be worth a look; choose a person to see them drawn. It needs your Gramps tree.`),
  },
  {
    screen: 'settings',
    target: '.profile-list',
    title: tr('The language of your file names'),
    text: tr(`The profile is the vocabulary Regesta reads your file names with. If your files
    are in another language, choose it here: it first tells you what would change.`),
  },
];

const END_WITH_DOCUMENTS = () => ({
  title: tr('That is all'),
  text: tr('You can repeat the tour whenever you like from <strong>Settings</strong>.'),
});
const END_WITHOUT_DOCUMENTS = () => ({
  title: tr('There is more to see'),
  text: tr(`Once a folder has been read, the tour goes on with the scheme, the review, the
  viewer and the citations. Start it again then from <strong>Settings</strong>.`),
});

let tour = null;

/** The first element that is on screen, waiting for the screen to be painted. */
async function appear(selector, ms = 4000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const el = document.querySelector(selector);
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** A screen is painted when what said it was loading is gone. */
async function painted(ms = 4000) {
  const started = Date.now();
  await pause(30);
  while (document.querySelector('#main .loading') && Date.now() - started < ms) await pause(40);
}

/**
 * Closes the viewer, and waits for the history to have gone back: closing it
 * steps back in the history, which takes effect a moment later, and going to
 * another screen before then would be undone by it.
 */
async function leaveViewer() {
  const back = history.state?.viewer
    ? new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    : null;
  closeViewer();
  if (back) await Promise.race([back, pause(600)]);
}

/** Waits for something to stop moving (a list drawing itself, a panel opening). */
async function still(el) {
  let before = '';
  for (let i = 0; i < 25; i++) {
    const r = el.getBoundingClientRect();
    const now = [r.x, r.y, r.width, r.height].map(Math.round).join();
    if (now === before) return;
    before = now;
    await pause(20);
  }
}

export async function startTour() {
  if (tour) return;
  const summary = await fetchJson('/api/summary').catch(() => null);
  if (!summary) return;

  const hasDocuments = summary.documents > 0;
  const steps = STEPS().filter((s) => hasDocuments || !s.documents);
  steps.push(hasDocuments ? END_WITH_DOCUMENTS() : END_WITHOUT_DOCUMENTS());

  const layer = document.createElement('div');
  layer.className = 'tour-layer';
  layer.innerHTML = `
    <div class="tour-spot" hidden></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <p class="tour-count"></p>
      <h2 id="tour-title"></h2>
      <p class="tour-text"></p>
      <div class="tour-buttons">
        <button type="button" data-tour="back">${tr('Back')}</button>
        <button type="button" data-tour="next" class="primary"></button>
        <button type="button" data-tour="close" class="tour-link">${tr('Leave the tour')}</button>
      </div>
    </div>`;
  // Nothing is shown until the first step is ready to be shown whole.
  layer.querySelector('.tour-card').style.visibility = 'hidden';
  document.body.append(layer);

  // Fetched now, so that reaching the viewer does not wait for it.
  const firstDocument = hasDocuments
    ? fetchJson('/api/search?page=1').then((f) => f?.results?.[0]?.id ?? null).catch(() => null)
    : Promise.resolve(null);

  tour = { layer, steps, index: -1, openedViewer: false, token: 0, hasDocuments, firstDocument, screen: state.section };
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', place);
  await show(0);
}

async function show(index) {
  const t = tour;
  if (!t) return;
  const token = ++t.token;
  const at = Math.max(0, Math.min(index, t.steps.length - 1));
  const step = t.steps[at];
  const card = t.layer.querySelector('.tour-card');

  // The step on screen stays as it is while the next one is got ready, and
  // can not be pressed again meanwhile. Text and spotlight change together,
  // once there is something to point at: changing the text first and moving
  // later is what made it jump.
  card.classList.add('busy');

  if (step.viewer) {
    if (!t.openedViewer) {
      const first = await t.firstDocument;
      if (token !== t.token) return;
      if (first) {
        await openDocument(first, -1).catch(() => {});
        t.openedViewer = true;
      }
      // A window over the page puts everything else out of reach (inert), and
      // the tour is among what it finds there.
      t.layer.inert = false;
    }
  } else {
    if (t.openedViewer) {
      t.openedViewer = false;
      await leaveViewer();
    }
    if (step.screen && step.screen !== t.screen) {
      goTo(step.screen);
      await painted();
    }
  }
  if (token !== t.token) return;
  if (!step.viewer && step.screen) t.screen = step.screen;

  const target = step.target ? await appear(step.target, step.optional ? 1200 : 4000) : null;
  if (token !== t.token) return;

  // What is not there to point at is skipped, if the step says it may be.
  if (!target && step.optional) {
    return show(at + (t.direction === -1 ? -1 : 1));
  }
  if (target) await still(target);
  if (token !== t.token) return;

  t.index = at;
  t.target = target;
  const last = at === t.steps.length - 1;
  card.querySelector('.tour-count').textContent = tr('{0} of {1}', at + 1, t.steps.length);
  card.querySelector('h2').textContent = step.title;
  card.querySelector('.tour-text').innerHTML = step.text.replace(/\s+/g, ' ');
  card.querySelector('[data-tour="back"]').hidden = at === 0;
  const next = card.querySelector('[data-tour="next"]');
  next.textContent = last ? tr('Finish') : tr('Next');
  card.classList.remove('busy');
  place();
  next.focus({ preventScroll: true });
}

/** Puts the spotlight on the target and the card where it covers least. */
function place() {
  const t = tour;
  if (!t) return;
  const spot = t.layer.querySelector('.tour-spot');
  const card = t.layer.querySelector('.tour-card');
  const margin = 12;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cw = Math.min(card.offsetWidth || 340, vw - 2 * margin);
  const ch = card.offsetHeight || 180;

  if (!t.target || !t.target.isConnected) {
    spot.hidden = true;
    moveCard(card, Math.max(margin, (vw - cw) / 2), Math.max(margin, (vh - ch) / 3));
    return;
  }

  t.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = t.target.getBoundingClientRect();
  const pad = 6;
  // A target taller than the screen (a whole page) is lit by its visible part.
  const top = Math.max(r.top - pad, 4);
  const bottom = Math.min(r.bottom + pad, vh - 4);
  const left = Math.max(r.left - pad, 4);
  const right = Math.min(r.right + pad, vw - 4);
  Object.assign(spot.style, {
    top: `${top}px`, left: `${left}px`, width: `${right - left}px`, height: `${bottom - top}px`,
  });
  spot.hidden = false;

  const fitsBelow = bottom + margin + ch <= vh - margin;
  const fitsAbove = top - margin - ch >= margin;
  const fitsRight = right + margin + cw <= vw - margin;
  const fitsLeft = left - margin - cw >= margin;
  const clampX = (x) => Math.max(margin, Math.min(x, vw - cw - margin));
  const clampY = (y) => Math.max(margin, Math.min(y, vh - ch - margin));

  let x;
  let y;
  if (fitsBelow) [x, y] = [clampX(left), bottom + margin];
  else if (fitsAbove) [x, y] = [clampX(left), top - margin - ch];
  else if (fitsLeft) [x, y] = [left - margin - cw, clampY(top)];
  else if (fitsRight) [x, y] = [right + margin, clampY(top)];
  else [x, y] = [clampX((vw - cw) / 2), clampY(vh - ch - margin)];
  moveCard(card, x, y);
}

/** The first time the card is put where it goes, not slid there from the corner. */
function moveCard(card, x, y) {
  const first = !tour.placed;
  tour.placed = true;
  card.style.visibility = '';
  if (first) card.style.transition = 'none';
  card.style.left = `${x}px`;
  card.style.top = `${y}px`;
  if (first) {
    void card.offsetWidth;
    card.style.transition = '';
  }
}

async function end(finished) {
  const t = tour;
  if (!t) return;
  tour = null;
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', place);
  t.layer.remove();
  if (t.openedViewer) await leaveViewer();
  // Finished, the tour leaves you at the start; left halfway, where you were.
  if (finished) goTo('home');
}

function move(by) {
  if (!tour) return;
  tour.direction = by;
  if (by > 0 && tour.index === tour.steps.length - 1) return end(true);
  void show(tour.index + by);
}

function onKey(e) {
  if (!tour) return;
  const keys = { Escape: () => end(false), ArrowRight: () => move(1), ArrowLeft: () => move(-1) };
  const act = keys[e.key];
  if (!act) return;
  e.preventDefault();
  e.stopPropagation();
  act();
}

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-tour-start]')) {
    e.preventDefault();
    void startTour();
    return;
  }
  const button = e.target.closest('.tour-layer [data-tour]');
  if (!button) return;
  const what = button.dataset.tour;
  if (what === 'next') move(1);
  else if (what === 'back') move(-1);
  else end(false);
});

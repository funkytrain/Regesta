/**
 * Choosing among namesakes while linking a person: the arrows go through the
 * matches, and the one pointed at or focused shows who they were.
 */

import { tr } from './i18n.js';
import { fetchJson } from './common.js';
import { portraitLines } from './people.js';

/** Where people of the tree are looked for: a field, and its matches below. */
const SEARCH = '.gramps-search, .mg-search';
const OF_THE_TREE = '#gramps-results [data-link-to], .mg-found [data-tree-person]';

let card = null;
/** The match the card is about, or is about to be. */
let shown = null;
let wait = null;
/** Portraits already asked for, of the matches on screen. */
const portraits = new Map();

export function hidePortrait() {
  clearTimeout(wait);
  shown?.removeAttribute('aria-describedby');
  shown = null;
  card?.remove();
  card = null;
}

/** For a new list of matches: the tree may have been brought in again. */
export function forgetPortraits() {
  hidePortrait();
  portraits.clear();
}

/** Beside the match: the panel it is in would cut off anything inside it. */
function place(row) {
  const at = row.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = card;
  const gap = 8;
  let left = at.left - width - gap;
  let top = at.top;
  if (left < gap) left = at.right + gap;
  if (left + width > window.innerWidth - gap) {
    left = Math.max(gap, window.innerWidth - width - gap);
    top = at.bottom + gap;
  }
  card.style.left = `${left}px`;
  card.style.top = `${Math.max(gap, Math.min(top, window.innerHeight - height - gap))}px`;
}

function paint(row, html) {
  card.innerHTML = html;
  place(row);
}

function show(row) {
  if (row === shown) return;
  hidePortrait();
  shown = row;
  const id = row.dataset.linkTo ?? row.dataset.treePerson;
  // A moment's wait, so that sweeping across the list asks for nothing.
  wait = setTimeout(async () => {
    card = document.createElement('div');
    card.className = 'person-card';
    card.id = 'person-card';
    card.setAttribute('role', 'tooltip');
    document.body.append(card);
    row.setAttribute('aria-describedby', card.id);
    // The first one asked for takes a while on a large tree.
    paint(row, tr('Loading…'));

    let portrait;
    try {
      portrait = portraits.get(id) ?? (await fetchJson(`/api/gramps/person/${encodeURIComponent(id)}/portrait`));
    } catch {
      if (shown === row) hidePortrait();
      return;
    }
    portraits.set(id, portrait);
    if (shown !== row || !card) return;
    const bare = !portrait.events.length && !portrait.parents.length && !portrait.spouses.length;
    paint(
      row,
      portraitLines({ gramps_id: id, portrait }) +
        (bare ? `<p>${tr('Nothing else recorded in the tree.')}</p>` : ''),
    );
  }, 150);
}

for (const [enter, leave] of [['mouseover', 'mouseout'], ['focusin', 'focusout']]) {
  document.addEventListener(enter, (e) => {
    const row = e.target.closest?.(OF_THE_TREE);
    if (row) show(row);
  });
  document.addEventListener(leave, (e) => {
    const row = e.target.closest?.(OF_THE_TREE);
    if (row && row === shown && !row.contains(e.relatedTarget)) hidePortrait();
  });
}

document.addEventListener('click', hidePortrait, true);
// Focusing a match may scroll the panel to it: the card goes along.
document.addEventListener(
  'scroll',
  () => {
    if (card) place(shown);
  },
  true,
);

// Down from the field to the matches, up and down among them, and back.
// Captured, so that Escape on a match does not close the document.
document.addEventListener(
  'keydown',
  (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const search = e.target.closest?.(SEARCH);
    const input = search?.querySelector('input');
    const field = e.target === input;
    const row = e.target.closest?.('.gramps-op');
    if (!search || (!field && !row)) return;

    const rows = [...search.querySelectorAll('.gramps-op')];
    const at = rows.indexOf(row);
    let to;
    if (e.key === 'ArrowDown') to = field ? rows[0] : (rows[at + 1] ?? row);
    else if (e.key === 'ArrowUp' && row) to = rows[at - 1] ?? input;
    else if (e.key === 'Escape' && row) to = input;
    if (!to) return;

    e.preventDefault();
    e.stopPropagation();
    to.focus();
  },
  true,
);

/** Using the application without a mouse. */

/* ---------- Windows that open over the page ---------- */

/** For each window open: what it put out of reach, and where the focus was. */
const open = new Map();

/**
 * Keeps the focus inside a window that covers the page: without this, Tab goes
 * through what is underneath, out of sight.
 */
export function holdFocus(element) {
  if (open.has(element)) return;
  const others = [...document.body.children].filter((x) => x !== element && !x.inert);
  open.set(element, { others, from: document.activeElement });
  for (const x of others) x.inert = true;
  element.tabIndex = -1;
  element.focus({ preventScroll: true });
}

/**
 * Gives the page back its focus, to where it was or to `target`. If that is no
 * longer on screen, to the contents.
 */
export function releaseFocus(element, target) {
  const held = open.get(element);
  if (!held) return;
  open.delete(element);
  for (const x of held.others) x.inert = false;
  const to = target ?? held.from;
  const usable = to?.isConnected && to !== document.body && to.checkVisibility();
  (usable ? to : document.getElementById('main')).focus({ preventScroll: !usable });
}

/** Whether the focus is on something of that element one can see. */
export function hasFocus(element) {
  const at = document.activeElement;
  return element.contains(at) && at.checkVisibility();
}

/* ---------- The grid of documents ---------- */

/** The card above or below another, the nearest there is. */
function cardInRow(cards, from, down) {
  const box = (c) => c.getBoundingClientRect();
  const here = box(from);
  const side = cards.filter((c) => (down ? box(c).top >= here.bottom : box(c).bottom <= here.top));
  if (side.length === 0) return null;
  const row = down ? box(side[0]).top : box(side.at(-1)).top;
  return side
    .filter((c) => Math.abs(box(c).top - row) < 4)
    .reduce((a, b) => (Math.abs(box(b).left - here.left) < Math.abs(box(a).left - here.left) ? b : a));
}

// The arrows move from one card to the next, and X ticks it.
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const card = e.target.closest?.('.doc');
  const cards = card ? [...card.parentElement.querySelectorAll(':scope > .doc')] : [];
  const at = cards.indexOf(card);
  if (at < 0) return;

  let to = null;
  switch (e.key) {
    case 'ArrowRight': to = cards[at + 1]; break;
    case 'ArrowLeft': to = cards[at - 1]; break;
    case 'ArrowDown': to = cardInRow(cards, card, true); break;
    case 'ArrowUp': to = cardInRow(cards, card, false); break;
    case 'x':
    case 'X':
      // With Shift, a range: like the click it stands for.
      card.querySelector('.doc-select')
        .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: e.shiftKey }));
      break;
    default: return;
  }
  e.preventDefault();
  to?.querySelector('.doc-open').focus();
});

/* ---------- The trees of the side browser ---------- */

/** What tells a button of the browser apart, to find it again once repainted. */
const ABOUT = ['unitExp', 'recordExp', 'century', 'placeExp', 'personExp', 'tagExp', 'tagToggle'];
const aboutOf = (el) => ABOUT.map((k) => el.dataset[k] ?? '').join('|') + el.id;

/** Repaints the browser without taking the focus away from where it was. */
export function repaint(container, html) {
  const at = document.activeElement;
  const about = container.contains(at) ? aboutOf(at) : null;
  container.innerHTML = html;
  if (about === null) return;
  [...container.querySelectorAll('button, input')].find((el) => aboutOf(el) === about)?.focus();
}

document.getElementById('skip').addEventListener('click', () => document.getElementById('main').focus());

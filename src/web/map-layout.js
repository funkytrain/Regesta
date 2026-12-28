/**
 * Where each thing goes in the map: the centre in the middle, what is next to
 * it in a column at each side, and what is beyond in the outer ones. In
 * columns, every name has a line to itself and none covers another.
 */

/** Left edge and width of each column, as percentages. */
export const COLUMNS = {
  outerLeft: [0, 18],
  innerLeft: [22, 18],
  center: [43, 14],
  innerRight: [60, 18],
  outerRight: [82, 18],
};
export const ROW = 72;
export const BOX = 60;

/**
 * Spreads the nodes over the columns. What is connected goes to the same side
 * and at a similar height, as far as both sides stay even.
 *
 * Returns the height, and the column and top of each node by its key.
 */
export function layout(nodes, lines) {
  const joined = new Map(nodes.map((n) => [n.key, new Set()]));
  for (const { from, to } of lines) {
    joined.get(from)?.add(to);
    joined.get(to)?.add(from);
  }
  const inner = nodes.filter((n) => n.ring === 1);
  const outer = nodes.filter((n) => n.ring === 2);

  const sides = { left: [], right: [] };
  const beyond = { left: new Set(), right: new Set() };
  const half = Math.ceil(inner.length / 2);
  for (const n of inner) {
    const theirs = [...joined.get(n.key)].filter((k) => outer.some((o) => o.key === k));
    const shared = (side) => theirs.filter((k) => beyond[side].has(k)).length;
    let side = shared('left') >= shared('right') ? 'left' : 'right';
    if (sides[side].length >= half) side = side === 'left' ? 'right' : 'left';
    sides[side].push(n);
    for (const k of theirs) beyond[side].add(k);
  }

  const outerSides = { left: [], right: [] };
  const outerHalf = Math.ceil(outer.length / 2) + 1;
  for (const n of outer) {
    const near = (side) => sides[side].filter((i) => joined.get(n.key).has(i.key)).length;
    let side = near('left') >= near('right') ? 'left' : 'right';
    if (outerSides[side].length >= outerHalf) side = side === 'left' ? 'right' : 'left';
    outerSides[side].push(n);
  }

  const rows = Math.max(1, sides.left.length, sides.right.length, outerSides.left.length, outerSides.right.length);
  const height = rows * ROW;
  const at = new Map();
  const column = (list, name) => {
    const start = (height - list.length * ROW) / 2 + (ROW - BOX) / 2;
    list.forEach((n, i) => at.set(n.key, { column: name, top: start + i * ROW }));
  };
  column(sides.left, 'innerLeft');
  column(sides.right, 'innerRight');
  for (const side of ['left', 'right']) {
    // Beside those they are connected with, on average.
    const level = (n) => {
      const tops = [...joined.get(n.key)].flatMap((k) => (at.has(k) ? [at.get(k).top] : []));
      return tops.reduce((a, b) => a + b, 0) / (tops.length || 1);
    };
    const levels = new Map(outerSides[side].map((n) => [n.key, level(n)]));
    outerSides[side].sort((a, b) => levels.get(a.key) - levels.get(b.key));
  }
  column(outerSides.left, 'outerLeft');
  column(outerSides.right, 'outerRight');
  const center = nodes.find((n) => n.ring === 0);
  if (center) at.set(center.key, { column: 'center', top: (height - BOX) / 2 });
  return { height, at };
}

/** The curve between two things placed by layout(), x in percentages. */
export function curve(a, b) {
  const [ax, aw] = COLUMNS[a.column];
  const [bx, bw] = COLUMNS[b.column];
  const [x1, x2] = ax < bx ? [ax + aw, bx] : [ax, bx + bw];
  const [y1, y2] = [a.top + BOX / 2, b.top + BOX / 2];
  const mid = (x1 + x2) / 2;
  return `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
}

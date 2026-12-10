import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

/** What is typed must reach the server whatever the user does next. */

type Put = { url: string; body: Record<string, string>; keepalive: boolean };
type Saver = (
  url: string,
  field: string,
  value: string,
  then?: { saved?: (answer: unknown) => void; failed?: (e: Error) => void },
) => void;

let saveLater: Saver;
let saveNow: () => Promise<void>;
let sent: Put[];
let answer: () => Promise<unknown>;
const listeners: Record<string, (e: { preventDefault: () => void }) => void> = {};

const ok = async () => ({ ok: true, status: 200, json: async () => ({}) });
const fire = (name: string): boolean => {
  let held = false;
  listeners[name]!({ preventDefault: () => (held = true) });
  return held;
};
const settle = () => new Promise((r) => setImmediate(r));

before(async () => {
  const listen = (name: string, fn: (typeof listeners)[string]) => (listeners[name] = fn);
  Object.assign(globalThis, {
    window: { addEventListener: listen },
    document: { addEventListener: listen, hidden: true },
    fetch: (url: string, o: { body: string; keepalive: boolean }) => {
      sent.push({ url, body: JSON.parse(o.body), keepalive: o.keepalive });
      return answer();
    },
  });
  // @ts-expect-error: the interface has no types
  ({ saveLater, saveNow } = await import('../src/web/autosave.js'));
});

beforeEach(async () => {
  answer = ok;
  sent = [];
  await saveNow();
  sent = [];
});

describe('saving what is typed', () => {
  test('only the last of several keystrokes is sent', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    saveLater('/a', 'title', 'W');
    saveLater('/a', 'title', 'Wi');
    saveLater('/a', 'title', 'Will');
    t.mock.timers.tick(599);
    assert.equal(sent.length, 0);
    t.mock.timers.tick(1);
    assert.deepEqual(sent.map((s) => s.body), [{ title: 'Will' }]);
    await saveNow();
  });

  test('moving on to another record does not drop the one left behind', async () => {
    saveLater('/entry/1', 'folio', '1r');
    saveLater('/entry/2', 'folio', '2r');
    await saveNow();
    assert.deepEqual(
      sent.map((s) => [s.url, s.body.folio]),
      [['/entry/1', '1r'], ['/entry/2', '2r']],
    );
  });

  test('closing the tab sends it at once, and lets it go', () => {
    saveLater('/a', 'title', 'Will');
    const held = fire('beforeunload');
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.keepalive, true, 'the request outlives the page');
    assert.equal(held, false);
  });

  test('one too long to be sent like that asks before closing', async () => {
    saveLater('/a', 'transcription', 'ñ'.repeat(40_000));
    assert.equal(fire('beforeunload'), true);
    assert.equal(sent[0]!.keepalive, false);
    await saveNow();
    await settle();
    assert.equal(fire('beforeunload'), false, 'once saved, it no longer does');
  });

  test('a later value never arrives before an earlier one', async () => {
    let release = (): void => {};
    answer = () => new Promise((r) => (release = () => r({ ok: true, status: 200, json: async () => ({}) })));
    saveLater('/a', 'title', 'first');
    const one = saveNow();
    saveLater('/a', 'title', 'second');
    const two = saveNow();
    await settle();
    assert.equal(sent.length, 1);
    answer = ok;
    release();
    await Promise.all([one, two]);
    assert.deepEqual(sent.map((s) => s.body.title), ['first', 'second']);
  });

  test('if the server does not answer, it is tried again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const said: string[] = [];
    const then = { saved: () => said.push('saved'), failed: (e: Error) => said.push(e.message) };
    answer = async () => {
      throw new TypeError('fetch failed');
    };
    saveLater('/a', 'title', 'Will', then);
    await saveNow();
    assert.match(said[0]!, /Trying again/);
    assert.equal(fire('beforeunload'), true, 'it would be lost on closing now');

    await saveNow();
    answer = ok;
    t.mock.timers.tick(5000);
    await settle();
    await saveNow();
    assert.equal(said.at(-1), 'saved');
  });

  test('what the server refuses is not insisted on', async () => {
    const said: string[] = [];
    answer = async () => ({ ok: false, status: 400, json: async () => ({ error: 'Needs a title' }) });
    saveLater('/a', 'title', '', { failed: (e) => said.push(e.message) });
    await saveNow();
    await saveNow();
    assert.deepEqual(said, ['Needs a title']);
    assert.equal(sent.length, 1);
  });
});


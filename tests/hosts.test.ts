import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { declaredHosts, isAllowedHost, registerHostCheck } from '../src/server/hosts.ts';

/**
 * With no accounts, being on the local network is the only lock. A web page
 * can get round it by making its own domain resolve to the server, and the
 * Host header is what gives it away.
 */

const none = declaredHosts('');

describe('names the application answers to', () => {
  test('the usual ways to reach a home server need nothing', () => {
    for (const host of [
      'localhost:8080', '127.0.0.1:8080', '192.168.1.20:8080', '[::1]:8080', '[fe80::1]',
      'nas:8080', 'nas', 'NAS.local:8080', 'nas.lan', 'nas.home.arpa', 'nas.local.',
    ]) {
      assert.ok(isAllowedHost(host, none), host);
    }
  });

  test('a public domain is refused', () => {
    for (const host of [
      'evil.example', 'evil.example:8080', 'localhost.evil.example', '192.168.1.20.evil.example',
      'nas.local.evil.example', 'evillocal.example', 'notlocal.lan.example',
    ]) {
      assert.ok(!isAllowedHost(host, none), host);
    }
  });

  test('unless it is declared', () => {
    const declared = declaredHosts(' regesta.example.org , Other.example ');
    assert.ok(isAllowedHost('regesta.example.org', declared));
    assert.ok(isAllowedHost('OTHER.example:443', declared));
    assert.ok(!isAllowedHost('sub.regesta.example.org', declared));
    assert.ok(isAllowedHost('anything.example', declaredHosts('*')));
  });
});

test('what is asked under an unknown name never reaches the application', async () => {
  const app = Fastify({ logger: false });
  registerHostCheck(app, none);
  let reached = 0;
  app.post('/api/x', async () => ++reached);

  const ask = (host: string) =>
    app.inject({ method: 'POST', url: '/api/x', headers: { host } });

  const refused = await ask('evil.example');
  assert.equal(refused.statusCode, 403);
  assert.match(refused.json().error, /REGESTA_HOSTS/);
  assert.equal(reached, 0);

  assert.equal((await ask('nas:8080')).statusCode, 200);
  assert.equal(reached, 1);
  await app.close();
});

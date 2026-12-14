/**
 * Which names the application answers to.
 *
 * It has no accounts, so being on the local network is the only lock there is.
 * A web page open in a browser of that network can pick it: its own domain is
 * made to resolve to the server's address (DNS rebinding) and from then on the
 * browser lets it read and write here as if it were the application itself.
 * The trace it leaves is the Host header, which still carries that domain.
 *
 * A public domain is therefore refused unless it is declared in
 * REGESTA_HOSTS. The ways a home server is normally reached need nothing.
 */

import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';

/** Suffixes that only exist inside a private network: nobody can buy them. */
const PRIVATE_SUFFIXES = ['.local', '.localhost', '.lan', '.home.arpa', '.internal', '.localdomain'];

/** The name in a Host header, without the port. */
function hostName(header: string): string {
  const name = header.startsWith('[')
    ? header.slice(1, header.indexOf(']'))
    : header.replace(/:\d+$/, '');
  return name.toLowerCase().replace(/\.$/, '');
}

/** The names declared in REGESTA_HOSTS, separated by commas. '*' allows any. */
export function declaredHosts(value = process.env.REGESTA_HOSTS ?? ''): Set<string> {
  return new Set(value.split(',').map((h) => hostName(h.trim())).filter(Boolean));
}

export function isAllowedHost(header: string | undefined, declared: Set<string>): boolean {
  if (declared.has('*')) return true;
  // Browsers always send it; whatever does not is no browser to be tricked.
  if (!header) return true;

  const name = hostName(header);
  return (
    declared.has(name) ||
    isIP(name) !== 0 ||
    // 'localhost', 'nas', 'synology': a name with no dots is local.
    /^[a-z0-9_-]+$/.test(name) ||
    PRIVATE_SUFFIXES.some((s) => name.endsWith(s))
  );
}

/** Refuses, before anything else, what was asked under an unknown name. */
export function registerHostCheck(app: FastifyInstance, declared = declaredHosts()): void {
  app.addHook('onRequest', async (request, reply) => {
    if (isAllowedHost(request.headers.host, declared)) return;
    return reply.code(403).send({
      error:
        `Regesta does not answer to the name "${hostName(request.headers.host ?? '')}". ` +
        'If it is yours, add it to REGESTA_HOSTS and restart.',
    });
  });
}

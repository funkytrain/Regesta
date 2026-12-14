import { normalize, resolve, sep } from 'node:path';

/**
 * Checks that a path requested by the browser falls inside the permitted
 * folder. Without this, a request containing '..' could read any file on the
 * server: the application is for personal use, but it is exposed on the local
 * network.
 */
export function insideOf(base: string, candidate: string): string | null {
  const rootAbs = resolve(base);
  const target = resolve(rootAbs, normalize(candidate));
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) return null;
  return target;
}

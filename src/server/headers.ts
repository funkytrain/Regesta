/** What the browser is told it may do with the pages of the application. */

import type { FastifyInstance } from 'fastify';

/**
 * Everything comes from here and nowhere else: no script of another site, nor
 * one written into the page, would run even if it got as far as being there.
 */
const POLICY = [
  "default-src 'self'",
  // WebAssembly is how PDF.js decodes some of the images in a PDF.
  "script-src 'self' 'wasm-unsafe-eval'",
  // The interface sizes many things from the script.
  "style-src 'self' 'unsafe-inline'",
  // Embedded images of Word documents, and images binarised on the spot.
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook('onSend', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');

    // Saved web pages bring a stricter one of their own.
    const type = String(reply.getHeader('content-type') ?? '');
    if (type.startsWith('text/html') && !reply.hasHeader('content-security-policy')) {
      reply.header('content-security-policy', POLICY);
    }
  });
}

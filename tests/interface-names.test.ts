import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import ts from 'typescript';

/**
 * The interface is plain JavaScript that nobody compiles: a name that is not
 * imported, or that no longer exists, would only be noticed on pressing the
 * button that needs it.
 */
test('every name the interface uses exists', () => {
  const files = readdirSync('src/web').filter((f) => f.endsWith('.js')).map((f) => `src/web/${f}`);
  const program = ts.createProgram(files, {
    allowJs: true, checkJs: true, noEmit: true, types: [],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  });
  // No such name, no such module, not exported by it, and writing to an import.
  const WRONG = new Set([2304, 2305, 2307, 2459, 2552, 2588, 2632, 2724, 18004]);
  const found = files.flatMap((f) =>
    program.getSemanticDiagnostics(program.getSourceFile(f))
      .filter((d) => WRONG.has(d.code))
      // What is served from node_modules is not among them.
      .filter((d) => !ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("'/vendor/"))
      .map((d) => `${f}:${d.file!.getLineAndCharacterOfPosition(d.start!).line + 1} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`));
  assert.deepEqual(found, []);
});

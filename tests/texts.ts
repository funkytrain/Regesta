/** The texts of the interface, as they are in the code: in English. */

import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function walk(file: string, visit: (node: ts.Node) => void): void {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const go = (node: ts.Node): void => {
    visit(node);
    ts.forEachChild(node, go);
  };
  go(source);
}

/** What is said through tr() and plural(). */
export function saidByTheCode(): Set<string> {
  const texts = new Set<string>();
  for (const f of readdirSync('src/web').filter((f) => f.endsWith('.js'))) {
    walk(`src/web/${f}`, (node) => {
      if (!ts.isCallExpression(node)) return;
      const name = node.expression.getText();
      const said = name === 'tr' ? node.arguments.slice(0, 1) : name === 'plural' ? node.arguments.slice(1, 3) : [];
      for (const x of said) {
        if (ts.isNoSubstitutionTemplateLiteral(x)) texts.add(oneLine(x.text));
        else if (ts.isStringLiteral(x)) texts.add(x.text);
      }
    });
  }
  return texts;
}

/** What the page comes written with. */
export function saidByThePage(): Set<string> {
  const html = readFileSync('src/web/index.html', 'utf8').replace(/^[\s\S]*<body>|<!--[\s\S]*?-->/g, '');
  const texts = new Set<string>();
  for (const [, text, value] of html.matchAll(/>([^<]+)<|\b(?:title|placeholder|aria-label)="([^"]+)"/g)) {
    const said = oneLine(text ?? value!);
    if (/\p{L}{2}/u.test(said)) texts.add(said);
  }
  return texts;
}

/** The errors the server answers with, except those that name something. */
export function saidByTheServer(): Set<string> {
  const texts = new Set<string>();
  for (const f of readdirSync('src/server').filter((f) => f.endsWith('.ts'))) {
    walk(`src/server/${f}`, (node) => {
      if (
        ts.isPropertyAssignment(node) &&
        node.name.getText() === 'error' &&
        ts.isStringLiteral(node.initializer)
      ) {
        texts.add(node.initializer.text);
      }
    });
  }
  return texts;
}

/** Any text in the code: some are said through a variable, such as the events of Gramps. */
export function everyString(): Set<string> {
  const texts = new Set<string>();
  for (const dir of ['src/server', 'src/web']) {
    for (const f of readdirSync(dir).filter((f) => /\.(ts|js)$/.test(f))) {
      walk(`${dir}/${f}`, (node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) texts.add(oneLine(node.text));
        if (ts.isPropertyAssignment(node)) texts.add(node.name.getText());
      });
    }
  }
  return texts;
}

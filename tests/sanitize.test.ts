import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { sanitizeHtml } from '../src/server/sanitize.ts';

/**
 * The HTML produced by converting a .docx is inserted into the page. A .docx
 * is a file that may come from anywhere -- a download, an email -- so its
 * content is treated as untrusted even though the converter does not emit
 * scripts of its own.
 */

describe('limpieza del HTML convertido', () => {
  test('conserva la estructura que da sentido al document', () => {
    const input = '<p>Visita al <strong>Archivo de Orihuela</strong></p><ul><li>QL 1566-1583</li></ul>';
    assert.equal(sanitizeHtml(input), input);
  });

  test('conserva las tablas, que son lo que llevan los planes de visita', () => {
    const input = '<table><tr><th>Libro</th><td>QL 1566</td></tr></table>';
    assert.equal(sanitizeHtml(input), input);
  });

  test('elimina los guiones con su contenido', () => {
    const output = sanitizeHtml('<p>Before</p><script>alert(1)</script><p>After</p>');
    assert.equal(output, '<p>Before</p><p>After</p>');
    assert.ok(!output.includes('alert'));
  });

  test('elimina los marcos incrustados', () => {
    assert.equal(sanitizeHtml('<iframe src="http://ejemplo"></iframe><p>Texto</p>'), '<p>Texto</p>');
  });

  test('quita los manejadores de events de las tags permitidas', () => {
    const output = sanitizeHtml('<p onclick="algo()">Texto</p>');
    assert.equal(output, '<p>Texto</p>');
    assert.ok(!output.includes('onclick'));
  });

  test('quita los enlaces, que en un document del archivo no aportan', () => {
    // They are not on the allowed list: their content is kept, the tag is
    // not.
    assert.equal(sanitizeHtml('<p>See <a href="javascript:something()">here</a></p>'), '<p>See here</p>');
  });

  test('keeps embedded images as inline data', () => {
    const input = '<img src="data:image/png;base64,iVBORw0KGgo=" />';
    assert.equal(sanitizeHtml(input), '<img src="data:image/png;base64,iVBORw0KGgo=" alt="">');
  });

  test('descarta una imagen que apunte a un servidor externo', () => {
    // An external address would leak to that server the fact that the
    // document is being read.
    assert.equal(sanitizeHtml('<img src="https://rastreador.example/pixel.png">'), '');
  });

  test('descarta una imagen cuyo origen no sea una imagen', () => {
    assert.equal(sanitizeHtml('<img src="data:text/html;base64,PHNjcmlwdD4=">'), '');
  });

  test('lets no tag through in disguise', () => {
    // Each of these was, or could be, a tag for the browser and not for a
    // filter that looks for them one by one.
    for (const input of [
      '<svg/onload=alert(1)>',
      '<img src=x onerror=alert(1)>',
      '<img/src="x"/onerror=alert(1)>',
      '<scr<script>ipt>alert(1)</script>',
      '<<script>alert(1)//<</script>',
      '<p title=">"><img src=x onerror=alert(1)>">x</p>',
      '<p title=\'a>b\' onclick="x()">x</p>',
      '<img src="data:image/svg+xml;base64,PHN2Zz4=">',
      '<img src="data:image/png;base64,AAAA" onerror="x()">',
      '<iframe src=x>',
      '<!--><img src=x onerror=alert(1)>-->',
      '<p<img src=x onerror=x()>',
      '<a href="x"',
      '<p',
    ]) {
      const left = sanitizeHtml(input)
        .replace(/<\/?(p|b|i|br)>/g, '')
        .replace(/<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="">/g, '');
      assert.ok(!left.includes('<'), `${input} -> ${sanitizeHtml(input)}`);
    }
  });

  test('text that happens to have a < in it can still be read', () => {
    assert.equal(sanitizeHtml('<p>3 < 4 &amp; 5 > 2</p>'), '<p>3 &lt; 4 &amp; 5 > 2</p>');
    assert.equal(sanitizeHtml('<p>age &lt; 7</p>'), '<p>age &lt; 7</p>');
  });

  test('keeps an attribute with a > inside from cutting the tag short', () => {
    assert.equal(sanitizeHtml('<td title="a > b">x</td>'), '<td>x</td>');
  });
});

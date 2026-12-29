import assert from 'node:assert/strict';
import test from 'node:test';
import { browserUrl } from '../../shared/browser/browserContract.ts';

test('URL вкладки допускает только абсолютные HTTP(S) без данных входа', () => {
  assert.equal(browserUrl('https://пример.рф'), 'https://xn--e1afmkfd.xn--p1ai/');
  assert.equal(browserUrl('http://127.0.0.1:5173'), 'http://127.0.0.1:5173/');
  assert.equal(browserUrl('http://[::1]:5191/a#b'), 'http://[::1]:5191/a#b');

  for (const value of ['javascript:1', 'file:///tmp/a', 'https://u:p@a.test', '//a.test', 'x\n']) {
    assert.throws(() => browserUrl(value), { message: 'invalid_browser_url' });
  }
});

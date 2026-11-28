import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { ensureTestDeepSeekBinary } from '../helpers/deepseekBinary.mts';
import { retentionFixture } from '../helpers/deepseekRetentionFixture.mts';

test('HB-EXPLICIT: выбранные binary и cache проходят metadata и полный verify', async (t) => {
  const box = await retentionFixture(t);
  const result = await ensureTestDeepSeekBinary();
  const calls = (await fs.readFile(box.calls, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));

  assert.equal(result.binary, box.binary);
  assert.equal(result.cacheDir, box.cache);
  assert.deepEqual(result.info, box.info);
  assert.deepEqual(calls.map((call) => call.args), [
    ['--runtime-info', '--json'],
    ['--cache-dir', box.cache, '--verify', '--json'],
  ]);
});

for (const control of [{ packageId: 'f'.repeat(64) }, { verified: false }, { exit: 9 }]) {
  test(`HB-VERIFY: отказ integrity ${JSON.stringify(control)} отклоняет подготовку`, async (t) => {
    const box = await retentionFixture(t);

    await fs.writeFile(box.control, JSON.stringify(control));
    await assert.rejects(ensureTestDeepSeekBinary());
  });
}

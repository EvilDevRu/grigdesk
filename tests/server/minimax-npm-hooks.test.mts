import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  assertReviewedNpmHooks,
  inspectNpmGraph,
} from '../../server/src/lib/providerInstall/npmGraph.ts';
import reviewed from '../../server/src/lib/providerInstall/npmReviewedHooks.json' with { type: 'json' };
import { verifyMinimaxNpmHooks } from './helpers/minimaxNpmHooks.mts';

const SPECS = ['@minimax-ai/code@0.8.8', 'better-sqlite3@12.11.1'];
const TAMPERED = 'изменённые байты';

// Находит проверенную запись по спецификации «имя@версия».
function profileOf(spec: string) {
  const at = spec.lastIndexOf('@');

  return reviewed.find((item) => item.name === spec.slice(0, at)
    && item.reviewedVersion === spec.slice(at + 1));
}

// Граф подготовленного пакета → пропускной пункт: обёртка держит обе асинхронные
// ступени внутри одного промиса для assert.rejects.
function gateOf(root: string) {
  return inspectNpmGraph(root).then((graph) => assertReviewedNpmHooks(graph));
}

// Собирает на диске каталог пакета с заданным содержимым файлов хуков: манифест
// берёт lifecycle из профиля, поэтому гейт проверяет именно байты файлов.
async function packageFixture(t: TestContext, spec: string, files: Record<string, string>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-minimax-hooks-'));
  const at = spec.lastIndexOf('@');
  const profile = profileOf(spec);

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.ok(profile, `нет профиля ${spec}`);
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: spec.slice(0, at),
    version: spec.slice(at + 1),
    scripts: profile.lifecycle,
  }));

  for (const [file, bytes] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), bytes);
  }

  return root;
}

test('профили MiniMax закреплены за точными версиями пакета и его native-зависимости', () => {
  for (const spec of SPECS) {
    const profile = profileOf(spec);

    assert.ok(profile, `нет профиля ${spec}`);
    assert.match(String(profile.integrity), /^sha512-[A-Za-z0-9+/=]+$/u);

    for (const hash of Object.values(profile.files)) {
      assert.match(hash, /^[0-9a-f]{64}$/u);
    }
  }

  assert.deepEqual(profileOf(SPECS[0]!)?.lifecycle, {
    postinstall: 'node ./verify-native-install.mjs',
  });
  assert.deepEqual(profileOf(SPECS[1]!)?.lifecycle, {
    install: 'prebuild-install || node-gyp rebuild --release',
  });
  assert.equal(Object.hasOwn(profileOf(SPECS[1]!)!.files, 'binding.gyp'), true);
});

test('изменённый байт хука закрывает установку обоих пакетов MiniMax', async (t) => {
  for (const spec of SPECS) {
    const files = Object.fromEntries(
      Object.keys(profileOf(spec)?.files || {}).map((file) => [file, TAMPERED]),
    );
    const root = await packageFixture(t, spec, files);

    await assert.rejects(() => gateOf(root), { code: 'installer_strategy_unverified' });
  }
});

test('живая сверка: тарболы реестра совпадают с профилями MiniMax', {
  skip: process.env.GRIGDESK_LIVE_NPM_HOOKS !== '1',
}, async () => {
  assert.deepEqual(await verifyMinimaxNpmHooks(SPECS), []);
});

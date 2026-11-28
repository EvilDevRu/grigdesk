import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';

import { fixtureGo } from '../helpers/goBuildFixture.mts';
import { fixture } from '../server/helpers/ctlBuildFixture.js';

const execute = promisify(execFile);
const pinned = 'v0.2.0';

/**
 * Собранный Go CLI запускает обычный путь источников в изолированном checkout.
 * Сеть заменена скриптом загрузки, который оставляет отпечаток argv и файл кандидата.
 */
async function harnessFixture(t: TestContext) {
  const box = await fixture(t, { binary: false });
  const executable = fixtureGo('grigdesk-ctl');
  const fetchScript = path.join(box.root, 'server/scripts/fetchDeepSeekRelease.mts');
  const record = path.join(box.env.HOME, 'download.json');
  const cache = path.join(box.env.XDG_CACHE_HOME, 'grigdesk/deepseek-downloads');

  await fs.mkdir(path.dirname(fetchScript), { recursive: true });
  await fs.writeFile(path.join(box.root, 'VERSION'), '0.2.0\n');
  await fs.mkdir(box.env.GRIGDESK_HOME);
  await fs.writeFile(path.join(box.env.GRIGDESK_HOME, '.env'), 'GRIGDESK_GLM_API_MODE=coding-plan\n');
  await fs.writeFile(path.join(box.root, 'server/deepseek-distribution.json'), JSON.stringify({
    format: 1,
    repository: 'EvilDevRu/grigdesk-dsh',
    tag: pinned,
  }));
  await fs.writeFile(fetchScript, [
    'import fs from "node:fs";',
    'import path from "node:path";',
    'const args = process.argv.slice(2);',
    `fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(args));`,
    'if (process.env.FIXTURE_DOWNLOAD_FAIL) process.exit(7);',
    'fs.writeFileSync(path.join(args[3], "deepseek"), "fixture");',
  ].join('\n'));

  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) => execute(executable, args, {
    cwd: '/',
    env: { ...box.env, GRIGDESK_CTL_CHECKOUT_ROOT: box.root, ...extra },
  });

  return { ...box, cache, record, run };
}

test('Go ctl ставит закреплённый выпуск, передаёт режим потребителя и удаляет staging', async (t) => {
  const box = await harnessFixture(t);
  const result = await box.run(['deepseek', 'install', '--yes']);
  const [tagFlag, tag, outFlag, stage] = JSON.parse(await fs.readFile(box.record, 'utf8'));
  const target = path.join(box.root, 'bin/deepseek');
  const installs = (await box.calls()).filter((call) => call.args.includes('deepseek:install'));

  assert.equal(tagFlag, '--tag');
  assert.equal(tag, pinned);
  assert.equal(outFlag, '--out-dir');
  assert.equal(path.dirname(stage), box.cache);
  assert.deepEqual(await fs.readdir(box.cache), []);
  assert.deepEqual(installs.map(({ args }) => args.slice(args.indexOf('--binary'))), [[
    '--binary', path.join(stage, 'deepseek'),
    '--target', target,
    '--host-contract', path.join(box.root, 'server/deepseek-host-contract.json'),
    '--releases-dir', path.join(box.env.GRIGDESK_HOME, 'runtimes/deepseek/releases'),
    '--glm-mode', 'coding-plan',
  ]]);
  assert.match(result.stdout, /DeepSeek Harness установлен/u);
});

test('Go ctl проверяет флаги до сети, latest передаётся как есть, отказ не оставляет staging', async (t) => {
  const box = await harnessFixture(t);

  await assert.rejects(box.run(['deepseek', 'install']), { code: 2 });
  await assert.rejects(box.run(['deepseek', 'install', '--tag', '../wrong', '--yes']), { code: 2 });
  await assert.rejects(box.run(['build', 'deepseek']), { code: 2 });
  await assert.rejects(fs.access(box.record), { code: 'ENOENT' });
  await assert.rejects(box.run(['deepseek', 'install', '--tag', 'latest', '--yes'], {
    FIXTURE_DOWNLOAD_FAIL: '1',
  }), { code: 7 });
  assert.equal(JSON.parse(await fs.readFile(box.record, 'utf8'))[1], 'latest');
  assert.deepEqual(await fs.readdir(box.cache), []);
  assert.deepEqual(await box.calls(), []);
});

test('Go ctl prune обходит загрузку и использует потребительский runtime', async (t) => {
  const box = await harnessFixture(t);

  await box.run(['deepseek', 'prune']);
  await assert.rejects(fs.access(box.record), { code: 'ENOENT' });
  assert.deepEqual((await box.calls()).map(({ args }) => args), [[
    '--prefix', path.join(box.root, 'server'), 'run', '--silent', 'deepseek:prune', '--',
    '--cache-dir', path.join(box.env.GRIGDESK_HOME, 'runtimes/deepseek'),
  ]]);
});

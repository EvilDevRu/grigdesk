import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { buildHelper } from '../../server/scripts/sea/helpers.mts';
import { helperCommand } from '../../server/src/lib/runtimePaths.ts';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Нужный пакет есть только в реестре области из npmrc. Версии с двумя
 * разными суффиксами сборки дают неоднозначный ответ на точный запрос npm view.
 */
async function localRegistry(t, name) {
  const requests = [];
  const versions = {};

  for (const [version, hash] of [
    ['1.0.0', 'YQ=='],
    ['2.0.0', 'Yg=='],
    ['3.0.0+a', 'Yw=='],
    ['3.0.0+b', 'ZA=='],
  ]) {
    versions[version] = {
      name,
      version,
      dist: { integrity: 'sha512-' + hash },
    };
  }

  const server = createServer((request, response) => {
    requests.push(request.url);
    response.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=3600',
    });
    response.end(JSON.stringify({
      name,
      versions,
      'dist-tags': { latest: '2.0.0' },
    }));
  });

  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return { requests, url: `http://127.0.0.1:${server.address().port}/` };
}

test('выбранный npm и собранный helper используют один кэш и реестр без повторного запроса',
  async (t) => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'npm graph '));
    const cache = path.join(home, 'inspection cache');
    const file = path.join(home, 'pairs.json');
    const npm = path.join(path.dirname(process.execPath), 'npm');
    const name = '@fixture/cli';
    const { requests, url } = await localRegistry(t, name);
    const env = {
      HOME: home,
      PATH: path.dirname(process.execPath),
      npm_config_registry: url + 'default/',
      npm_config_cache: path.join(home, 'other-cache'),
      npm_config_userconfig: path.join(home, 'fixture.npmrc'),
      npm_config_globalconfig: path.join(home, 'empty.npmrc'),
      npm_config_update_notifier: 'false',
      npm_config_fetch_retries: '0',
    };
    const options = {
      cwd: home,
      env,
      timeout: 15_000,
    };

    t.after(() => rm(home, { recursive: true, force: true }));
    await writeFile(env.npm_config_userconfig, '@fixture:registry=' + url + 'scoped/\n');
    await run(process.execPath, [
      npm, 'view', name + '@1.0.0', 'dist.integrity', '--json', '--cache', cache,
    ], options);
    assert.equal(requests.length, 1);
    assert.match(requests[0], /^\/scoped\//u);

    const id = 'npm-graph-integrity';
    const bundled = await buildHelper({
      id,
      root,
      manifestPath: path.join(root, 'server/build/helpers.json'),
      workDir: path.join(home, 'build'),
      outDir: path.join(home, 'helpers'),
    });
    const [source] = helperCommand(id, []).args;

    await writeFile(file, JSON.stringify([[name, '2.0.0'], [name, '1.0.0'], [name, '2.0.0']]));

    for (const entry of [source, bundled.file]) {
      const { stdout } = await run(process.execPath, [entry, npm, cache, file], options);

      assert.deepEqual(JSON.parse(stdout), ['sha512-Yg==', 'sha512-YQ==', 'sha512-Yg==']);
    }

    for (const invalid of [[name, '3.0.0+a'], [name, '*'], ['@fixture/absent', '1.0.0']]) {
      await writeFile(file, JSON.stringify([[name, '2.0.0'], invalid]));
      await assert.rejects(run(process.execPath, [source, npm, cache, file], options), {
        code: 1,
        stdout: '',
        stderr: '',
      });
    }

    assert.equal(requests.length, 1);
  });

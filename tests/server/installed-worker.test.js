import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';

import { installedFixture, pinnedKeyHook } from '../helpers/installedUpdateFixture.mjs';
import { readUpdateProcess } from '../../shared/node/updateProcessOwner.ts';
import { updateProcessAlive } from '../../shared/node/installedServer.ts';

const repository = path.resolve(import.meta.dirname, '../..');

/**
 * Ожидание ограничено сроком и не подменяет completed готовым ответом.
 * Читает journal настоящего worker, который переживает завершение main.
 */
async function waitJob(box, stage) {
  const deadline = Date.now() + 12000;

  while (Date.now() < deadline) {
    const job = await box.job();

    if (job?.stage === stage) {
      return job;
    }

    if (job?.error) {
      throw new Error(JSON.stringify(job.error));
    }

    await pause(40);
  }

  throw new Error(`Не достигнут ${stage}: ${JSON.stringify(await box.job())}`);
}

for (const mode of ['remote', 'server']) {
  test(`WORKER-SURVIVES/APP-REMOTE: ${mode}, main завершён, update продолжен`, async (t) => {
    const box = await installedFixture(t, { mode });
    const created = await box.create();

    await box.manager.prepare(created.id);

    const hook = await pinnedKeyHook(box.temporary, box.release.publicKeyPem);
    const script = path.join(box.temporary, 'lifecycle.mjs');
    const imports = (name) => JSON.stringify(path.join(repository, `shared/node/${name}.ts`));
    const worker = JSON.stringify(path.join(repository,
      'tests/fixtures/release-v2/installedUpdateWorker.ts'));
    const source = [
      `import { createUpdateHandoff, launchUpdateWorker, waitUpdateWorker,`,
      `  runInstalledUpdateWorker, writeDesktopBootProof } from ${worker};`,
      `import { readUpdateProcess } from ${imports('updateProcessOwner')};`,
      `import { readInstallationJson } from ${imports('installedLayout')};`,
      `const root = ${JSON.stringify(box.root)};`,
      `const jobId = ${JSON.stringify(created.id)};`,
      "const action = process.argv[2];",
      "if (action === 'main') {",
      `  const desktop = ${mode === 'remote'} ? await readUpdateProcess(process.pid) : undefined;`,
      '  const handoff = await createUpdateHandoff(root, jobId, {',
      `    desktop, stopLocal: ${mode === 'server'}, remoteApi: { major: 0, minor: 1 },`,
      '  });',
      '  await launchUpdateWorker(root, jobId);',
      `  await waitUpdateWorker(root, handoff, '${mode === 'remote' ? 'drained' : 'accepted'}');`,
      "  process.stdout.write('MAIN_DRAINED\\n');",
      "} else if (action === 'apply') {",
      '  await runInstalledUpdateWorker(root, jobId);',
      "} else if (action === 'launch' && process.argv[3] === 'desktop') {",
      `  await writeDesktopBootProof(root, ${JSON.stringify(box.release.identity)});`,
      '  setInterval(() => {}, 1000);',
      '} else { throw new Error("Неожиданное действие " + process.argv.slice(2)); }',
    ].join('\n');

    await fs.writeFile(script, source, { mode: 0o600 });

    const bin = path.join(box.temporary, 'bin');

    await fs.mkdir(bin, { mode: 0o700 });
    await fs.writeFile(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    await fs.writeFile(path.join(box.root, 'update/maintenance'), [
      '#!/bin/sh',
      `exec '${process.execPath}' --import '${hook}' '${script}' "$@"`,
    ].join('\n'), { mode: 0o700 });

    const child = spawn(process.execPath, ['--import', hook, script, 'main'], {
      env: {
        HOME: box.temporary,
        PATH: `${bin}:/usr/bin:/bin`,
        LANG: 'C.UTF-8',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];

    child.stdout.on('data', (bytes) => chunks.push(bytes));
    child.stderr.on('data', (bytes) => chunks.push(bytes));
    t.after(() => {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
      }
    });
    box.onCleanup(async () => {
      for (const name of ['desktop-boot.json', 'worker-process.json']) {
        const marker = await fs.readFile(path.join(box.root, 'update', name), 'utf8')
          .then(JSON.parse, () => null);

        if (marker?.process && await updateProcessAlive(marker.process)) {
          process.kill(marker.process.pid, 'SIGTERM');
        }
      }
    });

    const [code] = await once(child, 'exit');

    assert.equal(code, 0, Buffer.concat(chunks).toString());
    assert.match(Buffer.concat(chunks).toString(), /MAIN_DRAINED/);

    const job = await waitJob(box, mode === 'remote' ? 'completed' : 'applied_not_started');

    assert.deepEqual(await box.pointer(), job.target);
    assert.equal(job.scope, mode === 'remote' ? 'desktop' : 'server');

    if (mode === 'remote') {
      assert.equal(job.target.server, null);
    }

    await box.preserved();
  });
}

test('OWNER-RECHECK: настоящий PID с изменённым starttime не получает разрешения', async () => {
  const owner = await readUpdateProcess(process.pid);

  assert.equal(await updateProcessAlive(owner), true);
  assert.equal(await updateProcessAlive({ ...owner, starttime: '0' }), false);
  assert.equal(await updateProcessAlive({ ...owner, executable: '/чужой-процесс' }), false);
});

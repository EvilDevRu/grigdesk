import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { createHelpService } from '../../server/src/lib/help/service.ts';
import { resolveExternalRuntime } from '../../server/src/lib/providerInstall/npmEnvironment.ts';
import { resolveUserCliEnvironment } from '../../server/src/lib/providerInstall/userCliEnvironment.ts';
import { HELP_LOCALES } from '../../shared/help/helpContracts.ts';

const root = path.resolve(import.meta.dirname, '../..');

test('пробный сервер Android получает обе редакции справки без прочих документов', async (t) => {
  const runtime = await mkdtemp(path.join(tmpdir(), 'qt-probe-'));

  t.after(() => rm(runtime, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ['tools/android/probe-apk/build-server-bundle.mts', runtime], {
    cwd: root,
  });

  await access(path.join(runtime, 'server/src/lib/providerInstall/npmGraphIntegrity.mjs'));
  await access(path.join(runtime, 'server/scripts/externalCliLease.mts'));
  await access(path.join(runtime, 'server/scripts/glmToolPolicyHook.mts'));
  await access(path.join(runtime, 'server/src/lib/executors/work-mcp.js'));
  await access(path.join(runtime, 'server/src/lib/chat/permission-mcp.js'));

  // Проверяем реальные входы из архива, в том числе отказ неразбираемой команде.
  // Проверка запускается в пустой временной папке без данных рабочего проекта.
  const project = path.join(runtime, 'project');
  const instructions = path.join(runtime, 'server/scripts/deepseekInstructionsHook.mts');
  const policy = path.join(runtime, 'server/src/lib/executors/_direct-ssh-policy-hook.js');

  await mkdir(project);

  const run = promisify(execFile);
  const event = run(process.execPath, [instructions, '--root', project, '--cwd', project]);

  event.child.stdin!.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit' }));
  assert.equal(JSON.parse((await event).stdout).hookSpecificOutput.hookEventName, 'UserPromptSubmit');

  const invalid = run(process.execPath, [policy]);

  invalid.child.stdin!.end('invalid');
  assert.equal(JSON.parse((await invalid).stdout).hookSpecificOutput.permissionDecision, 'deny');

  const source = createHelpService({ root, kind: 'source' });
  const packaged = createHelpService({ root: runtime, kind: 'source' });
  const guide = path.join(runtime, 'docs/grigdesk/guide');

  assert.deepEqual((await readdir(guide)).sort(), [...HELP_LOCALES].sort());

  for (const locale of HELP_LOCALES) {
    const actual = await packaged.bundle(locale);

    assert.equal(actual.revision, (await source.bundle(locale)).revision);
    assert.ok(actual.articles.some(({ id }) => id === 'installation'));
  }
});

test('Android использует Node службы и npm из архива без login shell', async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const home = await mkdtemp(path.join(tmpdir(), 'probe-npm-'));
  const runtimeRoot = path.join(home, 'runtime');
  const roots = {
    dataHome: path.join(home, 'grigdesk'),
    runtimeRoot,
    installationRoot: runtimeRoot,
  };
  const env = {
    HOME: home,
    PATH: '/system/bin',
    NODE_OPTIONS: 'forbidden',
  };

  t.after(() => rm(home, { recursive: true, force: true }));
  t.after(() => Object.defineProperty(process, 'platform', descriptor));
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'android' });

  const shell = await resolveUserCliEnvironment({
    env,
    cliName: 'codex',
    roots,
    scratch: home,
  });
  const input = {
    env: shell.env,
    home,
    roots,
  };

  assert.equal(shell.env.NODE_OPTIONS, undefined);
  assert.ok(shell.env.PATH?.split(':').includes(path.join(home, '.local/bin')));
  assert.equal(shell.env, shell.loginEnv);

  const fallback = await resolveUserCliEnvironment({
    env: { HOME: home },
    cliName: 'codex',
    roots,
    scratch: home,
  });

  assert.equal(fallback.env.PATH, `/system/bin:${path.join(home, '.local/bin')}`);
  await assert.rejects(resolveExternalRuntime(input), { code: 'npm_missing' });

  const cli = path.join(runtimeRoot, 'npm/bin/npm-cli.js');

  await mkdir(path.dirname(cli), { recursive: true });
  await writeFile(cli, 'console.log(process.argv[2])', { mode: 0o600 });

  const runtime = await resolveExternalRuntime(input);

  assert.equal(runtime.node, process.execPath);
  assert.equal(runtime.npm, cli);
  assert.equal(runtime.packaged, true);
  assert.equal(runtime.env.npm_config_prefix, path.join(home, '.local'));
  assert.equal(runtime.env.npm_config_script_shell, '/system/bin/sh');
  assert.equal(shell.env.npm_config_prefix, undefined);
});

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import { binarySmokeEnvironment } from '../../../server/scripts/binary/smoke.mts';
import { prepareServerBinary, releaseServerPreparation } from '../../../shared/node/serverBinaryRuntime.ts';
import type { PreparedServerRuntime } from '../../../shared/node/serverBinaryRuntime.ts';

const binary = process.env.GRIGDESK_TEST_SERVER_BINARY;
const endpoint = '/api/chat/store/chat/fixture';

/**
 * Порты выбираются на loopback. Проверки обращаются только к процессу
 * с одноразовым ключом своего временного каталога данных.
 */
async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');

  await once(socket, 'listening');

  const address = socket.address();

  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done) => socket.close(() => done()));

  return address.port;
}

/**
 * Собранный helper должен находить worker в своём пакете, включая
 * случай пустого PATH. Отчёт проверяем на однократное исполнение main.
 */
function runHelper(runtime: PreparedServerRuntime, env: NodeJS.ProcessEnv, ...args: string[]) {
  const script = path.join(runtime.root, 'server/runtime/helpers/chat-storage.mjs');
  const result = spawnSync(runtime.node, [script, ...args], {
    cwd: '/',
    encoding: 'utf8',
    env,
    timeout: 30000,
  });

  assert.equal(result.status, 0, result.stderr + result.stdout);

  return JSON.parse(result.stdout);
}

/**
 * Второе устройство держит настоящий HTTP-поток до фиксации правки.
 * На проводе ждём только карточку с новой версией. Граница сообщения
 * SSE может не совпадать с границей фрагмента, который вернул fetch.
 */
async function changeDraft(url: string, headers: Record<string, string>) {
  const events = await fetch(new URL('/api/events', url), {
    headers,
    signal: AbortSignal.timeout(8000),
  });

  assert.equal(events.status, 200);
  assert.match(events.headers.get('content-type') || '', /text\/event-stream/);

  const reader = events.body!.getReader();
  const decoder = new TextDecoder();
  let wire = '';

  try {
    const patch = await fetch(url, {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ patch: { draft: 'После переноса' } }),
    });

    assert.equal(patch.status, 200);

    const data = await patch.json() as { head: { version: string } };

    for (;;) {
      const part = await reader.read();

      assert.equal(part.done, false);
      wire += decoder.decode(part.value, { stream: true });

      const event = wire.match(/event: chat-store\ndata: ([^\n]+)\n\n/);

      if (event) {
        const { id, version, head } = JSON.parse(event[1]!);

        assert.equal(id, 'fixture');
        assert.equal(version, data.head.version);
        assert.equal(head.version, version);
        assert.equal(head.hasDraft, true);
        assert.equal('messages' in head, false);

        return;
      }

      assert.ok(wire.length < 65536);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * Сервер получает изолированное окружение E0 и пустой путь к системному Node.
 * Вызовы чтения и записи проходят через штатные проверку доступа и HTTP.
 */
async function exercise(file: string, env: NodeJS.ProcessEnv, runtime: PreparedServerRuntime) {
  const child = spawn(file, ['--expect-package-id', runtime.packageId], {
    cwd: '/',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 45000);
  const url = `http://127.0.0.1:${env.GRIGDESK_PORT}${endpoint}`;
  let log = '';

  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      log = (log + chunk).slice(-4096);
    });
  }

  try {
    const until = Date.now() + 30000;

    while (Date.now() < until && child.exitCode === null && child.signalCode === null) {
      const token = (await readFile(env.GRIGDESK_CLI_TOKEN_PATH!, 'utf8').catch(() => '')).trim();

      if (!token) {
        await pause(40);
        continue;
      }

      const headers = { 'x-grigdesk-token': token };
      const response = await fetch(url + '?window=1&limit=1', {
        headers,
        signal: AbortSignal.timeout(2000),
      }).catch(() => null);

      if (!response) {
        await pause(40);
        continue;
      }

      assert.equal(response.status, 200);

      const page = await response.json() as {
        chat: { messages: { text: string }[] };
        window: { before: string };
      };

      assert.equal(page.chat.messages.length, 1);
      assert.equal(page.chat.messages[0]?.text, 'Последнее');
      assert.ok(page.window.before);

      await changeDraft(url, headers);

      const before = encodeURIComponent(page.window.before);
      const older = await fetch(url + '?window=1&before=' + before, { headers });

      assert.equal(older.status, 200);
      assert.match(await older.text(), /Первое/);
      child.kill('SIGTERM');
      assert.equal((await exited)[0], 0, log);

      return;
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }

    await exited;
    clearTimeout(timeout);
  }

  assert.fail('Нет ответа синтетического сервера\n' + log);
}

test('ELF переносит архив, выдаёт окно, меняет черновик и сохраняет изменение при откате', {
  timeout: 120000,
  skip: !binary,
}, async (t) => {
  assert.ok(binary && path.isAbsolute(binary));

  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'history-elf-'));
  const file = path.join(root, 'I with spaces/bin/grigdesk-server');
  const home = path.join(root, 'data');
  const chats = path.join(home, 'chats');
  const dir = path.join(chats, '2026-03');
  const saved = path.join(root, 'backup');
  const out = path.join(root, 'export legacy');
  const env = binarySmokeEnvironment(root, home, await freePort(), await freePort());
  const mask = process.umask(0o077);
  const messages = [{ role: 'user', text: 'Первое' }, { role: 'assistant', text: 'Последнее' }];

  t.after(async () => {
    process.umask(mask);
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(env.HOME!);
  await mkdir(path.dirname(file), { recursive: true });
  await copyFile(binary, file);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'fixture.json'), JSON.stringify({ id: 'fixture', messages }));

  const runtime = await prepareServerBinary(file, { home });

  try {
    const cli = (op: string, source = chats, ...opts: string[]) =>
      runHelper(runtime, env, op, '--chats-dir', source, ...opts);

    assert.equal(cli('dry-run').report.files, 1);
    assert.equal(cli('migrate').verified.messages, 2);
    await exercise(file, env, runtime);
    assert.equal(cli('backup', chats, '--out', saved).verified.chats, 1);
    assert.equal(cli('verify', saved).verified.messages, 2);
    assert.equal(cli('export', saved, '--out', out).verified.chats, 1);

    const data = JSON.parse(await readFile(path.join(out, '2026-03/fixture.json'), 'utf8'));

    assert.deepEqual(data.messages, messages);
    assert.equal(data.draft, 'После переноса');
  } finally {
    await releaseServerPreparation(file, {
      home,
      token: runtime.preparationToken,
      packageId: runtime.packageId,
    });
  }
});

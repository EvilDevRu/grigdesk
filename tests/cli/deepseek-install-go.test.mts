import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';

import { fixtureGo } from '../helpers/goBuildFixture.mts';
import { fixture } from '../server/helpers/ctlBuildFixture.js';

const execute = promisify(execFile);
const route = '/api/providers/installations/v2';
const command = 'npm i -g @grigdesk/dsh@1.2.3';

/**
 * Go CLI получает короткую сессию и обращается к тому же API, что карточка.
 * HTTP-фикстура сохраняет форму запросов и управляет завершением задания.
 */
async function harnessFixture(t: TestContext, failure?: 'job' | 'prepare-code' | 'job-code') {
  const fail = failure === 'job' || failure === 'job-code';
  const box = await fixture(t, { binary: false });
  const executable = fixtureGo('grigdesk-ctl');
  const windowKey = path.join(box.env.HOME, 'window-key');
  const calls: {
    url?: string;
    body: unknown;
    cookie?: string;
  }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) {
      chunks.push(chunk);
    }

    calls.push({
      url: request.url,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null,
      ...(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
    });
    response.setHeader('content-type', 'application/json');

    if (request.url === '/api/auth/window-session?short=1') {
      assert.equal(request.headers['x-grigdesk-window-key'], 'fixture-key');
      response.setHeader('set-cookie', 'fixture=session; HttpOnly');
      response.end('{}');
    } else if (request.url === `${route}/deepseek/install/prepare`) {
      if (failure === 'prepare-code') {
        response.statusCode = 409;
        response.end(JSON.stringify({ error: 'deepseek_glm_unadmitted', message: '' }));

        return;
      }

      response.end(JSON.stringify({ token: 'fixture-token', command }));
    } else if (request.url === `${route}/deepseek/install/start`) {
      response.statusCode = 202;
      response.end(JSON.stringify({ active: { id: 'job' } }));
    } else if (request.url === `${route}/current`) {
      const job = {
        id: 'job',
        status: fail ? 'failed' : 'succeeded',
        after: '1.2.3',
        error: failure === 'job-code' ? { code: 'deepseek_glm_unadmitted', message: '' }
          : fail ? { message: 'npm не завершился' } : null,
        warnings: fail ? [] : [{
          code: 'terminal_command_conflict',
          message: 'Команда qwen уже существует.',
        }],
      };

      response.end(JSON.stringify({ recent: { deepseek: job } }));
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const address = server.address();

  assert.ok(address && typeof address === 'object');
  await fs.writeFile(windowKey, 'fixture-key\n');
  await fs.writeFile(path.join(box.root, 'VERSION'), '0.2.0\n');

  const run = (args: string[]) => execute(executable, args, {
    cwd: '/',
    env: {
      ...box.env,
      LC_ALL: 'ru_RU.UTF-8',
      GRIGDESK_CTL_CHECKOUT_ROOT: box.root,
      GRIGDESK_WINDOW_KEY_PATH: windowKey,
      GRIGDESK_PORT: String(address.port),
    },
  });

  return {
    localCommands: box.calls,
    calls,
    run,
  };
}

test('Go ctl передаёт точный план серверу, ждёт результат и показывает предупреждения', async (t) => {
  const box = await harnessFixture(t);
  const result = await box.run(['deepseek', 'install', '--yes']);

  assert.deepEqual(box.calls, [
    { url: '/api/auth/window-session?short=1', body: null },
    {
      url: `${route}/deepseek/install/prepare`,
      body: { tag: 'latest' },
      cookie: 'fixture=session',
    },
    {
      url: `${route}/deepseek/install/start`,
      body: { preparationToken: 'fixture-token' },
      cookie: 'fixture=session',
    },
    {
      url: `${route}/current`,
      body: null,
      cookie: 'fixture=session',
    },
  ]);
  assert.match(result.stdout, /npm i -g @grigdesk\/dsh@1\.2\.3/u);
  assert.match(result.stdout, /Команда qwen уже существует/u);
  assert.match(result.stdout, /Установлен DeepSeek Harness 1\.2\.3/u);
  assert.deepEqual(await box.localCommands(), []);
});

test('Go ctl проверяет флаги до API и возвращает ошибку фонового задания', async (t) => {
  const box = await harnessFixture(t, 'job');

  await assert.rejects(box.run(['deepseek', 'install']), { code: 2 });
  await assert.rejects(box.run(['deepseek', 'install', '--tag', '../wrong', '--yes']), { code: 2 });
  assert.equal(box.calls.length, 0);
  await assert.rejects(box.run(['deepseek', 'install', '--tag', 'v1.2.3', '--yes']), {
    code: 1,
    stderr: /npm не завершился/u,
  });
  assert.deepEqual(box.calls[1]?.body, { tag: 'v1.2.3' });
});

for (const stage of ['prepare-code', 'job-code'] as const) {
  test(`Go ctl печатает код и локализованную причину при пустом message (${stage})`, async (t) => {
    const box = await harnessFixture(t, stage);

    await assert.rejects(box.run(['deepseek', 'install', '--yes']), {
      code: 1,
      stderr: /deepseek_glm_unadmitted — Выпуск Harness не допущен для настроенного режима GLM/u,
    });
  });
}

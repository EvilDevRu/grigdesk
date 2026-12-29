import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import { readTaskStatement } from '../../server/src/lib/trackers/taskDiscussion.ts';
import { isTaskSourceId } from '../../shared/tasks/taskReference.ts';
import { fixtureGo } from '../helpers/goBuildFixture.mts';
import { factoryLaunchFixture } from '../server/helpers/factoryLaunch.js';
import { controlDriver, taskSourceFixture } from '../server/helpers/trackerMulti.js';
import { runProcess, syntheticHome } from './helpers/processFixture.mts';
import { pipelineFixture } from './helpers/pipelineFixture.mts';

const source = 'fixture-a@' + 'a'.repeat(64);

test('PIPE-LAUNCH: явный источник и снимок доходят в один POST', async (t) => {
    const options = {

        profile: 'demo',
        catalogHash: 'b'.repeat(64),
        routes: ['feature']

    };
    const fx = await pipelineFixture(t, (seen, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(seen.method === 'GET' ? options : {
            ok: true, attempt: 'a_' + 'c'.repeat(32)
        }));
    });
    const read = await fx.run(['launch-options', '7', 'demo', source]);

    assert.equal(read.code, 0, read.stderr);

    const snapshot = JSON.parse(read.stdout);

    assert.deepEqual(snapshot.options, options);
    assert.match(snapshot.expectedLaunch, /^[a-f0-9]{64}$/u);

    const input = {
        profile: 'demo',
        route: 'feature',
        source,
        expectedCatalogHash: options.catalogHash,
        expectedLaunch: snapshot.expectedLaunch,
        description: 'Две строки\nВторая строка с emoji 🧩',
    };
    const started = await fx.run(['launch', '7'], input);

    assert.equal(started.code, 0, started.stderr);
    assert.equal(fx.requests.filter((row) => row.method === 'POST').length, 1);
    assert.deepEqual(JSON.parse(fx.requests.at(-1)!.body.toString()), input);
    assert.equal(fx.requests[0]!.url, '/api/tasks/7/launch-options?' + new URLSearchParams({
        profile: 'demo', source
    }));
});
test('PIPE-INPUT: повреждённый, слишком большой и неточный запуск не делает POST', async (t) => {
    const fx = await pipelineFixture(t, (_seen, response) => {
        response.end('{}');
    });
    const valid = {

        profile: 'demo',
        route: 'feature',
        source,

        expectedCatalogHash: 'b'.repeat(64),
        expectedLaunch: 'c'.repeat(64),

    };

    for (const input of ['{broken', 'null', '[]', '{"a":"' + 'x'.repeat(262144) + '"}', {
            ...valid, source: 'fixture-a'
        }, {
            ...valid, route: ''
        }, {
            ...valid, expectedLaunch: ''
        }, {
            ...valid, shell: 'echo forbidden'
        }]) {
        const result = await fx.run(['launch', '7'], input);

        assert.equal(result.code, 2);
        assert.equal(result.stdout, '');
    }

    assert.equal(fx.requests.length, 0);
});

test('PIPE-DISCUSSION: CLI передаёт версию карточки и критерии без копии текста', async (t) => {
  const fx = await pipelineFixture(t, (_seen, response) => {
    response.end('{"ok":true}');
  });
  const input = {
    profile: 'demo',
    route: 'feature',
    source,
    expectedCatalogHash: 'b'.repeat(64),
    expectedLaunch: 'c'.repeat(64),
    expectedTask: 'd'.repeat(64),
    acceptanceCriteria: ['По договорённости проверяем только телефон'],
  };
  const invalid = await fx.run(['launch', '7'], { ...input, title: 'Подмена' });

  assert.equal(invalid.code, 2);
  assert.equal(fx.requests.length, 0);

  const started = await fx.run(['launch', '7'], input);

  assert.equal(started.code, 0, started.stderr);
  assert.equal(fx.requests.length, 1);
  assert.deepEqual(JSON.parse(fx.requests[0]!.body.toString()), input);
});

test('PIPE-DISCUSSION: запуск через CLI из чата учитывает выключенный автостарт', async (t) => {
  const boards = await taskSourceFixture(t);
  const factory = await factoryLaunchFixture(t, {
    sourceFixture: boards,
    withAuth: true,
    pipelineAutoStart: false,
  });
  const owner = boards.a.source;

  assert.ok(isTaskSourceId(owner));
  await controlDriver(boards, 'fixture-a', { detail: { description: 'Проверить фильтры' } });

  const statement = await readTaskStatement(boards.tracker.forDriver('fixture-a'), owner, '42');
  const { home, data } = await syntheticHome();
  const url = await factory.app.listen({ host: '127.0.0.1', port: 0 });
  const env = {
    PATH: '',
    HOME: home,
    GRIGDESK_HOME: data,
    GRIGDESK_TOKEN: factory.auth.cliToken,
    GRIGDESK_URL: url,
  };
  const binary = fixtureGo('pipeline');
  const read = await runProcess(t, binary, ['launch-options', '42', 'demo', owner], { env });

  assert.equal(read.code, 0, read.stderr.toString());

  const { options, expectedLaunch } = JSON.parse(read.stdout.toString());

  assert.equal(options.autoStart, false);

  const input = {
    profile: options.profile,
    route: options.defaultRoute,
    source: owner,
    expectedTask: statement.expectedTask,
    expectedCatalogHash: options.catalogHash,
    expectedLaunch,
    acceptanceCriteria: ['Сохранить выбор'],
  };
  const result = await runProcess(t, binary, ['launch', '42'], { env, input: JSON.stringify(input) });

  assert.equal(result.code, 0, result.stderr.toString());
  assert.equal(JSON.parse(result.stdout.toString()).outcome, 'created');
  assert.match(await readFile(factory.systemdCalls, 'utf8'), /--hold-start/);
});

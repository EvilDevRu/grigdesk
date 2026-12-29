// Модалка запуска получает профили с опубликованным каталогом и может перечитать опции
// выбранного профиля. Выбранный fail-closed профиль остаётся видимым для объяснения
// ошибки; имя из query нельзя использовать как произвольный путь.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import factoryModule from '../../server/src/modules/factory/index.ts';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');

/**
 * Профили и каталог живут во временном корне, отдельно от установленного движка.
 * Для адресных сценариев подключаются два исполняемых драйвера с одинаковым номером.
 */
async function fixture(t, {
  sourceFixture = null,
  factoryProfile = '',
  twinProfile = false,
  legacy = null,
  routes = ['consilium-debug', 'feature'],
} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-launch-profiles-'));
  const profilesDir = path.join(root, 'profiles');
  const installed = ['project-alpha', 'project-beta', ...(twinProfile ? ['project-gamma'] : [])];
  await Promise.all(installed.map(
    (name) => mkdir(path.join(profilesDir, name), { recursive: true }),
  ));
  await writeFile(path.join(profilesDir, 'project-alpha', 'graph.json'), JSON.stringify({
    capabilities: [],
    default_route: 'feature',
    routes: { feature: { pos: { build: [0, 0] }, edges: [] } },
  }));
  await writeFile(path.join(profilesDir, 'project-beta', 'graph.json'), JSON.stringify({
    capabilities: [],
    default_route: 'feature',
    routes: { feature: { pos: { build: [0, 0] }, edges: [] } },
  }));
  await writeFile(path.join(profilesDir, 'project-beta', 'profile.sh'), `
PROFILE_TRIAGE_REPOS="app:/srv/project-beta"
profile_repositories() { printf 'project-beta\\t/srv/project-beta\\t/srv/project-beta\\n'; }
profile_delivery_targets() { printf 'project-beta\\tmaster\\n'; }
`);
  // Профиль-двойник на тех же репозиториях: законная схема, но выбор между ними —
  // решение человека, а не сопоставления по триажу.
  if (twinProfile) {
    await writeFile(path.join(profilesDir, 'project-gamma', 'graph.json'), JSON.stringify({
      capabilities: [],
      default_route: 'feature',
      routes: { feature: { pos: { build: [0, 0] }, edges: [] } },
    }));
    await writeFile(path.join(profilesDir, 'project-gamma', 'profile.sh'), `
PROFILE_TRIAGE_REPOS="app:/srv/project-beta"
profile_repositories() { printf 'project-gamma\\t/srv/project-beta\\t/srv/project-beta\\n'; }
profile_delivery_targets() { printf 'project-gamma\\tmaster\\n'; }
`);
  }
  const factoryBin = path.join(root, 'factory');
  await writeFile(factoryBin, `#!/bin/sh
if [ "$1" = check ]; then
  case "$*" in
    *"--route consilium-debug"*) instrumentation=explicit; route=consilium-debug ;;
    *) instrumentation=disabled; route=feature ;;
  esac
  echo "OK profile=project-beta catalog=${'b'.repeat(64)} route=$route delivery=publish instrumentation=$instrumentation"
  exit 0
fi
exit 99
`);
  await chmod(factoryBin, 0o700);

  const app = Fastify({ logger: false });
  await app.register(factoryModule, {
    factoryState: {
      discoverProfiles() { return installed; },
      async primaryProfile() { return 'project-alpha'; },
      async readRegistry() {
        throw Object.assign(new Error('задача ещё не запускалась'), { code: 'ENOENT' });
      },
      isDaemonAlive() { return false; },
      async catalog(profile) {
        return profile === 'project-beta' || profile === 'project-gamma'
          ? {
            routes,
            catalogHash: 'b'.repeat(64),
            routeOptions: {
              'consilium-debug': {
                deliveryMode: 'publish', instrumentationMode: 'explicit', instrumentationRequired: true,
              },
              feature: {
                deliveryMode: 'publish', instrumentationMode: 'disabled', instrumentationRequired: false,
              },
            },
          }
          : null;
      },
    },
    config: {
      factoryHome: root,
      factoryBin,
      factoryConfigRoot: path.join(root, 'config'),
      factoryControlDir: path.join(root, 'control'),
      routesDir: path.join(root, 'routes'),
      ticketsDir: path.join(root, 'tickets'),
      stateDir: path.join(root, 'state'),
      profilesDir,
      factoryProfile,
    },
    prefs: { read: () => ({}) },
    tracker: sourceFixture?.tracker || null,
    ...(legacy ? { analyzer: legacy } : {}),
  });
  await app.ready();
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  return app;
}

test('launch-options отдаёт профили и fail-closed каталог выбранного', async (t) => {
  const app = await fixture(t);

  const defaults = await app.inject({
    method: 'GET',
    url: '/api/tasks/9123/launch-options',
  });
  assert.equal(defaults.statusCode, 200);
  assert.equal(defaults.json().profile, 'project-alpha');
  assert.equal(defaults.json().chatDefault, false);
  assert.equal(defaults.json().error, 'no_catalog');
  assert.equal('generation' in defaults.json(), false);
  assert.deepEqual(defaults.json().profiles, ['project-alpha', 'project-beta']);

  const selected = await app.inject({
    method: 'GET',
    url: '/api/tasks/9123/launch-options?profile=project-beta',
  });
  assert.equal(selected.statusCode, 200);
  assert.equal(selected.json().profile, 'project-beta');
  assert.equal(selected.json().chatDefault, false);
  assert.deepEqual(selected.json().profiles, ['project-beta']);
  assert.equal('generation' in selected.json(), false);
  assert.deepEqual(selected.json().routes, ['consilium-debug', 'feature']);
  assert.equal(selected.json().defaultRoute, 'feature');
  assert.deepEqual(selected.json().repositories, [{ name: 'project-beta', targetBranch: 'master' }]);
  assert.deepEqual(selected.json().instrumentationSuggestions, []);
  assert.deepEqual(selected.json().diagnosisSuggestion, { kind: 'functional', signal: '' });
  assert.equal(selected.json().routeSuggestion, null);
  assert.deepEqual(selected.json().scopeSuggestion, { criteria: [], skip: [] });
  assert.deepEqual(defaults.json().scopeSuggestion, { criteria: [], skip: [] });
  assert.deepEqual(selected.json().routeOptions['consilium-debug'], {
    deliveryMode: 'publish',
    instrumentationMode: 'explicit',
    instrumentationRequired: true,
    // Подпись маршрута приходит из бандла профиля; фикстура её не задаёт.
    title: '',
  });
});

test('обсуждение использует настроенный проект даже при активном прогоне другого профиля', async (t) => {
  const app = await fixture(t, { factoryProfile: 'project-beta' });
  const defaults = await app.inject('/api/tasks/9123/launch-options');

  assert.equal(defaults.json().profile, 'project-beta');
  assert.equal(defaults.json().chatDefault, true);
});

test('профиль, маршрут и критерии не зависят от сохранённых оценок', async (t) => {
  const calls = [];
  const legacy = new Proxy({}, {
    get(_object, field) {
      calls.push(field);

      throw new Error('Варианты запуска не должны читать оценку');
    },
  });
  const app = await fixture(t, { legacy });
  const defaults = await app.inject('/api/tasks/9123/launch-options');
  const chosen = await app.inject('/api/tasks/9123/launch-options?profile=project-beta');

  assert.equal(defaults.json().profile, 'project-alpha');
  assert.equal(defaults.json().error, 'no_catalog');
  assert.equal(chosen.json().profile, 'project-beta');
  assert.equal(chosen.json().defaultRoute, 'feature');
  assert.deepEqual(chosen.json().scopeSuggestion, { criteria: [], skip: [] });
  assert.deepEqual(calls, []);
});

test('без feature форма использует первый опубликованный маршрут', async (t) => {
  const app = await fixture(t, { routes: ['consilium-debug'] });
  const response = await app.inject('/api/tasks/9123/launch-options?profile=project-beta');

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().defaultRoute, 'consilium-debug');
  assert.equal(response.json().routeOptions['consilium-debug'].instrumentationRequired, true);
});

test('совпадение репозиториев не выбирает профиль за человека', async (t) => {
  const app = await fixture(t, {
    twinProfile: true,
  });

  const response = await app.inject({
    method: 'GET',
    url: '/api/tasks/9123/launch-options',
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().profile, 'project-alpha');
  assert.deepEqual(response.json().profiles, ['project-alpha', 'project-beta', 'project-gamma']);
});

test('переименованный explicit-маршрут требует scope до ticket и provisioning', async (t) => {
  const app = await fixture(t);
  const response = await app.inject({
    method: 'POST',
    url: '/api/tasks/9123/launch',
    payload: {
      profile: 'project-beta',
      route: 'consilium-debug',
      title: 'Проверка scope',
      description: 'Имя маршрута не должно отключать контракт инструментации.',
      sourceUrl: 'https://example.test/tasks/9123',
      acceptanceCriteria: [],
      instrumentationFiles: [],
    },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'bad_launch_contract');
  assert.match(response.json().message, /хотя бы один instrumentation file/);
});

test('launch профиля без каталога отказывает до запуска factoryBin', async (t) => {
  const app = await fixture(t);
  const response = await app.inject({
    method: 'POST',
    url: '/api/tasks/9123/launch',
    payload: {
      profile: 'project-alpha',
      route: 'feature',
      title: 'Проверка fail closed',
      description: 'Движок не должен запускаться без опубликованного каталога.',
      sourceUrl: 'https://example.test/tasks/9123',
      acceptanceCriteria: [],
    },
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error, 'no_catalog');
});

test('launch не принимает старую строковую форму ticket', async (t) => {
  const app = await fixture(t);
  const response = await app.inject({
    method: 'POST',
    url: '/api/tasks/9123/launch',
    payload: { profile: 'project-beta', route: 'feature', ticket: 'старый payload' },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'bad_ticket_shape');
});

test('launch отклоняет подмену настроенной ветки до ticket и provisioning', async (t) => {
  const app = await fixture(t);
  const response = await app.inject({
    method: 'POST',
    url: '/api/tasks/9123/launch',
    payload: {
      profile: 'project-beta',
      route: 'feature',
      title: 'Проверка ветки',
      description: 'Браузер не должен менять целевую ветку профиля.',
      sourceUrl: 'https://example.test/tasks/9123',
      acceptanceCriteria: [],
      deliveryTargets: ['project-beta=release'],
      instrumentationFiles: [],
    },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'bad_launch_contract');
  assert.match(response.json().message, /точно совпадать с конфигурацией профиля/);
});

test('launch-options отклоняет неизвестный и синтаксически опасный profile query', async (t) => {
  const app = await fixture(t);
  for (const profile of ['unknown', '../project-beta', 'PROJECT-BETA']) {
    const response = await app.inject({
      method: 'GET',
      url: '/api/tasks/9123/launch-options?profile=' + encodeURIComponent(profile),
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, 'bad_profile');
    assert.deepEqual(response.json().profiles, ['project-alpha', 'project-beta']);
  }
});

test('launch не принимает profile в обход опубликованного списка', async (t) => {
  const app = await fixture(t);
  for (const profile of ['unknown', '../project-beta', 'PROJECT-BETA']) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/9123/launch',
      payload: { profile, ticket: 'проверка' },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, 'bad_profile');
    assert.deepEqual(response.json().profiles, ['project-alpha', 'project-beta']);
  }
});

test('SOURCE-OPTIONS-01: варианты для A42 и B42 не смешивают источники', async (t) => {
  const { taskSourceFixture } = await import('./helpers/trackerMulti.js');
  const fx = await taskSourceFixture(t);
  const app = await fixture(t, { sourceFixture: fx });
  const stamps = new Set();

  for (const { source } of [fx.a, fx.b]) {
    const query = new URLSearchParams({
      profile: 'project-beta',
      source,
      stamp: '1',
    });
    const response = await app.inject('/api/tasks/42/launch-options?' + query);

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().source, source);
    assert.deepEqual(response.json().scopeSuggestion, { criteria: [], skip: [] });
    assert.match(response.json().expectedLaunch, /^[a-f0-9]{64}$/);
    stamps.add(response.json().expectedLaunch);
  }

  assert.equal(stamps.size, 2);

  const legacy = await app.inject('/api/tasks/42/launch-options?profile=project-beta');
  const invalid = await app.inject('/api/tasks/42/launch-options?profile=project-beta&source=fixture-a');

  assert.equal(legacy.statusCode, 200);
  assert.equal(legacy.json().source, undefined);
  assert.equal(invalid.statusCode, 400, invalid.body);
});

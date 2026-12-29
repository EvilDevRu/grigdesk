import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { packageName, readPackage, type Package } from '../../tools/qtAndroid/artifact.mts';
import { releaseArgs } from '../../tools/qtAndroid/github.mts';
import { plan } from '../../tools/qtAndroid/plan.mts';
import { uploadPlay } from '../../tools/qtAndroid/play.mts';
import { uploadRuStore } from '../../tools/qtAndroid/rustore.mts';

const apk: Package = {
  blob: new Blob(['GrigDesk']),
  file: 'grigdesk-qt-0.3.22-rustore.apk',
  version: '0.3.22',
  versionCode: 26,
  sha256: createHash('sha256').update('GrigDesk').digest('hex'),
};
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  TARGET: 'rustore',
  MODE: 'submit',
  VERSION: apk.version,
  GITHUB_REF: 'refs/heads/main',
  RUSTORE_KEY_ID: 'test',
  RUSTORE_PRIVATE_KEY_BASE64: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  RUSTORE_MODE: 'MANUAL',
  NOTES_RU: 'Исправлена работа доски.',
  NOTES_EN: 'Board fixes.',
  ROLLOUT: '10',
  PLAY_ACCESS_TOKEN: 'offline',
  PLAY_TRACK: 'internal',
};
const active = {
  versionStatus: 'ACTIVE',
  versionCode: 25,
  testingType: null,
};
const bundle = { ...apk, file: 'grigdesk-qt-0.3.22-play.aab' };

test('Номер Qt, каналы, основная ветка и явное подтверждение версии', () => {
  const cmake = 'set(GRIGDESK_QT_BUILD 22)';
  const result = plan({ TARGET: 'rustore', MODE: 'check' }, cmake);

  assert.deepEqual(result, {
    version: '0.3.22',
    versionCode: 26,
    channels: ['rustore'],
  });
  assert.deepEqual(plan({ ...env, TARGET: 'all' }, cmake).channels, ['rustore', 'github', 'play']);
  assert.throws(() => plan({ ...env, GITHUB_REF: 'refs/heads/dev' }, cmake), /main/);
  assert.throws(() => plan({ ...env, VERSION: '' }, cmake), /укажите версию/);
  assert.throws(() => plan({ ...env, VERSION: '0.3.21' }, cmake), /0\.3\.22/);
  assert.throws(() => plan({ ...env, NOTES_RU: '' }, cmake), /описание/);
  assert.throws(() => plan({ ...env, ROLLOUT: '0' }, cmake), /доля/);
  assert.throws(() => plan({
    ...env,
    TARGET: 'all',
    NOTES_RU: 'x'.repeat(501),
  }, cmake), /500/);
});

test('До загрузки проверяются байты, имя файла, версия, канал и сертификат', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qt-release-'));

  t.after(() => rm(dir, { recursive: true, force: true }));

  const certificate = 'ab'.repeat(32);
  const metadata = {
    ...apk,
    blob: undefined,
    package: packageName,
    channel: 'rustore',
    certificateSha256: certificate,
    size: apk.blob.size,
  };
  const path = join(dir, 'metadata.json');

  await writeFile(path, JSON.stringify(metadata));
  await writeFile(join(dir, apk.file), 'GrigDesk');

  const checked = await readPackage(dir, 'rustore', apk.version, certificate);

  assert.equal(checked.sha256, apk.sha256);
  await assert.rejects(readPackage(dir, 'github', apk.version, certificate), /канал/);
  await assert.rejects(readPackage(dir, 'rustore', '0.3.23', certificate), /Версия/);
  await assert.rejects(readPackage(dir, 'rustore', apk.version, 'cd'.repeat(32)), /сертификат/);
  await writeFile(join(dir, apk.file), 'grigdesk');
  await assert.rejects(readPackage(dir, 'rustore', apk.version, certificate), /сумма/);
  await writeFile(path, JSON.stringify({ ...metadata, file: '../other.apk' }));
  await assert.rejects(readPackage(dir, 'rustore', apk.version, certificate), /имя/);
});

function ok(body: unknown) {
  return Response.json({ code: 'OK', body });
}

function page(content: unknown[]) {
  return ok({
    content,
    totalElements: content.length,
    totalPages: 1,
    pageNumber: 0,
  });
}

// Вместо настоящего API принимаем сообщения по очереди. Проверка подписанной
// строки не позволяет случайно поменять порядок полей или пояс времени.
function ruApi(replies: Response[]) {
  const calls: Request[] = [];
  // Токен действует только на последующие вызовы API. Внешнюю сеть
  // не используем даже при непредусмотренной последовательности запросов.
  const send: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);

    assert.equal(url.origin, 'https://public-api-m.rustore.ru');
    assert.equal(req.redirect, 'error');

    if (!calls.length) {
      assert.equal(url.pathname, '/public/auth/');

      const data = await req.clone().json();

      assert.match(data.timestamp, /\.\d{3}\+00:00$/);
      assert.equal(data.keyId, env.RUSTORE_KEY_ID);

      const text = Buffer.from(data.keyId + data.timestamp);

      assert.ok(verify('RSA-SHA512', text, publicKey, Buffer.from(data.signature, 'base64')));
    } else {
      assert.equal(req.headers.get('Public-Token'), 'offline');
    }

    calls.push(req);

    return calls.length === 1 ? ok({ jwe: 'offline' }) : replies.shift() ?? Response.error();
  };

  return { calls, send };
}

test('RuStore проверяет обе группы черновиков, передаёт основной APK и запрашивает модерацию', async () => {
  for (const mode of ['MANUAL', 'INSTANTLY']) {
    const { calls, send } = ruApi([page([active]), page([]), ok(42), ok({}), ok(null)]);

    assert.equal(await uploadRuStore(apk, { ...env, RUSTORE_MODE: mode }, send), 42);
    assert.deepEqual(calls.map(r => r.method), ['POST', 'GET', 'GET', 'POST', 'POST', 'POST']);
    assert.equal(new URL(calls[1]!.url).searchParams.get('filterTestingType'), 'ALL');
    assert.equal(new URL(calls[2]!.url).searchParams.get('filterTestingType'), 'BETA');
    assert.match(new URL(calls[1]!.url).searchParams.get('versionStatuses') ?? '', /DRAFT/);

    const draft = await calls[3]!.json();

    assert.equal(draft.publishType, mode);
    assert.equal(draft.partialValue, 10);
    assert.equal(draft.whatsNew, env.NOTES_RU);
    assert.ok(draft.moderInfo.includes('Попробовать без подключения') && draft.moderInfo.length <= 180);

    const path = `/public/v1/application/${packageName}/version`;

    assert.equal(new URL(calls[3]!.url).pathname, path);
    assert.ok(calls[4]!.url.endsWith(`${path}/42/apk?isMainApk=true`));

    const file = (await calls[4]!.formData()).get('file');

    assert.ok(file instanceof File);
    assert.equal(file.name, apk.file);
    assert.equal(await file.text(), await apk.blob.text());
    assert.ok(calls[5]!.url.endsWith(`${path}/42/commit`));
  }
});

test('RuStore не создаёт версию без активной, поверх черновика или при неполном ответе', async () => {
  const draft = { versionStatus: 'DRAFT' };
  const cases = [
    [page([]), page([])],
    [page([active, draft])],
    [page([active]), page([draft])],
    [page([{ ...active, versionCode: apk.versionCode }])],
    [page([active, { versionStatus: 'MODERATION' }])],
    [ok({
      content: [active],
      pageNumber: 0,
      totalPages: 2,
      totalElements: 2,
    })],
  ];

  for (const replies of cases) {
    const { send, calls } = ruApi(replies);

    await assert.rejects(uploadRuStore(apk, env, send), /RuStore/);
    assert.equal(calls.filter(r => r.method === 'POST').length, 1);
  }
});

test('RuStore сохраняет черновик при ошибке APK и не выводит текст сервиса', async () => {
  const error = Response.json({ code: 'ERROR', message: 'private' });
  const { send, calls } = ruApi([page([active]), page([]), ok(32), error]);

  await assert.rejects(uploadRuStore(apk, env, send), e => {
    assert.match(String(e), /Загрузка APK/);
    assert.doesNotMatch(String(e), /private/);

    return true;
  });
  assert.equal(calls.length, 5);
  assert.match(calls.at(-1)?.url ?? '', /\/32\/apk/);
});

test('GitHub не меняет Latest и не смешивает теги с основным выпуском', () => {
  const file = 'grigdesk-qt-0.3.22-github.apk';
  const commit = 'a'.repeat(40);
  const args = releaseArgs({ ...apk, file }, '/packages', commit);

  assert.equal(args[2], 'qt-android-v0.3.22');
  assert.ok(args.includes('--latest=false'));
  assert.ok(args.includes(`/packages/${file}`));
  assert.equal(args[args.indexOf('--target') + 1], commit);
  assert.throws(() => releaseArgs(apk, '/packages', 'main'), /коммит/);
});

test('Google Play сверяет AAB, проверяет трек и фиксирует проверенное изменение', async () => {
  for (const track of ['internal', 'production']) {
    const calls: Request[] = [];
    const replies = [
      { id: '32' },
      { track },
      { sha256: bundle.sha256, versionCode: 26 },
      {}, {}, {},
    ];

    await uploadPlay(bundle, { ...env, PLAY_TRACK: track }, async (input, init) => {
      const req = new Request(input, init);

      calls.push(req);

      return Response.json(replies.shift());
    });
    assert.ok(calls.every(r => r.headers.get('authorization') === 'Bearer offline'));
    assert.ok(calls.every(r => new URL(r.url).origin === 'https://androidpublisher.googleapis.com'));
    assert.ok(calls[2]!.url.endsWith('/32/bundles?uploadType=media'));
    assert.equal(await calls[2]!.text(), 'GrigDesk');

    const change = await calls[3]!.json();

    assert.equal(calls[3]!.method, 'PUT');
    assert.equal(change.track, track);
    assert.equal(change.releases[0].status, track === 'internal' ? 'completed' : 'inProgress');
    assert.equal(change.releases[0].userFraction, track === 'internal' ? undefined : 0.1);
    assert.deepEqual(change.releases[0].versionCodes, ['26']);
    assert.ok(calls[4]!.url.endsWith('/32:validate'));
    assert.ok(calls[5]!.url.endsWith('/32:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW'));
  }
});

test('Google Play не переписывает черновик и не подтверждает чужой AAB', async () => {
  for (const pending of [true, false]) {
    const actions: string[] = [];
    const replies = [
      { id: '22' },
      { track: 'internal', releases: pending ? [{ status: 'draft' }] : [] },
      { versionCode: 26, sha256: 'bad' },
    ];

    await assert.rejects(uploadPlay(bundle, env, async (input, init) => {
      actions.push(new Request(input, init).method);

      return Response.json(replies.shift());
    }), pending ? /незавершённый/ : /контрольную сумму/);

    assert.deepEqual(actions, pending ? ['POST', 'GET'] : ['POST', 'GET', 'POST']);
  }
});

test('Workflow требует ручного запуска, закрывает публикацию и не собирает другие клиенты', async () => {
  const source = new URL('../../.github/workflows/grigdesk-qt-android.yml', import.meta.url);
  const workflow = await readFile(source, 'utf8');

  assert.match(workflow, /on:\s+workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n  (push|pull_request|schedule|release):/);
  assert.doesNotMatch(workflow, /npm run build|tools\/mobile|workflow_call|\.\/mobile\/android/);
  assert.match(workflow, /default: rustore/);
  assert.match(workflow, /default: MANUAL/);
  assert.match(workflow, /default: check/);
  assert.match(workflow, /"\$MODE" == check && "\$name" == rustore-unsigned\.apk/);
  assert.match(workflow, /rustore-kit\.sh "\$file" "\$delivery\/RuStore-\$EXPECTED"/);
  assert.match(workflow, /if: inputs.mode != 'check' && github.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(workflow.split('\n  sign:')[0]!, /secrets\.|contents: write/);
  assert.equal(workflow.match(/if: inputs.mode == 'submit'/g)?.length, 3);
});

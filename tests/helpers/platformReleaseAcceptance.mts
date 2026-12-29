import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import type { TestContext } from 'node:test';

import { createPublicKey } from 'node:crypto';
import { sha256 } from '../../shared/node/hash.ts';
import { verifyDistributionArtifacts } from '../../tools/releaseArtifactVerification.mts';
import type { DistributionTrust } from '../../tools/releaseArtifactVerification.mts';
import { configureDarwinBuildProcessHelper } from '../../shared/node/processIdentity.ts';
import { verifyInstallation, type VerificationScopeState } from '../../tools/verifyInstallation.mts';
import { updateProcessAlive } from '../../shared/node/installedServer.ts';
import { removePrivateTree } from '../../shared/node/files.ts';

export const execute = promisify(execFile);

type Mode = 'local' | 'remote' | 'server';

const corePath = '/usr/bin:/bin';
const reservedAcceptancePorts = new Set([8140, 8144]);

/**
 * Проверки читают identity только из verify job inputs. Каждый источник
 * использует independently pinned manifest digest.
 */
export function acceptanceInputs(platform: 'linux' | 'darwin') {
  const prefix = platform === 'darwin' ? 'MACOS_' : 'LINUX_';
  const take = (field: string) => process.env[prefix + field] ?? '';
  const publicKey = take('CANDIDATE_PUBLIC_KEY_B64');
  const raw = Buffer.from(publicKey, 'base64');
  const pem = raw.toString('utf8');
  const key = createPublicKey(pem);

  assert.equal(raw.toString('base64'), publicKey);
  assert.equal(key.export({ type: 'spki', format: 'pem' }), pem);
  assert.equal(key.asymmetricKeyType, 'ed25519');
  assert.equal(sha256(raw), take('CANDIDATE_PUBLIC_KEY_FINGERPRINT'));

  const commit = take('COMMIT');
  const candidate = take('CANDIDATE_DIR');
  const previous = take('PREVIOUS_DIR');
  const trust = (digest: string): DistributionTrust => {
    assert.match(digest, /^[a-f0-9]{64}$/u);

    return {
      purpose: 'candidate',
      publicKeyPem: pem,
      expectedCommit: commit,
      expectedManifestDigest: digest,
      requireHostPlatform: true,
    };
  };

  assert.equal(process.platform, platform);
  assert.equal(process.arch, platform === 'darwin' ? 'arm64' : 'x64');
  assert.match(commit, /^[a-f0-9]{40}$/u);
  assert.ok(path.isAbsolute(candidate) && path.isAbsolute(previous));

  return {
    candidate,
    previous,
    trust: trust(take('EXPECTED_MANIFEST_DIGEST')),
    prior: trust(take('PREVIOUS_MANIFEST_DIGEST')),
  };
}

type Inputs = ReturnType<typeof acceptanceInputs>;

/**
 * Файл результатов разрешён только в приватном каталоге текущего verify.
 * В него не пишутся URL, токены, содержимое D и абсолютные fixture paths.
 */
export async function writePlatformAcceptance(value: unknown) {
  const file = process.env.GRIGDESK_CANDIDATE_ACCEPTANCE_REPORT ?? '';

  assert.ok(path.isAbsolute(file));
  await fs.writeFile(file, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
}

/**
 * Номер loopback-порта выбирает ядро в одноразовом профиле.
 * После закрытия этот порт используется только fixture server.
 */
export async function freeAcceptancePort(): Promise<number> {
  const server = createServer();

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const port = server.address();

  server.close();
  await once(server, 'close');
  assert.ok(port && typeof port !== 'string');

  if (reservedAcceptancePorts.has(port.port)) {
    return freeAcceptancePort();
  }

  reservedAcceptancePorts.add(port.port);

  return port.port;
}

/**
 * Бounded readiness ловит переходы обычного server/desktop boot.
 * Ошибка последней попытки сохраняет реальную диагностику.
 */
export async function awaitAcceptance<T>(observe: () => Promise<T | null>, label: string,
  timeout = 120_000): Promise<T> {
  const period = Date.now() + timeout;
  let last: unknown;

  while (Date.now() < period) {
    try {
      const result = await observe();

      if (result !== null) {
        return result;
      }
    } catch (error) {
      last = error;
    }

    await pause(150);
  }

  throw new Error(label, { cause: last });
}

/**
 * Создаёт отдельные HOME, D, profile и paths с пробелами. Обе версии
 * устанавливаются одним штатным script и теми же флагами в этот профиль.
 */
export async function platformFixture(t: TestContext, mode: Mode) {
  const homeRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gd-release-')));
  const home = path.join(homeRoot, 'home');
  const dataHome = path.join(homeRoot, 'data');
  const root = path.join(homeRoot, 'Program= GrigDesk');
  const bin = path.join(homeRoot, 'User CLI');
  const units = path.join(homeRoot, 'Launch Agents');
  const profile = path.join(homeRoot, 'User Profile');
  const appDirectory = path.join(homeRoot, 'Applications');
  const port = await freeAcceptancePort();
  const mobilePort = await freeAcceptancePort();
  const origin = 'http://127.0.0.1:' + port;
  const runtime = path.join(home, 'runtime');
  const env: NodeJS.ProcessEnv = {
    PATH: corePath,
    HOME: home,
    LANG: 'C.UTF-8',
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'share'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    TMPDIR: path.join(home, 'tmp'),
    ...(process.platform === 'linux' ? {
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      APPIMAGE_EXTRACT_AND_RUN: '1',
      XDG_RUNTIME_DIR: runtime,
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(runtime, 'absent-bus')}`,
    } : {}),
  };
  const execOptions = {
    cwd: home,
    env,
    timeout: 150_000,
    maxBuffer: 4 * 1024 * 1024,
  };

  for (const folder of [dataHome, home, profile, env.XDG_CONFIG_HOME!, env.XDG_DATA_HOME!,
    env.XDG_CACHE_HOME!, env.TMPDIR!, runtime]) {
    await fs.mkdir(folder, { mode: 0o700 });
  }

  await fs.writeFile(path.join(dataHome, '.env'),
    `GRIGDESK_PORT=${port}\nGRIGDESK_MOBILE_PORT=${mobilePort}\n`, { mode: 0o600 });

  const state = async (name: string) => JSON.parse(await fs.readFile(path.join(root, name), 'utf8'));
  const ctlFile = path.join(bin, 'grigdesk-ctl');
  const ctl = (argv: string[], overrides?: NodeJS.ProcessEnv) => execute(ctlFile, argv, {
    ...execOptions,
    env: overrides ? { ...env, ...overrides } : env,
  });

  t.after(async () => {
    if (process.platform === 'darwin') {
      await configureDarwinBuildProcessHelper();
    }

    const marker = await state('update/desktop-boot.json').catch(() => null);
    const ownedDesktop = marker?.process;

    // В Linux APPIMAGE_EXTRACT_AND_RUN создаёт каталог окна в личном TMPDIR прогона.
    // Сверяем путь, PID и время рождения по подтверждению нового поколения.
    const extracted = process.platform === 'linux' && ownedDesktop?.executable
      && path.dirname(path.dirname(ownedDesktop.executable)) === env.TMPDIR
      && /^appimage_extracted_[a-f0-9]{32}$/u.test(path.basename(path.dirname(ownedDesktop.executable)))
      && path.basename(ownedDesktop.executable) === 'grigdesk';

    if (ownedDesktop?.pid && (extracted || ownedDesktop.executable.startsWith(root + '/generations/'))) {
      if (await updateProcessAlive(ownedDesktop)) {
        process.kill(ownedDesktop.pid, 'SIGTERM');

        await awaitAcceptance(async () => !await updateProcessAlive(ownedDesktop) || null,
          'candidate_desktop_cleanup_unconfirmed', 15_000);
      }
    }

    if (mode !== 'remote' && await fs.lstat(path.join(root, 'current.json')).catch(() => null)) {
      await ctl(['server', 'stop']);
    }

    await removePrivateTree(homeRoot);
  });

  /**
   * Сетевые инструменты fixture намеренно не передаются в alias.
   * Installer получает абсолютный source-dir и независимый HOME.
   */
  function install(directory: string, options: { dataHome?: string; root?: string } = {}) {
    return execute('/bin/sh', [path.join(directory, 'grigdesk-install'),
      '--yes', '--mode', mode, '--root', options.root ?? root,
      '--data-home', options.dataHome ?? dataHome, '--user-data', profile,
      '--bin-dir', bin, '--applications-dir', appDirectory, '--unit-dir', units,
      '--source-dir', directory], execOptions);
  }

  /**
   * Запрос использует только собственный CLI-token и localhost. Для теста
   * не требуются учётные данные внешнего провайдера.
   */
  async function api(route: string, data?: unknown, timeout = 5000) {
    const token = (await fs.readFile(path.join(dataHome, 'state/cli-token'), 'utf8')).trim();
    const response = await fetch(origin + route, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { 'X-GrigDesk-Token': token, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    const body = await response.json();

    return { status: response.status, body };
  }

  return {
    homeRoot,
    home,
    dataHome,
    root,
    bin,
    units,
    profile,
    origin,
    env,
    install,
    state,
    ctl,
    api,
  };
}

/**
 * Русские названия и публичные пути не влияют на проверку: все три режима
 * проходят общий verifier на фактических проверенных архивах B.
 */
export async function verifyAcceptanceModes(t: TestContext, input: Inputs) {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'gd-modes-'));
  const state: { scope: VerificationScopeState } = { scope: 'idle' };

  t.after(async () => {
    if (state.scope === 'idle' || state.scope === 'clean') {
      await removePrivateTree(directory);
    } else {
      process.stderr.write(`Сохранена нативная приёмка ${directory}\n`);
    }
  });

  const reports = await verifyInstallation(input.candidate, input.trust.expectedCommit, {
    trust: input.trust,
    installRoot: directory,
    nativeTools: process.platform === 'darwin' ? process.env : undefined,
    onScopeState: (scope) => {
      state.scope = scope;
    },
  });

  assert.deepEqual(reports.map((report) => report.mode), ['local', 'remote', 'server']);

  return reports;
}

/**
 * Проверяет независимые signed identities двух комплектов до любых запусков.
 * Частные ключи ведомого кандидата в verifier отсутствуют.
 */
export async function verifyAcceptanceVersions(input: Inputs) {
  const a = await verifyDistributionArtifacts(input.previous, input.prior);
  const b = await verifyDistributionArtifacts(input.candidate, input.trust);

  assert.notEqual(a.envelope.payload.version, b.envelope.payload.version);
  assert.equal(a.envelope.payload.commit, b.envelope.payload.commit);
  assert.equal(a.envelope.payload.channel, 'dev');
  assert.equal(b.envelope.payload.channel, 'dev');

  return {
    previous: a.envelope.payload.version,
    current: b.envelope.payload.version,
  };
}

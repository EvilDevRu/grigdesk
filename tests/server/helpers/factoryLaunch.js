import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import factoryModule from '../../../server/src/modules/factory/index.ts';
import { readFactoryOrphanLedger } from '../../../server/src/lib/factoryAttemptLedger.ts';
import { factoryRuntimeScope } from '../../../server/src/lib/factoryRuntimePins.ts';
import { factoryTicketHash } from '../../../server/src/lib/factoryTaskSources.ts';
import { parsePipeline } from '../../../server/src/lib/pipelineParse.ts';
import authPlugin from '../../../server/src/plugins/auth.ts';

const requireFromServer = createRequire(new URL('../../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');
export const ATTEMPT = 'a_0123456789abcdef0123456789abcdef';
export const ROUTE_HASH = 'a'.repeat(64);
const CATALOG_HASH = 'b'.repeat(64);

/**
 * Создаёт открытую попытку control-ledger без реестра: protocol.json, active-attempt.json,
 * проверенный attempt.json и sidecar runtime pin с теми же режимами файлов, что публикует
 * движок. Terminal-записи нет — читатель обязан увидеть «открыто» и погасить попытку abandon.
 */
async function writeOpenLedgerAttempt(config, root, task) {
  const taskRoot = path.join(config.factoryControlDir, 'protocol-v2', 'tasks', `t${task}`);
  const attemptDir = path.join(taskRoot, 'attempts', ATTEMPT);
  const jsonBytes = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const attemptBytes = jsonBytes({
    schema: 1,
    protocolVersion: 2,
    attemptId: ATTEMPT,
    taskId: String(task),
    profile: 'demo',
    createdAt: '2026-11-30T12:00:00Z',
    routesDir: config.routesDir,
    catalogHash: CATALOG_HASH,
    origin: 'fresh',
    previousAttemptId: null,
    recoveryReason: null,
  });
  const scope = factoryRuntimeScope({
    controlRoot: config.factoryControlDir,
    stateRoot: config.stateDir,
    profileRoot: config.profilesDir,
  });

  // Режимы 0o700/0o600/0o400: trusted-ридер требует каталоги без прав группы и прочих,
  // а sidecar pin читается только как приватный файл 0o600 текущего uid.
  await mkdir(attemptDir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(taskRoot, 'protocol.json'), jsonBytes({
    schema: 1,
    protocolVersion: 2,
  }), { mode: 0o400 });
  await writeFile(path.join(attemptDir, 'attempt.json'), attemptBytes, { mode: 0o400 });
  await writeFile(path.join(attemptDir, 'attempt.sha256'),
    `${createHash('sha256').update(attemptBytes).digest('hex')}\n`, { mode: 0o400 });
  await writeFile(path.join(taskRoot, 'active-attempt.json'), jsonBytes({
    schema: 1,
    protocolVersion: 2,
    taskId: String(task),
    attemptId: ATTEMPT,
  }), { mode: 0o400 });

  const pinDir = path.join(config.factoryControlDir, 'server-runtimes', scope);

  await mkdir(pinDir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(pinDir, `${ATTEMPT}.json`), jsonBytes({
    format: 1,
    scope,
    task: String(task),
    attempt: ATTEMPT,
    reservationToken: null,
    packageId: null,
    runtimeRoot: root,
    engineHome: config.factoryHome,
    engineBin: config.factoryBin,
    node: process.execPath,
    protocol: 'route-v2',
  }), { mode: 0o600 });
}

/**
 * HTTP-запуск пользуется изолированными тикетами, профилем и подменным движком.
 * Необязательный портал меняет только источник контекста, прежние defaults сохранены.
 */
export async function factoryLaunchFixture(t, {
  tracker = null,
  sourceFixture = /** @type {{config: any, tracker: any,
    analyzer: import('../../../server/src/lib/analysis/analyzer.ts').Analyzer} | null} */ (null),
  app: suppliedApp = null,
  clarifications = null,
  openQuestions = null,
  publishRegistry = true,
  withAuth = false,
  unitActive = true,
  // Файл-флаг вместо второго набора заглушек: пока он есть, «движок» изображает
  // отказ runner preflight — пишет типизированный маркер в launch.log и НЕ создаёт
  // ни реестра, ни демона. Тест снимает флаг между двумя запусками одной задачи.
  preflightFlag = false,
  // Текст отказа движка вместо маркера preflight: тем же флагом изображаем любой
  // отказ до реестра (например, 73 «задача уже имеет активную попытку»).
  refusal = null,
  // Профиль со слотами: заглушка отдаёт один свободный слот, резервация пишется на диск.
  withSlots = false,
  // Захват серверного журнала (pino) для проверки диагностики запуска.
  captureLogs = false,
  // Номер задачи, для которого в control-ledger создаётся ОТКРЫТАЯ попытка без реестра:
  // сценарий ledger-сироты, который в реальности запирает задачу кодом 73.
  ledgerTask = null,
} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-launch-runner-'));
  const stateDir = path.join(root, 'state');
  const profilesDir = path.join(root, 'profiles');
  const binDir = path.join(root, 'bin');
  const runnersDir = path.join(root, 'engine', 'lib', 'runners');

  await Promise.all([
    mkdir(stateDir, { recursive: true }),
    mkdir(path.join(profilesDir, 'demo'), { recursive: true }),
    mkdir(binDir, { recursive: true }),
    mkdir(runnersDir, { recursive: true }),
  ]);
  // Установлены два исполнителя; служебные модули движка — не исполнители.
  for (const name of ['claude.sh', 'codex.sh', 'index.sh', 'policy.sh', 'catalog.sh']) {
    await writeFile(path.join(runnersDir, name), '# адаптер\n');
  }

  await writeFile(path.join(profilesDir, 'demo', 'runners.env'), [
    'RUNNERS_SCHEMA=1',
    'CONFIG_REVISION=1',
    'PROJECT_RUNNER_PRIMARY=codex',
    'PROJECT_RUNNER_FAILOVER=claude',
    '',
  ].join('\n'));
  await writeFile(path.join(profilesDir, 'demo', 'profile.sh'), `
PROFILE_TRIAGE_REPOS=""
profile_repositories() { printf 'demo\\t${root}/src\\t${root}/work\\n'; }
`);

  const factoryCalls = path.join(root, 'factory.calls');
  const systemdCalls = path.join(root, 'systemd.calls');
  const factoryBin = path.join(binDir, 'factory');
  const slots = withSlots
    ? {
      supported: true,
      free: [1],
      used: [],
    }
    : {
      supported: false,
      reason: 'тест без слотов',
    };
  const refusalText = refusal
    ?? 'runner preflight не пройден: недоступны codex '
      + '[FACTORY_ERROR=runner_preflight_unavailable RUNNERS=codex]';

  await writeFile(factoryBin, `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${factoryCalls}"
case "$1" in
  check)
    echo "OK profile=demo catalog=${'b'.repeat(64)} route=feature" \
      "delivery=disabled instrumentation=disabled"
    exit 0 ;;
  slots) echo '${JSON.stringify(slots)}'; exit 0 ;;
  runners) printf 'claude\\ncodex\\n'; exit 0 ;;
esac
exit 0
`, { mode: 0o755 });

  // systemd-run-заглушка: журналирует argv, поднимает «живого» оркестратора
  // (cmdline содержит bin/factory и номер задачи) и пишет реестр прогона —
  // ровно то, что ждёт подтверждение запуска в startRoutePipeline.
  await writeFile(path.join(binDir, 'systemd-run'), `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo "systemd 252 (test)"; exit 0; fi
printf '%s\\n' "$*" >> "${systemdCalls}"
seen=""; task=""; previous=""; runner=""; expected=""; dispatch=""
for a in "$@"; do
  case "$previous" in
    --runner-primary) runner="$a" ;;
    --expected-catalog-hash) expected="$a" ;;
    --queue-dispatch-id) dispatch="$a" ;;
  esac
  if [ -n "$seen" ] && [ -z "$task" ]; then task="$a"; fi
  if [ "$a" = "${factoryBin}" ]; then seen=1; fi
  previous="$a"
done
[ -n "$task" ] || exit 1
# Отказ runner preflight: движок печатает типизированный маркер и уходит ДО создания
# попытки — на диске остаётся только launch.log. Регистрация transient-юнита при этом
# успешна, поэтому здесь exit 0: провал виден GrigDesk не по коду, а по состоянию.
if [ -f "${path.join(root, 'preflight-fails')}" ]; then
  cat "${path.join(root, 'refusal.txt')}" >> "${stateDir}/t$task.launch.log"
  exit 0
fi
# «Живой» оркестратор: '; :' после sleep запрещает bash exec-оптимизацию последней
# команды — иначе cmdline потеряет маркеры bin/factory и номер задачи. Потоки
# отвязаны, чтобы execFile не ждал закрытия pipe до конца sleep.
bash -c 'sleep 30; :' "${factoryBin}" "$task" </dev/null >/dev/null 2>&1 &
pid=$!
echo "$pid" >> "${path.join(root, 'daemon.pids')}"
${publishRegistry ? `
cat > "${stateDir}/t$task.pipeline" <<EOF
PROFILE=demo
ROUTE=feature
RUN_PROTOCOL=2
CATALOG_PROTOCOL=route-v2
CATALOG_HASH=$expected
ATTEMPT_ID=${ATTEMPT}
ROUTE_HASH=${ROUTE_HASH}
QUEUE_DISPATCH_ID=$dispatch
RUNNER_OVERRIDE_PRIMARY=$runner
DELIVERY_MODE=disabled
ORCH_PID=$pid
STALLED_HUMAN=0
WF_STATUS=running
EOF
` : ''}
exit 0
`, { mode: 0o755 });
  // При отказе preflight юнит не живёт, но после снятия флага тот же запуск обязан
  // подтверждаться как обычно — иначе тест повторного старта проверял бы заглушку,
  // а не снятие pending-marker.
  await writeFile(path.join(binDir, 'systemctl'), preflightFlag || refusal
    ? `#!/usr/bin/env bash
if [ "$2" = show ]; then echo 'LoadState=loaded'; echo 'ExecMainStatus=73'; exit 0; fi
if [ -f "${path.join(root, 'preflight-fails')}" ]; then echo inactive; exit 3; fi
echo active
exit 0
`
    : (unitActive
      ? `#!/usr/bin/env bash
if [ "$2" = show ]; then echo 'LoadState=loaded'; echo 'ExecMainStatus=0'; exit 0; fi
if [ -f "${path.join(root, 'unit-state')}" ]; then
  state="$(cat "${path.join(root, 'unit-state')}")"
  if [ "$state" = bus-error ]; then echo 'Failed to connect to bus' >&2; exit 1; fi
  echo "$state"
  [ "$state" = active ] && exit 0
  [ "$state" = unknown ] && exit 4
  exit 3
fi
echo active
exit 0
`
      : `#!/usr/bin/env bash
if [ "$2" = show ]; then echo 'LoadState=not-found'; exit 0; fi
echo inactive
exit 3
`), { mode: 0o755 });

  await writeFile(path.join(root, 'refusal.txt'), `${refusalText}\n`);

  if (preflightFlag || refusal) {
    await writeFile(path.join(root, 'preflight-fails'), '1\n');
  }

  const oldPath = process.env.PATH;

  process.env.PATH = `${binDir}:${oldPath}`;
  t.after(() => {
    process.env.PATH = oldPath;
  });

  const config = {
    factoryHome: path.join(root, 'engine'),
    factoryBin,
    factoryConfigRoot: path.join(root, 'config'),
    factoryControlDir: path.join(root, 'control'),
    routesDir: path.join(root, 'routes'),
    ticketsDir: path.join(root, 'tickets'),
    stateDir,
    profilesDir,
    factoryProfile: 'demo',
    ...(sourceFixture ? {
      analysisDir: sourceFixture.config.analysisDir,
      factoryTaskSourcesPath: sourceFixture.config.factoryTaskSourcesPath
        || path.join(stateDir, 'factory-task-sources.json'),
    } : {}),
  };

  if (ledgerTask !== null) {
    await writeOpenLedgerAttempt(config, root, ledgerTask);
  }
  // Журнал по умолчанию выключен; тестам диагностики нужен поток, складывающий строки pino.
  const logs = [];
  const app = suppliedApp || Fastify(captureLogs
    ? {
      logger: {
        level: 'info',
        base: null,
        timestamp: false,
        stream: {
          write(line) {
            logs.push(JSON.parse(line));
          },
        },
      },
    }
    : { logger: false });
  const auth = { internalToken: 'runner-internal-secret', cliToken: 'runner-cli-secret' };

  if (withAuth) {
    await app.register(authPlugin, {
      authStore: { isConfigured: () => true, isValidSession: () => false },
      ...auth,
    });
  }

  const factoryState = {
      discoverProfiles() {
        return ['demo'];
      },
      async primaryProfile() {
        return 'demo';
      },
      async readRegistry(id) {
        return { registry: parsePipeline(await readFile(path.join(stateDir, `t${id}.pipeline`), 'utf8')) };
      },
      // Сирота close/stop читает журнал задачи настоящим trusted-ридером: подменять
      // состояние ledger в юнит-тесте значило бы проверять не тот код.
      readOrphanLedger: async (id) => readFactoryOrphanLedger({
        controlDir: config.factoryControlDir,
        task: id,
      }),
      /**
       * Проверяет только дочерний процесс локального тестового движка.
       * Чужой PID не считается подтверждением запуска нужного номера.
       */
      isDaemonAlive(orchPid, task) {
        try {
          const argv = readFileSync(`/proc/${Number(orchPid)}/cmdline`, 'utf8').split('\0').filter(Boolean);

          return argv.some((a) => a.endsWith('/bin/factory')) && argv.includes(String(task));
        } catch { return false; }
      },
      async catalog(profile) {
        return profile === 'demo'
          ? {
            routes: ['feature'],
            catalogHash: 'b'.repeat(64),
            routeOptions: {
              feature: {
                deliveryMode: 'disabled',
                instrumentationMode: 'disabled',
                instrumentationRequired: false,
              },
            },
          }
          : null;
      },
  };

  if (sourceFixture) {
    factoryState.readTrustedAttempt = async (id) => {
      const { registry } = await factoryState.readRegistry(id);

      return {
        profile: registry.PROFILE,
        route: registry.ROUTE,
        catalogHash: registry.CATALOG_HASH,
        attempt: registry.ATTEMPT_ID,
        queueDispatchId: registry.QUEUE_DISPATCH_ID,
      };
    };
    factoryState.readTrustedTicketProof = async (id) => {
      const { registry } = await factoryState.readRegistry(id);
      const ticket = JSON.parse(await readFile(path.join(config.ticketsDir, `t${id}.ticket.json`), 'utf8'));

      return {
        attempt: registry.ATTEMPT_ID,
        queueDispatchId: registry.QUEUE_DISPATCH_ID,
        ticketHash: factoryTicketHash(ticket),
      };
    };
  }

  await app.register(factoryModule, {
    factoryState,
    config,
    prefs: { read: () => ({}) },
    tracker: sourceFixture?.tracker || tracker,
    analyzer: sourceFixture?.analyzer || {
      readClarifications: async () => clarifications,
      readOpenQuestions: async () => openQuestions,
      async get() {
        return null;
      },
    },
    internalToken: withAuth ? auth.internalToken : '',
  });
  await app.ready();
  t.after(async () => {
    await app.close();

    const pids = await readFile(path.join(root, 'daemon.pids'), 'utf8').catch(() => '');

    for (const pid of pids.split('\n').filter(Boolean)) {
      try { process.kill(Number(pid)); } catch { /* уже ушёл */ }
    }

    await rm(root, { recursive: true, force: true });
  });

  return {
    app,
    root,
    config,
    factoryCalls,
    systemdCalls,
    auth,
    factoryState,
    logs,
  };
}

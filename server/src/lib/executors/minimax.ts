// MiniMax Code подключён по ACP: на каждый ход поднимается `mcode acp`, сессия хранится
// в data dir CLI и восстанавливается по id. Рабочие инструменты GrigDesk агент получает
// MCP-сервером `grigdesk-work` в параметрах сессии.
import { npmLatest } from './_npmLatest.ts';
import { directSshSetting } from './_directSshPolicy.ts';
import type { ExecutorProbe, ProviderInstallationContext } from './index.ts';
import { findMinimaxCredentialFile } from '../minimax/credentials.ts';
import {
  MINIMAX_AUTH_PROFILE_ID,
  MINIMAX_COMMANDS,
  MINIMAX_EFFORT_HINTS,
  MINIMAX_FACTORY_VERSIONS,
  MINIMAX_HOST_SECURITY_PROFILE,
  MINIMAX_PACKAGE_ID,
  MINIMAX_RETRY_CONTRACT,
  minimaxSeedModels,
} from '../minimax/profile.ts';
import { runMinimaxTurn } from '../minimax/runtime.ts';
import { npmInstallCommand } from '../providerInstall/commands.ts';
import { externalPackages } from '../providerInstall/externalPackages.ts';
import { execFile } from '../providerInstall/externalCliProcess.ts';

const OFFICIAL_INSTALLER = 'curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash';
const WINDOWS = process.platform === 'win32';
const DESKTOP = WINDOWS || process.platform === 'darwin';
const NPM_INSTALL = (WINDOWS ? 'npm.cmd' : 'npm') + ' install -g '
  + MINIMAX_PACKAGE_ID + '@' + MINIMAX_FACTORY_VERSIONS.at(-1)
  + ' --include=optional "--allow-scripts=@minimax-ai/code,better-sqlite3"';
const LOGIN_COMMAND = (WINDOWS ? 'mcode.cmd' : 'mcode') + ' login --region global';

interface MinimaxConfig {
  minimaxBin: string;
  minimaxHome: string;
}

/**
 * Проверка установленного CLI: `mcode --version` печатает версию одной строкой.
 * Ошибка запуска означает «не установлен», а не сбой сервера.
 */
function probe(bin: string): Promise<ExecutorProbe> {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 10_000 }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, version: null });

        return;
      }

      resolve({ ok: true, version: String(stdout || '').trim().slice(0, 60) || null });
    });
  });
}

// Без аннотации типа: параметры уже типизированы, а контракт реестра сверяет сам реестр
// (как у kimi.ts) — строгая контравариантность иначе требует unknown у каждого параметра.
const adapter = {
  id: 'minimax',
  name: 'MiniMax Code',
  vendor: 'MiniMax',
  color: '#E73562',
  order: 7,
  type: 'universal',
  // Рабочие инструменты GrigDesk приходят MCP-сервером `grigdesk-work` в параметрах сессии.
  workToolsTransport: 'mcp',
  // Привязка сессии server-owned: окно не сможет назначить чату чужой id сессии.
  sessionBinding: {
    authProfileId: () => MINIMAX_AUTH_PROFILE_ID,
    securityProfile: () => MINIMAX_HOST_SECURITY_PROFILE,
  },
  install: DESKTOP ? NPM_INSTALL : OFFICIAL_INSTALLER,
  login: LOGIN_COMMAND,
  statusPage: 'https://status.minimax.io',
  retryContract: MINIMAX_RETRY_CONTRACT,
  inTurnInput: {
    protocol: 1,
    text: true,
    confirmation: 'forwarded' as const,
  },
  // Родной `/compact` в ACP есть, но живая проверка не проводилась: сжимаем выжимкой.
  compaction: { kind: 'summary' },
  workdir: (_config: unknown) => ({ switch: 'reseed', roots: 'single' }),
  effortHints: MINIMAX_EFFORT_HINTS,

  /**
   * Обычная npm-identity: опись находит копии пакета и его bin.
   */
  externalCli(_config: unknown, _home: unknown) {
    return {
      ...externalPackages.minimax,
      verifySqlite: true,
      configKey: 'minimaxBin',
      envKey: 'GRIGDESK_MINIMAX_BIN',
    };
  },

  /**
   * Общий lifecycle выбирает и проверяет npm на машине сервера.
   * Версия маршрута конвейера остаётся отдельной от цели установки из обзора.
   */
  installation: (_config: unknown, context?: ProviderInstallationContext) => {
    const install = context?.npm
      ? npmInstallCommand(MINIMAX_PACKAGE_ID, context.npm, {
        binName: 'mcode',
        configKey: 'minimaxBin',
        envKey: 'GRIGDESK_MINIMAX_BIN',
      })
      : {
        executable: '/bin/bash',
        args: ['-o', 'pipefail', '-c', OFFICIAL_INSTALLER],
        command: OFFICIAL_INSTALLER,
        fallbackCommand: OFFICIAL_INSTALLER,
      };

    return {
      install,
      update: { ...install },
      manualInstallCommand: DESKTOP ? NPM_INSTALL : OFFICIAL_INSTALLER,
      loginCommand: LOGIN_COMMAND,
      loginArgs: ['login', '--region', 'global'],
    };
  },

  /**
   * Запрет держится на мосту разрешений: команду агента общая политика проверяет
   * до показа человеку. Это рубеж кооперативного агента, а не изоляция процесса.
   */
  directSshPolicy() {
    return {
      enforcement: 'command-hook',
      note: 'GrigDesk проверяет команды, для которых MiniMax запросил разрешение.',
    };
  },

  /**
   * Опасный тумблер общего вида: смысл и подтверждение совпадают у всех исполнителей,
   * способ обеспечения каждый адаптер объявляет сам.
   */
  settings() {
    return [directSshSetting({
      note: 'При запросе разрешения SSH блокируется. Без запроса возможно лишь предупреждение после команды.',
    })];
  },

  bin(config: MinimaxConfig) {
    return config.minimaxBin;
  },

  probe(config: MinimaxConfig) {
    return probe(config.minimaxBin);
  },

  /**
   * Проверяем наличие файла входа и статус профиля, если CLI его публикует.
   * Содержимое auth.json доступно только mcode, авторизацией владеет `mcode login`.
   */
  async auth(config: MinimaxConfig) {
    const credential = await findMinimaxCredentialFile(config.minimaxHome);

    if (credential) {
      return {
        mode: 'cli',
        label: 'CLI хоста (mcode login)',
        available: true,
      };
    }

    return {
      mode: 'none',
      label: 'не авторизован (mcode login)',
      available: false,
    };
  },

  /**
   * «Авто» — политика ответов GrigDesk на запросы агента (классификатор), сам агент
   * продолжает спрашивать. «Без подтверждений» — родной bypassPermissions самого mcode.
   */
  async modes() {
    return [
      {
        id: 'default',
        order: 1,
        label: 'Спрашивать',
        hint: 'MiniMax сам решает, когда спросить. Файлы проекта и временной папки может менять без вопроса.',
        labelKey: 'core.agentModeAsk',
        hintKey: 'core.minimaxModeAskHint',
      },
      {
        id: 'auto',
        order: 2,
        label: 'Авто',
        hint: 'GrigDesk одобряет запросы чтения, поиска и размышления. Остальные запросы показывает вам.',
        labelKey: 'core.agentModeAuto',
        hintKey: 'core.minimaxModeAutoHint',
      },
      {
        id: 'plan',
        order: 3,
        label: 'План',
        hint: 'Сначала составить план и дождаться его подтверждения.',
        labelKey: 'core.minimaxModePlan',
        hintKey: 'core.minimaxModePlanHint',
      },
      {
        id: 'yolo',
        order: 4,
        label: 'Без подтверждений',
        hint: 'MiniMax Code действует без запроса разрешений. '
          + 'Режим недоступен при запрете прямого SSH или доступа к БД.',
        labelKey: 'core.minimaxModeBypass',
        hintKey: 'core.minimaxModeBypassHint',
      },
    ];
  },

  seedModels: minimaxSeedModels,

  commands() {
    return [...MINIMAX_COMMANDS];
  },

  // Каталог version-pinned: живой список сессии требует входа и зависит от тарифа.
  catalog() {
    return minimaxSeedModels();
  },

  modelFamily(model: { id?: unknown; family?: unknown } | null | undefined) {
    return String(model?.id || model?.family || '');
  },

  run(options: Parameters<typeof runMinimaxTurn>[0]) {
    return runMinimaxTurn(options);
  },

  latestVersion() {
    return npmLatest(MINIMAX_PACKAGE_ID);
  },
};

export default adapter;

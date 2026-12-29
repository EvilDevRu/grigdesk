import type { ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import type { MinimaxMcpServer } from './runtime.ts';

export interface MinimaxLaunchConfig {
  minimaxBin?: unknown;
  minimaxHome?: unknown;
}

export interface MinimaxLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwdReal: string;
  container?: {
    cwd: string;
    watch: (child: ChildProcess) => void;
    mcpServer?: MinimaxMcpServer;
    relay?: (request: unknown) => Promise<unknown>;
    cleanup: () => Promise<void>;
  };
}

/**
 * Запуск `mcode acp` на хосте: прямой дочерний процесс сервера, без песочницы.
 * Окружение — caller-env чата плюс адресный data dir самого mcode, чтобы сессии и
 * вход не зависели от профиля окружения сервера.
 */
export async function buildMinimaxLaunch({
  config,
  cwd,
  env,
}: {
  config: MinimaxLaunchConfig;
  cwd: unknown;
  env?: NodeJS.ProcessEnv;
}): Promise<MinimaxLaunch> {
  const bin = String(config.minimaxBin || '').trim();
  const home = String(config.minimaxHome || '').trim();

  if (!bin) {
    throw Object.assign(new Error('Не задан бинарник MiniMax Code (mcode).'), {
      code: 'minimax_bin_invalid',
    });
  }
  if (!home) {
    throw Object.assign(new Error('Не задан каталог данных MiniMax Code.'), {
      code: 'minimax_home_invalid',
    });
  }

  const cwdReal = await fs.realpath(String(cwd || '')).catch(() => '');
  const stat = cwdReal ? await fs.stat(cwdReal).catch(() => null) : null;

  if (!stat?.isDirectory()) {
    throw Object.assign(new Error('Рабочая папка чата недоступна.'), {
      code: 'minimax_cwd_invalid',
    });
  }

  return {
    command: bin,
    args: ['acp'],
    env: { ...env, MINIMAX_DATA_DIR: home },
    cwdReal,
  };
}

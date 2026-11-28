import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { dataHome, dataPath } from '../../shared/runtime/dataHome.ts';
import { decodeDeepSeekHostContract } from '../../shared/chat/deepSeekBinary.ts';
import {
  fetchDeepSeekRelease, LATEST_RELEASE,
} from '../src/lib/deepseek/distributionSource.ts';
import { installBinary, type InstallOptions, type InstallResult } from '../src/lib/deepseek/installer.ts';

const GLM_MODES = ['api', 'coding-plan'] as const;
const repository = fileURLToPath(new URL('../..', import.meta.url));

type GlmMode = typeof GLM_MODES[number];

interface ReleaseSummary {
  release: {
    tag: string;
    file: string;
    binaryVersion: string;
  };
}

interface ParsedArguments {
  options: InstallOptions & { hostContract: string };
  release?: string;
  serverVersion?: string;
  platform?: string;
  arch?: string;
}

/**
 * Источник candidate — либо готовый файл (--binary), либо релиз grigdesk-dsh (--release latest
 * или тег); одновременная передача запрещена до каких-либо файловых эффектов. Остальные пути
 * задаёт установленный потребитель: target, host-contract и фактический режим GLM.
 * Неизвестные и повторные флаги отвергаются до lock, probes и загрузки.
 */
function parseArguments(args: string[]): ParsedArguments {
  const flags = new Map<string, string>();
  const allowed = ['--binary', '--release', '--target', '--host-contract', '--releases-dir',
    '--glm-mode', '--server-version', '--platform', '--arch'];
  const plain = new Set(['--glm-mode', '--release', '--server-version', '--platform', '--arch']);

  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]!;
    const value = args[index + 1];

    if (!allowed.includes(name) || flags.has(name) || !value || value.startsWith('--')) {
      throw new Error('Некорректные аргументы установщика');
    }

    flags.set(name, plain.has(name) ? value : path.resolve(value));
  }

  for (const required of ['--target', '--host-contract']) {
    if (!flags.has(required)) {
      throw new Error('Не задан обязательный путь установщика');
    }
  }

  if (flags.has('--binary') === flags.has('--release')) {
    throw new Error('Нужен ровно один источник: --binary или --release');
  }

  const glmMode = flags.get('--glm-mode');

  if (glmMode !== undefined && !GLM_MODES.includes(glmMode as GlmMode)) {
    throw new Error('Неизвестный режим GLM установщика');
  }

  if ((flags.has('--platform')) !== flags.has('--arch')) {
    throw new Error('--platform и --arch задаются вместе');
  }

  return {
    options: {
      binary: flags.get('--binary') ?? '',
      target: flags.get('--target')!,
      hostContract: flags.get('--host-contract')!,
      releasesDir: flags.get('--releases-dir') ?? path.join(
        dataPath(dataHome({ env: process.env, home: os.homedir() }), 'deepseekRuntime'), 'releases',
      ),
      // Без флага admission сверяется с режимом из host-контракта, а не с захардкоженным api.
      ...(glmMode ? { glmMode: glmMode as GlmMode } : {}),
    },
    release: flags.get('--release'),
    serverVersion: flags.get('--server-version'),
    platform: flags.get('--platform'),
    arch: flags.get('--arch'),
  };
}

/**
 * Версия сервера по умолчанию — VERSION корня потребителя; manifest задаёт её минимум.
 * Явное --server-version нужно установленным копиям без исходников рядом.
 */
async function currentServerVersion(explicit?: string): Promise<string> {
  if (explicit) {
    return explicit;
  }

  return (await fs.readFile(path.join(repository, 'VERSION'), 'utf8')).trim();
}

/**
 * Релиз скачивается в приватный staging рядом с target и уходит туда же после установки
 * (успешной или нет). Ошибка аргументов имеет код 2, отказ загрузки или установки — код 1.
 * Предупреждение памяти выводится только после успешной публикации несовместимого ELF.
 */
async function main(): Promise<void> {
  let parsed: ParsedArguments;

  try {
    parsed = parseArguments(process.argv.slice(2));
  } catch {
    process.stderr.write('Использование: deepseekInstall.mts (--binary <ELF> | --release latest|<tag>) '
      + '--target <путь> --host-contract <файл> [--releases-dir <каталог>] '
      + '[--glm-mode api|coding-plan] [--server-version <X.Y.Z>] [--platform <p> --arch <a>]\n');
    process.exitCode = 2;

    return;
  }

  try {
    const { options, release, serverVersion, platform, arch } = parsed;
    let result: InstallResult;
    let summary: ReleaseSummary | undefined;

    if (release) {
      const hostContract = decodeDeepSeekHostContract(
        JSON.parse(await fs.readFile(options.hostContract, 'utf8')),
      );
      const download = await fetchDeepSeekRelease({
        tag: release,
        hostContract,
        glmMode: options.glmMode ?? hostContract.glm.mode,
        serverVersion: await currentServerVersion(serverVersion),
        stagingDir: path.dirname(options.target),
        platform,
        arch,
      });

      try {
        // Загрузчик уже сверил поток с manifest; установщик проверяет SHA своей копии,
        // чтобы подмена staging между загрузкой и копированием не прошла молча.
        result = await installBinary({
          ...options, binary: download.file, expectedSha256: download.asset.sha256,
        });
      } finally {
        await download.cleanup();
      }

      summary = {
        release: {
          tag: download.manifest.tag,
          file: download.asset.file,
          binaryVersion: download.asset.binaryVersion,
        },
      };
    } else {
      result = await installBinary(options);
    }

    process.stdout.write(`${JSON.stringify({ ...result, ...summary })}\n`);

    if (result.memory === 'resets') {
      process.stderr.write('чаты DeepSeek/GLM начнут память заново, лента сохранится\n');
    }
  } catch (error) {
    process.stderr.write(`Установка DeepSeek не выполнена: ${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}

await main();

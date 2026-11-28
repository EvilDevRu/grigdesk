import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeDeepSeekHostContract } from '../../shared/chat/deepSeekBinary.ts';
import distribution from '../deepseek-distribution.json' with { type: 'json' };
import { fetchDeepSeekRelease } from '../src/lib/deepseek/distributionSource.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Отдельная установка скачивает готовый ELF релиза grigdesk-dsh для платформы хоста,
 * сверяет manifest, host-контракт дерева, sha256 sidecar и байты тем же кодом, что сервер.
 * Результат — `<out-dir>/deepseek` плюс manifest и sidecar рядом для журнала; в stdout JSON.
 * Аргументы строгие: неизвестный флаг или лишний аргумент — код 2 до сети.
 * Пара --api-base/--download-origin позволяет проверять загрузку через loopback-двойник.
 */
function parseArguments(args: string[]): {
  tag: string;
  outDir: string;
  serverVersion: string;
  apiBase?: string;
  downloadOrigin?: string;
} {
  const flags = new Map<string, string>();
  const allowed = ['--tag', '--out-dir', '--server-version', '--api-base', '--download-origin'];

  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]!;
    const value = args[index + 1];

    if (!allowed.includes(name) || flags.has(name) || !value || value.startsWith('--')) {
      throw new Error('Некорректные аргументы');
    }

    flags.set(name, name === '--out-dir' ? path.resolve(value) : value);
  }

  if (!flags.has('--out-dir')) {
    throw new Error('Не задан каталог');
  }

  if (flags.has('--api-base') !== flags.has('--download-origin')) {
    throw new Error('--api-base и --download-origin задаются вместе');
  }

  return {
    tag: flags.get('--tag') ?? distribution.tag,
    outDir: flags.get('--out-dir')!,
    serverVersion: flags.get('--server-version') ?? '',
    apiBase: flags.get('--api-base'),
    downloadOrigin: flags.get('--download-origin'),
  };
}

/**
 * Аргументы разбираются до сети; любая ошибка загрузки или сверки — код 1 с причиной в stderr.
 * Успех оставляет в каталоге шага проверенный ELF, manifest и sidecar и печатает JSON в stdout.
 */
async function main(): Promise<void> {
  let parsed: ReturnType<typeof parseArguments>;

  try {
    parsed = parseArguments(process.argv.slice(2));
  } catch {
    process.stderr.write('Использование: node server/scripts/fetchDeepSeekRelease.mts '
      + '[--tag latest|<тег>] --out-dir <каталог> [--server-version <X.Y.Z>] '
      + '[--api-base <URL> --download-origin <URL>]\n');
    process.exitCode = 2;

    return;
  }

  try {
    const hostContract = decodeDeepSeekHostContract(JSON.parse(await fs.readFile(
      path.join(root, 'server/deepseek-host-contract.json'), 'utf8',
    )));
    const serverVersion = parsed.serverVersion
      || (await fs.readFile(path.join(root, 'VERSION'), 'utf8')).trim();
    const download = await fetchDeepSeekRelease({
      repository: distribution.repository,
      tag: parsed.tag,
      hostContract,
      serverVersion,
      stagingDir: parsed.outDir,
      apiToken: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
      apiBase: parsed.apiBase,
      downloadOrigin: parsed.downloadOrigin,
    });

    try {
      // Проверенные байты публикуются в каталог шага с обычным именем; manifest и sidecar — для журнала.
      const published = path.join(parsed.outDir, 'deepseek');

      await fs.copyFile(download.file, published);
      await fs.chmod(published, 0o755);
      await fs.writeFile(path.join(parsed.outDir, 'manifest.json'),
        `${JSON.stringify(download.manifest, null, 2)}\n`);
      await fs.writeFile(path.join(parsed.outDir, `${download.asset.file}.sha256`),
        `${download.asset.sha256}  ${download.asset.file}\n`);
      process.stdout.write(`${JSON.stringify({
        file: published,
        tag: download.manifest.tag,
        asset: download.asset.file,
        binaryVersion: download.asset.binaryVersion,
        packageId: download.asset.packageId,
      })}\n`);
    } finally {
      await download.cleanup();
    }
  } catch (error) {
    process.stderr.write(`Не получен ELF релиза grigdesk-dsh: ${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}

await main();

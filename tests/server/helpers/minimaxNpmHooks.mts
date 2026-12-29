// Сверяет проверенные профили хуков npm с настоящими тарболами реестра: integrity
// пакета, команды lifecycle и sha256 каждого файла хука. Нужна сеть; вызывается
// вручную при обновлении профиля и опциональным тестом, в обычный прогон не входит.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import reviewed from '../../../server/src/lib/providerInstall/npmReviewedHooks.json' with { type: 'json' };
import { sha256File } from '../../../shared/node/hash.ts';

const run = promisify(execFile);
const REGISTRY = 'https://registry.npmjs.org';

interface RegistryVersion {
  dist: {
    tarball: string;
    integrity?: string;
  };
}

/**
 * Скачивает тарбол точной версии и сверяет integrity реестра с профилем: чужой
 * тарбол не распаковывается. Файлы хуков извлекает системный tar, без скриптов npm.
 */
async function download(spec: string, integrity: string, directory: string) {
  const at = spec.lastIndexOf('@');
  const response = await fetch(`${REGISTRY}/${spec.slice(0, at)}/${spec.slice(at + 1)}`);

  if (!response.ok) {
    throw new Error(`Реестр npm ответил ${response.status} на ${spec}`);
  }

  const metadata = await response.json() as RegistryVersion;

  if (metadata.dist.integrity !== integrity) {
    throw new Error(`Integrity реестра ${spec} не совпадает с профилем`);
  }

  const tarball = Buffer.from(await (await fetch(metadata.dist.tarball)).arrayBuffer());
  const actual = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;

  if (actual !== integrity) {
    throw new Error(`Тарбол ${spec} не совпал с integrity`);
  }

  const archive = path.join(directory, 'package.tgz');

  await fs.writeFile(archive, tarball);

  return archive;
}

/**
 * Возвращает расхождения профилей с реестром; пустой список — всё совпало.
 * Проверяет integrity тарбола, команды lifecycle из package.json и sha256 файлов хуков.
 */
export async function verifyMinimaxNpmHooks(specs: readonly string[]): Promise<string[]> {
  const problems: string[] = [];
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-minimax-hooks-live-'));

  try {
    for (const spec of specs) {
      const at = spec.lastIndexOf('@');
      const profile = reviewed.find((item) => item.name === spec.slice(0, at)
        && item.reviewedVersion === spec.slice(at + 1));

      if (!profile) {
        problems.push(`${spec}: нет профиля`);
        continue;
      }

      const directory = path.join(scratch, spec.replaceAll('@', '').replaceAll('/', '-'));
      const target = path.join(directory, 'unpacked');

      await fs.mkdir(target, { recursive: true });

      try {
        const archive = await download(spec, String(profile.integrity), directory);
        const members = [
          'package/package.json',
          ...Object.keys(profile.files).map((file) => `package/${file}`),
        ];

        await run('tar', ['-xzf', archive, '-C', target, ...members]);

        const manifest = JSON.parse(
          await fs.readFile(path.join(target, 'package', 'package.json'), 'utf8'),
        ) as { scripts?: Record<string, string> };
        const hooks = Object.fromEntries(Object.entries(manifest.scripts ?? {})
          .filter(([hook]) => hook in profile.lifecycle));

        if (JSON.stringify(hooks) !== JSON.stringify(profile.lifecycle)) {
          problems.push(`${spec}: команды lifecycle разошлись`);
        }

        for (const [file, expected] of Object.entries(profile.files)) {
          const actual = await sha256File(path.join(target, 'package', file)).catch(() => null);

          if (actual !== expected) {
            problems.push(`${spec}: ${file} — sha256 не совпал`);
          }
        }
      } catch (error) {
        problems.push(`${spec}: ${(error as Error).message}`);
      }
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }

  return problems;
}

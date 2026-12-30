import fs from 'node:fs/promises';
import path from 'node:path';

import distribution from '../../../deepseek-distribution.json' with { type: 'json' };
import type { ProviderDistributionRequest } from '../../../../shared/chat/providersContracts.ts';
import { DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN } from '../../../../shared/node/deepSeekRelease.ts';
import { downloadReleaseArtifact } from '../../../../shared/node/releaseArchive.ts';
import { compareProductVersions } from '../../../../shared/runtime/productReleaseVersion.ts';
import { applyEnvChanges, readEnvFile, updateEnvFile } from '../envFile.ts';
import { parseGlmAccessMode } from '../glm/contract.ts';
import type { DistributionEnvironment, DistributionPlan } from '../providerInstall/distributionPlan.ts';
import { assertNoExternalCliProcess } from '../providerInstall/externalProcesses.ts';
import { InstallEnvironmentError } from '../providerInstall/npmEnvironment.ts';
import { probeDeepSeekBinary, probeDeepSeekBinaryCached } from './binaryProbe.ts';
import {
  canManageDeepSeekBinary, isWindowsHarnessPath, selectedDeepSeekBinary, type DeepSeekNpmBinding,
} from './distribution.ts';
import type { resolveHarnessRelease } from './distributionSource.ts';
import type { DeepSeekRuntimeConfig } from './runtimeProcess.ts';

type GlmMode = 'api' | 'coding-plan';

interface WindowsHarnessInput {
  config: DeepSeekRuntimeConfig & { envPath?: string };
  request: ProviderDistributionRequest;
  environment: DistributionEnvironment;
  resolveRelease(tag: string | undefined, expected: string | undefined, glm: GlmMode):
    ReturnType<typeof resolveHarnessRelease>;
  defaultGlmMode: GlmMode;
  binKey: string;
  bindingKey: string;
}

interface WindowsHarnessPorts {
  fetcher?: typeof fetch;
  probe?: typeof probeDeepSeekBinary;
}

/**
 * Windows launcher поставляется отдельным EXE. Выбираем его через общий
 * manifest, поскольку опубликованный npm-установщик не обслуживает Win32.
 */
export async function prepareWindowsHarness(input: WindowsHarnessInput,
  { fetcher = fetch, probe = probeDeepSeekBinary }: WindowsHarnessPorts = {}): Promise<DistributionPlan> {
  const { config, request, environment } = input;
  const { action } = request;
  const envPath = config.envPath;
  const root = path.join(environment.roots.dataHome, 'runtimes/deepseek-windows');
  const current = selectedDeepSeekBinary(config);
  const external = !canManageDeepSeekBinary(config);

  if (!envPath) {
    throw new InstallEnvironmentError('unsupported_action', 'Сервер не настроил файл привязки Harness');
  }

  const stored = await readEnvFile(envPath);
  const expected = {
    [input.binKey]: stored[input.binKey] ?? null,
    [input.bindingKey]: stored[input.bindingKey] ?? null,
  };
  const existing = config.deepseekNpmBinding;
  const own = existing?.kind === 'windows-release' && existing.packageRoot === root
    && isWindowsHarnessPath(root, current) && !external;
  const active = await probeDeepSeekBinaryCached(current).catch(() => null);
  const fromVersion = active?.info.binaryVersion ?? null;

  if (action === 'rollback' || action !== 'install' && !own) {
    throw new InstallEnvironmentError('unsupported_action',
      'Сначала подключите поставку Harness для Windows');
  }

  const glm = parseGlmAccessMode(environment.env.GRIGDESK_GLM_API_MODE)
    ?? (active?.info.glm.admission.some(({ mode }) => mode === 'coding-plan') ? 'coding-plan'
      : input.defaultGlmMode);
  const release = action === 'uninstall' ? null : await input.resolveRelease(
    action === 'reinstall' && fromVersion ? `v${fromVersion}` : action === 'update' ? undefined : request.tag,
    action === 'update' && request.tag !== 'latest' ? request.tag : undefined,
    glm,
  );
  const targetVersion = release?.asset.binaryVersion ?? null;

  if (action === 'update' && fromVersion && targetVersion
    && compareProductVersions(targetVersion, fromVersion) <= 0) {
    throw new InstallEnvironmentError('distribution_current', 'Уже установлен последний выпуск Harness');
  }

  /**
   * Только проверенный и закрытый файл получает публичную привязку. CAS
   * сохраняет выбор пользователя, сделанный после выдачи плана.
   */
  const activate = async (binding: DeepSeekNpmBinding | null) => {
    if (selectedDeepSeekBinary(config) !== current) {
      throw new InstallEnvironmentError('preparation_changed', 'Выбор поставки Harness изменился');
    }

    const binary = binding?.binary ?? null;
    // Windows-путь может содержать пробелы, обратные слеши и Unicode.
    // Сохраняем его в кодированной привязке вместо записи сырого пути в .env.
    const changes = {
      [input.binKey]: null,
      [input.bindingKey]: binding ? Buffer.from(JSON.stringify(binding)).toString('base64url') : null,
    };

    await updateEnvFile(envPath, changes, { expected });
    config.deepseekBin = binary ?? '';
    config.deepseekBinOverride = undefined;
    config.deepseekNpmBinding = binding;
    applyEnvChanges(changes, environment.env);
  };

  const url = release ? new URL(
    `${distribution.repository}/releases/download/${release.manifest.tag}/${release.asset.file}`,
    DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN).href : null;

  return {
    target: root,
    prefix: root,
    external,
    fromVersion,
    targetVersion,
    command: url ? `GET ${url}` : `remove ${JSON.stringify(current)}`,
    warnings: [],
    /**
     * Сначала проверяются загруженные байты и фактический runtime.
     * Привязка меняется только после обеих проверок и отменяемого этапа.
     */
    async run(signal, progress) {
      if (!release || !url) {
        await progress('cleanup');
        await assertNoExternalCliProcess(path.dirname(current), [current]);
        signal.throwIfAborted();
        await activate(null);

        return { warnings: await removeGeneration(root, current) };
      }

      await progress('download-install');
      await fs.mkdir(root, { recursive: true, mode: 0o700 });

      if (path.relative(await fs.realpath(root), root) !== '') {
        throw new InstallEnvironmentError('installation_conflict', 'Каталог Harness изменён ссылкой');
      }

      const directory = await fs.mkdtemp(path.join(root, 'generation-'));
      const binary = path.join(directory, 'deepseek.exe');
      let activated = false;

      try {
        await downloadReleaseArtifact({
          artifact: {
            url,
            size: release.asset.size,
            sha256: release.asset.sha256,
          },
          destination: binary,
          signal,
          fetcher: (source, options) => fetcher(source, {
            ...options,
            redirect: 'follow',
          }),
          progress: async () => {},
        });
        await progress('version');

        const info = await probe(binary);

        if (info.binaryVersion !== targetVersion || info.buildId !== release.asset.buildId
          || !info.glm.admission.some(({ mode }) => mode === glm)) {
          throw new InstallEnvironmentError('version_unverified', 'Метаданные Harness не совпали с выпуском');
        }

        signal.throwIfAborted();
        await activate({
          binary,
          packageRoot: root,
          kind: 'windows-release',
        });
        activated = true;

        return {
          version: info.binaryVersion,
          warnings: own ? await removeGeneration(root, current) : [],
        };
      } finally {
        if (!activated) {
          await fs.rm(directory, { recursive: true, force: true });
        }
      }
    },
  };
}

/**
 * Замена и отключение не требуют трогать внешний файл. Старый собственный
 * экземпляр сохраняется при занятости или при неизвестном состоянии Windows.
 */
async function removeGeneration(root: string, binary: string) {
  const directory = path.dirname(binary);

  try {
    if (!isWindowsHarnessPath(root, binary)
      || path.relative(await fs.realpath(directory), directory) !== '') {
      throw new Error('Путь поколения Harness изменился');
    }

    await assertNoExternalCliProcess(directory, [binary]);
    await fs.rm(directory, { recursive: true, force: true });

    return [];
  } catch {
    return [{
      code: 'deepseek_previous_copy_retained',
      message: 'Предыдущий файл Harness остался на диске.',
    }];
  }
}

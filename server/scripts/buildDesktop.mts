import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { configureDarwinProcessHelper } from '../../shared/node/processIdentity.ts';
import { readProductBuildVersion } from '../../shared/node/releaseBuild.ts';
import { configureWindowsProcessIdentity } from '../../shared/node/windowsProcessIdentity.ts';
import { buildReleaseUtility } from '../../tools/goReleaseUtility.mts';
import { FACTORY_GO_DESCRIPTOR, FACTORY_PROFILE_ABI, factoryGoBinaryPath }
  from '../src/lib/factoryGoDescriptor.ts';
import { writeReleaseManifest } from '../src/lib/releaseManifest.ts';
import { stageFactoryCandidate } from './binary/factoryCandidate.mts';
import { bundleDesktopServer } from './sea/bundle.mts';
import { collectLicenses } from './sea/dependencies.mts';
import { prepareServerResources } from './sea/prepare.mts';
import { auditStage } from './sea/stage.mts';

const execute = promisify(execFile);
const sourceRoot = path.resolve(import.meta.dirname, '../..');
const suffix = process.platform === 'win32' ? '.exe' : '';
const node = 'runtime/node/bin/node' + suffix;
const entry = 'server/desktop.cjs';

/**
 * Чтение исходников справки требует тех же нативных проверок путей, что и установленный сервер.
 * Помощники к этому моменту уже собраны для целевой ОС в приватной папке сборки.
 */
async function configureBuildReaders(work: string, directory: string): Promise<void> {
  if (process.platform === 'win32') {
    configureWindowsProcessIdentity(path.join(work, 'factory.exe'));
  } else if (process.platform === 'darwin') {
    const helper = path.join(directory, 'server/runtime/darwin-tools/process-identity');

    await configureDarwinProcessHelper(helper, await fs.readFile(helper + '.sha256', 'utf8'));
  }
}

/**
 * Проверяем вложенный Node и Windows npm из одного закреплённого архива.
 * Штатный npm используется без изменения глобальной установки Node.
 */
async function runtimeInfo(directory: string) {
  const script = 'JSON.stringify({platform:process.platform,arch:process.arch,'
    + 'node:process.versions.node,abi:process.versions.modules})';
  const runtime = JSON.parse((await execute(path.join(directory, node), ['-p', script])).stdout);
  const pin = JSON.parse(await fs.readFile(path.join(sourceRoot, 'server/build/node-runtime.json'), 'utf8'));

  if (runtime.platform !== process.platform || runtime.arch !== process.arch ||
      runtime.node !== pin.version || runtime.abi !== '137') {
    throw new Error('Вложенный Node не соответствует целевой платформе');
  }

  if (suffix || process.platform === 'darwin') {
    const modules = suffix ? 'node_modules' : 'lib/node_modules';

    await execute(path.join(directory, node), [
      path.join(directory, 'runtime/node', modules, 'npm/bin/npm-cli.js'), '--version',
    ]);
  }

  return runtime;
}

/**
 * Команды из того же коммита проходят штатную проверку версии. В Windows
 * утилиты службы Unix и локального голосового окружения отсутствуют.
 */
async function utilities(directory: string, work: string, version: string) {
  const common = ['tracker', 'pipeline', 'routes'] as const;
  const unix = ['voice', 'grigdesk-relay', 'grigdesk-ctl'] as const;
  const commands = process.platform === 'win32' ? common : [...common, ...unix];

  for (const name of commands) {
    const output = path.join(directory, 'bin', name + suffix);

    await buildReleaseUtility(name, {
      root: sourceRoot,
      output,
      cache: path.join(work, 'go'),
      version,
      env: process.env,
    });

    const identity = process.env.GRIGDESK_DESKTOP_SIGN;

    if (process.platform === 'darwin' && identity && identity !== '-') {
      await fs.chmod(output, 0o755);
      await execute('codesign', [
        '--force', '--sign', identity, '--timestamp', '--options', 'runtime', output,
      ]);
      await fs.chmod(output, 0o555);
    }
  }

  return commands.map((name) => 'bin/' + name + suffix);
}

/**
 * Хеши фабрики фиксируем после подписи. Проверка при входе сравнивает
 * фактическую архитектуру файла и ABI, в том числе после установки пакета.
 */
async function stageDesktop(work: string) {
  const directory = path.join(work, 'backend');
  const runtime = await runtimeInfo(directory);
  const version = await readProductBuildVersion(sourceRoot);

  await configureBuildReaders(work, directory);

  const assets = await prepareServerResources({
    sourceRoot,
    work,
    directory,
  });
  const commands = await utilities(directory, work, version);

  await bundleDesktopServer({
    sourceRoot,
    workDir: work,
    outfile: path.join(directory, entry),
  });
  await collectLicenses(directory, { extraPackages: assets.helpPackages });
  await fs.cp(path.join(directory, 'licenses'), path.join(directory, 'server/help/site/licenses'),
    { recursive: true });
  await fs.writeFile(path.join(directory, 'VERSION'), version + '\n');

  await stageFactoryCandidate({
    root: directory,
    binary: path.join(work, 'factory' + suffix),
    profileAbi: path.join(sourceRoot, FACTORY_PROFILE_ABI),
    os: process.platform,
    arch: process.arch,
  });

  const files = await auditStage(directory, {
    sourceRoot,
    required: [node, entry, 'server/help/help.json', 'server/help/help.en.json',
      'server/node_modules/fastify/package.json', 'licenses/THIRD-PARTY.json', 'licenses/NODE.txt',
      FACTORY_GO_DESCRIPTOR, FACTORY_PROFILE_ABI, factoryGoBinaryPath(),
      ...commands, ...assets.wrapperPaths,
      ...assets.helpers.helpers.map(({ id }) => 'server/runtime/helpers/' + id + '.mjs')],
    allowedSources: assets.wrapperPaths,
    executables: suffix ? [] : [node, factoryGoBinaryPath(), ...commands],
  });

  await writeReleaseManifest(directory, {
    version,
    runtime,
    files,
  });
}

await stageDesktop(await fs.realpath(process.argv[2]!));

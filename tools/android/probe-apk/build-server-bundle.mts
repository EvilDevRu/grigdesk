import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { rootCertificates } from 'node:tls';

import { HELP_LOCALES } from '../../../shared/help/helpContracts.ts';
import { compileHelpSources } from '../../../shared/node/helpSources.ts';
import { createRegistryPlugin, type BuildOptions } from '../../../server/scripts/sea/bundle.mts';
import { createModuleUrlsPlugin } from '../../../server/scripts/sea/moduleUrls.mts';
import { copyResources, type ResourceManifest } from '../../../server/scripts/sea/resources.mts';

const probe = import.meta.dirname;
const root = path.resolve(probe, '../../..');
const runtime = process.argv[2];

if (!runtime || !path.isAbsolute(runtime)) {
  throw new Error('Нужен абсолютный каталог staging для Android-пробы.');
}

const runtimeModule = path.join(root, 'server/src/lib/runtimePaths.ts');
const contextModule = path.join(root, 'server/src/lib/runtimeBuildContext.ts');
const require = createRequire(path.join(root, 'server/package.json'));
const { build }: { build: (options: BuildOptions) => Promise<unknown> } = require('esbuild');
const bundle = path.join(runtime, 'server-bundle.cjs');

/**
 * Зеркало задаёт сборщик локального сервера. Открытый HTTP оставляем только
 * для проверки на loopback. У приложения нет поля ввода URL или данных входа.
 */
function providerChannel(): string {
  const source = process.env.GRIGDESK_ANDROID_PROVIDER_BASE_URL;

  if (!source) {
    return '';
  }

  const url = new URL(source);
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1';

  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('Для пакетов нужен адрес HTTPS без паролей и параметров');
  }

  return url.href.replace(/\/+$/u, '');
}

/**
 * Корень общего bundle задан через __dirname. Вспомогательные входы
 * ESM получают тот же путь относительно физического URL каждого файла.
 */
function probeContext(rootExpression: string): NonNullable<BuildOptions['plugins']>[number] {
  return {
    name: 'android-probe-context',
    setup(builder) {
      builder.onLoad({ filter: /runtimeBuildContext\.ts$/ }, (args) => {
        if (args.path !== contextModule) {
          return null;
        }

        return {
          contents: `
            import { fileURLToPath } from 'node:url';

            export function runtimeBuildContext() {
              return { mode: 'source', root: ${rootExpression}, execPath: process.execPath };
            }
          `,
          loader: 'ts',
        };
      });
    },
  };
}

await build({
  absWorkingDir: root,
  entryPoints: ['server/src/app.ts'],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  packages: 'external',
  define: { 'process.env.GRIGDESK_ANDROID_PROVIDER_BASE_URL': JSON.stringify(providerChannel()) },
  plugins: [
    probeContext('__dirname'),
    createRegistryPlugin(root),
    createModuleUrlsPlugin({ root, runtimeModule }).plugin,
  ],
});

const runtimeHelpers = [
  'server/src/lib/media/ingestWorker.ts',
  'server/src/lib/packageInstall/commandSupervisor.mjs',
  'server/src/lib/providerInstall/npmGraphIntegrity.mjs',
  'server/scripts/externalCliLease.mts',
  // Эти команды принадлежат серверу. Исполнитель из отдельного APK обращается
  // к ним при отправке запроса, проверке команды и вызове инструментов проекта.
  'server/scripts/deepseekInstructionsHook.mts',
  'server/scripts/glmToolPolicyHook.mts',
  'server/src/lib/executors/_direct-ssh-policy-hook.js',
  'server/src/lib/executors/work-mcp.js',
  'server/src/lib/chat/permission-mcp.js',
  'server/src/lib/chat/storage/worker.ts',
  'server/scripts/chatStorage.mts',
];

await Promise.all(runtimeHelpers.map((entry) => build({
  absWorkingDir: root,
  entryPoints: [entry],
  outfile: path.join(runtime, entry),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  plugins: [
    probeContext(`fileURLToPath(new URL("${'../'.repeat(entry.split('/').length - 1)}", import.meta.url))`),
    createModuleUrlsPlugin({ root, runtimeModule, skip: [path.join(root, entry)] }).plugin,
  ],
})));

const resources: ResourceManifest = JSON.parse(await readFile(path.join(root, 'server/build/resources.json'), 'utf8'));
const speechResources = resources.entries.filter(({ source }) => (
  /^server\/(?:requirements-media.*\.txt|src\/lib\/(?:media|speech)\/[^/]+\.py)$/u.test(source)
));
const probeResources = [
  'server/src/lib/speech/android_whisper.py',
  'server/src/lib/speech/android-models.json',
];

await copyResources(root, runtime, {
  schema: 1,
  entries: [
    ...speechResources,
    ...probeResources.map((file) => ({ source: file, target: file, kind: 'file' as const })),
  ],
});
await writeFile(path.join(runtime, 'server/src/lib/speech/roots.pem'), rootCertificates.join('\n') + '\n');

for (const file of ['VERSION', 'server/deepseek-runtime-contract.json',
  'server/build/helpers.json', 'server/build/node-runtime.json']) {
  const destination = path.join(runtime, file);

  await mkdir(path.dirname(destination), { recursive: true });
  await cp(path.join(root, file), destination, { recursive: true });
}

for (const name of ['package.json', 'package-lock.json']) {
  await cp(path.join(root, 'server', name), path.join(runtime, name));
}

const version = (await readFile(path.join(runtime, 'VERSION'), 'utf8')).trim();
const hash = createHash('sha256').update(await readFile(bundle));

// Пробный сервер работает в режиме исходников. Записываем только поля проверенного
// каталога и сами статьи. Другие файлы рабочей копии не должны попасть в архив.
for (const locale of HELP_LOCALES) {
  const guide = await compileHelpSources(root, { version, commit: 'source' }, locale);
  const target = path.join(runtime, 'docs/grigdesk/guide', locale);
  const catalog = guide.articles.map(({ id, file, title, section, keywords }) => ({
    id,
    file,
    title,
    section,
    keywords,
  }));

  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'catalog.json'), JSON.stringify(catalog) + '\n');

  for (const article of guide.articles) {
    await writeFile(path.join(target, article.file), article.markdown);
  }

  hash.update(guide.revision);
}

const contentId = hash.digest('hex');
const identity = {
  schema: 1,
  packagingVersion: 1,
  version,
  contentId,
};

await writeFile(path.join(runtime, 'release.json'), JSON.stringify(identity) + '\n');

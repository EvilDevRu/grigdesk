import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { validatePluginPackage } from '../../server/src/lib/packageInstall/validatePackage.ts';
import { runtimeFixture } from './helpers/pluginRuntimeFixture.js';
import {
  builtPackage, command, compileConsumer, compileSourceContract, consumer,
  expectTypeFailure, filesUnder, sourceRoot, ts,
} from './helpers/pluginTypes.mjs';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const semver = requireServer('semver');
const serverConsumer = `
import type { PluginManifest, InstallablePluginManifest } from '@grigdesk/plugin-types';
import type { PluginServerAsync, PluginServerCallback, PluginServerOptions }
  from '@grigdesk/plugin-types/server';
import type { FastifyRequest } from 'fastify';
const manifest: PluginManifest = {
  id: 'consumer', api: 1, description: 'Проверка публичного v1', icon: 'assets/icon.png',
  entrypoints: { server: 'runtime/main.ts', web: { dir: 'ui', entry: 'panel.js' } },
  contributes: {
    panels: [{ title: 'Панель', group: 'rail' }],
    settings: [{ key: 'greeting', type: 'string', default: 'Привет' }],
    slots: [{ slot: 'provider.popover.after-bars', kind: 'provider-usage', default: true }],
    commands: [{ id: 'inspect', title: 'Проверить' }], themes: [],
  },
  install: { npm: [] }, engines: { grigdesk: '>=0.1.0' },
};
const installed: InstallablePluginManifest = { ...manifest, version: '1.0.0' };
// @ts-expect-error Поколение исполняемого контракта заморожено значением 1.
const badApi: PluginManifest = { ...manifest, api: 2 };
// @ts-expect-error Старый HTML-канал не входит в v1.
const legacy: PluginManifest = { ...manifest, web: 'web' };
// @ts-expect-error Модуль объявляется через entrypoints.web.
const oldModule: PluginManifest = { ...manifest, webModule: { dir: 'ui', entry: 'panel.js' } };
// @ts-expect-error Строковый nav.icon больше не является входом автора.
const oldIcon: PluginManifest = { ...manifest, nav: { path: '/x', icon: 'plugin' } };
const { description: omittedDescription, ...withoutDescription } = manifest;
const { icon: omittedIcon, ...withoutIcon } = manifest;
// @ts-expect-error Описание обязательно.
const missingDescription: PluginManifest = withoutDescription;
// @ts-expect-error Файловая иконка обязательна.
const missingIcon: PluginManifest = withoutIcon;
// @ts-expect-error Устанавливаемому пакету нужна version.
const badVersion: InstallablePluginManifest = { id: 'bad' };
declare const request: FastifyRequest;
const auth: 'session' | 'internal' | 'cli' | null | undefined = request.authKind;
// @ts-expect-error Прочие декораторы приложения не входят в публичную augmentation.
request.authPrincipal;
const asyncServer: PluginServerAsync = async (app, options) => {
  app.get('/status', async (incoming) => ({ auth: incoming.authKind }));
  options.core.emit('ready', options.plugin.id);
  options.lifecycle.prepareChange = async (change, signal) => {
    signal.throwIfAborted();
    return { commit() {}, rollback: async () => {}, afterCommit: async () => {} };
  };
};
const callbackServer: PluginServerCallback = (app, options, done) => { done(); };
declare const options: PluginServerOptions;
options.prefs.write(null);
const prefs: Record<string, unknown> = options.prefs.read();
// @ts-expect-error Внутреннего config нет.
options.config.prefsPath;
// @ts-expect-error Класс PrefsStore не выдаётся.
options.prefs.readStored();
// @ts-expect-error Бинарник выбирает ядро.
options.core.acquireKernelFileLock({ lockPath: '/unused', binary: 'flock' });
// @ts-expect-error Фабрика ошибок принадлежит ядру.
options.core.acquireKernelFileLock({ lockPath: '/unused', errorFactory: () => new Error() });
declare const handle: Awaited<ReturnType<typeof options.core.acquireKernelFileLock>>;
handle.assertHeld();
handle.assertPathIdentity();
handle.release();
// @ts-expect-error Внутреннего fd нет.
handle.inheritedFd();
// @ts-expect-error Добавлять корни нельзя.
options.core.documents.addRootProvider(() => []);
const roots = await options.core.documents.roots('chat:fixture');
const resolved = await options.core.documents.resolveAbsolute('/fixture/README.md', 'chat:fixture');
const document = await options.core.documents.read({ source: 'grigdesk', path: 'README.md' });
const content: string = document.content;
const resolvedPath: string = resolved.ref.path;
const rootId: string | undefined = roots[0]?.id;
const asset = await options.core.documents.readAsset({ source: 'grigdesk', path: 'image.png' });
const bytes: Buffer = asset.content;
const value: Promise<number> = options.core.withPathLock('key', async () => 42);
if (options.core.modelText && options.core.project && options.core.sandboxes) {
  const result = await options.core.modelText({
    modelRef: { provider: 'example', model: 'model', effort: 'high' }, message: 'данные',
    onReceipt: (receipt) => { const cost: number | null = receipt.cost; },
  });
  const reply: string = result.reply;
  const project = await options.core.project('example');
  const projectId: string = project.id;
  const overview = await options.core.sandboxes();
  // @ts-expect-error Cwd не является параметром model-only вызова.
  options.core.modelText({ modelRef: { provider: 'p', model: 'm' }, message: '', cwd: '/tmp' });
  // @ts-expect-error Дополнительного версионированного hostServices нет.
  options.hostServices;
}
const providers = await options.core.getProviders('3d');
for (const provider of providers) {
  const snapshot = provider.snapshot?.();
  if (snapshot) {
    const account: string = snapshot.accountKey;
    // @ts-expect-error Credentials не выходят через snapshot.
    snapshot.credentials;
    provider.isCurrent?.(snapshot);
  }
  provider.balance?.();
  provider.history?.();
  // @ts-expect-error Проверка актуальности требует snapshot.
  provider.isCurrent?.();
}
void [legacy, installed, badApi, badVersion, auth, asyncServer, callbackServer,
  prefs, content, resolvedPath, rootId, bytes, value];
`;
/**
 * AST проверяет замкнутость файловых ссылок, а не слова в словарях переводов.
 * Имена внутренних классов проверяются только в декларациях, JSON не сканируется на credentials.
 */
async function assertDeclarationClosure(directory) {
  const files = await filesUnder(directory);
  const declarations = files.filter((file) => file.endsWith('.d.ts'));

  assert.ok(declarations.length > 4, 'Нужна полная достижимая closure, а не четыре заглушки');

  for (const file of declarations) {
    const text = await readFile(file, 'utf8');
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    /**
     * Проверяем только узлы типов и импорта, не бизнес-строки и словари.
     * Каждый относительный импорт должен разрешаться внутри передаваемой папки.
     */
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        assert.ok(!['DocumentReader', 'PrefsStore'].includes(node.text),
          `В пакет попал внутренний тип ${node.text}: ${file}`);
      }
      if (ts.isStringLiteral(node) && (ts.isImportDeclaration(node.parent)
        || ts.isExportDeclaration(node.parent) || ts.isLiteralTypeNode(node.parent)
          && ts.isImportTypeNode(node.parent.parent))) {
        const specifier = node.text;

        assert.doesNotMatch(specifier, /server\/src/);
        assert.equal(path.isAbsolute(specifier), false, `Абсолютная ссылка: ${specifier}`);

        if (specifier.startsWith('.')) {
          const resolved = ts.resolveModuleName(specifier, file, {
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            resolveJsonModule: true,
            allowArbitraryExtensions: true,
          }, ts.sys).resolvedModule;

          assert.ok(resolved, `Неполная closure: ${file} -> ${specifier}`);
          assert.ok(!path.relative(directory, resolved.resolvedFileName).startsWith('..'),
            `Ссылка за пределы пакета: ${file} -> ${specifier}`);
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(ast);
  }
}

test('TSDK-V1-METADATA: внешняя команда создаёт переносимые entries и metadata', async (t) => {
  const directory = await builtPackage();
  const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  const fastifyVersion = requireServer('fastify/package.json').version;
  const version = (await readFile(path.join(sourceRoot, 'VERSION'), 'utf8')).trim();

  assert.equal(metadata.name, '@grigdesk/plugin-types');
  assert.equal(metadata.type, 'module');
  assert.equal(metadata.private, true);
  assert.equal(metadata.version, version);
  assert.equal(metadata.grigDeskVersion, version);
  assert.deepEqual(Object.keys(metadata.peerDependencies), ['fastify']);
  assert.deepEqual(Object.keys(metadata.exports), ['.', './server']);
  assert.ok(semver.satisfies(fastifyVersion, metadata.peerDependencies.fastify));
  assert.equal(metadata.peerDependenciesMeta.fastify.optional, true);

  for (const [key, filename] of [['.', 'index.d.ts'], ['./server', 'server.d.ts']]) {
    assert.equal(metadata.exports[key].types, `./${filename}`);
    assert.ok((await readFile(path.join(directory, filename), 'utf8')).length > 0);
  }

  await assertDeclarationClosure(directory);
});

test('TSDK-CONSUMER: внешний strict NodeNext проверяет публичные типы', async (t) => {
  const directory = await consumer(t);
  const server = await compileConsumer(directory, serverConsumer);

  assert.equal(server.code, 0, server.output);
});

test('PUBLIC-SERVER: options/core связаны с публичным контрактом', async (t) => {
  const result = await compileSourceContract(t, 'pluginPublicServer.mts');

  assert.equal(result.code, 0, result.output);
});

/**
 * Ставим реальный серверный модуль из собранного примера в тестовую регистрацию.
 * Проверяем доступность обоих маршрутов через обычный префикс плагина.
 */
async function assertExampleServer(t, payload, manifest) {
  const entries = await filesUnder(payload);
  const files = Object.fromEntries(await Promise.all(entries.map(async (file) => [
    path.relative(payload, file), await readFile(file),
  ])));
  const source = files[manifest.entrypoints.server].toString();
  const ast = ts.createSourceFile('server.js', source, ts.ScriptTarget.Latest, true);
  const routes = [];
  /**
   * Пример объявляет простой read-only маршрут литералом в вызове Fastify.get.
   * Ищем только такие вызовы, не смешивая их со статикой модуля и каталогом ядра.
   */
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'get' && node.arguments[0]
      && ts.isStringLiteral(node.arguments[0])) {
      routes.push(node.arguments[0].text);
    }

    ts.forEachChild(node, visit);
  };

  visit(ast);
  assert.ok(routes.length > 0, 'Пример регистрирует read-only GET');

  const fixture = await runtimeFixture(t, [{
    id: manifest.id,
    manifest,
    files,
  }], { sse: true });
  const response = await fixture.request('GET', `/api/ext/${manifest.id}${routes[0]}`);

  assert.equal(response.statusCode, 200, response.body);

  const usage = await fixture.request('GET', `/api/ext/${manifest.id}/provider-usage?providerId=codex`);

  assert.equal(usage.statusCode, 200, usage.body);
  assert.ok(Array.isArray(usage.json().resources));
}

test('TSDK-V1-EXAMPLE: серверный плагин собирается и проходит проверку', async (t) => {
  const directory = await consumer(t, { example: true });
  const checked = await command('npm', ['run', 'typecheck'], directory);

  assert.equal(checked.code, 0, checked.output);

  const payload = path.join(directory, 'payload');
  const built = await command('npm', ['run', 'build', '--', '--out-dir', payload], directory);

  assert.equal(built.code, 0, built.output);

  const manifest = JSON.parse(await readFile(path.join(payload, 'plugin.json'), 'utf8'));
  const validation = await validatePluginPackage(payload, {
    version: manifest.version,
    expectedId: manifest.id,
    reservedIds: new Set(['code']),
    grigDeskVersion: (await readFile(path.join(sourceRoot, 'VERSION'), 'utf8')).trim(),
  });
  const files = (await filesUnder(payload)).map((file) => path.relative(payload, file));

  assert.deepEqual(validation.npmDirs, []);
  assert.equal(manifest.api, 1);
  assert.equal(typeof manifest.description, 'string');
  assert.ok(manifest.description.trim());
  assert.equal(typeof manifest.icon, 'string');
  assert.ok(files.includes(manifest.icon));
  assert.ok(manifest.entrypoints.server);
  assert.equal(manifest.entrypoints.web, undefined);
  assert.deepEqual(manifest.contributes.panels, []);
  assert.ok(manifest.contributes.slots.some((slot) => slot.kind === 'provider-usage'));

  for (const legacy of ['web', 'webModule', 'nav', 'minGrigDeskVersion']) {
    assert.equal(legacy in manifest, false);
  }

  assert.deepEqual(manifest.install.npm, []);

  assert.ok(files.includes(manifest.entrypoints.server));
  assert.ok(files.every((file) => !/node_modules|package(?:-lock)?\.json|\.vue$|\.ts$/.test(file)));
  await assertExampleServer(t, payload, manifest);
});

for (const [label, filename, pattern, replacement, code] of [
  ['BAD-SERVER', 'server.ts', /\.emit\(\s*['"]ready['"]/, '.emit(42', 'TS2345'],
]) {
  test(`TSDK-EXAMPLE-${label}: намеренная ошибка ловится в собственной копии`, async (t) => {
    const directory = await consumer(t, { example: true });
    const baseline = await command('npm', ['run', 'typecheck'], directory);

    assert.equal(baseline.code, 0, baseline.output);

    const file = path.join(directory, 'src', filename);
    const source = await readFile(file, 'utf8');

    assert.match(source, pattern, `Нет описанной планом точки мутации в ${filename}`);
    await writeFile(file, source.replace(pattern, replacement));

    const result = await command('npm', ['run', 'typecheck'], directory);

    expectTypeFailure(result, filename, code);
  });
}

test('TSDK-DOCS: пакет типов и сборка примера описаны в документации', async () => {
  const guide = path.join(sourceRoot, 'docs/grigdesk/plugins');
  const contract = await readFile(path.join(guide, 'plugin-types.md'), 'utf8');

  assert.ok(contract.includes('npm --prefix server run build:plugin-types'));
  assert.ok(contract.includes('@grigdesk/plugin-types/server'));
  assert.ok(contract.includes('packages/plugin-types/example'));
  assert.ok((await readFile(path.join(guide, 'README.md'), 'utf8')).includes('plugin-types.md'));
});

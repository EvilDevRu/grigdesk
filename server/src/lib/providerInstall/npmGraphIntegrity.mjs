import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Внешний Node читает модули только из поставки выбранного npm. У системного
 * npm они могут лежать отдельно, тогда остаётся штатный путь через npm view.
 */
function npmModules(cli) {
  if (path.basename(cli) !== 'npm-cli.js' || path.basename(path.dirname(cli)) !== 'bin') {
    return null;
  }

  const npmPath = path.dirname(path.dirname(cli));
  const load = createRequire(cli);
  const modules = path.join(npmPath, 'node_modules');

  try {
    if (load(path.join(npmPath, 'package.json')).name !== 'npm') {
      return null;
    }

    return {
      npmPath,
      Config: load(path.join(modules, '@npmcli/config')),
      definitions: load(path.join(modules, '@npmcli/config/lib/definitions')),
      packument: load(path.join(modules, 'pacote')).packument,
      spec: load(path.join(modules, 'npm-package-arg')),
      semver: load(path.join(modules, 'semver')),
    };
  } catch {
    return null;
  }
}

/**
 * npm view сопоставляет версии по semver. Даже точная строка может выбрать
 * несколько сборок с разными суффиксами, и тогда единственной суммы нет.
 */
async function integrityOf(npm, options, name, version) {
  const spec = npm.spec.resolve(name, version);

  if (!spec.registry || spec.type !== 'version' || spec.name !== name) {
    throw new Error('Ожидалась точная версия пакета реестра');
  }

  const data = await npm.packument(spec, options);
  const versions = data.versions ?? {};
  const matches = Object.keys(versions).filter((key) => npm.semver.satisfies(key, version, true));
  const entry = versions[version];

  if (data.time?.unpublished || data.name !== name || matches.length !== 1 || matches[0] !== version
    || entry?.name !== name || entry.version !== version || typeof entry.dist?.integrity !== 'string') {
    throw new Error('Метаданные не подтверждают выбранную версию');
  }

  return entry.dist.integrity;
}

/**
 * Как и npm view, учитываем настройки реестров отдельных областей из npmrc.
 * Флаг offline и папка текущей проверки имеют приоритет над настройками пользователя.
 */
async function readIntegrity(npm, cli, cache, file) {
  const config = new npm.Config({
    ...npm.definitions,
    npmPath: npm.npmPath,
    argv: [process.argv[0], cli, 'view', '--offline', '--cache', cache, '--json'],
  });

  await config.load();

  const options = {
    ...config.flat,
    offline: true,
    ignoreScripts: true,
    fullMetadata: true,
    preferOnline: true,
    _isRoot: true,
  };
  const entries = JSON.parse(await readFile(file, 'utf8'));
  const known = new Map();
  const values = [];

  for (const [name, version] of entries) {
    const key = JSON.stringify([name, version]);

    if (!known.has(key)) {
      known.set(key, await integrityOf(npm, options, name, version));
    }

    values.push(known.get(key));
  }

  return values;
}

const [executable, cache, file] = process.argv.slice(2);
const cli = await realpath(executable);
const npm = npmModules(cli);

if (!npm) {
  process.exitCode = 78;
} else {
  try {
    const values = await readIntegrity(npm, cli, cache, file);

    process.stdout.write(JSON.stringify(values));
  } catch {
    // Ошибка чтения графа не разрешает повторную попытку с другими настройками.
    // Текст ошибки npm может содержать приватный адрес реестра.
    process.exitCode = 1;
  }
}

import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const printer = ts.createPrinter();

/**
 * Декларации собираются только во внешнюю папку, которую явно выбрал автор.
 * Непустая папка не перезаписывается: сборщик не владеет чужими файлами.
 */
async function outputDirectory() {
  const args = process.argv.slice(2);

  if (args.length !== 2 || args[0] !== '--out-dir' || !path.isAbsolute(args[1])) {
    throw new Error('Укажите --out-dir <абсолютная внешняя папка>');
  }

  const output = path.resolve(args[1]);
  const relative = path.relative(root, output);

  if (!relative || !relative.startsWith(`..${path.sep}`) && relative !== '..') {
    throw new Error('Папка результата должна находиться вне исходного дерева');
  }

  await mkdir(output, { recursive: true });

  if ((await readdir(output)).length) {
    throw new Error('Папка результата должна быть пустой');
  }

  return output;
}

/**
 * Сборка деклараций использует тот же TypeScript, что проверка сервера.
 * Ошибка emit прерывает сборку, незавершённый пакет автору не передаётся.
 */
function emitDeclarations(directory) {
  execFileSync(process.execPath, [
    '--max-old-space-size=3072', path.join(root, 'server/node_modules/typescript/bin/tsc'),
    '-p', path.join(root, 'server/tsconfig.plugin-types.json'), '--outDir', directory,
  ], { cwd: root, stdio: 'inherit' });
}

/**
 * Обход ограничен временной папкой emit и не следует по символическим ссылкам.
 * Список используется для обработки всего достижимого графа деклараций.
 */
async function declarationFiles(directory) {
  const files = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...await declarationFiles(file));
    } else if (entry.isFile() && file.endsWith('.d.ts')) {
      files.push(file);
    }
  }

  return files;
}

/**
 * Исправляем расширения только в ссылках на файлы деклараций.
 * Строки типов и названия полей сохраняются без изменений.
 */
function moduleLiteral(node) {
  return ts.isStringLiteral(node) && (ts.isImportDeclaration(node.parent)
    || ts.isExportDeclaration(node.parent)
    || ts.isLiteralTypeNode(node.parent) && ts.isImportTypeNode(node.parent.parent));
}

/**
 * Обход AST проверяет границу внутренних типов и исправляет относительные импорты.
 * Потребитель получает декларации для NodeNext без исходников сервера.
 */
async function prepareDeclaration(file, directory) {
  const source = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const json = [];
  const transformed = ts.transform(source, [(context) => {
    /**
     * Посетитель проверяет границу пакета до записи файла и сохраняет локальные типы.
     * Файловые импорты обрабатываются независимо от бизнес-строк и локальных имён типов.
     */
    const visit = (node) => {
      if (ts.isIdentifier(node) && ['DocumentReader', 'PrefsStore'].includes(node.text)) {
        throw new Error(`Внутренний тип ${node.text} в ${file}`);
      }

      if (moduleLiteral(node)) {
        const specifier = node.text;

        if (path.isAbsolute(specifier) || specifier.includes('server/src')) {
          throw new Error(`Внутренняя ссылка ${specifier} в ${file}`);
        }

        if (specifier.startsWith('.')) {
          const target = path.resolve(path.dirname(file), specifier);
          const relative = path.relative(directory, target);

          if (relative.startsWith('..')) {
            throw new Error(`Ссылка за пределы пакета: ${specifier}`);
          }

          if (specifier.endsWith('.json')) {
            json.push(relative);
          } else {
            const rewritten = specifier.replace(/\.ts$/u, '.js');

            return ts.factory.createStringLiteral(path.extname(rewritten) ? rewritten : `${rewritten}.js`);
          }
        }
      }

      return ts.visitEachChild(node, visit, context);
    };

    return (node) => ts.visitNode(node, visit);
  }]);

  try {
    await writeFile(file, printer.printFile(transformed.transformed[0]));
  } finally {
    transformed.dispose();
  }

  for (const relative of json) {
    const target = path.join(directory, relative);

    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(root, relative), target);
  }
}

/**
 * Манифест и серверный модуль используют один снимок типов.
 * Содержимое пакета не включает серверные реализации или инструменты разработки.
 */
async function buildPackage() {
  const output = await outputDirectory();
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-plugin-types-'));
  const directory = path.join(temporary, 'declarations');

  try {
    emitDeclarations(directory);

    for (const file of await declarationFiles(directory)) {
      await prepareDeclaration(file, directory);
    }

    const metadataFile = path.join(root, 'packages/plugin-types/package.json');
    const metadata = JSON.parse(await readFile(metadataFile, 'utf8'));
    const version = (await readFile(path.join(root, 'VERSION'), 'utf8')).trim();
    const entries = {
      index: 'packages/plugin-types/src/index.js',
      server: 'packages/plugin-types/src/server.js',
    };

    metadata.version = version;
    metadata.grigDeskVersion = version;
    metadata.exports = {};
    metadata.peerDependencies = { fastify: '^5.2.0' };
    metadata.peerDependenciesMeta = { fastify: { optional: true } };

    for (const [name, entry] of Object.entries(entries)) {
      metadata.exports[name === 'index' ? '.' : `./${name}`] = { types: `./${name}.d.ts` };
      await writeFile(path.join(temporary, `${name}.d.ts`), `export * from './declarations/${entry}';\n`);
    }

    await writeFile(path.join(temporary, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`);

    for (const entry of await readdir(temporary)) {
      await cp(path.join(temporary, entry), path.join(output, entry), {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
    }

    console.log(`Пакет типов собран: ${output}`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

await buildPackage();

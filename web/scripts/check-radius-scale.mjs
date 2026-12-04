#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const SCAN_ROOTS = ['web/src', 'web/dev/ui-gallery'];

const DECLARATION_PATTERN = /border-radius\s*:\s*([^;{}]+)/g;
// Микро-значения до 4 px остаются литеральными: радиус мелких индикаторов
// (галочки выбора, полосы diffstat, цветные штрихи) измеряется долями пикселя
// визуального смысла и не является ступенью общей шкалы.
const MICRO_PX = new Set(['1px', '2px', '3px']);
const RADIUS_TOKEN = /var\(--(?:radius|control-radius|overlay-dialog-radius)[a-z-]*\)/;

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function collectFiles(directory, files = []) {
  if (!fs.existsSync(directory)) {
    return files;
  }

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filePath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      collectFiles(filePath, files);
    } else if (entry.isFile() && /\.vue$|\.css$/.test(entry.name)) {
      files.push(filePath);
    }
  }

  return files;
}

/**
 * Значение декларации считается на шкале, если целиком состоит из токенов
 * (var(--radius*), var(--control-radius), var(--overlay-dialog-radius)), их calc-выражений,
 * нулей и допустимых микро-значений. Любой сырой пиксель вне этих форм — нарушение.
 */
function isValueOnScale(value) {
  const normalized = value.trim().replace(/\s+/g, ' ');

  // calc проверяется целиком до разбора по углам: пробелы внутри выражения
  // не являются границей между значениями углов.
  if (/^calc\(/.test(normalized)) {
    return RADIUS_TOKEN.test(normalized)
      && /^calc\(\s*(?:(?:var\(--[a-z0-9-]+\)|\d+px)\s*(?:[+\-*/]\s*)?)+\)$/.test(normalized);
  }

  const parts = normalized.split(' ');

  return parts.every((part) => {
    if (part === '0' || part === 'inherit' || MICRO_PX.has(part)) {
      return true;
    }

    return new RegExp(`^${RADIUS_TOKEN.source}$`).test(part);
  });
}

export function checkRadiusScale({ repoRoot = DEFAULT_REPO_ROOT, files } = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const selected = files ?? SCAN_ROOTS.flatMap((root) => collectFiles(path.resolve(resolvedRoot, root)));
  const errors = [];

  for (const absoluteFile of selected) {
    const relative = toPosix(path.relative(resolvedRoot, absoluteFile));
    const source = fs.readFileSync(absoluteFile, 'utf8');
    const lines = source.split('\n');

    lines.forEach((line, index) => {
      DECLARATION_PATTERN.lastIndex = 0;

      for (const match of line.matchAll(DECLARATION_PATTERN)) {
        if (!isValueOnScale(match[1])) {
          errors.push(`${relative}:${index + 1}: border-radius: ${match[1].trim()}`);
        }
      }
    });
  }

  return { errors };
}

function main() {
  const args = process.argv.slice(2);

  if (args.length && args[0] !== '--files') {
    process.stderr.write('Допустимо: --files <пути>\n');
    process.exitCode = 1;

    return;
  }

  const selected = args.length
    ? args.slice(1).map((file) => path.resolve(DEFAULT_REPO_ROOT, file))
    : undefined;
  const result = checkRadiusScale({ files: selected });

  if (result.errors.length > 0) {
    process.stderr.write(`Скругления вне шкалы --radius-base:\n- ${result.errors.join('\n- ')}\n`);
    process.exitCode = 1;

    return;
  }

  process.stdout.write('Radius scale: OK\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const SCAN_ROOTS = ['web/src', 'web/dev/ui-gallery'];

const DECLARATION_PATTERN = /z-index\s*:\s*([^;{}]+)/g;
// Локальный стек внутри панели (липкие шапки, ресайзеры, плашки поверх списка)
// не претендует на глобальную ось: маленькие числа и -1 остаются литеральными.
const LOCAL_MAX_Z = 6;
const LAYER_TOKEN_PATTERN = /^var\(--(ui-layer-z|z-[a-z0-9-]+)\)$/;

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
 * Значение на оси, если это токен слоя, локальный стек до 6 или -1 внутри
 * собственного stacking context. Любой другой сырой z-index конкурирует
 * с осью слоёв и обязан быть токеном из tokens.css.
 */
function isValueOnAxis(value) {
  const normalized = value.trim();

  if (normalized === 'auto' || normalized === 'inherit') {
    return true;
  }
  if (LAYER_TOKEN_PATTERN.test(normalized)) {
    return true;
  }

  const number = Number.parseFloat(normalized);

  return Number.isFinite(number) && Math.abs(number) <= LOCAL_MAX_Z;
}

export function checkZOrder({ repoRoot = DEFAULT_REPO_ROOT, files } = {}) {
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
        if (!isValueOnAxis(match[1])) {
          errors.push(`${relative}:${index + 1}: z-index: ${match[1].trim()}`);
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
  const result = checkZOrder({ files: selected });

  if (result.errors.length > 0) {
    process.stderr.write(`z-index вне оси слоёв:\n- ${result.errors.join('\n- ')}\n`);
    process.exitCode = 1;

    return;
  }

  process.stdout.write('Z order: OK\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

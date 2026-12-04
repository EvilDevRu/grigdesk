#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const SCAN_ROOTS = ['web/src', 'web/dev/ui-gallery'];

const DECLARATION_PATTERN = /font-size\s*:\s*([^;{}]+)/g;
// Относительные кегли Markdown-документов и вложенных поверхностей остаются
// относительными: em и проценты масштабируются от базы чтения, а не от шкалы.
const RELATIVE_UNITS = /(?:em|%|ch|ex)$/;
// Микро-кегли до 9 px (счётчики на миниатюрах, метки виджетов) и display-кегли
// от 17 px (заголовки страниц, hero-числа) живут вне основной шкалы чтения.
const MICRO_MAX_PX = 9;
const DISPLAY_MIN_PX = 17;

/**
 * Файлы с прямыми кеглями вне шкалы. Кластер чатов и тултипов — зона незавершённой
 * работы, остальные держат осознанные display- и микро-значения. Список сокращается:
 * перевод файла на шкалу убирает его отсюда в том же заходе.
 */
const LEGACY_FONT_FILES = new Set([
  'web/src/features/help/HelpBrowser.vue',
  'web/src/shared/layout/ComputerResourcesPanel.vue',
  'web/src/shared/layout/LockOverlay.vue',
  'web/src/shared/layout/MachineWelcome.vue',
  'web/src/shared/ProviderInstallDialog.vue',
  'web/src/styles/base.css',
  'web/src/styles/components/actions.css',
  'web/src/styles/components/feedback.css',
  'web/src/styles/components/overlays.css',
  'web/src/styles/components/selection.css',
  'web/src/views/BoardView.vue',
  'web/src/views/chat/ChatList.vue',
  'web/src/views/chat/ChatSession.vue',
  'web/src/views/chat/ChatStatusBar.vue',
  'web/src/views/chat/ChatWorkdir.vue',
  'web/src/views/diff/DiffPanel.vue',
  'web/src/views/NoAccessView.vue',
  'web/src/views/projects/ProjectAvatar.vue',
  'web/src/views/settings/pages/PluginPage.vue',
  'web/src/views/settings/PluginInstallDialog.vue',
  'web/src/views/settings/ProviderMcpStatus.vue',
  'web/src/views/TaskModal.vue',
  'web/src/views/TelegramView.vue',
]);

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
 * Значение на шкале, если это токен (--font-* или ролевой --*-*-size), calc от него,
 * относительная единица (em/%), микро-кегль до 9 px или display-кегль от 17 px.
 * Остальные прямые px и rem запрещены: кегли чтения идут только через шкалу.
 */
function isValueOnScale(value) {
  const normalized = value.trim().replace(/\s+/g, ' ');

  if (normalized === 'inherit' || normalized === '0') {
    return true;
  }
  if (/^var\(--/.test(normalized) || RELATIVE_UNITS.test(normalized)) {
    return true;
  }
  if (/^calc\(/.test(normalized) && /var\(--/.test(normalized)) {
    return true;
  }
  // Fluid-заголовки на clamp остаются display-кеглем, если весь диапазон от 17 px.
  if (/^clamp\(/.test(normalized)) {
    const range = normalized.match(/([0-9.]+)px/g) ?? [];

    return range.length > 0
      && range.every((raw) => Number.parseFloat(raw) >= DISPLAY_MIN_PX);
  }

  const px = normalized.match(/^([0-9.]+)px$/);

  if (!px) {
    return false;
  }

  const number = Number.parseFloat(px[1]);

  return number <= MICRO_MAX_PX || number >= DISPLAY_MIN_PX;
}

export function checkFontScale({ repoRoot = DEFAULT_REPO_ROOT, files } = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const selected = files ?? SCAN_ROOTS.flatMap((root) => collectFiles(path.resolve(resolvedRoot, root)));
  const errors = [];

  for (const absoluteFile of selected) {
    const relative = toPosix(path.relative(resolvedRoot, absoluteFile));
    const legacy = LEGACY_FONT_FILES.has(relative);
    const source = fs.readFileSync(absoluteFile, 'utf8');
    const lines = source.split('\n');

    lines.forEach((line, index) => {
      DECLARATION_PATTERN.lastIndex = 0;

      for (const match of line.matchAll(DECLARATION_PATTERN)) {
        if (!legacy && !isValueOnScale(match[1])) {
          errors.push(`${relative}:${index + 1}: font-size: ${match[1].trim()}`);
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
  const result = checkFontScale({ files: selected });

  if (result.errors.length > 0) {
    process.stderr.write(`Кегли вне шкалы --font-base:\n- ${result.errors.join('\n- ')}\n`);
    process.exitCode = 1;

    return;
  }

  process.stdout.write('Font scale: OK\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

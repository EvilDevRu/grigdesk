import { promises as fs } from 'node:fs';
import path from 'node:path';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { readContainedText } from '../../../../shared/node/readContainedText.ts';

import { externalPackages } from './externalPackages.ts';

export const windowsCommandSuffixes = ['', '.cmd', '.ps1', '.exe', '.bat', '.com'];

/**
 * Windows запускает физический bin из manifest. Сценарии cmd/PowerShell
 * остаются терминальными обёртками и не получают выполнение от сервера.
 */
export async function windowsNpmBins(root: string, packageId: string,
  version?: string | null): Promise<Map<string, string>> {
  const bins = new Map<string, string>();

  // Для отсутствующего пакета в PATH незачем запускать фабрику. Метаданные
  // существующего пакета по-прежнему читаются только через защищённый дескриптор.
  if (!await fs.lstat(root).then((entry) => entry.isDirectory(), () => false)) {
    return bins;
  }

  const text = await readContainedText(root, 'package.json', 128 * 1024).catch(() => null);
  const manifest: unknown = text ? JSON.parse(text) : null;

  if (!isRecord(manifest) || manifest.name !== packageId || version && manifest.version !== version) {
    return bins;
  }

  const entries = typeof manifest.bin === 'string'
    ? [[packageId.split('/').at(-1)!, manifest.bin]]
    : isRecord(manifest.bin) ? Object.entries(manifest.bin) : [];

  for (const [name, bin] of entries) {
    if (!/^[\w-]+$/u.test(name) || typeof bin !== 'string' || path.isAbsolute(bin)) {
      continue;
    }

    const file = path.resolve(root, bin);
    const relative = path.relative(root, file);
    const extension = path.extname(file).toLowerCase();

    if (relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
      && ['.exe', '.js', '.cjs', '.mjs'].includes(extension)) {
      bins.set(name, file);
    }
  }

  return bins;
}

/**
 * Проверяем именно файл пакета. Junction или ссылка не могут перенести CLI
 * за пределы каталога, с которым связаны lease и подтверждение установки.
 */
export async function windowsNpmEntry(root: string, packageId: string, binName: string) {
  const declared = (await windowsNpmBins(root, packageId).catch(() => null))?.get(binName);

  if (!declared) {
    return null;
  }

  const physical = await fs.realpath(declared).catch(() => null);

  return physical && path.relative(declared, physical) === ''
    && await fs.stat(physical).then((stat) => stat.isFile(), () => false) ? physical : null;
}

/**
 * Внешний Node может запускать только объявленный bin пакета этого исполнителя.
 * Повторная проверка в helper под блокировкой исключает подмену обычным JS-файлом.
 */
export async function isWindowsNpmScript(providerId: string, command: string): Promise<boolean> {
  if (!Object.hasOwn(externalPackages, providerId) || !path.isAbsolute(command)
    || !['.js', '.cjs', '.mjs'].includes(path.extname(command).toLowerCase())) {
    return false;
  }

  const { packageId, binName } = externalPackages[providerId as keyof typeof externalPackages];
  const marker = path.sep + path.join('node_modules', packageId) + path.sep;
  const index = command.toLowerCase().lastIndexOf(marker.toLowerCase());

  if (index < 0) {
    return false;
  }

  const root = command.slice(0, index + marker.length - 1);
  const entry = await windowsNpmEntry(root, packageId, binName);

  return entry !== null && path.relative(command, entry) === '';
}

/**
 * Кандидаты имени нужны для CAS и защиты существующих копий npm.
 * Список включает вторые команды пакета и все разновидности Windows shim.
 */
export function windowsNpmAliases(prefix: string, names: Iterable<string>) {
  return [...names].flatMap((name) =>
    windowsCommandSuffixes.map((suffix) => path.join(prefix, name + suffix)));
}

/**
 * Распознаём стандартные npm-shim по ссылке на entry этой копии.
 * Несвязанный файл, junction, EXE или BAT с тем же именем никогда не заменяем.
 */
export async function windowsNpmShim(file: string, entry: string): Promise<boolean> {
  const suffix = path.extname(file).toLowerCase();

  if (!['', '.cmd', '.ps1'].includes(suffix)) {
    return false;
  }

  const stat = await fs.lstat(file).catch(() => null);

  if (!stat?.isFile() || stat.size > 8192) {
    return false;
  }

  const target = '/' + path.relative(path.dirname(file), entry).replaceAll('\\', '/');
  const data = (await fs.readFile(file, 'utf8')).replaceAll('\\', '/').replaceAll('\r\n', '\n');
  const header = suffix === '.cmd' ? '@ECHO off'
    : suffix === '.ps1' ? '#!/usr/bin/env pwsh' : '#!/bin/sh';

  return data.startsWith(header) && data.includes(target)
    && (data.includes('%dp0%') || data.includes('$basedir'));
}

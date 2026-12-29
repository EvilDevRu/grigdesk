import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { translate } from '../../../shared/i18n/catalogs.ts';
import { FACTORY_TASK_ID } from '../../../shared/runtime/factoryOwnership.ts';
import { readPrivate } from './accessProfiles/store.ts';

export interface FactoryRunnerHandoff {
  attempt: string;
  profile: string;
  node: string;
  stage: string;
  head: string;
  provider: string;
  pid: number;
  transport: 'systemd' | 'detached';
}

/**
 * Читает каталог хоста вне файлов состояния, доступных исполнителю.
 * Отсутствие каталога означает, что переходов с новым доступом пока не было.
 */
async function handoffDirectory(controlDir: string): Promise<string | null> {
  const directory = path.join(controlDir, 'runner-handoffs');

  try {
    if (await fs.realpath(directory) !== directory) return null;

    const info = await fs.lstat(directory);

    return info.isDirectory() && (!process.getuid
      || (info.mode & 0o777) === 0o700 && info.uid === process.getuid()) ? directory : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;

    throw error;
  }
}

/**
 * Берёт только запросы с точной identity и проверяемым владельцем.
 * Текст отчёта или строка журнала сами по себе продолжение не разрешают.
 */
export async function readRunnerHandoff(controlDir: string, task: string): Promise<FactoryRunnerHandoff | null> {
  if (!FACTORY_TASK_ID.test(task)) return null;

  const directory = await handoffDirectory(controlDir);

  if (!directory) return null;

  const row = await readPrivate<FactoryRunnerHandoff>(path.join(directory, `t${task}.json`));

  if (!row || !/^a_[a-f0-9]{32}$/u.test(row.attempt) || !/^[a-f0-9]{64}$/u.test(row.head)
    || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(row.profile) || !/^[a-z0-9][a-z0-9_-]{0,40}$/u.test(row.node)
    || !/^[A-Z][A-Z0-9_]*$/u.test(row.stage) || !/^[a-z][a-z0-9_-]{0,63}$/u.test(row.provider)
    || !Number.isSafeInteger(row.pid) || row.pid <= 0 || !['systemd', 'detached'].includes(row.transport)) {
    return null;
  }

  return row;
}

/**
 * Опрос касается только запросов, которые движок сохранил на границе этапов.
 * Периодическая проверка подхватывает пропущенное файловое событие или рестарт сервера.
 */
export async function runnerHandoffTasks(controlDir: string): Promise<string[]> {
  const directory = await handoffDirectory(controlDir);

  if (!directory) return [];

  const files = await fs.readdir(directory);

  return files.flatMap((name) => {
    const task = /^t([1-9][0-9]{0,18})\.json$/u.exec(name)?.[1];

    return task ? [task] : [];
  });
}

/**
 * Запуск после удаления запроса одноразовый. При отказе требуется явное продолжение.
 * Stop использует тот же каталог, чтобы отменить ещё ожидающий переход.
 */
export async function discardRunnerHandoff(controlDir: string, task: string): Promise<boolean> {
  if (!FACTORY_TASK_ID.test(task)) return false;

  const directory = await handoffDirectory(controlDir);

  if (!directory) return false;

  try {
    await fs.unlink(path.join(directory, `t${task}.json`));

    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;

    throw error;
  }
}

/**
 * Сохраняет причину отказа штатного resume в журнале того же узла.
 * Ограничение одной строкой сохраняет формат журнала и границу соседних событий.
 */
export async function logRunnerHandoffFailure(
  stateDir: string, task: string, stage: string, reason: string,
): Promise<void> {
  const logs = path.join(stateDir, 'logs');

  if (await fs.realpath(logs) !== logs) return;

  const flags = constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);
  const log = await fs.open(path.join(logs, `t${task}.stages.log`), flags);

  try {
    const info = await log.stat();

    if (!info.isFile() || info.nlink !== 1 || process.getuid && info.uid !== process.getuid()) return;

    const stamp = new Date().toLocaleString('sv-SE', { hour12: false });
    const detail = reason.replace(/[\r\n\u0000]/gu, ' ').trim().slice(0, 500);

    await log.writeFile(`${stamp} [t${task}] route: ${stage}: runner_selection_unavailable — ${detail}\n`);
  } finally {
    await log.close();
  }
}

const reasonLabels: Record<string, string> = {
  access_scope: 'core.runnerPreflightAccessScope',
  access_mode: 'core.runnerPreflightAccessMode',
  cli: 'core.runnerPreflightCliUnavailable',
  metadata: 'core.runnerPreflightMetadataUnavailable',
  login: 'core.runnerPreflightLogin',
  version: 'core.runnerPreflightVersion',
  sandbox: 'core.runnerPreflightSandbox',
  timeout: 'core.runnerPreflightTimeout',
};

/**
 * В карточку попадают только известные хостовые причины из проверки исполнителя.
 * Старый журнал без REASONS сохраняет прежнее объяснение.
 */
export function runnerPreflightDetail(text: string): string {
  const reasonMarker = /\[FACTORY_ERROR=runner_preflight_unavailable RUNNERS=[a-z0-9_,-]+\] REASONS=([^\s]+)/u;
  const reasons = reasonMarker.exec(text)?.[1];

  return (reasons?.split(',') ?? []).flatMap((item) => {
    const [provider, code, extra] = item.split(':');

    if (extra || !provider || !/^[a-z][a-z0-9_-]*$/u.test(provider)) return [];
    const label = code && Object.hasOwn(reasonLabels, code) ? reasonLabels[code] : null;

    return label ? [`${provider} — ${translate(label)}`] : [];
  }).join('. ');
}

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { spawn as nodeSpawn, execFile as nodeExecFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { USER_CLI_PARENT_KEY } from '../../../../shared/node/userCliParentEnvironment.ts';
import { darwinSetsidPath } from '../../../../shared/node/processIdentity.ts';
import { windowsProcessHelper } from '../../../../shared/node/windowsProcessIdentity.ts';
import { applyAccessEnvironment } from '../accessProfiles/runtime.ts';
import { helperCommand, runtimeKind, runtimeRoot } from '../runtimePaths.ts';

export interface ExternalCliProcessContext {
  providerId: string;
  executable: string;
  node?: string;
  executableIdentity?: string;
  resourceKey: string;
  leaseDirectory: string;
  env: NodeJS.ProcessEnv;
}

const contexts = new AsyncLocalStorage<ExternalCliProcessContext>();
const leaseJobs = new AsyncLocalStorage<string>();

// Контейнерный launcher удерживает тот же выбор CLI, даже когда запускается bwrap.
// Копия контекста не позволяет адаптеру заменить окружение соседнего вызова.
export function currentExternalCliProcess(): ExternalCliProcessContext | undefined {
  const context = contexts.getStore();

  return context ? { ...context, env: { ...context.env } } : undefined;
}

/**
 * Открытие живой сессии чата помечает spawns своего вызова разговором.
 * Метка попадает в lease-запись хелпера и позволяет окну установки показать,
 * какой именно чат держит копию исполнителя, не раскрывая окружение CLI.
 */
export function withExternalCliLeaseJob<T>(job: string, action: () => T): T {
  return leaseJobs.run(job, action);
}

/**
 * Runtime учитывает выбранную программу и окружение, включая маршрут авторизации.
 * Наружу выходит только внутренний хеш: значения окружения не попадают в журнал или handle.
 */
export function externalCliProcessFingerprint(): string {
  const context = contexts.getStore();

  return context ? createHash('sha256').update(JSON.stringify([
    context.executableIdentity,
    context.resourceKey,
    Object.entries(context.env).sort(([left], [right]) => left.localeCompare(right)),
  ])).digest('hex') : '';
}

/**
 * Контекст принадлежит серверной подготовке адаптера и распространяется только на её async-вызовы.
 * Посторонний и managed запуск не наследует чужой выбор CLI из соседнего запроса.
 */
export function withExternalCliProcess<T>(context: ExternalCliProcessContext, action: () => T): T {
  return contexts.run(context, action);
}

/**
 * Shell exports составляют базу, а явно изменённые адаптером значения — защитный overlay.
 * Копия process.env не возвращает packaged PATH/prefix поверх пользовательской среды.
 */
function launchEnvironment(context: ExternalCliProcessContext, supplied: unknown): NodeJS.ProcessEnv {
  const env = { ...context.env };

  if (isRecord(supplied)) {
    for (const [key, value] of Object.entries(supplied)) {
      if (value !== process.env[key] && (typeof value === 'string' || value === undefined)) {
        env[key] = value;
      }
    }
    for (const key of Object.keys(process.env)) {
      if (!Object.hasOwn(supplied, key)) {
        delete env[key];
      }
    }
  }

  delete env[USER_CLI_PARENT_KEY];
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;

  return applyAccessEnvironment(env);
}

/**
 * Только подготовленный executable получает helper и reader; другие children не меняются.
 * Стандартные overloads spawn/execFile сохраняются, shell-команд и пользовательских wrappers нет.
 */
function launchArguments(file: string, rest: unknown[], mode: 'spawn' | 'execFile' = 'spawn'): unknown[] {
  const context = contexts.getStore();

  if (!context || file !== context.executable) {
    return [file, ...rest];
  }

  const hasArgs = Array.isArray(rest[0]);
  const args = hasArgs ? rest[0] as string[] : [];
  const index = hasArgs ? 1 : 0;
  const options = isRecord(rest[index]) ? rest[index] : {};
  const tail = rest.slice(index + (isRecord(rest[index]) ? 1 : 0));
  const job = leaseJobs.getStore();
  const helper = helperCommand('external-cli-lease', [
    ...(context.executableIdentity ? ['--identity', context.executableIdentity] : []),
    '--lease-dir', context.leaseDirectory,
    '--provider', context.providerId,
    '--resource', context.resourceKey,
    ...(context.node ? ['--node', context.node] : []),
    ...(job ? ['--job', job] : []),
    '--', file, ...args,
  ]);

  if (process.platform === 'win32') {
    const factory = windowsProcessHelper();
    const env = launchEnvironment(context, options.env);

    return [factory, ['_windows-cli-job', helper.command, ...helper.args], {
      ...options,
      windowsHide: true,
      env: { ...env, GRIGDESK_FACTORY_BIN: factory },
    }, ...tail];
  }

  // execFile не переносит detached в свой spawn; setsid создаёт тот же session scope без shell.
  const launcher = () => process.platform === 'darwin'
    ? darwinSetsidPath({ root: runtimeRoot(), packaged: runtimeKind() === 'packaged' })
    : process.platform === 'android' ? '/system/bin/setsid' : '/usr/bin/setsid';
  const executable = mode === 'execFile' ? launcher() : helper.command;
  const helperArgs = mode === 'execFile' ? [helper.command, ...helper.args] : helper.args;
  const env = launchEnvironment(context, options.env);

  // В исходном дереве Darwin нет подписанных файлов рядом с helper. Выдаём ему
  // только проверяемые инструменты хоста, из окружения самого mcode они удаляются.
  if (process.platform === 'darwin' && runtimeKind() === 'source') {
    for (const key of ['GRIGDESK_BUILD_PROCESS_HELPER', 'GRIGDESK_BUILD_PROCESS_HELPER_SHA256',
      'GRIGDESK_TEST_SETSID_BIN', 'GRIGDESK_BUILD_SETSID_SHA256']) {
      env[key] = process.env[key];
    }
  }

  return [executable, helperArgs, {
    ...options,
    env,
    detached: true,
  }, ...tail];
}

/**
 * OS-владелец получает ту же команду helper/lease, что обычный spawn выбранного CLI.
 * Выбор executable, access overlay, identity и метка чата остаются в одном контракте.
 */
export function externalCliSpawnSpec(file: string, args: string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
}) {
  const prepared = launchArguments(file, [args, options]);

  return {
    command: String(prepared[0]),
    args: prepared[1] as string[],
    options: prepared[2] as { cwd: string; env: NodeJS.ProcessEnv },
  };
}

/**
 * Отмена относится ко всей собственной группе helper-а, включая SIGKILL без signal handler.
 * Без этого timeout убивал бы только посредника, оставляя CLI и reader живыми навсегда.
 */
function ownGroup<T extends ChildProcess>(file: string, child: T): T {
  if (contexts.getStore()?.executable !== file || process.platform !== 'linux') {
    return child;
  }

  const original = child.kill.bind(child);

  child.kill = (signal = 'SIGTERM') => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // До setsid своей группы ещё может не быть: ниже действует обычная отмена child.
      }
    }

    return original(signal);
  };

  return child;
}

export const spawn = ((file: string, ...rest: unknown[]) =>
  ownGroup(file, Reflect.apply(nodeSpawn, undefined, launchArguments(file, rest)))) as typeof nodeSpawn;
export const execFile = ((file: string, ...rest: unknown[]) => ownGroup(file,
  Reflect.apply(nodeExecFile, undefined, launchArguments(file, rest, 'execFile')))) as typeof nodeExecFile;

Object.defineProperty(execFile, promisify.custom, {
  value: (file: string, ...rest: unknown[]) => {
    const promise = Reflect.apply(promisify(nodeExecFile), undefined,
      launchArguments(file, rest, 'execFile')) as Promise<unknown> & { child: ChildProcess };

    ownGroup(file, promise.child);

    return promise;
  },
});

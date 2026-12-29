import path from 'node:path';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

import { OPERATIONS } from '../src/lib/chat/storage/contract.ts';
import type { Maintenance, MigrationReport, Response } from '../src/lib/chat/storage/contract.ts';
import { isDirectRun } from '../src/lib/helperEntry.ts';
import { helperCommand } from '../src/lib/runtimePaths.ts';

const usage = 'chat-storage dry-run|migrate|verify|backup|export --chats-dir ABS [--out NEW_ABS]';

interface Outcome {
  report: MigrationReport;
  verified?: { chats: number; messages: number };
  attachments?: {
    references: number;
    missing: number;
    unidentified: number;
  };
  projection?: { stepsOutsideWindows: number; keepFullBackup: boolean };
}

/**
 * Не принимаем путь из переменных окружения, домашнего каталога или cwd.
 * Явный путь вывода нужен только операциям, создающим отдельную копию.
 */
function parse(argv: string[]): Maintenance | undefined {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'chats-dir': { type: 'string', multiple: true },
      out: { type: 'string', multiple: true },
    },
  });
  const op = OPERATIONS.find((value) => value === positionals[0]);
  const root = values['chats-dir']?.[0];
  const out = values.out?.[0];
  const writes = op === 'export' || op === 'backup';

  if (!op || positionals.length !== 1 || !root || !path.isAbsolute(root)
    || values['chats-dir']!.length !== 1 || (values.out?.length || 0) !== Number(writes)
    || (writes && (!out || !path.isAbsolute(out)))) {
    return;
  }

  return {
    op,
    root,
    out,
  };
}

/**
 * Используем тот же вход worker-а в дереве исходников, SEA и ELF.
 * Код успеха возможен только после завершения рабочего потока и fsync.
 */
async function run(command: Maintenance): Promise<Response> {
  const script = helperCommand('chat-history-worker', []).args[0]!;
  const worker = new Worker(script, { workerData: { maintenance: command }, execArgv: [] });

  return new Promise((resolve, reject) => {
    let response: Response | undefined;

    worker.once('message', (message) => {
      response = message;
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code || !response) {
        reject(new Error('Рабочий поток не вернул результат.'));

        return;
      }

      resolve(response);
    });
  });
}

/**
 * JSON-отчёт пригоден для проверки перед обновлением. Никаких фрагментов
 * переписки, системных путей или необработанных ошибок SQL в stdout.
 */
export async function main(argv = process.argv.slice(2)): Promise<number> {
  let command: Maintenance | undefined;

  try {
    command = parse(argv);
  } catch {
    // Не выводим неизвестные аргументы оператора.
  }

  if (!command) {
    console.log(JSON.stringify({ error: 'usage', usage }));

    return 2;
  }

  try {
    const { result, failure } = await run(command);

    if (failure) {
      console.log(JSON.stringify({
        error: failure.code,
        message: failure.message,
        report: failure.code === 'history_invalid' ? failure.conflicts?.[0] : undefined,
      }));

      return 1;
    }

    const outcome = result as Outcome;

    console.log(JSON.stringify(outcome));

    return outcome.report.errors.length ? 1 : 0;
  } catch {
    console.log(JSON.stringify({ error: 'history_uncertain' }));

    return 1;
  }
}

if (isDirectRun(import.meta.url)) {
  void main().then((code) => {
    process.exitCode = code;
  });
}

import { Worker } from 'node:worker_threads';

import { helperCommand } from '../../runtimePaths.ts';
import { speechUnavailable } from '../errors.ts';
import { decodeSpeechTranscript, type SpeechTranscript } from '../transport.ts';

export interface TinyRequest {
  directory: string;
  source?: {
    file: string;
    offset: number;
    language: string;
    dictionary: string;
    progressFile: string | null;
  };
}

/**
 * У воркера собственная память WebAssembly и один файл на весь срок жизни.
 * Завершение ждём и при отмене, чтобы рабочий каталог уже можно было удалить.
 */
export async function runTiny(request: TinyRequest, signal?: AbortSignal): Promise<SpeechTranscript> {
  const script = helperCommand('tinyasr-worker', []).args[0]!;

  signal?.throwIfAborted();

  const worker = new Worker(script, {
    execArgv: [],
    workerData: request,
  });
  const abort = () => {
    void worker.terminate();
  };

  signal?.addEventListener('abort', abort, { once: true });

  try {
    let output: unknown;
    let failure: Error | undefined;
    const code = await new Promise<number>((resolve) => {
      worker.once('message', (message) => {
        output = message;
      });
      worker.once('error', (error) => {
        failure = error;
      });
      worker.once('exit', resolve);
    });

    signal?.throwIfAborted();

    if (failure || code !== 0 || !output) {
      throw speechUnavailable('TinyASR не смог обработать запись. Проверьте установку движка.', failure);
    }

    return decodeSpeechTranscript(output, { wordTimestampsRequested: true });
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

export const DESKTOP_CHILD_ENV = 'GRIGDESK_DESKTOP_CHILD';
export const DESKTOP_RESTART_EXIT_CODE = 75;

export interface ParentChannel {
  readonly connected: boolean;
  readonly channel?: { unref(): void } | null;
  once(event: 'disconnect', listener: () => void): unknown;
}

let desktopPipe: ParentChannel | null = null;

/**
 * Окно открывает односторонний канал при создании процесса. Он передаёт только
 * EOF, поэтому сервер не разбирает присланный текст и не принимает PID извне.
 */
export function bindDesktopPipe(stream: NodeJS.ReadableStream): void {
  let connected = true;
  let notify: (() => void) | undefined;

  const close = () => {
    if (connected) {
      connected = false;
      notify?.();
    }
  };

  stream.once('end', close);
  stream.once('error', close);
  stream.once('close', close);
  stream.resume();

  desktopPipe = {
    get connected() {
      return connected;
    },
    once(_event, listener) {
      notify = listener;
    },
  };
}

export interface DesktopParent {
  readonly connected: boolean;
  bindShutdown(begin: (reason: string) => Promise<void>): void;
}

/**
 * Признаёт владельцем только приложение с маркером и живым IPC-каналом.
 * Канал несёт признак жизни, его разрыв завершает дочерний сервер.
 */
export function attachDesktopParent(input: {
  env: Record<string, string | undefined>;
  channel: ParentChannel | null;
  exit: (code: number) => void;
}): DesktopParent | null {
  const pipe = desktopPipe;
  const enabled = pipe !== null || input.env[DESKTOP_CHILD_ENV] === '1';
  const channel = pipe ?? input.channel;

  desktopPipe = null;

  if (pipe && !pipe.connected) {
    input.exit(0);

    return null;
  }

  delete input.env[DESKTOP_CHILD_ENV];

  if (!enabled || !channel?.connected) {
    return null;
  }

  let beginShutdown: ((reason: string) => Promise<void>) | null = null;

  channel.channel?.unref();
  channel.once('disconnect', () => {
    if (beginShutdown) {
      void beginShutdown('приложение GrigDesk закрылось');
    } else {
      input.exit(0);
    }
  });

  return {
    get connected() {
      return channel.connected;
    },
    bindShutdown(begin) {
      beginShutdown = begin;
    },
  };
}

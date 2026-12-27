/// <reference path="../../types/ssh2.d.ts" />
// Объявление ssh2 подключается ссылкой, а не через include проекта: файл транспорта
// попадает в разные наборы проверки, и типы библиотеки обязаны приезжать вместе с ним.
import { Client } from 'ssh2';
import type { ClientChannel, ConnectConfig, SFTPWrapper } from 'ssh2';
import { createHash } from 'node:crypto';

import { writeOperationalEvent } from '../operationalLog.ts';
import { SshFailure } from './failure.ts';

export interface SshTransportConnection {
  host: string;
  port?: number;
  user?: string;
  username?: string;
  password?: Buffer | string;
  privateKey?: Buffer | string;
  passphrase?: string;
  readyTimeout?: number;
  hostVerifier?: (fingerprint: string) => boolean;
}

// Живое соединение как его видит менеджер сессий: канал оболочки, канал команды и
// туннель принадлежат одному клиенту, поэтому и закрываются вместе с ним.
export interface SshTransportSession {
  client: Client;
  readonly closed: boolean;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  once: (event: string, listener: (...args: unknown[]) => void) => void;
  shell: (settings?: Record<string, unknown>) => Promise<ClientChannel>;
  exec: (command: string, execOptions?: Record<string, unknown>) => Promise<ClientChannel>;
  sftp: () => Promise<SFTPWrapper>;
  forwardOut: (target: { host: string; port: number }) => Promise<ClientChannel>;
  close: () => void;
  end: () => void;
  destroy: () => void;
}

export interface ProbedHostKey {
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
}

export interface SshTransportOptions {
  createClient?: () => Client;
}

export interface SshTransport {
  connect: (connection: SshTransportConnection) => Promise<SshTransportSession>;
  probe: (connection: SshTransportConnection) => Promise<ProbedHostKey | null>;
}

type ClientMode = 'probe' | 'connect';
type ClientStop = 'end' | 'destroy' | 'closed';

const clientErrorLevels = new Set([
  'client-authentication', 'client-dns', 'client-socket', 'client-timeout', 'handshake', 'protocol',
]);
const socketErrorCodes = new Set([
  'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ECONNREFUSED',
  'ECONNRESET', 'EPIPE', 'ETIMEDOUT',
]);

/**
 * Переводит сбой транспорта в контракт API. Сообщения ssh2 могут содержать адрес
 * или текст удалённой стороны, поэтому используются собственные сообщения.
 */
function clientFailure(mode: ClientMode, ready: boolean, reason: string): SshFailure {
  if (mode === 'probe') {
    return new SshFailure('probe_failed', 'Не удалось получить отпечаток SSH');
  }
  if (ready) {
    return new SshFailure('session_lost', 'SSH-сессия потеряна');
  }
  if (reason === 'client-timeout') {
    return new SshFailure('ssh_timeout', 'Истекло время подключения по SSH');
  }
  if (reason === 'client-authentication') {
    return new SshFailure('ssh_connect_failed', 'Не удалось пройти аутентификацию SSH');
  }

  return new SshFailure('ssh_connect_failed', 'Не удалось подключиться по SSH');
}

/**
 * Ведёт клиент от подключения до закрытия. Результат ожидания и освобождение
 * сокета одноразовые, а подписка error живёт столько же, сколько сам клиент.
 */
async function openClient(client: Client, config: ConnectConfig, hasHostKey?: () => boolean) {
  const mode = hasHostKey ? 'probe' : 'connect';
  let ready = false;
  let stopped = false;
  let failure: SshFailure | undefined;

  /**
   * Отмечает закрытие до вызова библиотеки: та может сообщить об ошибке
   * или закрытии прямо из вызова завершения.
   */
  function stop(action: ClientStop) {
    if (stopped) {
      return;
    }

    stopped = true;

    if (action === 'destroy' && client.destroy) {
      client.destroy();
    } else if (action !== 'closed') {
      client.end();
    }
  }

  await new Promise<void>((resolve, reject) => {
    /**
     * У probe ожидаемый отказ после захвата ключа означает успех. Для остальных
     * завершений записываем только первую причину, пока клиент ещё активен.
     */
    function finish(action: ClientStop, reason: string, socketCode?: string) {
      if (stopped) {
        return;
      }

      client.off('ready', onReady);

      if (hasHostKey?.()) {
        resolve();
      } else {
        failure = clientFailure(mode, ready, reason);
        failure.timedOut = reason === 'client-timeout' || socketCode === 'ETIMEDOUT';
        writeOperationalEvent('ssh.transport.failure', 40, {
          mode,
          phase: ready ? 'ready' : 'opening',
          reason,
          ...(socketCode ? { socketCode } : {}),
        });

        if (!ready) {
          reject(failure);
        }
      }

      stop(action);
    }

    /**
     * Отслеживает границу аутентификации. Probe обычно завершится раньше,
     * при отказе продолжать обмен после получения ключа.
     */
    function onReady() {
      if (mode === 'probe') {
        finish('end', 'host_key_missing');

        return;
      }

      ready = true;
      resolve();
    }

    /**
     * ssh2 может послать error ещё раз при закрытии сокета. Оставляем подписку
     * после завершения операции и берём для журнала только известные коды.
     */
    function onError(error: unknown) {
      const { level = '', code = '' } = error instanceof Error
        ? error as Error & { level?: string; code?: string }
        : {};
      const reason = clientErrorLevels.has(level) ? level : 'client_error';
      const socketCode = socketErrorCodes.has(code) ? code : undefined;

      finish('destroy', reason, socketCode);
    }

    client.once('ready', onReady);
    client.once('close', () => finish('closed', 'closed'));
    client.on('error', onError);

    try {
      client.connect(config);
    } catch {
      finish('destroy', 'connect_throw');
    }
  });

  if (failure) {
    throw failure;
  }

  return {
    get closed() {
      return stopped;
    },
    close: () => stop('end'),
    destroy: () => stop('destroy'),
  };
}

function fingerprintFromHostHash(value: unknown): string {
  const hash = String(value || '').trim();
  if (!/^[0-9a-f]{64}$/i.test(hash)) {
    return '';
  }

  return `SHA256:${Buffer.from(hash, 'hex').toString('base64')}`;
}

/**
 * Открывает канал только у действующего клиента. Общий транспорт уже владеет
 * ошибками клиента, а здесь отдельно завершается ожидание ответа на запрос канала.
 */
function callChannel<Channel>(
  client: Client,
  lifecycle: { readonly closed: boolean },
  method: 'shell' | 'exec' | 'sftp' | 'forwardOut',
  ...args: unknown[]
): Promise<Channel> {
  return new Promise((resolve, reject) => {
    if (lifecycle.closed) {
      reject(clientFailure('connect', true, 'closed'));

      return;
    }

    const call = client[method] as (...rest: unknown[]) => void;
    call.call(client, ...args, (error: Error | undefined, channel: Channel) => {
      if (error) {
        reject(error);
      } else {
        resolve(channel);
      }
    });
  });
}

/**
 * Transport использует только ssh2.Client. Пароль передаётся библиотеке в памяти
 * процесса и не пересекает argv, env или системный дочерний процесс.
 */
export function createSshTransport(options: SshTransportOptions = {}): SshTransport {
  const createClient = options.createClient || (() => new Client());

  /**
   * Настраивает аутентификацию, затем передаёт потребителю готовый клиент.
   * Закрытие во время передачи учитывается по состоянию общего транспорта.
   */
  async function connect(connection: SshTransportConnection): Promise<SshTransportSession> {
    const client = createClient();
    const password = Buffer.isBuffer(connection.password)
      ? connection.password.toString('utf8')
      : String(connection.password || '');
    const verifier = connection.hostVerifier;
    const connectOptions: ConnectConfig = {
      host: connection.host,
      port: Number(connection.port) || 22,
      username: connection.user || connection.username,
      ...(connection.privateKey
        ? { privateKey: connection.privateKey, passphrase: connection.passphrase }
        : { password }),
      readyTimeout: Number(connection.readyTimeout) || 20_000,
      ...(verifier
        ? {
          hostHash: 'sha256',
          hostVerifier: (hash: Buffer | string) => verifier(fingerprintFromHostHash(hash)),
        }
        : {}),
    };

    const lifecycle = await openClient(client, connectOptions);

    if (lifecycle.closed) {
      throw clientFailure('connect', true, 'closed');
    }

    return {
      client,
      get closed() {
        return lifecycle.closed;
      },
      on: (event, listener) => {
        client.on(event, listener);
      },
      once: (event, listener) => {
        client.once(event, listener);
      },
      shell: (settings = {}) => callChannel<ClientChannel>(client, lifecycle, 'shell', settings),
      exec: (command, execOptions = {}) => (
        callChannel<ClientChannel>(client, lifecycle, 'exec', command, execOptions)
      ),
      sftp: () => callChannel<SFTPWrapper>(client, lifecycle, 'sftp'),
      forwardOut: ({ host, port }) => callChannel<ClientChannel>(
        client, lifecycle, 'forwardOut', '127.0.0.1', 0, String(host), Number(port)
      ),
      close: lifecycle.close,
      end: lifecycle.close,
      destroy: lifecycle.destroy,
    };
  }

  /**
   * Захватывает открытый ключ в verifier и отклоняет продолжение рукопожатия.
   * Доверие и передача учётных данных остаются частью отдельного подключения.
   */
  async function probe(connection: SshTransportConnection): Promise<ProbedHostKey | null> {
    const client = createClient();
    const { host, user } = connection;
    const port = Number(connection.port) || 22;
    let captured: ProbedHostKey | null = null;

    await openClient(client, {
      host,
      port,
      username: user,
      readyTimeout: Number(connection.readyTimeout) || 20_000,
      hostVerifier(key: Buffer | string) {
        const raw = Buffer.from(key);
        const nameLength = raw.length >= 4 ? raw.readUInt32BE(0) : 0;
        const algorithm = nameLength > 0 && nameLength <= raw.length - 4
          ? raw.subarray(4, 4 + nameLength).toString('ascii')
          : 'unknown';

        captured = {
          host,
          port,
          algorithm,
          fingerprint: `SHA256:${createHash('sha256').update(raw).digest('base64')}`,
        };

        return false;
      },
    }, () => captured !== null);

    return captured;
  }

  return { connect, probe };
}

export default createSshTransport;

import path from 'node:path';

import { withinWorkspace } from '../../chat/workspaceWrite.ts';
import { mediaDescriptor, toolNames } from '../../dshMedia/catalog.ts';
import type { Fields, MediaRoute, MediaTool } from '../../dshMedia/catalog.ts';
import { runMedia } from '../../dshMedia/client.ts';
import type { MediaContext } from '../../dshMedia/client.ts';
import type { WorkToolRegistration } from './index.ts';

export interface MediaAccess {
  route: MediaRoute;
  key: string;
}

export interface MediaPort {
  route: MediaRoute;
  invoke: (name: MediaTool, args: Fields) => Promise<unknown>;
}

interface TurnMedia extends Omit<MediaContext, 'roots' | 'route' | 'key'> {
  roots: (args: Fields) => Promise<string[]>;
  access: () => MediaAccess | undefined;
  route: MediaRoute;
  finished: Promise<void>;
}

/**
 * Пустое значение в обычном чате оба адаптера трактуют как «Спрашивать».
 * В режиме плана, чтения или неизвестном профиле операции не объявляем.
 */
export function mediaWriteMode(mode: unknown): boolean {
  return typeof mode === 'string' && ['', 'default', 'auto', 'workspace-write', 'yolo'].includes(mode);
}

interface ChatMediaRoots {
  cwd: string | null;
  extraDirs: readonly string[];
  attachments: string;
  owned: readonly string[];
  privateDirs: readonly (string | undefined)[];
}

/**
 * В свободном чате домашний каталог может включать папку данных GrigDesk.
 * Такой широкий корень не открывает чужие результаты или внутренние данные.
 * Физические пути и открытые файлы далее сверяет общий читатель DSH.
 */
export function chatMediaRoots(roots: ChatMediaRoots, args: Fields): string[] {
  const special = [roots.attachments, ...roots.owned].filter(Boolean);
  const local = [roots.cwd, ...roots.extraDirs].filter((dir): dir is string => !!dir);
  const references = [
    ...Array.isArray(args.images) ? args.images : [],
    args.mask,
    ...(typeof args.video === 'string' && !/^https:\/\//iu.test(args.video) ? [args.video] : []),
  ];

  for (const reference of references) {
    if (typeof reference !== 'string') {
      continue;
    }

    const file = path.resolve(local[0] || roots.attachments, reference);
    const internal = roots.privateDirs.some((root) => root && withinWorkspace(root, file));

    if (file.split(path.sep).includes('.git')
      || internal && !special.some((root) => withinWorkspace(root, file))) {
      return [];
    }
  }

  return [...local, ...special];
}

/**
 * Живой MCP переживает отдельный ход. При каждом вызове заново выбираем текущий
 * ход того же разговора и области доступа. Закрытый ход ключ и каталог не оставляет.
 */
export function liveMediaPort(
  route: MediaRoute, scope: string,
  current: () => { workToolScopeKey: string; media?: MediaPort['invoke'] } | undefined,
): MediaPort {
  return {
    route,
    async invoke(name, args) {
      const turn = current();

      if (turn?.workToolScopeKey !== scope || !turn.media) {
        return { ok: false, error: 'Нет активного хода с доступом к генерации.' };
      }

      return turn.media(name, args);
    },
  };
}

/**
 * Читаем ключ непосредственно перед вызовом. При смене режима или региона старое
 * описание инструмента перестаёт действовать. Конец хода прерывает и ожидание ответа.
 */
export function turnMedia(options: TurnMedia): MediaPort['invoke'] {
  const end = new AbortController();
  const signal = AbortSignal.any([options.signal, end.signal]);

  void options.finished.then(() => end.abort());

  return async (name, args) => {
    try {
      const access = options.access();
      const { route } = options;

      if (signal.aborted || access?.route.api !== route.api || access.route.plan !== route.plan
        || access.route.provider !== route.provider) {
        return { ok: false, error: 'Доступ к генерации изменился.' };
      }

      const roots = await options.roots(args);

      if (!roots.length) {
        return { ok: false, error: 'Файл находится вне рабочих папок этого чата.' };
      }

      return await runMedia({
        ...access,
        roots,
        signal,
        folder: options.folder,
        confirm: async (summary, pending) => {
          if (!await options.confirm(summary, pending) || pending.aborted) {
            return false;
          }

          const current = options.access();

          return current?.route.api === route.api && current.key === access.key;
        },
        fetcher: options.fetcher,
        wait: options.wait,
      }, name, args);
    } catch {
      return { ok: false, error: 'Не удалось подготовить доступ к генерации.' };
    }
  };
}

/**
 * Имена для ограничений браузерного профиля получаем из того же каталога.
 * Готовая политика исполнителя всегда остаётся верхней границей доступа.
 */
export function mediaNames(route: MediaRoute) {
  return toolNames.filter((name) => mediaDescriptor(route, name));
}

/**
 * Строим доступный набор из каталога DSH. Поле action обслуживает общую
 * серверную политику MCP и никогда не попадает в API генерации.
 */
export function mediaRegistrations(port?: MediaPort): WorkToolRegistration[] {
  if (!port) {
    return [];
  }

  return toolNames.flatMap((name): WorkToolRegistration[] => {
    const descriptor = mediaDescriptor(port.route, name);

    if (!descriptor) {
      return [];
    }

    descriptor.inputSchema.properties.action = { type: 'string', enum: ['run'] };
    descriptor.inputSchema.required.unshift('action');

    return [{
      descriptor,
      async invoke(_options, { action, ...args }) {
        if (action !== 'run') {
          return { ok: false, error: 'action_not_allowed' };
        }

        return port.invoke(name, args);
      },
    }];
  });
}

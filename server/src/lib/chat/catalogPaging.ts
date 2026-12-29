import { randomUUID } from 'node:crypto';

import {
  chatFilterQueryError, chatPageKey, normalizeChatFilters,
} from '../../../../shared/chat/chatPaging.ts';

import type { ChatHistoryStore } from './historyStore.ts';
import { ChatHistoryError } from './historyError.ts';
import type { CatalogRequest, CatalogSelection, Counts } from './storage/catalog.ts';

const FRESH_WINDOWS: Record<string, number> = {
  day: 86400e3,
  week: 7 * 86400e3,
  month: 30 * 86400e3,
};

type Query = Record<string, string | undefined>;
type Delta = NonNullable<CatalogRequest['delta']>;

/**
 * Проверки запроса и авторитетных источников остаются на сервере.
 * В worker передаём только параметры выборки и подтверждённые проекты.
 */
export class ChatCatalogPaging {
  private epoch = randomUUID();
  private sequence = 0;
  private signature = '#';
  private history: ChatHistoryStore;
  private waiting: () => Set<string>;
  private working: () => Set<string>;

  constructor(
    history: ChatHistoryStore,
    waiting: () => Set<string>,
    working: () => Set<string> = () => new Set(),
  ) {
    this.history = history;
    this.waiting = waiting;
    this.working = working;
  }

  /**
   * Сводка едина для страниц и дельты. Выделяем номер до ожидания
   * проверки задач, чтобы поздний ответ не получил новый номер.
   */
  private summary({ generation, ...counts }: Counts, waiting: string[]) {
    const signature = generation + '#' + JSON.stringify(waiting.sort());

    if (signature !== this.signature) {
      this.signature = signature;
      this.sequence++;
    }

    return {
      epoch: this.epoch,
      sequence: this.sequence,
      ...counts,
      waiting: waiting.length,
    };
  }

  /**
   * Только разрешённые фильтры доходят до запроса. Для относительной
   * свежести и срока жизни курсора часы задаёт сервер, не клиент.
   */
  private async selection(query: Query, top: boolean): Promise<CatalogSelection> {
    const allowed = new Set(['page', 'archived', 'limit', 'q', 'cursor',
      'unread', 'waiting', 'working', 'task', 'provider', 'fresh', 'project']);

    const limit = query.limit === undefined ? 40 : Number(query.limit);

    if (Object.values(query).some((value) => value !== undefined && typeof value !== 'string')
      || Object.keys(query).some((key) => !allowed.has(key))
      || !['0', '1'].includes(query.archived || '0')
      || !/^[0-9]+$/.test(query.limit || '40') || !Number.isSafeInteger(limit)
      || limit < 1 || limit > 100 || (query.q?.length || 0) > 256
      || (query.cursor?.length || 0) > 128 || chatFilterQueryError(query)) {
      throw new ChatHistoryError('bad_chat_page', 'Некорректная страница списка.', { statusCode: 400 });
    }

    const archived = query.archived === '1';
    const filters = normalizeChatFilters(query);
    const search = (query.q || '').trim().toLowerCase();
    const registry = filters.provider ? await this.history.registry() : {};
    const fresh = filters.fresh && FRESH_WINDOWS[filters.fresh];

    return {
      top,
      limit,
      cursor: query.cursor || '',
      scope: chatPageKey(search, archived, filters),
      archived,
      search,
      filters,
      freshBefore: fresh ? Date.now() - fresh : 0,
      working: filters.working ? [...this.working()] : [],
      registry: JSON.parse(JSON.stringify(registry)),
    };
  }

  /**
   * Если каталог изменился во время проверки задач, повторяем сверку
   * без потери курсора. При постоянном движении клиент получит явный 409.
   */
  private async collect(selection?: CatalogSelection, delta?: Delta, targetProject?: string) {
    await this.history.prepareWeb();

    for (let attempt = 0; ; attempt++) {
      const request: CatalogRequest = {
        token: randomUUID(),
        waiting: [...this.waiting()],
        now: Date.now(),
        delta,
        selection,
        targetProject,
      };

      try {
        let response = await this.history.request('catalog', request);

        while ('tasks' in response) {
          const resolved = await this.history.taskProjects(response.tasks);

          request.resolved = { generation: response.generation, tasks: [...resolved] };
          response = await this.history.request('catalog', request);
        }

        const summary = this.summary(response.counts, request.waiting);

        return { ...response, summary };
      } catch (error) {
        await this.history.request('forgetCatalog', request.token).catch(() => {});

        if (!(error instanceof ChatHistoryError) || error.code !== 'catalog_changed' || attempt >= 2) {
          throw error;
        }
      }
    }
  }

  /**
   * Здесь не применяем клиентский псевдоним отсутствующего проекта.
   * Даже при некорректной сессии каталог не покажет свободные чаты.
   */
  async projectTargets(project: string) {
    if (!project || project === '@none') {
      return [];
    }

    return (await this.collect(undefined, undefined, project)).targets || [];
  }

  /**
   * Полный старый список запрашивается явно без onlyKnown. Новые
   * клиенты получают только изменённые строки плюс необязательную верхушку.
   */
  async changes(known: Record<string, unknown>, onlyKnown: boolean, top?: Query) {
    const selection = top && onlyKnown ? await this.selection(top, true) : undefined;
    const { changed, gone, items, summary } = await this.collect(selection, { known, onlyKnown });
    const combined = selection?.filters.project ? changed : [...changed, ...items];
    const resolved = await this.history.catalogHeads(combined);
    const topHeads = selection?.filters.project ? items : resolved.slice(changed.length);

    return {
      selected: resolved.slice(0, changed.length),
      gone,
      summary,
      ...(selection ? { topHeads } : {}),
    };
  }

  /**
   * Доверенный проект проверяется лишь на возвращаемой странице.
   * Если он входит в фильтр, проверены все кандидаты до их сортировки.
   */
  async page(query: Query) {
    const selection = await this.selection(query, false);
    const { items, page, summary } = await this.collect(selection);
    const selected = selection.filters.project ? items : await this.history.catalogHeads(items);

    return {
      listProtocol: 2,
      filtersProtocol: 1,
      projectFiltersProtocol: 1,
      sessions: selection.archived ? [] : selected,
      archived: selection.archived ? selected : [],
      page,
      summary,
    };
  }
}

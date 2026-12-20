import { randomUUID } from 'node:crypto';

interface OwnerRow {
  owner: string;
  label: string;
}

type OwnerKind = 'chat' | 'task';

interface OwnerSource {
  list(limit: number): Promise<OwnerRow[]>;
  owner(key: string): Promise<string | null>;
}

const LIST_LIMIT = 200;
const ID_LIMIT = 1000;

/**
 * Источники отдельно подтверждают конкретного владельца и предлагают варианты для выбора.
 * Временный список интерфейса и opaque ID сами по себе не дают полномочий.
 */
export function createBrowserOwners() {
  const sources = new Map<OwnerKind, OwnerSource>();
  const ids = new Map<string, string>();
  const values = new Map<string, string>();

  /**
   * Сверяем актуальный scope по адресу с одного доверенного источника.
   * Смена проекта, попытки или регистрации источника закрывает прежний scope.
   */
  async function exists(owner: string): Promise<boolean> {
    if (typeof owner !== 'string' || owner.length > 1024) {
      return false;
    }

    try {
      const parts: unknown = JSON.parse(owner);

      if (!Array.isArray(parts) || parts.length !== 4 || typeof parts[2] !== 'string'
        || (parts[0] !== 'chat' && parts[0] !== 'task')) {
        return false;
      }

      const kind: OwnerKind = parts[0];
      const source = sources.get(kind);

      return !!source && await source.owner(parts[2]) === owner && sources.get(kind) === source;
    } catch {
      return false;
    }
  }

  /**
   * Сохраняем ID показанных недавно вариантов между обновлениями списка.
   * Ограничение памяти не влияет на проверку браузерных команд по scope.
   */
  function remember(owner: string): string {
    const id = ids.get(owner) ?? randomUUID();

    ids.set(owner, id);
    values.delete(id);
    values.set(id, owner);

    if (values.size > ID_LIMIT) {
      const [oldId, oldOwner] = values.entries().next().value!;

      ids.delete(oldOwner);
      values.delete(oldId);
    }

    return id;
  }

  return {
    /**
     * На каждый вид владельца назначается один доверенный источник.
     * Закрытие модуля снимает только его собственную регистрацию.
     */
    register(kind: OwnerKind, source: OwnerSource) {
      if (sources.has(kind)) {
        throw new Error('browser_owner_source_conflict');
      }

      sources.set(kind, source);

      return () => {
        if (sources.get(kind) === source) {
          sources.delete(kind);
        }
      };
    },
    /**
     * Чередуем источники в пределах размера списка, сохраняя их внутренний порядок.
     * Ошибка одного источника оставляет варианты из другого доступными.
     */
    async list() {
      const pages = await Promise.all([...sources.values()].map((source) =>
        source.list(LIST_LIMIT).catch(() => [])));
      const rows = new Map<string, string>();

      for (let index = 0; index < LIST_LIMIT && rows.size < LIST_LIMIT; index += 1) {
        for (const page of pages) {
          if (rows.size === LIST_LIMIT) {
            break;
          }

          const row = page[index];

          if (row && typeof row.owner === 'string' && row.owner.length <= 1024
            && typeof row.label === 'string' && row.label && row.label.length <= 160) {
            rows.set(row.owner, row.label);
          }
        }
      }

      return Array.from(rows, ([owner, label]) => ({ id: remember(owner), label }));
    },
    /**
     * Выдача вкладки подтверждает сохранённый opaque ID адресно.
     * Выбывшая из доступа запись не оживает из прежнего списка интерфейса.
     */
    async resolve(id: string) {
      const owner = values.get(id);

      if (!owner || !await exists(owner)) {
        throw new Error('browser_owner_forbidden');
      }

      return owner;
    },
    /**
     * Сессионное окно готовит вкладку для выбранного чата. Проект и полный
     * scope определяет сервер по сохранённой шапке, без полей модели.
     */
    async chat(key: string) {
      const owner = await sources.get('chat')?.owner(key);

      if (!owner || !await exists(owner)) {
        throw new Error('browser_owner_forbidden');
      }

      return owner;
    },
    exists,
  };
}

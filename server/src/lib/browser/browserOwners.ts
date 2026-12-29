type OwnerKind = 'chat' | 'task';

interface OwnerSource {
  owner(key: string): Promise<string | null>;
}

/**
 * Чаты и задачи подтверждают владельца по ключу на каждом обращении.
 * При смене источника прежние права перестают действовать.
 */
export function createBrowserOwners() {
  const sources = new Map<OwnerKind, OwnerSource>();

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

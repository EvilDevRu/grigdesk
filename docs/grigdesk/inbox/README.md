# Входящие

Читай при изменении приёма сообщений, преобразования в задачи и восстановления очереди.

Общий автомат входящих и его источники: Telegram и GitHub Issues.

Читай перед правкой: `server/src/lib/inbox`, `server/src/modules/inbox`, `server/src/lib/github`, `server/src/modules/github`.

## Устройство

- [Список и переписка в Qt](workspace-layout.md)
- [Очередь в клиенте Qt](workspace-layout.md#очередь-в-клиенте-qt) — поиск, выбор сообщений,
  история, переход из чата или темы Telegram и поиск ссылки в общей странице при переходе из GitHub
- [Выбор доски и проекта в Qt](workspace-layout.md#выбор-доски) и
  [создание задачи на выбранной доске](http-and-realtime.md#доска-для-ручной-задачи)
- [Подтверждения и предупреждения в карточке Qt](action-toasts.md)
- [Общий автомат, модель и скорость разбора](state-machine.md)
- [Разбиение карточки на несколько задач](task-splitting.md)
- [Три независимых состояния](independent-states.md)
- [Activation и решения](activation-and-decisions.md)
- [GitHub Issues](github-issues.md) —
  [вебхук, проверка версии правила, выбор проекта после удаления и приём в Qt](github-issues.md#проверка-приёма)
- [HTTP, сводка по решениям и real-time](http-and-realtime.md), включая
  [выборку по источнику](http-and-realtime.md#выборка-по-источнику) для клиента Qt
- [Identity, leases и stores](identity-leases-and-stores.md)
- [Каркас первого чтения очереди: каталог, вкладки и переписка](loading-layout.md)
- [Telegram](telegram.md)

## Грабли

- [Кнопки «Входящих» мертвы, а автомат работает = роутер режет :param на 100 символов](router-parameter-length.md)
- [Моргнувшая сеть до Telegram выглядит как две РАЗНЫЕ поломки Входящих](telegram-network-failures.md)
- [Пустая карточка Входящих = сообщение приехало в формате rich (Bot API 10.1)](telegram-rich-messages.md)

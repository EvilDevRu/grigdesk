# UI-контекст: чат знает, где пользователь

- Стор `ui-context` (`web/src/stores/uiContext.ts`) выдаёт каждому publisher-у owner token.
  `useUiContextSource()` обновляет bounded positive schema и гарантированно удаляет только
  свою запись при unmount. Focus-bearing overlay выше page, page выше dock; при равном
  приоритете первым в снимок попадает источник с последней явной focus revision.
  Фоновое обновление заголовка или статуса сохраняет порядок.
- Перед сохранением и отправкой хода `capture(route)` один раз возвращает замороженный
  `promptContext` с полями `page`, `path` и `details`. В HTTP передаётся путь страницы
  без query и hash. Сервер выбирает маршрут хода и рабочую копию по адресу запроса
  и сохранённой identity чата.
- Клиент ограничивает глубину/число ключей/массивы/строки/общий JSON и рекурсивно удаляет
  secrets, getters, функции, циклы, prototype keys и control/bidi. Сервер повторяет эти
  проверки: details остаются недоверенными данными prompt, а не каналом полномочий.
- `ToolHost` добавляет безопасный контекст Code (проект, рабочая копия, открытый файл и
  режим `page`/`dock`). Для Terminal наружу уезжают только id и режим представления:
  buffer xterm, вывод PTY и введённые команды в `ui-context` не попадают.
- Серверные `normalizeUiContext()`/`contextPrefix()` экранируют JSON внутри собственного
  `[Контекст GrigDesk]` framing. Exact `pageHint()` даёт только описание страницы.
  Клиентский path не меняет cwd или permission mode; worktree
  выбирает только task-chat route и сохранённая server identity.

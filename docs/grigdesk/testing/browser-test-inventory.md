# Проверки браузера агента

- `tests/shared/browser-candidates.test.mts` проверяет приоритет кнопок, две соседние
  иконки, изменение группы, перекрытие после наведения, смену страницы и отзыв
  доступа во время захвата, пределы снимка: иконки внутри ролей и повторные признаки
  одного узла не дают ложный `truncated`. Ввод и геометрия проверяются в модели DOM, отрисовка
  JPEG заменена заглушкой. В `browser-actions.test.mts` проверяются поля команды
  и запрет координат. Подсказки о проверке очистки покрыты в
  `tests/server/arbiter-conversation-runner.test.js` и `utilities/factory/internal/runner/browser_test.go`.
  `factory-browser-mcp.test.mts` проверяет передачу номера и эпохи через MCP.
  В `browser-server.test.mts` с включённым Chromium проверяются размеченный JPEG
  и один доверенный клик по второй иконке.

- `tests/run-all.sh` запускает `tests/server/browser-*.test.mts` и
  `tests/server/factory-browser-*.test.mts` через `tests/run-node-tests-safe.sh`.
  Они проверяют доступ, очередь, навигацию, время жизни и транспорт этапа.
  `browser-api.test.mts` проверяет список без вкладок и удаление старого предпочтения.
  `browser-chromium-pool.test.mts` проверяет открытие без установленного Chromium
  и очистку после сбоя.
- `browser-requests.test.mts` проверяет изоляцию и границы записи, маскирование,
  исходы запросов и смену документа. `factory-browser-status-stdio.test.mts`
  и `factory-browser-mcp.test.mts` проверяют выдачу журнала через CLI и MCP.
  В `browser-server.test.mts` при включённом Chromium кнопка выхода выполняет POST
  и меняет документ. После перехода журнал должен содержать запрос и тип ошибки.
- `browser-emulation.test.mts` проверяет отключение и восстановление сети вкладки,
  события видимости, изоляцию вкладок и сброс режимов после перехвата управления.
  `factory-browser-runtime.test.mts` сравнивает [режимы помощников](../pipeline/browser-transport.md)
  из исходников, текущей поставки и прежнего каталога. `factory-browser-mcp.test.mts`
  проверяет передачу эпохи снимка, включение и снятие режимов.
- `tests/server/browser-server.test.mts` проверяет частоту сверки владельца и попытки
  на пустом `list`. В `browser-access.test.mts` проверяются команды после повторной
  выдачи, запоздалый `open` и подтверждение закрытия. `tests/shared/browser-tab-lifetime.test.mts`
  проверяет уведомления об отзыве доступа и закрытие вкладок с разными сроками простоя.
- `tests/server/browser-tab-limit.test.mts` сравнивает ошибки чата и MCP.
  `tests/server/factory-browser-cli.test.mts` проводит ошибку `stale_page` и
  неизвестное исключение через сокет и каталог обмена.
  `tests/server/factory-browser-status-stdio.test.mts` проверяет собранные CLI и MCP,
  в том числе удаление служебных полей из ответа с ошибкой. Проверка формата снимка
  и вложенных полей есть в `tests/shared/browser-actions.test.mts`.
- `npm --prefix server test` включает `tests/server/browser-chat-wiring.test.js`.
  Тесты сервера входят в `server/tsconfig.tests.json`.
- `tests/qt/tst_browser.qml` проверяет в том числе открытие первой вкладки из пустого списка.
  `utilities/factory/internal/runner/browser_test.go` проверяет ответ `ready`, завершение
  процесса связи и запуск с запретом браузера.
- `tests/server/factory-go-consumers.test.mts` проводит этап через HTTP-ворота и проверяет
  один вызов `list`. Тестовый Codex дополнительно получает снимок, отключает сеть,
  скрывает документ и возвращает вкладку в исходное состояние через CLI.
  Для DeepSeek и GLM задайте `FACTORY_TEST_DEEPSEEK_BIN`. Если путь
  совпадает с `GRIGDESK_TEST_DEEPSEEK_BINARY`, прогон может использовать подготовленный
  `GRIGDESK_TEST_DEEPSEEK_CACHE_DIR`. Модели заменены локальными ответами.
- Запуск Chromium и сквозная проверка панели Qt с реальной страницей включаются отдельно по
  [инструкции серверного браузера](../server/agent-browser.md#проверка).
  Для модульных проверок подменяются процесс браузера и управляемые страницы.

Проверки веб-интерфейса с Playwright используют зависимость `playwright-core` сервера.
Изменение перечня JavaScript-файлов отражайте в [снимке миграции](migration-inventory-snapshot.md).

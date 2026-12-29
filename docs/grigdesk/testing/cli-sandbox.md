# Песочница единой команды

`tests/cli/helpers/sandbox.mts` создаёт отдельные HOME, XDG и GRIGDESK_HOME во временной
папке. Порт резервируется через `listen(0)`. Файл `.env` содержит только этот порт,
тестовый CLI-токен и compose-файл также принадлежат песочнице.

До запуска тест сверяет пути systemctl, journalctl, docker, xdg-open и notify-send
с каталогом заглушек. Заглушки записывают аргументы в `calls.log`. Ответы systemd,
состояние контейнеров и ошибки задаются файлами. Тестовые tracker, mobile и release
возвращают выбранный код. HTTP-фикстура обслуживает вход и состояние мобильного
подключения, а `requests()` показывает обращения по порядку.

`installWindow()` создаёт замену `bin/qt-client/grigdesk-qt`, файл `libgrigdesk_core.so`
и отметку `.ctl-ready`. Тест проверяет параметры запуска и переданное окружение.
Для испытаний установки `installRuntime` пишет описание местного сервера в
`$XDG_DATA_HOME/grigdesk/desktop/runtime.json`. Сборку Qt и зависимости других целей
проверяют сценарии `tests/server/ctl-build*.test.js` с отдельным экземпляром Go CLI.

```bash
NODE_TEST_MAX_RSS_MB=4096 bash tests/run-node-tests-safe.sh --test --test-concurrency=2 \
  tests/cli/*.test.mts tests/server/launch-script.test.js tests/server/ctl-build*.test.js
```

Реальные systemd, Docker, ярлыки пользователя и запущенный сервер в этих проверках
не участвуют. См. также [выбор бинарника в тестах](cli-helper-binary-environment.md)
и [проверки приложений](unified-client-checks.md).

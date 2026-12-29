# Конфигурация и boot установки плагинов

Для пользовательских плагинов приложение создаёт PluginInstallService и передаёт его модулю плагинов. Версия
берётся из небольшого обычного файла `VERSION`. Boot принимает стабильный `X.Y.Z` и
нумерованный `X.Y.Z-dev.N`. Для сравнения с минимальной версией в манифестах плагинов
и драйверов БД используется базовый `X.Y.Z`. ReservedIds охватывает весь SYSTEM. Installer recovery
выполняется до user scan/import, runtime связывается до обслуживания install API.
OnClose ждёт весь installer lifetime и durable callbacks до выхода процесса.
[Драйверы БД](db-engine-install.md) используют отдельный экземпляр того же сервиса со своими путями.

Пути задаются конфигурацией:

- GRIGDESK_PLUGINS_DIR: пакеты, по умолчанию `<папка данных>/plugins`.
- GRIGDESK_PLUGINS_DATA_DIR: данные, по умолчанию `<папка данных>/state/plugins`.
- GRIGDESK_PLUGIN_INSTALLS_STATE_PATH: журнал, по умолчанию `<папка данных>/state/plugin-installs.json`.

До создания сервисов boot проверяет абсолютность и предков paths без следования по
ссылкам, отделение data/state от заменяемого дерева и корректность VERSION. Проверка
не создаёт roots при invalid config. Модуль создаёт dataDir до server import.

Для `owner.lock` macOS использует `flock` из проверенного Homebrew Cellar,
а Linux — системный `/usr/bin/flock`.

Второй owner или повреждённый installer state сохраняют встроенный API и безопасный
recoveryError. Соответствующие user trees не импортируются; неизвестный global state
не используется для сигналов или уборки. Корректная остановка во время native Git
сохраняет cancelled, пустой worker registry и освобождает lock после drain; следующий
boot видит тот же outcome. Native fixture удерживает настоящий Git посредством FIFO
в собственном bare HEAD и подтверждает отсутствие live групп до удаления root.

Тесты запускают отдельный app процесс, задавая все state/data paths в временном
корне. Рабочий сервер для внедрения изменений перезапускает владелец вручную.
Веб-интерфейс установки подключён к каталогу; его [История. проверяемый контракт](../ui-history/plugin-install-ui.md).

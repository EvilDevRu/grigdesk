# Пакет типов для серверных плагинов

`@grigdesk/plugin-types` собирается из манифеста и публичных портов Fastify.
Окно Qt отображает поддержанные настройки собственными компонентами и не исполняет
код интерфейса из каталога плагина. В SDK два входа, `.` и `./server`.

Из корня исходников с установленными серверными зависимостями выполните

```sh
npm --prefix server run build:plugin-types -- --out-dir /absolute/path/to/sdk
```

Каталог назначения должен находиться вне репозитория и быть пустым или отсутствовать.
Внешний проект подключает `"@grigdesk/plugin-types": "file:../sdk"` в `devDependencies`.
Для проверки модуля сервера нужны TypeScript с NodeNext, Fastify 5 и `@types/node`.
Fastify можно пропустить при работе только с манифестом.

```ts
import type { InstallablePluginManifest } from '@grigdesk/plugin-types';
import type { PluginServerAsync } from '@grigdesk/plugin-types/server';
```

## Границы контракта

- `PluginManifest` — входной plugin.json: api=1, обязательные description/icon,
  относительные entrypoints, декларации contributes, gallery, install.npm и engines.grigdesk. Scanner допускает
  пропуск version; `InstallablePluginManifest` требует version для установки.
- `PluginMetadata` в options.plugin — нормализованный результат: заполненные поля,
  абсолютный каталог сервера и URL ресурсов. HTTP DTO `PluginWebModule` содержит URL
  entry/css/locales, без серверного каталога. Эти формы нельзя подменять друг другом.
- `PluginServerAsync` и `PluginServerCallback` описывают оба прежних способа регистрации,
  mutable lifecycle, prepareChange и transition. Request augmentation добавляет только
  необязательный `authKind`; прочие декораторы ядра не являются публичными типами.
- Расширение core описывает список и паспорта проектов, узкий снимок среды,
  песочницы, lease, чтение исходников,
  mkdir-lock, канонический digest и model-only вызов с квитанцией. Методы необязательны
  для проверки возможностей старого сервера; `hostServices` не объявляется. Подробности —
  [серверные сервисы](plugin-core-runtime.md).
- Core описан структурными портами: исполнители без credentials, события, очередь,
  kernel lock без выбора бинарника/фабрики ошибок/дескриптора, Range, чтение документов.
  Полного config, классов чтения документов и PrefsStore в пакете нет. Config содержит
  только пути пользовательских плагинов, prefs — read/write. `dataDir` необязателен,
  как в рантайме при отсутствии настроенного корня данных плагинов.

## Проверка и версия

Версия SDK и поле `grigDeskVersion` берутся из `VERSION`. При переходе на другой
выпуск пересоберите SDK в новом месте и проверьте типы плагина. Совместимость
установщика задаёт `engines.grigdesk`, поколение API манифеста остаётся равным 1.

Скопируйте `packages/plugin-types/example` рядом с `sdk` и выполните `npm install`,
`npm run typecheck` и `npm run build -- --out-dir /absolute/path/to/payload`.
[Пример](../../../packages/plugin-types/example/README.md) проверяет серверный модуль,
настройки и данные провайдера. Устанавливается содержимое `payload` без SDK и исходников.
Подробности проверки описаны в [сборке деклараций](plugin-types-declarations.md).

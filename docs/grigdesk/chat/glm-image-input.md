# Картинки GLM: чтение вложений и поддержка модели

## Действующий контракт

Общий чат передаёт GLM текст с путями загруженных вложений. Адаптер не посылает байты
изображений в web-RPC обычного хода: `session/prompt` содержит только текстовый блок.
Ввод в активный ход объявлен только для текста, без `inTurnInput.images`.

Для недоверенного одноразового вызова объявлен отдельный вход:
`untrustedInput` GLM теперь принимает `{ text: true, images: true }`, `maxImages: 20`
и `mediaTypes` png/jpeg/gif/webp. `runGlmModelOnly` передаёт картинки в model-only
транспорт DSH как `{ type: 'image', mediaType, data: base64 }`; запрос идёт без
инструментов, cwd, MCP и сессии. Этим входом пользуется `grigdesk_vision` и триаж
входящих — [контракт инструмента](vision-tool.md). Текстовая модель по-прежнему
получает отказ `unsupported_media`: capability транспорта не добавляет ей зрение.

Политика `grigdesk-glm-policy-v4` разрешает штатный инструмент Harness `read_image`
в `GLM_NATIVE_TOOLS` с типом действия `read`. Разрешение действует и в native gate чата,
и в hook Factory/ACP; лишнего ручного подтверждения из-за типа `other` нет.
GrigDesk не определяет поддержку изображений за модель: `assertImageCapableRoute`
внутри `read_image` проверяет, объявлен ли `image` во входах выбранного маршрута.

В каталоге pi-ai закреплённой generation из моделей `zai` изображения принимает
`glm-5.3-flash` (`input: ['text', 'image']`). У `glm-4.7`, `glm-5-turbo`, `glm-5.2`,
`glm-5.2-highspeed`, `glm-5.3` и `glm-5.3-highspeed` объявлен только текст.

`glm-5.4` в этом каталоге отсутствует, и DSH синтезирует её из `glm-5.3` с текстовыми
входами. Публичный справочник `models.dev` (`zai`, `zhipuai`, `zai-coding-plan`) объявляет
у `glm-5.4` `attachment: true` и `input: text,image,video,pdf`. Поэтому маршрут `llm-pi-ai`
задаёт `modelOverrides['glm-5.4'].input = ['text', 'image']`. Список vision-моделей
`glmImageInput` синхронизирован с моделями справочника: `glm-5.4`, `glm-5.3-flash`,
`glm-5.3-flashx`, `glm-5.3-flashx-legal` и `glm-5v-turbo`.
Для текстовых моделей Harness возвращает понятный отказ `model does not declare image input`,
который агент может сообщить человеку. Разрешённый инструмент не добавляет модели зрение.
Живой каталог GLM объявляет те же входы полем `inputModalities`: vision-модель выбирается
по нему, а не по имени в UI.

Общий блок `[Вложения]` предлагает подходящий инструмент чтения изображений:
`Read` или `read_image`, доступный в окружении, а при отказе — `grigdesk_vision`
с `action=describe`. Файл остаётся на диске в `<chatsDir>/attachments/`; модель
открывает переданный путь через `read_image` либо получает описание от vision-модели,
а не байты в исходном `session/prompt` обычного хода.

## Чтение и запись

Режим `workspace-write` в Harness ограничивает запись, а не чтение файлов за пределами
проекта. `SandboxedFileSystem` наследует чтение от `LocalFileSystem` без дополнительного
фильтра; проверка рабочей области применяется к `writeText` и `editText`.

Linux-песочница shell через bubblewrap монтирует корень только для чтения и возвращает
рабочую папку на запись. Его приватный `/tmp` может скрывать временные файлы хоста;
это отдельное свойство shell-песочницы, а не общий запрет чтения вне проекта.

Адаптер публикует отдельные заметки: вложения переданы путями и доступны только на чтение,
а просмотр изображений зависит от image input модели; дополнительные каталоги доступны
только на чтение, GLM пишет только в рабочей папке. Заметка о вложениях не подменяет
доступность файла границей записи и не обещает просмотр текстовой модели.

## Ревизия и допуск

Просмотр изображений появился в v3; текущая политика v4 дополнительно разрешает
[веб-инструменты](glm-web-tools.md). Ревизия политики входит в `glmCompatibilityIdentity` и требования
`server/deepseek-host-contract.json`. Прежний допуск v2 не подходит: после ручного
перезапуска сервера GLM закрыт до повторной живой проверки
`server/scripts/glmLiveSmoke.mts` и новой записи admission владельцем.
Проверка `assertGlmGenerationAdmission` и прежние записи допуска не ослабляются;
ревизия Factory и поведение этапов сохраняются.

Общий binary probe тоже сверяет ревизию с host-контрактом. Поэтому прежний общий
ELF DSH с v2 отвергается как `deepseek_binary_incompatible` ещё до проверки допуска
GLM; для восстановления исполнителей нужна совместимая поставка с текущей политикой и новым допуском.
[Отдельная установка Harness](../server/deepseek-binary-install.md)
сохраняет этот отказ и не заменяет работающие процессы.

Проверено по `server/src/lib/glm/contract.ts`, `server/src/lib/glm/policy.ts`,
`server/src/lib/deepseek/serverClient.ts` и закреплённым исходникам Harness:
`packages/fs/fs-sandbox/src/index.ts`, `packages/sandbox/sandbox-local/src/profiles.ts`,
`packages/fs/tool-fs/src/read-image.ts`.

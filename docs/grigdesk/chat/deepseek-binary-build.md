# Выпуск автономного DeepSeek Harness

Сборка, upstream snapshot, worker Node, патчи, лицензии и допуски GLM принадлежат
[grigdesk-dsh](../../../server/deepseek-distribution.json). GrigDesk получает готовый выпуск
по запросу пользователя из карточки или командой `grigdesk-ctl deepseek install`.
Сервер и приложение выпускаются независимо от Harness. Для интеграционных проверок
GrigDesk путь к готовому файлу передаётся явно.
[Источник поставки](../server/deepseek-distribution-source.md) ·
[Установка](../server/deepseek-binary-install.md).

## Harness alpha.2

В составе этого поколения upstream есть GLM-5.4 для обоих режимов доступа, а доступность
конкретной модели определяется каталогом и правами аккаунта Z.ai. Переходы между версиями
Harness определяются поддерживаемыми codec журнала из metadata выпуска. См.
[память DeepSeek и GLM](deepseek-binary-memory.md).

# Состав внешнего Harness

Автономный файл из [grigdesk-dsh](../../../server/deepseek-distribution.json) содержит launcher,
worker Node, скомпилированное поколение Harness с ACP/web, плагины хоста, нативные модули
и лицензионные тексты. Producer фиксирует lock и состав выпуска. GrigDesk проверяет
capabilities и входы допуска по публичным [metadata](deepseek-binary-metadata.md),
а распакованные файлы — штатной пробой `--verify` самого Harness.

Профиль, настройки запуска, инструменты GrigDesk и серверные hooks остаются у потребителя.
Тесты взаимодействия берут необходимые плагины из проверенного payload выбранного ELF.
[Проверки поставки](../testing/deepseek-test-gates.md).

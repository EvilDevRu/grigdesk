# Источники поставки Harness

Репозиторий [grigdesk-dsh](../../../server/deepseek-distribution.json) закрепляет upstream commit,
проверяет патчи и собирает автономные binaries. Изменение upstream или состава поставки
проходит приёмку и публикацию там. Для воспроизводимой проверки готового файла можно
использовать явный тег GitHub.

Контракт между репозиториями — [manifest релиза и host-контракт](../server/deepseek-distribution-source.md).
Конкретные upstreamVersion, buildId и версии worker Node читаются из metadata установленного
файла. Загрузки из настроек выбирают версию по npm `latest` и проверяют её совместимость.

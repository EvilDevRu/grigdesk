# Источники поставки Harness

Репозиторий [grigdesk-dsh](https://github.com/EvilDevRu/grigdesk-dsh) закрепляет upstream commit,
проверяет патчи и собирает автономные binaries. Изменение upstream или состава поставки
проходит приёмку и публикацию там. Для новой привязки комплекта GrigDesk обновляют тег в
`server/deepseek-distribution.json` и запускают проверку готового файла.

Контракт между репозиториями — [manifest релиза и host-контракт](../server/deepseek-distribution-source.md).
Конкретные upstreamVersion, buildId и версии worker Node читаются из metadata установленного
файла. Загрузки из настроек выбирают совместимый стабильный релиз.

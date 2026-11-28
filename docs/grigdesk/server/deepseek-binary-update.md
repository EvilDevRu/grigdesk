# Обновление GrigDesk с независимым DeepSeek

Marker `server/deepseek-runtime-contract.json` объявляет `format: 1`,
`publishContract: 2`, `mode: binary`. Worker обновления GrigDesk публикует только web и
серверные зависимости. Файл внешнего Harness, его кэш и homes чатов остаются в папке данных.

При обновлении worker проверяет контракт публикации и Node целевого checkout. После
сборки он повторяет проверки Git и публикует web и серверные зависимости. Запуск
нового процесса с целевым SHA подтверждает обновление.

Резервирование, проверка совместимости и откат DeepSeek выполняются
[отдельным установщиком](deepseek-binary-install.md). Карточки показывают доступность
внешнего исполнителя после обновления сервера. Установка, пересборка и обновление
самого GrigDesk проходят при любом состоянии этого файла.

Исторический worker contract 1 отвергает contract 2 до применения checkout.

Проверки: `deepseek-binary-update.test.js`, `grigdesk-release.test.js`,
`providers-native-settings-route.test.js`, CLI entry и пять engine DeepSeek сценариев.

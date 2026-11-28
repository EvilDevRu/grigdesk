# Режим GLM при установке Harness

Допуск GLM привязан к режиму `api` или `coding-plan`. При отдельной установке
`grigdesk-ctl deepseek install` берёт режим из `GRIGDESK_GLM_API_MODE`, затем из `.env`
папки данных. Отсутствующее или неизвестное значение даёт `api`. Файл разбирается
через `parseEnv`, его содержимое не выполняется.

Техническая команда `deepseek:install` принимает `--glm-mode api|coding-plan`.
Без флага выбирается режим из host-контракта. Неизвестное значение отклоняется
до файловых эффектов. Допуск вычисляется по метаданным выпуска отдельно для каждого
режима. [Установка и откат Harness](deepseek-binary-install.md).

`tests/cli/deepseek-install-go.test.mts` проверяет передачу режима из `.env`, а
`tests/server/deepseek-binary-install.test.mts` проверяет установку в выбранном режиме.

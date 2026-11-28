# Проверки внешнего DeepSeek Harness

Обычные тесты используют локальные фикстуры. Интеграции с настоящим Harness
включаются по явному пути к готовому ELF текущей платформы. Укажите абсолютный
корень артефактов и запустите общий сторож памяти.

```bash
export GRIGDESK_TEST_DEEPSEEK_BINARY=/absolute/path/to/deepseek
export GRIGDESK_TEST_DEEPSEEK_ROOT=/absolute/artifacts/deepseek-consumer
export NODE_TEST_MAX_RSS_MB=4096
bash tests/run-node-tests-safe.sh --test --test-concurrency=2 tests/deepseek/*.test.mts
bash tests/run-node-tests-safe.sh --test --test-concurrency=2 tests/deepseek/sea/*.test.mts
```

`tests/deepseek/run.mts` выбирает unit-набор, `--sea` — отдельную последовательную ступень.
Оба маршрута запускают тот же сторож. Проверка ELF читает metadata и вызывает полный
`--verify` в тестовом cache. `tests/helpers/deepseekBinary.mts --prepare-suite` выполняет
ту же проверку в preflight общего прогона и возвращает путь кэша для остальных наборов.

Admission-зависимые проверки требуют внешний ELF с действующей записью GLM для режима
сценария. История обновления или отката требует двух явно переданных совместимых файлов
(`GRIGDESK_TEST_DEEPSEEK_BINARY` и `GRIGDESK_TEST_DEEPSEEK_BINARY_B`).
Реальные чатовые проверки используют loopback для ответа модели. Проверки сборки самого
Harness и замороженных зависимостей находятся в grigdesk-dsh.

Проверки изолированного текстового вызова требуют, чтобы ELF принимал закрытый профиль
`grigdesk-model-only`. Сообщение `Незнакомая конфигурация закрытого GLM preset` при старте
означает, что загрузчик ELF отклонил профиль до первого запроса к модели.

Обязательный CI и сборка GrigDesk выполняются без загрузки Harness. [Изоляция потребительских fixtures](source-runtime-dependencies.md),
[каталог и CI](../server/deepseek-distribution-source.md).

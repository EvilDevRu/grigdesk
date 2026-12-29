# Слои

```
Qt Quick (Linux, Android)
        │ запросы и сигналы
        ▼
ядро Go в клиенте ── HTTP / SSE / WebSocket ──▶ Fastify на выбранной машине
                                                 ├─ состояние конвейера и утилита factory
                                                 ├─ исполнители и терминалы
                                                 ├─ драйверы трекеров
                                                 ├─ датчики системы
                                                 └─ SpeechRuntime и ffmpeg
```

Сервер работает [на хосте](../server/host-native-runtime.md).
[Клиент Qt](unified-client.md) использует локальный HTTP-вход на Linux
или клиентский TLS-вход с привязкой устройства. События передаются через `/api/events`.
Интерфейс и его зависимости собраны в поставке клиента.

Речь имеет один серверный lifecycle: `server/src/app.ts` создаёт `SpeechRuntime` и инъецирует его в
chat/media/settings. Runtime разрешает валидированный preset в полный immutable job,
задаёт каждому Python-процессу собственный `HF_HOME`, проверяет pinned snapshot без сети
и закрывается вместе с Fastify. Тот же runtime владеет model-job coordinator и при каждом
capability read подбирает завершившиеся detached jobs, поэтому chat, settings и media doctor
видят один cache state. Настройки лежат в prefs, но model-job progress — в отдельных
атомарных status-файлах 0600 внутри каталога 0700: частые обновления загрузки не
переписывают prefs. Restart recovery удерживает dedupe до подтверждённой смерти прежнего
worker по полной process identity.

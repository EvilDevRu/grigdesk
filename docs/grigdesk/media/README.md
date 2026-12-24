# Видео и речь

Читай при изменении встреч, расшифровки, диктовки, голосов и установки речевых компонентов.

Разбор записей встреч, расшифровка, диктовка и синтез речи.

Читай перед правкой: `server/src/lib/media`, `server/src/modules/media`, `server/src/lib/speech`.

## Устройство

- [Скачивание медиа по HTTP с изолированным DNS](../server/isolated-statistics-fetch.md#нативные-ответы-и-потоки)

- [Ядро voice: Model Studio, Token Plan, локальные движки и пробы Go-сборки](voice-core.md)
- [Qwen Token Plan в voice: каталог голосов и языков, инструкции, ударения и потоковый WAV](voice-qwen-token-plan.md)

- [Ссылки установки системных зависимостей речи](speech-dependency-links.md)
- [Установка Whisper, проверка PCM и модель GGML для локального Android](speech-installation.md)
- [Встреча из нескольких файлов](multi-file-meetings.md)
- [Видео в Qt, общий с чатом плеер и постановка задач по встрече](qt-meetings.md)
- [Кадр записи: превью до постановки и вложение к задаче](frame-preview-and-attachments.md)
- [Кому и в какой проект](task-assignment.md)
- [Пошаговый мастер вместо одной длинной страницы](meeting-wizard.md)
- [Задачи на телефоне: полная подпись добавления и перенос шапки](phone-task-actions.md)
- [Приём файла: список расширений, а не одни MIME-маски](upload-file-extensions.md)
- [Разбор на несколько задач](meeting-task-splitting.md)
- [Разбор переживает уход со страницы](persistent-analysis.md)
- [Расшифровка: два вида одного текста](transcript-views.md)
- [Фрагмент записи: посмотреть до постановки и приложить к задаче](clip-preview-and-attachments.md)
- [Хранилище раздела: что остаётся на диске и когда уходит](storage-and-retention.md)

## Проверенные модели

- [VibeVoice: русский в распознавании и ограничения синтеза](vibevoice-russian-support.md)

## Грабли

- [Файловая диктовка: faster-whisper 1.2.1 несовместим с PyAV 19](whisper-pyav-compatibility.md)
- [Python без ensurepip: системный пакет venv и понятная ошибка установки](speech-missing-venv.md)
- [Штатный Python: имена python3 и ссылки родительских каталогов](speech-managed-paths.md)
- [Медиа: runtime отдельно от исходников](runtime-storage-boundary.md)
- [Расшифровка видео сплошным потоком = у неё не было стилевой подсказки](transcription-style-prompt.md)
- [Browser speech: onend не означает «включить снова»](browser-speech-end-handling.md)
- [Android WebView: объявленный on-device API может завершить renderer](webview-local-speech.md)
- [Live Whisper — rolling decode, а не WebM-чанки и не настоящий streaming encoder](whisper-rolling-decode.md)

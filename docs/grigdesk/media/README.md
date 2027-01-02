# Видео и речь

Разбор записей встреч, расшифровка, диктовка, установка речевых моделей, синтез речи и студия звука.

Читай перед правкой: `server/src/lib/media`, `server/src/modules/media`, `server/src/lib/speech`.

В [Qt](qt-meetings.md) на Linux и Android воспроизведение использует Qt Multimedia.
Описания компонентов Vue и проверок из `tests/web` относятся к истории интерфейса.

## Устройство

- [Скачивание медиа по HTTP с изолированным DNS](../server/isolated-statistics-fetch.md#нативные-ответы-и-потоки)

- [«Звук» в Qt, тарифы, ключ Token Plan, поиск голосов, пробная озвучка, дубли, счётчик библиотеки и копия дубля в сцене](sound-studio.md)
- [Ядро voice: путь к команде в рабочей копии и поставке, Model Studio, Token Plan и локальные движки](voice-core.md)
- [Qwen Token Plan в voice, пробный русский RU*, предупреждение о подмене языка, инструкции и ударения](voice-qwen-token-plan.md)

- [Ссылки установки системных зависимостей речи](speech-dependency-links.md)
- [Драйверы Whisper и Telegram TinyASR, отдельный выбор для диктовки и встреч, совместимость и проверка пакета](speech-drivers.md)
- [Установка движков в Qt, проверка готовности после обновления и удаления, повторная загрузка статуса, PCM и GGML для Windows и Android](speech-installation.md)
- [Встреча из нескольких файлов](multi-file-meetings.md)
- [Видео в Qt, плеер, модель и скорость разбора встречи, постановка задач](qt-meetings.md)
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
- [История. Browser speech: onend не означает «включить снова»](browser-speech-end-handling.md)
- [История. Android WebView: объявленный on-device API может завершить renderer](webview-local-speech.md)
- [Live Whisper — rolling decode, а не WebM-чанки и не настоящий streaming encoder](whisper-rolling-decode.md)

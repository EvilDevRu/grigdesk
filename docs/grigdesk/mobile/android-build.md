# Сборка Qt для Android

Окно телефона и настольное окно используют исходники `client/`. Точка входа на Linux —
`tools/mobile`. `grigdesk-ctl build apk` запускает ту же команду, что `tools/mobile build`.
Нужны Node из проекта, Go с cgo, CMake, Ninja, компилятор C++17 и средства Android.
SDK и версии закреплены в `client/android/toolchain.lock.json`.

## Подготовка

- `tools/mobile doctor` проверяет наличие JDK, SDK, NDK, инструментов сборки,
  комплекта Qt для машины сборки и для выбранного устройства, а также SHA256
  [Gradle Wrapper](gradle-wrapper.md). Установку не выполняет.
- `tools/mobile deps` настраивает JDK и инструменты Android в папке данных
  `dev/android/`. Команда загружает зависимости, принимает лицензии SDK через
  `sdkmanager` и устанавливает отсутствующие комплекты Qt через aqtinstall.
  Запускайте её только при согласии с условиями SDK. Для установки нужны Python с venv,
  curl, tar и unzip. Для второго комплекта задайте его ABI при запуске.
- `tools/mobile check` вызывает `doctor` и тесты контракта сборки.
  [Проверка телефона](checks.md) выполняется отдельно.

Версии для текущего набора — JDK 21, SDK 36, Build Tools 36.0.0, NDK 27.3.13750724,
Qt 6.10.2 с Qt Quick и Multimedia. Минимальный API устройства 30, целевой 36.
Для QR нужны заголовки CorePrivate той же версии и ZXing. Gradle при первом запуске
должен иметь доступ к архиву и зависимостям либо к заполненным кэшам.

| Переменная | Назначение |
| --- | --- |
| `GRIGDESK_ANDROID_JDK`, `GRIGDESK_ANDROID_HOME` | Каталоги JDK и SDK. При отсутствии учитываются `JAVA_HOME` и `ANDROID_HOME` или `ANDROID_SDK_ROOT` |
| `ANDROID_NDK_ROOT` | Каталог NDK. По умолчанию внутри SDK |
| `GRIGDESK_ANDROID_USER_HOME`, `GRIGDESK_ANDROID_GRADLE_HOME` | Рабочие каталоги Android и Gradle |
| `QT_ROOT` | Каталог версии Qt. Обычно `dev/android/Qt/6.10.2` в папке данных |
| `QT_HOST_PATH` | Комплект для Linux, по умолчанию `gcc_64` внутри `QT_ROOT` |
| `GRIGDESK_QT_ANDROID_PREFIX` | Комплект устройства, обычно `android_arm64_v8a` или `android_x86_64` |
| `GRIGDESK_QT_ANDROID_BUILD_DIR` | Папка сборки, по умолчанию `bin/qt-android` в исходниках |
| `GRIGDESK_MOBILE_APK_DIR` | Отдельный каталог для готового файла |

## Получение APK

~~~sh
tools/mobile doctor
tools/mobile check
grigdesk-ctl build apk
GRIGDESK_ANDROID_ABI=x86_64 grigdesk-ctl build apk
~~~

Сборщик вызывает `qt-cmake` для `client/` с выбранными SDK и ABI, затем
`cmake --build … --target apk`. CMake собирает ядро Go для соответствующей архитектуры,
подключает QML, AndroidManifest, Java и ресурсы виджета. Для каждого сочетания ABI
и режима используется свой каталог под блокировкой. Команда не устанавливает APK.

По умолчанию в `dists/` папки данных появится `grigdesk-mobile-debug.apk` для ARM64.
Для x86_64 файл называется `grigdesk-mobile-debug-x86_64.apk`.
`tools/mobile-client.mts` сверяет версию из `apk-identity.json`, приложение,
Activity, ABI, режим отладки, подпись и выравнивание на 16 КиБ. При ошибке
проверки прежний результат остаётся на месте. Сборщик печатает абсолютный путь.

Для локального сервера ARM64 сначала подготовьте среду и соберите `tools/mobile probe`.
После изменения сервера обновите `assets/runtime.zip` через `build-server-bundle.sh`
и повторите `tools/mobile probe`. CMake отслеживает контрольные суммы архива,
библиотек и Python выбранной ABI. Очищать каталог сборки не требуется.
Дополнительные команды `tools/mobile probe-codex` и `tools/mobile probe-dsh` используют
его каталог и отладочный ключ. Они сверяют подпись с уже собранным сервером.
Для установки из карточки нужны версионный APK и соответствующий JSON в источнике
выпусков. Зеркало задаёт `GRIGDESK_ANDROID_PROVIDER_BASE_URL` при сборке архива сервера
и должно отдавать файлы напрямую: перенаправление принимается только с `github.com`
на `release-assets.githubusercontent.com`, зеркало, отвечающее редиректом, отклоняется
как недоступное.
[Входные файлы и проверка пакетов](../../../tools/android/probe-apk/README.md#отдельные-apk-исполнителей).
Обычная сборка клиента не требует этих файлов.

См. [проверку подписи выпуска](release-check.md), [переход на Qt](app-rename-transition.md)
и [пробный сервер в APK](android-runtime.md).

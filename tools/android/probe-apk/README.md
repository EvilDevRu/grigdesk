# Пробная сборка Qt с сервером на Android

Вариант `tools/mobile probe` собирает общий клиент `client/` и экспериментальную
локальную службу. Пакет `local.grigdesk.mobile.probe` устанавливается отдельно.
В обычных вариантах `build` и `release` локального сервера нет.

## Состав

- `probe.cmake` подключает Java, JNI и изменения манифеста только для пробы.
  `probe.gradle` выбирает файлы заданной ABI и включает извлечение из APK.
  CMake записывает контрольные суммы внешних архивов и библиотек в
  `probe-inputs.sha256`. При их изменении Qt повторяет упаковку даже без правок клиента.
- `src/LocalServerService.java` — прототип foreground-сервиса: запускает
  `libnode.so` с сервером из `assets/runtime.zip`, задаёт приватный
  `GRIGDESK_HOME` и передаёт серверу путь к `libfactory.so`.
  Поставляемые Bash, Git, flock, nohup и timeout доступны по обычным именам
  через приватный `native-tools` в PATH. При наличии архива stdlib сервис
  раскрывает Python для ABI устройства и передаёт его каталог через `PYTHONHOME`.
- `src/npm.c` собирается NDK в `libnpm.so`. Команды `npm` и `npx` используют этот
  вход и соседний Node. Для проверки выполните `npm --version`, `npx --version`
  и `npm config get prefix` в окружении службы.
- `src/ProbeLauncherActivity.java` наследует QtActivity и запрашивает запуск службы
  в `onStart`. Заставка и интерфейс общие с обычным APK. `qtService.cpp` передаёт
  ядру Go порт и обратный вызов службы для [подключения](../../../docs/grigdesk/mobile/android-runtime.md#как-окно-подключается-к-серверу).
- `build-server-bundle.sh` и `build-server-bundle.mts` — собирают
  `server-bundle.cjs` и его зависимости в `assets/runtime.zip`. В архив входят также
  `server/src/lib/chat/storage/worker.ts`, `server/scripts/chatStorage.mts`, проверенный
  архив npm 11.19.1, проверка графа npm и процесс обслуживания внешнего CLI.
  Инструкции проекта, проверки команд DeepSeek и GLM и мосты MCP исполняет
  серверный Node. Эти служебные входы остаются в архиве при удалении DSH.
  Нужны `node:sqlite` с FTS5 и `worker_threads`. Перед запуском с помесячной
  историей нужна [офлайн-миграция](../../../docs/grigdesk/chat/history-migration.md)
  под владельцем данных при остановленной службе. SEA проверяется отдельно.
- `device-fixture.mjs` — автономная loopback-фикстура OpenAI-compatible API
  (без импортов репозитория):
  синтетический ключ, уникальная метка `probe-3a-<runId>`, журнал запросов.
- `probe-profile/` — синтетический профиль движка для задачи фабрики с настоящим
  Qwen CLI, направленным в фикстуру (контракт — `docs/engine/PROFILE-CONTRACT.md`).

## Подготовка jniLibs (после проб 2–3)

~~~bash
P=~/.grigdesk/artifacts/additional-platforms
export GRIGDESK_ANDROID_PROBE_DIR="$P/qt-probe"
# ANDROID_NDK_HOME указывает на NDK, хост сборки — Linux x64.
ndk="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64"
for abi in arm64-v8a x86_64; do
  if [ "$abi" = arm64-v8a ]; then
    target=aarch64-linux-android
    arch=arm64
  else
    target=x86_64-linux-android
    arch=amd64
  fi
  libs="$GRIGDESK_ANDROID_PROBE_DIR/jniLibs/$abi"
  mkdir -p "$libs"
  cp "$P/probe2-bionic/out/$abi/libnode.so" "$libs/"
  cp "$ndk/sysroot/usr/lib/$target/libc++_shared.so" "$libs/"
  for tool in bash flock timeout nohup git python3; do
    cp "$P/probe3-userland/out/$abi/lib$tool.so" "$libs/"
  done
  GOOS=android GOARCH="$arch" CGO_ENABLED=1 CC="$ndk/bin/${target}30-clang" \
    go build -buildmode=pie -trimpath -buildvcs=false \
    -ldflags=-extldflags=-Wl,-z,max-page-size=16384 -o "$libs/libfactory.so" ./utilities/factory/cmd/factory
done
GRIGDESK_ANDROID_USERLAND_BUILD="$P/probe3-userland/build" \
  bash tools/android/probe-apk/build-server-bundle.sh
~~~

На физическом ARM64 уже проверены старт сервера из меню и прохождение
командного маршрута Go-фабрики до ворот с продолжением
той же попытки в sandbox приложения. Git из нового APK также создаёт связанный
worktree на устройстве. Bionic Python с полной stdlib прошёл `forkpty` в процессе
приложения. Профиль Qwen и весь комплект на x86_64 требуют отдельного прогона.

## Отдельные APK исполнителей

Базовый APK не содержит нативные программы DSH и Codex. После `tools/mobile probe`
соберите нужные пакеты для ARM64 в той же папке с тем же отладочным ключом.
Для DSH подготовьте распакованный комплект `dsh-android-arm64-v8a` из доверенной
сборки grigdesk-dsh и его LICENSE. `SHA256SUMS` берётся из самого комплекта: сборщик
проверяет этим полноту и неизменность файлов, а не происхождение комплекта — доверие
даёт папка из `GRIGDESK_ANDROID_DEEPSEEK_SUPPLY`. Для Codex архив закреплён в скрипте.
Метаданные сверяются с контрактом сервера, хеш рабочего Node — с метаданными.

~~~bash
tools/mobile probe-codex
GRIGDESK_ANDROID_DEEPSEEK_SUPPLY="/путь/к/комплекту" \
  GRIGDESK_ANDROID_DSH_LICENSE="/путь/к/grigdesk-dsh/LICENSE" tools/mobile probe-dsh
~~~

Для Codex сборщик проверяет SHA-512 архива `@openai/codex@0.180.0-linux-arm64`
и SHA-256 LICENSE и NOTICE из соответствующего тега. Для автономной сборки задайте
`GRIGDESK_ANDROID_CODEX_TGZ` и `GRIGDESK_ANDROID_CODEX_DOCS` с путём к архиву и папке
двух документов. Запускается статический бинарник musl, без обёртки npm.

Каждая команда готовит пару файлов. Сначала разместите версионный
`GrigDesk-Codex-<версия>-arm64.apk` или `GrigDesk-DSH-<версия>-arm64.apk`, затем
соответствующий указатель `GrigDesk-Codex-arm64.json` или `GrigDesk-DSH-arm64.json`.
Публикация выполняется отдельно. Источник по умолчанию —
`https://github.com/EvilDevRu/grigdesk/releases/download/android-providers`.
Своё зеркало HTTPS без параметров и данных входа задайте через
`GRIGDESK_ANDROID_PROVIDER_BASE_URL` при запуске `build-server-bundle.sh`.
Для локальной проверки разрешён также HTTP на `127.0.0.1` устройства.
Обновляйте сервер и пакеты одним ключом. Пакеты с другой подписью отклоняются.

В «Настройки → Исполнители → Обзор» нажмите «Установить» и подтвердите план.
При запросе Android разрешите установку из GrigDesk, вернитесь и подтвердите
действие. Идентификаторы пакетов совпадают с идентификатором сервера с суффиксами
`.codex` и `.dsh`. Android извлекает ELF в `nativeLibraryDir`. Сборщик сохраняет
все секции ELF без strip. Служба обновляет ссылки для доверенных пакетов,
сервер проверяет запуск и обновляет карточки. В PATH службы доступны `codex`
и два имени Harness, `dsh` и `deepseek`.

Поставка включает `node-pty` и `koffi` для Bionic и `sharp-wasm32` с полным набором
зависимостей. Для `sharp-wasm32` 0.35.3 нужны `@emnapi/runtime` 1.11.3 и `tslib` 2.8.1
из lock-файла Harness. Worker использует соседний `libnode.so` из APK DSH.
Сборка grigdesk-dsh для Android включает атомарную публикацию журналов через Bionic `renameat2`
с `RENAME_NOREPLACE`. Синхронизация файла и каталога остаётся частью контракта Harness.

На Android 16 ARM64 прошли `--runtime-info --json` и холодный `--verify`.
Для проверки полного дерева плагинов запустите чтение обеих карточек через
`GET /api/providers?refresh=1` и дождитесь непустых списков моделей. Готовый ELF
в карточке подтверждает установку. Чтобы открыть каталоги, задайте `DEEPSEEK_API_KEY`,
допущенный `GRIGDESK_GLM_API_MODE` и ключ этого режима. Каталог не отправляет `session/prompt`.

После установки исправленной поставки на физический Android 16 ARM64 первый запрос
к серверу вернул 4 модели DeepSeek и 7 моделей GLM (`api`) за 34 с. Повторное чтение
получило те же списки. Проверка каталога прошла без модельного запроса.

## Сборка probe APK на машине с Android SDK

Для ARM64-кандидата с установкой речи пересоберите `assets/runtime.zip` из текущих
исходников и соберите `libffmpeg.so`, `libffprobe.so` и `libgrigdesk_whisper.so`
скриптом `build-speech.sh` с Android NDK, исходниками whisper.cpp и FFmpeg.
Проверьте наличие всех трёх библиотек в `lib/arm64-v8a/` готового APK и файлов
`android_whisper.py`, `android-models.json` и `roots.pem` в `assets/runtime.zip`.
Холодная установка через настройки должна перейти от подготовки окружения к модели GGML.

~~~bash
tools/mobile probe
apk="${GRIGDESK_MOBILE_APK_DIR:-${GRIGDESK_HOME:-$HOME/.grigdesk}/dists}/grigdesk-mobile-probe.apk"
apkanalyzer manifest print "$apk" | grep extractNativeLibs
aapt2 dump badging "$apk" | head -3
~~~

Проверьте пакет `local.grigdesk.mobile.probe`, ABI и извлечение нативных
библиотек. Прежняя проверка на ARM64 относится к серверу. После перехода
на Qt повторите на устройстве запуск службы, справку F1, вход и возврат из фона.

## DEVICE-сценарий Qwen на физическом ARM64

1. `adb install -r "$apk"`; проверить ID/ABI до установки (aapt2 выше).
2. Запустить сервис и фикстуру:
   `adb shell am start -n local.grigdesk.mobile.probe/local.grigdesk.client.ProbeLauncherActivity`
   `adb push device-fixture.mjs /data/local/tmp/` (запуск через libnode.so в runbook ниже).
3. Открыть общий интерфейс, создать/открыть локальный проект во внутреннем
   каталоге проектов (`getFilesDir()/projects`, FS подтверждена пробой 3).
4. В пробном профиле запустить через UI фабрики задачу в этом проекте. Первый
   этап пишет в ledger результат настоящего Qwen CLI с уникальной меткой фикстуры.
   Второй этап ждёт барьера тестового API; убедиться, что CLI уже запущен.
5. `adb shell am force-stop local.grigdesk.mobile.probe` во время второго этапа.
6. Вручную открыть probe APK, увидеть прерванный этап, выполнить resume.
   Сверить один результат первого этапа и завершение оставшегося по ledger.
   Проверить, что версия и данные основного клиента (`local.grigdesk.mobile`) прежние.

Каждый пункт — запись отчёта с доказательством (лог/скриншот). Отрицательный исход
фиксирует конкретную границу (UI-труба, локальный проект, исполнитель, recovery)
и останавливает шаги 17–22 до решения владельца. Проба не заменяет приёмку шага 23.

## Runbook фикстуры и CLI на устройстве

~~~bash
# фикстура (внутренний каталог probe, запуск настоящим Bionic Node):
adb shell run-as local.grigdesk.mobile.probe sh -c '
  NATIVE=$(pm path local.grigdesk.mobile.probe | head -1 | cut -d: -f2 | xargs dirname)/lib/arm64
  "$NATIVE/libnode.so" /data/data/local.grigdesk.mobile.probe/files/device-fixture.mjs --port 47900 --run-id probe-3a-1'
# Qwen CLI в пробном профиле: OPENAI_BASE_URL=http://127.0.0.1:47900/v1,
# синтетический ключ из device-fixture.mjs; бинарь CLI — настоящий, из поставки.
~~~

Статус Qwen-сценария: приёмка ожидается.

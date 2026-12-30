#!/usr/bin/env bash
# Только репетиция на одноразовой машине GitHub. У подписанного для проверки
# приложения тот же package id, что у обычного, поэтому нужен чистый эмулятор.
set -euo pipefail

node --input-type=module <<'JS'
import { isRehearsalRef } from './tools/release-identity.mts';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || !isRehearsalRef(process.env.GITHUB_REF ?? '')) {
  throw new Error('android_rehearsal_requires_test_runner');
}
JS

sdk="${ANDROID_HOME:?}"
work=$(mktemp -d "${RUNNER_TEMP:?}/android-rehearsal.XXXXXXXX")
tools="$sdk/cmdline-tools/latest/bin"
image='system-images;android-35;google_apis;x86_64'
name="grigdesk-${GITHUB_RUN_ID:?}"
apk=stable-native-verified/android-x86_64/grigdesk.apk
digest=$(jq -er '.parts[] | select(.platform == "android-x86_64") | .files[0].sha256' \
  stable-native-verified/stable-native-proof.json)

[[ "$digest" =~ ^[0-9a-f]{64}$ ]]
printf '%s  %s\n' "$digest" "$apk" | sha256sum --check

# Как при нажатии на ярлык, передаём Android точный компонент из манифеста APK.
# Запрос с одним пакетом требует категорию DEFAULT, которой нет у фильтра LAUNCHER.
package=$(python3 -B -c 'from tools.qtAndroid.verify import PACKAGE; print(PACKAGE)')
activity=$(python3 -B - "$apk" <<'PY'
import sys
from tools.qtAndroid.verify import match, run

info = run("aapt2", "dump", "badging", sys.argv[1]).decode()
print(match(r"^launchable-activity: name='([a-zA-Z][a-zA-Z0-9_.]*)'", info))
PY
)

export ANDROID_AVD_HOME="$work/avd"
mkdir "$ANDROID_AVD_HOME"

# Доступ к ускорению нужен только пользователю этого задания.
# Не меняем общие права устройства и не принимаем лицензии от имени владельца.
if [[ -c /dev/kvm && ( ! -r /dev/kvm || ! -w /dev/kvm ) ]]; then
  if ! command -v setfacl >/dev/null; then
    sudo apt-get update
    sudo apt-get install -y --no-install-recommends acl
  fi
  sudo setfacl -m "u:$(id -u):rw" /dev/kvm
fi
"$tools/sdkmanager" emulator "$image" </dev/null
"$sdk/emulator/emulator" -accel-check
printf 'no\n' | "$tools/avdmanager" create avd -n "$name" -k "$image" -d pixel_6

# Все команды adb адресованы одному порту. Сверяем также имя нового AVD
# до установки APK, чтобы не выбрать уже подключённое устройство.
function android_device() {
  timeout 90 "$sdk/platform-tools/adb" -s emulator-5554 "$@"
}

"$sdk/platform-tools/adb" start-server
"$sdk/emulator/emulator" -avd "$name" -port 5554 -accel on -gpu software -no-window \
  -no-boot-anim -no-snapshot -no-audio -cores 2 -memory 2048 > "$work/emulator.log" 2>&1 &
emulator_pid=$!

# При любом исходе завершаем только свой процесс. В случае ошибки журнал
# помогает отличить отказ загрузки системы от сбоя запуска Qt.
function finish_emulator() {
  local code=$?
  kill "$emulator_pid" 2>/dev/null || true
  if [[ $code != 0 ]]; then
    tail -30 "$work/emulator.log"
    if [[ -s "$work/app.log" ]]; then
      tail -60 "$work/app.log"
    fi
  fi
}
trap finish_emulator EXIT

android_device wait-for-device
android_device emu avd name | tr -d '\r' | grep -Fx "$name"
deadline=$((SECONDS + 240))
until [[ "$(android_device shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; do
  kill -0 "$emulator_pid"
  (( SECONDS < deadline )) || exit 1
  sleep 2
done
[[ "$(android_device shell getprop ro.product.cpu.abi | tr -d '\r')" == x86_64 ]]
[[ "$(android_device shell getprop ro.build.version.sdk | tr -d '\r')" == 35 ]]
android_device shell input keyevent KEYCODE_MENU
android_device install "$apk"
android_device shell am start -W -a android.intent.action.MAIN \
  -c android.intent.category.LAUNCHER -n "$package/$activity" | tr -d '\r' | tee "$work/start"
grep -Fx 'Status: ok' "$work/start"

# Ответ ActivityManager может прийти до загрузки QML. Проверяем тот же PID
# и активное окно после запуска, затем сохраняем кадр без подключения к серверу.
pid=$(android_device shell pidof -s "$package" | tr -d '\r')
[[ "$pid" =~ ^[1-9][0-9]*$ ]]
sleep 10
android_device logcat -d --pid="$pid" > "$work/app.log"
if grep -E 'FATAL EXCEPTION|Fatal signal|QQmlApplicationEngine failed to load component' "$work/app.log"; then
  exit 1
fi
android_device shell dumpsys window | grep 'mCurrentFocus=' | grep -F "$package/"
android_device exec-out screencap -p > android-launch.png
[[ -s android-launch.png && "$(android_device shell pidof -s "$package" | tr -d '\r')" == "$pid" ]]
echo "Android 35 x86_64: $package $digest"

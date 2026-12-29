#!/usr/bin/env bash
# Установка на одноразовый Linux runner с Android SDK и JDK 21. Подпись
# получает только Build Tools, для AAB также нужен закреплённый bundletool.
set -euo pipefail

stage="${1:?Укажите build или sign}"
channel="${2:?Укажите канал}"
temp="${RUNNER_TEMP:?Нужна временная папка запущенного задания}"
export JAVA_HOME="${JAVA_HOME_21_X64:?Нужен JDK 21}"
export PATH="$JAVA_HOME/bin:$PATH"

packages=('build-tools;36.0.0')
if [[ "$stage" == build ]]; then
    packages+=('platforms;android-36' 'ndk;27.3.13750724' 'cmake;3.22.1')
    echo "ANDROID_NDK_ROOT=$ANDROID_HOME/ndk/27.3.13750724" >> "$GITHUB_ENV"
elif [[ "$stage" != sign ]]; then
    exit 2
fi
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "${packages[@]}"
echo "JAVA_HOME=$JAVA_HOME" >> "$GITHUB_ENV"
echo "$JAVA_HOME/bin" >> "$GITHUB_PATH"

if [[ "$channel" == play || "$channel" == all ]]; then
    source_url=https://github.com/google/bundletool/releases/download/1.18.2
    curl -fsSL --retry 2 --max-time 180 "$source_url/bundletool-all-1.18.2.jar" -o "$temp/bundletool.jar"
    echo "BUNDLETOOL_JAR=$temp/bundletool.jar" >> "$GITHUB_ENV"
fi
if [[ "$stage" == sign ]]; then
    exit 0
fi

export QT_PREFIX="$temp/qt"
cd "$temp"
python3 -m venv "$temp/aqt"
"$temp/aqt/bin/python" -m pip install --disable-pip-version-check 'aqtinstall==3.3.0'
export PATH="$temp/aqt/bin:$PATH"
aqt install-qt linux desktop 6.10.2 linux_gcc_64 -O "$QT_PREFIX" \
    --timeout 45 --archives icu qtbase qtdeclarative qtsvg qttools
aqt install-qt all_os android 6.10.2 android_arm64_v8a -O "$QT_PREFIX" \
    --timeout 45 --modules qtmultimedia
if [[ "$channel" == stable ]]; then
    aqt install-qt all_os android 6.10.2 android_x86_64 -O "$QT_PREFIX" \
        --timeout 45 --modules qtmultimedia
fi
echo "QT_ROOT=$QT_PREFIX/6.10.2" >> "$GITHUB_ENV"

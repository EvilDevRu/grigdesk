#!/usr/bin/env bash
# Один каталог CMake принадлежит одной поставке и ABI.
# Сервер и ключи подписи в этот процесс не входят.
set -euo pipefail

root="$(cd -- "$(dirname -- "$0")/../.." && pwd -P)"
out="${1:?Укажите новый каталог для пакетов}"
target="${2:-rustore}"
sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:?Укажите ANDROID_HOME}}"
export ANDROID_HOME="$sdk" ANDROID_SDK_ROOT="$sdk"
export ANDROID_NDK_ROOT="${ANDROID_NDK_ROOT:-$sdk/ndk/27.3.13750724}"
export PATH="${JAVA_HOME:?Укажите JAVA_HOME}/bin:$sdk/cmake/3.22.1/bin:$PATH"

abi="${3:-arm64-v8a}"
case "$target/$abi" in
    */arm64-v8a) kit=android_arm64_v8a ;;
    github/x86_64) kit=android_x86_64 ;;
    *) echo "Недопустимый канал или ABI: $target/$abi" >&2; exit 2 ;;
esac
android="${QT_ANDROID_PATH:-${QT_ROOT:?Укажите QT_ROOT}/$kit}"
host="${QT_HOST_PATH:-${QT_ROOT:?Укажите QT_ROOT}/gcc_64}"
out="$(realpath -m "$out")"
build="${QT_ANDROID_BUILD_DIR:-$out/build}"
mkdir -p "$out"

# У APK и AAB для магазинов общие исходники и опции сборки.
# Отдельный каталог GitHub исключает попадание проверки обновлений в магазины.
build_android() {
    local channel="$1" kind="$2" name="$3"
    local dir="$build/$channel" source
    local -a options=()

    if [[ -n "${LIBVTERM_SOURCE:-}" ]]; then
        options+=("-DFETCHCONTENT_SOURCE_DIR_LIBVTERM=$LIBVTERM_SOURCE")
    fi

    "$android/bin/qt-cmake" -G Ninja -S "$root/client" -B "$dir" \
        -DQT_HOST_PATH="$host" -DANDROID_PLATFORM=android-30 -DANDROID_ABI="$abi" \
        -DANDROID_NDK="$ANDROID_NDK_ROOT" -DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON \
        -DCMAKE_BUILD_TYPE=Release -DGRIGDESK_KSYNTAX=OFF -DQT_ANDROID_SIGN_APK=OFF \
        -DGRIGDESK_ANDROID_RELEASE_MANIFEST="${GRIGDESK_ANDROID_RELEASE_MANIFEST:-}" \
        -DGRIGDESK_QT_DISTRIBUTION="$channel" "${options[@]}"
    cmake --build "$dir" --target "$kind" --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-3}"

    source="$dir/android-build/build/outputs"
    if [[ "$kind" == apk ]]; then
        source="$source/apk/release/android-build-release-unsigned.apk"
    else
        source="$source/bundle/release/android-build-release.aab"
    fi

    # Публикация получает только полностью собранный пакет. Не выдаём остатки
    # прежнего запуска и не перезаписываем уже переданный на подпись файл.
    test -s "$source"
    cp -- "$source" "$out/$name-unsigned.$kind"
    printf 'Собрано %s\n' "$out/$name-unsigned.$kind"
}

case "$target" in
    rustore|github|play|all) ;;
    *)
        echo "Выберите rustore, github, play или all" >&2
        exit 2
        ;;
esac
for channel in rustore play github; do
    if [[ "$target" != all && "$target" != "$channel" ]]; then
        continue
    fi
    if [[ -e "$out/$channel-unsigned.apk" || -e "$out/$channel-unsigned.aab" ]]; then
        echo "Пакет $channel уже есть. Укажите новую папку." >&2
        exit 1
    fi
    case "$channel" in
        rustore) build_android store apk rustore ;;
        play) build_android store aab play ;;
        github) build_android github apk github ;;
    esac
done

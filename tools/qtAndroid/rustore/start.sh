#!/usr/bin/env bash
# Этот файл запускают из подготовленного комплекта. Ни один режим не отправляет
# файлы в сеть. Постоянный ключ остаётся за пределами каталога с пакетом.
set -euo pipefail
umask 077

dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
local_sdk="${GRIGDESK_HOME:-$HOME/.grigdesk}/dev/android"
sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$local_sdk/sdk}}"
export ANDROID_HOME="$sdk" ANDROID_SDK_ROOT="$sdk"
if [[ -z "${JAVA_HOME:-}" && -x "$local_sdk/jdk-21/bin/keytool" ]]; then
    export JAVA_HOME="$local_sdk/jdk-21"
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
    export PATH="$JAVA_HOME/bin:$PATH"
fi

home="${QT_RELEASE_HOME:-$HOME/.local/share/grigdesk-android}"
key="${2:-$home/signing/grigdesk.p12}"
alias_name="${3:-grigdesk}"
command="${1:-help}"
args=()
case "$command" in
    init) args+=(--create-key) ;;
    sign|check) ;;
    *)
        echo 'bash start.sh check    — проверить комплект без подписи'
        echo 'bash start.sh init     — создать новый ключ и подписать первый APK'
        echo 'bash start.sh sign [путь-к-ключу [псевдоним]] — подписать существующим ключом'
        exit 2
        ;;
esac
if [[ $# -gt 3 || ( "$command" != sign && $# -gt 1 ) ]]; then
    echo "Путь к имеющемуся ключу передают только в режиме sign." >&2
    exit 2
fi
if [[ ! -x "$sdk/build-tools/36.0.0/apksigner" ]] || ! command -v keytool >/dev/null; then
    echo 'Укажите ANDROID_HOME с Build Tools 36.0.0 и JAVA_HOME с JDK 21.' >&2
    exit 1
fi

(cd -- "$dir" && sha256sum --strict --quiet --check SHA256SUMS)
version="$(<"$dir/VERSION")"
apk="$dir/unsigned/rustore-unsigned.apk"
release="$dir/tools/release.py"
if [[ "$command" == check ]]; then
    exec python3 -B "$release" check rustore "$apk" --version "$version"
fi

pin="$home/signing/certificate.sha256"
if [[ -e "$pin" || -L "$pin" ]]; then
    if [[ "$command" == init ]]; then
        echo 'Сертификат уже закреплён. Используйте sign с прежним ключом.' >&2
        exit 1
    fi
    fingerprint=""
    if [[ -f "$pin" ]]; then
        fingerprint="$(<"$pin")"
    fi
    if [[ ! "$fingerprint" =~ ^[0-9a-f]{64}$ ]]; then
        echo 'Повреждён отпечаток сертификата. Сверьте его с metadata.json предыдущего выпуска.' >&2
        exit 1
    fi
    args+=(--certificate "$fingerprint")
fi

out="$home/releases/$version-rustore"
printf 'Ключ %s\n' "$key"
python3 -B "$release" sign rustore "$apk" --version "$version" --out "$out" \
    --keystore "$key" --alias "$alias_name" "${args[@]}"

if [[ ! -e "$pin" ]]; then
    mkdir -p -- "$(dirname "$pin")"
    fingerprint="$(python3 -c 'import json, sys; print(json.load(sys.stdin)["certificateSha256"])' \
        < "$out/metadata.json")"
    (set -o noclobber; printf '%s\n' "$fingerprint" > "$pin")
fi
printf '\nДля загрузки в RuStore\n%s\nОтпечаток сертификата\n%s\n' \
    "$out/grigdesk-qt-$version-rustore.apk" "$(<"$pin")"

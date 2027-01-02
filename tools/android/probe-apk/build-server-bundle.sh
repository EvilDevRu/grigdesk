#!/usr/bin/env bash
# Пробный серверный bundle для 3a (JS bundle по Q2; SEA — отдельная проба 2).
# Собственные URL и таблицы модулей готовит тот же сборщик, что в поставке сервера.
# Production npm разворачивается рядом с bundle без install-скриптов хостовой ОС.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DESTINATION="${GRIGDESK_ANDROID_PROBE_DIR:-$HERE}"
mkdir -p "$DESTINATION"
STAGE="$(mktemp -d "$DESTINATION/.runtime.XXXXXXXX")"
trap 'rm -rf -- "$STAGE"' EXIT

node "$HERE/build-server-bundle.mts" "$STAGE/runtime"
npm --prefix "$STAGE/runtime" ci --omit=dev --ignore-scripts --no-audit --no-fund

# npm поставляет свои зависимости внутри архива. Проверяем байты до распаковки,
# чтобы версия npm на машине сборки и её пользовательские настройки не попали в APK.
npm_root="$STAGE/runtime/npm"
npm pack npm@11.19.1 --ignore-scripts --silent --pack-destination "$STAGE"
archive="$STAGE/npm-11.19.1.tgz"
expected='ztsxKxt/kkIaAs+2i0GU6I+DRmUdrNasxTZKJe9TCdSjKxlhah/4r/hl5ygMD6XAg1qZ9c2TNomR4qgOydp10g=='
if [[ "$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)" != "$expected" ]]; then
  echo 'Не совпадает SHA-512 архива npm' >&2
  exit 1
fi
mkdir "$npm_root"
tar -xzf "$archive" --strip-components=1 -C "$npm_root"
node "$npm_root/bin/npm-cli.js" --version

# Android AssetMerger считает foo и foo.gz одним именем. Архив сохраняет оба
# файла зависимостей без вмешательства в их репозиторий или runtime-граф.
(cd "$STAGE/runtime" && zip -q -r "$STAGE/runtime.zip" .)
mkdir -p "$DESTINATION/assets"
mv -f -- "$STAGE/runtime.zip" "$DESTINATION/assets/runtime.zip"
sha256sum "$DESTINATION/assets/runtime.zip"

if [[ -n ${GRIGDESK_ANDROID_USERLAND_BUILD:-} ]]; then
  for abi in arm64-v8a x86_64; do
    python="$GRIGDESK_ANDROID_USERLAND_BUILD/$abi/python3-install"
    archive="python-$abi.zip"

    test -f "$python/lib/python3.12/encodings/__init__.py"
    (cd "$python" && zip -q -r "$STAGE/$archive" lib/python3.12 -x '*/__pycache__/*')
    mv -f -- "$STAGE/$archive" "$DESTINATION/assets/$archive"
    sha256sum "$DESTINATION/assets/$archive"
  done
fi

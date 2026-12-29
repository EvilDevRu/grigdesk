#!/usr/bin/env bash
# Сборка не получает секретов. Этот шаг только открывает заранее подготовленное
# хранилище и повторно проверяет фактический пакет перед подписью.
set -euo pipefail
umask 077

channel="${1:?Укажите канал}"
suffix=apk
if [[ "$channel" == play ]]; then
    suffix=aab
fi
key="$(mktemp "${RUNNER_TEMP:?}/qt-android.XXXXXXXX")"
trap 'rm -f -- "$key"' EXIT
printf '%s' "${QT_KEYSTORE_BASE64:?Добавьте QT_KEYSTORE_BASE64 в окружение подписи}" \
    | base64 --decode > "$key"
unset QT_KEYSTORE_BASE64

python3 -B tools/qtAndroid/release.py sign "$channel" "$RUNNER_TEMP/packages/$channel-unsigned.$suffix" \
    --keystore "$key" --alias "${QT_KEY_ALIAS:-grigdesk}" --version "${VERSION:?}" \
    --certificate "${QT_CERT_SHA256:?Добавьте отпечаток сертификата}" --out "$RUNNER_TEMP/signed"

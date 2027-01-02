#!/usr/bin/env bash
# Запускается только явной командой tools/mobile probe-codex или probe-dsh.
# APK не имеет Activity, разрешений и кода Java. ELF извлекает установщик Android.
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
name="$1"
if [[ ! -d "$2" ]]; then
  echo 'Сначала соберите tools/mobile probe.' >&2
  exit 1
fi
output="$(cd "$2" && pwd)"
tools="$3"
abi="$4"
platform="$ANDROID_HOME/platforms/android-$5/android.jar"
host="$output/grigdesk-mobile-probe.apk"
owner=local.grigdesk.mobile.probe
key="$ANDROID_USER_HOME/debug.keystore"

if [[ $abi != arm64-v8a || ! -f "$host" || ! -f "$key" ]]; then
  echo 'Сначала соберите tools/mobile probe для arm64-v8a с тем же отладочным ключом.' >&2
  exit 1
fi

stage="$(mktemp -d "$output/.provider.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
lib="$stage/lib/$abi"
assets="$stage/assets"
mkdir -p "$lib" "$assets"

# Берём готовый статический CLI из официального платформенного архива.
# Ни установочные скрипты, ни загрузчик npm на устройстве для него не нужны.
prepare_codex() {
  local archive expected source document
  label=Codex
  version=0.180.0
  code=180000
  archive="${GRIGDESK_ANDROID_CODEX_TGZ:-$stage/openai-codex-$version-linux-arm64.tgz}"
  if [[ -z ${GRIGDESK_ANDROID_CODEX_TGZ:-} ]]; then
    npm pack "@openai/codex@$version-linux-arm64" --ignore-scripts --silent --pack-destination "$stage"
  fi
  expected='8biBqj5XLrjfB1PKB5/WlZjKUGhQ8koRBVi5CIRwg97ZXlcd039vizJ3gOfr/3z/0sUaI+9Rx8GVEtS+fsQ5sA=='
  if [[ "$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)" != "$expected" ]]; then
    echo 'Не совпадает SHA-512 архива Codex.' >&2
    exit 1
  fi
  tar -xOzf "$archive" package/vendor/aarch64-unknown-linux-musl/bin/codex > "$lib/libcodex.so"
  source="https://raw.githubusercontent.com/openai/codex/rust-v$version"
  for document in LICENSE NOTICE; do
    if [[ -n ${GRIGDESK_ANDROID_CODEX_DOCS:-} ]]; then
      cp "$GRIGDESK_ANDROID_CODEX_DOCS/$document" "$assets/$document"
    else
      curl -fsSL --retry 3 "$source/$document" -o "$assets/$document"
    fi
  done
  (cd "$assets" && sha256sum --check <<'CHECKSUMS'
d17f227e4df5da1600391338865ce0f3055211760a36688f816941d58232d8dc  LICENSE
9d71575ecfd9a843fc1677b0efb08053c6ba9fd686a0de1a6f5382fd3c220915  NOTICE
CHECKSUMS
  )
}

# Сверяем уже скопированные байты по фиксированному перечню файлов.
# В частности, worker нельзя заменить похожим libnode.so из серверного APK.
prepare_dsh() {
  local kit metadata
  label=DSH
  kit="${GRIGDESK_ANDROID_DEEPSEEK_SUPPLY:?Укажите папку комплекта DSH для Android ARM64}"
  metadata=libdeepseek.so.runtime-info.json
  cp "$kit"/{libdeepseek.so,libnode.so,libc++_shared.so} "$lib/"
  cp "$kit/NDK-NOTICE.txt" "$kit/$metadata" "$assets/"
  cp "${GRIGDESK_ANDROID_DSH_LICENSE:-$kit/LICENSE}" "$assets/LICENSE"
  {
    (cd "$lib" && sha256sum libdeepseek.so libnode.so libc++_shared.so)
    (cd "$assets" && sha256sum NDK-NOTICE.txt "$metadata")
  } > "$stage/SHA256SUMS"
  if ! cmp -s "$stage/SHA256SUMS" "$kit/SHA256SUMS"; then
    echo 'Неверная контрольная сумма или неполный комплект DSH.' >&2
    exit 1
  fi

  version="$(cd "$root" && node --input-type=module - "$assets/$metadata" "$lib/libnode.so" <<'NODE'
import fs from 'node:fs';
import { sha256File } from './shared/node/hash.ts';
import { assertDeepSeekHostCompatibility, decodeDeepSeekRuntimeInfo } from './shared/chat/deepSeekBinary.ts';
import host from './server/deepseek-host-contract.json' with { type: 'json' };

const info = decodeDeepSeekRuntimeInfo(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));

assertDeepSeekHostCompatibility(info, host);

if (info.platform !== 'android' || info.arch !== 'arm64'
  || info.workerNode.sha256 !== await sha256File(process.argv[3])
  || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(info.binaryVersion)) {
  throw new Error('Проверьте платформу, версию и worker комплекта DSH');
}

console.log(info.binaryVersion);
NODE
  )"
  local major minor patch
  IFS=. read -r major minor patch <<< "$version"
  code=$((10#$major * 1000000 + 10#$minor * 1000 + 10#$patch))
}

# До публикации сверяем ABI и подпись с уже собранным сервером.
# Старый APK остаётся на месте, если текущая сборка оказалась несовместима.
certificate() {
  "$tools/apksigner" verify --print-certs "$1" |
    sed -n 's/^Signer #1 certificate SHA-256 digest: \([0-9a-f]\{64\}\)$/\1/p'
}

main_certificate="$(certificate "$host")"
"$tools/aapt2" dump badging "$host" > "$stage/host.txt"
grep -Fq "package: name='$owner'" "$stage/host.txt"
grep -Fxq "native-code: '$abi'" "$stage/host.txt"
case "$name" in
  codex) prepare_codex ;;
  dsh) prepare_dsh ;;
  *) exit 2 ;;
esac

cd "$stage"
cat > AndroidManifest.xml <<MANIFEST
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="$owner.$name"
    android:versionCode="$code" android:versionName="$version">
    <uses-sdk android:minSdkVersion="$6" android:targetSdkVersion="$7"/>
    <application android:hasCode="false" android:allowBackup="false" android:extractNativeLibs="true"
        android:label="GrigDesk · $label"/>
</manifest>
MANIFEST
"$tools/aapt2" link -I "$platform" --manifest AndroidManifest.xml -o raw.apk
zip -1q -r raw.apk lib assets
"$tools/zipalign" -P 16 4 raw.apk aligned.apk
"$tools/apksigner" sign --ks "$key" --ks-key-alias androiddebugkey \
  --ks-pass pass:android --key-pass pass:android --out signed.apk aligned.apk
"$tools/zipalign" -c -P 16 4 signed.apk
signature="$(certificate signed.apk)"
if [[ -z $main_certificate || "$signature" != "$main_certificate" ]]; then
  echo 'Подпись исполнителя отличается от подписи локального сервера.' >&2
  exit 1
fi
"$tools/aapt2" dump badging signed.apk > info.txt
grep -Fq "package: name='$owner.$name' versionCode='$code' versionName='$version'" info.txt
grep -Fxq "native-code: '$abi'" info.txt
target="$output/GrigDesk-$label-$version-arm64.apk"
descriptor="$output/GrigDesk-$label-arm64.json"
size="$(wc -c < signed.apk)"
digest="$(sha256sum signed.apk | cut -d' ' -f1)"
# Индекс с постоянным именем публикуется после версионного APK. Каталог
# задаёт только версию и контрольную сумму, произвольных URL в нём нет.
printf '{"format":1,"module":"%s","abi":"arm64-v8a","version":"%s","size":%s,"sha256":"%s"}\n' \
  "$name" "$version" "$size" "$digest" > provider.json
mv -f -- signed.apk "$target"
mv -f -- provider.json "$descriptor"
sha256sum "$target"

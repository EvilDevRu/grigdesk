#!/usr/bin/env bash
# Собираем переносимый каталог для первой загрузки вручную. В комплект
# попадают только проверенный APK, инструкции, материалы карточки и скрипты.
set -euo pipefail
tools="$(cd -- "$(dirname -- "$0")" && pwd -P)"
repo="$(cd -- "$tools/../.." && pwd -P)"
apk="${1:?Укажите неподписанный APK из канала rustore}"
dir="${2:?Укажите новый каталог комплекта}"
shots="${3:-}"

metadata="$(python3 -B "$tools/release.py" check rustore "$apk")"
version="$(python3 -c 'import json, sys; print(json.load(sys.stdin)["version"])' <<< "$metadata")"
mkdir -- "$dir"
mkdir -- "$dir/tools" "$dir/unsigned" "$dir/card"
cp -- "$apk" "$dir/unsigned/rustore-unsigned.apk"
cp -- "$tools/release.py" "$tools/verify.py" "$dir/tools/"
cp -- "$tools/rustore/start.sh" "$tools/rustore/README.md" "$repo/LICENSE" "$dir/"
cp -- "$tools/rustore/listing.md" "$dir/card/"
printf '%s\n' "$version" > "$dir/VERSION"
printf '%s\n' "$metadata" > "$dir/unsigned/metadata.json"

# Тот же векторный мастер, что в client/brand/generate.py. Магазину нужен
# весь фон без скругления внешних углов и без маски рабочего стола.
temp="$(mktemp -d)"
trap 'rm -f -- "$temp/icon.svg"; rmdir -- "$temp"' EXIT
sed 's/ clip-path="url(#tile)"//' "$repo/client/brand/icon.svg" > "$temp/icon.svg"
gdk-pixbuf-thumbnailer -s 512 "$temp/icon.svg" "$dir/card/icon.png"

if [[ -n "$shots" ]]; then
    mkdir -- "$dir/card/screens"
    index=1
    for screen in chat tasks task pipeline decision demo; do
        cp -- "$shots/mobile-$screen.png" "$dir/card/screens/0$index-$screen.png"
        index=$((index + 1))
    done
fi
(cd -- "$dir" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
bash "$dir/start.sh" check

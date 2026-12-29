#!/usr/bin/env bash
# Входом служат исходники снимка и проверенные инструменты AppImage.
# Сборка и развёртывание Qt не затрагивают запущенное окно из bin/qt-client.
set -euo pipefail

tools=${1:?Нужна папка инструментов AppImage}
work=${2:?Нужна рабочая папка сборки}
output=${3:?Нужен путь AppImage}
[[ $# == 3 && $tools == /* && $work == /* && $output == /* && ! -e $output ]]
cmake=${GRIGDESK_QT_CMAKE:-cmake}
if ! command -v "$cmake" >/dev/null; then
  echo "Для сборки окна установите CMake и Qt или укажите GRIGDESK_QT_CMAKE." >&2
  exit 1
fi
app="$work/AppDir"
build="$work/qt-build"
mkdir "$app"

"$cmake" -G Ninja -S client -B "$build" -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_TESTING=OFF -DGRIGDESK_KSYNTAX=OFF -DCMAKE_INSTALL_LIBDIR=lib \
  "-DGRIGDESK_RELEASE_VERSION=${GRIGDESK_RELEASE_VERSION:?}" \
  "-DGRIGDESK_RELEASE_ID=${GRIGDESK_RELEASE_ID:?}"
"$cmake" --build "$build" --target grigdesk-qt --parallel 3
"$cmake" --install "$build" --prefix "$app"

# Путь grigdesk в корне нужен проверке владельца процесса при обновлении.
# Зависимости и плагины остаются в тех же каталогах, что у отдельного клиента.
mv "$app/bin/grigdesk-qt" "$app/grigdesk"
printf '[Paths]\nPrefix=.\n' > "$app/qt.conf"
ln -s grigdesk "$app/AppRun"
cp client/brand/icon.png "$app/grigdesk.png"
ln -s grigdesk.png "$app/.DirIcon"
cat > "$app/grigdesk.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=GrigDesk
Exec=grigdesk
Icon=grigdesk
Categories=Development;
DESKTOP
"$tools/linux-x64/desktop-file-validate" "$app/grigdesk.desktop"
if [[ $GRIGDESK_RELEASE_ID == release/* && ! -s $app/plugins/multimedia/libffmpegmediaplugin.so ]]; then
  echo "Для стабильного выпуска нужен Qt Multimedia с FFmpeg." >&2
  exit 1
fi
for file in lib/libgrigdesk_core.so lib/libQt6Quick.so.6 qml/QtQuick/Controls/qmldir \
  plugins/platforms/libqoffscreen.so plugins/platforms/libqxcb.so plugins/platforms/libqwayland.so; do
  if [[ ! -s "$app/$file" ]]; then
    echo "В развёрнутом комплекте Qt отсутствует $file" >&2
    exit 1
  fi
done

# Проба до сжатия ловит отсутствующие библиотеки и QML без FUSE и без запуска сервера.
# После установки проверяется уже сам AppImage из подписанного архива.
"$app/AppRun" --grigdesk-release-probe
chmod -R a+rX,go-w "$app"
"$tools/linux-x64/mksquashfs" "$app" "$work/desktop.squashfs" \
  -noappend -all-root -no-xattrs -processors 2 -comp gzip
cat "$tools/runtime-x64" "$work/desktop.squashfs" > "$output"
chmod 755 "$output"

#!/usr/bin/env bash
# Зависимости устанавливаются только на одноразовый runner, до передачи ключа выпуска.
# Локальная сборка получает готовый Qt из GRIGDESK_QT_PREFIX или системного CMake.
set -euo pipefail

[[ $# -ge 1 && $# -le 2 && $1 == --disposable-environment ]]
[[ $# == 1 || $2 == --runtime-only ]]
[[ ${RUNNER_TEMP:-} == /* && -n ${GITHUB_ENV:-} ]]
case "$(uname -m)" in
  x86_64) host=linux; arch=linux_gcc_64 ;;
  aarch64 | arm64) host=linux_arm64; arch=linux_gcc_arm64 ;;
  *) echo "Неподдерживаемая архитектура Linux: $(uname -m)" >&2; exit 1 ;;
esac

runtime=$(node --input-type=module -e '
  import { qtRuntimePackages } from "./tools/linuxOfflinePackage.mts";
  console.log(qtRuntimePackages.join(" "));
')
read -r -a packages <<< "$runtime"
[[ ${#packages[@]} -gt 0 ]]
sudo apt-get update
if [[ ${2:-} == --runtime-only ]]; then
  sudo apt-get install -y --no-install-recommends "${packages[@]}"
  exit 0
fi
# Тесты геометрии используют шрифт Typography.qml. Без PipeWire Qt Multimedia
# выводит предупреждение до строки --version даже при запуске с offscreen.
sudo apt-get install -y --no-install-recommends "${packages[@]}" \
  build-essential cmake ninja-build python3-venv squashfs-tools desktop-file-utils \
  libgl-dev libegl-dev libxkbcommon-dev fonts-noto-core libpipewire-0.3-0t64

base=$(mktemp -d "$RUNNER_TEMP/grigdesk-qt-XXXXXXXX")
python3 -m venv "$base/aqt"
"$base/aqt/bin/pip" install --no-cache-dir --disable-pip-version-check 'aqtinstall==3.3.0'
(
  cd "$base"
  "$base/aqt/bin/aqt" install-qt "$host" desktop 6.10.2 "$arch" -O "$base/Qt" --modules qtmultimedia
)
prefixes=("$base"/Qt/6.10.2/*)
prefix=${prefixes[0]}
[[ ${#prefixes[@]} == 1 && -x "$prefix/bin/qt-cmake" ]]
[[ -f "$prefix/lib/cmake/Qt6Multimedia/Qt6MultimediaConfig.cmake" ]]
bash tools/ci/prepare-appimage-runtime.sh "$base/appimage-tools"
printf '%s\n' "GRIGDESK_APPIMAGE_TOOLS_PATH=$base/appimage-tools" "GRIGDESK_QT_PREFIX=$prefix" >> "$GITHUB_ENV"

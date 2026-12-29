#!/usr/bin/env bash
# Одинаковый SDK в двух заданиях GitHub Actions для Linux x64.
# В локальной сборке используется заранее установленный SDK.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && $(uname -m) == x86_64 ]]

sudo apt-get install -y --no-install-recommends \
  cmake ninja-build python3-venv libgl-dev libglx-dev libopengl-dev \
  libxcb-cursor0 libxkbcommon-x11-0 libpulse0
python3 -m venv "$RUNNER_TEMP/aqt"
"$RUNNER_TEMP/aqt/bin/python" -m pip install --disable-pip-version-check 'aqtinstall==3.3.0'
"$RUNNER_TEMP/aqt/bin/aqt" install-qt linux desktop 6.10.2 linux_gcc_64 \
  -O "$RUNNER_TEMP/qt" --timeout 45 --modules qtmultimedia \
  --archives icu qtbase qtdeclarative qtsvg qttools qtmultimedia
echo "CMAKE_PREFIX_PATH=$RUNNER_TEMP/qt/6.10.2/gcc_64" >> "$GITHUB_ENV"

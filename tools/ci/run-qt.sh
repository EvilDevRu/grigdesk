#!/usr/bin/env bash
# Для проверки до передачи ключа собираем чистый клиент из того же снимка, что и сервер.
# Поставочный AppImage получает идентификатор выпуска только при сборке комплекта.
set -euo pipefail

case ${1:-} in
  test) tests=ON ;;
  build) tests=OFF ;;
  *) echo "Укажите test или build" >&2; exit 2 ;;
esac
[[ $# == 1 ]]

cd "$(dirname "$0")/../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/grigdesk-qt.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cmake=${GRIGDESK_QT_CMAKE:-cmake}
options=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DGRIGDESK_KSYNTAX=OFF "-DBUILD_TESTING=$tests")
if [[ -n ${GRIGDESK_QT_PREFIX:-} ]]; then
  options+=("-DCMAKE_PREFIX_PATH=$GRIGDESK_QT_PREFIX")
fi
if [[ -n ${GRIGDESK_LIBVTERM_SOURCE:-} ]]; then
  options+=("-DFETCHCONTENT_SOURCE_DIR_LIBVTERM=$GRIGDESK_LIBVTERM_SOURCE")
fi

export GOWORK=off GOTOOLCHAIN=local
"$cmake" -S client -B "$work" "${options[@]}"
if [[ $tests == OFF ]]; then
  "$cmake" --build "$work" --target grigdesk-qt --parallel 3
  exit 0
fi

go test -count=1 -p=2 ./client/core/...
"$cmake" --build "$work" --parallel 3
ctest --test-dir "$work" --no-tests=error --output-on-failure

# Без явных путей тесты на HTTP-фикстурах пропускаются. Эти программы лежат в той же
# временной сборке, которую только что проверил CTest, и не используют рабочий профиль.
NODE_TEST_MAX_RSS_MB=4096 \
GRIGDESK_QT_TEST_ROUTES="$work/qt_routes_test" \
GRIGDESK_QT_TEST_CHAT="$work/qt_chat_test" \
GRIGDESK_QT_TEST_TELEGRAM="$work/qt_smoke" \
GRIGDESK_QT_TEST_SANDBOX_BINARY="$work/qt_smoke" \
GRIGDESK_QT_PROJECTS_BINARY="$work/qt_projects_test" \
GRIGDESK_QT_TEST_BINARY="$work/qt_editor_test" \
GRIGDESK_QT_DOCKER_BINARY="$work/qt_docker_test" \
GRIGDESK_QT_SHOWCASE_TEST_BINARY="$work/qt_showcase_test" \
bash tests/run-node-tests-safe.sh --test --test-concurrency=2 \
  tests/qt/*.test.mjs tests/server/showcase-qt.test.mts

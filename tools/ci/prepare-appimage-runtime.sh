#!/usr/bin/env bash
# Загружаем только исполняемый заголовок AppImage. Дерево приложения устанавливает CMake,
# образ файловой системы создаёт системный mksquashfs на нативном раннере.
set -euo pipefail

tools=${1:?Укажите абсолютный путь к каталогу runtime AppImage}
[[ $# == 1 && $tools == /* && $(uname -s) == Linux ]]
command -v mksquashfs >/dev/null
case "$(uname -m)" in
  x86_64)
    name=runtime-x86_64
    digest=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
    ;;
  aarch64 | arm64)
    name=runtime-aarch64
    digest=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444
    ;;
  *) echo "Неподдерживаемая архитектура Linux: $(uname -m)" >&2; exit 1 ;;
esac

mkdir -p -- "$tools"
target="$tools/$name"
if [[ ! -e $target ]]; then
  staged=$(mktemp "$tools/.$name-XXXXXXXX")
  trap 'rm -f -- "$staged"' EXIT
  curl -q -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 180 \
    "https://github.com/AppImage/type2-runtime/releases/download/20251108/$name" -o "$staged"
  printf '%s  %s\n' "$digest" "$staged" | sha256sum --check --strict
  mv -T -- "$staged" "$target"
fi

[[ -f $target && ! -L $target ]]
printf '%s  %s\n' "$digest" "$target" | sha256sum --check --strict

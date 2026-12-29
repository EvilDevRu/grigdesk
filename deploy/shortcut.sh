#!/usr/bin/env bash
# Оба ярлыка открывают клиент Qt через ctl из этой же копии.
# Скрипт обслуживает установщик и раздел настроек сервера.
set -euo pipefail

GRIGDESK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAME="grigdesk.desktop"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
LAUNCHER="$GRIGDESK_DIR/deploy/shortcut.sh"
ICON="$GRIGDESK_DIR/bin/grigdesk.png"

# Каталог рабочего стола: xdg-user-dir, иначе его же конфиг, иначе классический Desktop.
# Пустой ответ и «сам $HOME» (так xdg-user-dir отвечает без настроенного каталога) —
# не рабочий стол.
desktop_dir() {
  local dir=""
  if command -v xdg-user-dir >/dev/null 2>&1; then
    dir="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  elif [ -f "$CONFIG_DIR/user-dirs.dirs" ]; then
    dir="$(sed -n 's/^XDG_DESKTOP_DIR="\(.*\)"$/\1/p' "$CONFIG_DIR/user-dirs.dirs" | tail -n 1)"
    dir="${dir/\$HOME/$HOME}"
  fi
  [ -n "$dir" ] || dir="$HOME/Desktop"
  [ "$dir" != "$HOME" ] || return 1
  [ -d "$dir" ] || return 1
  printf '%s\n' "$dir"
}

# Аргумент Exec по правилам Desktop Entry: кавычки, а внутри них \ " $ ` экранированы —
# сначала как строка (\ → \\), затем как аргумент (ещё одним \).
desktop_quote() {
  local s=$1
  s=${s//\\/\\\\\\\\}
  s=${s//\"/\\\\\"}
  s=${s//\$/\\\\\$}
  s=${s//\`/\\\\\`}
  printf '"%s"' "$s"
}

# Файл ярлыка целиком переписывается одной записью: меню и рабочий стол всегда одинаковы.
# Exec вычисляется вызывающим один раз на установку.
write_entry() {
  local file=$1
  local exec_line=$2
  cat > "$file" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=GrigDesk
StartupWMClass=GrigDesk Qt
Comment=Открыть GrigDesk Qt
Comment[en]=Open GrigDesk Qt
Exec=$exec_line
Icon=$ICON
Terminal=false
Categories=Development;
Keywords=grigdesk;
StartupNotify=false
EOF
  chmod 755 "$file"
}

status() {
  local dir
  dir="$(desktop_dir 2>/dev/null || true)"
  printf 'desktop_dir\t%s\n' "$dir"
  printf 'desktop\t%s\n' "$([ -n "$dir" ] && [ -f "$dir/$NAME" ] && echo 1 || echo 0)"
  printf 'menu\t%s\n' "$([ -f "$APPS_DIR/$NAME" ] && echo 1 || echo 0)"
}

install_shortcut() {
  local dir
  local exec_line
  if ! dir="$(desktop_dir)"; then
    echo "каталог рабочего стола не найден — ярлык некуда класть" >&2
    return 1
  fi
  [ -x "$LAUNCHER" ] || chmod 755 "$LAUNCHER"
  exec_line="$(desktop_quote "$LAUNCHER") open"

  mkdir -p "$APPS_DIR"
  write_entry "$APPS_DIR/$NAME" "$exec_line"
  write_entry "$dir/$NAME" "$exec_line"
  # GNOME пускает ярлык с рабочего стола двойным щелчком только помеченным доверенным;
  # без gio (другая среда) остаётся исполняемый бит.
  if command -v gio >/dev/null 2>&1; then
    gio set "$dir/$NAME" metadata::trusted true >/dev/null 2>&1 || true
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
  fi
  echo "ярлык GrigDesk: $dir/$NAME и меню приложений"
}

remove_shortcut() {
  local dir
  dir="$(desktop_dir 2>/dev/null || true)"
  rm -f "$APPS_DIR/$NAME"
  [ -n "$dir" ] && rm -f "$dir/$NAME"
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
  fi
  echo "ярлык GrigDesk убран"
}

# Уведомление остаётся best-effort, если графическая сессия его не поддерживает.
# Причина также печатается, чтобы shell-запуск ярлыка можно было проверить.
notify() {
  if command -v notify-send >/dev/null 2>&1; then
    notify-send --app-name=GrigDesk "GrigDesk" "$1" >/dev/null 2>&1 || true
  fi

  echo "$1"
}

# Команда запуска зависит от расположения ярлыка в исходниках или готовом комплекте.
# Терминала у ярлыка нет, поэтому отказ показывается уведомлением с причиной из stderr.
open_grigdesk() {
  local problem
  local executable="$GRIGDESK_DIR/bin/utilities/ctl"

  if [[ -f "$GRIGDESK_DIR/release.json" ]]; then
    executable="$GRIGDESK_DIR/bin/grigdesk-ctl"
  fi
  if ! problem="$("$executable" open 2>&1 >/dev/null)"; then
    notify "${problem:-GrigDesk не запустился.}"
    return 1
  fi
}

case "${1:-}" in
  install) install_shortcut ;;
  remove) remove_shortcut ;;
  status) status ;;
  open) open_grigdesk ;;
  *)
    echo "использование: deploy/shortcut.sh install|remove|status|open" >&2
    exit 2
    ;;
esac

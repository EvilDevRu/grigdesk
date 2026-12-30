#!/bin/sh
set -efu
umask 077
trap 'exit 130' INT
trap 'exit 143' TERM HUP

release_version=@@VERSION@@
release_channel=@@CHANNEL@@
release_origin=@@ORIGIN@@
release_platform=@@PLATFORM@@
release_delivery=@@DELIVERY@@
index_hash=@@INDEX_SHA256@@
index_size=@@INDEX_SIZE@@
helper_hash=@@HELPER_SHA256@@
helper_size=@@HELPER_SIZE@@
compressed_hash=@@COMPRESSED_SHA256@@
compressed_size=@@COMPRESSED_SIZE@@
local_bytes=@@LOCAL_BYTES@@
remote_bytes=@@REMOTE_BYTES@@
server_bytes=@@SERVER_BYTES@@

language=en
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
  ru*) language=ru ;;
esac

# Ключи фиксированы кодом каталогов, значения — только строки вывода.
# Пользовательский путь никогда не попадает в имя ключа, eval или source.
message() {
  case "$language:$1" in
@@MESSAGES@@
    *) printf '%s' "$1" ;;
  esac
}

# Ошибка завершается до эффектов и печатается выбранным языком.
# Один код аргументов сохраняется для интерактивного и автоматического запуска.
die() {
  message "$1" >&2
  printf '\n' >&2
  exit 2
}

mode=
root=${HOME:?}/.local/lib/grigdesk
data_home=${GRIGDESK_HOME:-$HOME/.grigdesk}
user_data=${XDG_CONFIG_HOME:-$HOME/.config}/GrigDesk
bin_dir=$HOME/.local/bin
applications_dir=${XDG_DATA_HOME:-$HOME/.local/share}/applications
unit_dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
source_dir=
yes=0
launch=0
migrate=0
expected_current_sha=
action=
receipt_sha=
ready_sha=
discard_ready=0
confirmation=
explicit_data=0
explicit_user=0
removing=0

if [ "${1:-}" = install ]; then
  [ "$#" -gt 1 ] || die invalid
  mode=${2:?}
  shift 2
fi

while [ "$#" -gt 0 ]; do
  option=$1
  shift

  case "$option" in
    --yes) yes=1 ;;
    --discard-ready) [ "$discard_ready" = 0 ] || die invalid; discard_ready=1 ;;
    --migrate-to-go) [ "$migrate" = 0 ] || die invalid; migrate=1 ;;
    --launch) launch=1 ;;
    --help|-h)
      message help
      printf '\n'
      exit 0
      ;;
    --mode|--root|--data-home|--user-data|--bin-dir|--applications-dir|--unit-dir|--source-dir|\
    --expected-current-sha|--action|--confirm-purge|--lang)
      [ "$#" -gt 0 ] && [ -n "$1" ] || die invalid
      value=$1
      shift
      case "$option" in
        --mode)
          [ -z "$mode" ] || die invalid
          mode=$value
          ;;
        --root) root=$value ;;
        --data-home) data_home=$value; explicit_data=1 ;;
        --user-data) user_data=$value; explicit_user=1 ;;
        --action) [ -z "$action" ] || die invalid; action=$value ;;
        --confirm-purge) [ -z "$confirmation" ] || die invalid; confirmation=$value ;;
        --bin-dir) bin_dir=$value ;;
        --applications-dir) applications_dir=$value ;;
        --unit-dir) unit_dir=$value ;;
        --source-dir) source_dir=$value ;;
        --expected-current-sha) [ -z "$expected_current_sha" ] || die invalid; expected_current_sha=$value ;;
        --lang)
          case "$value" in ru|en) language=$value ;; *) die invalid ;; esac
          ;;
      esac
      ;;
    *) die invalid ;;
  esac
done

case "$action" in
  '') ;;
  update|repair|change|uninstall|purge) [ "$migrate" = 0 ] || die invalid ;;
  *) die invalid ;;
esac
if [ -n "$confirmation" ]; then
  [ "$yes" = 1 ] && [ "$action" = purge ] && [ "$confirmation" = DELETE ] || die invalid
fi
if [ "$discard_ready" = 1 ]; then
  [ "$yes" = 1 ] && [ "$action" = uninstall ] || die invalid
fi
if [ "$yes" = 1 ] && [ "$action" = purge ]; then
  [ "$confirmation" = DELETE ] && [ "$explicit_data" = 1 ] && [ "$explicit_user" = 1 ] || die purgeRequired
fi

case "$expected_current_sha" in
  '') [ "$yes" = 0 ] || [ "$migrate" = 0 ] || die invalid ;;
  *[!a-f0-9]*) die invalid ;;
  *) [ "$migrate" = 1 ] && [ "${#expected_current_sha}" = 64 ] || die invalid ;;
esac

case "${mode:-}" in
  local|remote) ;;
  server)
    [ "$launch" = 0 ] || die invalid
    ;;
  '') ;;
  *) die invalid ;;
esac

for required in uname gzip mktemp wc head cp df awk dirname env chmod rm getconf sha256sum realpath sed; do
  if ! command -v "$required" >/dev/null 2>&1; then
    message missingTools >&2
    printf ': %s\n' "$required" >&2
    exit 2
  fi
done
# Архитектуру и минимальную glibc фиксирует сборщик сервера.
# Путь к файлам ARM64 совпадает с путём в подписанном индексе.
release_path=releases
case "$release_platform:$(uname -s):$(uname -m)" in
  linux-x64:Linux:x86_64) ;;
  linux-arm64:Linux:aarch64|linux-arm64:Linux:arm64) release_path=releases/linux-arm64 ;;
  *) die platform ;;
esac
required_glibc=@@GLIBC@@
glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null) || die platform
case "$glibc" in 'glibc '*) glibc=${glibc#glibc } ;; *) die platform ;; esac
glibc_major=${glibc%%.*}
glibc_minor=${glibc#*.}
case "$glibc_major$glibc_minor" in ''|*[!0-9.]*) die platform ;; esac
case "$glibc_minor" in *.*) die platform ;; esac
if [ "$glibc_major" -lt "${required_glibc%%.*}" ] ||
  { [ "$glibc_major" -eq "${required_glibc%%.*}" ] && [ "$glibc_minor" -lt "${required_glibc#*.}" ]; }; then
  die platform
fi

# Ограничения путей одинаковы с helper: пробелы разрешены, служебные символы
# unit/desktop и управляющие символы отвергаются до загрузки и любой записи.
validate_path() {
  case "$1" in /*) ;; *) die invalid ;; esac
  case "$1" in *'"'*|*"'"*|*'\'*|*'`'*|*'$'*|*'%'*) die invalid ;; esac
  if printf '%s' "$1" | LC_ALL=C awk '/[[:cntrl:]]/ { bad=1 } END { exit !bad }'; then
    die invalid
  fi
}

for selected_path in "$root" "$data_home" "$user_data" "$bin_dir" "$applications_dir" "$unit_dir"; do
  validate_path "$selected_path"
done

root=$(realpath -ms -- "$root")
data_home=$(realpath -ms -- "$data_home")
user_data=$(realpath -ms -- "$user_data")
[ "$root" != / ] || die invalid
case "$data_home/" in "$root/"*) die invalid ;; esac
case "$user_data/" in "$root/"*) die invalid ;; esac

if [ -n "$source_dir" ]; then
  case "$source_dir" in /*) ;; *) die invalid ;; esac
  [ -d "$source_dir" ] || die invalid
fi

# Одинаковый выбор компонентов при первой установке и смене режима.
# Терминал открывается только в интерактивном режиме.
choose_mode() {
  message modePrompt >&3
  printf ' ' >&3
  IFS= read -r answer <&3 || die invalid
  case "$answer" in
    ''|1) mode=local ;;
    2) mode=remote ;;
    3) mode=server ;;
    *) die invalid ;;
  esac
}

# Частичную публикацию и прежний формат продолжает исходная ветка установщика.
# Наличие файла здесь выбирает лишь диалог, право на действие проверяет helper.
has_installation() {
  [ "$migrate" = 0 ] && [ ! -e "$root.installing.json" ] &&
    [ -f "$root/installation.json" ] && [ ! -L "$root/installation.json" ]
}

if [ "$yes" = 0 ]; then
  if ! ( : </dev/tty ) 2>/dev/null; then
    die needTTY
  fi
  exec 3<>/dev/tty
fi

if [ "$yes" = 0 ] && [ -z "$action" ] && ! has_installation; then
  [ -n "$mode" ] || choose_mode
  message rootPrompt >&3
  printf ' [%s]: ' "$root" >&3
  IFS= read -r answer <&3 || die invalid
  [ -z "$answer" ] || root=$answer
  validate_path "$root"
  root=$(realpath -ms -- "$root")
  if has_installation; then
    mode=
  else
    message dataPrompt >&3
    printf ' [%s]: ' "$data_home" >&3
    IFS= read -r answer <&3 || die invalid
    [ -z "$answer" ] || data_home=$answer
    validate_path "$data_home"
    data_home=$(realpath -ms -- "$data_home")
    case "$data_home/" in "$root/"*) die invalid ;; esac
  fi
fi

if [ -n "$action" ] || { [ "$yes" = 0 ] && has_installation; }; then
  # При обслуживании каталог ярлыков берётся из сохранённой регистрации.
  # Не запускаем программу из другого --bin-dir, переданного этому скрипту.
  [ "$launch" = 0 ] || die invalid
  has_installation || die notInstalled
  [ -d "$root" ] && [ "$(realpath -e -- "$root")" = "$root" ] || die invalid
  receipt=$root/installation.json
  [ "$(wc -c < "$receipt")" -le 1048576 ] || die invalid
  receipt_sha=$(sha256sum "$receipt")
  receipt_sha=${receipt_sha%% *}
  # Квитанция записывается в одну строку. Показываем только простые поля.
  # Go заново разбирает оригинал, сверяет его хеш, оба пути, режим и владельца.
  installed=$(sed -n 's/.*"mode":"\([a-z]*\)".*/\1/p' "$receipt")
  saved_data=$(sed -n 's/.*"dataHome":"\([^"]*\)".*/\1/p' "$receipt")
  saved_user=$(sed -n 's/.*"userData":"\([^"]*\)".*/\1/p' "$receipt")
  case "$installed" in local|remote|server) ;; *) die invalid ;; esac
  validate_path "$saved_data"
  validate_path "$saved_user"
  [ "$explicit_data" = 0 ] || [ "$data_home" = "$saved_data" ] || die invalid
  [ "$explicit_user" = 0 ] || [ "$user_data" = "$saved_user" ] || die invalid
  data_home=$saved_data
  user_data=$saved_user
  if [ -z "$action" ]; then
    message manage >&3
    printf ' · %s\n' "$root" >&3
    message installedMode >&3
    printf ': ' >&3
    message "$installed" >&3
    printf '\n' >&3
    for item in '1 update' '2 repair' '3 change' '4 uninstall' '5 purge' '0 cancel'; do
      printf '  %s. ' "${item%% *}" >&3
      message "${item#* }" >&3
      printf '\n' >&3
    done
    message actionPrompt >&3
    printf ' ' >&3
    IFS= read -r answer <&3 || die invalid
    case "$answer" in
      1) action=update ;;
      2) action=repair ;;
      3) action=change ;;
      4) action=uninstall ;;
      5) action=purge ;;
      ''|0) message cancelled; printf '\n'; exit 0 ;;
      *) die invalid ;;
    esac
  fi
  if [ "$action" = change ]; then
    if [ "$yes" = 0 ] && [ -z "$mode" ]; then
      choose_mode
    fi
    [ "$mode" != "$installed" ] || die sameMode
  else
    [ -z "$mode" ] || [ "$mode" = "$installed" ] || die invalid
    mode=$installed
  fi
  case "$action" in
    uninstall|purge) removing=1 ;;
  esac
  # Без отдельного согласия готовое задание блокирует удаление. Метка в
  # тексте нужна для диалога, точный формат и подпись повторно проверяет Go.
  if [ "$action" = uninstall ] && { [ "$yes" = 0 ] || [ "$discard_ready" = 1 ]; }; then
    job=$root/update/job.json
    if [ ! -L "$root/update" ] && [ -f "$job" ] && [ ! -L "$job" ] &&
      [ "$(wc -c < "$job")" -le 1048576 ] &&
      [ "$(sed -n 's/.*"stage":"ready".*/ready/p' "$job")" = ready ]; then
      ready_sha=$(sha256sum "$job")
      ready_sha=${ready_sha%% *}
    elif [ "$discard_ready" = 1 ]; then
      die busy
    fi
  fi
fi

if [ "$release_delivery" != channel ] && [ "$removing" = 0 ]; then
  [ -n "$source_dir" ] || die sourceRequired
fi

# Автоматический запуск без терминала обязан явно назвать режим.
[ -n "$mode" ] || die invalid
# У Qt 6.10.2 для Linux x64 есть ссылки на символы GLIBC_2.34.
# Самостоятельный сервер устанавливается и на более раннюю glibc.
if [ "$removing" = 0 ] && [ "$mode" != server ] && [ "$glibc_major" -eq 2 ] && [ "$glibc_minor" -lt 34 ]; then
  die platformQt
fi
[ "$mode" != server ] || [ "$launch" = 0 ] || die invalid
[ "$root" != / ] || die invalid
case "$user_data/" in "$root/"*) die invalid ;; esac
case "$mode" in
  local) download_bytes=$local_bytes ;;
  remote) download_bytes=$remote_bytes ;;
  server) download_bytes=$server_bytes ;;
esac
# Размер загрузки при удалении зависит от наличия проверяемого местного helper.
# Сам файл повторно проверяется после копирования в приватную папку.
local_helper=$root/update/maintenance
use_local=0
if [ "$removing" = 1 ]; then
  download_bytes=$compressed_size
  if [ -f "$local_helper" ] && [ ! -L "$local_helper" ] &&
    [ "$(head -c "$((helper_size + 1))" "$local_helper" | sha256sum)" = "$helper_hash  -" ]; then
    use_local=1
    download_bytes=0
  fi
fi
if [ "$use_local" = 0 ] && [ -z "$source_dir" ] && ! command -v curl >/dev/null 2>&1; then
  message missingTools >&2
  printf ': curl\n' >&2
  exit 2
fi

# Проверка использует ближайшего существующего предка: чистый HOME ещё не имеет .local/cache.
# Каталоги установки создаёт helper только после подтверждения.
existing_parent() {
  probe=$1
  while [ ! -e "$probe" ]; do
    probe=$(dirname "$probe")
  done
  [ -d "$probe" ] && [ -w "$probe" ] || die invalid
  printf '%s' "$probe"
}

# Свободное место проверяется отдельно для файловых систем root, cache и tmp:
# установка не начинается, если хотя бы одна из них не примет объявленный объём.
needed_kib=$(( (download_bytes + helper_size + 1048576) / 1024 ))
set -- "${TMPDIR:-/tmp}"
if [ "$removing" = 0 ]; then
  set -- "$@" "$(dirname "$root")" "${XDG_CACHE_HOME:-$HOME/.cache}"
fi
for space_probe do
  space_probe=$(existing_parent "$space_probe")
  space_available=$(df -Pk -- "$space_probe" 2>/dev/null | awk 'NR == 2 {print $4}') || die missingTools
  [ -n "$space_available" ] || die missingTools
  [ "$space_available" -ge "$needed_kib" ] || die space
done

# У runtime AppImage два штатных способа запуска. Режим с распаковкой
# обходится без монтирования образа и подходит для изолированной среды.
image_ready=0
if [ "${APPIMAGE_EXTRACT_AND_RUN:-}" = 1 ] ||
  { [ -r /dev/fuse ] && [ -w /dev/fuse ] &&
    { command -v fusermount3 >/dev/null 2>&1 || command -v fusermount >/dev/null 2>&1; }; }; then
  image_ready=1
fi
if [ "$removing" = 0 ] && [ "$mode" != server ] &&
  { [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || [ "$image_ready" = 0 ]; }; then
  if [ "$launch" = 1 ]; then
    die launchUnavailable
  fi
  message launchWarning >&2
  printf '\n' >&2
fi

printf 'GrigDesk %s · %s\n' "$release_version" "$mode"
if [ -n "$action" ]; then
  message "$action"
  printf '\n'
  if [ "$action" != update ]; then
    message closeFirst
    printf '\n'
  fi
fi
message rootPrompt
printf ': %s\n' "$root"
# При удалении показываем только папки установленных компонентов.
# В том числе после смены режима данные отключённого компонента остаются.
if [ "$removing" = 0 ] || [ "$mode" != remote ]; then
  message dataPrompt
  printf ': %s\n' "$data_home"
fi
if [ "$removing" = 0 ] || [ "$mode" != server ]; then
  message userPrompt
  printf ': %s\n' "$user_data"
fi
if [ "$action" = purge ]; then
  message profileShared
  printf '\n'
fi
if [ -n "$source_dir" ]; then
  message packageBytes
else
  message downloadBytes
fi
printf ': %s\n' "$download_bytes"
if [ "$yes" = 0 ]; then
  message confirm >&3
  printf ' ' >&3
  IFS= read -r answer <&3 || die invalid
  case "$answer" in
    y|Y|yes|д|Д|да) ;;
    *) message cancelled; printf '\n'; exit 0 ;;
  esac
  if [ -n "$ready_sha" ]; then
    message discardReady >&3
    printf ' ' >&3
    IFS= read -r answer <&3 || die invalid
    case "$answer" in
      y|Y|yes|д|Д|да) ;;
      *) message cancelled; printf '\n'; exit 0 ;;
    esac
  fi
  if [ "$action" = purge ]; then
    message purgeConfirm >&3
    printf ' ' >&3
    IFS= read -r confirmation <&3 || die invalid
    if [ "$confirmation" != DELETE ]; then
      message cancelled
      printf '\n'
      exit 0
    fi
  fi
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/grigdesk-install.XXXXXXXX") || die temporaryFailed
trap 'rm -rf "$work"' EXIT

# Отдельное согласие закрепляет байты текущего указателя перед загрузкой.
if [ "$migrate" = 1 ] && [ "$yes" = 0 ]; then
  [ -f "$root/current.json" ] && [ ! -L "$root/current.json" ] || die invalid
  actual_current=$(sha256sum "$root/current.json")
  actual_current=${actual_current%% *}
  [ -z "$expected_current_sha" ] || [ "$expected_current_sha" = "$actual_current" ] || die integrity
  expected_current_sha=$actual_current
  if [ ! -f "$root/update/go-cutover.json" ]; then
    printf 'GrigDesk → %s · %s · %s\n' "$release_version" "$mode" "$root" >&3
    # В current.json версии 0.2.0 оба пути могут находиться на одной строке.
    # Восстанавливаем её перед поиском сервера после подстановки версии клиента.
    sed -n '
      h
      s/.*"desktop"[[:space:]]*:[[:space:]]*"generations\/\([0-9.dev-]*\)\/desktop".*/desktop \1/p
      g
      s/.*"server"[[:space:]]*:[[:space:]]*"generations\/\([0-9.dev-]*\)\/server".*/server \1/p
    ' "$root/current.json" >&3
    message migrateConfirm >&3
    printf ' ' >&3
    IFS= read -r answer <&3 || die invalid
    case "$answer" in
      y|Y|yes|д|Д|да) ;;
      *) message cancelled; printf '\n'; exit 0 ;;
    esac
  else
    migrate=0
  fi
fi

# URL передаётся curl как один аргумент, а повтор пишет только во временный файл.
obtain() {
  obtain_file=$1
  obtain_hash=$2
  obtain_size=$3
  obtain_destination=$4
  if [ -n "$source_dir" ]; then
    [ -f "$source_dir/$obtain_file" ] && [ ! -L "$source_dir/$obtain_file" ] || die integrity
    cp "$source_dir/$obtain_file" "$obtain_destination"
  else
    obtain_attempt=0
    while :; do
      obtain_attempt=$((obtain_attempt + 1))
      if curl --proto '=https' --tlsv1.2 --fail --show-error --progress-bar \
        --connect-timeout 15 --max-time 600 --output "$obtain_destination" \
        "$release_origin/$release_path/$release_version/$obtain_file"; then
        break
      fi
      [ "$obtain_attempt" -lt 3 ] || die network
    done
  fi
  obtain_actual_size=$(wc -c < "$obtain_destination" | awk '{print $1}')
  [ "$obtain_actual_size" = "$obtain_size" ] || die integrity
  obtain_actual_hash=$(sha256sum "$obtain_destination")
  obtain_actual_hash=${obtain_actual_hash%% *}
  [ "$obtain_actual_hash" = "$obtain_hash" ] || die integrity
}

if [ "$removing" = 0 ]; then
  obtain "$release_channel.json" "$index_hash" "$index_size" "$work/release.json"
fi
# Для удаления с тем же установщиком достаточно его закреплённой версии helper.
# Запускается только проверенная копия вне удаляемой папки программы.
if [ "$use_local" = 1 ]; then
  head -c "$((helper_size + 1))" "$local_helper" > "$work/helper"
else
  obtain grigdesk-maintenance.gz "$compressed_hash" "$compressed_size" "$work/helper.gz"
  gzip -dc "$work/helper.gz" | head -c "$((helper_size + 1))" > "$work/helper"
fi
helper_actual_size=$(wc -c < "$work/helper" | awk '{print $1}')
helper_actual_hash=$(sha256sum "$work/helper")
helper_actual_hash=${helper_actual_hash%% *}
[ "$helper_actual_size" = "$helper_size" ] && [ "$helper_actual_hash" = "$helper_hash" ] \
  || die integrity
chmod 700 "$work/helper"

set -- install-online --release "$work/release.json" --mode "$mode" --root "$root" \
  --data-home "$data_home" --user-data "$user_data" --bin-dir "$bin_dir" \
  --applications-dir "$applications_dir" --unit-dir "$unit_dir"
[ -z "$source_dir" ] || set -- "$@" --source-dir "$source_dir"
[ "$migrate" = 0 ] || set -- "$@" --migrate-to-go --expected-current-sha "$expected_current_sha"
[ -z "$action" ] || set -- "$@" --action "$action" --expected-receipt-sha "$receipt_sha"
[ -z "$ready_sha" ] || set -- "$@" --expected-ready-sha "$ready_sha"
[ -z "$confirmation" ] || set -- "$@" --confirm-purge "$confirmation"
# Сохраняем исходную диагностику для журналов и добавляем подсказку
# на языке диалога в случаях, где пользователь может исправить причину.
run_helper() {
  env -u NODE_OPTIONS -u NODE_PATH -u APPIMAGE -u APPDIR "$work/helper" "$@"
}
result=0
if [ -z "$action" ]; then
  run_helper "$@" || result=$?
else
  run_helper "$@" 2>"$work/error" || result=$?
  if [ -s "$work/error" ]; then
    sed -n 'p' "$work/error" >&2
    hint=
    case "$(head -n 1 "$work/error")" in
      installation_busy|release_update_in_progress) hint=busy ;;
      installation_profile_not_owned|installation_profiles_overlap|installation_nested_mount)
        hint=unsafeProfile
        ;;
      installation_unmanaged_file|installation_publish_conflict) hint=unknownFiles ;;
      installation_matching_release_required) hint=matchingRelease ;;
      installation_registration_missing) hint=missingRegistration ;;
      release_not_newer) hint=olderRelease ;;
    esac
    if [ -n "$hint" ]; then
      message "$hint" >&2
      printf '\n' >&2
    fi
  fi
fi
case "$result" in
  0) ;;
  10)
    if [ "$mode" = local ]; then
      message updatePreparedQt
    elif [ "$mode" = server ]; then
      message updatePreparedServer
    elif [ "$action" = update ]; then
      message updatePreparedRemote
    else
      message updatePrepared
    fi
    printf '\n'
    exit 0
    ;;
  *) exit "$result" ;;
esac

if [ "$launch" = 1 ]; then
  "$bin_dir/grigdesk" &
fi
case "$action" in
  update) message upToDate ;;
  repair) message repaired ;;
  change) message changed ;;
  uninstall) message removed ;;
  purge) message purged ;;
  *) message complete ;;
esac
printf '\n'

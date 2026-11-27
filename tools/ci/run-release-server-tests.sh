#!/usr/bin/env bash
set -euo pipefail

available_kib=$(df --output=avail -k . | tail -n 1 | tr -d ' ')
if (( available_kib < 16777216 )); then
  printf '%s\n' "Для полного native-набора нужно 16 GiB; доступно $available_kib KiB" >&2
  exit 1
fi

export SHELL=/bin/bash
exec npm --prefix server test

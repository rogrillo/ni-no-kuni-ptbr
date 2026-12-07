#!/usr/bin/env bash
set -eu
dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
exe="$dir/ninokuni-ptbr"
if [[ ! -f "$exe" || ! -x "$exe" ]]; then
    msg="Extraia o pacote completo em uma pasta local, como Downloads. Confira a permissão de execução de ninokuni-ptbr."
    echo "$msg" >&2
    if command -v kdialog >/dev/null 2>&1; then
        kdialog --error "$msg"
    elif command -v zenity >/dev/null 2>&1; then
        zenity --error --text="$msg"
    fi
    exit 1
fi
if [[ $# == 0 && ! -t 0 ]] && ! command -v kdialog >/dev/null 2>&1 && ! command -v zenity >/dev/null 2>&1 && command -v konsole >/dev/null 2>&1; then
    exec konsole --hold -e "$exe" --terminal
fi
exec "$exe" "$@"

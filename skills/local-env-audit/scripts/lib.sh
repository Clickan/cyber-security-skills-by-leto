#!/bin/sh
# Shared helpers. No audit data is printed by command diagnostics.
LC_ALL=C
export LC_ALL
validate_target() {
    if [ "$#" -ne 1 ]; then
        emit error - reason=invalid-target
        exit 2
    fi
    case $1 in /*) ;; *) emit error - reason=invalid-target; exit 2 ;; esac
    if [ ! -d "$1" ]; then
        emit error - reason=invalid-target
        exit 2
    fi
    target=$1
    while [ "$target" != / ] && [ "${target%/}" != "$target" ]; do target=${target%/}; done
    base=${target%/}
}
if stat -c '%a' / >/dev/null 2>&1; then
    stat_mode() { stat -c '%a' "$1"; }
else
    stat_mode() { stat -f '%Lp' "$1"; }
fi
file_mode() {
    mode_result=$(stat_mode "$1" 2>/dev/null) || mode_result=unreadable
    case $mode_result in
        ''|*[!0-7]*) mode_result=unreadable ;;
        ????) mode_result=${mode_result#?} ;;
    esac
    printf '%s' "$mode_result"
}
mode_ok() {
    case $1 in unreadable) printf unknown ;; *)
        if [ "$(( 0$1 & 077 ))" -eq 0 ]; then printf yes; else printf no; fi ;; esac
}
identifier() {
    case $1 in ''|*[!A-Za-z0-9._@+-]*) printf invalid ;; *) printf '%s' "$1" ;; esac
}
clean_path() { printf '%s' "$1" | tr '[:cntrl:]' '?'; }
relative_path() { clean_path "${1#"$base"/}"; }
emit() { printf '%s\t%s\t%s\n' "$1" "$2" "$3"; }

# Probe without following symlinks; keep stat diagnostics private.
probe_path() {
    if [ -L "$1" ]; then printf symlink; return; fi
    if probe_result=$(stat_mode "$1" 2>&1); then
        printf ok
    else
        case $probe_result in *'No such file'*|*'Not a directory'*) printf absent ;; *) printf unreadable ;; esac
    fi
}

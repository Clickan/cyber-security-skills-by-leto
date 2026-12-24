# Shared processing sourced by lynis.sh and ports.sh.
LC_ALL=C
export LC_ALL

emit_output() {
    printf '%s\n' "$1"
}

emit() { emit_output "$(printf '%s\t%s\t%s' "$1" "$2" "$3")"; }

usage_error() {
    emit error - reason=usage
    exit 2
}

# Absolute path made only of characters that are safe to print and to quote.
safe_path() {
    case $1 in /*) ;; *) return 1 ;; esac
    case $1 in *[!A-Za-z0-9/._+@,:=%~-]*) return 1 ;; esac
    return 0
}

# Allow spaces in home and skill directories. Reject shell syntax and controls.
safe_dir_path() {
    case $1 in /*) ;; *) return 1 ;; esac
    case $1 in *[[:cntrl:]]*) return 1 ;; esac
    case $1 in *[]["*?\$\`\"'|;&<>(){}!#"]*) return 1 ;; esac
    case $1 in *\\*) return 1 ;; esac
    return 0
}

usable_exec() {
    safe_path "$1" && [ -f "$1" ] && [ -x "$1" ]
}

# Keeps [0-9A-Za-z._-], at most 32 characters; "unknown" when nothing is left.
clean_token() {
    ct_out=$(printf '%s' "$1" | tr -cd '0-9A-Za-z._-' | awk 'NR == 1 { print substr($0, 1, 32) }')
    if [ -z "$ct_out" ]; then ct_out=unknown; fi
    printf '%s' "$ct_out"
}

parent_dir() {
    case $1 in */*) pd_out=${1%/*} ;; *) pd_out=. ;; esac
    if [ -z "$pd_out" ]; then pd_out=/; fi
    printf '%s' "$pd_out"
}

# Return the first usable absolute path without expanding candidate globs.
# set -fを戻すときにset +fと書くので、呼び出し側のnoglobを保たない。必ず $(...) 経由で呼び、
# サブシェルの中に閉じ込めること（直接呼ぶと呼び出し側のオプションを書き換える）。
first_usable_exec() {
    fue_out=
    set -f
    for fue_cand in $1; do
        if usable_exec "$fue_cand"; then fue_out=$fue_cand; break; fi
    done
    set +f
    [ -n "$fue_out" ] || return 1
    printf '%s' "$fue_out"
}

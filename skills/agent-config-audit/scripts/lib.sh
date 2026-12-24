#!/bin/sh
# 共通ヘルパー。node で agent-config.mjs を起動する。
# 第2引数のページ番号は省略時に 1。
# node がない場合や失敗した場合は skipped を返す。
LC_ALL=C
export LC_ALL
# zsh の FUNCTION_ARGZERO では関数内の $0 が関数名になるため、関数の外で取る。
script_dir=$(dirname "$0")
emit() { printf '%s\t%s\t%s\n' "$1" "$2" "$3"; }
validate_target() {
    if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
        emit error - reason=invalid-target
        exit 2
    fi
    case $1 in /*) ;; *) emit error - reason=invalid-target; exit 2 ;; esac
    if [ ! -d "$1" ]; then
        emit error - reason=invalid-target
        exit 2
    fi
    page=${2-1}
    case $page in
        ''|0*|*[!0-9]*) emit error - reason=invalid-page; exit 2 ;;
    esac
    target=$1
    while [ "$target" != / ] && [ "${target%/}" != "$target" ]; do target=${target%/}; done
}
run_check() {
    if ! command -v node >/dev/null 2>&1; then
        emit "$1" - 'status=skipped reason=node-not-found'
        exit 0
    fi
    # sandboxが祖先dirのlstatを拒むことがあるので、Nodeにentry scriptをrealpathさせない。
    out=$(node --preserve-symlinks --preserve-symlinks-main "$script_dir/agent-config.mjs" "$1" "$target" "$page" 2>/dev/null)
    rc=$?
    if [ -n "$out" ]; then printf '%s\n' "$out"; fi
    if [ "$rc" -ne 0 ]; then
        tab=$(printf '\t')
        # node が引数の誤りを error で返したときは、そのまま exit 2 で返す。
        if [ "$rc" -eq 2 ]; then
            case $out in "error${tab}-${tab}reason="*) exit 2 ;; esac
        fi
        case $out in
            *"scan${tab}-${tab}check=$1 "*|*"page${tab}-${tab}check=$1 "*) ;;
            *) emit "$1" - 'status=skipped reason=node-failed' ;;
        esac
    fi
    exit 0
}

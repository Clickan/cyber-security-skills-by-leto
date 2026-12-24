#!/bin/sh
. "$(dirname "$0")/lib.sh"
validate_target "$@"
# 論理cdは祖先をstatするので、sandboxで読めない祖先があると失敗する。物理pathで辿る。
lib_dir=$(CDPATH= cd -P "$(dirname "$0")" && pwd -P)
excluded_tmp=$(mktemp "${TMPDIR:-/tmp}/local-env-excluded.XXXXXXXX" 2>/dev/null) || {
    emit error - reason=incomplete-traversal; exit 0
}
trap 'rm -f "$excluded_tmp"' 0
trap 'rm -f "$excluded_tmp"; exit 1' HUP INT TERM
# Only descendants are pruned, even if the target itself has a pruned name.
find "$base/." \( -type d \( -name Library -o -name node_modules -o -name .Trash -o -name .cache -o -name .npm -o -name .pnpm-store -o -name .git \) -prune \) -o \( -type f -o -type l \) -exec sh -c '
    . "$1/lib.sh"
    base=$2
    shift 2
    for f do
        rel=${f#"$base"/}
        name=${f##*/}
        category=
        case /$rel in */.ssh/*) category=ssh ;; */.config/gcloud/*) category=gcloud ;; esac
        if [ -z "$category" ]; then
            case $name in
                .env|.env.*) category=dotenv ;;
                id_rsa|id_dsa|id_ecdsa|id_ed25519) category=private-key ;;
                *.pem) category=pem ;; *.p12|*.pfx) category=pkcs12 ;;
                .netrc) category=netrc ;; .npmrc) category=npmrc ;;
                .git-credentials) category=git-credentials ;; .pgpass) category=pgpass ;;
            esac
        fi
        if [ -z "$category" ]; then
            case /$rel in */.aws/credentials) category=aws-credentials ;; */.docker/config.json) category=docker-config ;; esac
        fi
        if [ -z "$category" ]; then
            case $name in .bash_history|.zsh_history) category=shell-history ;; *.tfstate|*.tfstate.backup) category=tfstate ;; esac
        fi
        [ -n "$category" ] || continue
        if [ -L "$f" ]; then mode=symlink; ok=unknown
        else mode=$(file_mode "$f"); ok=$(mode_ok "$mode"); fi
        emit excluded "$(clean_path "$rel")" "category=$category mode=$mode ok=$ok"
    done
    exit 0
' sh "$lib_dir" "$base/." {} + >"$excluded_tmp" 2>/dev/null
find_rc=$?
sort -t "$(printf '\t')" -k2,2 "$excluded_tmp" 2>/dev/null
sort_rc=$?
if [ "$find_rc" -ne 0 ] || [ "$sort_rc" -ne 0 ]; then emit error - reason=incomplete-traversal; fi
exit 0

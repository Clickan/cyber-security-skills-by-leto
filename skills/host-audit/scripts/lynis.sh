#!/bin/sh
# Usage: sh lynis.sh plan [--root] | run | parse <report>
# Run Lynis without elevation or parse a user-created report. Print TSV only.
# plan --root prints commands for the user. Never run them here.
# AUDIT_LYNIS_CANDIDATES overrides the space-separated absolute paths for tests.
# Candidate selection avoids accidental PATH shims. It cannot prevent tampering
# by another process running as the same user.
case $0 in */*) SCRIPT_DIR=${0%/*} ;; *) SCRIPT_DIR=. ;; esac
. "$SCRIPT_DIR/lib.sh"

DEFAULT_CANDIDATES='/opt/homebrew/bin/lynis /usr/local/bin/lynis /usr/sbin/lynis /usr/bin/lynis'

# Non-root: PATH first, then the candidate list. Root: the candidate list only,
# never PATH, so that a shim earlier on PATH does not run under sudo.
resolve_lynis() {
    LYNIS=
    if [ "$ROOT" != yes ]; then
        r_cand=$(command -v lynis 2>/dev/null) || r_cand=
        if [ -n "$r_cand" ] && usable_exec "$r_cand"; then
            LYNIS=$r_cand
            return 0
        fi
    fi
    r_list=${AUDIT_LYNIS_CANDIDATES-$DEFAULT_CANDIDATES}
    LYNIS=$(first_usable_exec "$r_list")
    [ -n "$LYNIS" ]
}

# Lynis writes these keys at the end, so the last match wins; an earlier line
# that came from file-name-derived text must not.
report_value() {
    awk -v k="$1" 'BEGIN { p = k "="; n = length(p) } substr($0, 1, n) == p { v = substr($0, n + 1); f = 1 } END { if (f) print v }' "$REPORT"
}

count_items() {
    ci_n=$(printf '%s' "$1" | awk '{ n = split($0, a, "|"); c = 0; for (i = 1; i <= n; i++) if (a[i] != "") c++; print c }')
    case $ci_n in ''|*[!0-9]*) ci_n=0 ;; esac
    printf '%s' "$ci_n"
}

# A Lynis include dir holds consts and tests_*; an existing but empty dir
# (for example /usr/include next to /usr/sbin/lynis) is not one.
is_lynis_include() {
    [ -d "$1" ] || return 1
    [ -f "$1/consts" ] && return 0
    for ili_f in "$1"/tests_*; do
        [ -f "$ili_f" ] && return 0
    done
    return 1
}

# Prints which tests of a list need root. $1 is the record kind, $2 is the
# tests_skipped or tests_executed value filtered to [A-Z0-9|-].
emit_root_only() {
    ro_real=$(readlink -f "$LYNIS" 2>/dev/null) || ro_real=
    if [ -z "$ro_real" ]; then ro_real=$LYNIS; fi
    case $ro_real in */*) ro_dir=${ro_real%/*} ;; *) ro_dir=. ;; esac
    ro_inc=
    for ro_cand in "$ro_dir/../include" "$ro_dir/include" /usr/share/lynis/include /usr/local/share/lynis/include; do
        if is_lynis_include "$ro_cand"; then
            ro_inc=$ro_cand
            break
        fi
    done
    if [ -z "$ro_inc" ]; then
        emit "$1" - status=unknown
        return
    fi
    ro_list=$(cat "$ro_inc"/tests_* 2>/dev/null | awk -v ids="$2" '
        BEGIN {
            n = split(ids, a, "|")
            for (i = 1; i <= n; i++) if (a[i] != "") sk[a[i]] = 1
        }
        /^[ \t]*Register[ \t]/ && /--test-no[ \t]+[A-Z0-9-]+/ && /--root-only[ \t]+YES/ {
            s = $0
            sub(/.*--test-no[ \t]+/, "", s)
            sub(/[ \t].*/, "", s)
            if (s ~ /^[A-Z0-9]+(-[A-Z0-9]+)?$/ && (s in sk) && !(s in seen)) {
                seen[s] = 1
                out = out (out == "" ? "" : ",") s
            }
        }
        END { print out }')
    if [ -z "$ro_list" ]; then ro_list=none; fi
    emit "$1" - "tests=$ro_list"
}

# Lynis profiles are additive: default.prf and custom.prf are loaded first, then
# --profile. An upload setting that is enabled there would send the results to
# a server, and our profile cannot turn it off. Prints one path per line for
# every default.prf / custom.prf in the places Lynis reads that enables it.
upload_profiles() {
    up_real=$(readlink -f "$LYNIS" 2>/dev/null) || up_real=
    if [ -z "$up_real" ]; then up_real=$LYNIS; fi
    up_rdir=$(parent_dir "$up_real")
    up_ldir=$(parent_dir "$LYNIS")
    up_seen=
    for up_dir in "$up_rdir" "$(parent_dir "$up_rdir")" "$up_ldir" "$(parent_dir "$up_ldir")" \
        /etc/lynis /usr/local/etc/lynis "$(parent_dir "$up_ldir")/etc/lynis" "$(parent_dir "$up_rdir")/etc/lynis"; do
        for up_name in default.prf custom.prf; do
            up_file=${up_dir%/}/$up_name
            case "
$up_seen
" in *"
$up_file
"*) continue ;; esac
            up_seen="$up_seen
$up_file"
            [ -f "$up_file" ] || continue
            if grep -Eiq '^[[:space:]]*upload[[:space:]]*=[[:space:]]*(yes|1|true)' "$up_file" 2>/dev/null; then
                if safe_path "$up_file"; then printf '%s\n' "$up_file"; else printf '%s\n' -; fi
            fi
        done
    done
}

emit_messages() {
    ef_records=$(awk '
        function clean(s, max) {
            gsub(/[\001-\037\177]/, " ", s)
            if (length(s) > max) s = substr(s, 1, max)
            if (s == "") s = "-"
            return s
        }
        {
            if (substr($0, 1, 10) == "warning[]=") { kind = "warning"; v = substr($0, 11) }
            else if (substr($0, 1, 13) == "suggestion[]=") { kind = "suggestion"; v = substr($0, 14) }
            else next
            split(v, p, "|")
            id = p[1]
            if (id !~ /^[A-Z0-9]+(-[A-Z0-9]+)?$/) id = "unknown"
            rec = kind "\t" id "\t" clean(p[2], 300) "\t" clean(p[3], 300)
            if (kind == "warning") w[++nw] = rec; else s2[++ns] = rec
        }
        END {
            for (i = 1; i <= nw; i++) print w[i]
            for (i = 1; i <= ns; i++) print s2[i]
        }' "$REPORT")
    if [ -n "$ef_records" ]; then emit_output "$ef_records"; fi
}

cleanup() {
    if [ -n "$T" ]; then
        rm -rf "$T" 2>/dev/null
    fi
    return 0
}

on_signal() {
    if [ -n "$CHILD" ]; then
        kill "$CHILD" 2>/dev/null
        wait "$CHILD" 2>/dev/null
    fi
    cleanup
    exit 1
}

fail() {
    emit status - "result=error reason=$1"
    exit 0
}

valid_path() {
    safe_dir_path "$1" || return 1
    case $1 in */../*|*/..) return 1 ;; esac
}

report_time() {
    report_value "$1" | awk '
        { gsub(/[^0-9: -]/, ""); t = substr($0, 1, 19); gsub(/ /, "T", t) }
        END { print (t == "" ? "unknown" : t) }'
}

emit_report() {
    emit lynis "$1" "version=$(clean_token "$(report_value lynis_version)") privileged=$2 os=$(clean_token "$(report_value os)")"
    if [ "$MODE" = parse ]; then
        emit report-time - "start=$(report_time report_datetime_start) end=$(report_time report_datetime_end)"
    fi

    HI=$(report_value hardening_index)
    case $HI in ''|*[!0-9]*) HI=unknown ;; esac
    emit hardening-index - "value=$HI"

    EXECUTED=$(report_value tests_executed)
    SKIPPED=$(report_value tests_skipped)
    emit tests - "executed=$(count_items "$EXECUTED") skipped=$(count_items "$SKIPPED")"

    PROFILE_SKIPPED=$(awk -F= '$1 == "skip-test" && $2 ~ /^[A-Z0-9]+(-[A-Z0-9]+)?$/ { printf "%s%s", (n++ ? "," : ""), $2 }' "$PROFILE")
    if [ -z "$PROFILE_SKIPPED" ]; then PROFILE_SKIPPED=none; fi
    emit profile-skipped - "tests=$PROFILE_SKIPPED"

    if [ -n "$LYNIS" ]; then
        emit_root_only root-only-skipped "$(printf '%s' "$SKIPPED" | tr -cd 'A-Z0-9|-')"
    else
        emit root-only-skipped - status=unknown
    fi
    # Lynis runs a root-only test only as root. A skipped one proves nothing,
    # because Lynis also skips tests for another OS or a missing tool.
    if [ "$MODE" = parse ]; then
        if [ -n "$LYNIS" ]; then
            emit_root_only root-only-executed "$(printf '%s' "$EXECUTED" | tr -cd 'A-Z0-9|-')"
        else
            emit root-only-executed - status=unknown
        fi
    fi
    emit_messages

    if [ "$MODE" = parse ]; then
        grep -qx 'finish=true' "$REPORT" || fail incomplete-report
    elif [ "$LYNIS_EXIT" -ne 0 ]; then
        fail "lynis-failed exit=$LYNIS_EXIT"
    fi
    emit status - result=ok
}

MODE=${1-}
ROOT=no
PROFILE=$SCRIPT_DIR/../host-audit.prf
case "$MODE:$#" in
    plan:1|run:1) ;;
    plan:2) [ "$2" = --root ] || usage_error
        ROOT=yes ;;
    parse:2)
        REPORT=$2
        valid_path "$REPORT" || fail bad-path
        [ "${REPORT##*/}" = lynis-report.dat ] || fail bad-path
        [ ! -h "$REPORT" ] && [ -f "$REPORT" ] || fail not-a-file
        [ -r "$REPORT" ] || fail not-readable
        [ -O "$REPORT" ] || fail not-owner
        bytes=$(wc -c < "$REPORT") || fail not-readable
        [ "$bytes" -le 8388608 ] || fail too-large
        grep -q '^lynis_version=' "$REPORT" || fail no-report
        resolve_lynis || LYNIS=
        emit_report - unverified
        exit 0 ;;
    *) usage_error ;;
esac

# Lynis does not quote its profile, log and report paths, so a space breaks them.
root_path() { safe_path "$1" && valid_path "$1"; }
if [ "$ROOT" = yes ]; then
    root_path "$HOME" || fail unsafe-path
    skill_dir=$(CDPATH= cd -P "$SCRIPT_DIR/.." && pwd -P) || fail unsafe-path
    root_path "$skill_dir" || fail unsafe-path
fi

if ! resolve_lynis; then
    emit lynis - status=not-found
    exit 0
fi

# ---- plan -----------------------------------------------------------------

if [ "$MODE" = plan ]; then
    version=$("$LYNIS" --version </dev/null 2>/dev/null | sed -n 1p)
    emit lynis "$LYNIS" "status=found version=$(clean_token "$version")"
    UPLOAD_FILES=$(upload_profiles)
    if [ -n "$UPLOAD_FILES" ]; then
        while IFS= read -r uf; do emit profile "$uf" upload=enabled; done <<EOF_PROFILES
$UPLOAD_FILES
EOF_PROFILES
        exit 0
    fi
    plan_args='audit system --no-colors --quick --profile <tmpdir>/host-audit.prf --log-file <tmpdir>/lynis.log --report-file <tmpdir>/lynis-report.dat'
    if [ "$ROOT" = yes ]; then
        dir=$HOME/lynis-root-audit-$(date -u +%Y%m%dT%H%M%SZ)-$$
        emit root-command step-1 "mkdir -m 700 '$dir'"
        emit root-command step-2 "sudo /usr/bin/env HOME='$dir' '$LYNIS' audit system --no-colors --quick --profile '$skill_dir/host-audit.prf' --log-file '$dir/lynis.log' --report-file '$dir/lynis-report.dat' </dev/null"
        emit root-command step-3 "sudo chown -h \"\$(id -u)\" '$dir/lynis-report.dat'"
        emit root-command cleanup "rm -rf '$dir'"
        emit root-report "$dir/lynis-report.dat" status=waiting
    else
        emit command - "env HOME=<tmpdir> $LYNIS $plan_args"
    fi
    exit 0
fi

# ---- run ------------------------------------------------------------------

UPLOAD_FILES=$(upload_profiles)
if [ -n "$UPLOAD_FILES" ]; then
    while IFS= read -r uf; do emit profile "$uf" upload=enabled; done <<EOF_PROFILES
$UPLOAD_FILES
EOF_PROFILES
    emit status - "result=error reason=upload-enabled"
    exit 0
fi

T=
CHILD=
trap cleanup EXIT
trap on_signal INT TERM HUP

# Leftovers of runs that were killed (SIGKILL cannot be trapped). find does not
# follow symlinks, and -type d skips a symlink named like our directories.
find "${TMPDIR:-/tmp}" -maxdepth 1 -type d -name 'host-audit-lynis.*' -user "$(id -u)" -mmin +1440 \
    -exec rm -rf {} + >/dev/null 2>&1

T=$(mktemp -d "${TMPDIR:-/tmp}/host-audit-lynis.XXXXXX" 2>/dev/null) || T=
if [ -z "$T" ] || ! chmod 700 "$T" 2>/dev/null; then
    emit status - "result=error reason=temporary-storage"
    exit 0
fi
if ! cat "$PROFILE" >"$T/host-audit.prf" 2>/dev/null; then
    emit status - "result=error reason=temporary-storage"
    exit 0
fi

REPORT=$T/lynis-report.dat
PROFILE=$T/host-audit.prf
env HOME="$T" "$LYNIS" audit system --no-colors --quick \
    --profile "$T/host-audit.prf" --log-file "$T/lynis.log" --report-file "$REPORT" \
    </dev/null >"$T/stdout.txt" 2>&1 &
CHILD=$!
wait "$CHILD"
LYNIS_EXIT=$?
CHILD=

if [ ! -s "$REPORT" ]; then
    emit status - "result=error reason=no-report exit=$LYNIS_EXIT"
    exit 0
fi

emit_report "$LYNIS" no
exit 0

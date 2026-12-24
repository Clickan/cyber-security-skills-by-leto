#!/bin/sh
. "$(dirname "$0")/lib.sh"
validate_target "$@"
command -v gitleaks >/dev/null 2>&1 || {
    emit secret-scan - 'status=skipped reason=gitleaks-not-found'
    exit 0
}
version=$(gitleaks version 2>/dev/null | sed 's/^v//' | awk '/^[0-9]+\.[0-9]+\.[0-9]+$/ { v=$0 } END { if(NR==1 && v!="") print v; else print "unknown" }')
emit secret-scan - "gitleaks=found version=$version"
# 論理cdは祖先をstatするので、sandboxで読めない祖先があると失敗する。物理pathで辿る。
skill_dir=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd -P)
scan_tmp_parent=${TMPDIR:-/tmp}
while [ "${scan_tmp_parent%/}" != "$scan_tmp_parent" ]; do scan_tmp_parent=${scan_tmp_parent%/}; done
scan_tmp=$(mktemp -d "$scan_tmp_parent/local-env-audit.XXXXXXXX" 2>/dev/null) || {
    emit secret-scan - 'status=error findings=0'; exit 0
}
trap 'rm -rf "$scan_tmp"' 0
findings=0
trap 'rm -rf "$scan_tmp"; emit secret-scan - "status=error findings=$findings"; exit 1' HUP INT TERM
normalized_tmp=$(CDPATH= cd "$scan_tmp" 2>/dev/null && pwd -P) || {
    emit secret-scan - 'status=error findings=0'; exit 0
}
scan_tmp=$normalized_tmp
case $scan_tmp in /*) ;; *) emit secret-scan - 'status=error findings=0'; exit 0 ;; esac
# Read the scanner's own allowlist so the prefix guard cannot drift.
allowlist_pattern=$(sed -n "s/^paths = \['''\(.*\)'''\]$/\1/p" "$skill_dir/gitleaks.toml" 2>/dev/null)
pattern_rc=$?
unsafe_tmpdir=0
if [ "$pattern_rc" -ne 0 ] || [ -z "$allowlist_pattern" ]; then
    unsafe_tmpdir=1
else
    printf '%s\n' "$scan_tmp/target/" | grep -E "$allowlist_pattern" >/dev/null 2>&1
    guard_rc=$?
    [ "$guard_rc" -eq 1 ] || unsafe_tmpdir=1
fi
if [ "$unsafe_tmpdir" -ne 0 ]; then
    emit secret-scan - 'status=error findings=0 reason=unsafe-tmpdir'; exit 0
fi
ln -s "$target" "$scan_tmp/target" 2>/dev/null || {
    emit secret-scan - 'status=error findings=0'; exit 0
}
(
    cd / || exit 1
    env -u GITLEAKS_CONFIG -u GITLEAKS_CONFIG_TOML gitleaks dir "$scan_tmp/target/" --config "$skill_dir/gitleaks.toml" --gitleaks-ignore-path "$skill_dir" --ignore-gitleaks-allow --redact --no-banner --log-level error --max-target-megabytes 10 --exit-code 0 --report-format template --report-template "$skill_dir/report.tmpl" --report-path -
) >"$scan_tmp/raw" 2>/dev/null
scan_rc=$?
# Every template record occupies exactly one line. Reject unexpected paths.
SCAN_PREFIX="$scan_tmp/target/" awk '
    BEGIN { prefix=ENVIRON["SCAN_PREFIX"] }
    {
        if ($0 !~ /^secret	[^	]+:[0-9]+	rule=[A-Za-z0-9._-]+$/) {bad=1;next}
        record=substr($0,8)
        match(record, /:[0-9]+	rule=[A-Za-z0-9._-]+$/)
        p=substr(record,1,RSTART-1); tail=substr(record,RSTART)
        if (substr(p,1,length(prefix))!=prefix) {bad=1;next}
        p=substr(p,length(prefix)+1)
        sub(/^\.\//,"",p)
        if (p=="" || p ~ /^\// || p ~ /(^|\/)\.\.(\/|$)/) {bad=1;next}
        printf "secret\t%s%s\n",p,tail
    }
    END {if(bad)exit 2}
' "$scan_tmp/raw" >"$scan_tmp/parsed" 2>/dev/null
parse_rc=$?
sort "$scan_tmp/parsed" >"$scan_tmp/rows" 2>/dev/null
sort_rc=$?
status=done
if [ "$scan_rc" -ne 0 ] || [ "$parse_rc" -ne 0 ] || [ "$sort_rc" -ne 0 ]; then status=error; fi
while IFS= read -r row; do
    printf '%s\n' "$row"
    findings=$((findings + 1))
done <"$scan_tmp/rows"
detail="status=$status findings=$findings"
if [ "$parse_rc" -eq 2 ]; then detail="$detail reason=unexpected-path"; fi
emit secret-scan - "$detail"

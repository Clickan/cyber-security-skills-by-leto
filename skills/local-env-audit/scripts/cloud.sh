#!/bin/sh
. "$(dirname "$0")/lib.sh"
validate_target "$@"
cloud_tmp=$(mktemp -d "${TMPDIR:-/tmp}/local-env-cloud.XXXXXXXX" 2>/dev/null) || {
    emit error - reason=temporary-storage; exit 0
}
trap 'rm -rf "$cloud_tmp"' 0
trap 'rm -rf "$cloud_tmp"; exit 1' HUP INT TERM
ini_profiles() {
    audit_path=$1 audit_ini=$2 awk '
        function trim(s) {sub(/^[[:space:]]+/,"",s);sub(/[[:space:]]+$/,"",s);return s}
        function flush( auth) {
            if(!active) return
            auth="none"
            if(sso)auth="sso";else if(role)auth="role";else if(process)auth="credential-process";else if(key!="none")auth="static"
            gsub(/[[:cntrl:]]/,"?",profile)
            if(kind=="credentials") printf "%d\tp:%s\tkey=%s session_token=%s\n",line,profile,key,session
            else printf "%d\tp:%s\tauth=%s key=%s\n",line,profile,auth,key
        }
        BEGIN {path=ENVIRON["audit_path"];kind=ENVIRON["audit_ini"]}
        {
            s=trim($0)
            if(s ~ /^\[.*\]$/) {
                flush(); profile=substr(s,2,length(s)-2); line=NR
                active=1;key="none";session="no";sso=0;role=0;process=0
                if(kind=="config") {
                    if(profile=="default") {}
                    else if(profile ~ /^profile[[:space:]]+/) {sub(/^profile[[:space:]]+/,"",profile)}
                    else active=0
                }
                next
            }
            if(!active || s ~ /^[#;]/)next
            pos=index(s,"=");if(!pos)next
            k=tolower(trim(substr(s,1,pos-1))); v=trim(substr(s,pos+1))
            if(k=="aws_access_key_id") {
                key="unknown";if(v ~ /^AKIA/)key="long-term";else if(v ~ /^ASIA/)key="temporary"
            }
            if(k=="aws_session_token" && v!="")session="yes"
            if(k=="sso_session" || k=="sso_start_url")sso=1
            if(k=="role_arn")role=1
            if(k=="credential_process")process=1
        }
        END {flush()}
    ' "$3" 2>/dev/null
}
count_children() {
    if find "$1" -mindepth 1 -maxdepth 1 -type "$2" -exec sh -c 'for f do printf "1\n"; done; exit 0' sh {} + >"$cloud_tmp/count" 2>/dev/null; then
        count_value=$(awk 'END {print NR+0}' "$cloud_tmp/count" 2>/dev/null) || { printf unknown; return; }
        case $count_value in ''|*[!0-9]*) printf unknown ;; *) printf '%s' "$count_value" ;; esac
    else printf unknown; fi
}
# Directory status is checked at every level before descending.
state=$(probe_path "$base/.aws")
[ "$state" != ok ] || [ -d "$base/.aws" ] || state=absent
if [ "$state" != ok ]; then
    emit aws .aws "status=$state"
else
    # AWS has no normal directory row. Probe its files even if listing fails.
    for name in credentials config; do
        f=$base/.aws/$name
        state=$(probe_path "$f")
        case $state in
            absent) continue ;;
            symlink|unreadable) emit "aws-$name" ".aws/$name" "mode=$state ok=unknown"; continue ;;
        esac
        mode=$(file_mode "$f")
        detail="mode=$mode ok=$(mode_ok "$mode")"
        if [ -f "$f" ] && ini_profiles ".aws/$name" "$name" "$f" >"$cloud_tmp/profiles"; then
            emit "aws-$name" ".aws/$name" "$detail"
            while IFS="$(printf '\t')" read -r line profile metadata; do
                emit "aws-$name-profile" ".aws/$name:$line" "profile=$(identifier "${profile#p:}") $metadata"
            done <"$cloud_tmp/profiles"
        else emit "aws-$name" ".aws/$name" "$detail content=unreadable"; fi
    done
    for rel in .aws/sso .aws/sso/cache; do
        f=$base/$rel
        state=$(probe_path "$f")
        [ "$state" != ok ] || [ -d "$f" ] || state=absent
        case $state in
            absent) break ;;
            symlink|unreadable) emit aws-sso-cache "$rel" "status=$state"; break ;;
        esac
        if ! ls -A "$f" >/dev/null 2>&1; then
            emit aws-sso-cache "$rel" "files=unknown mode=$(file_mode "$f") listing=unreadable"
            break
        fi
        if [ "$rel" = .aws/sso/cache ]; then
            count=$(count_children "$f" f)
            detail="files=$count mode=$(file_mode "$f")"
            [ "$count" != unknown ] || detail="$detail listing=unreadable"
            emit aws-sso-cache "$rel" "$detail"
        fi
    done
fi
state=$(probe_path "$base/.config")
[ "$state" != ok ] || [ -d "$base/.config" ] || state=absent
case $state in
    absent) emit gcloud .config/gcloud status=absent; exit 0 ;;
    symlink|unreadable) emit gcloud .config "status=$state"; exit 0 ;;
esac
f=$base/.config/gcloud
state=$(probe_path "$f")
[ "$state" != ok ] || [ -d "$f" ] || state=absent
if [ "$state" != ok ]; then emit gcloud .config/gcloud "status=$state"; exit 0; fi
mode=$(file_mode "$f")
if ! ls -A "$f" >/dev/null 2>&1; then
    emit gcloud-dir .config/gcloud "mode=$mode ok=$(mode_ok "$mode") listing=unreadable"
    exit 0
fi
emit gcloud-dir .config/gcloud "mode=$mode ok=$(mode_ok "$mode")"
for name in access_tokens.db application_default_credentials.json credentials.db; do
    f=$base/.config/gcloud/$name
    case $name in access_tokens.db) kind=access-tokens-db ;; credentials.db) kind=credentials-db ;; *) kind=adc ;; esac
    state=$(probe_path "$f")
    case $state in
        absent) continue ;;
        symlink|unreadable) emit gcloud-file ".config/gcloud/$name" "kind=$kind mode=$state ok=unknown"; continue ;;
    esac
    mode=$(file_mode "$f")
    detail="kind=$kind mode=$mode ok=$(mode_ok "$mode")"
    if [ "$kind" = adc ]; then
        adc_type=unknown
        rm -f "$cloud_tmp/adc-fail"
        if [ -f "$f" ] && head -c 1 "$f" >/dev/null 2>&1; then
            # Only decision labels leave this bounded pipeline; consume all input.
            adc_type=$(
                { head -c 65536 "$f" 2>/dev/null || printf x >"$cloud_tmp/adc-fail"; } |
                { tr '\n\r' '  ' 2>/dev/null || printf x >"$cloud_tmp/adc-fail"; } |
                awk '
                    !found && match($0,/"type"[[:space:]]*:/) {
                        t=substr($0,RSTART+RLENGTH);sub(/^[[:space:]]*/,"",t)
                        if(t ~ /^"[^"]*"/) {sub(/^"/,"",t);sub(/".*$/,"",t)}
                        else t="unknown"
                        if(t !~ /^(authorized_user|service_account|external_account|impersonated_service_account)$/)t="unknown"
                        found=1;next
                    }
                    END {if(found)print t;else print "unknown"}
                ' 2>/dev/null
            )
            adc_rc=$?
            if [ "$adc_rc" -ne 0 ] || [ -e "$cloud_tmp/adc-fail" ]; then
                adc_type=unknown; detail="$detail content=unreadable"
            fi
        else detail="$detail content=unreadable"; fi
        # content is the last detail field on a failed read.
        case $detail in *' content=unreadable') detail="kind=$kind mode=$mode ok=$(mode_ok "$mode") adc_type=$adc_type content=unreadable" ;;
        *) detail="$detail adc_type=$adc_type" ;; esac
    elif [ ! -f "$f" ] || ! head -c 1 "$f" >/dev/null 2>&1; then
        detail="$detail content=unreadable"
    fi
    emit gcloud-file ".config/gcloud/$name" "$detail"
done
f=$base/.config/gcloud/legacy_credentials
state=$(probe_path "$f")
case $state in
    absent) ;;
    symlink|unreadable) emit gcloud-legacy-credentials .config/gcloud/legacy_credentials "status=$state" ;;
    ok)
        count=unknown; listing=
        if ls -A "$f" >/dev/null 2>&1; then count=$(count_children "$f" d); fi
        [ "$count" != unknown ] || listing=' listing=unreadable'
        emit gcloud-legacy-credentials .config/gcloud/legacy_credentials "accounts=$count$listing" ;;
esac

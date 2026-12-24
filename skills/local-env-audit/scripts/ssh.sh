#!/bin/sh
. "$(dirname "$0")/lib.sh"
validate_target "$@"
ssh_dir=$base/.ssh
state=$(probe_path "$ssh_dir")
[ "$state" != ok ] || [ -d "$ssh_dir" ] || state=absent
if [ "$state" != ok ]; then emit ssh-dir .ssh "status=$state"; exit 0; fi
mode=$(file_mode "$ssh_dir")
if ! ls -A "$ssh_dir" >/dev/null 2>&1; then
    emit ssh-dir .ssh "mode=$mode ok=$(mode_ok "$mode") listing=unreadable"
    exit 0
fi
emit ssh-dir .ssh "mode=$mode ok=$(mode_ok "$mode")"
ssh_tmp=$(mktemp -d "${TMPDIR:-/tmp}/local-env-ssh.XXXXXXXX" 2>/dev/null) || {
    emit error - reason=temporary-storage; exit 0
}
trap 'rm -rf "$ssh_tmp"' 0
trap 'rm -rf "$ssh_tmp"; exit 1' HUP INT TERM
key_info() {
    key_type=unknown; key_bits=unknown
    [ ! -L "$1" ] && [ -f "$1" ] || return
    case $1 in *.pub) ;; *) [ -L "$1.pub" ] && return; [ -e "$1.pub" ] && [ ! -f "$1.pub" ] && return ;; esac
    key_output=$(ssh-keygen -l -f "$1" </dev/null 2>/dev/null) || key_output=''
    key_meta=$(printf '%s\n' "$key_output" | awk '
        NR==1 {
            bits=$1; if (bits !~ /^[0-9]+$/) bits="unknown"
            t=$NF; if(t !~ /^\([A-Za-z0-9-]+\)$/) t="unknown"
            gsub(/[()]/,"",t); t=tolower(t)
            if(t !~ /^(rsa|dsa|ecdsa|ed25519|ecdsa-sk|ed25519-sk)$/) t="unknown"
            print t " " bits
        }')
    if [ -z "$key_meta" ]; then key_meta='unknown unknown'; fi
    unset key_output
    key_type=${key_meta% *}
    key_bits=${key_meta##* }
}
config_options() {
    audit_path=$1 awk '
        BEGIN {path=ENVIRON["audit_path"]}
        /^[[:space:]]*(#|$)/ { next }
        {
            s=$0; sub(/^[[:space:]]+/,"",s)
            o=s; sub(/[[:space:]=].*$/,"",o); o=tolower(o)
            s=substr(s,length(o)+1); sub(/^[[:space:]]*=?[[:space:]]*/,"",s); s=tolower(s)
            sub(/[[:space:]]+#.*$/,"",s); sub(/[[:space:]]+$/,"",s)
            sub(/^"/,"",s); sub(/"$/,"",s)
            name=""; risk=""
            if(o=="stricthostkeychecking" && s ~ /^(no|off)$/) {name="StrictHostKeyChecking";risk="disabled"}
            if(o=="userknownhostsfile") {
                n=split(s,a,/[[:space:]]+/); for(i=1;i<=n;i++) if(a[i]=="/dev/null") {name="UserKnownHostsFile";risk="dev-null"}
            }
            if(s=="yes") {
                if(o=="forwardagent") name="ForwardAgent"
                if(o=="forwardx11") name="ForwardX11"
                if(o=="forwardx11trusted") name="ForwardX11Trusted"
                if(name!="") risk="enabled"
            }
            if(o ~ /^(pubkeyacceptedalgorithms|pubkeyacceptedkeytypes|hostkeyalgorithms|ciphers|macs|kexalgorithms)$/) {
                n=split(s,a,",")
                for(i=1;i<=n;i++) {
                    sub(/^[+^\-]/,"",a[i])
                    if(o ~ /^(pubkeyacceptedalgorithms|pubkeyacceptedkeytypes|hostkeyalgorithms)$/ && a[i] ~ /^(ssh-rsa|ssh-dss|ssh-rsa-cert-v01@openssh.com|ssh-dss-cert-v01@openssh.com)$/) {
                        if(o=="pubkeyacceptedalgorithms") name="PubkeyAcceptedAlgorithms"
                        if(o=="pubkeyacceptedkeytypes") name="PubkeyAcceptedKeyTypes"
                        if(o=="hostkeyalgorithms") name="HostKeyAlgorithms"
                        risk="legacy-sha1-or-dsa"
                    }
                    if(o=="ciphers" && a[i] ~ /cbc|arcfour/) {name="Ciphers";risk="weak-cipher"}
                    if(o=="macs" && a[i] ~ /md5|-96/) {name="MACs";risk="weak-mac"}
                    if(o=="kexalgorithms" && a[i] ~ /group1-sha1|group14-sha1/) {name="KexAlgorithms";risk="weak-kex"}
                }
            }
            if(name!="") printf "ssh-config-option\t%s:%d\toption=%s value=%s\n",path,NR,name,risk
        }
    ' "$2" 2>/dev/null
}
authorized_keys() {
    audit_path=$1 awk -v mode="$2" -v ok="$3" '
        BEGIN {path=ENVIRON["audit_path"]}
        function keytype(t) {
            if(t ~ /^(ssh-rsa|ssh-dss|ssh-ed25519|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|sk-ssh-ed25519@openssh.com|sk-ecdsa-sha2-nistp256@openssh.com)$/) return t
            return "unknown"
        }
        function option_name(s) {
            sub(/=.*/,"",s); s=tolower(s)
            if(s ~ /^(command|from|environment|permitopen|permitlisten|principals|tunnel|restrict|cert-authority|no-port-forwarding|no-agent-forwarding|no-x11-forwarding|no-pty|no-user-rc|pty|expiry-time)$/) return s
            return "other"
        }
        /^[[:space:]]*(#|$)/ { next }
        {
            entries++; s=$0; sub(/^[[:space:]]+/,"",s)
            token=""; quote=0; escape=0
            for(i=1;i<=length(s);i++) {
                c=substr(s,i,1)
                if(!quote && c ~ /[[:space:]]/) break
                token=token c
                if(escape) escape=0
                else if(c=="\\") escape=1
                else if(c=="\"") quote=!quote
            }
            opts="none"; t=token
            if(token !~ /^(ssh-|ecdsa-|sk-)/) {
                rest=substr(s,i); sub(/^[[:space:]]+/,"",rest); split(rest,parts,/[[:space:]]+/); t=parts[1]
                opts=""; part=""; quote=0; escape=0
                for(k in seen) delete seen[k]
                for(j=1;j<=length(token)+1;j++) {
                    c=substr(token,j,1)
                    if(j>length(token) || (c=="," && !quote)) {
                        name=option_name(part)
                        if(!(name in seen)) {opts=opts (opts==""?"":",") name;seen[name]=1}
                        part=""; continue
                    }
                    part=part c
                    if(escape) escape=0
                    else if(c=="\\") escape=1
                    else if(c=="\"") quote=!quote
                }
            }
            rows=rows sprintf("ssh-authorized-key\t%s:%d\ttype=%s options=%s\n",path,NR,keytype(t),opts)
        }
        END {
            printf "ssh-authorized-keys\t%s\tmode=%s ok=%s entries=%d\n",path,mode,ok,entries
            printf "%s",rows
        }
    ' "$4" 2>/dev/null
}
# Prefix each file block with a safe path and row number for stable ordering.
output_failed=0
: >"$ssh_tmp/rows" || output_failed=1
for f in "$ssh_dir"/* "$ssh_dir"/.[!.]* "$ssh_dir"/..?*; do
    case $f in "$ssh_dir/*"|"$ssh_dir/.[!.]*"|"$ssh_dir/..?*")
        [ -e "$f" ] || [ -L "$f" ] || continue ;;
    esac
    state=$(probe_path "$f")
    [ "$state" != absent ] || continue
    rel=$(relative_path "$f")
    {
    name=${f##*/}
    case $name in
        config) kind=ssh-config ;;
        authorized_keys|authorized_keys2) kind=ssh-authorized-keys ;;
        known_hosts|known_hosts2) kind=ssh-known-hosts ;;
        *) kind=ssh-file ;;
    esac
    if [ "$state" = symlink ]; then
        if [ "$kind" = ssh-file ]; then emit "$kind" "$rel" mode=symlink
        else emit "$kind" "$rel" 'mode=symlink ok=unknown'; fi
    elif [ "$state" = unreadable ]; then
        emit "$kind" "$rel" 'mode=unreadable ok=unknown'
    elif [ -d "$f" ]; then :
    elif [ -f "$f" ]; then
        mode=$(file_mode "$f"); ok=$(mode_ok "$mode")
        case $name in
            config)
                if config_options "$rel" "$f" >"$ssh_tmp/content"; then
                    emit ssh-config "$rel" "mode=$mode ok=$ok"
                    cat "$ssh_tmp/content"
                else emit ssh-config "$rel" "mode=$mode ok=$ok content=unreadable"; fi ;;
            authorized_keys|authorized_keys2)
                if authorized_keys "$rel" "$mode" "$ok" "$f" >"$ssh_tmp/content"; then
                    cat "$ssh_tmp/content"
                else emit ssh-authorized-keys "$rel" "mode=$mode ok=$ok content=unreadable"; fi ;;
            known_hosts|known_hosts2)
                if hashed=$(awk '
                    /^[[:space:]]*(#|$)/ {next}
                    {h=$1;if(h=="@cert-authority" || h=="@revoked")h=$2;if(h ~ /^\|1\|/)a++;else b++}
                    END {if(a && b)print "mixed";else if(a)print "yes";else print "no"}
                ' "$f" 2>/dev/null); then
                    emit ssh-known-hosts "$rel" "mode=$mode hashed=$hashed"
                else emit ssh-known-hosts "$rel" "mode=$mode content=unreadable"; fi ;;
            *)
                if first_line=$(head -n 1 "$f" 2>/dev/null); then
                    private=$(printf '%s\n' "$first_line" | awk '{sub(/\r$/,"")} /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----$/ {p=1} END {if(p)print "yes";else print "no"}')
                    unset first_line
                    if [ "$private" = yes ]; then
                        key_info "$f"
                        passphrase=unknown
                        err=$(LC_ALL=C ssh-keygen -y -P '' -f "$f" 2>&1 >/dev/null </dev/null)
                        rc=$?
                        err=${err%"$(printf '\r')"}
                        if [ "$rc" -eq 0 ]; then passphrase=none
                        else case $err in *': incorrect passphrase supplied to decrypt private key') passphrase=set ;; esac; fi
                        unset err
                        emit ssh-private-key "$rel" "type=$key_type bits=$key_bits passphrase=$passphrase mode=$mode ok=$ok"
                    else
                        case $f in *.pub)
                            key_info "$f"
                            emit ssh-public-key "$rel" "type=$key_type bits=$key_bits mode=$mode" ;;
                        *) emit ssh-file "$rel" "mode=$mode" ;; esac
                    fi
                else
                    case $f in *.pub) emit ssh-public-key "$rel" "type=unknown bits=unknown mode=$mode content=unreadable" ;;
                    *) emit ssh-file "$rel" "mode=$mode content=unreadable" ;; esac
                fi ;;
        esac
    else
        # Special entries (including FIFOs) must never be opened.
        case $f in *.pub) emit ssh-public-key "$rel" 'type=unknown bits=unknown mode=unreadable ok=unknown' ;;
        *) emit "$kind" "$rel" 'mode=unreadable ok=unknown' ;; esac
    fi
    } | audit_key=$rel awk 'BEGIN {key=ENVIRON["audit_key"]} {printf "%s\t%d\t%s\n",key,NR,$0}' >>"$ssh_tmp/rows" 2>/dev/null || output_failed=1
done
sort -t "$(printf '\t')" -k1,1 -k2,2n "$ssh_tmp/rows" >"$ssh_tmp/sorted" 2>/dev/null || output_failed=1
cut -f3- "$ssh_tmp/sorted" 2>/dev/null || output_failed=1
if [ "$output_failed" -ne 0 ]; then emit error - reason=incomplete-output; fi
exit 0

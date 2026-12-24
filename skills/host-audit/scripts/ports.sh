#!/bin/sh
# Usage: sh ports.sh run
#
# Reads listening TCP/UDP sockets and firewall state and prints only whitelisted
# facts as TSV records: <kind>\t<id>\t<detail>. Sends no packets: it only reads
# the kernel socket tables and firewall state. External addresses, ESTABLISHED
# peers, argv, MAC addresses, host names and user names are never printed.
#
# Test hooks: AUDIT_NETSTAT_CANDIDATES, AUDIT_SS_CANDIDATES
# and AUDIT_FIREWALL_CANDIDATES (space-separated absolute paths) exist
# so tests can use fakes. They are NOT a security boundary: this script lives in
# a user-writable workspace, so a hostile process of the same user could edit it
# directly. The goal is only to avoid accidentally running a PATH shim.
case $0 in */*) SCRIPT_DIR=${0%/*} ;; *) SCRIPT_DIR=. ;; esac
# lib.shを . で読むとコードを実行することになる。無いまま進めず、emitも使えないのでここだけ直接出す。
if [ ! -f "$SCRIPT_DIR/lib.sh" ]; then
    printf 'error\t-\treason=usage\n'
    exit 2
fi
. "$SCRIPT_DIR/lib.sh"

DEFAULT_NETSTAT_CANDIDATES='/usr/sbin/netstat /bin/netstat /usr/bin/netstat'
DEFAULT_SS_CANDIDATES='/usr/sbin/ss /sbin/ss /usr/bin/ss /bin/ss'
DEFAULT_FIREWALL_CANDIDATES_DARWIN='/usr/libexec/ApplicationFirewall/socketfilterfw'
DEFAULT_FIREWALL_CANDIDATES_LINUX='/usr/sbin/ufw /usr/bin/ufw /usr/bin/firewall-cmd /usr/sbin/firewall-cmd'

# Preserve IPv6 punctuation, but never TSV delimiters or control characters.
clean_address() {
    ca_out=$(printf '%s' "$1" | tr -cd '0-9A-Za-z._:%-' | awk 'NR == 1 { print substr($0, 1, 32) }')
    if [ -z "$ca_out" ]; then ca_out=unknown; fi
    printf '%s' "$ca_out"
}

# Normalize only local listeners; never copy peers or arbitrary command output.
# A placeholder in every column preserves field positions for shell IFS reads.
# awkの正規表現は {n} を使わない。古いmawkは繰り返し指定を解釈しないため。
parse_listeners() {
    awk -v mode="$1" '
        function output(proto, la, proc, pid, darwin,    port,addr,bind,ipv6) {
            if (darwin) {
                if (la == "*.*") return
                port = la; sub(/^.*\./, "", port)
                addr = la; sub(/\.[^.]*$/, "", addr)
            } else {
                if (la !~ /:/) return
                port = la; sub(/^.*:/, "", port)
                addr = la; sub(/:[^:]*$/, "", addr)
                ipv6 = (addr ~ /:/ || addr ~ /^\[/)
                sub(/^\[/, "", addr); sub(/\]$/, "", addr)
                sub(/%.*/, "", addr)
                if (mode == "ss") proto = proto (ipv6 ? "6" : "4")
            }
            # zone ID（%en0）はインターフェース名なので、どのOSの出力でも落とす。
            sub(/%.*/, "", addr)
            if (port !~ /^[0-9]+$/) { port = "unknown"; bind = "unknown" }
            else if (addr ~ /^127\./ || addr == "::1" || addr ~ /^::ffff:127\./) bind = "loopback"
            else if (addr == "*" || addr == "0.0.0.0" || addr == "::" || addr == "[::]" || addr == "") bind = "all"
            else bind = "specific"
            # These are untrusted names. Remove delimiters before the shell read,
            # then apply the shared clean_token again before emitting each fact.
            sub(/^.*\//, "", proc)
            gsub(/[ \t]+/, "_", proc)
            gsub(/[^0-9A-Za-z._-]/, "", proc)
            if (proc == "") proc = "unknown"
            if (pid !~ /^[0-9]+$/) pid = "unknown"
            if (bind != "specific") addr = "-"
            # fe80::/10は端末固有のリンクローカルで、EUI-64形式の下位64ビットはMACから作られる。
            # どちらもMACを復元できるので、アドレスの代わりに種別だけを出す。
            else if (addr ~ /^[Ff][Ee][89AaBb][0-9A-Fa-f]:/) addr = "link-local"
            else if (addr ~ /:[0-9A-Fa-f]?[0-9A-Fa-f]?ff:fe[0-9A-Fa-f][0-9A-Fa-f]:/) addr = "eui64-masked"
            gsub(/[^0-9A-Za-z._:%-]/, "", addr)
            if (addr == "") addr = "unknown"
            printf "%s\t%s\t%s\t%s\t%s\t%s\n", proto,port,bind,addr,proc,pid
        }
        mode == "darwin" && /^Proto[ \t]/ {
            header = 0; tail = 0; first = 0; words = 0
            for (i = 1; i <= NF; i++) {
                # "Local Address" と "Foreign Address" は見出しが2語で、データ行では1列になる。
                if ($i == "Address") words++
                if ($i == "process:pid") { header = 1; tail = NF-i; first = i-words; break }
            }
            next
        }
        mode == "darwin" {
            if ($1 !~ /^(tcp4|tcp6|tcp46|udp4|udp6|udp46)$/ || NF < 5) next
            if ($1 ~ /^tcp/ && $6 != "LISTEN") next
            # 外部アドレスが入ったUDPはconnect済みで、待ち受けではない。bind済みのss -lとも件数が揃う。
            if ($1 ~ /^udp/ && $5 != "*.*") next
            proc = "unknown"; pid = "unknown"
            if (header) {
                # UDPの行には (state) 列が無いので、process:pidはTCPより1列手前から始まる。
                start = first - ($1 ~ /^udp/ ? 1 : 0)
                last = NF-tail
                # 空白を含むプロセス名は複数の語に割れるので、列の位置から終わりまでを1つに戻す。
                if (last >= start) {
                    value = ""
                    for (i = start; i <= last; i++) value = value (i == start ? "" : " ") $i
                    if (value ~ /^[^:]*:[0-9]+$/) {
                        proc = value; sub(/:[0-9]+$/, "", proc)
                        pid = value; sub(/^.*:/, "", pid)
                    }
                }
            }
            output($1,$4,proc,pid,1)
            next
        }
        mode == "ss" {
            if ($1 !~ /^(tcp|udp)$/ || NF < 6) next
            if ($1 == "tcp" && $2 != "LISTEN") next
            proc = "unknown"; pid = "unknown"
            # Only the first users tuple supplies attribution, even with many PIDs.
            rest = ""
            for (i = 7; i <= NF; i++) rest = rest (i == 7 ? "" : " ") $i
            if (rest ~ /^users:\(\("[^"]*",pid=[0-9]+,/) {
                proc = rest; sub(/^users:\(\("/, "", proc); sub(/".*/, "", proc)
                pid = rest; sub(/^users:\(\("[^"]*",pid=/, "", pid); sub(/,.*/, "", pid)
            }
            output($1,$5,proc,pid,0)
            next
        }
        mode == "netstat" {
            if ($1 !~ /^(tcp|tcp6|udp|udp6)$/ || NF < 5) next
            proto = $1
            if (proto ~ /^tcp/) {
                listening = 0
                for (i = 1; i <= NF; i++) if ($i == "LISTEN") listening = 1
                if (!listening) next
            }
            if (proto == "tcp" || proto == "udp") proto = proto "4"
            proc = "unknown"; pid = "unknown"
            if ($NF ~ /^[0-9]+\//) {
                pid = $NF; sub(/\/.*/, "", pid)
                proc = $NF; sub(/^[0-9]+\//, "", proc)
            }
            output(proto,$4,proc,pid,0)
        }
    '
}

emit_firewall() {
    fw_backend=none
    fw_state=unknown
    fw_extra=
    fw_unreadable=0
    if [ "$OS" = darwin ]; then
        fw_default=$DEFAULT_FIREWALL_CANDIDATES_DARWIN
    else
        fw_default=$DEFAULT_FIREWALL_CANDIDATES_LINUX
    fi
    fw_list=${AUDIT_FIREWALL_CANDIDATES-$fw_default}
    # Walk usable candidates in order so an unreadable ufw can fall back.
    set -f
    for fw_candidate in $fw_list; do
        fw_exec=$(first_usable_exec "$fw_candidate") || continue
        case ${fw_exec##*/} in
            socketfilterfw)
                fw_backend=application-firewall
                fw_out=$("$fw_exec" --getglobalstate </dev/null 2>/dev/null)
                case $fw_out in
                    *'State = 0'*) fw_state=disabled ;;
                    *'State = 1'*|*'State = 2'*) fw_state=enabled ;;
                    *'is enabled'*) fw_state=enabled ;;
                    *'is disabled'*) fw_state=disabled ;;
                esac
                fw_out=$("$fw_exec" --getstealthmode </dev/null 2>/dev/null)
                case $fw_out in *'is on'*) fw_extra=' stealth=on' ;; *'is off'*) fw_extra=' stealth=off' ;; esac
                fw_out=$("$fw_exec" --getblockall </dev/null 2>/dev/null)
                case $fw_out in *'set to enabled'*) fw_extra="$fw_extra blockall=on" ;; *'set to disabled'*) fw_extra="$fw_extra blockall=off" ;; esac
                break ;;
            ufw)
                fw_backend=ufw
                fw_out=$("$fw_exec" status </dev/null 2>/dev/null)
                fw_exit=$?
                fw_first=$(printf '%s\n' "$fw_out" | sed -n 1p)
                if [ "$fw_exit" -eq 0 ]; then
                    case $fw_first in 'Status: active') fw_state=enabled ;; 'Status: inactive') fw_state=disabled ;; esac
                fi
                # 読めなかったufwが実は有効かもしれないので、後ろの候補の結果でdisabledと断定しない。
                if [ "$fw_state" = unknown ]; then fw_unreadable=1; continue; fi
                break ;;
            firewall-cmd)
                fw_backend=firewalld
                # 停止中のfirewalldは "not running" を出してexit 252で終わるので、出力でなく終了コードで見る。
                "$fw_exec" --state </dev/null >/dev/null 2>&1
                fw_exit=$?
                case $fw_exit in
                    0) fw_state=enabled ;;
                    252) if [ "$fw_unreadable" -eq 0 ]; then fw_state=disabled; fi ;;
                esac
                break ;;
            *) fw_backend=unknown; break ;;
        esac
    done
    set +f
    emit firewall - "backend=$fw_backend state=$fw_state$fw_extra"
}

[ "$#" -eq 1 ] && [ "$1" = run ] || usage_error

case $(uname -s 2>/dev/null) in Darwin) OS=darwin ;; Linux) OS=linux ;; *) OS=other ;; esac
emit platform - "os=$OS"
TOOL=
NAME=netstat
case $OS in
    darwin) TOOL=$(first_usable_exec "${AUDIT_NETSTAT_CANDIDATES-$DEFAULT_NETSTAT_CANDIDATES}") ;;
    linux)
        NAME=ss
        TOOL=$(first_usable_exec "${AUDIT_SS_CANDIDATES-$DEFAULT_SS_CANDIDATES}")
        if [ -z "$TOOL" ]; then
            emit tool - 'name=ss status=not-found'
            NAME=netstat
            TOOL=$(first_usable_exec "${AUDIT_NETSTAT_CANDIDATES-$DEFAULT_NETSTAT_CANDIDATES}")
        fi ;;
esac
if [ -z "$TOOL" ]; then
    if [ "$OS" != other ]; then emit tool - "name=$NAME status=not-found"; fi
    emit status - 'result=error reason=tool-not-found'
    exit 0
fi

COMMAND_EXIT=0
RAW=
if [ "$OS" = darwin ]; then
    TCP=$("$TOOL" -anv -p tcp </dev/null 2>/dev/null)
    TCP_EXIT=$?
    UDP=$("$TOOL" -anv -p udp </dev/null 2>/dev/null)
    UDP_EXIT=$?
    if [ "$TCP_EXIT" -ne 0 ]; then COMMAND_EXIT=$TCP_EXIT
    elif [ "$UDP_EXIT" -ne 0 ]; then COMMAND_EXIT=$UDP_EXIT; fi
    RAW="$TCP
$UDP"
    ATTRIBUTION=$(printf '%s\n' "$RAW" | awk '/^Proto[ \t]/ { for (i=1;i<=NF;i++) if ($i=="process:pid") found=1 } END { print (found ? "header" : "none") }')
    RECORDS=$(printf '%s\n' "$RAW" | parse_listeners darwin)
    # Test whether either command produced output, excluding our separator.
    HAS_OUTPUT=$TCP$UDP
else
    # -Hは古いiproute2に無い。見出し行はparse_listenersが $1で捨てるので付けない。
    RAW=$("$TOOL" -lntup </dev/null 2>/dev/null)
    COMMAND_EXIT=$?
    ATTRIBUTION=header
    RECORDS=$(printf '%s\n' "$RAW" | parse_listeners "$NAME")
    HAS_OUTPUT=$RAW
fi
PRINT_PATH=-
if safe_path "$TOOL"; then PRINT_PATH=$TOOL; fi
emit tool - "name=$NAME path=$PRINT_PATH status=found attribution=$ATTRIBUTION"

LISTEN=0
ALL=0
SPECIFIC=0
LOOPBACK=0
UNKNOWN_PID=0
if [ -n "$RECORDS" ]; then
    while IFS="$(printf '\t')" read -r proto port bind address process pid; do
        process=$(clean_token "$process")
        detail="proto=$proto port=$port bind=$bind"
        if [ "$bind" = specific ]; then detail="$detail address=$(clean_address "$address")"; fi
        emit listen "$proto/$port" "$detail process=$process pid=$pid"
        LISTEN=$((LISTEN + 1))
        case $bind in all) ALL=$((ALL + 1)) ;; specific) SPECIFIC=$((SPECIFIC + 1)) ;; loopback) LOOPBACK=$((LOOPBACK + 1)) ;; esac
        if [ "$pid" = unknown ]; then UNKNOWN_PID=$((UNKNOWN_PID + 1)); fi
    done <<EOF_RECORDS
$RECORDS
EOF_RECORDS
fi
emit_firewall
emit summary - "listen=$LISTEN all=$ALL specific=$SPECIFIC loopback=$LOOPBACK unknown_pid=$UNKNOWN_PID"
if [ "$COMMAND_EXIT" -ne 0 ]; then
    emit status - "result=error reason=command-failed exit=$COMMAND_EXIT"
elif [ -z "$HAS_OUTPUT" ]; then
    emit status - 'result=error reason=no-output'
else
    emit status - result=ok
fi
exit 0

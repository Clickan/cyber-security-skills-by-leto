#!/bin/sh
. "$(dirname "$0")/lib.sh"
validate_target "$@"
permissions() {
    case $1 in 6) printf rw ;; 4) printf r ;; 2) printf w ;; *) printf '-' ;; esac
}
{
    for f in "$base"/.[!.]* "$base"/..?* "$base"/.config/* "$base"/.config/.[!.]* "$base"/.config/..?*; do
        [ -e "$f" ] || [ -L "$f" ] || continue
        case ${f#"$base"/} in .config/*) [ ! -L "$base/.config" ] || continue ;; esac
        rel=$(relative_path "$f")
        if [ -L "$f" ]; then
            emit dotfile "$rel" 'type=symlink mode=- group=- world=-'
            continue
        fi
        if [ -d "$f" ]; then type=dir; elif [ -f "$f" ]; then type=file; else continue; fi
        mode=$(file_mode "$f")
        [ "$mode" != unreadable ] || continue
        [ "$(( 0$mode & 077 ))" -ne 0 ] || continue
        group=$(permissions "$(( (0$mode >> 3) & 6 ))")
        world=$(permissions "$(( 0$mode & 6 ))")
        emit dotfile "$rel" "type=$type mode=$mode group=$group world=$world"
    done
} | sort -t "$(printf '\t')" -k2,2

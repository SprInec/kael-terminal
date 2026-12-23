# POSIX shell presentation for the launchers. Bootstrap may run before Python exists.
ui_tty=0
ui_cols=64
ui_cyan= ui_bold= ui_green= ui_end= ui_red= ui_warn=
case ${TERM:-dumb} in
    dumb) ;;
    *) if [ -t 1 ] && [ -z "${CI:-}" ] && [ "${KAEL_UI:-}" != plain ]; then
        ui_tty=1
        if [ -z "${NO_COLOR+x}" ]; then
            ui_cyan=$(printf '\033[1;36m')
            ui_bold=$(printf '\033[1m')
            ui_green=$(printf '\033[1;32m')
            ui_end=$(printf '\033[0m')
            if [ -t 2 ]; then
                ui_red=$(printf '\033[1;31m')
                ui_warn=$(printf '\033[1;33m')
            fi
        fi
    fi ;;
esac

ui_header() {
    [ -z "${KAEL_UI_TITLE:-}" ] || return 0
    export KAEL_UI_TITLE="$1"
    printf '\n  %s///%s %sKAEL TERMINAL%s  /  %s\n' "$ui_cyan" "$ui_end" "$ui_bold" "$ui_end" "$1"
    if [ "$ui_tty" = 1 ]; then
        ui_cols=$(tput cols 2>/dev/null) || ui_cols=64
        case $ui_cols in ''|*[!0-9]*) ui_cols=64 ;; esac
        [ "$ui_cols" -le 88 ] || ui_cols=88
        if [ "$ui_cols" -gt 4 ]; then
            printf '  %s%.*s%s\n' "$ui_cyan" "$((ui_cols-3))" '----------------------------------------------------------------------------------------' "$ui_end"
        fi
    fi
}

ui_section() {
    printf '\n  %s[%s]%s  %s%s%s\n' "$ui_cyan" "$1" "$ui_end" "$ui_bold" "$2" "$ui_end"
}

ui_item() { printf '    %s\n' "$1"; }
ui_error() { printf '%s[ERR]%s %s\n' "$ui_red" "${ui_red:+$ui_end}" "$1" >&2; }
ui_warning() { printf '%s[!]%s %s\n' "$ui_warn" "${ui_warn:+$ui_end}" "$1" >&2; }
ui_done() { printf '\n  %s[OK]%s  %s\n' "$ui_green" "$ui_end" "$1"; }

# Public OSC 9;4 interface. Only write to the pane hosting this terminal.
ui_progress() {
    [ "$ui_tty" = 1 ] && [ -n "${TMUX:-}" ] && [ -n "${TMUX_PANE:-}" ] &&
        [ "${KAEL_PROGRESS:-auto}" != off ] || return 0
    case $1 in
        clear) printf '\033]9;4;0;0\007' ;;
        [0-9]|[1-9][0-9]|100) printf '\033]9;4;1;%s\007' "$1" ;;
        *) return 2 ;;
    esac
}

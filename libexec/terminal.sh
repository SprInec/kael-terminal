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
    if [ -n "${ui_percent:-}" ]; then
        ui_fill=$((ui_percent / 5))
        printf '\n  %s%.*s%s%.*s %3d%%' "$ui_green" "$ui_fill" '####################' "$ui_end" \
            "$((20-ui_fill))" '--------------------' "$ui_percent"
    fi
    printf '\n  %s[%s]%s  %s%s%s\n' "$ui_cyan" "$1" "$ui_end" "$ui_bold" "$2" "$ui_end"
}

ui_item() { printf '    %s\n' "$1"; }
ui_error() { printf '%s[ERR]%s %s\n' "$ui_red" "${ui_red:+$ui_end}" "$1" >&2; }
ui_warning() { printf '%s[!]%s %s\n' "$ui_warn" "${ui_warn:+$ui_end}" "$1" >&2; }
ui_done() { printf '\n  %s[OK]%s  %s\n' "$ui_green" "$ui_end" "$1"; }

# Public OSC 9;4 interface. Only write to the pane hosting this terminal.
ui_progress() {
    if [ "${KAEL_LIVE:-}" = 1 ]; then
        [ "$1" = clear ] || printf '\036%s\n' "$1"
        return 0
    fi
    if [ "${KAEL_CONFIRMED:-}" = 1 ] && [ "$ui_tty" = 1 ]; then
        case $1 in
            [0-9]|[1-9][0-9]|100) ui_percent=$1 ;;
        esac
    fi
    [ "$ui_tty" = 1 ] && [ -n "${TMUX:-}" ] && [ -n "${TMUX_PANE:-}" ] &&
        [ "${KAEL_PROGRESS:-auto}" != off ] || return 0
    case $1 in
        clear) printf '\033]9;4;0;0\007' ;;
        [0-9]|[1-9][0-9]|100) printf '\033]9;4;1;%s\007' "$1" ;;
        *) return 2 ;;
    esac
}

# A review always runs as a dry run, before locks, sudo or a Git merge.
# Only the browser's explicit confirmation (42) resumes the calling script.
ui_interactive() {
    [ "$ui_tty" = 1 ] && [ -t 0 ] && [ "${KAEL_NO_TUI:-}" != 1 ]
}

ui_review() {
    ui_interactive || return 0
    ui_result=0
    KAEL_REVIEW=1 "$@" --dry-run || ui_result=$?
    case $ui_result in
        42) export KAEL_NO_TUI=1 KAEL_CONFIRMED=1 ;;
        *) exit "$ui_result" ;;
    esac
}

# Keep the original stdin and controlling terminal available for authentication.
ui_execute() {
    [ "${KAEL_CONFIRMED:-}" = 1 ] && [ "${KAEL_LIVE:-}" != 1 ] &&
        [ "$ui_tty" = 1 ] && [ -t 0 ] && [ -t 2 ] || return 0
    for ui_python in python3 /usr/bin/python3; do
        if "$ui_python" -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
            exec "$ui_python" -B "$root/libexec/terminal_ui.py" "$@"
        fi
    done
}

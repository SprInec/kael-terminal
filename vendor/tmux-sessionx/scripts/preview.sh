#!/usr/bin/env bash
# Display preview of tmux windows/panes.
# Meant for use in fzf preview.
# Kudos:
#   https://stackoverflow.com/a/55247572/197789
#   https://github.com/petobens/dotfiles/blob/master/tmux/tmux_tree

single_mode() {
  # check if it's a custom directory
  if test -d "${1}"; then
    display_directory "${1}"
    return
  fi

	session_name="${1}"
	if test "${DISPLAY_TMUXP}" -eq 1; then
		if $(tmux has-session -t "${session_name}" >&/dev/null); then
			:
		else
			tmuxp_conf="${HOME}/.tmuxp/${session_name}.yaml"
			if test -e "${tmuxp_conf}"; then
				cat "${tmuxp_conf}"
				return
			fi
		fi
	fi
	display_session "${session_name}"
}

tmux_option_or_fallback() {
	local option_value
	option_value="$(tmux show-option -gqv "$1")"
	if [ -z "$option_value" ]; then
		option_value="$2"
	fi
	echo "$option_value"
}

# Display a directory using the configured ls command
display_directory() {
  directory_name="${1}"
  ls_command=$(tmux_option_or_fallback "@sessionx-ls-command" "ls")
  eval "${ls_command} ${directory_name}"
}

# Show a stable session summary before any live pane output.
display_session() {
	session_name="${1}"
	if ! tmux has-session -t "=$session_name" 2>/dev/null; then
		printf 'No session named %s\n' "$session_name"
		return 1
	fi
	printf 'SESSION  %s\n\nWINDOWS\n' "$session_name"
	tmux list-windows -t "=$session_name" -F '#{?window_active,>, } #{window_index}: #{window_name}  (#{window_panes} panes)'
	window_id=$(tmux list-windows -t "=$session_name" -F '#{window_active} #{window_id}' | awk '$1 == 1 { print $2; exit }')
	if test -n "$window_id"; then
		show_window_preview "$window_id" "$session_name"
	fi
}

show_window_preview() {
	local target="$1" session="$2" pane
	pane=$(tmux list-panes -t "$target" -F '#{pane_active} #{pane_id}' | awk '$1 == 1 { print $2; exit }')
	if test -z "$pane"; then
		return
	fi
	printf '\nPANES\n'
	tmux list-panes -t "$target" -F '#{?pane_active,>, } #{pane_index}: #{pane_current_command}  #{pane_current_path}'
	if test "$session" = "${SESSIONX_SOURCE_SESSION:-}" || test "$pane" = "${SESSIONX_SOURCE_PANE:-}"; then
		return
	fi
	printf '\nRECENT OUTPUT\n'
	tmux capture-pane -pJ -S -18 -t "$pane" | sed '/^[[:space:]]*$/d' | tail -n 16
}

window_mode() {
	local target="${1%% *}" session
	session=$(tmux display-message -p -t "$target" '#{session_name}') || return
	printf 'WINDOW  %s\n' "$target"
	show_window_preview "$target" "$session"
}

# Display a full tree, with selected session highlighted.
# If an session name is passed as an argument, highlight it
# in the output.
# This is the original tmux_tree script (see kudos).
tree_mode() {
	highlight="${1}"
	icon=$(tmux_option_or_fallback "@sessionx-tree-icon" "󰘍")
	tmux ls -F'#{session_id}' | while read -r s; do
		S=$(tmux ls -F'#{session_id}#{session_name}: #{T:tree_mode_format}' | grep ^"$s")
		session_info=${S##$s}
		session_name=$(echo "$session_info" | cut -d ':' -f 1)
		if [[ -n "$highlight" ]] && [[ "$highlight" == "$session_name" ]]; then
			echo -e "\033[1;34m$session_info\033[0m"
		else
			echo -e "\033[1m$session_info\033[0m"
		fi
		# Display each window
		tmux lsw -t"$s" -F'#{window_id}' | while read -r w; do
			W=$(tmux lsw -t"$s" -F'#{window_id}#{T:tree_mode_format}' | grep ^"$w")
			echo "  $icon ${W##$w}"
		done
	done
}

usage() {
	cat <<-END
		Usage: $0 [<options>] [<session_name>]

		Options:
		  -h              Print help and exit.
		  -p              Display tmuxp configuration is session not running
		  -t              Display tree of sessions

		A session name of "*Last*" is replaced with the client's last session.
	END
	# Note 'END' above most be fully left justified.
}

# What are we displaying?
# 'tree' == full tree of active sessions
# 'single' == single session
mode="single"

# In single mode, if session is not running, display
# tmuxp configuration instead (if it exists)
DISPLAY_TMUXP=0

while getopts ":hptw" opt; do
	case $opt in
	h)
		usage
		exit 0
		;;
	p) DISPLAY_TMUXP=1 ;;
	t) mode="tree" ;;
	w) mode="window" ;;
	\?) echo "Invalid option: -$OPTARG" >&2 ;;
	esac
done

shift $(($OPTIND - 1))
CURRENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$CURRENT_DIR/git-branch.sh"
SESSION=$(strip_git_branch_info "$1")

if test "${SESSION}" == '*Last*'; then
	SESSION=$(tmux display-message -p "#{client_last_session}")
	if test -z "${SESSION}"; then
		echo "No last session."
		exit 0
	fi
fi

case "${mode}" in
single) single_mode "${SESSION}" ;;
tree) tree_mode "${SESSION}" ;;
window) window_mode "${SESSION}" ;;
*) echo "Unknown mode \"${mode}\"" ;;
esac

exit $status

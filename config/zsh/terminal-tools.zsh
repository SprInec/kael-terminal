# Terminal tools configuration. Loaded from .zshrc.
[[ -o interactive ]] || return 0
[[ -z ${_kael_terminal_loaded-} ]] || return 0
typeset -g _kael_terminal_loaded=1
if [[ ${TERM_PROGRAM:l} == kitty || ${TMUX-} == */kael-borders-kitty,* ||
      ( -z ${TERM_PROGRAM-} && -n ${KITTY_WINDOW_ID-} ) ]]; then
  unset NO_COLOR TABBY_CONFIG_DIRECTORY
fi
typeset -g _kael_config="${XDG_CONFIG_HOME:-$HOME/.config}"
typeset -g _kael_data="${XDG_DATA_HOME:-$HOME/.local/share}"

typeset -U path PATH
path=("$_kael_data/kael-terminal/bin" "$HOME/.local/bin" "$HOME/bin" $path)
[[ ! -r "$HOME/.cargo/env" ]] || source "$HOME/.cargo/env"
export EDITOR="${EDITOR:-vim}"

HISTFILE="$HOME/.zsh_history"
HISTSIZE=50000
SAVEHIST=50000
setopt APPEND_HISTORY SHARE_HISTORY HIST_IGNORE_DUPS HIST_IGNORE_SPACE
bindkey -e

autoload -Uz compinit
compinit
zstyle ':completion:*' menu select

# Prefer the pinned ouch completion; also support a user-installed copy.
if [[ -r "$_kael_data/kael-terminal/share/zsh/site-functions/_ouch" ]]; then
  autoload -Uz "$_kael_data/kael-terminal/share/zsh/site-functions/_ouch"
  compdef _ouch ouch
elif [[ -r "$_kael_data/zsh/site-functions/_ouch" ]]; then
  autoload -Uz "$_kael_data/zsh/site-functions/_ouch"
  compdef _ouch ouch
fi
if [[ -d "$_kael_data/kael-terminal/share/man/man1" ]]; then
  export MANPATH="$_kael_data/kael-terminal/share/man:${MANPATH-}"
fi

alias ll='ls -alF'
alias la='ls -A'
if (( $+commands[eza] )); then
  alias ls='eza'
  alias l='eza -GF'
  alias lt='eza --tree --level=2 --icons=auto'
  alias lgit='eza -al --git --icons=auto'
else
  alias l='ls -CF'
fi

# Apply the directory that Yazi reports on exit to the current shell.
unalias yazi 2>/dev/null || :
function yazi() {
  local arg tmp cwd result=0
  for arg in "$@"; do
    case "$arg" in
      --cwd-file|--cwd-file=*)
        command env -u TERM_PROGRAM -u TABBY_CONFIG_DIRECTORY yazi "$@"
        return $?
        ;;
      --) break ;;
    esac
  done

  tmp="$(mktemp -t yazi-cwd.XXXXXX)" || return
  command env -u TERM_PROGRAM -u TABBY_CONFIG_DIRECTORY yazi --cwd-file="$tmp" "$@" || result=$?
  IFS= read -r -d '' cwd < "$tmp" || :
  if [[ "$cwd" != "$PWD" && -d "$cwd" ]]; then
    builtin cd -- "$cwd" || :
  fi
  command rm -f -- "$tmp"
  return "$result"
}
alias y='yazi'

# Conda uses its Zsh hook; Bash startup files are not sourced here.
if [[ -x "$HOME/anaconda3/bin/conda" ]]; then
  __terminal_conda_setup="$("$HOME/anaconda3/bin/conda" shell.zsh hook 2>/dev/null)"
  if (( $? == 0 )); then
    eval "$__terminal_conda_setup"
  elif [[ -r "$HOME/anaconda3/etc/profile.d/conda.sh" ]]; then
    source "$HOME/anaconda3/etc/profile.d/conda.sh"
  fi
  unset __terminal_conda_setup
fi

if (( $+commands[zoxide] )); then
  eval "$(zoxide init zsh)"
fi
if (( $+commands[starship] )); then
  if [[ -z ${STARSHIP_CONFIG-} || ${STARSHIP_CONFIG-} == "$_kael_config/starship.toml" ||
        ${STARSHIP_CONFIG-} == "$_kael_config/starship-kitty.toml" ]]; then
    if [[ ${TERM_PROGRAM:l} == kitty || ${TMUX-} == */kael-borders-kitty,* ||
          ( -z ${TERM_PROGRAM-} && -n ${KITTY_WINDOW_ID-} ) ]]; then
      STARSHIP_CONFIG="$_kael_config/starship-kitty.toml"
    else
      STARSHIP_CONFIG="$_kael_config/starship.toml"
    fi
  fi
  export STARSHIP_CONFIG
  eval "$(starship init zsh)"
  if [[ -n ${TMUX_PANE-} && ( ${TMUX-} == */kael-borders,* || ${TMUX-} == */kael-borders-sixel,* || ${TMUX-} == */kael-borders-kitty,* ) ]]; then
    _kael_tmux_set_prompt_failure() {
      local failed=$1
      [[ ${_kael_tmux_prompt_failed-} != "$failed" ]] || return 0
      if command kael-tmux set-option -pq -t "$TMUX_PANE" @pane-prompt-failed "$failed" 2>/dev/null; then
        typeset -g _kael_tmux_prompt_failed="$failed"
      fi
    }

    _kael_tmux_starship_precmd() {
      _kael_tmux_set_prompt_failure $(( ${STARSHIP_CMD_STATUS:-0} != 0 ))
    }

    _kael_tmux_starship_preexec() {
      _kael_tmux_set_prompt_failure 0
    }

    # Run after Starship saves the status used to render its prompt character.
    add-zsh-hook precmd _kael_tmux_starship_precmd
    add-zsh-hook preexec _kael_tmux_starship_preexec
  fi
else
  PROMPT='%F{green}%n@%m%f:%F{blue}%~%f %# '
fi

[[ ! -r /usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh ]] ||
  source /usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh

if (( $+commands[atuin] )); then
  eval "$(atuin init zsh)"
fi

if (( $+commands[fzf] )); then
  FZF_CTRL_R_COMMAND= FZF_ALT_C_COMMAND= source <(fzf --zsh)
  bindkey '^I' expand-or-complete
fi

# Use a dedicated socket outside tmux and keep commands on the same socket inside it.
if [[ -x "${KAEL_TMUX_BIN:-$_kael_data/kael-terminal/bin/tmux}" ]]; then
  case "${TMUX-}" in
    ''|*/kael-borders,*|*/kael-borders-sixel,*|*/kael-borders-kitty,*) alias tmux='kael-tmux' ;;
  esac
fi

function codex() {
  local preview="$_kael_data/kael-terminal/codex-tabby-preview.py"
  if [[ -t 0 && -t 1 && -r "$preview" ]] &&
     [[ ${TERM_PROGRAM:l} == tabby || -n ${TABBY_CONFIG_DIRECTORY-} ||
        ${TERM_PROGRAM:l} == kitty || -n ${KITTY_WINDOW_ID-} ||
        ${TMUX-} == */kael-borders-sixel,* || ${TMUX-} == */kael-borders-kitty,* ]]; then
    command python3 "$preview" --terminal-default "$@"
  else
    command codex "$@"
  fi
}

[[ ! -r "$_kael_config/kael-terminal/local.zsh" ]] ||
  source "$_kael_config/kael-terminal/local.zsh"

# Load after other plugins that install or modify line-editor widgets.
[[ ! -r /usr/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh ]] ||
  source /usr/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh

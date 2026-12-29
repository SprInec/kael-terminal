# Terminal tools configuration. Loaded from .zshrc.
[[ -o interactive ]] || return 0
[[ -z ${_kael_terminal_loaded-} ]] || return 0
typeset -g _kael_terminal_loaded=1
typeset -g _kael_config="${XDG_CONFIG_HOME:-$HOME/.config}"
typeset -g _kael_data="${XDG_DATA_HOME:-$HOME/.local/share}"

typeset -U path PATH
[[ ! -r "$HOME/.cargo/env" ]] || source "$HOME/.cargo/env"
path=("$_kael_data/kael-terminal/bin" "$HOME/.local/bin" "$HOME/bin" $path)
# Bypass the legacy Tabby preview wrapper only for the official standalone install.
if [[ -x "$HOME/.local/bin/codex" && "$HOME/.local/bin/codex" -ef \
      "${CODEX_HOME:-$HOME/.codex}/packages/standalone/current/bin/codex" ]]; then
  if [[ ${functions_source[codex]-} == "$HOME/.local/share/codex-tabby/shell.sh" ]]; then
    unfunction codex
  fi
  hash codex="$HOME/.local/bin/codex"
fi
if [[ ${TMUX-} == */kael-borders-sixel,* && -x "$_kael_data/kael-terminal/bin/codex-sixel" ]]; then
  alias codex='codex-sixel'
fi
export EDITOR="${EDITOR:-vim}"

HISTFILE="$HOME/.zsh_history"
HISTSIZE=50000
SAVEHIST=50000
setopt APPEND_HISTORY SHARE_HISTORY HIST_IGNORE_DUPS HIST_IGNORE_SPACE
bindkey -e

zmodload zsh/complist
autoload -Uz compinit
compinit
zstyle ':completion:*' menu select
zstyle ':completion:*' list-packed yes
zstyle ':completion:*' list-rows-first yes
zstyle ':completion:*' group-name ''
# Try exact case first. Only retry with case folding when there are no matches.
zstyle ':completion:*' matcher-list '' 'm:{a-zA-Z}={A-Za-z}'
zstyle ':completion:*' select-prompt '%m'
unsetopt LIST_BEEP
if [[ -z ${NO_COLOR-} && $TERM != dumb ]]; then
  # Reset inherited attributes and explicitly disable underline before painting the selection.
  if [[ ${COLORTERM-} == (truecolor|24bit) || $TERM == (tmux-sixel|*-direct) ]]; then
    zstyle ':completion:*' list-colors 'ma=0;24;1;38;2;255;255;255;48;2;33;69;64' \
      'di=38;2;133;230;189' 'ln=38;2;145;199;255' 'ex=38;2;239;199;121' 'or=31'
  else
    zstyle ':completion:*' list-colors 'ma=0;24;1;97;46' 'di=36' 'ln=34' 'ex=33' 'or=31'
  fi
fi

# Keep search and paging local to the native selection menu.
bindkey -M menuselect '^[[Z' reverse-menu-complete
bindkey -M menuselect '^[[5~' backward-word
bindkey -M menuselect '^[[6~' forward-word
bindkey -M menuselect '^F' history-incremental-search-forward
bindkey -M menuselect '^G' send-break
bindkey -M menuselect '^?' send-break
bindkey -M menuselect '^H' send-break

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

alias lg='gitoui'
alias la='ls -A'
if (( $+commands[eza] )); then
  # Let eza detect the output terminal, including for aliases and pipelines.
  export EZA_ICONS_AUTO="${EZA_ICONS_AUTO:-1}"
  export EZA_ICON_SPACING="${EZA_ICON_SPACING:-2}"
  alias ls='eza'
  alias ll='ls -al --classify=always'
  alias l='eza -G --classify=always'
  alias lt='eza --tree --level=2 --icons=auto'
  alias lgit='eza -al --git --icons=auto'
else
  alias ll='ls -alF'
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

# A child shell (e.g. a new tmux pane) inherits the active environment,
# but needs the shell functions. Avoid starting Python to activate it again.
if [[ -x "$HOME/anaconda3/bin/conda" ]]; then
  if [[ ( ( -n ${CONDA_PREFIX-} && ${CONDA_EXE-} == "$HOME/anaconda3/bin/conda" ) ||
          ( -z ${CONDA_PREFIX-} && ${KAEL_CONDA_INIT:-auto} == lazy ) ) &&
        -r "$HOME/anaconda3/etc/profile.d/conda.sh" ]]; then
    source "$HOME/anaconda3/etc/profile.d/conda.sh"
  elif __terminal_conda_setup="$("$HOME/anaconda3/bin/conda" shell.zsh hook 2>/dev/null)"; then
    eval "$__terminal_conda_setup"
  elif [[ -r "$HOME/anaconda3/etc/profile.d/conda.sh" ]]; then
    source "$HOME/anaconda3/etc/profile.d/conda.sh"
  fi
  unset __terminal_conda_setup
fi

# Generated code is private and atomically replaced. Keep initialization
# at top level so plugin variables and widgets retain their normal scope.
typeset _kael_init_cache=${XDG_CACHE_HOME:-$HOME/.cache}/kael-terminal
[[ -d $_kael_init_cache ]] || command mkdir -p -m 700 -- "$_kael_init_cache"
_kael_generate() {
  local target=$1 tmp=$1.$$ config=$HOME/.atuin/config.toml
  shift
  [[ -f $target && $target -nt ${commands[$1]} &&
     ( $1 != atuin || ! -f $config || $target -nt $config ) &&
     $target -nt $_kael_config/kael-terminal/terminal-tools.zsh ]] && return 0
  (umask 077; setopt noclobber
   exec > "$tmp" || exit 1
   command "$@" || { command rm -f -- "$tmp"; exit 1; }) &&
    command mv -f -- "$tmp" "$target"
}

if (( $+commands[zoxide] )); then
  if [[ -z ${_ZO_RESOLVE_SYMLINKS-} && -z ${_ZO_ECHO-} && -z ${_ZO_FZF_OPTS-} ]] &&
      _kael_generate "$_kael_init_cache/zoxide.zsh" zoxide init zsh; then
    source "$_kael_init_cache/zoxide.zsh"
  else
    eval "$(zoxide init zsh)"
  fi
fi
if (( $+commands[starship] )); then
  export STARSHIP_CONFIG="${STARSHIP_CONFIG:-$_kael_config/starship.toml}"
  # Ask Starship for its configured distro symbol once per config/OS change.
  if [[ $STARSHIP_CONFIG == "$_kael_config/starship.toml" ]]; then
    _kael_icon_file=$_kael_init_cache/os-icon
    if [[ -f $_kael_icon_file && $_kael_icon_file -nt $STARSHIP_CONFIG &&
          $_kael_icon_file -nt /etc/os-release && $_kael_icon_file -nt $commands[starship] ]]; then
      KAEL_OS_ICON=$(<"$_kael_icon_file")
    else
      KAEL_OS_ICON=$(STARSHIP_SHELL=fish command starship module os)
      KAEL_OS_ICON=${KAEL_OS_ICON#*$'\e['*m}
      KAEL_OS_ICON=${KAEL_OS_ICON%%$'\e['*}
      if [[ -n $KAEL_OS_ICON ]]; then
        (umask 077; setopt noclobber; print -r -- "$KAEL_OS_ICON" > "$_kael_icon_file.$$") &&
          command mv -f -- "$_kael_icon_file.$$" "$_kael_icon_file"
      fi
    fi
    export KAEL_OS_ICON
    unset _kael_icon_file
  fi
  eval "$(starship init zsh)"
  # Only explain needs a dynamic legend. Keep prompt rendering native.
  starship() {
    if [[ ${1-} == explain && -r "$_kael_config/starship/git-host.py" ]]; then
      python3 "$_kael_config/starship/git-host.py" "$@"
    else
      command starship "$@"
    fi
  }
  if [[ -n ${TMUX_PANE-} && ( ${TMUX-} == */kael-borders,* || ${TMUX-} == */kael-borders-sixel,* ) ]]; then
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
  if [[ -z ${ATUIN_CONFIG_DIR-} && -z ${ATUIN_HOME-} ]] &&
      _kael_generate "$_kael_init_cache/atuin.zsh" atuin init zsh; then
    source "$_kael_init_cache/atuin.zsh"
  else
    eval "$(atuin init zsh)"
  fi
fi

if (( $+commands[fzf] )); then
  if _kael_generate "$_kael_init_cache/fzf.zsh" fzf --zsh; then
    FZF_CTRL_R_COMMAND= FZF_ALT_C_COMMAND= source "$_kael_init_cache/fzf.zsh"
  else
    FZF_CTRL_R_COMMAND= FZF_ALT_C_COMMAND= source <(fzf --zsh)
  fi
  bindkey '^I' expand-or-complete
fi

unfunction _kael_generate
unset _kael_init_cache

# Load after fzf binds Tab, before local overrides and syntax highlighting.
if [[ ${KAEL_COMPLETION:-menu} == native && -r "$_kael_config/kael-terminal/completion-view.zsh" ]]; then
  source "$_kael_config/kael-terminal/completion-view.zsh"
elif [[ ${KAEL_COMPLETION:-menu} != native && -r "$_kael_config/kael-terminal/completion.zsh" ]]; then
  source "$_kael_config/kael-terminal/completion.zsh"
fi

# Use a dedicated socket outside tmux and keep commands on the same socket inside it.
if [[ -x "${KAEL_TMUX_BIN:-$_kael_data/kael-terminal/bin/tmux}" ]]; then
  case "${TMUX-}" in
    ''|*/kael-borders,*|*/kael-borders-sixel,*) alias tmux='kael-tmux' ;;
  esac
fi

[[ ! -r "$_kael_config/kael-terminal/local.zsh" ]] ||
  source "$_kael_config/kael-terminal/local.zsh"

# Cache the available widgets before applying personal bindings.
_kael_keys_init() {
  local dir=${XDG_CACHE_HOME:-$HOME/.cache}/kael-terminal map keys
  if [[ -d $dir ]]; then
    keys=$(
      for map in emacs menuselect viins vicmd; do
        print -r -- "$map"
        bindkey -M "$map"
      done
    )
    if [[ ! -f $dir/zsh-keys || "$(<"$dir/zsh-keys")" != "$keys" ]]; then
      print -r -- "$keys" >| "$dir/zsh-keys.$$" && command mv -f -- "$dir/zsh-keys.$$" "$dir/zsh-keys"
    fi
  fi
  [[ ! -r "$_kael_config/kael-terminal/keys.zsh" ]] ||
    source "$_kael_config/kael-terminal/keys.zsh"
}
_kael_keys_init
unfunction _kael_keys_init

# Load after other plugins that install or modify line-editor widgets.
[[ ! -r /usr/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh ]] ||
  source /usr/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh

# Native ZLE completion. All per-menu state is dynamically scoped to _kael_tab.
[[ -o interactive ]] || return 0
zmodload zsh/zselect || return 0
zmodload zsh/datetime || return 0

typeset -gA _kael_descriptions=(
  ssh 远程登录 ssh-add 添加密钥 ssh-agent "SSH 身份验证代理" ssh-copy-id 复制公钥到远程主机
  ssh-keygen 生成密钥 ssh-keyscan 获取主机公钥 ssh-argv0 指定远程主机 sshub "SSH 连接管理"
  scp 远程复制 sftp 安全文件传输 rsync 同步文件 adb "Android 调试桥"
  git 版本控制 gitoui 浏览提交图 lg 浏览提交图 cd 切换目录 ls 列出文件 eza 列出文件
  cat 查看文件 bat 高亮显示文件 rg 搜索文本 fd 查找文件 find 查找文件 grep 搜索文本
  vim 编辑文件 nvim 编辑文件 kael 命令手册 tmux 终端复用 yazi 文件管理器
  mkdir 创建目录 pwd 显示当前路径 cp 复制文件 mv 移动文件 rm 删除文件
  python3 "Python 解释器" docker 容器管理 zsh 交互式终端
)

typeset -g _kael_completion_dir=${0:A:h}
source "$_kael_completion_dir/completion-sources.zsh" || return 0

# Run only fixed, bounded read operations. No candidate is evaluated as shell code.
_kael_fetch() {
  emulate -L zsh
  local result target=$1
  case $2 in
    主机|git)
      local provider=$2
      [[ $provider == 主机 ]] && provider=ssh
      exec timeout -k 0.2 1 /usr/bin/python3 -IS "$_kael_completion_dir/completion-data.py" "$provider" "$target" ;;
    设备|设备命令|远程|隐藏|属性)
      local -A modes=(设备 devices 设备命令 commands 远程 paths 隐藏 hidden 属性 metadata)
      exec /usr/bin/python3 -IS "$_kael_completion_dir/completion-data.py" adb "$modes[$2]" "$target" "${device[@]}" ;;
    提交) result=$(command timeout 1 git --no-pager log -256 --format='%h  %s' "$target" --) || return 1 ;;
    详情) result=$(command timeout 1 git --no-pager show --no-ext-diff --no-textconv --stat -1 --format='%h  %s%n%an · %ar' "$target" -- | command head -n 256) || return 1 ;;
    目录) result=$(command timeout 1 ls -1p --color=never -- "$target" | command head -n 256) ;;
    文件)
      [[ -f $target && ! -L $target && $target:t != (.*|*.pem|*.key|id_*|*credentials*) ]] || return 1
      result=$(command timeout 1 head -c 65536 -- "$target" | LC_ALL=C command grep -I -m 256 '^') || return 1 ;;
  esac
  print -rN -- "$result"
}

# Keep the terminal responsive even while a device is offline. A closed pipe
# discards stale results; the external process is separately time-limited.
_kael_request() {
  local output key
  local -i fd ticks=0
  exec {fd}< <(_kael_fetch "$@" </dev/null 2>/dev/null)
  {
    until zselect -t 3 -r $fd; do
      if (( ++ticks == 4 )) && [[ $2 == (远程|隐藏|设备|设备命令|属性) ]]; then
        zle -R '正在读取设备目录…  Esc 取消'
      fi
      if read -rk 1 -t 0 key; then
        if [[ $2 == (目录|文件|提交|详情|属性) ]]; then
          pending=$key
        elif [[ $key == $'\t' ]]; then
          openMenu=1
          continue
        elif (( openMenu )) && [[ $key == ($'\177'|$'\b') ]]; then
          return 2
        elif [[ $key != ($'\e'|$'\a'|$'\r'|$'\n') ]]; then
          zle -U "$key"
        fi
        return 2
      fi
    done
    IFS= read -r -d '' -u $fd output || return 1
    reply=("${(@f)output}")
  } always {
    exec {fd}<&-
  }
}

# Only examine the visible page. Avoid statting every file in large directories.
_kael_mark_directory() {
  local name=$1
  if [[ $kind == 目录 || ( $kind == (文件|补全) && -d $folder$name ) ]]; then
    dirs[$name]=1
  fi
  return 0
}

_kael_insert() {
  local value=$1 suffix=${2-' '}
  if [[ $value == */ || ($kind == 参数 && $value == *=) ]]; then
    suffix=''
  fi
  if [[ -z $value ]]; then
    LBUFFER=$before
  elif [[ $value == '~/'* && $kind != 远程 ]]; then
    value=${value#\~/}
    LBUFFER=$before'~/'${(q)value}$suffix
  else
    LBUFFER=$before${(q)value}$suffix
  fi
}

# ZLE offsets count characters, but layout uses terminal columns (the m flag).
_kael_span() {
  local -i start=$(( $#BUFFER + $#POSTDISPLAY ))
  POSTDISPLAY+=$1
  [[ -z $2 || -n ${NO_COLOR-} ]] ||
    region_highlight+=("$start $((start + $#1)) $2")
}
_kael_fit() {
  local text=$1
  local -i cells=$2
  if (( ${(m)#text} > cells )); then
    text="${(mr:cells-1:)text}…"
  fi
  REPLY=${(mr:cells:)text}
}
_kael_rule() {
  local -i n=$1
  REPLY=${(r:n::─:)empty}
}

source "$_kael_completion_dir/completion-view.zsh" || return 0
source "$_kael_completion_dir/completion-actions.zsh" || return 0

_kael_menu() {
  local key part last='' pending='' original=$LBUFFER
  local -a preview oldStyles=("${region_highlight[@]}")
  local -i openMenu=1 showPreview=0 accepted=0 previewMode=-1 pageSize=8 help=0
  local -i previewOffset=0 mouseEnabled=0
  local notice='' navigation='' position
  local edge=fg=cyan mint=fg=cyan muted=fg=white active=fg=green,bold selected=fg=white,bold gold=fg=yellow
  if [[ ${COLORTERM-} == (truecolor|24bit) || $TERM == (tmux-sixel|*-direct) ]]; then
    edge=fg=#7bcdb0 mint=fg=#85e6bd muted=fg=#96aba7 active=fg=#b1e969,bold selected=fg=#ffffff,bg=#214540,bold gold=fg=#efc779
  fi
  {
    while (( COLUMNS >= 20 && LINES >= 7 )); do
      if [[ $last != "$base$items[index]" ]]; then
        preview=()
        previewOffset=0
        last=$base$items[index]
      fi
      # Report the filtered selection independently of partial ZLE redraws.
      if [[ -n ${TMUX_PANE-} && -n ${TMUX-} ]]; then
        position="$index/$#items"
        (( help || ! $#items )) && position=0/0
        if [[ $navigation != "$position" ]]; then
          print -rn -- $'\e]777;kael-nav;zsh;'"$position"$'\a' > /dev/tty
          navigation=$position
        fi
      fi
      _kael_insert "$base$query" ''
      if (( help )); then
        showPreview=0
        _kael_help
      elif (( $#items )); then
        _kael_draw
      else
        showPreview=0
        region_highlight=("${oldStyles[@]}")
        POSTDISPLAY=$'\n  '
        _kael_span '没有匹配项' $muted
        zle -R
      fi
      if (( showPreview && $#preview > pageSize )); then
        if (( ! mouseEnabled )); then
          print -rn -- $'\e[?1006h\e[?1000h' > /dev/tty
          mouseEnabled=1
        fi
      elif (( mouseEnabled )); then
        print -rn -- $'\e[?1000l\e[?1006l' > /dev/tty
        mouseEnabled=0
      fi
      if [[ -n $notice ]]; then
        zle -R "$notice"
        notice=''
      fi
      if [[ -n $pending ]]; then
        key=$pending
        pending=''
      elif (( showPreview && ! $#preview )); then
        if ! read -rk 1 -t 0.10 key; then
          _kael_preview
          continue
        fi
      elif ! read -rk 1 key; then
        return 0
      fi
      if [[ $key == $'\e' ]]; then
        read -rk 1 -t 0.05 part || return 0
        key+=$part
        if [[ $part == '[' || $part == O ]]; then
          while read -rk 1 -t 0.05 part; do
            key+=$part
            [[ $part == [[:alpha:]~] || $#key -gt 32 ]] && break
          done
        fi
      fi
      if (( $+functions[_kael_translate_menu_key] )); then
        _kael_translate_menu_key || continue
      fi
      case $key in
        $'\e[<'*)
          # Consume clicks and releases too, including queued events after a redraw.
          if (( showPreview )) && [[ $key == $'\e[<'(64|65)';'<->';'<->M ]]; then
            if [[ $key == $'\e[<65;'* ]]; then
              (( previewOffset+=3 ))
            else
              (( previewOffset=previewOffset>3 ? previewOffset-3 : 0 ))
            fi
          fi
          continue ;;
        '?') (( help=1-help )); continue ;;
        $'\a'|$'\003'|$'\177'|$'\b') return 0 ;;
      esac
      if (( help )); then help=0; continue; fi
      case $key in
        $'\0'|$'\e[32;5u') _kael_toggle_mark; continue ;;
        $'\037'|$'\e[47;5u') (( previewMode=showPreview ? 0 : 1 )); continue ;;
        $'\006') (( fuzzy=1-fuzzy )); _kael_filter; continue ;;
        $'\025') query=''; _kael_filter; continue ;;
        $'\031') _kael_copy; continue ;;
        $'\022')
          refresh=1
          _kael_cache=() _kael_expiry=()
          _kael_candidates || { zle -M '刷新失败或已取消'; return 0; }
          refresh=0
          _kael_filter
          last=''
          preview=()
          notice='已刷新'
          continue ;;
        $'\r'|$'\n') _kael_choose; accepted=1; return 0 ;;
      esac
      if (( ! $#items )); then
        case $key in
          $'\e[D'|$'\eOD'|[[:print:]]) ;;
          *) continue ;;
        esac
      fi
      case $key in
        $'\t'|$'\e[B'|$'\eOB'|$'\016') (( index=index%$#items+1 )) ;;
        $'\e[Z'|$'\e[A'|$'\eOA'|$'\020') (( index=(index+$#items-2)%$#items+1 )) ;;
        $'\e[5~') (( index=index>pageSize ? index-pageSize : 1 )) ;;
        $'\e[6~') (( index=index+pageSize>$#items ? $#items : index+pageSize )) ;;
        $'\e[H'|$'\eOH'|$'\e[1~'|$'\e[7~') index=1 ;;
        $'\e[F'|$'\eOF'|$'\e[4~'|$'\e[8~') index=$#items ;;
        $'\e[C'|$'\eOC'|$'\e[D'|$'\eOD'|/)
          if [[ $key == *D && $kind == (目录|文件|远程) ]]; then
            if [[ $base == / ]]; then continue; fi
            if [[ -z $base || $base == (../|*/../|\~/|./) ]]; then
              base+=../
            else
              base=${base%/}
              base=${base%"${base##*/}"}
            fi
          elif (( ${+dirs[$items[index]]} )); then
            base+=$items[index]/
          elif [[ $key == / && $kind == (分支|路径|变更) ]]; then
            query+=/
            _kael_filter
            continue
          else
            continue
          fi
          query=''
          dirs=()
          _kael_candidates
          case $? in
            1) zle -M '设备目录不可用或查询超时'; return 0 ;;
            2) return 0 ;;
          esac
          _kael_filter
          ;;
        [[:print:]]) query+=$key; _kael_filter ;;
        *) zle -U "$key"; return 0 ;;
      esac
    done
  } always {
    (( mouseEnabled )) && print -rn -- $'\e[?1000l\e[?1006l' > /dev/tty
    if [[ -n $navigation ]]; then
      print -rn -- $'\e]777;kael-nav;clear\a' > /dev/tty
    fi
    (( accepted )) || LBUFFER=$original
    region_highlight=("${oldStyles[@]}")
    POSTDISPLAY=''
  }
}

_kael_tab() {
  emulate -L zsh -o extendedglob
  local before base query folder kind cmd sub gitMode sshConfig deviceKey
  local -i fuzzy=1 multi=0 refresh=0 prefixCount=0
  local -a marks
  local -A descriptions badges details
  local -aU all
  local -a items device
  local -A dirs
  local -i index=1 top=1 openMenu=0
  if (( COLUMNS < 20 || LINES < 7 )) || [[ $TERM == dumb ]] || ! _kael_context; then
    zle expand-or-complete
    return
  fi
  _kael_candidates
  case $? in
    2) return 0 ;;
    1)
      if [[ $cmd == adb ]]; then
        zle -M 'ADB 设备查询失败或超时'
      else
        zle expand-or-complete
      fi
      return ;;
  esac
  _kael_filter
  if (( ! $#items )); then
    if [[ $cmd == adb ]]; then
      zle -M '没有匹配的设备路径'
    elif [[ $cmd != adb ]]; then
      zle expand-or-complete
    fi
  elif (( ($#items == 1 || prefixCount == 1) && ! openMenu )); then
    _kael_choose
  elif (( openMenu )) || [[ $LASTWIDGET == (kael-tab|kael-collect) && $BUFFER == ${_kael_last_tab-} ]]; then
    _kael_last_tab=''
    _kael_menu
  else
    typeset -g _kael_last_tab=$BUFFER
  fi
  return 0
}

zle -N kael-tab _kael_tab
bindkey '^I' kael-tab

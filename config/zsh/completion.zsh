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

# Leave shell expressions, unfinished quotes, options and mid-line edits to compsys.
_kael_context() {
  [[ -z $RBUFFER && -n $LBUFFER && $LBUFFER != *[\;\|\&\<\>\$\`\'\"\(\)\*\?\[\]]* ]] || return 1
  local -a tokens
  tokens=("${(@z)LBUFFER}")
  [[ $LBUFFER == *' ' && $LBUFFER != *\\' ' ]] && tokens+=('')
  (( $#tokens )) || return 1
  local raw=$tokens[-1] cmd=$tokens[1]
  [[ $raw != -* && $raw != *\\ && $LBUFFER == *"$raw" ]] || return 1
  before=${LBUFFER%"$raw"}
  query=${(Q)raw}
  if (( $#tokens == 1 )); then
    [[ -n $query && $query != */* && $query != '~'* ]] || return 1
    kind=命令
    return
  fi
  case $cmd in
    cd|pushd) (( $#tokens == 2 )) || return 1; kind=目录 ;;
    ls|eza|cat|bat|less|vim|nvim|head|tail|cp|mv|file) kind=文件 ;;
    git)
      [[ $#tokens == 3 && $tokens[2] == (switch|checkout) ]] || return 1
      kind=分支
      return ;;
    adb)
      shift tokens
      while [[ $tokens[1] == -* ]]; do
        case $tokens[1] in
          -s|-t|-H|-P)
            (( $#tokens >= 4 )) || return 1
            device+=("$tokens[1]" "${(Q)tokens[2]}"); shift 2 tokens ;;
          -d|-e) device+=("$tokens[1]"); shift tokens ;;
          *) return 1 ;;
        esac
      done
      [[ $tokens[1] == (pull|push) && $#tokens -ge 2 ]] || return 1
      local transfer=$tokens[1]
      shift tokens
      while (( $#tokens > 1 )) && [[ $tokens[1] == -* ]]; do
        [[ $tokens[1] == -z ]] && shift tokens
        shift tokens
      done
      if [[ ($transfer == pull && $#tokens == 1) || ($transfer == push && $#tokens > 1) ]]; then
        kind=远程
      else
        kind=文件
      fi ;;
    *) return 1 ;;
  esac
  [[ $query != '~'* || $raw == '~/'* ]] || return 1
  if [[ $query == */* ]]; then
    base=${query%/*}/
    query=${query##*/}
  fi
}

# Run only fixed, bounded read operations. No candidate is evaluated as shell code.
_kael_fetch() {
  emulate -L zsh
  local result target=$1
  case $2 in
    分支) result=$(command timeout 1 git for-each-ref --format='%(refname:strip=2)' refs/heads) || return 1 ;;
    提交) result=$(command timeout 1 git --no-pager log -8 --format='%h  %s' "refs/heads/$target" --) || return 1 ;;
    远程)
      [[ $target == /* ]] || target=./$target
      result=$(command timeout -k 0.2 1.2 adb "${device[@]}" shell "ls -1p ${(qq)target}") || return 1 ;;
    目录) result=$(command timeout 1 ls -1p --color=never -- "$target" | command head -n 8) ;;
    文件)
      [[ -f $target && ! -L $target && $target:t != (.*|*.pem|*.key|id_*|*credentials*) ]] || return 1
      result=$(command timeout 1 head -c 2048 -- "$target" | LC_ALL=C command grep -I -m 8 '^') || return 1 ;;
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
      if (( ++ticks == 4 )) && [[ $2 == 远程 ]]; then
        zle -R '正在读取设备目录…  Esc 取消'
      fi
      if read -rk 1 -t 0 key; then
        if [[ $2 == (目录|文件|提交) ]]; then
          pending=$key
        elif [[ $key == $'\t' ]]; then
          openMenu=1
          continue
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

_kael_candidates() {
  local -a reply
  local cacheKey entry
  all=()
  folder=${base:-./}
  [[ $folder == '~/'* ]] && folder=$HOME/${folder#\~/}
  case $kind in
    命令)
      # Use the shell's own command tables, including aliases and functions.
      all=(${(k)commands} ${(k)aliases} ${(k)builtins} ${(k)functions})
      all=("${(@)all:#_*}") ;;
    文件|目录)
      setopt localoptions
      [[ $query == .* ]] && setopt globdots
      if [[ $kind == 目录 ]]; then
        all=("$folder"*(N-/:t))
      else
        all=("$folder"*(N:t))
      fi
      ;;
    分支|远程)
      cacheKey="${ANDROID_SERIAL-}:${(j: :)device}:$folder"
      if [[ $kind == 远程 && $cacheKey == ${_kael_adb_key-} ]] && (( EPOCHREALTIME - _kael_adb_time < 2 )); then
        reply=("${_kael_adb_items[@]}")
      else
        _kael_request "$folder" "$kind" || return $?
        if [[ $kind == 远程 ]]; then
          typeset -g _kael_adb_key=$cacheKey _kael_adb_time=$EPOCHREALTIME
          typeset -ga _kael_adb_items=("${reply[@]}")
        fi
      fi
      for entry in "${reply[@]}"; do
        entry=${entry%$'\r'}
        [[ -n $entry && $entry != *[[:cntrl:]]* ]] || continue
        if [[ $kind == 远程 ]]; then
          [[ $entry == */ ]] && dirs[${entry%/}]=1
          entry=${entry%/}
          [[ -n $entry && $entry != */* ]] || continue
        fi
        all+=("$entry")
      done ;;
  esac
  [[ $kind == (文件|目录) ]] || all=("${(@on)all}")
  return 0
}

# Only examine the visible page. Avoid statting every file in large directories.
_kael_mark_directory() {
  local name=$1
  if [[ $kind == 目录 || ( $kind == 文件 && -d $folder$name ) ]]; then
    dirs[$name]=1
  fi
  return 0
}

_kael_filter() {
  local pattern=${(b)query}'*'
  items=("${(@M)all:#${~pattern}}")
  if (( ! $#items )) && [[ $kind != 远程 ]]; then
    items=("${(@M)all:#(#i)${~pattern}}")
  fi
  index=1
  top=1
}

_kael_insert() {
  local value=$1 suffix=${2-' '}
  if [[ $value == */ ]]; then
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

_kael_draw() {
  local empty='' REPLY text title item desc line shade
  local -i max=$(( COLUMNS - 5 )) i rows=$#items left=0 right=0 widest=0 len n
  local count="$index/$#items"
  if [[ $kind == (分支|目录|文件) ]] && (( max >= 48 && rows < 4 )); then
    rows=4
  fi
  (( rows > 8 )) && rows=8
  (( rows > LINES - 5 )) && rows=$(( LINES - 5 ))
  (( rows < 1 )) && rows=1
  (( index < top )) && top=index
  (( index >= top+rows )) && top=index-rows+1
  (( top > 1 && top+rows-1 > $#items )) && top=$(( $#items-rows+1 ))
  for item in "${(@)items[top,top+rows-1]}"; do
    _kael_mark_directory "$item"
    len=$(( ${(m)#item} + ${+dirs[$item]} ))
    (( len > widest )) && widest=len
  done
  title=$kind
  [[ $kind == 远程 ]] && title=设备路径
  local section=''
  if [[ $kind == 命令 ]]; then
    left=$(( widest + 6 ))
    (( left < 16 )) && left=16
    (( max >= left + 14 )) && left+=22
  else
    left=$(( widest + 7 ))
    (( left < 24 )) && left=24
    if [[ $kind != 远程 ]] && (( max >= 48 )); then
      (( left > max / 2 )) && left=max/2
      right=$(( max - left - 1 ))
      (( right > 36 )) && right=36
      section=预览
      [[ $kind == 分支 ]] && section=最近提交
    fi
  fi
  (( left < 24 )) && left=24
  (( left > max )) && left=max
  (( left > 68 )) && left=68
  region_highlight=("${oldStyles[@]}")
  POSTDISPLAY=$'\n  '
  _kael_span '╭─ ' $edge
  _kael_span "$title" $mint
  n=$(( left - ${(m)#title} - $#count - 6 ))
  if (( n >= 1 )); then
    _kael_rule $n
    _kael_span " $REPLY " $edge
    _kael_span "$count" $muted
    _kael_span ' ─' $edge
  else
    _kael_rule $(( left - ${(m)#title} - 3 ))
    _kael_span " $REPLY" $edge
  fi
  if (( right )); then
    _kael_span '┬─ ' $edge
    _kael_span "$section" $mint
    _kael_rule $(( right - ${(m)#section} - 3 ))
    _kael_span " $REPLY" $edge
  fi
  _kael_span '╮' $edge
  for (( i=0; i<rows; i++ )); do
    item=$items[top+i]
    _kael_span $'\n  │' $edge
    if (( top+i == index )); then
      _kael_span ' › ' $active
      shade=$active
    else
      POSTDISPLAY+='   '
      shade=''
    fi
    text=${(V)item}
    if [[ -n $item ]] && (( ${+dirs[$item]} )); then
      text+=/
      [[ -n $shade ]] || shade=$mint
    fi
    n=$(( left - 4 ))
    desc=''
    if [[ $kind == 命令 && $left -ge $((widest+18)) ]]; then
      desc=${_kael_descriptions[$item]-}
      n=$widest
    fi
    _kael_fit "$text" $n
    # Do not color column padding: ZLE would repaint it on every arrow key.
    text=${REPLY%%[ ]#}
    len=$#query
    (( len > $#text )) && len=$#text
    [[ $shade == "$active" && $len == $#text ]] && len=0
    (( len )) && _kael_span "${text[1,len]}" $gold
    _kael_span "${text[len+1,-1]}" "$shade"
    POSTDISPLAY+=${REPLY[$#text+1,-1]}
    if (( n < left-4 )); then
      _kael_fit "$desc" $((left-n-6))
      _kael_span "  $REPLY" $muted
    fi
    POSTDISPLAY+=' '
    if (( right )); then
      _kael_span '│' $edge
      line=${preview[i+1]-}
      shade=$muted
      if [[ $section == 预览 && -n $line && -n ${dirs[$items[index]]-} ]]; then
        if [[ $line == */ ]]; then
          line="  $line"
          shade=$mint
        else
          line="  $line"
        fi
      fi
      _kael_fit "${(V)line}" $((right-2))
      _kael_span " $REPLY " $shade
    fi
    _kael_span '│' $edge
  done
  _kael_rule $left
  _kael_span $'\n  ╰'"$REPLY" $edge
  if (( right )); then
    _kael_rule $right
    _kael_span "┴$REPLY" $edge
  fi
  _kael_span '╯' $edge
  showPreview=$right
  zle -R
}

_kael_preview() {
  local -a reply
  local item=$items[index] mode=文件 target=$folder$items[index]
  if [[ $kind == 分支 ]]; then
    mode=提交
    target=$item
  elif (( ${+dirs[$item]} )); then
    mode=目录
  fi
  _kael_request "$target" "$mode"
  case $? in
    0) preview=("${reply[@]}") ;;
    2) return 1 ;;
    *) preview=('暂无预览') ;;
  esac
  [[ -n $preview[1] || $#preview -gt 1 ]] || preview=('空')
}

_kael_choose() {
  local choice=$items[index]
  _kael_mark_directory "$choice"
  if [[ -z $base && $choice == -* && $kind == (目录|文件|远程) ]]; then
    base=./
  fi
  (( ${+dirs[$choice]} )) && choice+=/
  _kael_insert "$base$choice"
}

_kael_menu() {
  local key part last='' pending='' original=$LBUFFER
  local -a preview oldStyles=("${region_highlight[@]}")
  local -i showPreview=0 accepted=0
  local edge=fg=cyan mint=fg=cyan muted=fg=white active=fg=green,bold gold=fg=yellow
  if [[ ${COLORTERM-} == (truecolor|24bit) || $TERM == (tmux-sixel|*-direct) ]]; then
    edge=fg=#7bcdb0 mint=fg=#85e6bd muted=fg=#96aba7 active=fg=#b1e969,bold gold=fg=#efc779
  fi
  {
    while (( COLUMNS >= 20 && LINES >= 7 )); do
      if [[ $last != "$base$items[index]" ]]; then
        preview=()
        last=$base$items[index]
      fi
      _kael_insert "$base$query" ''
      if (( $#items )); then
        _kael_draw
      else
        showPreview=0
        region_highlight=("${oldStyles[@]}")
        POSTDISPLAY=$'\n  '
        _kael_span '没有匹配项' $muted
        zle -R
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
            [[ $part == [[:alpha:]~] || $#key -gt 12 ]] && break
          done
        fi
      fi
      if (( ! $#items )); then
        case $key in
          $'\r'|$'\n') accepted=1; return 0 ;;
          $'\a'|$'\003'|$'\177'|$'\b'|$'\e[D'|$'\eOD'|[[:print:]]) ;;
          *) continue ;;
        esac
      fi
      case $key in
        $'\t'|$'\e[B'|$'\eOB'|$'\016') (( index=index%$#items+1 )) ;;
        $'\e[Z'|$'\e[A'|$'\eOA'|$'\020') (( index=(index+$#items-2)%$#items+1 )) ;;
        $'\e[5~') (( index=index>8 ? index-8 : 1 )) ;;
        $'\e[6~') (( index=index+8>$#items ? $#items : index+8 )) ;;
        $'\r'|$'\n') _kael_choose; accepted=1; return 0 ;;
        $'\a'|$'\003') return 0 ;;
        $'\e[C'|$'\eOC'|$'\e[D'|$'\eOD'|/)
          if [[ $key == *D && $kind != (命令|分支) ]]; then
            if [[ $base == / ]]; then continue; fi
            if [[ -z $base || $base == (../|*/../|\~/|./) ]]; then
              base+=../
            else
              base=${base%/}
              base=${base%"${base##*/}"}
            fi
          elif (( ${+dirs[$items[index]]} )); then
            base+=$items[index]/
          elif [[ $key == / && $kind == 分支 ]]; then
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
        $'\177'|$'\b') query=${query%?}; _kael_filter ;;
        [[:print:]]) query+=$key; _kael_filter ;;
        *) zle -U "$key"; return 0 ;;
      esac
    done
  } always {
    (( accepted )) || LBUFFER=$original
    region_highlight=("${oldStyles[@]}")
    POSTDISPLAY=''
  }
}

_kael_tab() {
  emulate -L zsh -o extendedglob
  local before base query folder kind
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
      if [[ $kind == 远程 ]]; then
        zle -M 'ADB 设备查询失败或超时'
      else
        zle expand-or-complete
      fi
      return ;;
  esac
  _kael_filter
  if (( ! $#items )); then
    if [[ $kind == 远程 ]]; then
      zle -M '没有匹配的设备路径'
    elif [[ $before != adb[[:space:]]* ]]; then
      zle expand-or-complete
    fi
  elif (( $#items == 1 )); then
    _kael_choose
  elif (( openMenu )) || [[ $LASTWIDGET == kael-tab && $BUFFER == ${_kael_last_tab-} ]]; then
    _kael_last_tab=''
    _kael_menu
  else
    typeset -g _kael_last_tab=$BUFFER
  fi
  return 0
}

zle -N kael-tab _kael_tab
bindkey '^I' kael-tab

# ZLE counts character offsets, the grid counts terminal cells.
_kael_fallback_icon() {
  local name=$1
  if [[ $2 == dir ]]; then REPLY=; return; fi
  case ${name:l} in
    *.lua) REPLY= ;; *.py) REPLY= ;; *.(cpp|cc|cxx|hpp)) REPLY= ;;
    *.(c|h)) REPLY= ;; *.(yaml|yml)) REPLY= ;; *.md) REPLY= ;;
    *.(sh|bash|zsh)) REPLY= ;; *.rs) REPLY= ;; *.(js|ts)) REPLY= ;;
    *.(json|toml|ini|conf)) REPLY= ;; *.(jpeg|jpg|png|webp|svg)) REPLY= ;;
    *.(gz|xz|zip|tar|7z)) REPLY= ;; *) REPLY= ;;
  esac
}

# Read the generated Kael flavor once, without spawning a parser on each Tab.
# The private-use glyphs have already been fitted by build-yazi-icons.py.
_kael_load_icons() {
  emulate -L zsh
  typeset -gA _kael_icons
  local variant=dark
  case ${COLORFGBG##*;} in 7|15) variant=light ;; esac
  local theme="${XDG_CONFIG_HOME:-$HOME/.config}/yazi/flavors/kael-icons-$variant.yazi/flavor.toml"
  [[ -r $theme ]] || return 0
  local group line key
  local -a match
  local rule='^  \{ (name|if) = "([^"]+)", text = "(.)", fg = "(#[[:xdigit:]]{6})" \},$'
  for line in "${(@f)$(<"$theme")}"; do
    case $line in
      'dirs = ['|'files = ['|'exts = ['|'conds = [') group=${line%% *} ;;
      ']') group='' ;;
      *)
        if [[ -n $group && $line =~ $rule ]]; then
          key=$group:${match[2]:l}
          _kael_icons[$key]="$match[3]$match[4]"
        fi ;;
    esac
  done
}

# Both native compsys and the ZLE panel use the same glyph and spacing.
_kael_file_icon() {
  (( ${+_kael_icons} )) || _kael_load_icons
  local name=${1:t} type=$2 spec ext
  name=${name:l}
  if [[ $type == dir ]]; then
    local fallback=conds:dir
    [[ $3 == selected ]] && fallback='conds:dir & hovered'
    spec=${_kael_icons[dirs:$name]:-${_kael_icons[$fallback]}}
  else
    spec=${_kael_icons[files:$name]}
    ext=$name
    while [[ -z $spec && $ext == *.* ]]; do
      ext=${ext#*.}
      spec=${_kael_icons[exts:$ext]}
    done
    [[ -n $spec ]] || spec=${_kael_icons[conds:!dir]}
  fi
  if [[ -n $spec ]]; then
    REPLY=$spec[1]
    iconStyle="fg=${spec[2,-1]}"
  else
    iconStyle=''
    _kael_fallback_icon "$name" "$type"
  fi
}

_kael_draw_icon() {
  local REPLY iconStyle
  _kael_file_icon "$@"
  _kael_span "$REPLY" "$iconStyle"
  POSTDISPLAY+='  '
}

# _path_files asks _list_files for display strings just before compadd.
# Use -d only for display. Zsh still quotes, matches and inserts the raw path.
if (( ! $+functions[_kael_original_list_files] )) && autoload +X -Uz _list_files &&
    functions -c _list_files _kael_original_list_files; then
  # complist omits LIST_TYPES suffixes from column offsets when redrawing
  # -d labels. Include the slash in the measured label instead.
  unsetopt LIST_TYPES
  _list_files() {
    _kael_original_list_files "$@" && return 0
    local REPLY iconStyle entry file prefix=${(Q)2}
    for entry in "${(@PQ)1}"; do
      file=${prefix:+$prefix/}$entry
      if [[ -d $file ]]; then
        _kael_file_icon "$entry" dir
      else
        _kael_file_icon "$entry" file
      fi
      if [[ -L $file ]]; then entry+='@'
      elif [[ -d $file ]]; then entry=${entry%/}/
      elif [[ -p $file ]]; then entry+='|'
      elif [[ -S $file ]]; then entry+='='
      elif [[ -f $file && -x $file ]]; then entry+='*'
      fi
      listfiles+=("$REPLY  $entry")
    done
    (( $#listfiles )) || return 1
    listopts=(-d listfiles -o match)
  }
fi

_kael_help() {
  local REPLY hint
  local -i w=$(( COLUMNS > 53 ? 48 : COLUMNS-5 )) lines=0
  local -a hints=(
    '↑ ↓  Tab    切换候选' 'Enter       填入命令行' 'Esc / Backspace  恢复输入'
    'Ctrl+F      切换模糊匹配' 'Ctrl+U      清空筛选' 'Ctrl+/      切换预览'
    'Ctrl+Y      复制候选' 'Ctrl+R      刷新候选' 'Home End    首项 / 末项'
    '← →         上级 / 进入目录' '?           关闭帮助'
  )
  (( multi )) && hints=('Ctrl+Space  标记 / 取消' "${hints[@]}")
  region_highlight=("${oldStyles[@]}")
  POSTDISPLAY=$'\n  '
  _kael_rule $(( w-7 ))
  _kael_span "╭─ 帮助 $REPLY╮" $edge
  for hint in "${hints[@]}"; do
    (( ++lines > LINES - 5 )) && break
    _kael_span $'\n  │ ' $edge
    _kael_fit "$hint" $((w-2))
    _kael_span "$REPLY" $mint
    _kael_span ' │' $edge
  done
  _kael_rule $w
  _kael_span $'\n  ╰'"$REPLY╯" $edge
  zle -R
}

_kael_label() {
  local text=$1 shade=$2
  local -i i j=1 start=1
  if [[ $shade == "$selected" || -z $query ]]; then
    _kael_span "$text" "$shade"
    return
  fi
  # Highlight only the characters participating in a subsequence match.
  for (( i=1; i<=$#text && j<=$#query; i++ )); do
    if [[ ${text[i]:l} == "${query[j]:l}" ]]; then
      (( i > start )) && _kael_span "${text[start,i-1]}" "$shade"
      _kael_span "$text[i]" $gold
      start=i+1
      (( j++ ))
    fi
  done
  _kael_span "${text[start,-1]}" "$shade"
}

_kael_draw() {
  local REPLY text title=$kind item desc line shade section='' attr badge part
  local -i max=$(( COLUMNS - 5 )) i rows=$#items left right=0 widest=0 len n
  local -i rich=$(( COLUMNS >= 40 )) extra=$(( COLUMNS >= 100 )) icon=0 tag=0 info=0
  local count="$index/$#items"
  [[ $kind == 远程 ]] && title=设备路径
  if (( rich )); then
    [[ $kind == (目录|文件|变更|路径|远程) ]] && icon=3
    [[ $kind == (变更|设备) ]] && tag=2
    [[ $kind == (主机|命令|参数|子命令|设备|提交|暂存|分支|变更|设备命令|远程) ]] && info=1
    (( $#marks )) && count="已选 $#marks  $count"
    (( fuzzy )) || title+=' · 前缀'
  fi
  if (( previewMode != 0 && ( COLUMNS >= 70 || (previewMode == 1 && max >= 48) ) )); then
    case $kind in
      分支) section=最近提交 ;;
      目录|文件|路径|变更) section=预览 ;;
      提交|暂存) section=提交详情 ;;
      远程) section=设备信息 ;;
    esac
  fi
  [[ -n $section && $rows -lt 4 ]] && rows=4
  [[ $kind == 远程 && -n $section && $rows -lt 6 ]] && rows=6
  (( rows > 8 )) && rows=8
  (( rows > LINES - 5 )) && rows=$(( LINES - 5 ))
  pageSize=rows
  (( previewOffset + rows > $#preview )) && previewOffset=$(( $#preview > rows ? $#preview - rows : 0 ))
  (( index < top )) && top=index
  (( index >= top+rows )) && top=index-rows+1
  (( top > 1 && top+rows-1 > $#items )) && top=$(( $#items>rows ? $#items-rows+1 : 1 ))
  for item in "${(@)items[top,top+rows-1]}"; do
    _kael_mark_directory "$item"
    len=$(( ${(m)#item} + ${+dirs[$item]} ))
    (( len > widest )) && widest=len
  done
  left=$(( widest + 4 + icon + tag + (info ? (extra ? 34 : 22) : 0) ))
  (( left < 24 )) && left=24
  (( left > max )) && left=max
  (( left > 76 )) && left=76
  if [[ -n $section ]]; then
    (( left > max*55/100 )) && left=max*55/100
    [[ $kind == 远程 && $left -gt $(( max - 32 )) ]] && left=$(( max - 32 ))
    right=$(( max - left - 1 ))
    (( right > (extra ? 52 : 36) )) && right=$((extra ? 52 : 36))
  fi
  region_highlight=("${oldStyles[@]}")
  POSTDISPLAY=$'\n  '
  _kael_span '╭─ ' $edge
  _kael_span "$title" $mint
  n=$(( left - ${(m)#title} - ${(m)#count} - 6 ))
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
    if [[ -z $item ]]; then
      POSTDISPLAY+=${(r:left:: :)item}
    else
      part="$base$item"
      badge=$badges[$item]
      shade=''
      if (( top+i == index )); then
        if (( ${marks[(Ie)$part]} )); then _kael_span ' ›✓' $mint
        else _kael_span ' › ' $active; fi
        shade=$selected
      elif (( ${marks[(Ie)$part]} )); then
        _kael_span ' ✓ ' $mint
      else
        POSTDISPLAY+='   '
      fi
      if (( tag )); then
        attr=$gold
        if [[ $kind == 设备 ]]; then
          if [[ $badge == device ]]; then badge=●; attr=$mint
          else badge=○; attr=$muted; fi
        else
          [[ $badge == A ]] && attr=$mint
          [[ $badge == D ]] && attr=fg=red
        fi
        _kael_span "$badge " $attr
      fi
      if (( icon )); then
        if (( ${+dirs[$item]} )); then
          if (( top+i == index )); then
            _kael_draw_icon "$item" dir selected
          else
            _kael_draw_icon "$item" dir
          fi
        else
          _kael_draw_icon "$item" file
        fi
      fi
      text=${(V)item}
      if (( ${+dirs[$item]} )); then
        text+=/
        [[ -n $shade ]] || shade=$mint
      fi
      n=$(( left-4-icon-tag ))
      desc=$descriptions[$item]
      if [[ $kind == 命令 ]]; then desc=${_kael_descriptions[$item]:-${_kael_phrases[$item]}}; fi
      [[ $kind == 设备命令 ]] && desc=${_kael_descriptions[$item]:-设备命令}
      if (( extra )) && [[ -n $details[$item] ]]; then desc+="  $details[$item]"; fi
      len=$n
      if (( info && n >= 19 )); then
        len=$(( widest < n-11 ? widest : n-11 ))
      fi
      if [[ $text == */* ]] && (( ${(m)#text} > len )); then
        # Preserve the basename or branch suffix when the path doesn't fit.
        text="…${(ml:len-1:)text}"
      fi
      _kael_fit "$text" $len
      text=${REPLY%%[ ]#}
      _kael_label "$text" "$shade"
      POSTDISPLAY+=${REPLY[$#text+1,-1]}
      if (( len < n )); then
        _kael_fit "${(V)desc}" $((n-len-2))
        _kael_span "  $REPLY" $muted
      fi
      POSTDISPLAY+=' '
    fi
    if (( right )); then
      _kael_span '│' $edge
      line=${preview[previewOffset+i+1]-}
      shade=$muted
      POSTDISPLAY+=' '
      n=$(( right-2 ))
      if [[ $section == 预览 && -n $line && -n ${dirs[$items[index]]-} && $line != (空|暂无预览) ]]; then
        if [[ $line == */ ]]; then
          _kael_draw_icon "${line%/}" dir
          shade=$mint
        else
          _kael_draw_icon "$line" file
        fi
        (( n-=3 ))
      fi
      _kael_fit "${(V)line}" $n
      _kael_span "$REPLY " $shade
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

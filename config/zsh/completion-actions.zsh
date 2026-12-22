# Only mark literal paths. Keep the original selection order across filters.
_kael_toggle_mark() {
  (( multi && $#items )) || return 0
  local value="$base$items[index]"
  local -i pos=${marks[(Ie)$value]}
  if (( pos )); then
    marks[pos]=()
  else
    marks+=("$value")
    (( index < $#items )) && (( ++index ))
  fi
}

_kael_copy() {
  local value="$base$items[index]"
  (( $#items )) || return 0
  CUTBUFFER=$value
  local -a copy
  if [[ -n $WAYLAND_DISPLAY ]] && (( $+commands[wl-copy] )); then
    copy=(wl-copy)
  elif [[ -n $DISPLAY ]] && (( $+commands[xclip] )); then
    copy=(xclip -selection clipboard)
  elif [[ -n $TMUX ]] && (( $+commands[tmux] )); then
    copy=(tmux load-buffer -)
  fi
  notice='已复制到 ZLE'
  if (( $#copy )) && print -rn -- "$value" | command timeout 0.5 "${copy[@]}" >/dev/null 2>&1; then
    notice='已复制'
  fi
}

_kael_preview() {
  local -a reply
  local item=$items[index] mode=文件 target=$folder$items[index]
  case $kind in
    分支)
      mode=提交
      case $badges[$item] in
        远程分支) target=refs/remotes/$details[$item] ;;
        标签) target=refs/tags/$item ;;
        路径) mode=文件 ;;
        *) target=refs/heads/$item ;;
      esac ;;
    暂存|提交) mode=详情; target=$item ;;
    远程) mode=属性; target=$base$item ;;
    *) (( ${+dirs[$item]} )) && mode=目录 ;;
  esac
  if [[ $mode == 属性 ]]; then
    _kael_cache_read "$mode" "$target"
  else
    _kael_request "$target" "$mode"
  fi
  case $? in
    0) preview=("${reply[@]}") ;;
    2) return 1 ;;
    *) preview=('暂无预览') ;;
  esac
  [[ -n $preview[1] || $#preview -gt 1 ]] || preview=('空')
}

_kael_choose() {
  local choice=$items[index] value
  if (( $#marks )); then
    local -a quoted
    for value in "${marks[@]}"; do
      [[ $value == -* ]] && value=./$value
      if [[ $value == '~/'* ]]; then
        value=${value#\~/}
        quoted+=("~/"${(q)value})
      else
        quoted+=("${(q)value}")
      fi
    done
    LBUFFER=$before${(j: :)quoted}' '
    return 0
  fi
  [[ -n $choice ]] || return 0
  case $kind in
    命令|设备|主机|分支|目录) _kael_note "$kind" "$choice" ;;
  esac
  if [[ $kind == 命令 && -n $_kael_phrases[$choice] ]]; then
    LBUFFER=$before$choice' '
    return 0
  fi
  _kael_mark_directory "$choice"
  if [[ -z $base && $choice == -* && $kind == (目录|文件|远程|路径|变更) ]]; then
    base=./
  fi
  if (( ${+dirs[$choice]} )); then
    if [[ $kind == 远程 && $sub == push && $base$choice == /* ]]; then
      local -aU recent=("$deviceKey|$base$choice" "${_kael_recent_dirs[@]}")
      _kael_recent_dirs=("${(@)recent[1,8]}")
    fi
    choice+=/
  fi
  _kael_insert "$base$choice"
}

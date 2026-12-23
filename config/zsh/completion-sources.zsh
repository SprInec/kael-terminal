# Context classification and offline descriptions. Only fixed command
# combinations may expand to more than one shell word.
typeset -gA _kael_phrases=(
  'git checkout' 切换分支或恢复路径 'git switch' 切换分支 'git status' 查看仓库状态
  'git commit' 创建提交 'git add' 暂存文件 'git log' 浏览历史 'git diff' 查看差异
  'adb devices' 列出设备 'adb shell' 设备终端 'adb push' 上传文件 'adb pull' 下载文件
  'docker ps' 查看容器 'tmux attach' 连接会话
)
typeset -gA _kael_hits _kael_when _kael_cache _kael_expiry
typeset -g _kael_history_event=''
typeset -ga _kael_recent_dirs

_kael_labels() {
  local pair name
  for pair in "$@"; do
    name=${pair%%:*}
    all+=("$name")
    descriptions[$name]=${pair#*:}
  done
}

_kael_catalog() {
  if [[ $kind == 参数 ]]; then
    case $cmd in
      git)
        case $sub in
          log|show) _kael_labels --oneline:单行显示提交 --graph:显示分支关系 --all:包含所有引用 --stat:文件变更统计 --author=:按作者筛选 --since=:起始时间 --until=:结束时间 --decorate:显示引用名 --pretty=:格式化输出 --patch:显示补丁 --name-only:只列文件名 --no-merges:跳过合并提交 -n:限制提交数 ;;
          switch|checkout) _kael_labels --detach:分离头指针 --track:跟踪上游 --orphan:创建孤立分支 --merge:合并本地改动 -q:安静模式
            [[ $sub == switch ]] && _kael_labels -c:创建分支 --create:创建分支 || _kael_labels -b:创建分支 ;;
          add) _kael_labels --all:暂存所有变更 --patch:逐块暂存 --update:仅更新已跟踪文件 --dry-run:预览操作 --intent-to-add:记录待添加路径 ;;
          restore) _kael_labels --staged:恢复暂存区 --worktree:恢复工作区 --source=:指定来源 --patch:逐块恢复 ;;
          status) _kael_labels --short:简短格式 --branch:分支状态 --porcelain:机器可读格式 --ignored:包含忽略文件 ;;
          diff) _kael_labels --staged:查看已暂存差异 --stat:变更统计 --name-only:仅文件名 --color-words:逐词着色 ;;
          '') _kael_labels --version:版本 --help:命令帮助 -C:指定仓库目录 -c:临时配置 ;;
          *) return 1 ;;
        esac ;;
      ssh) _kael_labels -p:连接端口 -l:登录用户 -i:私钥文件 -F:配置文件 -J:跳板主机 -L:本地转发 -R:远程转发 -D:动态转发 -o:连接选项 -N:仅转发 -T:禁用伪终端 -v:调试输出 -t:分配伪终端 -A:转发认证代理 -C:启用压缩 ;;
      adb)
        case $sub in
          devices) _kael_labels -l:显示设备详情 ;;
          push) _kael_labels --sync:仅上传更新文件 ;;
          pull) _kael_labels -a:保留时间和权限 ;;
          shell) _kael_labels -T:禁用伪终端 -t:分配伪终端 -n:禁用标准输入 -x:禁用退出码传递 ;;
          *) _kael_labels -s:选择设备序列号 -t:选择传输编号 -d:使用USB设备 -e:使用网络设备 -H:服务地址 -P:服务端口 --version:版本 --help:帮助 ;;
        esac ;;
      docker)
        case $sub in
          run|create) _kael_labels --name:容器名称 --rm:退出时删除容器 --volume:挂载目录 --publish:映射端口 --env:环境变量 --network:容器网络 --interactive:保持输入 --tty:分配终端 --detach:后台运行 ;;
          ps) _kael_labels --all:所有容器 --quiet:仅显示编号 --filter:筛选条件 --format:输出格式 ;;
          build) _kael_labels --tag:镜像标签 --file:构建文件 --no-cache:禁用缓存 --build-arg:构建参数 ;;
          *) _kael_labels --help:帮助 --version:版本 --context:指定上下文 --host:服务地址 ;;
        esac ;;
      tmux) _kael_labels -L:套接字名称 -S:套接字路径 -f:指定配置 -V:版本 -u:启用UTF8 -2:使用256色 ;;
      kael) _kael_labels --keys:快捷键设置 --list:列出命令 --json:输出JSON --help-for:查询命令帮助 --help:显示帮助 ;;
      *) return 1 ;;
    esac
  else
    case $cmd in
      git) _kael_labels add:暂存文件 branch:管理分支 checkout:切换分支或路径 clone:克隆仓库 commit:创建提交 diff:查看差异 fetch:获取远端更新 log:查看历史 merge:合并分支 pull:拉取更新 push:推送提交 rebase:变基 remote:管理远端 reset:重置状态 restore:恢复文件 show:查看提交 stash:管理暂存记录 status:查看状态 switch:切换分支 tag:管理标签 worktree:管理工作树 ;;
      adb) _kael_labels devices:列出设备 shell:设备终端 push:上传文件 pull:下载文件 connect:网络连接 disconnect:断开连接 install:安装应用 uninstall:卸载应用 logcat:查看日志 forward:端口转发 reverse:反向转发 reboot:重启设备 version:版本 help:帮助 ;;
      docker) _kael_labels ps:查看容器 images:查看镜像 run:运行容器 exec:容器内执行 build:构建镜像 logs:查看日志 compose:管理多容器应用 pull:拉取镜像 stop:停止容器 inspect:查看详情 ;;
      tmux) _kael_labels attach:连接会话 new-session:新建会话 list-sessions:列出会话 new-window:新建窗口 split-window:分割窗格 list-panes:列出窗格 switch-client:切换会话 source-file:加载配置 ;;
      ouch)
        _kael_labels compress:压缩文件或目录 decompress:解压文件 list:查看压缩包内容 help:查看帮助
        [[ -n $sub ]] || _kael_labels c:压缩文件或目录 d:解压文件 l:查看压缩包内容 ls:查看压缩包内容 ;;
      kael) _kael_labels git:Git手册 adb:设备命令 ssh:远程登录 tmux:会话管理 zsh:Shell帮助 gitoui:提交浏览 codex:编程助手 ;;
    esac
  fi
  return 0
}

_kael_context() {
  [[ -z $RBUFFER && -n $LBUFFER && $LBUFFER != *[\;\|\&\<\>\$\`\'\"\(\)\*\?\[\]]* ]] || return 1
  local -a tokens=("${(@z)LBUFFER}")
  [[ $LBUFFER == *' ' && $LBUFFER != *\\' ' ]] && tokens+=('')
  (( $#tokens )) || return 1
  local raw=$tokens[-1]
  [[ $raw != *\\ && $LBUFFER == *"$raw" ]] || return 1
  before=${LBUFFER%"$raw"}
  query=${(Q)raw}
  cmd=$tokens[1]
  if (( $#tokens == 1 )); then
    [[ -n $query && $query != */* && $query != [-~]* ]] || return 1
    kind=命令
    return
  fi
  shift tokens
  tokens[-1]=()
  if [[ $cmd == adb ]]; then
    while [[ $tokens[1] == -* ]]; do
      case $tokens[1] in
        -s|-t|-H|-P)
          if (( $#tokens == 1 )); then
            [[ $tokens[1] == -s ]] || return 1
            kind=设备
            return
          fi
          device+=("$tokens[1]" "${(Q)tokens[2]}"); shift 2 tokens ;;
        -d|-e) device+=("$tokens[1]"); shift tokens ;;
        *) return 1 ;;
      esac
    done
    deviceKey="${ANDROID_SERIAL-}:${ADB_SERVER_SOCKET-}:${(j: :)device}"
  fi
  sub=$tokens[1]
  if [[ $query == -* && ! ${tokens[(r)--]} ]]; then
    [[ $cmd == (git|ssh|adb|docker|tmux|kael) ]] || { kind=补全; return 0; }
    kind=参数
    return
  fi
  if [[ $cmd == (git|adb|docker|tmux|kael|ouch) && $#tokens == 0 ]] ||
     [[ $cmd == ouch && $sub == help && $#tokens == 1 ]]; then
    kind=子命令
    return
  fi
  case $cmd in
    ssh)
      while (( $#tokens )); do
        case $tokens[1] in
          -[BbcDEeFIiJLlmOopQRSWw])
            (( $#tokens > 1 )) || return 1
            [[ $tokens[1] == -F ]] && sshConfig=${(Q)tokens[2]}
            shift 2 tokens ;;
          -*) shift tokens ;;
          *) return 1 ;;
        esac
      done
      if [[ $query == *@* ]]; then
        local user=${query%@*}
        before+=${(q)user}@
        query=${query##*@}
      fi
      kind=主机
      return ;;
    cd|pushd) (( $#tokens == 0 )) || return 1; kind=目录 ;;
    ls|eza|cat|bat|less|vim|nvim|head|tail|cp|mv|file)
      kind=文件
      [[ $cmd == (cp|mv|cat|ls|eza|file) ]] && multi=1 ;;
    git)
      gitMode=$sub
      case $sub in
        switch|checkout)
          kind=分支
          [[ $tokens[-1] == (-c|-C|-b|-B|--create|--orphan) ]] && return 1
          if [[ $sub == checkout && ( ${tokens[(r)--]} || $#tokens -gt 1 && $tokens[-1] != -* ) ]]; then
            gitMode=paths; kind=路径
          fi ;;
        add|restore)
          kind=变更; multi=1
          [[ $sub == restore && ( ${tokens[(r)--staged]} || ${tokens[(r)-S]} ) ]] && gitMode=staged ;;
        show) kind=提交 ;;
        stash) [[ $tokens[2] == (apply|pop|show|drop) ]] || return 1; kind=暂存 ;;
        *) return 1 ;;
      esac
      return 0 ;;
    adb)
      shift tokens
      case $sub in
        shell)
          while [[ $tokens[1] == -* ]]; do shift tokens; done
          if (( ! $#tokens )) && [[ $query != */* ]]; then kind=设备命令; return; fi
          kind=远程 ;;
        pull|push)
          while [[ $tokens[1] == -* ]]; do
            [[ $tokens[1] == -z ]] && shift tokens
            (( $#tokens )) && shift tokens
          done
          if [[ ($sub == pull && $#tokens == 0) || ($sub == push && $#tokens -gt 0) ]]; then
            kind=远程
          else
            kind=文件
            [[ $sub == push ]] && multi=1
          fi ;;
        *) return 1 ;;
      esac ;;
    *) kind=补全; return 0 ;;
  esac
  [[ $query != '~'* || $raw == '~/'* ]] || return 1
  if [[ $query == */* ]]; then
    base=${query%/*}/
    query=${query##*/}
  fi
  return 0
}

# Rank only actual candidates; history is never used as an insertion source.
# No extra history database. Bound the initial scan and then read just new events.
_kael_note() {
  local k="$1:$2"
  # Keep literal names out of arithmetic subscripts.
  local -i hits=${_kael_hits[$k]:-0}
  _kael_hits[$k]=$(( hits + 1 ))
  _kael_when[$k]=$(( ++_kael_clock ))
  return 0
}

_kael_history() {
  local -i num=$(( HISTCMD - 1 )) start=$(( _kael_history_event + 1 ))
  (( start > num )) && return 0
  (( start < num - 299 )) && start=num-299
  local -a h
  local line
  for (( ;start<=num;start++ )); do
    line=$history[$start]
    [[ -n $line && $#line -lt 1024 ]] || continue
    h=("${(@z)line}")
    (( $#h )) || continue
    _kael_note 命令 "$h[1]"
    case $h[1] in
      ssh) [[ -n $h[2] && $h[2] != -* ]] && _kael_note 主机 "${h[2]##*@}" ;;
      adb) [[ $h[2] == -s && -n $h[3] ]] && _kael_note 设备 "$h[3]" ;;
      git) [[ $h[2] == (switch|checkout) && $h[3] != -* && -n $h[3] ]] && _kael_note 分支 "$h[3]" ;;
    esac
  done
  _kael_history_event=$num
}

_kael_prioritize() {
  local key name
  local -a weights preferred
  local -i age score
  for key in "${(@k)_kael_hits[(I)$kind:*]}"; do
    name=${key#*:}
    age=$(( _kael_clock - ${_kael_when[$key]} ))
    score=$(( 100 * ${_kael_hits[$key]} + 500 / (age + 1) ))
    weights+=("$score:$name")
  done
  preferred=("${(@On)weights}")
  preferred=("${(@)preferred#*:}" "${priority[@]}")
  local -aU ranked
  for name in "${preferred[@]}"; do
    [[ -n $name && ${all[(Ie)$name]} -gt 0 ]] && ranked+=("$name")
  done
  all=("${ranked[@]}" "${all[@]}")
}

_kael_cache_read() {
  local cacheKey="$deviceKey:$1:$2" expired
  if (( ! refresh && ${_kael_expiry[$cacheKey]:-0} > EPOCHREALTIME )); then
    reply=("${(@f)_kael_cache[$cacheKey]}")
    return
  fi
  _kael_request "$2" "$1" || return $?
  local -A live expiry
  for expired in "${(@k)_kael_expiry}"; do
    if (( ${_kael_expiry[$expired]} > EPOCHREALTIME )); then
      live[$expired]=${_kael_cache[$expired]}
      expiry[$expired]=${_kael_expiry[$expired]}
    fi
  done
  _kael_cache=("${(@kv)live}")
  _kael_expiry=("${(@kv)expiry}")
  _kael_cache[$cacheKey]=${(F)reply}
  _kael_expiry[$cacheKey]=$(( EPOCHREALTIME + 2 ))
}

_kael_candidates() {
  local -a reply fields priority
  local entry name root
  all=() dirs=() descriptions=() badges=() details=()
  folder=${base:-./}
  [[ $folder == '~/'* ]] && folder=$HOME/${folder#\~/}
  case $kind in
    命令)
      all=(${(k)commands} ${(k)aliases} ${(k)builtins} ${(k)functions})
      all=("${(@on)all:#_*}") ;;
    子命令|参数) _kael_catalog || return 1 ;;
    补全)
      local -a _kael_native_list
      [[ -z $functions[compadd] && $query != */* && $query != *\\* ]] || return 1
      zle kael-collect
      (( $#_kael_native_list )) || return 2
      all=("${(@on)_kael_native_list}") ;;
    文件|目录)
      setopt localoptions
      [[ $query == .* ]] && setopt globdots
      if [[ $kind == 目录 ]]; then
        all=("$folder"*(N-/:t))
        if (( $+commands[zoxide] && $#all > 1 )); then
          root=${folder:A}
          for entry in "${(@f)$(command timeout 0.08 zoxide query -l 2>/dev/null | command head -100)}"; do
            [[ -n $entry && $entry:h == $root ]] && priority+=("$entry:t")
          done
        fi
      else
        all=("$folder"*(N:t))
      fi
      ;;
    *)
      case $kind in
        远程)
          local mode=远程
          [[ $query == .* ]] && mode=隐藏
          _kael_cache_read "$mode" "$folder" || return $?
          if [[ -z $base && $sub == push ]]; then
            for entry in "${_kael_recent_dirs[@]}"; do
              [[ $entry == "$deviceKey|"* ]] || continue
              name=${entry#"$deviceKey|"}
              all+=("$name")
              descriptions[$name]=最近目标
              dirs[$name]=1
            done
          fi ;;
        设备|设备命令) _kael_cache_read "$kind" '' || return $? ;;
        主机) _kael_request "$sshConfig" 主机 || return $? ;;
        *) _kael_request "$gitMode" git || return $? ;;
      esac
      for entry in "${reply[@]}"; do
        [[ -n $entry ]] || continue
        fields=("${(@ps:\t:)entry}")
        name=$fields[1]
        if [[ $kind == 远程 && $name == */ ]]; then
          name=${name%/}
          dirs[$name]=1
        fi
        [[ -n $name ]] && (( ! ${+badges[$name]} )) || continue
        [[ $kind == 设备 && $fields[3] == device ]] && priority+=("$name")
        all+=("$name")
        descriptions[$name]=$fields[2]
        badges[$name]=$fields[3]
        details[$name]=$fields[4]
      done ;;
  esac
  _kael_history
  case $kind in
    命令|设备|主机|分支|目录) _kael_prioritize ;;
  esac
  return 0
}

# Use zsh array pattern matching for the large buckets; never evaluate input.
_kael_filter() {
  local pattern=${(b)query} ch subseq='' name
  local -aU found
  prefixCount=0
  if [[ -z $query ]]; then
    items=("${all[@]}")
  else
    found=("${(@M)all:#${~pattern}}" "${(@M)all:#${~pattern}*}")
    prefixCount=$#found
    if [[ $kind != 远程 && $kind != 参数 && $kind != 设备 ]]; then
      found+=("${(@M)all:#(#i)${~pattern}*}")
      (( prefixCount )) || prefixCount=$#found
    fi
    if (( fuzzy && $#query < 80 )); then
      if [[ $kind == 命令 && $found[1] != "$query" ]]; then
        case $query in
          gco) found=('git checkout' "${found[@]}"); prefixCount=1 ;;
          ssag) (( ${all[(Ie)ssh-agent]} )) && { found=(ssh-agent "${found[@]}"); prefixCount=1; } ;;
        esac
      fi
      for ch in "${(@s::)query}"; do subseq+="*${(b)ch}"; done
      if [[ $kind == 命令 && $#query -ge 3 && $#found == 0 ]]; then
        for name in "${(@k)_kael_phrases}"; do
          [[ $name == (#i)${~subseq}* ]] && found+=("$name")
        done
      fi
      if [[ $kind == (远程|设备|参数) ]]; then
        found+=("${(@M)all:#*${~pattern}*}" "${(@M)all:#${~subseq}*}")
      else
        found+=("${(@M)all:#(#i)*${~pattern}*}" "${(@M)all:#(#i)${~subseq}*}")
      fi
    fi
    items=("${found[@]}")
  fi
  index=1
  top=1
}

# For other commands, ask compsys for the actual matches. Take over only
# simple lists where every match was captured, without hidden prefixes or
# suffixes. Special completions keep their original compstate and insertion.
_kael_collect_add() {
  local -a _kael_values
  if [[ -z $IPREFIX$ISUFFIX && $PREFIX == "$_kael_prefix" ]] &&
      [[ -z ${argv[(r)-[AODPSpsq]*]} ]]; then
    builtin compadd -A _kael_values "$@" 2>/dev/null
    _kael_captured+=("${_kael_values[@]}")
  fi
  builtin compadd "$@"
}

_kael_collect_native() {
  local _kael_prefix=$PREFIX
  local -aU _kael_captured
  local -i _kael_ret
  functions -c _kael_collect_add compadd || return 1
  {
    _main_complete
    _kael_ret=$?
  } always {
    unfunction compadd
  }
  if (( $#_kael_captured > 1 && $#_kael_captured == compstate[nmatches] )); then
    _kael_native_list=("${_kael_captured[@]}")
    compstate[insert]=''
    compstate[list]=''
    return 0
  fi
  return $_kael_ret
}
zle -C kael-collect .complete-word _kael_collect_native

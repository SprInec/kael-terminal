use super::*;
use crate::git::CommitHash;
use std::collections::{BTreeMap, HashSet};
use workspace::Filter;

const TABS: [Action; 4] = [Branches, Reflog, Stashes, Trees];

#[derive(Debug, Clone, Default)]
pub(super) struct Item {
    pub label: String,
    pub name: String,
    pub hash: String,
    pub note: String,
    pub color: Option<Color>,
    pub folder: bool,
    pub protected: bool,
}

#[derive(Debug)]
pub(super) enum Results {
    Records(Vec<Item>),
    Search(Option<HashSet<String>>),
}
#[derive(Debug)]
pub(super) struct Explorer {
    pub mode: Action,
    pub all: Vec<Item>,
    pub visible: Vec<usize>,
    pub editing: bool,
    pub error: String,
    pub folder: String,
    pub(super) pending: Option<Receiver<Result<Results, String>>>,
    pub first_parent: bool,
}
impl Explorer {
    fn new(mode: Action) -> Self {
        Self {
            mode,
            all: vec![],
            visible: vec![],
            editing: mode == Smart,
            error: String::new(),
            folder: String::new(),
            pending: None,
            first_parent: true,
        }
    }
    fn filter(&mut self, q: &str) {
        let q = q.to_lowercase();
        self.visible = self
            .all
            .iter()
            .enumerate()
            .filter(|(_, v)| {
                q.is_empty()
                    || v.label.to_lowercase().contains(&q)
                    || v.hash.contains(&q)
                    || v.note.to_lowercase().contains(&q)
            })
            .map(|(i, _)| i)
            .collect();
    }
    pub fn selected(&self, i: usize) -> Option<&Item> {
        self.visible.get(i).and_then(|&idx| self.all.get(idx))
    }
}

fn lines(root: &Path, args: &[&str]) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&data::git(root, args)?).into_owned())
}

fn records(root: &Path, mode: Action, target: &str, folder: &str) -> Result<Vec<Item>, String> {
    let mut result = vec![];
    match mode {
        Branches => {
            let merged = lines(
                root,
                &[
                    "for-each-ref",
                    "--merged=HEAD",
                    "--format=%(refname)",
                    "refs/heads",
                    "refs/remotes",
                ],
            )
            .unwrap_or_default();
            let merged: HashSet<_> = merged.lines().collect();
            let format = concat!(
                "--format=%(HEAD)%09%(refname)%09%(objectname)%09",
                "%(upstream:track,nobracket)%09%(committerdate:short)%09",
                "%(authorname)%09%(committerdate:unix)%09%(symref)"
            );
            let branches = lines(
                root,
                &[
                    "for-each-ref",
                    "--sort=-committerdate",
                    "--sort=-HEAD",
                    format,
                    "refs/heads",
                    "refs/remotes",
                ],
            )?;
            for line in branches.lines() {
                let p: Vec<_> = line.split('\t').collect();
                if p.len() != 8 || !p[7].is_empty() {
                    continue;
                }
                let local = p[1].starts_with("refs/heads/");
                let Some(name) = p[1]
                    .strip_prefix("refs/heads/")
                    .or_else(|| p[1].strip_prefix("refs/remotes/"))
                else {
                    continue;
                };
                let current = p[0] == "*";
                let status = if current {
                    "HEAD"
                } else if merged.contains(p[1]) {
                    "merged"
                } else if p[6]
                    .parse::<i64>()
                    .is_ok_and(|t| chrono::Local::now().timestamp() - t > 90 * 86400)
                {
                    "stale"
                } else {
                    ""
                };
                let color = if local {
                    stable(name)
                } else {
                    stable(name.split_once('/').map_or(name, |(_, b)| b))
                };
                result.push(Item {
                    label: format!(
                        "{} {name}",
                        if current {
                            "●"
                        } else if local {
                            ""
                        } else {
                            "↗"
                        }
                    ),
                    name: name.into(),
                    hash: p[2].into(),
                    note: format!("{status}  {}  {}  {}", p[3], p[4], p[5]),
                    protected: current || !local,
                    color: Some(color),
                    ..Default::default()
                });
            }
        }
        Reflog | Stashes => {
            let args = if mode == Reflog {
                vec![
                    "reflog",
                    "show",
                    "--max-count=2000",
                    "--format=%H%x09%gd%x09%gs",
                    "HEAD",
                ]
            } else {
                vec!["stash", "list", "--format=%H%x09%gd%x09%gs"]
            };
            for line in lines(root, &args)?.lines() {
                let mut p = line.splitn(3, '\t');
                let (Some(hash), Some(name), Some(msg)) = (p.next(), p.next(), p.next()) else {
                    continue;
                };
                result.push(Item {
                    label: format!("{name}   {msg}"),
                    name: name.into(),
                    hash: hash.into(),
                    note: hash.chars().take(8).collect(),
                    color: Some(if msg.starts_with("reset") { GOLD } else { TEXT }),
                    ..Default::default()
                });
            }
        }
        Trees => {
            let here = root.canonicalize().map_err(|e| e.to_string())?;
            // Git before 2.35 lacks worktree list -z. Porcelain quotes
            // ambiguous paths on those versions, so reject them explicitly.
            let (bytes, legacy) = match data::git(root, &["worktree", "list", "--porcelain", "-z"])
            {
                Ok(bytes) => (bytes, false),
                Err(_) => (
                    data::git(
                        root,
                        &[
                            "-c",
                            "core.quotePath=false",
                            "worktree",
                            "list",
                            "--porcelain",
                        ],
                    )?,
                    true,
                ),
            };
            let raw = String::from_utf8(bytes).map_err(|_| "工作树路径包含非 UTF-8 字符")?;
            let raw = if legacy { raw.replace('\n', "\0") } else { raw };
            for (index, group) in raw.split("\0\0").enumerate() {
                let mut parts = group.split('\0');
                let Some(path) = parts.next().and_then(|p| p.strip_prefix("worktree ")) else {
                    continue;
                };
                if legacy && path.starts_with('"') {
                    return Err("当前 Git 无法安全解析工作树路径".into());
                }
                let mut name = "detached";
                let mut locked = false;
                for field in parts {
                    if let Some(b) = field.strip_prefix("branch refs/heads/") {
                        name = b
                    }
                    locked |= field.starts_with("locked")
                        || field.starts_with("prunable")
                        || field == "bare";
                }
                let dir = Path::new(path);
                let current = dir.canonicalize().is_ok_and(|p| p == here);
                let state = if locked {
                    "locked"
                } else if !dir.join(".git").exists() {
                    "missing"
                } else {
                    match data::git(dir, &["status", "--porcelain", "-z"]) {
                        Ok(v) if v.is_empty() => "clean",
                        Ok(_) => "dirty",
                        Err(_) => "unknown",
                    }
                };
                result.push(Item {
                    label: format!("{} {name}   {path}", if current { "●" } else { " " }),
                    name: path.into(),
                    note: state.into(),
                    protected: index == 0 || current || state != "clean",
                    color: Some(if state == "clean" { stable(name) } else { GOLD }),
                    ..Default::default()
                });
            }
        }
        FileTree => {
            let d = inspect(root, target)?;
            let mut dirs = BTreeMap::new();
            for file in d.files {
                let Some(rest) = file.path.strip_prefix(folder) else {
                    continue;
                };
                if let Some((dir, _)) = rest.split_once('/') {
                    *dirs.entry(dir.to_string()).or_insert(0usize) += 1;
                } else {
                    result.push(Item {
                        label: format!("  {rest}"),
                        name: file.path,
                        note: if file.binary {
                            "BIN".into()
                        } else {
                            format!("+{} −{}", file.plus, file.minus)
                        },
                        ..Default::default()
                    });
                }
            }
            result.sort_by(|a, b| a.name.cmp(&b.name));
            let mut folders: Vec<_> = dirs
                .into_iter()
                .map(|(dir, n)| Item {
                    label: format!("▸ {dir}/"),
                    name: format!("{folder}{dir}/"),
                    note: format!("{n} files"),
                    folder: true,
                    color: Some(BLUE),
                    ..Default::default()
                })
                .collect();
            folders.append(&mut result);
            result = folders;
        }
        _ => unreachable!(),
    }
    Ok(result)
}

impl Desk {
    pub(super) fn explore(&mut self, mode: Action, s: &State, folder: String) {
        self.show(Panel::Explore);
        self.history.clear();
        let mut e = Explorer::new(mode);
        if !matches!(mode, Smart | Focus) {
            let root = self.root.clone();
            let target = s.commits.get(s.selected_abs).map(sha).unwrap_or_default();
            e.folder = folder.clone();
            e.pending = Some(spawn(move || {
                records(&root, mode, &target, &folder).map(Results::Records)
            }));
        }
        self.ws.explorer = Some(e);
        if mode == Focus {
            self.focus_rows(s);
        }
    }
    fn focus_rows(&mut self, s: &State) {
        self.history.clear();
        let mut stack = vec![s.selected_abs];
        let mut seen = HashSet::new();
        let first = self.ws.explorer.as_ref().unwrap().first_parent;
        while let Some(idx) = stack.pop() {
            let Some(c) = s.commits.get(idx) else {
                continue;
            };
            if !seen.insert(idx) {
                continue;
            }
            if !c.is_uncommitted {
                self.history.push((idx, 1))
            }
            for h in &c.commit.parent_commit_hashes {
                if let Some(&i) = s.commit_hash_to_index.get(h) {
                    stack.push(i)
                }
                if first {
                    break;
                }
            }
        }
        self.history.sort_unstable();
        self.cursor = 0;
    }
    pub(super) fn poll_explorer(&mut self, s: &State) {
        let Some(e) = &mut self.ws.explorer else {
            return;
        };
        let Some(rx) = &e.pending else { return };
        if e.mode == Smart
            && self.ref_rx.is_some()
            && (self.query.contains("is:unpushed") || self.query.contains("is:pushed"))
        {
            return;
        }
        let response = match rx.try_recv() {
            Ok(value) => value,
            Err(mpsc::TryRecvError::Empty) => return,
            Err(_) => Err("读取任务中断".into()),
        };
        e.pending = None;
        match response {
            Err(msg) => {
                e.error = msg;
                e.editing = e.mode == Smart;
            }
            Ok(Results::Records(rows)) => {
                e.all = rows;
                if e.mode == Branches {
                    e.all.sort_by_key(|v| !self.ws.stars.contains(&v.name));
                }
                e.filter(&self.query);
            }
            Ok(Results::Search(hashes)) => {
                if let Ok(filter) = Filter::parse(&self.query) {
                    self.history = s
                        .commits
                        .iter()
                        .enumerate()
                        .filter(|(_, c)| {
                            hashes
                                .as_ref()
                                .is_none_or(|h| h.contains(c.commit.commit_hash.as_str()))
                                && filter.matches(c, &self.refs)
                        })
                        .map(|(i, _)| (i, 1))
                        .collect();
                }
            }
        }
    }
    pub(super) fn explore_key(
        &mut self,
        key: KeyEvent,
        view: &mut View,
        ec: &EventController,
    ) -> bool {
        let View::List(v) = view else {
            self.close();
            return true;
        };
        let s = v.as_mut_list_state();
        let Some(e) = &mut self.ws.explorer else {
            return false;
        };
        let mode = e.mode;
        let code = key.code;
        if e.editing {
            match code {
                K::Esc if mode == Smart && self.history.is_empty() => {
                    self.close();
                    return true;
                }
                K::Esc => {
                    self.query.clear();
                    e.editing = false;
                }
                K::Enter => {
                    if mode == Smart {
                        let filter = match Filter::parse(&self.query) {
                            Ok(f) => f,
                            Err(msg) => {
                                e.error = msg;
                                return true;
                            }
                        };
                        self.history.clear();
                        let root = self.root.clone();
                        e.pending = Some(spawn(move || filter.hashes(&root).map(Results::Search)));
                        self.cursor = 0;
                    }
                    e.error.clear();
                    e.editing = false;
                    return true;
                }
                K::Char('s') if mode == Smart && key.modifiers.contains(Mod::CONTROL) => {
                    if !self.query.trim().is_empty() {
                        self.ws.saved.retain(|q| q != &self.query);
                        self.ws.saved.insert(0, self.query.clone());
                        self.ws.saved.truncate(20);
                        self.ws.saved_index = 0;
                        e.error = "已保存到当前会话 · Ctrl+R 切换".into();
                    }
                    return true;
                }
                K::Char('r') if mode == Smart && key.modifiers.contains(Mod::CONTROL) => {
                    if !self.ws.saved.is_empty() {
                        self.query =
                            self.ws.saved[self.ws.saved_index % self.ws.saved.len()].clone();
                        self.ws.saved_index += 1;
                    }
                }
                K::Char('u') if key.modifiers.contains(Mod::CONTROL) => self.query.clear(),
                K::Char(c) if !key.modifiers.intersects(Mod::CONTROL | Mod::ALT) => {
                    self.query.push(c)
                }
                K::Backspace => {
                    self.query.pop();
                }
                _ => return true,
            }
            e.error.clear();
            e.filter(&self.query);
            self.cursor = 0;
            return true;
        }
        if code == K::Char('/') && mode != Focus {
            if mode == Smart {
                e.pending = None;
                self.history.clear();
                self.ws.graph = None;
            }
            e.editing = true;
            return true;
        }
        if matches!(code, K::Tab | K::BackTab) {
            if let Some(i) = TABS.iter().position(|&a| a == mode) {
                self.explore(
                    TABS[(i + if code == K::Tab { 1 } else { 3 }) % 4],
                    s,
                    String::new(),
                );
                return true;
            }
            if mode == Focus {
                e.first_parent = !e.first_parent;
                self.focus_rows(s);
                return true;
            }
        }
        if mode == Branches && code == K::Char(' ') {
            if let Some(item) = e.selected(self.cursor) {
                let name = item.name.clone();
                if !self.ws.stars.remove(&name) {
                    self.ws.stars.insert(name.clone());
                }
                e.all.sort_by_key(|v| !self.ws.stars.contains(&v.name));
                e.filter(&self.query);
                self.cursor = e
                    .visible
                    .iter()
                    .position(|&idx| e.all[idx].name == name)
                    .unwrap_or(0);
            }
            return true;
        }
        if mode == FileTree && matches!(code, K::Left | K::Backspace) {
            if e.folder.is_empty() {
                self.show(Panel::Inspect);
                self.ws.explorer = None;
            } else {
                let parent = e
                    .folder
                    .trim_end_matches('/')
                    .rsplit_once('/')
                    .map(|(p, _)| format!("{p}/"))
                    .unwrap_or_default();
                self.explore(mode, s, parent);
            }
            return true;
        }
        if matches!(mode, Focus | Smart) {
            if matches!(code, K::Enter | K::F(5) | K::Char('d')) {
                if let Some(&(idx, _)) = self.history.get(self.cursor) {
                    Self::jump(s, idx);
                    self.close();
                    if code == K::F(5) {
                        self.show(Panel::Inspect)
                    }
                    if code == K::Char('d') {
                        self.execute(Diff, view, ec)
                    }
                }
                return true;
            }
            return false;
        }
        if code == K::Char('r') {
            let folder = e.folder.clone();
            self.explore(mode, s, folder);
            return true;
        }
        let item = e.selected(self.cursor).cloned();
        let action = match (mode, code, item) {
            (Trees, K::Char('a'), _) => E::OpenDialog(D::AddWorktree),
            (Stashes, K::Char('s'), _) => E::OpenDialog(D::StashWithMessage),
            (Branches, K::Char('n'), item) => E::OpenDialog(D::CreateBranch {
                target: item.map_or_else(|| "HEAD".into(), |i| i.hash),
            }),
            (FileTree, K::Enter | K::Right, Some(i)) if i.folder => {
                self.explore(mode, s, i.name);
                return true;
            }
            (FileTree, K::Enter, Some(i)) => {
                if let Some(c) = s.commits.get(s.selected_abs) {
                    Self::open_file(ec, c, &i.name)
                }
                self.close();
                return true;
            }
            (FileTree, K::Char('h' | 'H'), Some(i)) if !i.folder => {
                E::OpenFileHistory { file_path: i.name }
            }
            (FileTree, K::Char('b' | 'B'), Some(i)) if !i.folder => {
                E::OpenBlame { file_path: i.name }
            }
            (Branches, K::Char('s'), Some(i)) if !i.protected => E::OpenDialog(D::Checkout {
                target: i.name,
                is_branch: true,
            }),
            (Branches, K::Char('m'), Some(i)) if !i.protected => E::OpenDialog(D::Merge {
                target: i.name,
                is_branch: true,
            }),
            (Branches, K::Char('R'), Some(i)) if !i.protected => {
                E::OpenDialog(D::RenameBranch { branch: i.name })
            }
            (Branches, K::Char('d'), Some(i)) if !i.protected => E::OpenDialog(D::DeleteBranch {
                branch: i.name,
                is_remote: false,
            }),
            (Branches | Reflog, K::Char('c'), Some(i)) => {
                let Some(head) = &s.head_commit_hash else {
                    return true;
                };
                if head.as_str() == i.hash {
                    e.error = "已位于 HEAD".into();
                    return true;
                }
                E::OpenCompareDiff {
                    from_hash: i.hash,
                    to_hash: head.as_str().into(),
                }
            }
            (Reflog, K::Char('n'), Some(i)) => E::OpenDialog(D::CreateBranch { target: i.hash }),
            (Reflog | Branches, K::Enter, Some(i)) => {
                if !s
                    .commit_hash_to_index
                    .contains_key(&CommitHash::from(i.hash.as_str()))
                {
                    e.error = "当前历史中没有此提交 · c 比较 HEAD".into();
                    return true;
                }
                s.select_commit_hash(&CommitHash::from(i.hash.as_str()));
                self.close();
                return true;
            }
            (Stashes, K::Enter, Some(i)) => E::OpenStashDiff { stash_ref: i.hash },
            (Stashes, K::Char('a'), Some(i)) => {
                self.close();
                self.confirm = Some((i.hash, crate::event::GitAction::ApplyStash));
                self.show(Panel::Confirm);
                return true;
            }
            (Stashes, K::Char('p' | 'd'), Some(i)) => {
                if !lines(&self.root, &["rev-parse", "--verify", &i.name])
                    .is_ok_and(|h| h.trim() == i.hash)
                {
                    e.error = "Stash 已变化，请按 r 刷新".into();
                    return true;
                }
                self.ws.stash_target = Some((i.name.clone(), i.hash));
                E::OpenDialog(if code == K::Char('p') {
                    D::ConfirmPopStash { stash_ref: i.name }
                } else {
                    D::ConfirmDropStash { stash_ref: i.name }
                })
            }
            (Trees, K::Enter, Some(i))
                if !i.label.starts_with('●') && matches!(i.note.as_str(), "clean" | "dirty") =>
            {
                E::OpenDialog(D::ConfirmSwitchWorktree {
                    path: i.name,
                    display_name: i.label,
                })
            }
            (Trees, K::Char('d'), Some(i)) if !i.protected => {
                E::OpenDialog(D::ConfirmDeleteWorktree {
                    path: i.name,
                    display_name: i.label,
                    is_dirty: false,
                })
            }
            (_, K::Char('s' | 'R' | 'd' | 'm') | K::Enter, Some(_)) => {
                e.error = "该项不可执行此操作".into();
                return true;
            }
            _ => return false,
        };
        self.close();
        ec.send(action);
        true
    }
}

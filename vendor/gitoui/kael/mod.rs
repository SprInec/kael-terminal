// Kael's workspace owns presentation state only; repository actions stay in Gitoui.
mod data;
mod panels;
use crate::{
    event::{AppEvent as E, DialogKind as D, EventController, UserEvent as U, UserEventWithCount},
    git::Ref,
    view::View,
    widget::commit_list::{CommitInfo, CommitListState as State},
};
use data::{clean, insights, inspect, refs, Detail, Stats};
use ratatui::{
    crossterm::event::{
        KeyCode as K, KeyEvent, KeyModifiers as Mod, MouseButton as B, MouseEventKind as M,
    },
    layout::Rect,
    style::{Color, Modifier, Style},
    text::Span,
    widgets::{Block, BorderType, Borders, Clear, Paragraph, Wrap},
    Frame,
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver},
    time::Instant,
};

pub const GREEN: Color = Color::Rgb(177, 233, 105);
// Keep the selected commit path distinct from the theme and HEAD accents.
pub(crate) const SELECTED_PATH_RGBA: [u8; 4] = [57, 255, 136, 255];
fn selected_path(lift: u8) -> Color {
    let [r, g, b, _] = SELECTED_PATH_RGBA;
    Color::Rgb(r.saturating_add(lift), g, b.saturating_add(lift))
}
const TEXT: Color = Color::Rgb(220, 229, 211);
const DIM: Color = Color::Rgb(146, 158, 133);
const PANEL: Color = Color::Reset;
const SEL: Color = Color::Rgb(41, 51, 34);
const EDGE: Color = Color::Rgb(72, 83, 62);
const MINT: Color = Color::Rgb(133, 230, 189);
const GOLD: Color = Color::Rgb(243, 184, 73);
const RED: Color = Color::Rgb(255, 116, 108);
const BLUE: Color = Color::Rgb(124, 203, 255);
const LILAC: Color = Color::Rgb(182, 156, 255);
const HEAT: [Color; 6] = [EDGE, BLUE, MINT, GREEN, GOLD, RED];

fn style(c: Color) -> Style {
    Style::default().fg(c)
}
fn strong(c: Color) -> Style {
    style(c).add_modifier(Modifier::BOLD)
}
fn active() -> Style {
    strong(GREEN).bg(SEL)
}
fn hit(a: Rect, x: u16, y: u16) -> bool {
    x >= a.x && x < a.right() && y >= a.y && y < a.bottom()
}
fn centered(area: Rect, w: u16, h: u16) -> Rect {
    let w = area.width.min(w);
    let h = area.height.min(h);
    Rect::new(
        area.x + (area.width - w) / 2,
        area.y + (area.height - h) / 2,
        w,
        h,
    )
}
// Clear operates inside the rectangle only. A double-width glyph starting
// one column earlier still makes Buffer::diff skip the first border cell.
// Match Ratatui's width rules, including emoji sequences, and leave regular
// neighbours untouched. The next underlying render restores the clipped cell.
fn clip_left_edge(buf: &mut ratatui::buffer::Buffer, area: Rect) {
    let area = area.intersection(buf.area);
    if area.is_empty() || area.left() == buf.area.left() {
        return;
    }
    for y in area.top()..area.bottom() {
        let cell = &mut buf[(area.left() - 1, y)];
        let symbol = cell.symbol();
        // Image commands are encoded as one symbol spanning multiple cells.
        if symbol.contains('\x1b') || Span::raw(symbol).width() > 1 {
            cell.reset();
        }
    }
}

fn box_in(f: &mut Frame, r: Rect, title: &str, accent: Color, bg: Color) -> Rect {
    clip_left_edge(f.buffer_mut(), r);
    let block = Block::default()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(style(accent))
        .style(style(TEXT).bg(bg))
        .title(Span::styled(format!(" {title} "), strong(accent)));
    let inner = block.inner(r);
    f.render_widget(Clear, r);
    f.render_widget(block, r);
    inner
}
fn put(f: &mut Frame, r: Rect, i: usize, s: &str, st: Style) {
    if i >= r.height as usize || r.width == 0 {
        return;
    }
    let y = r.y + i as u16;
    let row = Rect::new(r.x, y, r.width, 1);
    f.buffer_mut().set_style(row, st);
    f.buffer_mut().set_stringn(
        r.x,
        y,
        crate::text_fit::ellipsize_end(s, r.width as usize),
        r.width as usize,
        st,
    );
}
pub fn branch_index(s: &str) -> usize {
    if matches!(s, "main" | "master" | "trunk") {
        return 0;
    }
    1 + (s
        .bytes()
        .fold(0u32, |x, c| x.wrapping_mul(31).wrapping_add(c as u32)) as usize
        % 6)
}
pub fn stable(s: &str) -> Color {
    [
        GREEN,
        GOLD,
        MINT,
        RED,
        LILAC,
        Color::Rgb(255, 159, 67),
        BLUE,
    ][branch_index(s)]
}
pub fn badge(s: &str) -> Option<(&'static str, Color)> {
    let prefix = s.split_once(':')?.0.split(['(', '!']).next()?;
    Some(match prefix.to_ascii_lowercase().as_str() {
        "feat" => ("FEAT", GREEN),
        "fix" => ("FIX", RED),
        "perf" => ("PERF", Color::Rgb(255, 159, 67)),
        "refactor" => ("REFACTOR", LILAC),
        "docs" => ("DOCS", BLUE),
        "test" => ("TEST", MINT),
        "chore" => ("CHORE", DIM),
        "ui" => ("UI", GOLD),
        _ => return None,
    })
}
fn sha(c: &CommitInfo) -> String {
    if c.is_uncommitted {
        String::new()
    } else {
        c.commit.commit_hash.as_str().to_string()
    }
}
fn short(c: &CommitInfo) -> &str {
    if c.is_uncommitted {
        "WORKTREE"
    } else {
        c.commit.commit_hash.as_short_hash()
    }
}
fn spawn<T: Send + 'static>(job: impl FnOnce() -> T + Send + 'static) -> Receiver<T> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(job());
    });
    rx
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Panel {
    Palette,
    Menu,
    History,
    Insights,
    Inspect,
    Branches,
    Confirm,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    Inspect,
    Refs,
    Checkout,
    Create,
    Tag,
    Diff,
    Compare,
    Copy,
    Search,
    Author,
    History,
    Insights,
    Left,
    Right,
    Zoom,
    Classic,
    Refresh,
    Work,
    Commit,
    Edit,
    Terminal,
    Help,
    Reset,
    Delete,
    Push,
    Sort,
    Next,
    Prev,
    Stage,
    Unstage,
}
use Action::*;
const COMMANDS: &[(Action, &str, &str)] = &[
    (Inspect, "提交详情", "inspect commit"),
    (Diff, "查看差异", "open diff"),
    (Copy, "复制完整哈希", "copy sha"),
    (Compare, "标记 / 比较提交", "compare"),
    (Search, "搜索提交", "search"),
    (Author, "按作者过滤", "author"),
    (History, "折叠历史 · 按日期浏览", "fold history"),
    (Insights, "仓库统计", "insights heatmap"),
    (Refs, "分支与标签", "refs branches"),
    (Checkout, "切换分支", "checkout switch branch"),
    (Create, "新建分支", "create branch"),
    (Tag, "添加标签", "add tag"),
    (Work, "工作区", "changes stage"),
    (Commit, "编辑提交消息", "commit"),
    (Edit, "在 Neovim 中编辑", "edit file nvim"),
    (Terminal, "终端", "terminal"),
    (Left, "切换分支栏", "branches sidebar"),
    (Right, "切换详情栏", "inspector sidebar"),
    (Zoom, "聚焦 / 恢复提交图", "zoom"),
    (Classic, "切换原生布局", "classic"),
    (Refresh, "重新读取统计", "refresh local"),
    (Next, "下一个文件", "next file"),
    (Prev, "上一个文件", "previous file"),
    (Stage, "暂存所选项", "stage"),
    (Unstage, "撤回暂存", "unstage"),
    (Sort, "切换差异视图", "diff mode"),
    (Push, "推送分支…", "push branch"),
    (Delete, "删除本地分支…", "delete local branch"),
    (Reset, "重置到选中提交…", "reset"),
    (Help, "快捷键", "help"),
];

#[derive(Debug)]
pub struct Desk {
    pub force_clear: bool,
    root: PathBuf,
    refs: data::Refs,
    ref_rx: Option<Receiver<data::Refs>>,
    stats: Option<Stats>,
    stats_rx: Option<Receiver<Result<Stats, String>>>,
    cache: HashMap<String, Detail>,
    pending: Option<(String, Receiver<Result<Detail, String>>)>,
    area: Rect,
    center: Rect,
    left: Rect,
    right: Rect,
    overlay: Rect,
    items: Rect,
    classic: bool,
    zoom: bool,
    left_on: Option<bool>,
    right_on: Option<bool>,
    lw: u16,
    rw: u16,
    side_transition: Option<(Instant, u16, u16)>,
    selection_pulse: bool,
    rapid: bool,
    modal_time: Instant,
    drag: i8,
    last_click: Option<(u16, u16, Instant)>,
    ref_scroll: usize,
    file_scroll: usize,
    list_offset: usize,
    panel: Option<Panel>,
    query: String,
    cursor: usize,
    recent: Vec<Action>,
    history: Vec<(usize, usize)>,
    author: Option<String>,
    expanded: Option<usize>,
    hover: Option<(u16, u16, Instant)>,
    hover_ready: bool,
    pub(crate) focused: bool,
    selected: String,
    changed: Instant,
    started: Instant,
    motion: bool,
    flash: Option<Instant>,
    pub approved: Option<(String, crate::event::GitAction)>,
    confirm: Option<(String, crate::event::GitAction)>,
    branch: Option<String>,
    insight_tab: usize,
}
impl Desk {
    pub fn new(root: &Path) -> Self {
        let repo = root.to_owned();
        let start = Instant::now();
        Self {
            force_clear: false,
            root: repo.clone(),
            refs: data::Refs::default(),
            ref_rx: Some(spawn(move || refs(&repo))),
            stats: None,
            stats_rx: None,
            cache: HashMap::new(),
            pending: None,
            area: Rect::default(),
            center: Rect::default(),
            left: Rect::default(),
            right: Rect::default(),
            overlay: Rect::default(),
            items: Rect::default(),
            classic: std::env::var_os("KAEL_GITOUI_CLASSIC").is_some(),
            zoom: false,
            left_on: None,
            right_on: None,
            lw: 26,
            rw: 40,
            side_transition: None,
            selection_pulse: false,
            rapid: false,
            modal_time: start,
            drag: 0,
            last_click: None,
            ref_scroll: 0,
            file_scroll: 0,
            list_offset: 0,
            panel: None,
            query: String::new(),
            cursor: 0,
            recent: vec![],
            history: vec![],
            author: None,
            expanded: None,
            hover: None,
            hover_ready: false,
            focused: true,
            selected: String::new(),
            changed: start,
            started: start,
            motion: std::env::var_os("KAEL_REDUCED_MOTION").is_none(),
            flash: None,
            approved: None,
            confirm: None,
            branch: None,
            insight_tab: 0,
        }
    }
    pub fn ticking(&self) -> bool {
        self.side_transition.is_some()
            || self.panel.is_some() && self.motion && self.modal_time.elapsed().as_millis() < 150
            || self.ref_rx.is_some()
            || self.stats_rx.is_some()
            || self.pending.is_some()
            || self.hover.is_some() && !self.hover_ready
            || self.selection_pulse
            || self.rapid && self.right.width > 0 && self.changed.elapsed().as_millis() < 110
            || self.motion
                && (self.started.elapsed().as_millis() < 470
                    || self.flash.is_some_and(|t| t.elapsed().as_millis() < 340))
    }
    fn poll(&mut self) {
        if let Some(r) = self.ref_rx.as_ref().and_then(|r| r.try_recv().ok()) {
            self.refs = r;
            self.ref_rx = None;
        }
        if let Some(r) = self.stats_rx.as_ref().and_then(|r| r.try_recv().ok()) {
            self.stats_rx = None;
            self.stats = Some(r.unwrap_or_else(|error| Stats {
                error,
                ..Stats::empty()
            }));
        }
        if let Some(r) = self.pending.as_ref().and_then(|(_, r)| r.try_recv().ok()) {
            let key = self.pending.take().unwrap().0;
            if self.cache.len() >= 48 {
                self.cache.clear();
            }
            self.cache.insert(
                key,
                r.unwrap_or_else(|error| Detail {
                    error,
                    ..Detail::default()
                }),
            );
        }
    }
    fn request(&mut self, hash: &str) {
        if self.pending.is_some() || self.cache.contains_key(hash) {
            return;
        }
        let path = self.root.clone();
        let key = hash.to_string();
        self.pending = Some((key.clone(), spawn(move || inspect(&path, &key))));
    }
    pub fn content(&self) -> Rect {
        self.center
    }
    pub fn layout(&mut self, view: &View, area: Rect) -> Rect {
        self.area = area;
        self.center = area;
        self.left = Rect::default();
        self.right = Rect::default();
        if self.classic || !matches!(view, View::List(_)) || area.height < 6 {
            self.side_transition = None;
            return area;
        }
        let mut left = if self.left_on.unwrap_or(area.width >= 180) && area.width >= 90 {
            self.lw.min(area.width / 3)
        } else {
            0
        };
        let mut right = if self.right_on.unwrap_or(area.width >= 130) && area.width >= 90 {
            self.rw.min(area.width * 2 / 5)
        } else {
            0
        };
        if area.width.saturating_sub(left + right) < 60 {
            left = 0;
        }
        if self.zoom {
            left = 0;
            right = 0;
        }
        if let Some((time, from_l, from_r)) = self.side_transition {
            let t = (time.elapsed().as_secs_f32() / 0.22).min(1.);
            if t >= 1. || !self.motion {
                self.side_transition = None;
            } else {
                let blend = |a: u16, b: u16| {
                    (b as f32 + (a as f32 - b as f32) * (1. - t).powi(3)).round() as u16
                };
                left = blend(from_l, left).min(area.width / 3);
                right = blend(from_r, right).min(area.width * 2 / 5);
                if left < 6 {
                    left = 0
                }
                if right < 8 {
                    right = 0
                }
            }
        }
        self.left = Rect::new(area.x, area.y, left, area.height);
        self.right = Rect::new(area.right() - right, area.y, right, area.height);
        self.center = Rect::new(
            area.x + left,
            area.y,
            area.width - left - right,
            area.height,
        );
        self.center
    }
    fn show(&mut self, p: Panel) {
        self.list_offset = 0;
        self.modal_time = Instant::now();
        self.panel = Some(p);
        self.cursor = 0;
        self.query.clear();
        self.hover = None;
        self.hover_ready = false;
        self.drag = 0;
        self.items = Rect::default();
    }
    fn close(&mut self) {
        self.panel = None;
        self.confirm = None;
        self.branch = None;
        self.cursor = 0;
        self.hover = None;
        self.hover_ready = false;
    }
    fn reload(&mut self) {
        let root = self.root.clone();
        self.ref_rx = Some(spawn(move || refs(&root)));
        self.cache.clear();
        self.stats = None;
        self.pending = None;
    }
    fn jump(state: &mut State, index: usize) {
        if index < state.commits.len() && state.height > 0 {
            if index < state.offset {
                state.offset = index;
            }
            state.select(index);
        }
    }
    fn open_file(ec: &EventController, c: &CommitInfo, file: &str) {
        if c.is_uncommitted {
            ec.send(E::OpenUncommitted);
            ec.send(E::OpenUncommittedDiff {
                file_path: file.into(),
                is_staged: false,
            });
        } else {
            ec.send(E::OpenDetail);
            ec.send(E::OpenFileDiff {
                hash: sha(c),
                file_path: file.to_owned(),
            });
        }
    }
    pub fn modal(&self) -> bool {
        self.panel.is_some()
    }
    pub fn covering(&self) -> bool {
        self.panel.is_some() || self.hover_ready
    }
    pub fn take_overlay(&mut self) -> Rect {
        std::mem::take(&mut self.overlay)
    }
    pub fn frame_ms(&self) -> u64 {
        if self.selection_pulse || self.side_transition.is_some() {
            16
        } else {
            50
        }
    }
    fn hover_index(&self, state: &State) -> Option<usize> {
        let (x, y, _) = self.hover?;
        if !hit(self.center, x, y) || y < self.center.y + 1 {
            return None;
        }
        let index = state.offset + (y - self.center.y - 1) as usize;
        (index < state.commits.len()).then_some(index)
    }
    fn history_rows(&mut self, s: &State) {
        self.history.clear();
        let mut i = 0;
        while i < s.commits.len() {
            let c = &s.commits[i];
            if let Some(a) = &self.author {
                if !c.is_uncommitted && &c.commit.author_email == a {
                    self.history.push((i, 1))
                }
                i += 1;
                continue;
            }
            let mut end = i + 1;
            while end < s.commits.len()
                && !c.is_uncommitted
                && s.commits[end].refs.is_empty()
                && s.commits[end].commit.author_date.date_naive()
                    == c.commit.author_date.date_naive()
                && s.commits[end - 1].commit.parent_commit_hashes.as_slice()
                    == std::slice::from_ref(&s.commits[end].commit.commit_hash)
            {
                end += 1
            }
            if end - i > 2 && self.expanded != Some(i) {
                self.history.push((i, end - i))
            } else {
                self.history.extend((i..end).map(|j| (j, 1)))
            }
            i = end;
        }
    }
}

impl Desk {
    pub fn guard(&mut self, target: &str, action: &crate::event::GitAction) -> bool {
        use crate::event::GitAction::*;
        if !matches!(
            action,
            Reset { .. } | DeleteBranch { .. } | PushBranch { force: true }
        ) {
            return false;
        }
        self.confirm = Some((target.into(), action.clone()));
        self.show(Panel::Confirm);
        true
    }
    fn list<'v, 'a>(view: &'v View<'a>) -> Option<&'v State<'a>> {
        if let View::List(v) = view {
            Some(v.as_list_state())
        } else {
            None
        }
    }
    fn actions(&self, view: &View) -> Vec<Action> {
        let list = Self::list(view);
        let commit = list
            .and_then(|s| s.commits.get(s.selected_abs))
            .is_some_and(|c| !c.is_uncommitted);
        let q = self.query.trim().to_lowercase();
        let matcher = fuzzy_matcher::skim::SkimMatcherV2::default();
        use fuzzy_matcher::FuzzyMatcher;
        let mut commands: Vec<_> = COMMANDS
            .iter()
            .filter(|(a, _, _)| {
                self.panel != Some(Panel::Menu)
                    || if self.branch.is_some() {
                        matches!(
                            a,
                            Checkout | Create | Delete | Push | Copy | Inspect | Diff | Compare
                        )
                    } else {
                        matches!(
                            a,
                            Inspect
                                | Diff
                                | Copy
                                | Compare
                                | Author
                                | Create
                                | Tag
                                | Reset
                                | Work
                                | Edit
                        )
                    }
            })
            .filter(|(a, _, _)| match a {
                Insights | Help => true,
                Edit => {
                    matches!(
                        view,
                        View::Uncommitted(_) | View::Diff(_) | View::Compare(_) | View::Detail(_)
                    ) || commit
                }
                Commit => matches!(view,View::Uncommitted(_)|View::List(_)),
                Stage => matches!(view,View::Uncommitted(v) if v.section()!=crate::widget::uncommitted::UncommittedSection::Staged && v.selected_path().is_some()),
                Unstage => matches!(view,View::Uncommitted(v) if v.section()==crate::widget::uncommitted::UncommittedSection::Staged && v.selected_path().is_some()),
                Next | Prev | Sort => matches!(view, View::Diff(_)),
                Inspect | Diff | Copy | Author | Create | Tag | Reset | Compare => commit,
                Delete => self
                    .branch
                    .as_ref()
                    .is_some_and(|b| b != &self.refs.current),
                Push => list.is_some() && (!self.refs.current.is_empty() || self.branch.is_some()),
                _ => list.is_some(),
            })
            .filter_map(|(a, cn, en)| {
                let rank = if q.is_empty() {
                    -(self.recent.iter().position(|b| a == b).unwrap_or(20) as i64)
                } else {
                    matcher.fuzzy_match(&format!("{cn} {en}"), &q)?
                };
                Some((*a, rank))
            })
            .collect();
        commands.sort_by_key(|(_, rank)| std::cmp::Reverse(*rank));
        commands.into_iter().map(|(a, _)| a).collect()
    }
    fn execute(&mut self, a: Action, view: &mut View, ec: &EventController) {
        if matches!(a, Left | Right | Zoom) {
            self.side_transition = Some((Instant::now(), self.left.width, self.right.width));
        }
        let branch = self
            .branch
            .clone()
            .unwrap_or_else(|| self.refs.current.clone());
        self.close();
        self.recent.retain(|v| *v != a);
        self.recent.insert(0, a);
        self.recent.truncate(5);
        let key = KeyEvent::new(K::Enter, Mod::NONE);
        let c = Self::list(view).and_then(|s| s.commits.get(s.selected_abs));
        let target = c.map(sha).unwrap_or_default();
        match a {
            Left => {
                if self.area.width < 90 {
                    self.show(Panel::Branches)
                } else {
                    self.zoom = false;
                    self.left_on = Some(self.left.width == 0);
                }
            }
            Right => {
                if self.area.width < 90 {
                    self.show(Panel::Inspect)
                } else {
                    self.zoom = false;
                    self.right_on = Some(self.right.width == 0);
                }
            }
            Zoom => self.zoom = !self.zoom,
            Classic => self.classic = !self.classic,
            Refresh => self.reload(),
            Terminal => ec.send(E::OpenTerminal),
            Commit => ec.send(E::OpenDialog(D::CommitWithMessage)),
            Help => ec.send(E::OpenHelp),
            Work => ec.send(E::OpenUncommitted),
            Refs => ec.send(E::OpenRefs),
            Create => ec.send(E::OpenDialog(D::CreateBranch { target })),
            Tag => ec.send(E::OpenDialog(D::AddTag { target })),
            Checkout => {
                if branch.is_empty() || branch == self.refs.current {
                    self.show(Panel::Branches)
                } else {
                    ec.send(E::OpenDialog(D::Checkout {
                        target: branch,
                        is_branch: true,
                    }))
                }
            }
            Push => ec.send(E::OpenDialog(D::PushBranch { branch })),
            Delete => ec.send(E::OpenDialog(D::DeleteBranch {
                branch,
                is_remote: false,
            })),
            Reset => ec.send(E::OpenDialog(D::Reset { target })),
            Inspect => self.show(Panel::Inspect),
            Insights => {
                self.show(Panel::Insights);
                self.insight_tab = 0;
                if self.stats.is_none() && self.stats_rx.is_none() {
                    let root = self.root.clone();
                    self.stats_rx = Some(spawn(move || insights(&root)));
                }
            }
            History | Author => {
                if let Some(s) = Self::list(view) {
                    self.author = if a == Author {
                        c.map(|v| v.commit.author_email.clone())
                    } else {
                        None
                    };
                    self.expanded = None;
                    self.history_rows(s);
                    self.show(Panel::History);
                }
            }
            Diff => {
                if let Some(c) = c {
                    if c.is_uncommitted {
                        ec.send(E::OpenUncommitted)
                    } else if let Some(parent) = c.commit.parent_commit_hashes.first() {
                        ec.send(E::OpenCompareDiff {
                            from_hash: parent.as_str().into(),
                            to_hash: target,
                        });
                    } else if let Some(file) = self.cache.get(&target).and_then(|d| d.files.first())
                    {
                        Self::open_file(ec, c, &file.path)
                    } else {
                        ec.send(E::OpenDetail)
                    }
                }
            }
            Edit => {
                let path = match view {
                    View::Uncommitted(v) => v.selected_path().map(String::from),
                    View::Diff(v) => v.kael_path(),
                    View::Compare(v) => v.diff_pane.as_ref().and_then(|d| d.kael_path()),
                    View::Detail(v) => v.kael_path(),
                    _ => self
                        .cache
                        .get(&target)
                        .and_then(|d| d.files.get(self.file_scroll))
                        .map(|f| f.path.clone()),
                };
                if let Some(path) = path.filter(|p| self.root.join(p).is_file()) {
                    ec.suspend();
                    let result = std::process::Command::new("nvim")
                        .current_dir(&self.root)
                        .args(["--", &path])
                        .status();
                    ec.resume();
                    self.force_clear = true;
                    if !result.is_ok_and(|s| s.success()) {
                        ec.send(E::NotifyWarn("Neovim exited unsuccessfully".into()));
                    }
                } else {
                    ec.send(E::NotifyWarn("No editable working-tree file".into()))
                }
            }
            Sort => view.handle_event(
                UserEventWithCount::from_event(U::Unknown),
                KeyEvent::new(K::Tab, Mod::NONE),
            ),
            _ => {
                let u = match a {
                    Copy => U::ShortCopy,
                    Compare => U::MarkCompare,
                    Search => U::Search,
                    Next => U::CycleFileNext,
                    Prev => U::CycleFilePrev,
                    Stage => U::Stage,
                    Unstage => U::Unstage,
                    _ => return,
                };
                view.handle_event(UserEventWithCount::from_event(u), key);
            }
        }
    }
    fn activate(&mut self, view: &mut View, ec: &EventController) {
        match self.panel {
            Some(Panel::Palette | Panel::Menu) => {
                if let Some(a) = self.actions(view).get(self.cursor).copied() {
                    self.execute(a, view, ec)
                }
            }
            Some(Panel::Branches) => {
                if let Some((name, h, _)) = self.refs.rows.get(self.cursor).cloned() {
                    if let Some(b) = name.strip_prefix("refs/heads/") {
                        self.close();
                        ec.send(E::OpenDialog(D::Checkout {
                            target: b.into(),
                            is_branch: true,
                        }))
                    } else if let View::List(v) = view {
                        v.as_mut_list_state()
                            .select_commit_hash(&crate::git::CommitHash::from(h.as_str()));
                        self.close()
                    }
                }
            }
            Some(Panel::History) => {
                if let Some(&(idx, count)) = self.history.get(self.cursor) {
                    if let View::List(v) = view {
                        if count > 1 {
                            self.expanded = Some(idx);
                            self.history_rows(v.as_list_state());
                            self.cursor = self.history.iter().position(|v| v.0 == idx).unwrap_or(0);
                        } else {
                            Self::jump(v.as_mut_list_state(), idx);
                            self.close()
                        }
                    }
                }
            }
            Some(Panel::Inspect) => {
                if let Some(c) = Self::list(view).and_then(|s| s.commits.get(s.selected_abs)) {
                    if let Some(file) = self
                        .cache
                        .get(&sha(c))
                        .and_then(|d| d.files.get(self.cursor))
                    {
                        Self::open_file(ec, c, &file.path);
                        self.close();
                    }
                }
            }
            _ => {}
        }
    }
    pub fn set_focus(&mut self, focused: bool) {
        self.focused = focused;
        if !focused {
            self.hover = None;
            self.hover_ready = false;
            self.drag = 0;
            self.last_click = None;
        }
    }
    pub fn input(&mut self, view: &mut View, e: &E, ec: &EventController) -> bool {
        if matches!(e, E::Resize(..)) {
            self.hover = None;
            self.hover_ready = false;
            self.drag = 0;
        }
        if matches!(
            e,
            E::StageFile { .. }
                | E::UnstageFile { .. }
                | E::ToggleHunkStage { .. }
                | E::RefreshUncommitted
        ) {
            self.cache.remove("");
            if !matches!(e, E::RefreshUncommitted) {
                self.flash = Some(Instant::now());
            }
        }
        if self.panel == Some(Panel::Confirm) {
            if let E::Key(k) = e {
                match k.code {
                    K::Char('y' | 'Y') if !k.modifiers.intersects(Mod::ALT | Mod::CONTROL) => {
                        self.approved = self.confirm.take();
                        self.close()
                    }
                    K::Esc | K::Char('n' | 'N') => {
                        self.close();
                        if matches!(view, View::Dialog(_)) {
                            ec.send(E::DialogCancel);
                        }
                    }
                    _ => {}
                }
            }
            return matches!(e, E::Key(_) | E::Mouse(_));
        }
        if !matches!(
            view,
            View::List(_)
                | View::Detail(_)
                | View::Diff(_)
                | View::Uncommitted(_)
                | View::Compare(_)
        ) {
            self.close();
            return false;
        }
        if let E::Key(k) = e {
            self.hover = None;
            self.hover_ready = false;
            self.drag = 0;
            self.last_click = None;
            if let Some(panel) = self.panel {
                match k.code {
                    K::Esc => self.close(),
                    K::Enter => self.activate(view, ec),
                    K::Up | K::BackTab => self.cursor = self.cursor.saturating_sub(1),
                    K::Down => self.cursor = self.cursor.saturating_add(1),
                    K::PageUp => {
                        self.cursor = self
                            .cursor
                            .saturating_sub(self.items.height.max(1) as usize)
                    }
                    K::PageDown => {
                        self.cursor = self
                            .cursor
                            .saturating_add(self.items.height.max(1) as usize)
                    }
                    K::Home => self.cursor = 0,
                    K::End => self.cursor = usize::MAX / 2,
                    K::Right | K::Left | K::Tab if panel == Panel::Insights => {
                        self.insight_tab =
                            (self.insight_tab + if k.code == K::Left { 2 } else { 1 }) % 3;
                        self.cursor = 0;
                    }
                    K::Backspace if panel == Panel::Palette => {
                        self.query.pop();
                        self.cursor = 0;
                    }
                    K::Char(ch) if panel == Panel::Palette => {
                        if k.modifiers.contains(Mod::CONTROL) {
                            if ch == 'u' {
                                self.query.clear()
                            }
                        } else {
                            self.query.push(ch);
                            self.modal_time = Instant::now()
                        }
                        self.cursor = 0;
                    }
                    K::Char('j') | K::Tab => self.cursor = self.cursor.saturating_add(1),
                    K::Char('k') => self.cursor = self.cursor.saturating_sub(1),
                    K::Char('q') => self.close(),
                    _ => {}
                }
                return true;
            }
            if view.is_input_active()
                || view.is_search_querying()
                || matches!(view,View::Compare(v) if v.diff_pane.as_ref().is_some_and(|d|d.is_search_input_active()))
            {
                return false;
            }
            let a = match k.code {
                K::Char('p') if k.modifiers == Mod::CONTROL => {
                    self.show(Panel::Palette);
                    return true;
                }
                K::F(8) => Insights,
                K::F(2) if matches!(view, View::List(_)) => Left,
                K::F(3) if matches!(view, View::List(_)) => Right,
                K::F(5) if matches!(view, View::List(_)) => Inspect,
                K::F(4) if matches!(view, View::List(_)) => Zoom,
                K::F(6) if matches!(view, View::List(_)) => History,
                K::Char('/') if matches!(view, View::List(_)) => Search,
                _ => return false,
            };
            self.execute(a, view, ec);
            return true;
        }
        let E::Mouse(m) = e else { return false };
        if self.panel.is_some() {
            match m.kind {
                M::Moved
                    if hit(self.items, m.column, m.row)
                        && matches!(self.panel, Some(Panel::Palette | Panel::Menu)) =>
                {
                    self.cursor = self.list_offset + (m.row - self.items.y) as usize;
                }
                M::ScrollDown => self.cursor = self.cursor.saturating_add(3),
                M::ScrollUp => self.cursor = self.cursor.saturating_sub(3),
                M::Down(B::Left) if hit(self.items, m.column, m.row) => {
                    self.cursor = self.list_offset + (m.row - self.items.y) as usize;
                    self.activate(view, ec)
                }
                M::Down(_) if !hit(self.overlay, m.column, m.row) => self.close(),
                _ => {}
            }
            return true;
        }
        if m.kind == M::Down(B::Left) && self.hover_ready {
            self.hover_ready = false;
        }
        if m.modifiers.intersects(Mod::CONTROL | Mod::SHIFT)
            || self.classic
            || view.is_search_querying()
        {
            return false;
        }
        let View::List(v) = view else { return false };
        let (x, y) = (m.column, m.row);
        if self.drag != 0 {
            if m.kind == M::Drag(B::Left) {
                if self.drag < 0 {
                    self.lw = x.saturating_sub(self.area.x).clamp(16, 70)
                } else {
                    self.rw = self.area.right().saturating_sub(x).clamp(26, 88)
                }
            } else {
                self.drag = 0
            }
            return true;
        }
        if !hit(self.area, x, y) {
            self.hover = None;
            self.hover_ready = false;
            return m.kind == M::Moved;
        }
        let l = hit(self.left, x, y);
        let r = hit(self.right, x, y);
        let state = v.as_mut_list_state();
        if m.kind == M::Moved {
            let same = self.hover.is_some_and(|(a, b, _)| a == x && b == y);
            if !same {
                self.hover = Some((x, y, Instant::now()));
                self.hover_ready = false;
            }
            return true;
        }
        self.hover = None;
        self.hover_ready = false;
        if matches!(m.kind, M::ScrollDown | M::ScrollUp) {
            if l || r {
                let offset = if l {
                    &mut self.ref_scroll
                } else {
                    &mut self.file_scroll
                };
                *offset = if m.kind == M::ScrollDown {
                    offset.saturating_add(3)
                } else {
                    offset.saturating_sub(3)
                };
                return true;
            }
            return false;
        }
        if !matches!(m.kind, M::Down(B::Left | B::Right)) {
            return false;
        }
        let double = self
            .last_click
            .is_some_and(|(a, b, t)| a == x && b == y && t.elapsed().as_millis() < 330);
        self.last_click = Some((x, y, Instant::now()));
        if (l && x + 1 == self.left.right()) || (r && x == self.right.x) {
            if double {
                self.lw = 26;
                self.rw = 40
            } else {
                self.drag = if l { -1 } else { 1 }
            }
            return true;
        }
        if y == self.area.y {
            if double {
                if l {
                    self.show(Panel::Branches);
                } else if r {
                    self.show(Panel::Inspect);
                } else {
                    self.execute(Zoom, view, ec);
                }
            }
            return true;
        }
        if l {
            if y + 1 >= self.left.bottom() {
                return true;
            }
            if let Some((name, h, _)) = self
                .refs
                .rows
                .get(self.ref_scroll + (y - self.left.y - 1) as usize)
            {
                let target = crate::git::CommitHash::from(h.as_str());
                if !state.commit_hash_to_index.contains_key(&target) {
                    ec.send(E::NotifyWarn(
                        "Reference outside loaded history · Tab opens all refs".into(),
                    ));
                    return true;
                }
                state.select_commit_hash(&target);
                if m.kind == M::Down(B::Right) {
                    self.branch = name.strip_prefix("refs/heads/").map(String::from);
                    self.show(Panel::Menu);
                } else if double {
                    if let Some(b) = name.strip_prefix("refs/heads/") {
                        ec.send(E::OpenBranchDetail {
                            branch_name: b.into(),
                        })
                    }
                }
            }
            return true;
        }
        if r {
            if let Some(c) = state.commits.get(state.selected_abs) {
                if y == self.right.y + 1 && !c.is_uncommitted {
                    ec.send(E::CopyToClipboard {
                        name: "SHA".into(),
                        value: sha(c),
                    })
                }
                if hit(self.items, x, y) {
                    if let Some(file) = self
                        .cache
                        .get(&sha(c))
                        .and_then(|d| d.files.get(self.file_scroll + (y - self.items.y) as usize))
                    {
                        Self::open_file(ec, c, &file.path);
                    }
                }
            }
            return true;
        }
        let Some(row) = y.checked_sub(self.center.y + 1) else {
            return true;
        };
        let idx = state.offset + row as usize;
        if idx >= state.commits.len() {
            return true;
        }
        Self::jump(state, idx);
        if m.kind == M::Down(B::Right) {
            self.show(Panel::Menu);
            return true;
        }
        if let Some(name) = state
            .branch_at_position(x, y)
            .or_else(|| state.tag_at_position(x, y))
        {
            state.select_ref(&name);
            return true;
        }
        let [author, hash, ..] = state.kael_columns;
        if hit(hash, x, y) && !state.is_uncommitted_selected() {
            self.execute(Copy, view, ec)
        } else if hit(author, x, y) && !state.is_uncommitted_selected() {
            self.execute(Author, view, ec)
        } else if double {
            self.execute(Diff, view, ec)
        } else if self.focused && self.right.width == 0 && !state.is_uncommitted_selected() {
            self.hover = Some((x, y, Instant::now()));
        }
        true
    }
}

impl Desk {
    pub fn prepare(&mut self, view: &mut View) {
        if self
            .hover
            .is_some_and(|(_, _, t)| t.elapsed().as_millis() >= 350)
        {
            self.hover_ready = true;
        }
        if let View::List(v) = view {
            let s = v.as_mut_list_state();
            let target = if self.classic {
                None
            } else {
                Some(
                    self.hover_index(s)
                        .filter(|_| self.hover_ready)
                        .unwrap_or(s.selected_abs),
                )
            };
            let lane = self.hover_lane(s);
            s.kael_accents(target, lane);
        }
    }
    fn hover_lane(&self, s: &State) -> Option<usize> {
        let (x, y, _) = self.hover.filter(|_| self.hover_ready)?;
        let r = s.kael_columns[2];
        if !hit(r, x, y) {
            return None;
        }
        let g = s.graph();
        let columns = g.max_pos_x + 1;
        let stride = (s.graph_native_cell_width() as usize / columns).max(1);
        let lane = ((x - r.x) as usize + s.graph_scroll_x() as usize) / stride;
        let row = s.commits.get(self.hover_index(s)?)?;
        let &(_, pos) = g.commit_pos_map.get(&row.commit.commit_hash)?;
        g.edges
            .get(pos)?
            .iter()
            .find(|e| e.pos_x == lane)
            .map(|e| e.associated_line_pos_x)
    }
}

impl Desk {
    pub fn animating(&self, view: &View) -> bool {
        match view {
            View::Diff(v) => v.kael_ticking(),
            View::Compare(v) => v.diff_pane.as_ref().is_some_and(|p| p.kael_ticking()),
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::GitAction;
    #[test]
    fn popup_clips_only_crossing_glyphs_and_restores_them_after_close() {
        use ratatui::{backend::TestBackend, Terminal};
        let mut terminal = Terminal::new(TestBackend::new(30, 9)).unwrap();
        let symbols = ["中", "🦀", "e\u{301}", "界", "A", "中", "Ｂ"];
        let rect = Rect::new(5, 1, 20, 7);
        for open in [false, true, true, false] {
            terminal
                .draw(|frame| {
                    for (i, symbol) in symbols.iter().enumerate() {
                        frame
                            .buffer_mut()
                            .set_string(4, i as u16 + 1, *symbol, style(TEXT));
                    }
                    if open {
                        box_in(frame, rect, "详情", GREEN, PANEL);
                    }
                })
                .unwrap();
            let buf = terminal.backend().buffer();
            for (i, symbol) in symbols.iter().enumerate() {
                let y = i as u16 + 1;
                let expected = if open && Span::raw(*symbol).width() > 1 {
                    " "
                } else {
                    *symbol
                };
                assert_eq!(buf[(4, y)].symbol(), expected);
                if open {
                    let edge = match i {
                        0 => "╭",
                        6 => "╰",
                        _ => "│",
                    };
                    assert_eq!(buf[(5, y)].symbol(), edge);
                    assert_eq!(buf[(5, y)].fg, GREEN);
                    assert_eq!(buf[(5, y)].bg, Color::Reset);
                    assert_eq!(buf[(7, y)].bg, Color::Reset);
                }
            }
        }
    }

    #[test]
    fn popup_at_origin_and_image_commands_are_safe() {
        let mut buf = ratatui::buffer::Buffer::empty(Rect::new(0, 0, 18, 4));
        buf[(0, 1)].set_symbol("\x1bPq#0~\x1b\\");
        buf[(0, 2)].set_symbol("│");
        clip_left_edge(&mut buf, Rect::new(0, 0, 18, 4));
        assert_eq!(buf[(0, 1)].symbol(), "\x1bPq#0~\x1b\\");
        clip_left_edge(&mut buf, Rect::new(1, 0, 16, 4));
        assert_eq!(buf[(0, 1)].symbol(), " ");
        assert_eq!(buf[(0, 2)].symbol(), "│");
    }

    #[test]
    fn conventional_scopes_do_not_change_type() {
        assert_eq!(badge("feat(ui)!: 新界面"), Some(("FEAT", GREEN)));
        assert_eq!(badge("fix: cursor"), Some(("FIX", RED)));
        assert_eq!(badge("subject only"), None);
        assert_eq!(badge("foo: bar"), None);
    }
    #[test]
    fn only_destructive_variants_need_a_second_decision() {
        let tmp = tempfile::tempdir().unwrap();
        let mut desk = Desk::new(tmp.path());
        assert!(!desk.guard("topic", &GitAction::PushBranch { force: false }));
        for action in [
            GitAction::PushBranch { force: true },
            GitAction::DeleteBranch { force: false },
            GitAction::DeleteBranch { force: true },
            GitAction::Reset {
                mode: "hard".into(),
            },
        ] {
            assert!(desk.guard("topic", &action));
            assert_eq!(desk.panel, Some(Panel::Confirm));
            assert!(desk.approved.is_none());
            desk.close();
            assert!(desk.confirm.is_none() && desk.approved.is_none());
        }
    }
}

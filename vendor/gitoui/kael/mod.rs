// Kael's workspace owns presentation state only; repository actions stay in Gitoui.
mod author_graph;
mod calendar;
mod data;
mod detail_refs;
pub(crate) use detail_refs::detail_refs;
mod explore;
mod navigation;
mod menu;
mod workspace;
pub(crate) use navigation::Visit;
mod panels;
use crate::{
    event::{AppEvent as E, DialogKind as D, EventController, UserEvent as U, UserEventWithCount},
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

pub(crate) const BOOKMARK: &str = "";
pub(crate) fn ref_icon(tag: bool, head: bool) -> &'static str {
    match (tag, head) {
        (true, _) => BOOKMARK,
        (_, true) => "",
        _ => "⎇",
    }
}

pub const GREEN: Color = Color::Rgb(177, 233, 105);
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

/// Connect the detail split to both horizontal rules without adding a row.
pub(crate) fn join_detail(f: &mut Frame, area: Rect, right: Rect) {
    if right.is_empty() || right.x <= area.x {
        return;
    }
    let top = if right.height > 1 { "┬" } else { "─" };
    f.buffer_mut()[(right.x, right.y)].set_symbol(top);
    join_footer(f, right.x, right.bottom());
}

/// Join a known pane edge to the shared footer without consuming a data row.
/// Full-width diff banners and blank rows have no vertical stroke to extend.
pub(crate) fn join_footer(f: &mut Frame, x: u16, y: u16) {
    let area = f.area();
    if x <= area.left()
        || x >= area.right().saturating_sub(1)
        || y <= area.top()
        || y >= area.bottom()
    {
        return;
    }
    let buf = f.buffer_mut();
    if buf[(x, y - 1)].symbol() == "│" && matches!(buf[(x, y)].symbol(), "─" | "╰" | "╯") {
        buf[(x, y)].set_symbol("┴");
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
#[derive(Debug, PartialEq)]
pub(crate) struct CommitBadge<'a> {
    name: &'static str,
    accent: Color,
    pub(crate) title: &'a str,
}

impl CommitBadge<'_> {
    // One cell per rounded end, plus a gap before the subject.
    pub(crate) fn width(&self) -> usize {
        self.name.len() + 3
    }

    pub(crate) fn spans(&self, selected: bool) -> [Span<'static>; 4] {
        let (ink, fill) = if selected {
            (Color::Rgb(21, 26, 23), self.accent)
        } else {
            let tint = match self.accent {
                Color::Rgb(r, g, b) => Color::Rgb(18 + r / 6, 19 + g / 6, 20 + b / 6),
                _ => SEL,
            };
            (self.accent, tint)
        };
        [
            Span::styled("", style(fill)),
            Span::styled(self.name, strong(ink).bg(fill)),
            Span::styled("", style(fill)),
            Span::raw(" "),
        ]
    }
}

pub(crate) fn badge(s: &str) -> Option<CommitBadge<'_>> {
    let (prefix, rest) = s.split_once(':')?;
    let kind = prefix.split(['(', '!']).next()?;
    let (name, accent) = match kind.to_ascii_lowercase().as_str() {
        "feat" => ("FEAT", GREEN),
        "fix" => ("FIX", Color::Rgb(255, 139, 130)),
        "perf" => ("PERF", Color::Rgb(255, 171, 91)),
        "refactor" => ("REFACTOR", LILAC),
        "docs" => ("DOCS", BLUE),
        "test" => ("TEST", MINT),
        "chore" => ("CHORE", Color::Rgb(179, 188, 174)),
        "ui" => ("UI", GOLD),
        _ => return None,
    };
    // Only replace the type. Preserve the scope and breaking-change marker.
    let title = if prefix == kind {
        rest.trim_start()
    } else {
        &s[kind.len()..]
    };
    Some(CommitBadge {
        name,
        accent,
        title,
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
    Snapshot,
    Explore,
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
    Smart,
    Focus,
    FileTree,
    FileLog,
    Blame,
    Branches,
    Reflog,
    Stashes,
    Trees,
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
    (Reset, "重置到选中提交…", "reset"),
    (Focus, "分支聚焦", "branch focus F7"),
    (Smart, "组合搜索", "smart search F9"),
    (FileTree, "变更文件树", "file tree"),
    (FileLog, "文件历史", "file history"),
    (Blame, "代码溯源", "git blame"),
    (Branches, "分支管理", "branch manager F10"),
    (Reflog, "引用变更记录", "reflog"),
    (Stashes, "储藏管理", "stash manager"),
    (Trees, "工作树管理", "worktree manager"),
    (Help, "快捷键", "help"),
];

#[derive(Debug)]
struct AuthorHistory {
    name: String,
    email: String,
    indices: Vec<usize>,
    calendar: calendar::Calendar,
    merges: usize,
    hide_merges: bool,
    searching: bool,
}

fn author_tags(c: &CommitInfo) -> impl Iterator<Item = &str> {
    c.refs.iter().filter_map(|reference| match reference {
        crate::git::Ref::Tag { name, .. } => Some(name.as_str()),
        _ => None,
    })
}

impl AuthorHistory {
    fn new(s: &State, selected: &CommitInfo) -> Self {
        let mut author = Self {
            name: clean(&selected.commit.author_name),
            email: selected.commit.author_email.clone(),
            indices: vec![],
            calendar: Default::default(),
            merges: 0,
            hide_merges: false,
            searching: false,
        };
        for (idx, c) in s.commits.iter().enumerate() {
            if c.is_uncommitted || c.commit.author_email != author.email {
                continue;
            }
            author.indices.push(idx);
            let day = c
                .commit
                .author_date
                .with_timezone(&chrono::Local)
                .date_naive();
            author.calendar.record(day);
            author.merges += usize::from(c.commit.parent_commit_hashes.len() > 1);
        }
        author
    }
}

#[derive(Debug, Clone, Copy)]
enum Drag {
    LeftPane,
    RightPane,
    Rail,
    Author { x: u16, y: u16, size: (u16, u16) },
}

const AUTHOR_SIZE: (u16, u16) = (124, 36);

#[derive(Debug)]
pub struct Desk {
    ws: workspace::Workspace,
    pub(crate) trail: navigation::Trail,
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
    author_size: (u16, u16),
    author_zoom: bool,
    left_on: Option<bool>,
    right_on: Option<bool>,
    lw: u16,
    rw: u16,
    side_transition: Option<(Instant, u16, u16)>,
    rapid: bool,
    modal_time: Instant,
    drag: Option<Drag>,
    last_click: Option<(u16, u16, Instant)>,
    ref_scroll: usize,
    file_scroll: usize,
    list_offset: usize,
    panel: Option<Panel>,
    query: String,
    cursor: usize,
    recent: Vec<Action>,
    history: Vec<(usize, usize)>,
    author: Option<AuthorHistory>,
    pub(crate) author_sixels: Vec<u8>,
    expanded: Option<usize>,
    hover: Option<(u16, u16)>,
    pub(crate) focused: bool,
    selected: String,
    changed: Instant,
    started: Instant,
    motion: bool,
    flash: Option<Instant>,
    pub approved: Option<(String, crate::event::GitAction)>,
    confirm: Option<(String, crate::event::GitAction)>,
    menu: Option<menu::Menu>,
    insight_tab: usize,
}
impl Desk {
    pub fn new(root: &Path) -> Self {
        let repo = root.to_owned();
        let start = Instant::now();
        Self {
            ws: Default::default(),
            trail: Default::default(),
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
            author_size: AUTHOR_SIZE,
            author_zoom: false,
            left_on: None,
            right_on: None,
            lw: 26,
            rw: 40,
            side_transition: None,
            rapid: false,
            modal_time: start,
            drag: None,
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
            author_sixels: vec![],
            expanded: None,
            hover: None,
            focused: true,
            selected: String::new(),
            changed: start,
            started: start,
            motion: std::env::var_os("KAEL_REDUCED_MOTION").is_none(),
            flash: None,
            approved: None,
            confirm: None,
            menu: None,
            insight_tab: 0,
        }
    }
    pub fn ticking(&self) -> bool {
        self.ws.source.as_ref().is_some_and(|v| v.pending.is_some())
            || self
                .ws
                .explorer
                .as_ref()
                .is_some_and(|e| e.pending.is_some())
            || self.side_transition.is_some()
            || self.panel.is_some() && self.motion && self.modal_time.elapsed().as_millis() < 150
            || self.ref_rx.is_some()
            || self.stats_rx.is_some()
            || self.pending.is_some()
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
        self.ws.rail = Rect::default();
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
        // Share the footer divider row with the bottom borders.
        let height = area.height.saturating_add(1);
        self.left = Rect::new(area.x, area.y, left, height);
        self.right = Rect::new(area.right() - right, area.y, right, height);
        self.center = Rect::new(
            area.x + left,
            area.y,
            area.width - left - right,
            area.height,
        );
        if self.center.width >= 78
            && Self::list(view).is_some_and(|s| s.commits.len() > area.height as usize)
        {
            // The two empty cells keep the track clear of dates and the
            // Inspector resize handle. All three cells accept pointer input.
            self.center.width -= 3;
            self.ws.rail = Rect::new(self.center.right(), area.y + 1, 3, area.height - 1);
        }
        self.center
    }
    fn show(&mut self, p: Panel) {
        self.list_offset = 0;
        self.modal_time = Instant::now();
        self.panel = Some(p);
        self.cursor = 0;
        self.query.clear();
        self.hover = None;
        self.drag = None;
        self.items = Rect::default();
    }
    fn close(&mut self) {
        self.drag = None;
        self.panel = None;
        self.author = None;
        self.ws.source = None;
        self.ws.explorer = None;
        self.ws.graph = None;
        self.confirm = None;
        self.menu = None;
        self.cursor = 0;
        self.hover = None;
    }
    pub(crate) fn reload_refs(&mut self) {
        self.ws.marks.clear();
        let root = self.root.clone();
        self.ref_rx = Some(spawn(move || refs(&root)));
    }
    fn reload(&mut self) {
        self.reload_refs();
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
    pub fn take_overlay(&mut self) -> Rect {
        std::mem::take(&mut self.overlay)
    }
    pub fn frame_ms(&self) -> u64 {
        if self.side_transition.is_some() {
            16
        } else {
            50
        }
    }
    fn history_rows(&mut self, s: &State) {
        self.history.clear();
        if let Some(author) = &self.author {
            let query = self.query.trim().to_lowercase();
            for &idx in &author.indices {
                let Some(c) = s.commits.get(idx) else {
                    continue;
                };
                if author.hide_merges && c.commit.parent_commit_hashes.len() > 1 {
                    continue;
                }
                if query.is_empty()
                    || c.commit.commit_hash.as_str().contains(&query)
                    || c.commit.commit_message.to_lowercase().contains(&query)
                {
                    self.history.push((idx, 1));
                }
            }
            return;
        }
        let mut i = 0;
        while i < s.commits.len() {
            let c = &s.commits[i];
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
            Reset { .. } | DeleteBranch { .. } | DeleteRemoteBranch | PushBranch { force: true }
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
            .filter(|(a, _, _)| match a {
                Insights | Help => true,
                FileLog | Blame => matches!(view,View::Detail(_)|View::Diff(_)|View::Uncommitted(_)) || list.is_some(),
                Focus => commit,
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
                Push => list.is_some() && !self.refs.current.is_empty(),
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
            Checkout => self.show(Panel::Branches),
            Push => ec.send(E::OpenDialog(D::PushBranch {
                branch: self.refs.current.clone(),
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
            Smart | Focus | Branches | Reflog | Stashes | Trees | FileTree => {
                if let Some(s) = Self::list(view) {
                    self.explore(a, s, String::new());
                }
            }
            FileLog | Blame => {
                let path = match view {
                    View::Diff(v) => v.kael_path(),
                    View::Detail(v) => v.kael_path(),
                    View::Uncommitted(v) => v.selected_path().map(String::from),
                    _ => self
                        .cache
                        .get(&target)
                        .and_then(|d| {
                            let index = self
                                .hover
                                .filter(|&(x, y)| hit(self.items, x, y))
                                .map(|(_, y)| self.file_scroll + (y - self.items.y) as usize)
                                .unwrap_or(self.file_scroll);
                            d.files.get(index)
                        })
                        .map(|f| f.path.clone()),
                };
                if let Some(file_path) = path {
                    ec.send(if a == FileLog {
                        E::OpenFileHistory { file_path }
                    } else {
                        E::OpenBlame { file_path }
                    });
                } else if let Some(s) = Self::list(view) {
                    self.explore(FileTree, s, String::new());
                } else {
                    ec.send(E::NotifyWarn("请选择文件".into()));
                }
            }
            History | Author => {
                if let Some(s) = Self::list(view) {
                    self.show(Panel::History);
                    self.author = if a == Author {
                        c.map(|v| AuthorHistory::new(s, v))
                    } else {
                        None
                    };
                    self.expanded = None;
                    self.history_rows(s);
                    if self.author.is_some() {
                        self.cursor = self
                            .history
                            .iter()
                            .position(|v| v.0 == s.selected_abs)
                            .unwrap_or(0);
                    }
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
            Some(Panel::Snapshot) => {}
            Some(Panel::Explore) => {
                self.explore_key(KeyEvent::new(K::Enter, Mod::NONE), view, ec);
            }
            Some(Panel::Menu) => self.run_menu(ec),
            Some(Panel::Palette) => {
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
            self.drag = None;
            self.last_click = None;
        }
    }
    fn resize_author(&mut self, view: &mut View, size: (u16, u16), zoom: bool) {
        self.author_size = size;
        self.author_zoom = zoom;
        self.hover = None;
        // The popup remains open, so the ordinary close handler won't
        // restore any Sixel lanes exposed by shrinking it.
        if !zoom && (size.0 < self.overlay.width || size.1 < self.overlay.height) {
            if let View::List(v) = view {
                v.as_mut_list_state().uncover(self.overlay);
            }
        }
    }

    fn scale_author(&mut self, view: &mut View, size: (u16, u16), dx: i32, dy: i32) {
        let clamp = |value: u16, delta: i32, min: u16, limit: u16| {
            (i32::from(value) + delta).clamp(min.into(), limit.max(min).into()) as u16
        };
        let w = clamp(size.0, dx, 48, self.area.width);
        let h = clamp(size.1, dy, 12, self.area.height);
        self.resize_author(view, (w, h), false);
    }

    fn author_key(&mut self, k: &KeyEvent, view: &mut View) -> bool {
        let Some(author) = &mut self.author else {
            return false;
        };
        match k.code {
            K::F(4) => {
                self.resize_author(view, self.author_size, !self.author_zoom);
                return true;
            }
            K::Char(ch @ ('+' | '=' | '-' | '0'))
                if !author.searching && !k.modifiers.intersects(Mod::CONTROL | Mod::ALT) =>
            {
                if ch == '0' {
                    self.resize_author(view, AUTHOR_SIZE, false);
                } else {
                    let step = if ch == '-' { -1 } else { 1 };
                    let size = (self.overlay.width, self.overlay.height);
                    self.scale_author(view, size, 8 * step, 2 * step);
                }
                return true;
            }
            K::Char('h' | 'H')
                if !author.searching && !k.modifiers.intersects(Mod::CONTROL | Mod::ALT) =>
            {
                author.calendar.toggle();
                return true;
            }
            K::Left | K::Right => {
                author.calendar.page(k.code == K::Left);
                return true;
            }
            K::Char('/') if !author.searching => {
                author.searching = true;
                return true;
            }
            K::Esc if author.searching => {
                author.searching = false;
                self.query.clear();
            }
            K::Tab => author.hide_merges = !author.hide_merges,
            K::Backspace if author.searching => {
                self.query.pop();
            }
            K::Char('u') if author.searching && k.modifiers.contains(Mod::CONTROL) => {
                self.query.clear()
            }
            K::Char(ch) if author.searching && !k.modifiers.intersects(Mod::CONTROL | Mod::ALT) => {
                self.query.push(ch)
            }
            K::F(5) => {
                if let (Some(&(idx, _)), View::List(v)) = (self.history.get(self.cursor), view) {
                    Self::jump(v.as_mut_list_state(), idx);
                    self.close();
                    self.show(Panel::Inspect);
                }
                return true;
            }
            _ => return false,
        }
        if let Some(s) = Self::list(view) {
            let selected = self
                .history
                .get(self.cursor)
                .map_or(s.selected_abs, |row| row.0);
            self.history_rows(s);
            self.cursor = self
                .history
                .iter()
                .position(|row| row.0 == selected)
                .unwrap_or(0);
        }
        true
    }
    pub fn input(&mut self, view: &mut View, e: &E, ec: &EventController) -> bool {
        if matches!(e, E::DialogCancel | E::CloseDialog) {
            self.ws.stash_target = None;
        }
        if let E::ExecuteGitAction {
            target,
            action: crate::event::GitAction::PopStash | crate::event::GitAction::DropStash,
        } = e
        {
            if let Some((slot, hash)) = self.ws.stash_target.take() {
                if &slot != target
                    || !data::git(&self.root, &["rev-parse", "--verify", target])
                        .is_ok_and(|v| String::from_utf8_lossy(&v).trim() == hash)
                {
                    ec.send(E::DialogCancel);
                    ec.send(E::NotifyWarn("Stash 已变化，操作已取消".into()));
                    return true;
                }
            }
        }
        if matches!(e, E::Resize(..)) {
            self.hover = None;
            self.drag = None;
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
        if let View::FileHistory(v) = view {
            if self.panel.is_none() {
                if let E::Key(k) = e {
                    if matches!(k.code, K::Home | K::End) {
                        let event = if k.code == K::Home {
                            U::GoToTop
                        } else {
                            U::GoToBottom
                        };
                        v.handle_event(UserEventWithCount::from_event(event), *k);
                        return true;
                    }
                }
                if matches!(e,E::Key(k) if k.code==K::Char('v') && k.modifiers.is_empty()) {
                    if let Some(entry) = v.selected_version() {
                        self.snapshot(&entry.hash, &entry.path);
                    }
                    return true;
                }
                return false;
            }
        }
        if !matches!(
            view,
            View::List(_)
                | View::FileHistory(_)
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
            self.drag = None;
            self.last_click = None;
            if let Some(panel) = self.panel {
                if panel == Panel::Explore && self.explore_key(*k, view, ec) {
                    return true;
                }
                if panel == Panel::Inspect {
                    match k.code {
                        K::Char('t' | 'T') => {
                            self.execute(FileTree, view, ec);
                            return true;
                        }
                        K::Char('h' | 'H' | 'b' | 'B') => {
                            if let Some(c) =
                                Self::list(view).and_then(|s| s.commits.get(s.selected_abs))
                            {
                                if let Some(file) = self
                                    .cache
                                    .get(&sha(c))
                                    .and_then(|d| d.files.get(self.cursor))
                                {
                                    let file_path = file.path.clone();
                                    self.close();
                                    ec.send(if matches!(k.code, K::Char('h' | 'H')) {
                                        E::OpenFileHistory { file_path }
                                    } else {
                                        E::OpenBlame { file_path }
                                    });
                                }
                            }
                            return true;
                        }
                        _ => {}
                    }
                }
                if panel == Panel::History && self.author_key(k, view) {
                    return true;
                }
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
                    K::Char(ch)
                        if panel == Panel::Menu
                            && !k.modifiers.intersects(Mod::ALT | Mod::CONTROL) =>
                    {
                        self.menu_key(ch, ec)
                    }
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
                K::F(7) if matches!(view, View::List(_)) => Focus,
                K::F(9) if matches!(view, View::List(_)) => Smart,
                K::F(10) if matches!(view, View::List(_)) => Branches,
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
        if self.panel == Some(Panel::History) && self.author.is_some() {
            if let Some(Drag::Author { x, y, size }) = self.drag {
                if m.kind == M::Drag(B::Left) {
                    // Both edges move because the panel stays centred.
                    let dx = 2 * (i32::from(m.column) - i32::from(x));
                    let dy = 2 * (i32::from(m.row) - i32::from(y));
                    self.scale_author(view, size, dx, dy);
                } else {
                    self.drag = None;
                }
                return true;
            }
            let r = self.overlay;
            if m.kind == M::Down(B::Left) && hit(r, m.column, m.row)
                && r.right() - m.column <= 3 && r.bottom() - m.row <= 2
                && m.row >= self.items.bottom()
            {
                self.drag = Some(Drag::Author {
                    x: m.column,
                    y: m.row,
                    size: (r.width, r.height),
                });
                return true;
            }
        }
        if let Some(menu) = &self.menu {
            let item = menu.at(self.items, m.column, m.row);
            match m.kind {
                M::Moved => {
                    if let Some(i) = item {
                        self.cursor = i;
                    }
                }
                M::Down(B::Left) if hit(self.items, m.column, m.row) => {
                    if let Some(i) = item {
                        self.cursor = i;
                        self.run_menu(ec);
                    }
                }
                M::ScrollDown => self.cursor = self.cursor.saturating_add(1),
                M::ScrollUp => self.cursor = self.cursor.saturating_sub(1),
                M::Down(_) => self.close(),
                _ => {}
            }
            if m.kind != M::Down(B::Right) {
                return true;
            }
            // A second context click replaces the popup without leaving modal mode.
            if let View::List(v) = view {
                v.as_mut_list_state().uncover(self.overlay);
            }
        }
        if self.panel.is_some() {
            match m.kind {
                M::Moved if self.panel == Some(Panel::History) && self.author.is_some() => {
                    self.hover = Some((m.column, m.row));
                }
                M::Down(B::Left)
                    if self.panel == Some(Panel::History)
                        && self
                            .author
                            .as_ref()
                            .is_some_and(|a| hit(a.calendar.switch, m.column, m.row)) =>
                {
                    self.author.as_mut().unwrap().calendar.toggle();
                }
                M::Moved
                    if hit(self.items, m.column, m.row)
                        && self.panel == Some(Panel::Palette) =>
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
        if m.modifiers.intersects(Mod::CONTROL | Mod::SHIFT)
            || self.classic
            || view.is_search_querying()
        {
            return false;
        }
        let View::List(v) = view else { return false };
        let (x, y) = (m.column, m.row);
        if let Some(drag) = self.drag {
            if m.kind == M::Drag(B::Left) {
                match drag {
                    Drag::LeftPane => self.lw = x.saturating_sub(self.area.x).clamp(16, 70),
                    Drag::RightPane => self.rw = self.area.right().saturating_sub(x).clamp(26, 88),
                    Drag::Author { .. } => self.drag = None,
                    Drag::Rail => self.seek_rail(v.as_mut_list_state(), y, true),
                }
            } else {
                self.drag = None;
                self.hover = None;
            }
            return true;
        }
        if !hit(self.area, x, y) {
            self.hover = None;
            return m.kind == M::Moved;
        }
        if hit(self.ws.rail, x, y) && m.kind == M::Down(B::Left) {
            self.last_click = None;
            self.drag = Some(Drag::Rail);
            self.seek_rail(v.as_mut_list_state(), y, false);
            return true;
        }
        let l = hit(self.left, x, y);
        let r = hit(self.right, x, y);
        let state = v.as_mut_list_state();
        if m.kind == M::Moved {
            self.hover = Some((x, y));
            return true;
        }
        self.hover = None;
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
        if m.kind == M::Down(B::Right)
            && (r
                || y == self.area.y
                || (l && x + 1 == self.left.right())
                || hit(self.ws.rail, x, y))
        {
            self.open_menu(x, y, menu::Kind::Pane, String::new());
            return true;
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
                self.drag = Some(if l { Drag::LeftPane } else { Drag::RightPane })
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
                if m.kind == M::Down(B::Right) {
                    self.open_menu(x, y, menu::Kind::Pane, String::new());
                }
                return true;
            }
            if let Some((name, h, _)) = self
                .refs
                .rows
                .get(self.ref_scroll + (y - self.left.y - 1) as usize)
            {
                let target = crate::git::CommitHash::from(h.as_str());
                if state.commit_hash_to_index.contains_key(&target) {
                    state.select_commit_hash(&target);
                } else if m.kind != M::Down(B::Right) {
                    ec.send(E::NotifyWarn(
                        "Reference outside loaded history · Tab opens all refs".into(),
                    ));
                    return true;
                }
                if m.kind == M::Down(B::Right) {
                    for (prefix, kind) in [
                        ("refs/heads/", menu::Kind::Local),
                        ("refs/remotes/", menu::Kind::Remote),
                        ("refs/tags/", menu::Kind::Tag),
                    ] {
                        if let Some(label) = name.strip_prefix(prefix) {
                            self.open_menu(x, y, kind, label.to_owned());
                            return true;
                        }
                    }
                } else if double {
                    if let Some(b) = name.strip_prefix("refs/heads/") {
                        ec.send(E::OpenBranchDetail {
                            branch_name: b.into(),
                        })
                    }
                }
            }
            if m.kind == M::Down(B::Right) {
                self.open_menu(x, y, menu::Kind::Pane, String::new());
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
            if m.kind == M::Down(B::Right) {
                self.open_menu(x, y, menu::Kind::Pane, String::new());
            }
            return true;
        }
        Self::jump(state, idx);
        if m.kind == M::Down(B::Right) {
            let (kind, name) = menu::Menu::badge(&state.commits[idx], state, x, y);
            self.open_menu(x, y, kind, name);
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
        }
        true
    }
}

impl Desk {
    pub fn prepare(&mut self, view: &mut View) {
        // Apply completed ref scans before preparing cached graph images.
        self.poll();
        self.trail.record(view);
        if let View::List(v) = view {
            let s = v.as_mut_list_state();
            self.poll_explorer(s);
            self.index_rail(s);
            let target = (!self.classic).then_some(s.selected_abs);
            s.kael_accents(target, |hash| self.refs.unpushed(hash));
        }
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
        for (subject, name, title) in [
            ("feat(ui)!: 新界面", "FEAT", "(ui)!: 新界面"),
            ("FIX: cursor", "FIX", "cursor"),
            ("fix!: remove", "FIX", "!: remove"),
            ("refactor(core): a: b", "REFACTOR", "(core): a: b"),
            ("ui: 标题", "UI", "标题"),
        ] {
            let badge = badge(subject).unwrap();
            assert_eq!((badge.name, badge.title), (name, title));
            for selected in [false, true] {
                let spans = badge.spans(selected);
                assert_eq!(spans.iter().map(Span::width).sum::<usize>(), badge.width());
                assert_eq!(spans[0].style.fg, spans[1].style.bg);
                assert_eq!(spans[2].style.fg, spans[1].style.bg);
            }
        }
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
            GitAction::DeleteRemoteBranch,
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

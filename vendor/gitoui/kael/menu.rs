use super::*;
use crate::git::Ref;
use crate::text_fit::{ellipsize_middle, width};
use ratatui::text::Line;

const MENU_BG: Color = Color::Rgb(24, 33, 42);
const MERGE_SUFFIX: &str = "到当前分支";

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Commit,
    Local,
    Remote,
    Tag,
    Worktree,
    Pane,
}

#[derive(Debug)]
pub(super) struct Menu {
    anchor: (u16, u16),
    width: u16,
    entries: Vec<Entry>,
    rows: Vec<usize>,
}

#[derive(Debug)]
struct Entry {
    icon: &'static str,
    color: Color,
    label: &'static str,
    detail: String,
    group: bool,
    action: Command,
}

#[derive(Debug)]
enum Command {
    Event(E),
    Message(String),
    Pane { key: char, enabled: bool, args: Vec<String> },
}

// Query the owning pane on each open, including when it is not active.
fn pane_entries(entries: &mut Vec<Entry>) {
    if std::env::var_os("TMUX").is_none() {
        return;
    }
    let Ok(id) = std::env::var("TMUX_PANE") else { return };
    if !id.strip_prefix('%').is_some_and(|n| n.parse::<u32>().is_ok()) {
        return;
    }
    let Ok(out) = std::process::Command::new("tmux")
        .args(["display-message", "-p", "-t", &id,
            "#{pane_floating_flag}:#{window_panes}:#{window_zoomed_flag}"])
        .output() else { return };
    if out.status.success() {
        append_panes(entries, &id, String::from_utf8_lossy(&out.stdout).trim());
    }
}

fn append_panes(entries: &mut Vec<Entry>, id: &str, state: &str) {
    let fields: Vec<_> = state.split(':').collect();
    let [floating, count, zoomed] = fields[..] else { return };
    let multiple = count.parse::<usize>().is_ok_and(|n| n > 1);
    let first = entries.len();
    let mut add = |key, label, enabled, args: &[&str]| {
        entries.push(Entry {
            icon: "",
            color: TEXT,
            label,
            detail: String::new(),
            group: first > 0 && entries.len() == first,
            action: Command::Pane {
                key,
                enabled,
                args: args.iter().map(|s| s.to_string()).collect(),
            },
        });
    };
    match floating {
        "1" => add('t', "Tile", true, &["join-pane", "-s", id, "-t", id]),
        "0" => add('f', "Float", true, &[
            "break-pane", "-s", id, "-W", "-x", "80%", "-y", "80%",
            ";", "move-pane", "-t", id, "-P", "centre",
        ]),
        _ => {} // Older tmux versions lack floating panes.
    }
    add(
        'z',
        if zoomed == "1" { "Unzoom" } else { "Zoom" },
        multiple,
        &["resize-pane", "-Z", "-t", id],
    );
}

impl Entry {
    fn enabled(&self) -> bool {
        !matches!(self.action, Command::Pane { enabled: false, .. })
    }

    fn line(&self, available: usize) -> Line<'_> {
        if let Command::Pane { key, enabled, .. } = self.action {
            let label = format!(" {}", self.label);
            return if enabled {
                Line::raw(format!("{label:<pad$}({key}) ", pad = available.saturating_sub(4)))
            } else {
                Line::raw(label)
            };
        }
        // Match the References icon gutter and Tabby's vector drawing contract.
        let mut spans = vec![
            Span::styled(format!(" {}  ", self.icon), strong(self.color)),
            Span::raw(self.label),
        ];
        if !self.detail.is_empty() {
            // Keep both the remote and the end of a long topic name visible.
            let prefix = 4 + width(self.label) + 1;
            let room = available.saturating_sub(prefix + 1);
            let suffix = if room >= width(MERGE_SUFFIX) + 6 { MERGE_SUFFIX } else { "" };
            let detail = ellipsize_middle(&self.detail, room.saturating_sub(width(suffix) + 1));
            spans.push(Span::styled(format!(" {detail} "), strong(MINT)));
            spans.push(Span::raw(suffix));
        }
        Line::from(spans)
    }
}

fn anchor_at(area: Rect, anchor: (u16, u16), w: u16, h: u16) -> Rect {
    // Flip at an edge to avoid opening an action directly under the pointer.
    let mut rect = centered(area, w, h);
    let place = |pos: u16, start: u16, end: u16, size: u16| {
        let pos = pos.clamp(start, end.saturating_sub(1).max(start));
        if end - pos >= size {
            pos
        } else {
            (pos + 1).saturating_sub(size).max(start)
        }
    };
    rect.x = place(anchor.0, area.x, area.right(), rect.width);
    rect.y = place(anchor.1, area.y, area.bottom(), rect.height);
    rect
}

// A border through a double-width glyph leaves a blank half outside the popup.
// Expand by at most one cell per side when that preserves more complete glyphs.
fn fit_edges(buf: &ratatui::buffer::Buffer, area: Rect, mut rect: Rect) -> Rect {
    let cuts = |x: u16| {
        if x == area.left() || x == area.right() {
            return 0;
        }
        (rect.top()..rect.bottom())
            .filter(|&y| Span::raw(buf[(x - 1, y)].symbol()).width() > 1)
            .count()
    };
    let left = rect.left();
    let right = rect.right();
    let extend_left = left > area.left() && cuts(left) > cuts(left - 1);
    let extend_right = right < area.right() && cuts(right) > cuts(right + 1);
    rect.x -= u16::from(extend_left);
    rect.width += u16::from(extend_left) + u16::from(extend_right);
    rect
}

impl Menu {
    pub(super) fn badge(c: &CommitInfo, state: &State, x: u16, y: u16) -> (Kind, String) {
        if c.is_uncommitted {
            return (Kind::Worktree, String::new());
        }
        if let Some(tag) = state.tag_at_position(x, y) {
            return (Kind::Tag, tag);
        }
        if let Some(branch) = state.branch_at_position(x, y) {
            for reference in &c.refs {
                match reference {
                    Ref::Branch { name, .. } if name == &branch => return (Kind::Local, branch),
                    Ref::RemoteBranch { name, .. } if name == &branch => {
                        return (Kind::Remote, branch)
                    }
                    _ => {}
                }
            }
        }
        (Kind::Commit, sha(c))
    }

    pub(super) fn at(&self, items: Rect, x: u16, y: u16) -> Option<usize> {
        if !hit(items, x, y) {
            return None;
        }
        self.rows
            .iter()
            .position(|&row| row == (y - items.y) as usize)
            .filter(|&i| self.entries[i].enabled())
    }
}

impl Desk {
    pub(super) fn open_menu(&mut self, x: u16, y: u16, kind: Kind, name: String) {
        self.open_menu_with(x, y, kind, name, pane_entries);
    }

    fn open_menu_with(
        &mut self,
        x: u16,
        y: u16,
        kind: Kind,
        name: String,
        panes: impl FnOnce(&mut Vec<Entry>),
    ) {
        use Command::{Event, Message};
        let mut entries = Vec::new();
        let mut add = |icon, color, label, detail: &str, group, action| {
            entries.push(Entry { icon, color, label, detail: detail.into(), group, action });
        };
        let dialog = |d| Event(E::OpenDialog(d));
        let copy =
            |label: &str| Event(E::CopyToClipboard { name: label.into(), value: name.clone() });
        let target = name.clone();
        // Tabby reserves bold lime on the menu background for the active row.
        match kind {
            Kind::Pane => {}
            Kind::Commit => {
                add("", DIM, "复制提交哈希", "", false, copy("SHA"));
                add("", DIM, "复制提交信息", "", false, Message(name.clone()));
                add("↶", GOLD, "重置分支", "", true, dialog(D::Reset { target: target.clone() }));
                add(
                    "",
                    MINT,
                    "创建分支",
                    "",
                    false,
                    dialog(D::CreateBranch { target: target.clone() }),
                );
                add(
                    BOOKMARK,
                    GOLD,
                    "添加标签",
                    "",
                    false,
                    dialog(D::AddTag { target: target.clone() }),
                );
                add(
                    "⇄",
                    MINT,
                    "Checkout",
                    "",
                    true,
                    dialog(D::Checkout { target: target.clone(), is_branch: false }),
                );
                add(
                    "",
                    MINT,
                    "Cherry Pick",
                    "",
                    false,
                    dialog(D::CherryPick { target: target.clone() }),
                );
                add("↩", GOLD, "Revert", "", false, dialog(D::Revert { target: target.clone() }));
                add(
                    "",
                    MINT,
                    "合并",
                    &name[..8.min(name.len())],
                    true,
                    dialog(D::Merge { target, is_branch: false }),
                );
            }
            Kind::Tag => {
                add("↑", MINT, "推送标签", "", false, dialog(D::PushTag { tag: name.clone() }));
                add("", RED, "删除标签", "", false, dialog(D::DeleteTag { tag: name.clone() }));
                add("", DIM, "复制标签名", "", true, copy("Tag"));
            }
            Kind::Local | Kind::Remote => {
                let remote = kind == Kind::Remote;
                let current = !remote && name == self.refs.current;
                let reference = if remote {
                    format!("refs/remotes/{name}")
                } else {
                    format!("refs/heads/{name}")
                };
                if !current {
                    add(
                        "⇄",
                        MINT,
                        "检出分支",
                        "",
                        false,
                        dialog(D::Checkout {
                            target: if remote { reference.clone() } else { target.clone() },
                            is_branch: true,
                        }),
                    );
                    add(
                        "",
                        RED,
                        if remote { "删除远程分支" } else { "删除本地分支" },
                        "",
                        false,
                        dialog(D::DeleteBranch { branch: target.clone(), is_remote: remote }),
                    );
                }
                if remote {
                    add(
                        "↓",
                        MINT,
                        "拉取到当前分支",
                        "",
                        true,
                        dialog(D::PullBranch { branch: reference.clone() }),
                    );
                } else {
                    add(
                        "↑",
                        MINT,
                        "推送分支",
                        "",
                        !current,
                        dialog(D::PushBranch { branch: target }),
                    );
                }
                if !current {
                    add(
                        "",
                        MINT,
                        "合并",
                        &name,
                        false,
                        dialog(D::Merge { target: reference, is_branch: true }),
                    );
                }
                add("", DIM, "复制分支名", "", true, copy("Branch"));
            }
            Kind::Worktree => {
                add("", MINT, "查看工作区", "", false, Event(E::OpenUncommitted));
                add("✓", MINT, "提交更改", "", false, dialog(D::CommitWithMessage));
            }
        }
        let git_width = entries.iter().map(|e| e.line(52).width() + 4).max().unwrap_or(0);
        panes(&mut entries);
        if entries.is_empty() {
            return;
        }
        let width = git_width.clamp(21, 54) as u16;
        self.last_click = None;
        self.show(Panel::Menu);
        self.menu = Some(Menu { anchor: (x, y), width, entries, rows: Vec::new() });
    }

    pub(super) fn menu_key(&mut self, key: char, ec: &EventController) {
        if let Some(i) = self.menu.as_ref().and_then(|menu| {
            menu.entries.iter().position(
                |e| matches!(e.action, Command::Pane { key: k, enabled: true, .. } if key == k),
            )
        }) {
            self.cursor = i;
            self.run_menu(ec);
        }
    }

    pub(super) fn run_menu(&mut self, ec: &EventController) {
        let Some(mut menu) = self.menu.take() else { return };
        let index = self.cursor.min(menu.entries.len() - 1);
        if !menu.entries[index].enabled() {
            self.menu = Some(menu);
            return;
        }
        self.close();
        match menu.entries.swap_remove(index).action {
            Command::Pane { args, .. } => {
                match std::process::Command::new("tmux").args(args).output() {
                    Ok(out) if out.status.success() => {}
                    Ok(out) => ec.send(E::NotifyWarn(format!(
                        "tmux: {}",
                        String::from_utf8_lossy(&out.stderr).trim()
                    ))),
                    Err(err) => ec.send(E::NotifyWarn(format!("tmux: {err}"))),
                }
            }
            Command::Event(event) => ec.send(event),
            Command::Message(hash) => {
                match data::git(&self.root, &["show", "-s", "--format=%B", &hash]) {
                    Ok(bytes) => ec.send(E::CopyToClipboard {
                        name: "Commit message".into(),
                        value: String::from_utf8_lossy(&bytes).trim_end_matches('\n').into(),
                    }),
                    Err(err) => ec.send(E::NotifyWarn(err)),
                }
            }
        }
    }

    pub(super) fn draw_menu(&mut self, f: &mut Frame) {
        let Some(menu) = &mut self.menu else { return };
        let count = menu.entries.len();
        self.cursor = self.cursor.min(count - 1);
        let groups = menu.entries.iter().filter(|e| e.group).count();
        let divided = count + groups + 2 <= self.area.height as usize;
        let height = count + 2 + if divided { groups } else { 0 };
        let rect = anchor_at(self.area, menu.anchor, menu.width, height as u16);
        let rect = fit_edges(f.buffer_mut(), self.area, rect);
        self.overlay = rect;
        clip_left_edge(f.buffer_mut(), rect);
        let border = Block::bordered().border_style(style(EDGE)).style(style(TEXT).bg(MENU_BG));
        let inner = border.inner(rect);
        f.render_widget(Clear, rect);
        f.render_widget(border, rect);
        self.items = inner;
        menu.rows.clear();
        if inner.is_empty() {
            return;
        }
        let h = inner.height as usize;
        self.list_offset = self
            .list_offset
            .min(self.cursor)
            .max((self.cursor + 1).saturating_sub(h))
            .min(count.saturating_sub(h));
        if inner.width >= 3 {
            for (visible, y, marker) in [
                (self.list_offset > 0, rect.y, "▲"),
                (self.list_offset + h < count, rect.bottom() - 1, "▼"),
            ] {
                if visible {
                    f.buffer_mut()[(inner.right() - 2, y)].set_symbol(marker).set_fg(GREEN);
                }
            }
        }
        let rule = format!("├{}┤", "─".repeat(inner.width as usize));
        let mut row = 0;
        for (i, e) in menu.entries.iter().enumerate() {
            if i < self.list_offset || row >= h {
                menu.rows.push(usize::MAX);
                continue;
            }
            if divided && e.group {
                put(f, rect, row + 1, &rule, style(EDGE));
                row += 1;
            }
            menu.rows.push(row);
            let area = Rect::new(inner.x, inner.y + row as u16, inner.width, 1);
            let row_style = if !e.enabled() {
                style(Color::Rgb(119, 128, 112))
            } else if i == self.cursor {
                strong(GREEN)
            } else {
                style(TEXT)
            }
            .bg(MENU_BG);
            let line = e.line(inner.width as usize);
            f.render_widget(Paragraph::new(line).style(row_style), area);
            row += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edges_preserve_neighbors_and_avoid_splitting_wide_text() {
        use ratatui::{backend::TestBackend, Terminal};
        let tmp = tempfile::tempdir().unwrap();
        let mut desk = Desk::new(tmp.path());
        desk.open_menu_with(5, 2, Kind::Pane, String::new(), |entries| {
            append_panes(entries, "%5", "0:1:0")
        });
        let mut term = Terminal::new(TestBackend::new(50, 20)).unwrap();
        term.draw(|f| {
            desk.area = f.area();
            for y in 0..20 {
                f.buffer_mut().set_string(
                    0,
                    y,
                    "abcd中".to_owned() + &"x".repeat(19) + "文end",
                    style(TEXT),
                );
            }
            desk.draw_menu(f);
        })
        .unwrap();
        let buf = term.backend().buffer();
        let r = desk.overlay;
        assert_eq!((r.left(), r.right()), (4, 27));
        assert_eq!(r.height, 4);
        assert_eq!(desk.items.top(), r.top() + 1);
        assert_eq!(desk.items.bottom(), r.bottom() - 1);
        for y in r.top()..r.bottom() {
            assert_eq!(buf[(3, y)].symbol(), "d");
            assert_eq!(buf[(27, y)].symbol(), "e");
        }
        for x in 6..25 {
            assert_eq!(buf[(x, r.top() - 1)].symbol(), "x");
            assert_eq!(buf[(x, r.bottom())].symbol(), "x");
        }
        let menu = desk.menu.unwrap();
        assert_eq!(menu.entries.len(), 2);
        assert_eq!(menu.entries[0].label, "Float");
        assert_eq!(menu.entries[1].label, "Zoom");
        assert_eq!(menu.at(desk.items, 6, desk.items.y + 1), None);
    }

    #[test]
    fn fits_corners_and_resized_windows() {
        for w in [0, 1, 18, 40, 90] {
            for h in [0, 1, 6, 20, 36] {
                let area = Rect::new(2, 1, w, h);
                for anchor in [(2, 1), (20, 8), (89, 35), (200, 70)] {
                    let r = anchor_at(area, anchor, 32, 14);
                    assert!(r.x >= area.x && r.right() <= area.right());
                    assert!(r.y >= area.y && r.bottom() <= area.bottom());
                }
            }
        }
    }

    #[test]
    fn long_names_keep_their_target_and_separators_are_inert() {
        use ratatui::{backend::TestBackend, Terminal};
        let tmp = tempfile::tempdir().unwrap();
        let mut desk = Desk::new(tmp.path());
        let name = "upstream/feature/很长的分支名称/some-more-text/issue-239";
        desk.open_menu_with(75, 19, Kind::Remote, name.into(), |_| {});
        let mut term = Terminal::new(TestBackend::new(80, 20)).unwrap();
        term.draw(|f| {
            desk.area = f.area();
            desk.draw_menu(f);
        })
        .unwrap();
        let m = desk.menu.as_ref().unwrap();
        let r = desk.items;
        assert_eq!(m.at(r, r.x, r.y + 2), None);
        assert_eq!(m.at(r, r.x, r.y + 4), Some(3));
        let line = m.entries[3].line(r.width as usize);
        assert!(line.width() <= r.width as usize);
        let text = line.to_string();
        assert!(
            text.contains("upstream/") && text.contains("…") && text.contains("issue-239"),
            "{text}"
        );
        assert!(
            matches!(&m.entries[3].action, Command::Event(E::OpenDialog(D::Merge { target, .. })) if target == &format!("refs/remotes/{name}"))
        );
        desk.area = Rect::new(0, 0, 36, 5);
        desk.cursor = usize::MAX;
        term.draw(|f| desk.draw_menu(f)).unwrap();
        let r = desk.items;
        let m = desk.menu.as_ref().unwrap();
        assert_eq!(m.at(r, r.x, r.bottom() - 1), Some(4));
    }
}

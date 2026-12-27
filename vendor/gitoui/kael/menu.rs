use super::*;
use crate::git::Ref;
use crate::text_fit::{ellipsize_middle, width};
use ratatui::text::Line;

const MERGE_SUFFIX: &str = "到当前分支";

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Commit,
    Local,
    Remote,
    Tag,
    Worktree,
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
}

impl Entry {
    fn line(&self, available: usize) -> Line<'_> {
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
        self.rows.iter().position(|&row| row == (y - items.y) as usize)
    }
}

impl Desk {
    pub(super) fn open_menu(&mut self, x: u16, y: u16, kind: Kind, name: String) {
        use Command::{Event, Message};
        let mut entries = Vec::new();
        let mut add = |icon, color, label, detail: &str, group, action| {
            entries.push(Entry { icon, color, label, detail: detail.into(), group, action });
        };
        let dialog = |d| Event(E::OpenDialog(d));
        let copy =
            |label: &str| Event(E::CopyToClipboard { name: label.into(), value: name.clone() });
        let target = name.clone();
        match kind {
            Kind::Commit => {
                add("", DIM, "复制提交哈希", "", false, copy("SHA"));
                add("", DIM, "复制提交信息", "", false, Message(name.clone()));
                add("↶", GOLD, "重置分支", "", true, dialog(D::Reset { target: target.clone() }));
                add(
                    "",
                    GREEN,
                    "创建分支",
                    "",
                    false,
                    dialog(D::CreateBranch { target: target.clone() }),
                );
                add(BOOKMARK, GOLD, "添加标签", "", false, dialog(D::AddTag { target: target.clone() }));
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
                    GREEN,
                    "Cherry Pick",
                    "",
                    false,
                    dialog(D::CherryPick { target: target.clone() }),
                );
                add("↩", GOLD, "Revert", "", false, dialog(D::Revert { target: target.clone() }));
                add(
                    "",
                    GREEN,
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
                        GREEN,
                        "推送分支",
                        "",
                        !current,
                        dialog(D::PushBranch { branch: target }),
                    );
                }
                if !current {
                    add(
                        "",
                        GREEN,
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
                add("✓", GREEN, "提交更改", "", false, dialog(D::CommitWithMessage));
            }
        }
        self.last_click = None;
        self.show(Panel::Menu);
        let width =
            entries.iter().map(|e| e.line(52).width() + 4).max().unwrap_or(0).clamp(21, 54) as u16;
        self.menu = Some(Menu { anchor: (x, y), width, entries, rows: Vec::new() });
    }

    pub(super) fn run_menu(&mut self, ec: &EventController) {
        let Some(mut menu) = self.menu.take() else { return };
        let index = self.cursor.min(menu.entries.len() - 1);
        self.close();
        match menu.entries.swap_remove(index).action {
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
        self.overlay = rect;
        clip_left_edge(f.buffer_mut(), rect);
        let border = Block::bordered()
            .border_type(BorderType::Rounded)
            .border_style(style(GREEN))
            .style(style(TEXT).bg(PANEL));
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
        let rule = format!(" {}", "─".repeat(inner.width.saturating_sub(2) as usize));
        let mut row = 0;
        for (i, e) in menu.entries.iter().enumerate() {
            if i < self.list_offset || row >= h {
                menu.rows.push(usize::MAX);
                continue;
            }
            if divided && e.group {
                put(f, inner, row, &rule, style(EDGE));
                row += 1;
            }
            menu.rows.push(row);
            let area = Rect::new(inner.x, inner.y + row as u16, inner.width, 1);
            let selected = i == self.cursor;
            let row_style = if selected { active() } else { style(TEXT).bg(PANEL) };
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
        desk.open_menu(75, 19, Kind::Remote, name.into());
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

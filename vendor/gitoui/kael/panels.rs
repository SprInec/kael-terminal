use super::*;
use chrono::Datelike;
fn count(n: usize, unit: &str) -> String {
    format!("{n} {unit}{}", if n == 1 { "" } else { "s" })
}
fn heat(n: u64, peak: u64) -> Color {
    if n == 0 {
        EDGE
    } else {
        HEAT[1
            + (4. * (n as f64 / peak.max(1) as f64).sqrt())
                .round()
                .min(4.) as usize]
    }
}
fn meter(f: &mut Frame, r: Rect, line: usize, plus: u64, minus: u64) {
    if line >= r.height as usize {
        return;
    }
    let total = plus + minus;
    let n = if total == 0 {
        0
    } else {
        (r.width as u64 * plus / total) as usize
    };
    let y = r.y + line as u16;
    for i in 0..r.width {
        f.buffer_mut()[(r.x + i, y)]
            .set_symbol("━")
            .set_fg(if total == 0 {
                EDGE
            } else if i < n as u16 {
                MINT
            } else {
                RED
            });
    }
}
fn inside(r: Rect) -> Rect {
    r.inner(ratatui::layout::Margin {
        horizontal: 1,
        vertical: 0,
    })
}
fn section(r: Rect, skip: u16) -> Rect {
    Rect::new(
        r.x,
        r.y + skip.min(r.height),
        r.width,
        r.height.saturating_sub(skip),
    )
}
fn node(c: &CommitInfo, head: bool) -> &'static str {
    if c.is_uncommitted {
        "◌"
    } else if head {
        "◉"
    } else if c.commit.parent_commit_hashes.len() > 1 {
        "◆"
    } else {
        "●"
    }
}
fn date(c: &CommitInfo) -> String {
    if c.is_uncommitted {
        return "Worktree".into();
    }
    let date = c
        .commit
        .author_date
        .with_timezone(&chrono::Local)
        .date_naive();
    match (chrono::Local::now().date_naive() - date).num_days() {
        0 => "Today".into(),
        1 => "Yesterday".into(),
        _ => date.to_string(),
    }
}
impl Desk {
    pub fn draw(&mut self, f: &mut Frame, view: &View, ctx: &crate::app::AppContext) {
        self.author_sixels.clear();
        if !matches!(view, View::List(_)) || self.classic {
            self.hover = None;
        }
        if let Some(s) = Self::list(view).filter(|_| !self.classic) {
            if let Some(c) = s.commits.get(s.selected_abs) {
                let target = sha(c);
                if self.selected != target {
                    self.rapid = self.changed.elapsed().as_millis() < 85;
                    self.selected = target.clone();
                    self.changed = Instant::now();
                    self.file_scroll = 0;
                }

                if self.right.width > 0 || self.panel == Some(Panel::Inspect) {
                    if !self.rapid
                        || self.changed.elapsed().as_millis() >= 55
                        || self.panel.is_some()
                    {
                        self.request(&target)
                    }
                }
                self.decorate(f, s);
                self.rail(f, s);
                if self.left.width > 0 {
                    self.branches(f, self.left, false, Some(s), ctx.color_theme.list_ref_tag_fg);
                    join_footer(f, self.left.right() - 1, self.area.bottom());
                }
                if self.right.width > 0 {
                    self.inspector(f, self.right, c, false);
                    join_footer(f, self.right.x, self.area.bottom());
                }
            }
        }
        if let Some(panel) = self.panel {
            match panel {
                Panel::Snapshot => self.source(f),
                Panel::Explore => {
                    if let Some(s) = Self::list(view) {
                        self.explorer(f, s, ctx)
                    }
                }
                Panel::Inspect => {
                    if let Some(c) = Self::list(view).and_then(|s| s.commits.get(s.selected_abs)) {
                        self.request(&sha(c));
                        let r = self.popup(
                            f,
                            72,
                            24,
                            "Commit inspector  ·  H 历史   B 溯源   T 文件树",
                            GREEN,
                        );
                        self.inspector(f, r, c, true)
                    }
                }
                Panel::Branches => {
                    let r = self.popup(f, 58, 22, "Checkout · branches", GREEN);
                    self.branches(f, r, true, Self::list(view), ctx.color_theme.list_ref_tag_fg)
                }
                Panel::Insights => self.insights(f),
                Panel::History => {
                    if let Some(s) = Self::list(view) {
                        if self.author.is_some() {
                            self.author_history(f, s, ctx)
                        } else {
                            self.timeline(f, s)
                        }
                    }
                }
                Panel::Confirm => {
                    let r = self.popup(f, 68, 8, "Confirm Git operation", RED);
                    if let Some((target, action)) = &self.confirm {
                        use crate::event::GitAction;
                        let warning = match action {
                            GitAction::Reset { mode } => {
                                format!("Reset · {mode} · 移动当前分支指针")
                            }
                            GitAction::PushBranch { .. } => "Force push · 覆盖远端分支历史".into(),
                            GitAction::DeleteBranch { force } => format!(
                                "Delete branch · 删除分支{}",
                                if *force { "（强制）" } else { "" }
                            ),
                            GitAction::ApplyStash => "Apply stash · 应用到工作区，保留储藏".into(),
                            _ => "确认 Git 操作".into(),
                        };
                        put(f, r, 0, &warning, strong(RED));
                        put(f, r, 1, &clean(target), style(TEXT));
                        put(f, r, 3, "Y  执行     N / Esc  取消", strong(GOLD));
                    }
                }
                Panel::Palette | Panel::Menu => self.palette(f, view, panel == Panel::Menu),
            }
        }
        if self.motion
            && self.flash.is_some_and(|t| t.elapsed().as_millis() < 300)
            && matches!(view, View::Uncommitted(_) | View::Diff(_))
        {
            let r = self.area;
            if r.width > 5 && r.height > 0 {
                let t = self.flash.unwrap().elapsed().as_millis().min(300) as u16;
                let start = (r.right() - 5).saturating_sub((300 - t) * 5 / 300);
                put(
                    f,
                    Rect::new(start.max(r.x), r.y, 5, 1),
                    0,
                    "  ⇄  ",
                    active(),
                )
            }
        }
    }
    fn popup(&mut self, f: &mut Frame, w: u16, h: u16, title: &str, c: Color) -> Rect {
        let ms = self.modal_time.elapsed().as_millis();
        let c = if self.motion && ms < 130 && c == GREEN {
            Color::Rgb(
                (92 + ms * 85 / 130) as u8,
                (121 + ms * 112 / 130) as u8,
                (55 + ms * 50 / 130) as u8,
            )
        } else {
            c
        };
        self.overlay = centered(self.area, w, h);
        self.items = Rect::default();
        self.list_offset = 0;
        inside(box_in(f, self.overlay, title, c, PANEL))
    }
    fn fit(&mut self, r: Rect, count: usize) -> usize {
        self.items = r;
        self.cursor = self.cursor.min(count.saturating_sub(1));
        // Keep mouse targets still when hovering adjacent rows.
        self.list_offset = self
            .list_offset
            .min(self.cursor)
            .max((self.cursor + 1).saturating_sub(r.height as usize))
            .min(count.saturating_sub(r.height as usize));
        self.list_offset
    }
    fn branches(
        &mut self,
        f: &mut Frame,
        r: Rect,
        modal: bool,
        state: Option<&State>,
        tag_color: Color,
    ) {
        let r = if modal {
            r
        } else {
            inside(box_in(f, r, "References", EDGE, Color::Reset))
        };
        let count = self.refs.rows.len();
        let off = if modal {
            self.fit(r, count)
        } else {
            self.ref_scroll = self.ref_scroll.min(count.saturating_sub(r.height as usize));
            self.ref_scroll
        };
        for (i, (name, h, _)) in self
            .refs
            .rows
            .iter()
            .skip(off)
            .take(r.height as usize)
            .enumerate()
        {
            let local = name.strip_prefix("refs/heads/");
            let tag = name.strip_prefix("refs/tags/");
            let head = local == Some(self.refs.current.as_str());
            let label = local.or(tag).unwrap_or_else(|| name.trim_start_matches("refs/remotes/"));
            let symbol = if name.starts_with("refs/remotes/") {
                self.refs.remote_icon(label)
            } else {
                ref_icon(tag.is_some(), head)
            };
            let tone = if tag.is_some() {
                // Annotated tags have already been peeled to their target SHA.
                state.and_then(|s| s.graph_color_of(&crate::git::CommitHash::from(h.as_str())))
                    .unwrap_or(tag_color)
            } else if name.starts_with("refs/remotes/") {
                stable(label.split_once('/').map_or(label, |(_, b)| b))
            } else {
                stable(label)
            };
            let selected = if modal {
                i + off == self.cursor
            } else {
                h == &self.selected
                    || self
                        .hover
                        .is_some_and(|(x, y)| hit(r, x, y) && y == r.y + i as u16)
            };
            put(
                f,
                r,
                i,
                &format!(" {symbol}  {label}"),
                if selected {
                    active()
                } else if head {
                    strong(tone)
                } else {
                    style(tone)
                },
            );
            // The symbol has a spare cell on each side for bold icon fonts.
            if r.width >= 4 {
                f.buffer_mut()[(r.x + 1, r.y + i as u16)].set_style(strong(tone));
            }
        }
        if count == 0 {
            put(
                f,
                r,
                0,
                if self.ref_rx.is_some() {
                    "Loading…"
                } else {
                    "No references"
                },
                style(DIM),
            )
        }
    }
    fn inspector(&mut self, f: &mut Frame, r: Rect, c: &CommitInfo, modal: bool) {
        let r = if modal {
            r
        } else {
            inside(box_in(f, r, "Inspector", EDGE, Color::Reset))
        };
        let id = sha(c);
        let status = if c.is_uncommitted {
            ""
        } else if self.refs.shared.contains(&id) {
            "● remote"
        } else if self.refs.local.contains(&id) {
            "↑ local"
        } else {
            "· unknown"
        };
        put(
            f,
            r,
            0,
            &format!("{}   {}", short(c), status),
            strong(GREEN),
        );
        put(
            f,
            r,
            1,
            &format!("{}  {}", date(c), clean(&c.commit.author_name)),
            style(DIM),
        );
        let message = if c.is_uncommitted {
            format!(
                "{} staged   {} unstaged   {} new",
                c.uncommitted_staged, c.uncommitted_unstaged, c.uncommitted_untracked
            )
        } else {
            clean(&c.commit.commit_message)
        };
        let mut body = section(r, 2);
        body.height = body.height.min(if modal { 5 } else { 2 });
        if modal {
            if let Some(d) = self.cache.get(&id) {
                f.render_widget(
                    Paragraph::new(format!("{}\n{}", message, d.body))
                        .wrap(Wrap { trim: true })
                        .style(style(TEXT)),
                    body,
                );
            }
        } else {
            f.render_widget(
                Paragraph::new(message)
                    .wrap(Wrap { trim: true })
                    .style(style(TEXT)),
                body,
            );
        }
        let start = 2 + body.height as usize;
        self.items = Rect::default();
        let Some(d) = self.cache.get(&id) else {
            // Avoid flashing a loading label for fast local reads.
            if self.changed.elapsed().as_millis() >= 140 {
                put(f, r, start, "Reading changes…", style(DIM));
            }
            return;
        };
        if !d.error.is_empty() {
            put(f, r, start, &d.error, style(RED));
            return;
        }
        put(
            f,
            r,
            start,
            &format!(
                "{}   +{}  −{}",
                count(d.files.len(), "file"),
                d.plus,
                d.minus
            ),
            strong(MINT),
        );
        meter(f, r, start + 1, d.plus, d.minus);
        let files = section(r, start as u16 + 2);
        let off = if modal {
            let n = d.files.len();
            self.fit(files, n)
        } else {
            self.items = files;
            self.file_scroll = self
                .file_scroll
                .min(d.files.len().saturating_sub(files.height as usize));
            self.file_scroll
        };
        let d = &self.cache[&id];
        for (i, file) in d
            .files
            .iter()
            .skip(off)
            .take(files.height as usize)
            .enumerate()
        {
            let tag = if file.binary {
                "BIN".to_owned()
            } else {
                format!("+{} −{}", file.plus, file.minus)
            };
            let w = files
                .width
                .saturating_sub(console::measure_text_width(&tag) as u16 + 1);
            let name = crate::text_fit::ellipsize_end(&clean(&file.path), w as usize);
            let high = modal && off + i == self.cursor
                || !modal
                    && self
                        .hover
                        .is_some_and(|(x, y)| hit(files, x, y) && y == files.y + i as u16);
            put(
                f,
                files,
                i,
                &name,
                if high { active() } else { style(TEXT) },
            );
            if w > 0 {
                put(
                    f,
                    Rect::new(files.x + w + 1, files.y, files.width - w - 1, files.height),
                    i,
                    &tag,
                    style(if file.minus == 0 {
                        MINT
                    } else if file.plus == 0 {
                        RED
                    } else {
                        GOLD
                    }),
                );
            }
        }
    }
    fn decorate(&self, f: &mut Frame, s: &State) {
        let [_, _, graph, marker, message] = s.kael_columns;
        let lane = |info: &CommitInfo| {
            let hash = &info.commit.commit_hash;
            if s.kael_smooth_lanes {
                s.graph().commit_color_map.get(hash).copied()
            } else {
                s.graph().commit_pos_map.get(hash).map(|&(x, _)| x)
            }
        };
        let focus = s.commits.get(s.selected_abs).and_then(lane);
        let text_area = self.center.intersection(f.area());
        let start = self.started.elapsed().as_millis();
        for (i, c) in s.commits.iter().skip(s.offset).take(s.height).enumerate() {
            let y = message.y + i as u16;
            if message.width == 0 || y >= message.bottom() || y >= self.center.bottom() {
                break;
            }
            let index = i + s.offset;
            let head = s.head_commit_hash.as_ref() == Some(&c.commit.commit_hash);
            let selected = index == s.selected_abs;
            let highlighted = selected || s.marked_compare_commit() == Some(&c.commit.commit_hash);
            let symbol = if selected { "◎" } else { node(c, head) };
            let mut st = style(c.graph_color);
            if self.motion
                && !self.rapid
                && start < 420
                && i as u128 * 420 > start * s.height as u128
            {
                st = style(EDGE)
            }
            // Use the actual row fill, including compare marks and custom themes.
            // The cap occupies only the graph's existing padding cell.
            let row_bg = f.buffer_mut()[(message.x, y)].bg;
            if marker.width > 0 {
                let mark = if highlighted {
                    ""
                } else if graph.width == 0 {
                    symbol
                } else if head {
                    ""
                } else if c.is_uncommitted {
                    "◆"
                } else if self.refs.local.contains(c.commit.commit_hash.as_str()) {
                    ""
                } else if self.refs.shared.contains(c.commit.commit_hash.as_str()) {
                    ""
                } else {
                    ""
                };
                // Selection replaces the glyph, preserving the marker's foreground.
                let mut ink = if head {
                    strong(GREEN)
                } else {
                    st.add_modifier(Modifier::BOLD)
                };
                if highlighted {
                    ink = ink.bg(row_bg);
                }
                f.buffer_mut()[(marker.x, y)]
                    .set_symbol(mark)
                    .set_style(ink);
            }
            // Apply once after badges and markers have their final foreground.
            // Graph pixels and ASCII lanes use their own opacity.
            if focus.zip(lane(c)).is_some_and(|(a, b)| a != b) {
                let buf = f.buffer_mut();
                let mut cap = None;
                for x in text_area.left()..text_area.right() {
                    if (graph.left()..graph.right()).contains(&x) {
                        continue;
                    }
                    let cell = &mut buf[(x, y)];
                    // Badge ends use foreground ink for the body's fill.
                    // Dim both together without changing the row background.
                    if let Some((fill, muted)) = cap {
                        if cell.bg == fill {
                            cell.set_bg(muted);
                        } else {
                            cap = None;
                        }
                    }
                    if let Color::Rgb(r, g, b) = cell.fg {
                        let muted = Color::Rgb(r.div_ceil(2), g.div_ceil(2), b.div_ceil(2));
                        if cell.symbol() == "" && x >= message.x {
                            cap = Some((cell.fg, muted));
                        }
                        cell.set_fg(muted);
                    }
                }
            }
            if graph.width > 0 {
                let pad = graph.right() - 1;
                if highlighted
                    && marker.width > 0
                    && marker.x == graph.right()
                    && row_bg != Color::Reset
                {
                    f.buffer_mut()[(pad, y)]
                        .set_symbol("")
                        .set_style(style(row_bg).bg(Color::Reset));
                }
                for x in graph.x..pad {
                    let cell = &mut f.buffer_mut()[(x, y)];
                    if cell.skip || cell.symbol().len() > 6 {
                        continue;
                    }
                    if matches!(cell.symbol(), "●" | "○" | "◉" | "◆" | "◯") {
                        // Preserve hollow nodes through selection and startup animation.
                        if self.refs.unpushed(c.commit.commit_hash.as_str()) {
                            continue;
                        }
                        let glyph = if selected && self.motion && start < 300 {
                            if start < 100 {
                                "·"
                            } else {
                                "○"
                            }
                        } else {
                            symbol
                        };
                        cell.set_symbol(glyph);
                    }
                }
            }
        }
    }
    fn palette(&mut self, f: &mut Frame, view: &View, menu: bool) {
        let commands = self.actions(view);
        let mut r = self.popup(
            f,
            68,
            18,
            if menu {
                "Commit actions"
            } else {
                "Kael  /  Gitoui"
            },
            GREEN,
        );
        if !menu {
            let mut query = self.query.as_str();
            while !query.is_empty() && console::measure_text_width(query) + 4 > r.width as usize {
                query = &query[query.chars().next().unwrap().len_utf8()..];
            }
            put(f, r, 0, &format!("› {query}▏"), strong(GREEN));
            put(
                f,
                r,
                1,
                if r.width >= 50 {
                    "输入命令或英文关键词   ↑↓ 选择   Enter 执行   Esc 关闭"
                } else {
                    "↑↓ 选择  Enter 执行  Esc 关闭"
                },
                style(DIM),
            );
            r = section(r, 2);
        }
        let off = self.fit(r, commands.len());
        for (i, a) in commands
            .iter()
            .skip(off)
            .take(r.height as usize)
            .enumerate()
        {
            let (_, name, en) = COMMANDS.iter().find(|v| &v.0 == a).unwrap();
            let recent = if self.recent.contains(a) { "↺" } else { " " };
            let cursor = if off + i == self.cursor {
                "▸"
            } else {
                recent
            };
            let text = format!(" {cursor}  {name}");
            put(
                f,
                r,
                i,
                &text,
                if off + i == self.cursor {
                    active()
                } else if matches!(a, Reset | Delete) {
                    style(RED)
                } else {
                    style(TEXT)
                },
            );
            if r.width > 38 {
                let right = section(r, i as u16);
                let x = right.x + 28;
                put(
                    f,
                    Rect::new(x, right.y, right.width - 28, 1),
                    0,
                    en,
                    style(if off + i == self.cursor { TEXT } else { DIM }),
                );
            }
        }
        if commands.is_empty() {
            put(f, r, 0, "没有匹配项 · Ctrl+U 清空", style(DIM))
        }
    }
    fn author_history(&mut self, f: &mut Frame, s: &State, ctx: &crate::app::AppContext) {
        let previous_offset = self.list_offset;
        let (w, h) = if self.author_zoom {
            (self.area.width, self.area.height)
        } else {
            self.author_size
        };
        let r = self.popup(f, w, h, "Author history", GREEN);
        let header = match r.height {
            19.. if r.width >= 32 => self
                .author
                .as_ref()
                .map_or(4, |a| a.calendar.grid_header(r.width)),
            10.. => 4,
            6.. => 3,
            4.. => 2,
            2.. => 1,
            _ => 0,
        };
        let mut rows = section(r, header);
        let footer = rows.height > 1;
        rows.height -= u16::from(footer);
        self.list_offset = previous_offset;
        let off = self.fit(rows, self.history.len());
        let graph_width = self.draw_author_graph(f, s, ctx, rows, off);
        let Some(a) = &mut self.author else { return };
        let total = a.indices.len();
        let matches = self.history.len();
        let pos = if matches == 0 { 0 } else { self.cursor + 1 };
        let text_width = r.width.saturating_sub(graph_width);
        let wide = text_width >= 68;
        if header >= 2 {
            put(
                f,
                r,
                0,
                &format!("●  {}  <{}>", a.name, clean(&a.email)),
                strong(GREEN),
            );
        }
        if header >= 3 {
            let mut overview = format!(
                "{}  ·  {} 活跃日  ·  {} 合并",
                count(total, "commit"),
                a.calendar.days.len(),
                a.merges
            );
            if wide {
                if let (Some(first), Some(last)) = (
                    a.calendar.days.keys().next(),
                    a.calendar.days.keys().next_back(),
                ) {
                    overview.push_str(&format!("    {first} — {last}"));
                }
            }
            put(f, r, 1, &overview, style(TEXT));
        }
        let mut prompt_width = 0;
        if header > 0 {
            let mode = if a.hide_merges { "非合并" } else { "全部" };
            let prefix = format!("{pos}/{matches}  {mode}  ");
            let prompt = if a.searching {
                let mut q = self.query.as_str();
                let room =
                    (r.width as usize).saturating_sub(console::measure_text_width(&prefix) + 3);
                while !q.is_empty() && console::measure_text_width(q) > room {
                    q = &q[q.chars().next().unwrap().len_utf8()..];
                }
                format!("/ {q}▏")
            } else if wide {
                "/ 搜索标题或 SHA".into()
            } else {
                "/ 搜索".into()
            };
            let text = format!("{prefix}{prompt}");
            prompt_width = Span::raw(&text).width().min(r.width as usize) as u16;
            put(
                f,
                Rect {
                    width: prompt_width,
                    ..r
                },
                header as usize - 1,
                &text,
                strong(MINT),
            );
        }
        a.calendar.draw(f, r, header, self.hover, prompt_width);
        if footer {
            let esc = if a.searching {
                "Esc 清除"
            } else {
                "Esc 关闭"
            };
            let hint = if r.width >= 76 && header >= 4 && !a.searching {
                format!("↑↓ 选择    Enter 定位    F5 详情    H 切换范围    Tab 切换合并    {esc}")
            } else if wide {
                format!("↑↓ 选择    Enter 定位    F5 详情    Tab 切换合并    {esc}")
            } else {
                format!("Enter 定位  Tab 合并  {esc}")
            };
            let zoom = if self.author_zoom { "F4 还原" } else { "F4 放大" };
            let tools = if r.width >= 104 && !a.searching {
                format!("{zoom}   +/- 缩放   0 重置   ◢")
            } else if r.width >= 52 {
                format!("{zoom}   ◢")
            } else {
                "◢".to_string()
            };
            let width = console::measure_text_width(&tools) as u16;
            let y = r.height as usize - 1;
            let available = r.width.saturating_sub(width + 2);
            put(f, Rect { width: available, ..r }, y, &hint, style(DIM));
            if width <= r.width {
                put(f, Rect::new(r.right() - width, r.y, width, r.height), y, &tools, style(MINT));
            }
        }
        if matches == 0 {
            put(f, rows, 0, "没有匹配的提交", style(GOLD));
        }
        // Size both badge columns from this viewport. An off-screen release
        // tag or REFACTOR must not take space away from visible subjects.
        let mut tag_cells = 0usize;
        let mut type_width = 0u16;
        let mut visible = Vec::with_capacity(rows.height as usize);
        for &(idx, _) in self.history.iter().skip(off).take(rows.height as usize) {
            let Some(c) = s.commits.get(idx) else { continue };
            let cells = author_tags(c)
                .map(|name| 5 + crate::text_fit::width(name))
                .sum();
            tag_cells = tag_cells.max(cells);
            let msg = c.commit.commit_message.as_str();
            let kind = if !wide {
                None
            } else if c.commit.parent_commit_hashes.len() > 1 {
                Some(CommitBadge { name: "MERGE", accent: LILAC, title: msg })
            } else {
                badge(msg)
            };
            if let Some(kind) = &kind {
                type_width = type_width.max(kind.width() as u16);
            }
            visible.push((c, kind));
        }
        let mut previous = None;
        for (i, (c, kind)) in visible.into_iter().enumerate() {
            let selected = self.cursor == off + i;
            let mut row = Rect::new(rows.x, rows.y + i as u16, rows.width, 1);
            put(
                f,
                Rect::new(row.x, row.y, 2.min(row.width), 1),
                0,
                if selected { "▸" } else { "" },
                if selected { active() } else { style(GREEN) },
            );
            let indent = (2 + graph_width).min(row.width);
            row.x += indent;
            row.width -= indent;
            let mut column = |width: u16, text: &str, color: Color| {
                let w = width.min(row.width);
                let st = if selected {
                    strong(color).bg(SEL)
                } else {
                    style(color)
                };
                put(f, Rect::new(row.x, row.y, w, 1), 0, text, st);
                row.x += w;
                row.width -= w;
            };
            let time = c.commit.author_date.with_timezone(&chrono::Local);
            let day = time.date_naive();
            if text_width >= 46 {
                let label = if previous == Some(day) && !selected {
                    String::new()
                } else {
                    date(c)
                };
                column(12, &label, MINT);
            }
            previous = Some(day);
            if wide {
                column(7, &time.format("%H:%M").to_string(), DIM);
            }
            if text_width >= 24 {
                column(9, short(c), GOLD);
            }
            // Reserve the same tag slot on every row, including untagged
            // commits. Keep the type and at least 12 cells of title visible.
            let room = row.width.saturating_sub(type_width + 12);
            let tag_width = tag_cells.min(usize::from(room.min(row.width / 3))) as u16;
            if tag_width >= 6 {
                let slot = Rect::new(row.x, row.y, tag_width, 1);
                if selected {
                    f.buffer_mut().set_style(slot, Style::default().bg(SEL));
                }
                let mut spans = Vec::new();
                let mut left = usize::from(tag_width);
                let mut tags = author_tags(c).peekable();
                while let Some(name) = tags.next() {
                    if left < 6 {
                        if left >= 2 {
                            spans.push(Span::styled("… ", style(DIM)));
                        }
                        break;
                    }
                    let label = if tags.peek().is_some() && crate::text_fit::width(name) + 7 > left {
                        format!("{name}…")
                    } else {
                        name.to_owned()
                    };
                    let label = crate::text_fit::ellipsize_end(&label, left - 5);
                    left -= 5 + crate::text_fit::width(&label);
                    let color = self.ws.graph.as_ref()
                        .and_then(|graph| graph.node_color(ctx, &c.commit.commit_hash))
                        .unwrap_or(c.graph_color);
                    spans.push(Span::styled(format!(" {BOOKMARK} {label}"), strong(color)));
                    spans.push(Span::raw("  "));
                }
                f.render_widget(ratatui::text::Line::from(spans), slot);
                row.x += tag_width;
                row.width -= tag_width;
            }
            let mut title = c.commit.commit_message.as_str();
            if type_width > 0 {
                let slot = Rect::new(row.x, row.y, type_width, 1);
                if selected {
                    f.buffer_mut().set_style(slot, Style::default().bg(SEL));
                }
                if let Some(tag) = kind {
                    title = tag.title;
                    let line = ratatui::text::Line::from(Vec::from(tag.spans(selected)));
                    f.render_widget(line, slot);
                }
                row.x += slot.width;
                row.width -= slot.width;
            }
            put(
                f,
                row,
                0,
                &clean(title),
                if selected { active() } else { style(TEXT) },
            );
        }
    }
    fn timeline(&mut self, f: &mut Frame, s: &State) {
        let r = self.popup(f, 94, 28, "Timeline  ·  Enter 展开 / 定位", GREEN);
        let off = self.fit(r, self.history.len());
        for (i, &(idx, n)) in self
            .history
            .iter()
            .skip(off)
            .take(r.height as usize)
            .enumerate()
        {
            let Some(c) = s.commits.get(idx) else {
                continue;
            };
            let group = if i == 0
                || self
                    .history
                    .get(off + i - 1)
                    .and_then(|v| s.commits.get(v.0))
                    .is_none_or(|prev| date(prev) != date(c))
            {
                date(c)
            } else {
                "".into()
            };
            let summary = if n > 1 {
                format!("⋮ {n} commits · ")
            } else {
                "".into()
            };
            put(
                f,
                r,
                i,
                &format!(
                    "{group:10}  {}  {summary}{}",
                    short(c),
                    clean(&c.commit.commit_message)
                ),
                if self.cursor == off + i {
                    active()
                } else if n > 1 {
                    style(GOLD)
                } else {
                    style(TEXT)
                },
            );
        }
    }
}
impl Desk {
    fn insights(&mut self, f: &mut Frame) {
        let r = self.popup(f, 98, 32, "Repository Insights  ·  90 days", GREEN);
        let Some(stats) = self.stats.as_ref() else {
            put(f, r, 1, "Reading local history…", style(MINT));
            return;
        };
        if !stats.error.is_empty() {
            put(f, r, 0, &stats.error, style(RED));
            return;
        }
        put(
            f,
            r,
            0,
            &format!(
                "{}   {}   {}",
                count(stats.commits, "commit"),
                count(stats.authors.len(), "author"),
                count(stats.files.len(), "file")
            ),
            strong(TEXT),
        );
        let cols = r.width.saturating_sub(11).min(90) as usize;
        for (k, name) in ["Commits", "Added", "Deleted"].iter().enumerate() {
            let peak = stats.days.iter().map(|d| d[k]).max().unwrap_or(0);
            put(f, r, k + 1, name, style(DIM));
            if k + 1 >= r.height as usize {
                continue;
            }
            for x in 0..cols {
                let sum = stats.days[x * 90 / cols..(x + 1) * 90 / cols]
                    .iter()
                    .map(|d| d[k])
                    .max()
                    .unwrap_or(0);
                let ch = ["·", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]
                    [((sum as f64 / peak.max(1) as f64).sqrt() * 8.).round() as usize];
                f.buffer_mut()[(r.x + 10 + x as u16, r.y + 1 + k as u16)]
                    .set_symbol(ch)
                    .set_fg(heat(sum, peak));
            }
        }
        let peak = stats.days.iter().map(|d| d[0]).max().unwrap_or(0);
        let first = chrono::Local::now().date_naive() - chrono::Duration::days(89);
        let pad = first.weekday().num_days_from_monday() as usize;
        let week = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
        for (i, day) in stats.days.iter().enumerate() {
            let row = (i + pad) % 7;
            let x = 6 + 2 * ((i + pad) / 7);
            if row + 5 >= r.height as usize || x >= r.width as usize {
                continue;
            }
            if i < 7 {
                put(f, r, row + 5, week[row], style(DIM));
            }
            f.buffer_mut()[(r.x + x as u16, r.y + 5 + row as u16)]
                .set_symbol("▪")
                .set_fg(heat(day[0], peak));
        }
        if r.width > 48 {
            let side = Rect::new(r.x + 36, r.y, r.width - 36, r.height);
            put(f, side, 5, "Tracked files · by language", strong(MINT));
            let total = stats.languages.iter().map(|v| v.1).sum::<u64>().max(1);
            for (i, (lang, n)) in stats.languages.iter().take(6).enumerate() {
                put(
                    f,
                    side,
                    i + 6,
                    &format!(
                        "{:>3}% {}  {}",
                        100 * n / total,
                        "━".repeat((n * 16 / total).max(1) as usize),
                        lang
                    ),
                    style(stable(lang)),
                );
            }
        }
        // Short terminals keep the trend rows and the switchable ranking.
        let heading = if r.height < 16 { 4 } else { 13 };
        if r.height <= heading + 1 {
            return;
        }
        self.items = section(r, heading + 1);
        f.render_widget(
            Block::default().style(style(TEXT).bg(PANEL)),
            section(r, heading),
        );
        let tab = self.insight_tab;
        let titles = [
            "Files · 修改频率",
            "Authors · 提交数",
            "Branches · 最近提交",
        ];
        put(
            f,
            r,
            heading as usize,
            &format!("← →  {}    {}/3", titles[tab], tab + 1),
            strong(GREEN),
        );
        let data = if tab == 0 {
            &stats.files
        } else {
            &stats.authors
        };
        let len = if tab == 2 {
            self.refs.rows.len()
        } else {
            data.len()
        };
        self.cursor = self.cursor.min(len.saturating_sub(1));
        self.list_offset = self
            .cursor
            .saturating_sub(self.items.height as usize / 2)
            .min(len.saturating_sub(self.items.height as usize));
        for (j, idx) in (self.list_offset..len)
            .take(self.items.height as usize)
            .enumerate()
        {
            let (line, c) = if tab == 2 {
                let (name, _, date) = &self.refs.rows[idx];
                (format!("{date}   {name}"), stable(name))
            } else {
                let (name, n) = &data[idx];
                let peak = data[0].1.max(1);
                (
                    format!(
                        "{n:5}  {:16} {name}",
                        "▰".repeat((n * 16 / peak).max(1) as usize)
                    ),
                    heat(*n, peak),
                )
            };
            put(
                f,
                self.items,
                j,
                &line,
                if idx == self.cursor {
                    active()
                } else {
                    style(c)
                },
            );
        }
    }
}

impl Desk {
    fn explorer(&mut self, f: &mut Frame, s: &State, ctx: &crate::app::AppContext) {
        let Some(e) = self.ws.explorer.as_ref() else {
            return;
        };
        let mode = e.mode;
        let (title, hint) = match mode {
            Smart => (
                "Smart Search",
                if e.editing {
                    "Enter 搜索   Ctrl+S 保存   Ctrl+R 调用   Ctrl+U 清空"
                } else {
                    "/ 修改   Enter 定位   F5 详情   d Diff"
                },
            ),
            Focus => (
                "Branch Focus",
                "Tab 切换路径   Enter 定位   F5 详情   d Diff",
            ),
            FileTree => (
                "File Tree",
                "Enter 打开   ← 上级   H 历史   B 溯源   / 筛选",
            ),
            Branches => (
                "Branch Manager",
                "Enter 定位   Space 置顶   s 切换   c 比较   m 合并   n 新建   R 重命名   d 删除",
            ),
            Reflog => (
                "Reflog · HEAD",
                "Enter 定位   c 比较 HEAD   n 从所选记录创建分支",
            ),
            Stashes => (
                "Stash Manager",
                "Enter 预览   s 新建   a 应用   p 弹出   d 删除",
            ),
            Trees => ("Worktree Manager", "Enter 切换   a 新建   d 移除干净工作树"),
            _ => return,
        };
        let editing = e.editing;
        let projected = matches!(mode, Smart | Focus);
        let manager = matches!(mode, Branches | Trees | Reflog | Stashes);
        let count = if projected {
            self.history.len()
        } else {
            e.visible.len()
        };
        let subtitle = if mode == Focus {
            if e.first_parent {
                "第一父链 · First parent"
            } else {
                "全部祖先 · All ancestors"
            }
        } else if mode == Smart {
            "author:  type:  since:7d  path:  branch:  is:merge / unpushed / tag / pushed"
        } else {
            if e.folder.is_empty() {
                "变更文件  /"
            } else {
                &e.folder
            }
        };
        let subtitle = clean(subtitle);
        let pending = e.pending.is_some();
        let error = e.error.clone();
        let prev = self.list_offset;
        let r = self.popup(f, 108, 30, title, GREEN);
        let header = if r.height >= 6 { 2 } else { 1 };
        let mut rows = section(r, header);
        if rows.height > 1 {
            rows.height -= 1;
            let hint = if editing && manager {
                "输入筛选词   Enter 选择   Esc 清空"
            } else {
                hint
            };
            put(
                f,
                r,
                r.height as usize - 1,
                if error.is_empty() { hint } else { &error },
                style(if error.is_empty() { DIM } else { GOLD }),
            );
        }
        if header == 2 {
            if manager {
                let mut tabs = Vec::new();
                for (tab, name) in [
                    (Branches, "Branches"),
                    (Reflog, "Reflog"),
                    (Stashes, "Stashes"),
                    (Trees, "Worktrees"),
                ] {
                    tabs.push(Span::styled(
                        format!(" {name} "),
                        if mode == tab { active() } else { style(DIM) },
                    ));
                }
                tabs.push(Span::styled("   Tab 切换    / 筛选    r 刷新", style(DIM)));
                f.render_widget(
                    Paragraph::new(ratatui::text::Line::from(tabs)),
                    Rect::new(r.x, r.y, r.width, 1),
                );
            } else {
                put(f, r, 0, &subtitle, style(DIM));
            }
        }
        self.list_offset = prev;
        let off = self.fit(rows, count);
        let mut q = self.query.as_str();
        let label = format!(
            "{}/{}  {}",
            if count == 0 { 0 } else { self.cursor + 1 },
            count,
            if editing { "/ " } else { "" }
        );
        let room = (r.width as usize).saturating_sub(console::measure_text_width(&label) + 1);
        while !q.is_empty() && console::measure_text_width(q) > room {
            q = &q[q.chars().next().unwrap().len_utf8()..];
        }
        put(
            f,
            r,
            header as usize - 1,
            &format!("{label}{q}{}", if editing { "▏" } else { "" }),
            strong(MINT),
        );
        if count == 0 {
            put(
                f,
                rows,
                0,
                if pending {
                    "Loading…"
                } else if editing && mode == Smart {
                    "输入关键词或组合条件，例如 author:Kael type:fix since:30d"
                } else {
                    "没有匹配项"
                },
                style(DIM),
            );
            return;
        }
        if projected {
            let graph = self.draw_author_graph(f, s, ctx, rows, off);
            for (i, &(idx, _)) in self
                .history
                .iter()
                .skip(off)
                .take(rows.height as usize)
                .enumerate()
            {
                let Some(c) = s.commits.get(idx) else {
                    continue;
                };
                let selected = off + i == self.cursor;
                let st = if selected { active() } else { style(TEXT) };
                put(
                    f,
                    Rect::new(rows.x, rows.y, rows.width.min(2), rows.height),
                    i,
                    if selected { "▸" } else { "" },
                    st,
                );
                let pad = (2 + graph).min(rows.width);
                let text = Rect::new(rows.x + pad, rows.y, rows.width - pad, rows.height);
                let meta = if text.width > 52 {
                    let name = crate::text_fit::ellipsize_end(&clean(&c.commit.author_name), 14);
                    let pad = 14usize.saturating_sub(console::measure_text_width(&name));
                    format!("{:10}  {name}{:pad$}  ", date(c), "")
                } else {
                    String::new()
                };
                put(
                    f,
                    text,
                    i,
                    &format!("{}  {meta}{}", short(c), clean(&c.commit.commit_message)),
                    st,
                );
                if !selected {
                    f.buffer_mut().set_style(
                        Rect::new(text.x, text.y + i as u16, 7.min(text.width), 1),
                        style(GOLD),
                    );
                }
            }
        } else {
            let e = self.ws.explorer.as_ref().unwrap();
            for i in 0..rows.height as usize {
                let Some(item) = e.selected(off + i) else {
                    break;
                };
                let selected = off + i == self.cursor;
                let note = clean(&item.note);
                let w = if rows.width < 40 {
                    0
                } else {
                    (console::measure_text_width(&note) as u16 + 1).min(rows.width / 2)
                };
                put(
                    f,
                    Rect::new(rows.x, rows.y, rows.width - w, rows.height),
                    i,
                    &format!(
                        "{} {}",
                        if selected { "▸" } else { " " },
                        if mode == Branches && self.ws.stars.contains(&item.name) {
                            format!("★ {}", clean(&item.label))
                        } else {
                            clean(&item.label)
                        }
                    ),
                    if selected {
                        active()
                    } else {
                        style(item.color.unwrap_or(TEXT))
                    },
                );
                put(
                    f,
                    Rect::new(rows.right() - w, rows.y, w, rows.height),
                    i,
                    &format!(" {note}"),
                    if selected {
                        strong(MINT).bg(SEL)
                    } else {
                        style(DIM)
                    },
                );
            }
        }
    }
}
impl Desk {
    fn source(&mut self, f: &mut Frame) {
        let Some(source) = self.ws.source.as_mut() else {
            return;
        };
        if let Some(result) = source.pending.as_ref().and_then(|rx| rx.try_recv().ok()) {
            source.lines = result.unwrap_or_else(|err| vec![err]);
            source.pending = None;
        }
        let title = source.title.clone();
        let n = source.lines.len();
        let prev = self.list_offset;
        let area = self.popup(f, 118, 35, &title, BLUE);
        self.list_offset = prev;
        let off = self.fit(area, n);
        let source = self.ws.source.as_ref().unwrap();
        if n == 0 {
            put(
                f,
                area,
                0,
                if source.pending.is_some() {
                    "Loading…"
                } else {
                    "Empty file"
                },
                style(DIM),
            );
        }
        for (i, line) in source
            .lines
            .iter()
            .skip(off)
            .take(area.height as usize)
            .enumerate()
        {
            put(
                f,
                area,
                i,
                &format!("{:>5}  │  {}", off + i + 1, line),
                if off + i == self.cursor {
                    active()
                } else {
                    style(TEXT)
                },
            );
        }
    }
}

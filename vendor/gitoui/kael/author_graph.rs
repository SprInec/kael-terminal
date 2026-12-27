use super::*;
use crate::{
    app::AppContext,
    git::{CommitHash, CommitSummary, Head, Repository},
    graph::{self, CellWidthType, GraphImageManager, GraphImageWidthMode, GraphStyle, RowAccent},
    protocol::{cell_pixels, ImageProtocol},
};
use std::io::Write;

const WINDOW: usize = 512;
// Leave a blank cell before the date even when a lane indicator is visible.
const GRAPH_GAP: u16 = 2;
type Ancestors = [u64; WINDOW.div_ceil(64)];

// Only keep the closest visible commits on each independent path. A merge
// through hidden authors can otherwise send a new line to every old merge
// base even though those commits are already reachable along the main line.
fn reduce(parents: &mut Vec<usize>, ancestry: &[Ancestors]) -> Ancestors {
    let mut older = [0; WINDOW.div_ceil(64)];
    for &parent in parents.iter() {
        for (word, bits) in older.iter_mut().zip(ancestry[parent]) {
            *word |= bits;
        }
    }
    parents.retain(|&p| older[p / 64] & (1 << (p % 64)) == 0);
    for &p in parents.iter() {
        older[p / 64] |= 1 << (p % 64);
    }
    older
}

// Resolve hidden commits to their nearest visible ancestors, preserving Git's
// first-parent order. Never join unrelated roots or extend a missing parent.
fn project(commits: &[CommitInfo], rows: &[(usize, usize)]) -> graph::Graph {
    let mut refs = crate::git::RefMap::default();
    let mut frontier: HashMap<&CommitHash, Vec<usize>> = HashMap::new();
    let mut ancestry = Vec::with_capacity(rows.len());
    let mut visible = rows.iter().rev().peekable();
    let mut summaries: Vec<CommitSummary> = Vec::with_capacity(rows.len());
    let start = rows.first().map_or(0, |r| r.0);
    let end = rows.last().map_or(0, |r| r.0 + 1);
    for idx in (start..end).rev() {
        let info = &commits[idx];
        let c = &info.commit;
        let hash = &c.commit_hash;
        let mut parents = Vec::new();
        for parent in &c.parent_commit_hashes {
            if let Some(ancestors) = frontier.get(parent) {
                for &h in ancestors {
                    if !parents.contains(&h) {
                        parents.push(h);
                    }
                }
            }
        }
        if visible.next_if(|row| row.0 == idx).is_some() {
            if !info.refs.is_empty() {
                refs.insert(hash.clone(), info.refs.clone());
            }
            ancestry.push(reduce(&mut parents, &ancestry));
            frontier.insert(hash, vec![summaries.len()]);
            summaries.push(CommitSummary {
                commit_hash: hash.clone(),
                parent_commit_hashes: parents
                    .into_iter()
                    .map(|p| summaries[p].commit_hash.clone())
                    .collect(),
                commit_type: c.commit_type.clone(),
                ..Default::default()
            });
        } else if !parents.is_empty() {
            if parents.len() > 1 {
                reduce(&mut parents, &ancestry);
            }
            frontier.insert(hash, parents);
        }
    }
    summaries.reverse();
    let mut repo = Repository::new(
        PathBuf::new(),
        Default::default(),
        Default::default(),
        Default::default(),
        refs,
        Head::None,
        vec![],
        None,
    );
    repo.append_commits(summaries);
    graph::calc_graph(&repo)
}

#[derive(Debug)]
pub(super) struct AuthorGraph {
    range: std::ops::Range<usize>,
    indices: Vec<(usize, usize)>,
    placement: Option<(Rect, usize, usize, usize)>,
    pixels: (u32, u32),
    images: GraphImageManager,
}

impl AuthorGraph {
    // Author filtering can change both the lane and the topology colour.
    pub(super) fn node_color(&self, ctx: &AppContext, hash: &CommitHash) -> Option<Color> {
        let graph = self.images.graph();
        let &(x, _) = graph.commit_pos_map.get(hash)?;
        let smooth = ctx.image_protocol == ImageProtocol::Sixel
            && !ctx.core_config.graph_renderer().is_ascii()
            && self.images.graph_style() == GraphStyle::Smooth;
        let lane = if smooth {
            graph.commit_color_map.get(hash).copied().unwrap_or(x)
        } else {
            x
        };
        Some(ctx.graph_color_set.get(lane).to_ratatui_color())
    }
}

impl Desk {
    pub(super) fn draw_author_graph(
        &mut self,
        f: &mut Frame,
        s: &State,
        ctx: &AppContext,
        rows: Rect,
        off: usize,
    ) -> u16 {
        let author = &mut self.ws;
        let end = (off + rows.height as usize).min(self.history.len());
        if !ctx.ui_config.list.graph_enabled || rows.width < 30 || off >= end {
            author.graph = None;
            return 0;
        }
        let sixel = ctx.image_protocol == ImageProtocol::Sixel
            && !ctx.core_config.graph_renderer().is_ascii();
        let pixels = cell_pixels();
        // Keep layout stable across pages, but bound the cost of legacy edge
        // expansion and cached raster rows on very large histories.
        if author.graph.as_ref().is_none_or(|g| {
            off < g.range.start
                || end > g.range.end
                || pixels != g.pixels
                || self.history.get(g.range.clone()) != Some(g.indices.as_slice())
                || (g.indices.len() < WINDOW && g.indices.len() != self.history.len())
        }) {
            let start = off
                .saturating_sub(WINDOW / 2)
                .min(self.history.len().saturating_sub(WINDOW));
            let range = start..(start + WINDOW).min(self.history.len());
            let graph = project(&s.commits, &self.history[range.clone()]);
            let mut images = GraphImageManager::new(
                graph,
                &ctx.graph_color_set,
                s.graph_cell_width_type(),
                ctx.core_config.option.graph_style.into(),
                GraphImageWidthMode::Compact,
                ctx.image_protocol,
            );
            images.set_head_commit_hash(s.head_commit_hash.as_ref());
            author.graph = Some(AuthorGraph {
                indices: self.history[range.clone()].to_vec(),
                range,
                pixels,
                images,
                placement: None,
            });
        }
        let cache = author.graph.as_mut().unwrap();
        let images = &mut cache.images;
        let graph = images.graph();
        let style = images.graph_style();
        let selected = &s.commits[self.history[self.cursor].0].commit.commit_hash;
        let x = graph.commit_pos_map[selected].0;
        let focus = if sixel && style == GraphStyle::Smooth {
            graph.commit_color_map.get(selected).copied()
        } else {
            Some(x)
        };
        let lane = match images.cell_width_type() {
            CellWidthType::Double => 2,
            CellWidthType::Single => 1,
        } + usize::from(!sixel);
        let visible_lanes = self.history[off..end]
            .iter()
            .filter_map(|&(idx, _)| images.row_lane_count(&s.commits[idx].commit.commit_hash))
            .max()
            .unwrap_or(1);
        // Reserve most of the popup for the subject. Keep lanes whole even
        // when a genuine octopus merge requires following the selection.
        let budget = (rows.width as usize / 6).min(12);
        let lanes = visible_lanes.min((budget / lane).max(1));
        let width = lanes * lane;
        let scroll = x.saturating_sub(lanes / 2).min(visible_lanes - lanes) * lane;
        let placement = (rows, off, width, scroll);
        let moved = cache.placement.replace(placement) != Some(placement);
        let colors: Vec<_> = ctx
            .graph_color_set
            .colors
            .iter()
            .cycle()
            .take(graph.max_pos_x + 1)
            .enumerate()
            .map(|(i, c)| {
                if i == x {
                    return c.to_ratatui_color();
                }
                let [r, g, b, a] = graph::dim_branch(c.to_image_color()).0;
                let a = u16::from(a);
                let mix = |v: u8| ((u16::from(v) * a + 23 * (255 - a) + 127) / 255) as u8;
                Color::Rgb(mix(r), mix(g), mix(b))
            })
            .collect();
        for (i, &(idx, _)) in self.history[off..end].iter().enumerate() {
            let c = &s.commits[idx].commit;
            let hash = &c.commit_hash;
            let area = Rect::new(rows.x + 2, rows.y + i as u16, width as u16, 1);
            let accent = RowAccent {
                selected: off + i == self.cursor,
                lane: focus,
                diamond: c.parent_commit_hashes.len() > 1,
                unpushed: self.refs.unpushed(hash.as_str()),
            };
            // A distinct foreground on blank cells makes Ratatui erase old
            // pixels when filtering, moving or dismissing the popup.
            let ink = Style::default().fg(Color::Indexed(237));
            f.buffer_mut().set_style(
                Rect::new(area.x, area.y, area.width + GRAPH_GAP, 1),
                if accent.selected { ink.bg(SEL) } else { ink },
            );
            let node = images.graph().commit_pos_map[hash].0 * lane;
            let clipped = node < scroll || node >= scroll + width;
            if clipped {
                f.buffer_mut()[(area.right(), area.y)]
                    .set_symbol(if node < scroll { "‹" } else { "›" })
                    .set_fg(DIM);
            }
            if sixel {
                if !images.set_accent(hash, accent)
                    && !moved
                    && images.prepared_image(hash).is_some()
                {
                    continue;
                }
                images.ensure_uploaded(hash);
                if let Some(image) = images.prepared_image(hash) {
                    let n = image.cell_width().saturating_sub(scroll).min(width);
                    let cropped;
                    let symbol = if n == 0 {
                        ""
                    } else if n == image.cell_width() {
                        image.cells()[0].symbol()
                    } else {
                        let px = images.pixel_width_per_cell();
                        cropped = images.graph_row_bytes(hash).and_then(|bytes| {
                            crate::protocol::sixel_graph_slice(
                                bytes,
                                scroll as u32 * px,
                                n as u32 * px,
                                n,
                            )
                        });
                        cropped.as_deref().unwrap_or("")
                    };
                    // ECH uses the terminal's current background. Match the
                    // selected text instead of punching a black gap in the row.
                    if let (true, Color::Rgb(r, g, b)) = (accent.selected, SEL) {
                        write!(self.author_sixels, "\x1b[48;2;{r};{g};{b}m").unwrap();
                    }
                    // A former lane and the new gap are both blank in
                    // Ratatui's text buffer. Explicitly erase their pixels
                    // when the graph contracts, stopping before the date.
                    // Keep the off-screen indicator drawn by Ratatui.
                    let erase = if clipped {
                        write!(
                            self.author_sixels,
                            "\x1b[{};{}H\x1b[{}X",
                            area.y + 1,
                            area.right() + 2,
                            GRAPH_GAP - 1,
                        )
                        .unwrap();
                        area.width
                    } else {
                        area.width + GRAPH_GAP
                    };
                    write!(
                        self.author_sixels,
                        "\x1b[{};{}H\x1b[{}X{}",
                        area.y + 1,
                        area.x + 1,
                        erase,
                        symbol
                    )
                    .unwrap();
                    if accent.selected {
                        self.author_sixels.extend_from_slice(b"\x1b[49m");
                    }
                    continue;
                }
            }
            let cells = graph::ascii::render_ascii_row(
                images.graph(),
                hash,
                &c.commit_type,
                s.head_commit_hash.as_ref() == Some(hash),
                style,
                &colors,
                DIM,
                None,
                lane,
            );
            for (dx, cell) in cells.iter().skip(scroll).take(width).enumerate() {
                let ch = match cell.ch {
                    '●' | '○' | '◉' if accent.unpushed => {
                        if accent.diamond {
                            '◇'
                        } else {
                            '○'
                        }
                    }
                    '●' | '○' | '◉' if accent.selected => '◎',
                    '●' | '○' if accent.diamond => '◆',
                    ch => ch,
                };
                f.buffer_mut()[(area.x + dx as u16, area.y)]
                    .set_char(ch)
                    .set_fg(cell.color);
            }
        }
        width as u16 + GRAPH_GAP
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn commit(hash: &str, parents: &[&str]) -> CommitInfo {
        CommitInfo::new(
            std::sync::Arc::new(CommitSummary {
                commit_hash: hash.into(),
                parent_commit_hashes: parents.iter().copied().map(CommitHash::from).collect(),
                ..Default::default()
            }),
            vec![],
            TEXT,
        )
    }

    #[test]
    fn repeated_merges_do_not_fan_out_to_old_bases() {
        let mut commits = vec![commit("tip", &["sync", "recent"])];
        commits.push(commit("sync", &["old", "recent", "base"]));
        commits.push(commit("recent", &["old", "base"]));
        commits.push(commit("old", &["base"]));
        commits.push(commit("base", &[]));
        let g = project(&commits, &[(0, 1), (2, 1), (3, 1), (4, 1)]);
        assert_eq!(g.max_pos_x, 0);
        for pair in g.commits.windows(2) {
            assert_eq!(pair[0].parent_commit_hashes, [pair[1].commit_hash.clone()]);
        }
    }

    #[test]
    fn long_history_removes_only_redundant_paths() {
        let mut commits = vec![commit("merge", &["base", "line0", "topic"])];
        for i in 0..WINDOW - 3 {
            let next = if i == WINDOW - 4 {
                "base".into()
            } else {
                format!("line{}", i + 1)
            };
            commits.push(commit(&format!("line{i}"), &[&next, "base"]));
        }
        commits.push(commit("topic", &["base"]));
        commits.push(commit("base", &[]));
        let rows: Vec<_> = (0..commits.len()).map(|i| (i, 1)).collect();
        let g = project(&commits, &rows);
        assert_eq!(
            g.commits[0].parent_commit_hashes,
            ["line0", "topic"].map(CommitHash::from)
        );
        assert_eq!(g.max_pos_x, 1);
    }

    #[test]
    fn hidden_merge_preserves_both_paths_but_does_not_join_other_roots() {
        let commits = [
            commit("tip", &["hidden"]),
            commit("hidden", &["left", "right"]),
            commit("left", &["base"]),
            commit("other", &["missing"]),
            commit("right", &["base"]),
            commit("base", &[]),
        ];
        let g = project(&commits, &[(0, 1), (2, 1), (3, 1), (4, 1), (5, 1)]);
        assert_eq!(
            g.commits[0].parent_commit_hashes,
            ["left", "right"].map(CommitHash::from)
        );
        assert!(g.commits[2].parent_commit_hashes.is_empty());
        assert!(g.max_pos_x > 0);
        let collapsed = project(&commits, &[(0, 1), (5, 1)]);
        assert_eq!(
            collapsed.commits[0].parent_commit_hashes,
            [CommitHash::from("base")]
        );
        assert_eq!(collapsed.max_pos_x, 0);
        assert!(project(&commits, &[(0, 1)]).commits[0]
            .parent_commit_hashes
            .is_empty());
    }
}

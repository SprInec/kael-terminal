use super::*;
use std::collections::HashSet;

#[derive(Debug, Default)]
pub(super) struct Workspace {
    pub rail: Rect,
    pub source: Option<Source>,
    pub marks: Vec<(usize, Landmark)>,
    key: (usize, u16, Option<String>, String),
    pub graph: Option<author_graph::AuthorGraph>,
    pub saved: Vec<String>,
    pub stars: HashSet<String>,
    pub stash_target: Option<(String, String)>,
    pub saved_index: usize,
    pub explorer: Option<super::explore::Explorer>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Landmark {
    Plain,
    Merge,
    Tag,
    Head,
    Match,
}

fn rail_position(row: usize, height: usize, count: usize) -> usize {
    // Keep drag targets inside the same buckets as the painted thumb.
    // Give the two end cells exact access to the first and last commits.
    if row == 0 {
        return 0;
    }
    if row + 1 >= height {
        return count.saturating_sub(1);
    }
    let start = (row * count).div_ceil(height);
    let end = ((row + 1) * count).div_ceil(height);
    start + (end - start) / 2
}

impl Desk {
    pub(crate) fn branch_status(&self) -> Option<(String, Color)> {
        let b = &self.refs.current;
        if self.classic || b.is_empty() {
            return None;
        }
        Some((format!(" {b}{}", self.refs.tracking), stable(b)))
    }

    pub(super) fn index_rail(&mut self, s: &State) {
        let r = self.ws.rail;
        let n = s.commits.len();
        if r.is_empty() || n == 0 {
            return;
        }
        let h = r.height as usize;
        let key = (n, r.height, s.kael_search_key(), sha(&s.commits[0]));
        if self.ws.key == key && !self.ws.marks.is_empty() {
            return;
        }
        self.ws.key = key;
        self.ws.marks.clear();
        for y in 0..h {
            let start = (y * n).div_ceil(h);
            let end = ((y + 1) * n).div_ceil(h).min(n);
            let mut best = (rail_position(y, h, n), Landmark::Plain);
            for idx in start..end {
                let c = &s.commits[idx];
                let mark = if s.kael_match(idx) {
                    Landmark::Match
                } else if s.head_commit_hash.as_ref() == Some(&c.commit.commit_hash) {
                    Landmark::Head
                } else if c
                    .refs
                    .iter()
                    .any(|v| matches!(v, crate::git::Ref::Tag { .. }))
                {
                    Landmark::Tag
                } else if c.commit.parent_commit_hashes.len() > 1 {
                    Landmark::Merge
                } else {
                    continue;
                };
                if mark > best.1 {
                    best = (idx, mark);
                }
                if mark == Landmark::Match {
                    break;
                }
            }
            self.ws.marks.push(best);
        }
    }

    fn rail_hover(&self) -> Option<usize> {
        let r = self.ws.rail;
        self.hover
            .filter(|&(x, y)| hit(r, x, y))
            .map(|(_, y)| (y - r.y) as usize)
    }

    pub(super) fn seek_rail(&mut self, s: &mut State, y: u16, dragging: bool) {
        let r = self.ws.rail;
        if r.is_empty() || s.commits.is_empty() {
            return;
        }
        let y = y.clamp(r.y, r.bottom() - 1);
        self.hover = Some((r.x + 1, y));
        let row = (y - r.y) as usize;
        let target = if dragging {
            rail_position(row, r.height as usize, s.commits.len())
        } else if let Some(&(idx, _)) = self.ws.marks.get(row) {
            idx
        } else {
            return;
        };
        Self::jump(s, target);
    }

    pub(crate) fn rail_hint(&self, s: &State) -> Option<(String, Color)> {
        let row = self.rail_hover()?;
        let &(idx, mark) = self.ws.marks.get(row)?;
        let (idx, label, color) = if matches!(self.drag, Some(Drag::Rail)) {
            (s.selected_abs, "↕", GREEN)
        } else {
            let (label, color) = match mark {
                Landmark::Match => ("Match", GOLD),
                Landmark::Head => ("HEAD", GREEN),
                Landmark::Tag => ("Tag", BLUE),
                Landmark::Merge => ("Merge", LILAC),
                Landmark::Plain => ("↕", MINT),
            };
            (idx, label, color)
        };
        let c = s.commits.get(idx)?;
        Some((format!("{label}  #{}  {}", idx + 1, short(c)), color))
    }

    pub(super) fn rail(&self, f: &mut Frame, s: &State) {
        let r = self.ws.rail;
        let n = s.commits.len();
        if r.is_empty() || n == 0 {
            return;
        }
        let h = r.height as usize;
        let hover = self.rail_hover();
        let selected = s.selected_abs * h / n;
        let visible = s.offset * h / n..((s.offset + s.height) * h).div_ceil(n);
        for (i, &(_, mark)) in self.ws.marks.iter().take(h).enumerate() {
            let (glyph, color) = if hover == Some(i) && !matches!(self.drag, Some(Drag::Rail)) {
                ("◆", MINT)
            } else if selected == i {
                ("┃", GREEN)
            } else if mark == Landmark::Match {
                ("▪", GOLD)
            } else if hover.is_some() {
                match mark {
                    Landmark::Head => ("◆", GREEN),
                    Landmark::Tag => ("▪", BLUE),
                    Landmark::Merge => ("│", LILAC),
                    _ if visible.contains(&i) => ("┃", DIM),
                    _ => ("│", EDGE),
                }
            } else if visible.contains(&i) {
                ("┃", EDGE)
            } else {
                ("│", Color::Rgb(48, 55, 43))
            };
            f.buffer_mut()[(r.x + 1, r.y + i as u16)]
                .set_symbol(glyph)
                .set_fg(color);
        }
    }
}

#[derive(Default)]
pub(super) struct Filter {
    words: Vec<String>,
    authors: Vec<String>,
    kinds: Vec<String>,
    flags: Vec<String>,
    branch: Option<String>,
    path: Option<String>,
    since: Option<i64>,
}
impl Filter {
    pub fn parse(input: &str) -> Result<Self, String> {
        let mut out = Self::default();
        let mut tokens = vec![];
        let mut word = String::new();
        let mut quoted = false;
        for ch in input.chars().chain([' ']) {
            if ch == '"' {
                quoted = !quoted;
            } else if ch.is_whitespace() && !quoted {
                if !word.is_empty() {
                    tokens.push(std::mem::take(&mut word));
                }
            } else {
                word.push(ch);
            }
        }
        if quoted {
            return Err("请补全双引号".into());
        }
        for token in tokens {
            let Some((key, val)) = token.split_once(':') else {
                out.words.push(token.to_lowercase());
                continue;
            };
            if val.is_empty() {
                return Err(format!("{key} 缺少参数"));
            }
            match key {
                "author" => out.authors.push(val.to_lowercase()),
                "type" => out.kinds.push(val.to_lowercase()),
                "is" if matches!(val, "merge" | "unpushed" | "tag" | "pushed") => {
                    out.flags.push(val.into())
                }
                "is" => return Err("is 支持 merge / tag / pushed / unpushed".into()),
                "path" => out.path = Some(val.into()),
                "branch" => out.branch = Some(val.into()),
                "since" => {
                    let t = if let Some(days) = val.strip_suffix('d') {
                        let days = days.parse::<u32>().map_err(|_| "请输入 7d 或 YYYY-MM-DD")?;
                        chrono::Local::now().timestamp() - i64::from(days) * 86400
                    } else {
                        chrono::NaiveDate::parse_from_str(val, "%Y-%m-%d")
                            .ok()
                            .and_then(|d| d.and_hms_opt(0, 0, 0))
                            .and_then(|t| t.and_local_timezone(chrono::Local).earliest())
                            .ok_or("请输入 7d 或 YYYY-MM-DD")?
                            .timestamp()
                    };
                    out.since = Some(t)
                }
                _ => out.words.push(token.to_lowercase()),
            }
        }
        Ok(out)
    }
    pub fn hashes(&self, root: &Path) -> Result<Option<HashSet<String>>, String> {
        if self.branch.is_none() && self.path.is_none() {
            return Ok(None);
        }
        let mut args = vec!["--literal-pathspecs", "rev-list"];
        let rev;
        if let Some(name) = &self.branch {
            rev = ["refs/heads/", "refs/remotes/"]
                .iter()
                .map(|prefix| format!("{prefix}{name}"))
                .find(|r| data::git(root, &["show-ref", "--verify", "--quiet", r]).is_ok())
                .ok_or_else(|| format!("找不到分支 {name}"))?;
            args.push(&rev)
        } else {
            args.extend(["--all", "HEAD"])
        }
        args.push("--");
        if let Some(p) = &self.path {
            args.push(p)
        }
        Ok(Some(
            String::from_utf8_lossy(&data::git(root, &args)?)
                .lines()
                .map(String::from)
                .collect(),
        ))
    }
    pub fn matches(&self, c: &CommitInfo, refs: &data::Refs) -> bool {
        let v = &c.commit;
        if c.is_uncommitted || self.since.is_some_and(|t| v.author_date.timestamp() < t) {
            return false;
        }
        let hash = v.commit_hash.as_str();
        let merge = v.parent_commit_hashes.len() > 1;
        if !self.flags.iter().all(|k| match k.as_str() {
            "merge" => merge,
            "tag" => c
                .refs
                .iter()
                .any(|r| matches!(r, crate::git::Ref::Tag { .. })),
            "unpushed" => refs.unpushed(hash),
            _ => refs.shared.contains(hash),
        }) {
            return false;
        }
        if !self.authors.is_empty() {
            let author = format!("{} {}", v.author_name, v.author_email).to_lowercase();
            if !self.authors.iter().all(|a| author.contains(a)) {
                return false;
            }
        }
        if !self.kinds.is_empty() {
            let kind = if merge {
                "merge"
            } else {
                v.commit_message.split([':', '(', '!']).next().unwrap_or("")
            };
            if !self.kinds.iter().any(|k| k.eq_ignore_ascii_case(kind)) {
                return false;
            }
        }
        if self.words.is_empty() {
            return true;
        }
        let title = v.commit_message.to_lowercase();
        self.words
            .iter()
            .all(|q| title.contains(q) || hash.contains(q))
    }
}
impl Desk {
    pub(crate) fn fetch_age(&self) -> Option<String> {
        let age = self.refs.fetched?.elapsed().ok()?.as_secs() / 60;
        Some(if age >= 1440 {
            format!("fetch {}d", age / 1440)
        } else if age >= 60 {
            format!("fetch {}h", age / 60)
        } else {
            format!("fetch {age}m")
        })
    }
}

#[derive(Debug)]
pub(super) struct Source {
    pub title: String,
    pub lines: Vec<String>,
    pub pending: Option<Receiver<Result<Vec<String>, String>>>,
}

impl Desk {
    pub(super) fn snapshot(&mut self, hash: &str, path: &str) {
        let spec = format!("{hash}:{path}");
        let root = self.root.clone();
        self.show(Panel::Snapshot);
        self.ws.source = Some(Source {
            title: format!("Source  ·  {}  {}", &hash[..7], clean(path)),
            lines: vec![],
            pending: Some(spawn(move || {
                let size = data::git(&root, &["cat-file", "-s", &spec])?;
                if String::from_utf8_lossy(&size)
                    .trim()
                    .parse::<usize>()
                    .unwrap_or(usize::MAX)
                    > 2 * 1024 * 1024
                {
                    return Err("文件超过 2 MiB，已跳过预览".into());
                }
                let bytes = data::git(&root, &["cat-file", "blob", &spec])?;
                if bytes.contains(&0) {
                    return Err("二进制文件无法预览".into());
                }
                Ok(String::from_utf8_lossy(&bytes)
                    .lines()
                    .map(|line| clean(&line.replace('\t', "    ")))
                    .collect())
            })),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rail_drag_round_trips_at_each_row() {
        for (height, count) in [(5, 7), (28, 43), (27, 8691)] {
            assert_eq!(rail_position(0, height, count), 0);
            assert_eq!(rail_position(height - 1, height, count), count - 1);
            for y in 0..height {
                assert_eq!(rail_position(y, height, count) * height / count, y);
            }
        }
    }

    #[test]
    fn search_quotes_and_invalid_filters() {
        let q = Filter::parse(r#"author:"Ada Chen" path:"src/a b" branch:feature/a type:fix is:tag since:2025-12-01 "中文 标题""#).unwrap();
        assert_eq!(q.authors, ["ada chen"]);
        assert_eq!(q.words, ["中文 标题"]);
        assert_eq!(q.path.as_deref(), Some("src/a b"));
        assert_eq!(q.branch.as_deref(), Some("feature/a"));
        assert_eq!(q.flags, ["tag"]);
        assert_eq!(q.kinds, ["fix"]);
        for invalid in ["is:other", "since:tomorrow", "path:", "author:\"open"] {
            assert!(Filter::parse(invalid).is_err());
        }
    }

    #[test]
    fn search_combines_scoped_types_author_and_text() {
        let info = CommitInfo::new(
            std::sync::Arc::new(crate::git::CommitSummary {
                commit_hash: "123456789".into(),
                author_name: "Ada Chen".into(),
                author_email: "ada@example.org".into(),
                commit_message: "fix(ui): 修复 Graph".into(),
                ..Default::default()
            }),
            vec![],
            GREEN,
        );
        let refs = data::Refs::default();
        let matches = |text| Filter::parse(text).unwrap().matches(&info, &refs);
        assert!(matches("type:fix author:example 12345 修复 graph"));
        assert!(!matches("author:Bob type:fix"));
        assert!(!matches("author:Ada is:merge"));
        assert!(!matches("type:feat"));
    }
}

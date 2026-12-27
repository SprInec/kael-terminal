use super::{ref_icon, stable, strong};
use crate::{git::Ref, text_fit::ellipsize_middle};
use ratatui::{
    style::Color,
    text::{Line, Span},
};
use std::collections::BTreeMap;

/// Keep the icon, name and both padding cells together. Tabby uses this
/// spacing to frame a reference. The leading cell aligns it with the SHA.
pub(crate) fn detail_refs(
    refs: &[Ref],
    head: Option<&str>,
    tag_color: Color,
    width: usize,
) -> Vec<Line<'static>> {
    let mut locals = BTreeMap::new();
    let mut remotes = Vec::new();
    let mut tags = Vec::new();
    for reference in refs {
        match reference {
            Ref::Branch { name, .. } => {
                locals.insert(name.as_str(), name.clone());
            }
            Ref::RemoteBranch { name, .. } if !name.ends_with("/HEAD") => {
                remotes.push(name.as_str());
            }
            Ref::Tag { name, .. } => tags.push(name.as_str()),
            _ => {}
        }
    }

    // Only compact a tracking ref with a real local branch on this commit.
    // A local name may itself contain slashes, e.g. feature/issue-42.
    remotes.sort_unstable();
    remotes.retain(|name| {
        if let Some((remote, branch)) = name.split_once('/') {
            if let Some(label) = locals.get_mut(branch) {
                label.push('|');
                label.push_str(remote);
                return false;
            }
        }
        true
    });

    let mut rows = Vec::new();
    let mut line = Line::default();
    let mut used = 0;
    let mut badge = |icon: &str, name: &str, color: Color| {
        let text = if width < 6 {
            ellipsize_middle(name, width)
        } else {
            format!(" {icon} {}  ", ellipsize_middle(name, width - 5))
        };
        let span = Span::styled(text, strong(color));
        let cells = span.width();
        if used > 0 && used + cells > width {
            rows.push(std::mem::take(&mut line));
            used = 0;
        }
        line.spans.push(span);
        used += cells;
    };

    if let Some(name) = head {
        if let Some(label) = locals.remove(name) {
            badge(ref_icon(false, true), &label, stable(name));
        }
    }
    for (name, label) in locals {
        badge(ref_icon(false, false), &label, stable(name));
    }
    for name in remotes {
        let base = name.split_once('/').map_or(name, |(_, b)| b);
        badge(ref_icon(false, false), name, stable(base));
    }
    for name in tags {
        badge(ref_icon(true, false), name, tag_color);
    }
    if used > 0 {
        rows.push(line);
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_branches_keep_their_names_and_only_local_head_is_marked() {
        let target = || "1234567890abcdef".into();
        let refs = [
            Ref::RemoteBranch {
                name: "origin/codex/topic".into(),
                target: target(),
            },
            Ref::RemoteBranch {
                name: "origin/main".into(),
                target: target(),
            },
            Ref::RemoteBranch {
                name: "origin/HEAD".into(),
                target: target(),
            },
            Ref::Branch {
                name: "codex/topic".into(),
                target: target(),
            },
            Ref::Tag {
                name: "v2".into(),
                target: target(),
            },
        ];
        let rows = detail_refs(&refs, Some("codex/topic"), Color::Red, 80);
        assert_eq!(
            rows[0].to_string(),
            "  codex/topic|origin   ⎇ origin/main    v2  "
        );
        assert_eq!(rows[0].spans[0].style.fg, Some(stable("codex/topic")));
        assert_eq!(rows[0].spans[2].style.fg, Some(Color::Red));
        let rows = detail_refs(&refs, Some("main"), Color::Red, 23);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].to_string(), " ⎇ codex/topic|origin  ");
        assert_eq!(rows[1].to_string(), " ⎇ origin/main    v2  ");
        assert!(detail_refs(&refs[2..3], None, Color::Red, 80).is_empty());
    }

    #[test]
    fn narrow_rows_keep_the_badge_whole() {
        let refs = [Ref::Branch {
            name: "topic/中文分支-123456789".into(),
            target: "1234567890abcdef".into(),
        }];
        for width in 1..40 {
            let rows = detail_refs(&refs, None, Color::Red, width);
            assert_eq!(rows.len(), 1);
            assert!(rows[0].width() <= width);
            if width >= 6 {
                let text = rows[0].to_string();
                assert!(text.starts_with(" ⎇ ") && text.ends_with("  "));
            }
        }
    }
}

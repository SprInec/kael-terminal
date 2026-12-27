use chrono::{Local, NaiveDate};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    process::Command,
};

pub fn git(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("git")
        .current_dir(root)
        .args(["--no-pager", "--no-optional-locks"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(clean(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(out.stdout)
}
pub fn clean(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}
#[derive(Debug, Default, Clone)]
pub struct File {
    pub path: String,
    pub plus: u64,
    pub minus: u64,
    pub binary: bool,
}
fn stat(record: &[u8]) -> Option<File> {
    let mut parts = record.splitn(3, |c| *c == b'\t');
    let a = std::str::from_utf8(parts.next()?).ok()?.trim();
    let b = std::str::from_utf8(parts.next()?).ok()?;
    let name = String::from_utf8_lossy(parts.next()?).to_string();
    if name.is_empty() {
        return None;
    }
    Some(File {
        path: name,
        plus: a.parse().unwrap_or(0),
        minus: b.parse().unwrap_or(0),
        binary: a == "-",
    })
}
#[derive(Debug, Default)]
pub struct Detail {
    pub files: Vec<File>,
    pub plus: u64,
    pub minus: u64,
    pub body: String,
    pub error: String,
}
pub fn inspect(root: &Path, sha: &str) -> Result<Detail, String> {
    let mut d = Detail::default();
    let bytes = if sha.is_empty() {
        let args = if git(root, &["rev-parse", "--verify", "HEAD"]).is_ok() {
            vec!["diff", "--numstat", "-z", "--no-renames", "HEAD", "--"]
        } else {
            vec!["diff", "--numstat", "-z", "--cached", "--no-renames", "--"]
        };
        let mut out = git(root, &args)?;
        if let Ok(paths) = git(root, &["ls-files", "--others", "--exclude-standard", "-z"]) {
            for path in paths.split(|c| *c == 0).filter(|p| !p.is_empty()) {
                out.extend_from_slice(b"0\t0\t");
                out.extend_from_slice(path);
                out.push(0);
            }
        }
        out
    } else {
        let bytes = git(
            root,
            &[
                "show",
                "--format=%b%x00",
                "--first-parent",
                "--diff-merges=first-parent",
                "--numstat",
                "--no-renames",
                "-z",
                sha,
                "--",
            ],
        )?;
        let mut it = bytes.splitn(2, |c| *c == 0);
        d.body = clean(&String::from_utf8_lossy(it.next().unwrap_or_default()))
            .trim()
            .into();
        it.next().unwrap_or_default().to_vec()
    };
    for file in bytes.split(|c| *c == 0).filter_map(stat) {
        d.plus += file.plus;
        d.minus += file.minus;
        d.files.push(file);
    }
    Ok(d)
}
#[derive(Debug, Default)]
pub struct Refs {
    pub rows: Vec<(String, String, String)>,
    pub local: HashSet<String>,
    pub shared: HashSet<String>,
    pub current: String,
    pub tracking: String,
    pub fetched: Option<std::time::SystemTime>,
    remote_icons: HashMap<String, &'static str>,
}
impl Refs {
    pub fn unpushed(&self, hash: &str) -> bool {
        !self.remote_icons.is_empty() && self.local.contains(hash)
    }

    pub fn remote_icon(&self, label: &str) -> &'static str {
        // Remote names may themselves contain a slash.
        label.match_indices('/').rev()
            .find_map(|(end, _)| self.remote_icons.get(&label[..end]).copied())
            .unwrap_or("󰅣")
    }
}
fn host_icon(url: &str) -> &'static str {
    // Extract only the host from URL and SCP-style remotes. Never infer
    // the provider from a repository path, user name or credential.
    let authority = if let Some((scheme, rest)) = url.split_once("://") {
        if scheme.eq_ignore_ascii_case("file") {
            return "󰅣";
        }
        rest.split('/').next().unwrap_or_default()
    } else if let Some((host, _)) = url.split_once(':').filter(|(h, _)| !h.contains('/')) {
        host
    } else {
        return "󰅣";
    };
    let host = authority.rsplit('@').next().unwrap_or_default()
        .split(':').next().unwrap_or_default().trim_end_matches('.').to_ascii_lowercase();
    match host.split('.').next() {
        Some("github") => "",
        Some("gitlab") => "",
        _ if host.ends_with(".github.com") => "",
        _ if host.ends_with(".gitlab.com") => "",
        _ => "󰅣",
    }
}

pub fn refs(root: &Path) -> Refs {
    let mut r = Refs::default();
    // Git lists the fetch URL before any push URLs. Cache only the icon.
    if let Ok(bytes) = git(root, &["remote", "-v"]) {
        for line in String::from_utf8_lossy(&bytes).lines() {
            if let Some((name, url)) = line.split_once('\t') {
                r.remote_icons.entry(name.to_owned()).or_insert_with(|| {
                    host_icon(url.split_whitespace().next().unwrap_or_default())
                });
            }
        }
    }
    if let Ok(bytes)=git(root,&["for-each-ref","--sort=-committerdate","--format=%(HEAD)%09%(refname)%09%(objectname)%09%(*objectname)%09%(committerdate:short)","refs/heads","refs/remotes","refs/tags"]){
 for line in String::from_utf8_lossy(&bytes).lines(){
 let p:Vec<_>=line.split('\t').collect(); if p.len()!=5||p[1].ends_with("/HEAD"){continue}
 if p[0]=="*"{r.current=p[1].trim_start_matches("refs/heads/").into();}
 r.rows.push((p[1].into(),if p[3].is_empty(){p[2]}else{p[3]}.into(),p[4].into()));
 }}
    if let Ok(bytes) = git(
        root,
        &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
    ) {
        let text = String::from_utf8_lossy(&bytes);
        if let Some((ahead, behind)) = text.trim().split_once('\t') {
            r.tracking = format!("   {ahead}   {behind}");
        }
    }
    if let Ok(bytes) = git(root, &["rev-parse", "--git-path", "FETCH_HEAD"]) {
        let path = String::from_utf8_lossy(&bytes);
        r.fetched = root
            .join(path.trim_end())
            .metadata()
            .and_then(|m| m.modified())
            .ok();
    }
    r.rows.sort_by_key(|(name, _, _)| {
        if name.starts_with("refs/heads/") {
            0
        } else if name.starts_with("refs/remotes/") {
            1
        } else {
            2
        }
    });
    // Only use local tracking refs; no fetch or authentication.
    for (set, local_only) in [(&mut r.local, true), (&mut r.shared, false)] {
        let mut args = vec!["rev-list", "--max-count=50000"];
        if local_only {
            args.extend(["--branches", "HEAD", "--not", "--remotes"])
        } else {
            args.push("--remotes")
        }
        if let Ok(bytes) = git(root, &args) {
            set.extend(String::from_utf8_lossy(&bytes).lines().map(String::from));
        }
    }
    r
}
#[derive(Debug)]
pub struct Stats {
    pub commits: usize,
    pub days: [[u64; 3]; 90],
    pub authors: Vec<(String, u64)>,
    pub files: Vec<(String, u64)>,
    pub languages: Vec<(String, u64)>,
    pub error: String,
}
fn ranked(map: HashMap<String, u64>) -> Vec<(String, u64)> {
    let mut v: Vec<_> = map.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    v
}
pub fn insights(root: &Path) -> Result<Stats, String> {
    use std::io::{BufRead, BufReader};
    let mut stats = Stats::empty();
    let today = Local::now().date_naive();
    let since = format!("--since={} 00:00:00", today - chrono::Duration::days(89));
    let mut child = Command::new("git")
        .current_dir(root)
        .args([
            "--no-pager",
            "log",
            "--all",
            &since,
            "--date=short-local",
            "--format=%x00%cd%x09%aN%x00",
            "--numstat",
            "-z",
            "--no-renames",
            "--no-ext-diff",
        ])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut authors = HashMap::new();
    let mut files = HashMap::new();
    let mut languages = HashMap::new();
    let mut day = None;
    for record in BufReader::new(child.stdout.take().unwrap())
        .split(0)
        .map_while(Result::ok)
    {
        if record.is_empty() {
            continue;
        }
        if let Some(file) = stat(&record) {
            if let Some(i) = day {
                let row: &mut [u64; 3] = &mut stats.days[i];
                row[1] += file.plus;
                row[2] += file.minus;
                *files.entry(clean(&file.path)).or_default() += 1;
            }
        } else if let Some((date, name)) = String::from_utf8_lossy(&record)
            .trim_start()
            .split_once('\t')
        {
            day = NaiveDate::parse_from_str(date, "%Y-%m-%d")
                .ok()
                .map(|d| (today - d).num_days())
                .filter(|d| (0..90).contains(d))
                .map(|d| 89 - d as usize);
            if let Some(i) = day {
                stats.commits += 1;
                stats.days[i][0] += 1;
                *authors.entry(clean(name)).or_default() += 1;
            }
        }
    }
    if !child.wait().map_err(|e| e.to_string())?.success() {
        return Err("Cannot read Git history".into());
    }
    if let Ok(bytes) = git(root, &["ls-files", "-z"]) {
        for path in bytes.split(|c| *c == 0).filter(|s| !s.is_empty()) {
            let name = String::from_utf8_lossy(path);
            let ext = Path::new(name.as_ref())
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let lang = match ext.as_str() {
                "rs" => "Rust",
                "py" => "Python",
                "js" | "jsx" | "mjs" => "JavaScript",
                "ts" | "tsx" => "TypeScript",
                "cpp" | "hpp" | "cc" | "cxx" => "C++",
                "c" | "h" => "C",
                "lua" => "Lua",
                "sh" | "bash" | "zsh" => "Shell",
                "go" => "Go",
                "java" => "Java",
                "md" => "Markdown",
                "" => "Other",
                s => s,
            };
            *languages.entry(clean(lang)).or_default() += 1;
        }
    }
    stats.authors = ranked(authors);
    stats.files = ranked(files);
    stats.languages = ranked(languages);
    Ok(stats)
}
impl Stats {
    pub fn empty() -> Self {
        Self {
            commits: 0,
            days: [[0; 3]; 90],
            authors: vec![],
            files: vec![],
            languages: vec![],
            error: String::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unpushed_requires_a_remote_and_excludes_shared_history() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let run = |args: &[&str]| git(root, args).unwrap();
        run(&["init", "-b", "main"]);
        run(&["config", "user.name", "Test"]);
        run(&["config", "user.email", "test@example.org"]);
        run(&["commit", "--allow-empty", "--no-gpg-sign", "-m", "initial"]);
        let id = String::from_utf8(run(&["rev-parse", "HEAD"])).unwrap();
        let id = id.trim();
        assert!(!refs(root).unpushed(id));
        run(&["remote", "add", "origin", "."]);
        assert!(refs(root).unpushed(id));
        run(&["commit", "--allow-empty", "--no-gpg-sign", "-m", "next"]);
        run(&["update-ref", "refs/remotes/origin/other", "HEAD"]);
        assert!(!refs(root).unpushed(id));
    }

    #[test]
    fn remote_icons_follow_fetch_hosts() {
        assert_eq!(host_icon("git@github.com:team/app.git"), "");
        assert_eq!(host_icon("ssh://git@gitlab.example.org:2222/team/app"), "");
        assert_eq!(host_icon("https://user@GitLab.com/team/app"), "");
        assert_eq!(host_icon("https://github.com@example.org/gitlab.com/app"), "󰅣");
        assert_eq!(host_icon("/src/github.com/team/app"), "󰅣");
    }

    #[test]
    fn numstat_paths_remain_values() {
        let f = stat(b"\n14\t6\tpath with \t tabs.txt").unwrap();
        assert_eq!((f.plus, f.minus), (14, 6));
        assert_eq!(f.path, "path with \t tabs.txt");
        assert!(stat(b"-\t-\tlogo.png").unwrap().binary);
        assert_eq!(clean("\x1b[42m\nfile"), " [42m file");
    }
}

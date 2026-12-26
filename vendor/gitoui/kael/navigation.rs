use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Visit {
    List(String),
    Detail(String, String),
    Diff(String, String),
    History(String, String),
    Blame(String, Option<String>),
}
impl Visit {
    fn read(v: &View) -> Option<Self> {
        match v {
            View::List(v) => {
                let s = v.as_list_state();
                s.commits.get(s.selected_abs).map(|c| Self::List(sha(c)))
            }
            View::Detail(v) => Some(Self::Detail(
                v.kael_hash().into(),
                v.kael_path().unwrap_or_default(),
            )),
            View::Diff(v) => Some(Self::Diff(v.kael_hash()?.into(), v.kael_path()?)),
            View::FileHistory(v) => Some(Self::History(
                v.file_path().into(),
                v.selected_version()
                    .map(|e| e.hash.clone())
                    .unwrap_or_default(),
            )),
            View::Blame(v) => Some(Self::Blame(v.file_path().into(), v.revision.clone())),
            _ => None,
        }
    }
}
#[derive(Debug, Default)]
pub(crate) struct Trail {
    entries: Vec<Visit>,
    index: usize,
}
impl Trail {
    pub(super) fn record(&mut self, v: &View) {
        let Some(next) = Visit::read(v) else { return };
        if self.entries.get(self.index) == Some(&next) {
            return;
        }
        if let (Some(Visit::History(old, _)), Visit::History(new, _)) =
            (self.entries.get(self.index), &next)
        {
            if old == new {
                self.entries[self.index] = next;
                return;
            }
        }
        self.entries.truncate(self.index + 1);
        if self.entries.len() == 128 {
            self.entries.remove(0);
        }
        self.entries.push(next);
        self.index = self.entries.len() - 1;
    }
    pub(crate) fn navigate(&mut self, v: &View, e: &E) -> Option<Visit> {
        let E::Key(k) = e else { return None };
        if k.modifiers != Mod::ALT || v.is_input_active() || v.is_search_querying() {
            return None;
        }
        Visit::read(v)?;
        let idx = match k.code {
            K::Left => self.index.checked_sub(1)?,
            K::Right => self.index + 1,
            _ => return None,
        };
        let to = self.entries.get(idx)?.clone();
        self.index = idx;
        Some(to)
    }
}

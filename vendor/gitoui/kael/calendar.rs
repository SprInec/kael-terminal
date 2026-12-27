use super::*;
use chrono::{Datelike, Duration, NaiveDate};
use std::collections::BTreeMap;

const GRID_HEADER: u16 = 13;
const SHARED_FOOTER_WIDTH: u16 = 92;
const PROMPT_WIDTH: u16 = 34;

// Nerd Fonts md-square fills one character width with a 600 × 600 outline.
const TILE: &str = "\u{f0764}";
const SCALE: [Color; 5] = [
    EDGE,
    Color::Rgb(35, 115, 78),
    Color::Rgb(57, 160, 89),
    Color::Rgb(111, 202, 94),
    GREEN,
];

#[derive(Debug, Default)]
pub(super) struct Calendar {
    pub days: BTreeMap<NaiveDate, u64>,
    peak: u64,
    all: bool,
    // Count pages backwards so the newest activity opens first.
    back: i64,
    pages: i64,
    pub switch: Rect,
}

fn level(n: u64, peak: u64) -> usize {
    if n == 0 {
        return 0;
    }
    (4.0 * (n as f64 / peak.max(1) as f64).sqrt()).ceil() as usize
}

fn monday(day: NaiveDate) -> NaiveDate {
    day - Duration::days(day.weekday().num_days_from_monday().into())
}

const WIDE_STATS: u16 = 30;
const WEEKDAYS: [&str; 7] = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

fn draw_distribution(
    f: &mut Frame,
    chart: Rect,
    counts: [u64; 7],
    days: [u64; 7],
    total: u64,
    focus: Option<usize>,
) {
    let show_days = chart.width >= 48;
    let bars = chart.width - if show_days { WIDE_STATS } else { 17 };
    let numbers = chart.x + bars + 2;
    put(
        f,
        Rect::new(chart.x, chart.y, bars, 1),
        0,
        "按星期提交",
        strong(MINT),
    );
    let heading = if show_days {
        "  提交数     占比     活跃日"
    } else {
        "  提交数   占比"
    };
    put(
        f,
        Rect::new(numbers, chart.y, chart.right() - numbers, 1),
        0,
        heading,
        style(DIM),
    );
    let high = counts.into_iter().max().unwrap_or(0);
    for (i, n) in counts.into_iter().enumerate() {
        let y = chart.y + 1 + i as u16;
        let filled = (n * bars as u64).div_ceil(high.max(1)) as u16;
        let color = if focus == Some(i) {
            GOLD
        } else if n == 0 {
            DIM
        } else if n == high {
            GREEN
        } else {
            MINT
        };
        for j in 0..bars {
            let cell = &mut f.buffer_mut()[(chart.x + j, y)];
            if j < filled {
                cell.set_symbol("━").set_style(strong(color));
            } else {
                cell.set_symbol("─").set_fg(SEL);
            }
        }
        let pct = n as f64 * 100.0 / total.max(1) as f64;
        let values = if show_days {
            format!("{n:>8}   {pct:>5.1}%    {:>4} 天", days[i])
        } else {
            format!("{n:>8}   {pct:>3.0}%")
        };
        put(
            f,
            Rect::new(numbers, y, chart.right() - numbers, 1),
            0,
            &values,
            style(color),
        );
    }
}

impl Calendar {
    pub fn grid_header(&self, width: u16) -> u16 {
        // Wide popups share the search row with the legend and totals.
        // The rolling month also fits its dates beside the chart heading.
        if width < SHARED_FOOTER_WIDTH {
            GRID_HEADER
        } else if self.all {
            GRID_HEADER - 1
        } else {
            GRID_HEADER - 2
        }
    }

    pub fn record(&mut self, day: NaiveDate) {
        let n = self.days.entry(day).or_default();
        *n += 1;
        self.peak = self.peak.max(*n);
    }

    pub fn toggle(&mut self) {
        self.all = !self.all;
        self.back = 0;
    }

    pub fn page(&mut self, older: bool) {
        if self.all {
            self.back = (self.back + if older { 1 } else { -1 }).clamp(0, (self.pages - 1).max(0));
        }
    }

    fn window(&mut self, today: NaiveDate, cols: i64) -> (NaiveDate, NaiveDate) {
        if !self.all || self.days.is_empty() {
            self.pages = 1;
            return (today - Duration::days(29), today);
        }
        let first = *self.days.keys().next().unwrap();
        let last = *self.days.keys().next_back().unwrap();
        let weeks = (monday(last) - monday(first)).num_weeks() + 1;
        self.pages = (weeks + cols - 1) / cols;
        self.back = self.back.min(self.pages - 1);
        let end = monday(last) - Duration::weeks(self.back * cols) + Duration::days(6);
        (
            first.max(end - Duration::weeks(cols) + Duration::days(1)),
            last.min(end),
        )
    }

    pub fn draw(
        &mut self,
        f: &mut Frame,
        r: Rect,
        header: u16,
        hover: Option<(u16, u16)>,
        prompt_width: u16,
    ) {
        self.switch = Rect::default();
        if header < 4 {
            return;
        }
        let grid = header > 4;
        let shared_footer = grid && r.width >= SHARED_FOOTER_WIDTH;
        let shared_heading = shared_footer && !self.all;
        let heading_y = r.y + if shared_heading { 2 } else { 3 };
        let width = r.width as i64;
        let cols = if grid {
            (width - 4) / 2
        } else {
            (width - 16).max(6)
        };
        let (start, end) = self.window(chrono::Local::now().date_naive(), cols);
        let origin = monday(start);
        let weeks = (monday(end) - origin).num_weeks() + 1;
        let mut total = 0;
        let mut peak = 0;
        let mut active_days = 0;
        let mut weekdays = [0u64; 7];
        let mut active_by_day = [0u64; 7];
        for (day, &n) in self.days.range(start..=end) {
            let i = day.weekday().num_days_from_monday() as usize;
            weekdays[i] += n;
            active_by_day[i] += 1;
            total += n;
            peak = peak.max(n);
            active_days += 1;
        }
        // Keep the scale stable when paging across years.
        let scale = if self.all { self.peak } else { peak };
        let tab = if self.all {
            " H 全部历史 "
        } else {
            " H 近 30 天 "
        };
        self.switch = Rect::new(r.x, r.y + 2, r.width.min(12), 1);
        put(f, self.switch, 0, tab, active());
        if r.width <= 13 {
            return;
        }
        let label = Rect::new(r.x + 13, r.y + 2, r.width - 13, 1);
        let pages = if self.pages > 1 {
            format!("← {} / {} →  ", self.pages - self.back, self.pages)
        } else {
            String::new()
        };
        if !grid {
            let summary = if self.pages > 1 && label.width >= 44 {
                format!("{pages}{start} — {end}  {total} 次提交")
            } else {
                format!("{pages}{total} 次提交")
            };
            put(f, label, 0, &summary, style(TEXT));
            let x = label.x + Span::raw(&summary).width() as u16 + 2;
            let room = r.right().saturating_sub(x) as i64;
            let len = (end - start).num_days() + 1;
            // Short terminals show the busiest day in each equal time slice.
            let bins = room.min(len);
            if bins >= 6 {
                for i in 0..bins {
                    let from = start + Duration::days(i * len / bins);
                    let to = start + Duration::days((i + 1) * len / bins);
                    let n = self
                        .days
                        .range(from..to)
                        .map(|(_, &n)| n)
                        .max()
                        .unwrap_or(0);
                    f.buffer_mut()[(x + i as u16, label.y)]
                        .set_symbol(TILE)
                        .set_fg(SCALE[level(n, scale)]);
                }
            }
            return;
        }
        let room = (label.width as usize).saturating_sub(Span::raw(&pages).width());
        let dates = if room >= 23 {
            format!("{start} — {end}")
        } else if room >= 13 {
            format!("{} — {}", start.format("%m/%d"), end.format("%m/%d"))
        } else {
            start.format("%Y-%m").to_string()
        };
        if !shared_heading {
            put(f, label, 0, &format!("{pages}{dates}"), strong(TEXT));
        }
        let mut detail = None;
        let mut next_label = 0;
        // The grid and distribution share one weekday axis. Reserve six
        // columns of weeks so the divider stays still across month changes.
        let side = 12 + weeks.max(6) as u16 * 2;
        let split = r.width >= side + 27;
        let left = if split { 6 } else { 4 };
        let mut focus = None;
        if weeks <= 6 && !shared_heading {
            let months = if start.month() == end.month() && start.year() == end.year() {
                format!("{}月", start.month())
            } else {
                format!("{}月–{}月", start.month(), end.month())
            };
            put(
                f,
                Rect::new(r.x + left, heading_y, 10, 1),
                0,
                &months,
                strong(MINT),
            );
        }
        for week in 0..weeks {
            let x = r.x + left + week as u16 * 2;
            let base = origin + Duration::weeks(week);
            let last = (base + Duration::days(6)).min(end);
            if weeks > 6 && (week == 0 || last.day() <= 7) && x >= next_label && x + 4 <= r.right()
            {
                put(
                    f,
                    Rect::new(x, heading_y, 4, 1),
                    0,
                    &format!("{}月", last.month()),
                    style(DIM),
                );
                next_label = x + if last.month() < 10 { 4 } else { 5 };
            }
            for i in 0..7 {
                let day = base + Duration::days(i);
                if day < start || day > end {
                    continue;
                }
                let y = heading_y + 1 + i as u16;
                let n = self.days.get(&day).copied().unwrap_or(0);
                let cell = &mut f.buffer_mut()[(x, y)];
                cell.set_symbol(TILE).set_fg(SCALE[level(n, scale)]);
                if hover == Some((x, y)) {
                    cell.set_fg(GOLD);
                    focus = Some(i as usize);
                    detail = Some(format!("{day}  {n} 次提交"));
                }
            }
        }
        let mut legend_x = r.right().saturating_sub(15);
        let legend = r.width >= 44;
        let mut footer = Rect::new(r.x, heading_y + 8, r.width - if legend { 16 } else { 0 }, 1);
        if split {
            let chart = Rect::new(r.x + side, heading_y, r.width - side, 8);
            if let Some((_, y)) = hover.filter(|&(x, y)| hit(chart, x, y) && y > chart.y) {
                let i = (y - chart.y - 1) as usize;
                focus = Some(i);
                detail = Some(format!(
                    "{}  {} 次提交  ·  {} 活跃日",
                    WEEKDAYS[i], weekdays[i], active_by_day[i]
                ));
            }
            for y in chart.y..chart.bottom() {
                f.buffer_mut()[(chart.x - 3, y)]
                    .set_symbol("│")
                    .set_fg(EDGE);
            }
            draw_distribution(f, chart, weekdays, active_by_day, total, focus);
            if shared_heading {
                // The weekday chart starts at column 24 and reserves 30
                // columns on the right for counts, percentages and days.
                let date_x = chart.x + 12;
                let available = chart.width - WIDE_STATS - 12;
                put(
                    f,
                    Rect::new(date_x, heading_y, available, 1),
                    0,
                    &dates,
                    style(TEXT),
                );
            }
            if !shared_footer {
                legend_x = r.x + 1;
                footer.x = chart.x;
                footer.width = chart.width;
            }
        }
        for (i, name) in WEEKDAYS.iter().enumerate() {
            if split || i % 2 == 0 {
                let st = if focus == Some(i) {
                    strong(GOLD)
                } else {
                    style(DIM)
                };
                let label = if split {
                    *name
                } else {
                    name.trim_start_matches('周')
                };
                put(
                    f,
                    Rect::new(r.x, heading_y + 1 + i as u16, 4, 1),
                    0,
                    label,
                    st,
                );
            }
        }
        if shared_footer {
            // Give long queries and full SHAs priority over the summary.
            if prompt_width > PROMPT_WIDTH {
                return;
            }
            footer.x += PROMPT_WIDTH + 2;
            footer.width -= PROMPT_WIDTH + 2;
        }
        let scope = if self.pages > 1 { "本页 " } else { "" };
        let summary = if footer.width >= 46 {
            format!("{scope}{total} 次提交  ·  {active_days} 活跃日  ·  单日最高 {peak}")
        } else {
            format!("{scope}{total} 次提交  ·  {active_days} 活跃日")
        };
        put(
            f,
            footer,
            0,
            detail.as_deref().unwrap_or(&summary),
            style(MINT),
        );
        if legend {
            let x = legend_x;
            let y = footer.y;
            put(f, Rect::new(x, y, 15, 1), 0, "少           多", style(DIM));
            for (i, color) in SCALE.into_iter().enumerate() {
                f.buffer_mut()[(x + 3 + i as u16 * 2, y)]
                    .set_symbol(TILE)
                    .set_fg(color);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hover_only_highlights_the_filled_part_of_weekday_bars() {
        use ratatui::{backend::TestBackend, Terminal};
        let mut terminal = Terminal::new(TestBackend::new(37, 8)).unwrap();
        for focus in [None, Some(0), Some(1)] {
            terminal
                .draw(|f| {
                    draw_distribution(
                        f,
                        f.area(),
                        [1, 0, 2, 0, 0, 0, 0],
                        [1, 0, 1, 0, 0, 0, 0],
                        3,
                        focus,
                    );
                })
                .unwrap();
            let buf = terminal.backend().buffer();
            assert_eq!(buf[(0, 1)].fg, if focus == Some(0) { GOLD } else { MINT });
            for x in 0..20 {
                assert_eq!(buf[(x, 2)].fg, SEL);
                if x >= 10 {
                    assert_eq!(buf[(x, 1)].fg, SEL);
                }
            }
        }
    }

    #[test]
    fn recent_includes_today_and_leap_day() {
        let mut cal = Calendar::default();
        let today = NaiveDate::from_ymd_opt(2024, 3, 1).unwrap();
        let first = NaiveDate::from_ymd_opt(2024, 2, 1).unwrap();
        assert_eq!(cal.window(today, 14), (first, today));
    }

    #[test]
    fn pages_cover_every_day_once_and_clamp_after_resize() {
        let mut cal = Calendar::default();
        let first = NaiveDate::from_ymd_opt(2022, 12, 31).unwrap();
        let last = NaiveDate::from_ymd_opt(2024, 1, 3).unwrap();
        cal.record(first);
        cal.record(last);
        cal.record(last);
        cal.toggle();
        let mut expected = last;
        loop {
            let (start, end) = cal.window(last, 14);
            assert_eq!(end, expected);
            assert!((monday(end) - monday(start)).num_weeks() < 14);
            cal.page(true);
            if start == first {
                break;
            }
            assert_eq!(start.weekday(), chrono::Weekday::Mon);
            expected = start.pred_opt().unwrap();
        }
        assert_eq!(cal.window(last, 14).0, first);
        assert_eq!(cal.window(last, 49).0, first);
        cal.page(false);
        assert_eq!(cal.window(last, 49).1, last);
        assert_eq!(cal.peak, 2);
        cal.toggle();
        assert_eq!(cal.window(last, 14).0, last - Duration::days(29));
    }
}

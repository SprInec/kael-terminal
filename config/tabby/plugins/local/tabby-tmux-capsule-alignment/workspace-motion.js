'use strict';

const { monitorBounds, codexTitle, contextMeter, drawContextMeter } = require('./monitor-bars');

const times = { open: 180, selection: 120, project: 150, detail: 160, meter: 320,
    number: 220, values: 220, menu: 120, sidebar: 200 };
const ease = t => 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;

function layout(term, buffer, bounds) {
    const { top, left, right, bottom } = bounds;
    const line = y => buffer.getLine(buffer.viewportY + y);
    const text = (y, a = left + 1, b = right) => line(y)?.translateToString(true, a, b) || '';
    const char = (x, y) => line(y)?.getCell(x)?.getChars();
    const hover = text(top).includes('会话概览');
    const body = top + 7, end = bottom - 5;
    const result = { ...bounds, hover, body, end, stats: [], meters: [], values: [], split: left, detail: right };
    if (!hover && !text(top + 2).includes('Codex Workspace')) return null;
    if (!hover) {
        const joins = [];
        for (let x = left + 1; x < right; x++) {
            if (char(x, body - 1) === '┬') joins.push(x);
            const mark = char(x, top + 2);
            if (['●', '▶', '◆', '✓'].includes(mark)) {
                const digits = /^\d+/.exec(text(top + 2, x + 2, x + 10))?.[0];
                if (digits) result.stats.push({ mark, digits, x: x + 2 });
            }
        }
        if (joins.length && text(body, joins.at(-1) + 1).includes('详情')) result.detail = joins.pop();
        if (joins.length) result.split = joins[0];
        result.id = text(end + 2).match(/ID ([0-9a-f-]{36})/)?.[1] || text(end + 1);
        result.project = '';
        result.selected = -1;
        result.selectedRows = 0;
    }
    for (let y = hover ? top + 1 : body; y < (hover ? bottom : end); y++) {
        const row = text(y);
        if (!hover) {
            if (char(left + 2, y) === '▎' && result.split > left) result.project = text(y, left + 6, result.split).trim().replace(/[\s\d,]+$/, '');
            if (char(result.split + 2, y) === '▎') {
                if (result.selected < 0) result.selected = y;
                result.selectedRows++;
            }
        }
        if (!hover && result.detail < right) {
            const begin = result.detail + 2;
            const value = text(y, begin, right);
            if (/^(?:Token 用量|上下文|[0-9.,KMB]+ \/ )/.test(value) ||
                /^输入 +输出 +缓存/.test(text(y - 1, begin, right))) {
                result.values.push({ y, text: value });
            }
        }
        if (row.includes('╺')) {
            for (let x = left + 1; x < right; x++) {
                if (char(x, y) !== '╺') continue;
                const meter = contextMeter(buffer, bounds, y, x);
                if (meter) result.meters.push({ ...meter, y });
                break;
            }
        }
    }
    for (let y = top + 1; y < bottom; y++) {
        if (!text(y).includes('╭─ 操作')) continue;
        for (let x = left + 1; x < right; x++) {
            if (char(x, y) !== '╭' || !text(y, x, x + 10).startsWith('╭─ 操作')) continue;
            let last = x + 1, base = y + 1;
            while (last < right && char(last, y) !== '╮') last++;
            while (base < bottom && char(x, base) !== '╰') base++;
            if (last < right && base < bottom) result.menu = { x, y, w: last - x + 1, h: base - y + 1 };
            break;
        }
    }
    return result;
}

// Rectangles use terminal cells until the final paint. Do not infer screen
// columns from string lengths, especially for Chinese project names.
function transitions(old, next) {
    const jobs = [];
    const add = (type, x, y, w, h, extra = {}) => {
        if (w > 0 && h > 0) jobs.push({ type, x, y, w, h, duration: times[type], ...extra });
    };
    const { left, right, top, bottom, body, end, split, detail } = next;
    if (!old || old.hover !== next.hover) {
        add('open', left, top, right - left + 1, bottom - top + 1);
        return jobs;
    }
    if (next.menu) {
        if (!old.menu) add('menu', next.menu.x, next.menu.y, next.menu.w, next.menu.h);
        return jobs;
    }
    if (old.menu) return jobs;
    for (const stat of next.stats) {
        const prior = old.stats.find(item => item.mark === stat.mark);
        if (prior && prior.digits !== stat.digits && prior.x === stat.x) {
            add('number', stat.x, top + 2, Math.max(stat.digits.length, prior.digits.length), 1,
                { direction: Number(stat.digits) > Number(prior.digits) ? -1 : 1 });
        }
    }
    if (!next.hover) {
        const collapse = old.split !== split && (old.split === left || split === left);
        if (collapse) {
            add('sidebar', left + 1, body, right - left - 1, end - body, { distance: split - old.split });
        } else if (old.split === split && old.detail === detail) {
            if (old.project !== next.project) add('project', split + 1, body, detail - split - 1, end - body);
            else if (old.selected !== next.selected && old.selected >= 0 && next.selected >= 0) {
                add('selection', split + 1, body, detail - split - 1, end - body,
                    { from: old.selected, to: next.selected, rows: next.selectedRows });
            }
            if (old.id !== next.id && detail < right) add('detail', detail + 1, body, right - detail - 1, end - body);
            else if (detail < right) {
                for (const value of next.values) {
                    const prior = old.values.find(v => v.y === value.y);
                    if (prior && prior.text !== value.text) add('values', detail + 1, value.y, right - detail - 1, 1);
                }
            }
        }
    }
    for (const meter of next.meters) {
        const prior = old.meters.find(m => m.first === meter.first && m.last === meter.last && m.y === meter.y);
        if (prior && prior.ratio !== meter.ratio) add('meter', meter.first, meter.y, meter.last - meter.first + 1, 1,
            { meter, prior: prior.ratio });
    }
    return jobs;
}

// Keep one clean frame of the popup. Restore it before xterm does a partial
// repaint. No overlay div, pointer interception or animation outside the popup.
function attachWorkspaceMotion(term, settings = {}, present) {
    const doc = term.element?.ownerDocument, win = doc?.defaultView;
    if (!win || settings.enabled === false || settings.statusMotion === false) return;
    const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
    let current, frame, painted = false, jobs = [], quietUntil = 0;
    function restore() {
        if (!painted) return;
        const { ctx, image, x, y, sourceWidth, sourceHeight } = current;
        if (ctx.canvas.width !== sourceWidth || ctx.canvas.height !== sourceHeight) return reset();
        ctx.clearRect(x, y, image.width, image.height);
        ctx.drawImage(image, x, y);
        painted = false;
    }
    function reset() {
        win.cancelAnimationFrame(frame);
        current = frame = undefined;
        painted = false;
        jobs = [];
    }
    function paint(now) {
        frame = undefined;
        if (!current) return;
        const { ctx, image, cw, ch, x, y } = current;
        restore();
        if (!current) return;
        const flush = () => present?.(current.info.top, current.info.bottom);
        if (doc.hidden || reduced.matches || term.hasSelection?.()) {
            flush();
            return reset();
        }
        jobs = jobs.filter(job => now - job.start < job.duration);
        for (const job of jobs) {
            const t = ease((now - job.start) / job.duration);
            const a = job.x * cw, b = job.y * ch, w = job.w * cw, h = job.h * ch;
            const dx = a - x, dy = b - y;
            const blit = (src, offset, alpha, scale = 1, vertical = 0) => {
                ctx.globalAlpha = alpha;
                ctx.drawImage(src, dx, dy, w, h, a + offset, b + vertical,
                    Math.round(w * scale), Math.round(h * scale));
            };
            ctx.save();
            ctx.beginPath();
            ctx.rect(a, b, w, h);
            ctx.clip();
            if (job.type === 'meter') {
                drawContextMeter(ctx, { ...job.meter, ratio: job.prior + t * (job.meter.ratio - job.prior) }, job.y, cw, ch);
            } else {
                ctx.clearRect(a, b, w, h);
                if (job.type === 'open' || job.type === 'menu') {
                    const menu = job.type === 'menu';
                    if (menu) blit(job.before, 0, 1 - t);
                    const shrink = (menu ? .09 : .018) * (1 - t);
                    blit(image, menu ? 0 : Math.round(shrink * w / 2), t, 1 - shrink, menu ? 0 : Math.round(shrink * h / 2));
                } else if (job.type === 'number') {
                    const offset = Math.round(h * t) * job.direction;
                    blit(job.before, 0, 1, 1, offset);
                    blit(image, 0, 1, 1, offset - job.direction * h);
                } else {
                    const slide = job.type === 'sidebar' ? job.distance * cw : 0;
                    blit(job.before, Math.round(t * slide), 1 - t);
                    blit(image, Math.round((t - 1) * slide), t);
                    if (job.type === 'selection') {
                        const at = Math.round((job.from + (job.to - job.from) * t) * ch);
                        ctx.globalAlpha = .24 * Math.sin(t * Math.PI);
                        ctx.fillStyle = '#b1e969';
                        ctx.fillRect(a, at, w, ch * job.rows);
                    }
                }
            }
            ctx.restore();
            painted = true;
        }
        flush();
        if (jobs.length) frame = win.requestAnimationFrame(paint);
    }
    function update(layer, dimensions, first, last) {
        const ctx = layer?._ctx, buffer = term.buffer.active;
        if (!ctx?.canvas || buffer.type !== 'alternate' || doc.hidden || reduced.matches || term.hasSelection?.()) return reset();
        const { width: cw, height: ch } = dimensions.device.cell;
        // The terminal may be streaming logs or a full-screen editor. Don't
        // scan the viewport on each repaint when no title is being drawn.
        if (!current) {
            let found = false;
            for (let y = first; y <= last && !found; y++)
                found = codexTitle.test(buffer.getLine(buffer.viewportY + y)?.translateToString(true));
            if (!found) return;
        }
        if (current && (first > current.info.bottom || last < current.info.top) && !jobs.length) return;
        const bounds = monitorBounds(term, buffer, codexTitle);
        const info = bounds && layout(term, buffer, bounds);
        const now = win.performance.now();
        // During a drag tmux can repaint the frame and body separately.
        // Discard stale snapshots without replaying the opening fade.
        if (!info) {
            if (current) quietUntil = now + times.open;
            return reset();
        }
        const x = info.left * cw, y = info.top * ch;
        const width = Math.round((info.right - info.left + 1) * cw);
        const height = Math.round((info.bottom - info.top + 1) * ch);
        if (current && (current.x !== x || current.y !== y || current.image.width !== width ||
            current.image.height !== height || current.ctx !== ctx || current.cw !== cw || current.ch !== ch)) {
            if (current.info.hover === info.hover) quietUntil = now + times.open;
            reset();
        }
        const newJobs = now < quietUntil ? [] : transitions(current?.info, info);
        if (current && (current.info.split !== info.split || current.info.detail !== info.detail)) jobs = [];
        if (newJobs.length) {
            if (info.menu || newJobs.some(j => j.type === 'sidebar')) jobs = [];
            for (const job of newJobs) {
                const prev = jobs.find(j => j.type === job.type && j.x === job.x && j.y === job.y);
                if (prev && job.type === 'meter') {
                    job.prior = prev.prior + (prev.meter.ratio - prev.prior) * ease((now - prev.start) / prev.duration);
                }
                if (prev) jobs.splice(jobs.indexOf(prev), 1);
                jobs.push({ ...job, before: current?.image, start: now });
            }
        }
        if (current?.info.menu && !info.menu) jobs = [];
        const image = !current || newJobs.length ? doc.createElement('canvas') : current.image;
        if (!current || newJobs.length) {
            image.width = width;
            image.height = height;
        }
        const target = image.getContext('2d');
        if (!target) return reset();
        const offset = Math.max(0, first - info.top) * ch;
        const rows = Math.min(height - offset, (last - info.top + 1) * ch - offset);
        const partial = current && !newJobs.length;
        if (!partial || rows > 0) {
            const sy = partial ? offset : 0, size = partial ? rows : height;
            target.clearRect(0, sy, width, size);
            target.drawImage(ctx.canvas, x, y + sy, width, size, 0, sy, width, size);
        }
        current = { ctx, image, x, y, cw, ch, info, sourceWidth: ctx.canvas.width, sourceHeight: ctx.canvas.height };
        win.cancelAnimationFrame(frame);
        if (jobs.length) paint(now);
    }
    return { restore, update, dispose() { restore(); reset(); } };
}

module.exports = { attachWorkspaceMotion, layout, transitions };

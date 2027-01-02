'use strict';

const clamp = t => Math.max(0, Math.min(1, t));
const ease = t => 1 - (1 - clamp(t)) ** 3;
const mix = (a, b, t) => a + (b - a) * t;
const css = n => '#' + n.toString(16).padStart(6, '0');
const noticeColors = new Set([0xd7c183, 0xe6a091, 0xff746c, 0x85e6bd]);
const rightIcons = new Set(['', '', '', '󰢮', '', '', '', '', '', '', '│']);
// The Codex mark can also occur inside the active window. Only treat it
// as a field boundary after a separator, never while locating the tab strip.
const dividerIcons = new Set([...rightIcons, '󸂀']);
const metricIcons = new Set(['', '󰢮', '', '']);
const bars = '▁▂▃▄▅▆▇█';

// Use actual xterm cell indices. Wide names, icons and truncated window
// lists cannot be measured reliably from JavaScript string lengths.
function statusParts(status) {
    const { cells, barBackground, sessionEnd } = status;
    if (!Number.isInteger(sessionEnd)) return null;
    const start = sessionEnd + 1;
    const prefix = cells.slice(start, start + 8).map(c => c.text).join('').includes(' PFX') ? 8 : 0;
    const tabs = start + prefix;
    let end = tabs;
    while (end < cells.length && cells[end].foreground !== undefined &&
        !rightIcons.has(cells[end].text)) end++;
    const dots = [], graphs = [], separators = [];
    let active;
    for (let i = tabs; i < end; i++) {
        const c = cells[i];
        if (c.thin && c.text === '') separators.push(i);
        if (c.text === '●' && noticeColors.has(c.foreground) && c.background === barBackground) {
            dots.push({ col: i, color: c.foreground });
        }
        if (active || !c.bold || !/^\d$/.test(c.text) || c.background === barBackground) continue;
        let left = i, right = i, id = '';
        while (left > tabs && cells[left - 1].background === c.background) left--;
        while (right < end && cells[right].background === c.background) right++;
        for (let k = i; k < right && /^\d$/.test(cells[k].text); k++) id += cells[k].text;
        if (cells[right]?.text === '') {
            active = { left: left - tabs, right: right + 1 - tabs, id, color: c.background };
        }
    }
    for (let i = end; i + 10 < cells.length; i++) {
        const icon = cells[i].text;
        if (icon !== '' && icon !== '󰢮') continue;
        const text = cells.slice(i + 1, i + 22).map(c => c.text || ' ').join('');
        const match = /^ (?:CPU |GPU )?([·\u2800-\u28ff▁▂▃▄▅▆▇█]{8,10}) +(\d{1,3})%/.exec(text);
        if (!match) continue;
        const col = i + 1 + match[0].indexOf(match[1]);
        const gpu = icon === '󰢮';
        const braille = /[\u2800-\u28ff]/.test(match[1]);
        const values = [];
        for (const [j, ch] of Array.from(match[1]).entries()) {
            if (ch === '·') {
                values.push(null);
                if (braille) values.push(null);
                continue;
            }
            const rgb = cells[col + j].foreground;
            const sample = (rgb >> 8 & 255) - 155;
            if (braille) {
                const earlier = gpu ? (rgb & 255) - 125 : (rgb >> 16) - 130;
                const bits = ch.charCodeAt(0) - 0x2800;
                const valid = (gpu ? rgb >> 16 === 0x62 : (rgb & 255) === 0x78) &&
                    earlier >= -1 && earlier <= 100 && sample >= 0;
                const level = mask => mask ? (mask.toString(2).split('1').length - 1) / 4 : null;
                values.push(valid ? (earlier < 0 ? null : earlier / 100) : level(bits & 0x47),
                    valid ? sample / 100 : level(bits & 0xb8));
            } else {
                // Existing remote sessions may still emit the older bar format.
                values.push(sample >= 0 && (rgb & 0xff00ff) === (gpu ? 0x6200ce : 0xa50078) ?
                    sample / 100 : bars.indexOf(ch) / 7);
            }
        }
        values[values.length - 1] = clamp(Number(match[2]) / 100);
        graphs.push({ icon, col, columns: match[1].length, values, color: gpu ? 0x62d6ce : 0xa5db78 });
    }
    const parts = { start, prefix, tabs, end, active, dots, graphs, separators, barBackground,
        nativeBackground: status.nativeBackground, transparent: status.transparent };
    return Object.assign(parts, details(cells, parts));
}

function liquid(from, to, elapsed) {
    const t = clamp(elapsed / 320);
    const forward = to.left > from.left;
    const fast = ease(t / 0.88);
    const slow = ease(Math.max(0, t - 0.12) / 0.88);
    return {
        left: mix(from.left, to.left, forward ? slow : fast),
        right: mix(from.right, to.right, forward ? fast : slow),
    };
}

function prefixWidth(from, to, elapsed) {
    const t = clamp(elapsed / 165);
    return mix(from, to, t === 1 ? 1 : 1 - Math.exp(-5.6 * t) * Math.cos(t * 7.2));
}

// Quantize positions in device pixels, including odd cell widths at 125%.
// Partial levels change brightness rather than drawing a fractional block.
function plot(ctx, graph, g, now, reserve = 0) {
    const { width: cw, height: h, scale } = g;
    const x = graph.col * cw, width = graph.columns * cw;
    const pitch = width / graph.values.length;
    const rows = Math.max(1, Math.min(5, Math.floor(h / (3.7 * scale))));
    const gap = Math.max(1, Math.round(scale));
    const unit = Math.max(1, Math.floor((h * 0.82 + gap) / rows));
    const size = Math.max(1, Math.min(Math.floor(pitch) - gap, unit - gap));
    const bottom = Math.round((h + (rows - 1) * unit + size) / 2);
    const progress = graph.from ? ease((now - graph.start) / 440) : 1;
    const shift = Math.round((1 - progress) * pitch);
    ctx.save();
    if (graph.bar !== undefined) {
        ctx.fillStyle = css(graph.bar);
        ctx.fillRect(x, 0, width, h);
    }
    ctx.beginPath();
    ctx.rect(x, 0, width - reserve * cw, h);
    ctx.clip();
    for (let i = shift ? -1 : 0; i < graph.values.length; i++) {
        const value = i < 0 ? graph.from.at(-graph.values.length) : graph.values[i];
        const left = x + shift + Math.round((i + 0.5) * pitch - size / 2);
        if (value == null) {
            // Mark empty history slots separately from a measured zero.
            ctx.fillStyle = css(graph.color);
            ctx.globalAlpha = 0.15;
            ctx.fillRect(left, bottom - 1, 1, 1);
            continue;
        }
        for (let row = 0; row < rows; row++) {
            const coverage = clamp(value * rows - row);
            if (!coverage && row) break;
            ctx.fillStyle = row === rows - 1 && value >= 0.9 ? '#ff8b78' :
                row / rows >= 0.6 && value >= 0.75 ? '#e8c67b' : css(graph.color);
            ctx.globalAlpha = coverage ? 0.46 + 0.54 * coverage : 0.22;
            ctx.fillRect(left, bottom - row * unit - size, size, size);
        }
    }
    ctx.restore();
}

const transitionMs = { rgb: 300, gradient: 620, window: 235, number: 210, shine: 850 };
const smooth = t => clamp(t) ** 2 * (3 - 2 * clamp(t));

function rgbMix(a, b, t) {
    if (a === undefined || b === undefined) return b ?? a;
    let value = 0;
    for (const shift of [16, 8, 0]) {
        value |= Math.round(mix((a >> shift) & 255, (b >> shift) & 255, clamp(t))) << shift;
    }
    return value;
}

// Reuse the rasterized icons and digits. Their transparent alpha mask keeps
// the highlights on the ink, including over translucent terminal profiles.
function codexMarkers(cells, start) {
    const col = cells.findIndex((cell, i) => i >= start && cell.text === '󸂀');
    if (col < 0) return [];
    const text = cells.slice(col + 1, col + 52).map(c => c.text || ' ').join('');
    const field = /^ (\d+|—)((?: [◆!✓▶]\d+)*)/.exec(text);
    if (!field) return [];
    const items = [{ first: col, length: 2 + field[1].length, mark: '󸂀', count: Number(field[1]) || 0 }];
    for (const match of field[0].matchAll(/([◆!✓▶])(\d+)/g)) {
        items.push({ first: col + 1 + match.index, length: match[0].length, mark: match[1], count: Number(match[2]) });
    }
    return items;
}

function drawCodexMotion(ctx, { g, parts, ink }, now) {
    const active = parts.codex.some(c => c.mark === '▶' || c.mark === '◆');
    let moving = false;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const item of parts.codex) {
        const logo = item.mark === '󸂀';
        const waiting = item.mark === '◆';
        const loop = waiting || item.mark === '▶' || (logo && active);
        const elapsed = now - item.start;
        if (!loop && !(elapsed >= 0 && elapsed < 1050)) continue;
        moving = true;
        for (let i = 0; i < item.length; i++) {
            if (logo && i === 1) continue;
            const phase = (now - i * 90) * 2 * Math.PI / (waiting ? 1350 : 2500);
            const wave = (1 - Math.cos(phase)) / 2;
            const sweep = Math.sin(Math.PI * clamp((elapsed - i * 100) / 720));
            ctx.globalAlpha = loop ? (logo ? .18 : .36) * (waiting ? wave ** 2 : wave) : .5 * sweep ** 2;
            const x = (item.first + i) * g.width;
            const pad = logo && !i ? Math.floor(g.width * .4) : 0;
            slice(ctx, ink.image, x - pad, x - pad, g.width + 2 * pad, g.height);
        }
    }
    ctx.restore();
    return moving;
}

function details(cells, parts) {
    const windows = [], numbers = [], dividers = [];
    for (let i = parts.tabs; i < parts.end; i++) {
        const c = cells[i];
        if (!/^\d$/.test(c.text) || cells[i - 1]?.text !== ' ') continue;
        const selected = c.bold && c.background !== parts.barBackground;
        if (selected && parts.active && i !== parts.tabs + parts.active.left + (parts.active.left ? 2 : 1)) continue;
        if (!selected && c.foreground !== 0x7f8d72) continue;
        let id = '';
        while (i < parts.end && /^\d$/.test(cells[i].text)) id += cells[i++].text;
        const left = selected && parts.active ? parts.active.left : i - id.length - 1 - parts.tabs;
        if (windows.length) windows.at(-1).right = left;
        windows.push({ id, left, right: parts.end - parts.tabs });
    }
    for (let i = parts.end; i < cells.length; i++) {
        const c = cells[i];
        if (c.text === '│' && cells[i-1]?.text === ' ' && cells[i+1]?.text === ' ' &&
            dividerIcons.has(cells[i+2]?.text)) dividers.push(i);
        if (!metricIcons.has(c.text)) continue;
        const text = cells.slice(i + 1, i + 22).map(s => s.text || ' ').join('');
        const m = /^ (?:(?:CPU|GPU|MEM|DSK) )?(?:[·\u2800-\u28ff▁▂▃▄▅▆▇█]{8,10} +)?(\d{1,3})%/.exec(text);
        if (!m || Number(m[1]) > 100) continue;
        const end = i + m[0].length;
        const chart = parts.graphs.find(graph => graph.icon === c.text);
        numbers.push({ icon: c.text, start: chart?.col ?? end - m[1].length, digits: m[1], end });
    }
    const accent = cells[0].background;
    return { windows, numbers, dividers, codex: codexMarkers(cells, parts.end), fields: projectFields(cells, parts.end, dividers),
        session: cells.slice(0, parts.start - 1).map(c => c.text).join(''),
        theme: { accent, bar: parts.barBackground, tab: parts.active?.color ?? parts.barBackground,
            badge: parts.prefix ? cells[parts.start].background : undefined } };
}

// Use window IDs, not the length of a label. Avoid treating a scrolled or
// truncated window list, renaming or renumbering as a create/close event.
function windowChange(prev, next) {
    if (!prev || prev.session !== next.session || !prev.windows.length || !next.windows.length) return null;
    const adding = next.windows.length > prev.windows.length;
    const [longer, shorter] = adding ? [next.windows, prev.windows] : [prev.windows, next.windows];
    if (longer.length !== shorter.length + 1 || longer[0].left !== 0 || shorter[0].left !== 0) return null;
    const index = longer.findIndex((item, i) => item.id !== shorter[i]?.id);
    if (shorter.some((item, i) => item.id !== longer[i < index ? i : i + 1].id)) return null;
    const item = longer[index];
    return { adding, item, index };
}

function themeAt(state, now) {
    const target = state.parts.theme;
    if (!state.theme) return target;
    const t = smooth((now - state.theme.start) / transitionMs.rgb);
    const slow = smooth((now - state.theme.start) / transitionMs.gradient);
    const from = state.theme.from;
    return { accent: rgbMix(from.accent, target.accent, t), tab: rgbMix(from.tab, target.tab, t),
        badge: rgbMix(from.badge, target.badge, t), bar: rgbMix(from.bar, target.bar, slow) };
}

// Icons can occupy up to 40% of the adjacent space on either side.
// Use the icon's colour for that ink, never a divider or segment colour.
function inkOwner(cells, col, side) {
    const cell = cells[col];
    if (cell.text !== ' ' && cell.text !== '') return col;
    const icon = cells[col + side];
    return icon?.icon && icon.background === cell.background ? col + side : col;
}

// Extract one row of native rasterized glyphs when the status actually changes.
// Separating coverage from RGB lets the same pixels sit on a changing gradient
// without resizing CJK names or painting the old background around icons.
function readInk(doc, source, top, g, parts, cells, previous) {
    const image = doc.createElement('canvas');
    image.width = source.width;
    image.height = g.height;
    const ctx = image.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, top, image.width, image.height, 0, 0, image.width, image.height);
    let pixels;
    try {
        pixels = ctx.getImageData(0, 0, image.width, image.height);
    } catch (error) {
        if (error.name === 'SecurityError') return null;
        throw error;
    }
    const data = pixels.data;
    const skip = new Set([...parts.dividers, ...parts.separators, ...parts.dots.map(d => d.col)]);
    for (const graph of parts.graphs) {
        for (let i = 0; i < graph.columns; i++) skip.add(graph.col + i);
    }
    const changes = [];
    const colors = cells.map(c => c.foreground);
    function extract(col, owner, first, last) {
        const cell = cells[owner];
        const fg = cell.foreground, bg = cell.background ?? parts.barBackground;
        const hide = cell.solid || skip.has(col) || skip.has(owner);
        const old = previous?.cells[owner];
        const prior = old?.text === cell.text ? previous.ink.colors[owner] : undefined;
        const tween = prior !== undefined && prior !== fg;
        const r = bg >> 16, green = bg >> 8 & 255, b = bg & 255;
        const dr = (fg >> 16) - r, dg = (fg >> 8 & 255) - green, db = (fg & 255) - b;
        const contrast = dr * dr + dg * dg + db * db;
        const indices = [];
        for (let y = 0; y < image.height; y++) {
            const margin = y < g.inset || y >= g.height - g.inset;
            for (let x = first; x < last; x++) {
                const i = 4 * (y * image.width + x);
                if (hide || margin || x < g.left) {
                    data[i+3] = 0;
                    continue;
                }
                if (parts.transparent && cell.background === parts.barBackground) {
                    // xterm already supplied glyph coverage on the transparent layer.
                    if (data[i+3] && tween) indices.push(i);
                    continue;
                }
                if (fg === undefined) {
                    // A terminal-default foreground has no RGB field.
                    if (data[i] === r && data[i+1] === green && data[i+2] === b) data[i+3] = 0;
                    continue;
                }
                const alpha = contrast ? clamp(((data[i] - r) * dr + (data[i+1] - green) * dg +
                    (data[i+2] - b) * db) / contrast) : 0;
                data[i+3] = Math.round(alpha * 255);
                if (!data[i+3]) continue;
                data[i] = fg >> 16;
                data[i+1] = fg >> 8 & 255;
                data[i+2] = fg & 255;
                if (tween) indices.push(i);
            }
        }
        if (indices.length) changes.push({ col: owner, indices, from: prior, to: fg });
    }
    for (let col = 0; col < cells.length; col++) {
        const first = col * g.width, last = Math.min(image.width, first + g.width);
        const left = inkOwner(cells, col, -1), right = inkOwner(cells, col, 1);
        if (left === right) extract(col, left, first, last);
        else {
            const mid = first + Math.floor(g.width / 2);
            extract(col, left, first, Math.min(mid, last));
            extract(col, right, mid, last);
        }
    }
    ctx.putImageData(pixels, 0, 0);
    return { image, colors, tint: changes.length ? t => {
        for (const { col, indices, from, to } of changes) {
            const rgb = rgbMix(from, to, t);
            colors[col] = rgb;
            for (const i of indices) {
                data[i] = rgb >> 16;
                data[i+1] = rgb >> 8 & 255;
                data[i+2] = rgb & 255;
            }
        }
        ctx.putImageData(pixels, 0, 0);
    } : null };
}

function segmentPath(ctx, left, right, notch, g) {
    const { width, height, inset } = g;
    const tip = Math.min(width, (right - left) / 2);
    ctx.beginPath();
    ctx.moveTo(left, inset);
    ctx.lineTo(right - tip, inset);
    ctx.lineTo(right, height / 2);
    ctx.lineTo(right - tip, height - inset);
    ctx.lineTo(left, height - inset);
    ctx.lineTo(left + Math.min(tip, notch), height / 2);
    ctx.closePath();
}

function segment(ctx, left, right, notch, color, g) {
    if (right <= left) return;
    segmentPath(ctx, left, right, notch, g);
    ctx.fillStyle = css(color);
    ctx.fill();
}

// The session or Prefix owns the first arrow cell. Nest the first tab
// around its tip, easing out the overlap as the selection slides away.
function tabBounds(x, right, origin, g) {
    const gap = Math.max(1, Math.round(g.scale * 1.5));
    const overlap = g.width * (1 - smooth((x - origin) / g.width)) *
        smooth((right - x) / (2 * g.width));
    const left = Math.round(x + gap - overlap);
    return { left, right: Math.max(left, Math.round(right - gap)) };
}

function activeSegment(ctx, bounds, theme, g, shine) {
    const { left, right } = bounds;
    if (right <= left) return;
    const { height: h, width: cw, inset } = g;
    const fill = ctx.createLinearGradient(0, inset, 0, h - inset);
    fill.addColorStop(0, rgbCss(theme.tab, theme.accent, 0.115));
    fill.addColorStop(1, rgbCss(theme.tab, theme.accent, 0.045));
    ctx.fillStyle = fill;
    segmentPath(ctx, left, right, cw, g);
    ctx.fill();
    if (shine <= 0 || shine >= 1 || right - left < 2 * cw) return;
    ctx.save();
    ctx.clip();
    const span = Math.min(cw * 6, (right - left) * 0.55);
    const center = mix(left - span - h, right + span + h, shine);
    const light = ctx.createLinearGradient(center - span, 0, center + span, span * 0.83);
    const tint = css(theme.accent);
    light.addColorStop(0, tint + '00');
    light.addColorStop(0.32, tint + '19');
    light.addColorStop(0.51, tint + '47');
    light.addColorStop(0.59, rgbCss(theme.accent, 0xffffff, 0.38) + '5c');
    light.addColorStop(0.72, tint + '20');
    light.addColorStop(1, tint + '00');
    ctx.fillStyle = light;
    ctx.fillRect(left, inset, right - left, h - 2 * inset);
    ctx.restore();
}

// Only separate two inactive labels. Fade the hairline out as the
// moving selection approaches so it never shows through the highlight.
function tabDivider(ctx, center, g, theme, highlight) {
    const distance = highlight ? Math.max(highlight.left - center, center - highlight.right) : g.width;
    if (distance <= 0) return;
    const weight = Math.max(1, Math.round(g.scale));
    // A short, quiet echo of the full-size Powerline slope.
    const half = (g.height - 2 * g.inset) / 2;
    const rise = half * 0.62;
    const run = g.width * 0.62;
    const top = g.height / 2 - rise;
    const line = ctx.createLinearGradient(0, top, 0, g.height - top);
    const tint = rgbCss(0xadb6b2, theme.accent, 0.24);
    line.addColorStop(0, tint + '00');
    line.addColorStop(0.5, tint + '85');
    line.addColorStop(1, tint + '00');
    ctx.save();
    ctx.globalAlpha *= smooth(distance / g.width);
    ctx.strokeStyle = line;
    ctx.lineWidth = weight;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(center - run / 2, top);
    ctx.lineTo(center + run / 2, g.height / 2);
    ctx.lineTo(center - run / 2, g.height - top);
    ctx.stroke();
    ctx.restore();
}

function slice(ctx, image, src, dst, width, height, y = 0) {
    if (width > 0) ctx.drawImage(image, src, 0, width, height, dst, y, width, height);
}

function drawTabs(ctx, state, theme, now, shine) {
    const { parts, ink, badge, prefix, tab, change, g } = state;
    const { width: cw, height: h } = g;
    const left = parts.start * cw;
    const shift = Math.round(Math.max(0, prefix ?
        prefixWidth(prefix.from, prefix.to, now - prefix.start) : parts.prefix) * cw);
    const origin = left + shift;
    const idx = parts.tabs * cw;
    const end = (parts.end - parts.tabs) * cw;
    const p = change ? smooth((now - change.start) / transitionMs.window) : 1;
    const added = change?.adding;
    const size = change ? Math.round((change.item.right - change.item.left) * cw * (1 - p)) : 0;
    const offset = added ? -size : size;
    const cut = change ? (parts.windows[change.index]?.left ?? end / cw) * cw : end;
    const active = tab ? liquid(tab.from, parts.active, now - tab.start) : parts.active;
    const notices = [];
    let highlight;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - cw, 0, (state.limit - parts.start + 1) * cw, h);
    ctx.clip();
    if (active) {
        const adjust = !tab && active.left * cw >= cut ? offset : 0;
        let x = origin + active.left * cw + adjust;
        let right = origin + active.right * cw + adjust;
        if (added && parts.active.id === change.item.id) {
            x = origin + cut;
            right = Math.max(x, origin + parts.active.right * cw - size);
        }
        highlight = tabBounds(x, right, origin, g);
        activeSegment(ctx, highlight, theme, g, shine);
    }
    if (change && !added && change.wasActive && size) {
        ctx.globalAlpha = 1 - p;
        activeSegment(ctx, tabBounds(origin + cut, origin + cut + size, origin, g), theme, g, 0);
        ctx.globalAlpha = 1;
    }
    if (badge && shift) {
        segment(ctx, left - cw, origin, 0, theme.badge ?? badge.color, g);
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, 0, shift, h);
        ctx.clip();
        slice(ctx, badge.image, badge.start * cw, origin - 8 * cw, 8 * cw, h);
        ctx.restore();
    }
    slice(ctx, ink.image, idx, origin, cut, h);
    if (change) {
        if (added) {
            const visible = (change.item.right - change.item.left) * cw - size;
            ctx.globalAlpha = p;
            slice(ctx, ink.image, idx + cut, origin + cut, visible, h);
            ctx.globalAlpha = 1;
            slice(ctx, ink.image, idx + change.item.right * cw, origin + cut + visible,
                end - change.item.right * cw, h);
        } else {
            ctx.globalAlpha = 1 - p;
            slice(ctx, change.image, change.source, origin + cut, size, h);
            ctx.globalAlpha = 1;
            slice(ctx, ink.image, idx + cut, origin + cut + size, end - cut, h);
        }
    }
    // Share offsets for notifications and dividers. A partially revealed
    // cell cannot draw beyond its own label during insertion or removal.
    function position(col) {
        const local = (col - parts.tabs) * cw;
        const inNew = added && local >= cut && local < change.item.right * cw;
        if (inNew && local + cw > change.item.right * cw - size) return null;
        const x = origin + local + (local >= cut && !inNew ? offset : 0);
        return x + cw <= state.limit * cw ? x : null;
    }
    for (const col of parts.separators) {
        const x = position(col);
        if (x !== null) tabDivider(ctx, x + cw / 2, g, theme, highlight);
    }
    for (const dot of parts.dots) {
        const x = position(dot.col);
        if (x !== null) notices.push({ x, color: dot.color });
    }
    ctx.restore();
    segment(ctx, g.left, left, 0, theme.accent, g);
    slice(ctx, ink.image, 0, 0, left, h);
    return notices;
}

// Keep the outgoing hundreds digit clear of a growing chart. Once it has
// rolled off the line the graph immediately reclaims the freed cells.
function reservedColumns(roll, now) {
    if (!roll) return 0;
    const extra = roll.from.digits.length - roll.to.digits.length;
    return extra > 0 && now - roll.start < transitionMs.number ? extra : 0;
}

// Keep all offsets in xterm cells, including the second cell of wide glyphs.
function projectFields(cells, start, dividers) {
    const fields = [];
    for (let i = start; i < cells.length; i++) {
        const icon = cells[i].text;
        if ((icon !== '' && icon !== '') || cells[i+1]?.text !== ' ') continue;
        const kind = icon === '' ? 'path' : 'branch';
        const left = i + 2;
        let right = (dividers.find(col => col > i) ?? cells.length + 1) - 1;
        if (kind === 'branch') {
            right = left;
            while (right < cells.length && cells[right].text !== ' ') right++;
        }
        if (right > left) {
            const text = cells.slice(left, right).map(c => c.text).join('');
            fields.push({ kind, left, right, text });
            i = right - 1;
        }
    }
    return fields;
}

function projectChanges(previous, parts, now) {
    const changes = [];
    for (const to of parts.fields) {
        const from = previous.parts.fields.find(f => f.kind === to.kind);
        if (!from) continue;
        if (from.text === to.text) {
            const pending = previous.moves.find(m => m.to.kind === to.kind);
            if (pending) changes.push({ ...pending, to });
            continue;
        }
        // Changing the available width or a Git counter can shorten a label.
        const path = to.kind === 'path';
        if (path && from.text.split(' › ').at(-1) === to.text.split(' › ').at(-1) &&
            (from.text.includes('…') || to.text.includes('…'))) continue;
        const clipped = (a, b) => (a.startsWith('…') && b.endsWith(a.slice(1))) ||
            (a.endsWith('…') && b.startsWith(a.slice(0, -1)));
        if (clipped(from.text, to.text) || clipped(to.text, from.text)) continue;
        const up = path && from.text.startsWith(to.text + ' › ');
        changes.push({ from, to, image: previous.ink.image, start: now, up,
            duration: path ? (up ? 160 : 180) : 220 });
    }
    return changes;
}

function drawProject(ctx, state, now, start) {
    const { width: cw, height: h } = state.g;
    for (const move of state.moves) {
        const { from, to, image, up } = move;
        const t = smooth((now - move.start) / move.duration);
        const x = to.left * cw, w = (to.right - to.left) * cw;
        const oldWidth = (from.right - from.left) * cw;
        slice(ctx, state.ink.image, start, start, x - start, h);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, 0, w, h);
        ctx.clip();
        if (to.kind === 'branch') {
            const y = Math.round(t * h);
            slice(ctx, image, from.left * cw, x, oldWidth, h, -y);
            slice(ctx, state.ink.image, x, x, w, h, h - y);
        } else {
            const dx = (up ? -1 : 1) * Math.min(2 * cw, w / 3);
            ctx.globalAlpha = 1 - t;
            slice(ctx, image, from.left * cw, x - Math.round(t * dx), oldWidth, h);
            ctx.globalAlpha = t;
            slice(ctx, state.ink.image, x, x + Math.round((1 - t) * dx), w, h);
        }
        ctx.restore();
        start = x + w;
    }
    return start;
}

function drawMetrics(ctx, state, now) {
    const { g, ink, parts, rolls } = state;
    const { width: cw, height: h } = g;
    let start = drawProject(ctx, state, now, parts.end * cw);
    for (const roll of rolls) {
        const { from, to, image } = roll;
        const direction = Number(to.digits) > Number(from.digits) ? -1 : 1;
        const t = smooth((now - roll.start) / transitionMs.number);
        const offset = direction * Math.round(t * h);
        for (let j = Math.max(to.digits.length, from.digits.length) - 1; j >= 0; j--) {
            const a = from.digits.at(-1 - j), b = to.digits.at(-1 - j);
            if (a === b) continue;
            const x = (to.end - 1 - j) * cw;
            if (x < start || x < to.start * cw) continue;
            slice(ctx, ink.image, start, start, x - start, h);
            if (a) slice(ctx, image, (from.end - 1 - j) * cw, x, cw, h, offset);
            if (b) slice(ctx, ink.image, x, x, cw, h, offset - direction * h);
            start = x + cw;
        }
    }
    slice(ctx, ink.image, start, start, ink.image.width - start, h);
}

function drawBase(ctx, state, theme) {
    const { g, parts } = state;
    const width = ctx.canvas.width;
    ctx.clearRect(0, 0, width, g.height);
    if (!parts.nativeBackground) {
        // Backwards compatibility for sessions with an explicit status colour.
        ctx.fillStyle = css(theme.bar);
        ctx.fillRect(0, 0, width, g.height);
    }
    for (const col of parts.dividers) {
        const line = ctx.createLinearGradient(0, 0, 0, g.height);
        const tint = rgbCss(theme.bar, theme.accent, 0.55);
        line.addColorStop(0, 'transparent');
        line.addColorStop(0.5, tint);
        line.addColorStop(1, 'transparent');
        const weight = Math.max(1, Math.round(g.scale));
        ctx.fillStyle = line;
        ctx.fillRect(Math.round((col + 0.5) * g.width - weight / 2), 0, weight, g.height);
    }
}

function rgbCss(from, to, t) {
    return css(rgbMix(from, to, t));
}

function attachStatusMotion(term, settings = {}) {
    const doc = term.element?.ownerDocument, win = doc?.defaultView;
    if (!win || settings.enabled === false || settings.statusMotion === false) return;
    const media = win.matchMedia('(prefers-reduced-motion: reduce)');
    const events = new win.AbortController();
    let canvas, frame, timer, state, key, shineAt = Infinity;

    function cancel() {
        win.cancelAnimationFrame(frame);
        win.clearTimeout(timer);
        frame = timer = undefined;
    }
    // The animated row replaces the native glyphs. Clip only that strip,
    // keeping the unmodified raster available to readInk and pane animations.
    let clippedSource, originalClip;
    function restoreSource() {
        if (clippedSource) clippedSource.style.clipPath = originalClip;
        clippedSource = undefined;
    }
    function reset() {
        cancel();
        restoreSource();
        canvas?.remove();
        canvas = state = key = undefined;
        shineAt = Infinity;
    }
    function draw(now) {
        frame = undefined;
        if (!canvas?.isConnected || doc.hidden || !canvas.parentElement.clientWidth) return;
        const ctx = canvas.getContext('2d');
        const { g, parts, graphs } = state;
        const animated = !media.matches;
        for (const [name, ms] of [['tab',320], ['prefix',165], ['change',transitionMs.window],
            ['theme',transitionMs.gradient]]) {
            if (!animated || now - state[name]?.start >= ms) state[name] = null;
        }
        state.moves = state.moves.filter(m => animated && now - m.start < m.duration);
        state.rolls = state.rolls.filter(r => animated && now - r.start < transitionMs.number);
        if (state.ink.tint) {
            const progress = animated ? smooth((now - state.inkStart) / transitionMs.rgb) : 1;
            state.ink.tint(progress);
            if (progress === 1) state.ink.tint = null;
        }
        if (!state.prefix && !parts.prefix) state.badge = null;
        const busy = state.tab || state.prefix || state.change || state.theme;
        if (shineAt + transitionMs.shine <= now) shineAt = now + 7200;
        const shine = animated && !busy ? clamp((now - shineAt) / transitionMs.shine) : 0;
        const theme = themeAt(state, now);
        drawBase(ctx, state, theme);
        const dots = drawTabs(ctx, state, theme, now, shine);
        drawMetrics(ctx, state, now);
        for (const graph of graphs) {
            const roll = state.rolls.find(r => r.to.icon === graph.icon);
            plot(ctx, graph, g, animated ? now : Infinity, reservedColumns(roll, now));
        }
        for (const dot of dots) {
            const x = dot.x + g.width / 2, y = g.height / 2;
            const wave = animated ? (1 + Math.cos(now * Math.PI / 950)) / 2 : 0;
            ctx.fillStyle = css(dot.color);
            ctx.globalAlpha = wave * 0.24;
            ctx.beginPath();
            ctx.arc(x, y, 4.1 * g.scale, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.beginPath();
            ctx.arc(x, y, (2.15 + wave * 0.5) * g.scale, 0, Math.PI * 2);
            ctx.fill();
        }
        if (!animated) return;
        const codexMoving = drawCodexMotion(ctx, state, now);
        if (busy || state.ink.tint || state.moves.length || state.rolls.length || shine > 0 ||
            graphs.some(graph => graph.from && now - graph.start < 440)) {
            frame = win.requestAnimationFrame(draw);
        } else if (parts.dots.length || codexMoving || parts.active) {
            // Idle bars sleep between glints; notification breathing runs at 20 Hz.
            timer = win.setTimeout(redraw, parts.dots.length || codexMoving ? 50 : Math.max(16, shineAt - now));
        }
    }

    function update(source, status, shift) {
        const g = status?.geometry;
        if (!g || status.sessionEnd === undefined || doc.hidden || !source.parentElement) return reset();
        const top = g.top - shift;
        const signature = [source.width, source.height, top, g.width, g.height, status.nativeBackground, status.transparent,
            ...status.cells.map(c => c.text + ':' + c.background + ':' + c.foreground + ':' + Number(c.bold))].join('|');
        if (signature === key && canvas?.parentElement === source.parentElement && (!status.nativeBackground || clippedSource === source)) {
            if (frame === undefined && timer === undefined && !media.matches) redraw();
            return;
        }
        const parts = statusParts(status);
        if (!parts) return reset();
        const now = win.performance.now();
        if (!canvas || canvas.width !== source.width || canvas.height !== g.height ||
            canvas.parentElement !== source.parentElement || state.g.top - state.shift !== top) {
            reset();
            canvas = doc.createElement('canvas');
            canvas.className = 'kael-status-motion';
            canvas.width = source.width;
            canvas.height = g.height;
            canvas.style.cssText = `position:absolute;pointer-events:none;z-index:8;left:0;width:100%;top:var(--kael-footer-top, ${100 * top / source.height}%);height:${100 * g.height / source.height}%`;
            canvas.setAttribute('aria-hidden', 'true');
            if (!canvas.getContext('2d')) return reset();
            source.parentElement.appendChild(canvas);
        }
        key = signature;
        const previous = state;
        const last = previous?.parts;
        const animated = last && last.session === parts.session && !media.matches;
        const themeChanged = animated && (parts.theme.accent !== last.theme.accent ||
            parts.theme.bar !== last.theme.bar || parts.theme.tab !== last.theme.tab);
        const ink = readInk(doc, source, top, g, parts, status.cells, animated ? previous : null);
        if (!ink) return reset();
        const next = { parts, g, shift, ink, inkStart: now, cells: status.cells, rolls: [], moves: [], limit: parts.end };
        if (animated) {
            for (const item of parts.codex) {
                const old = last.codex.find(c => c.mark === item.mark);
                item.start = item.count > (old?.count || 0) ? now : old?.start;
            }
            next.moves = projectChanges(previous, parts, now);
            next.tab = previous.tab;
            next.prefix = previous.prefix;
            next.theme = themeChanged ? { from: themeAt(previous, now), start: now } : previous.theme;
            if (parts.active && last.active && last.active.id !== parts.active.id) {
                const from = next.tab ? liquid(next.tab.from, last.active, now - next.tab.start) : last.active;
                next.tab = { from, start: now };
            } else if (!parts.active || !last.active) next.tab = null;
            if (parts.prefix !== last.prefix) {
                const from = next.prefix ? prefixWidth(next.prefix.from, next.prefix.to, now - next.prefix.start) : last.prefix;
                next.prefix = { from, to: parts.prefix, start: now };
            }
            const change = windowChange(last, parts);
            if (change) {
                if (change.item.id === (change.adding ? parts : last).active?.id) next.tab = null;
                next.change = { ...change, start: now, image: previous.ink.image,
                    wasActive: change.item.id === last.active?.id,
                    source: (last.tabs + change.item.left) * g.width };
            } else if (previous.change && parts.windows.map(w => w.id).join() === last.windows.map(w => w.id).join()) {
                const prior = previous.change;
                next.change = prior.adding ? { ...prior, item: parts.windows[prior.index] } : prior;
            }
            const right = status.cells.findIndex((c, i) => i >= parts.end && c.text.trim());
            next.limit = Math.min(right < 0 ? status.cells.length : right,
                Math.max(parts.end, last.end, next.change || next.prefix ? previous.limit - 1 : 0) + 1);
            for (const to of parts.numbers) {
                const from = last.numbers.find(n => n.icon === to.icon);
                if (!from) continue;
                if (from.digits !== to.digits) {
                    next.rolls.push({ from, to, image: previous.ink.image, start: now });
                } else {
                    const pending = previous.rolls.find(r => r.to.icon === to.icon);
                    if (pending) next.rolls.push({ ...pending, to });
                }
            }
        }
        next.badge = parts.prefix ? { image: ink.image, start: parts.start, color: parts.theme.badge } :
            next.prefix ? previous?.badge : null;
        next.graphs = parts.graphs.map(graph => {
            const prev = previous?.graphs.find(p => p.icon === graph.icon);
            if (prev && prev.columns === graph.columns && prev.key === graph.values.join(',')) return { ...prev, col: graph.col };
            return { ...graph, key: graph.values.join(','),
                from: prev?.values.length === graph.values.length ? prev.values : null, start: now };
        });
        if (!animated || last.active?.id !== parts.active?.id || next.change || next.prefix) shineAt = now + 4800;
        restoreSource();
        if (parts.nativeBackground) {
            clippedSource = source;
            originalClip = source.style.clipPath;
            source.style.clipPath = 'inset(0 0 ' + (100 * (source.height - top) / source.height) + '% 0)';
        }
        canvas.style.backgroundColor = parts.nativeBackground && !parts.transparent ?
            css(parts.barBackground) : 'transparent';
        state = next;
        cancel();
        draw(now);
    }
    function redraw() {
        cancel();
        if (state && !doc.hidden) draw(win.performance.now());
    }
    media.addEventListener('change', redraw, { signal: events.signal });
    doc.addEventListener('visibilitychange', redraw, { signal: events.signal });
    const resize = term.onResize(reset);
    const buffer = term.buffer.onBufferChange(reset);
    return { update, reset, dispose() { reset(); resize.dispose(); buffer.dispose(); events.abort(); } };
}

module.exports = { drawCodexMotion, projectChanges, drawProject, tabBounds, inkOwner, statusParts, liquid, prefixWidth, plot, attachStatusMotion, rgbMix, windowChange, themeAt, reservedColumns };

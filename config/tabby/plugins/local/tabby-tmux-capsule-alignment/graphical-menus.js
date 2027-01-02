'use strict';

const { backdropColor, backdropFilter } = require('./backdrop');
const { drawReferenceIcon } = require('./gitoui-icons');

const gitIcons = new Set('↶⇄↩↑↓✓⎇');
const paneIcons = {
    'Horizontal Split': 'M1.5 2.5H14.5V13.5H1.5Z M8 2.5V13.5',
    'Vertical Split': 'M1.5 2.5H14.5V13.5H1.5Z M1.5 8H14.5',
    'Float': 'M4.5 4.5H14.5V13.5H4.5Z M2 10V2H11',
    'Tile': 'M1.5 2H6.5V14H1.5Z M9.5 2H14.5V7H9.5Z M9.5 10H14.5V14H9.5Z',
    'Zoom': 'M2 6V2H6 M10 2H14V6 M14 10V14H10 M6 14H2V10',
    'Unzoom': 'M2 6H6V2 M10 2V6H14 M14 10H10V14 M6 14V10H2',
    'Move': 'M8 1V15 M5.5 3.5L8 1L10.5 3.5 M5.5 12.5L8 15L10.5 12.5 M1 8H15 M3.5 5.5L1 8L3.5 10.5 M12.5 5.5L15 8L12.5 10.5',
    'Move & Resize': 'M2 9V14H7 M9 2H14V7 M2 14L14 2',
    'Kill Pane': 'M3 3L13 13 M13 3L3 13',
    'Mark': 'M3.5 2H12.5V14L8 10.5L3.5 14Z',
    'Unmark': 'M3.5 2H12.5V14L8 10.5L3.5 14Z M6 5L10 8 M10 5L6 8',
    'Search': 'M11.5 6.5A5 5 0 1 1 1.5 6.5A5 5 0 1 1 11.5 6.5 M10 10L14.5 14.5',
    'Type': 'M2.5 5V2.5H13.5V5 M8 2.5V13.5 M5 13.5H11',
};
const rgb = color => '#' + color.toString(16).padStart(6, '0');
const clamp = (value, a, b) => Math.max(a, Math.min(b, value));

// Read only the validated frame's interior. A wide character has an empty
// continuation cell. xterm's erase runs have width but no character data.
function menuModel(term, box, layout) {
    const { left, top, right, bottom, start, end, dividers } = box;
    const buffer = term.buffer.active;
    const line = y => buffer.getLine(buffer.viewportY + y);
    const titleText = line(top).translateToString(true, start, end).trim();
    const title = titleText === '▲' ? '' : titleText;
    const rows = [], cell = buffer.getNullCell();
    let selected, git = titleText === '▲' || box.marker !== undefined;
    for (let y = top + 1; y < bottom; y++) {
        if (dividers.includes(y)) { rows.push({ y, divider: true }); continue; }
        const row = line(y);
        const entries = [];
        let disabled = false, active = false;
        for (let x = left + 1; x < right; x++) {
            const c = row.getCell(x, cell);
            if (!c?.getWidth()) continue;
            // An unrelated cell (for example a menu being uncovered by
            // another pane) must never become a clickable menu item.
            if (!c.isBgRGB() || c.getBgColor() !== 0x18212a || c.isInverse() || c.isInvisible()) return;
            const text = c.getChars() || ' ';
            const fg = c.isFgRGB() ? c.getFgColor() : 0xdce5d3;
            const bold = !!c.isBold();
            active ||= bold && fg === 0xb1e969;
            if (text.trim()) disabled ||= !!c.isDim() || fg === 0x778070;
            entries.push({ x, text, fg, bold });
        }
        const first = entries.find(e => e.text.trim());
        if (!first) return;
        let icon;
        if (first.x === left + 2 && first.bold && gitIcons.has(first.text)) {
            icon = first.text;
            first.text = ' ';
            git = true;
        }
        const full = entries.map(e => e.text).join('');
        const hotkey = /\s+\(([^()\s]{1,12})\)\s*$/u.exec(full);
        const text = full.slice(0, hotkey?.index).trim();
        if (!text) return;
        const labelStart = full.indexOf(text), labelEnd = labelStart + text.length;
        const runs = [];
        let offset = 0;
        for (const item of entries) {
            const from = offset;
            offset += item.text.length;
            if (from < labelStart || from >= labelEnd) continue;
            const last = runs.at(-1);
            if (last && last.fg === item.fg && last.bold === item.bold) last.text += item.text;
            else runs.push({ text: item.text, fg: item.fg, bold: item.bold });
        }
        const shortcut = hotkey?.[1].replace(/^C-/, 'Ctrl+').replace(/^M-/, 'Alt+');
        const submenu = /^(?:Move|Move & Resize)$/.test(text);
        rows.push({ y, text, runs, icon, ink: first.fg, shortcut, submenu, disabled });
        if (active && !disabled) selected = y;
    }
    // An untitled Gitoui pane menu can have only Float and Zoom. New tmux
    // servers also indicate whether the server itself owns the overlay.
    const fromGit = !title && (git || !layout?.tmuxOverlay || !!layout.modal);
    return { title, rows, selected, fromGit, above: titleText === '▲', below: box.marker !== undefined };
}

function menuGeometry(box, model, metrics, limits, parent, anchor) {
    const { w, h, scale } = metrics;
    const px = v => Math.max(1, Math.round(v * scale));
    const pad = px(5), compact = Math.min(h, Math.max(px(20), Math.round(1.48 * metrics.font)));
    const header = model.title ? compact + px(5) : model.above ? px(10) : 0;
    const footer = pad + (model.below ? px(10) : 0);
    const dividers = model.rows.filter(row => row.divider).length;
    const items = model.rows.length - dividers;
    if (!items) return;
    // Add two CSS pixels on each side of an item when there is room.
    // Short viewports keep the compact pitch instead of losing the menu.
    const available = limits.bottom - limits.top - pad - header - footer;
    const divider = Math.min(h, px(7));
    const line = Math.min(compact + px(4), Math.floor((available - dividers * divider) / items));
    if (line < compact) return;
    let height = pad + header;
    const rows = model.rows.map(row => {
        const size = row.divider ? divider : line;
        const top = height;
        height += size;
        return { ...row, top, size };
    });
    height += footer;
    const width = Math.min(limits.width, Math.max(px(156), Math.ceil(metrics.needed)));
    if (height > limits.bottom - limits.top || width < 8 * w) return;
    const gridLeft = box.left * w, gridTop = box.top * h;
    const gridRight = (box.right + 1) * w, gridBottom = (box.bottom + 1) * h;
    const openAbove = box.selected?.row === box.bottom ||
        (!box.selected && gridBottom + h >= limits.bottom);
    let x = model.fromGit ? gridLeft : Math.round((gridLeft + gridRight - width) / 2);
    let y = openAbove ? gridBottom - height : gridTop;
    if (anchor) {
        // Use the pointer in canvas pixels, independent of tmux's cell-sized frame.
        x = anchor.x + width <= limits.width ? anchor.x : anchor.x - width;
        y = anchor.y + height <= limits.bottom ? anchor.y : anchor.y - height;
    } else if (parent) {
        const start = parent.x + parent.width + px(4);
        x = start + width <= limits.width ? start : parent.x - width - px(4);
        y = parent.y + parent.item - pad;
    }
    x = clamp(x, 0, limits.width - width);
    y = clamp(y, limits.top, limits.bottom - height);
    return { x, y, width, height, rows, pad, header, line };
}

// Keep native commands, hotkeys and disabled states with the program. The
// graphical layer only maps hit positions to existing rows. Padding, title
// and the part of the old terminal rectangle now visible are outside hits.
function hitRow(panel, x, y) {
    const { x: left, y: top, width, height, rows, pad } = panel;
    if (x < left || x >= left + width || y < top || y >= top + height) return;
    if (x >= left + pad && x < left + width - pad) {
        const row = rows.find(r => y >= top + r.top && y < top + r.top + r.size);
        if (row && !row.divider) return row.y;
    }
    return panel.box.top;
}

function iconFor(row) {
    if (row.icon) return row.icon;
    if (/^Copy\b/.test(row.text)) return '';
    if (/^Swap\b/.test(row.text)) return '⇄';
    if (/^Respawn\b/.test(row.text)) return '↶';
    return Object.hasOwn(paneIcons, row.text) ? row.text : row.text.split(' ')[0];
}

function drawIcon(ctx, row, x, y, size, ink, Path) {
    const name = iconFor(row);
    if (gitIcons.has(name)) return drawReferenceIcon(ctx, name, x, y, size, ink);
    if (!Path || !Object.hasOwn(paneIcons, name)) return;
    ctx.save();
    ctx.translate(x - size / 2, y - size / 2);
    ctx.scale(size / 16, size / 16);
    ctx.strokeStyle = ink;
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.lineWidth = 1.5;
    ctx.stroke(new Path(paneIcons[name]));
    ctx.restore();
}

const paneTitle = /^([0-9]+ · .+? · )([/~…].*)$/u;
let graphemes;

// tmux bounds the source in cells. Keep complete trailing directories
// within the measured pixel width, dropping any cut-off parent name.
function fitTitle(ctx, title, width) {
    const match = paneTitle.exec(title);
    if (!match) return title;
    const [, prefix, path] = match;
    const fits = text => ctx.measureText(text).width <= width;
    if (!path.startsWith('…') && fits(title)) return title;
    for (let slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1)) {
        const suffix = prefix + '…' + path.slice(slash);
        if (fits(suffix)) return suffix;
    }
    // A single long directory can exceed the remaining width by itself.
    // Never split emoji, combining marks or a surrogate pair.
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/^…/u, '');
    graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    let result = prefix + '…';
    for (const { index } of Array.from(graphemes.segment(name)).reverse()) {
        const candidate = prefix + '…' + name.slice(index);
        if (!fits(candidate)) break;
        result = candidate;
    }
    return result;
}

function measure(ctx, model, layer, metrics) {
    const { scale, font } = metrics;
    const regular = layer._getFont(false, false), bold = layer._getFont(true, false);
    const small = regular.replace(/[\d.]+px/, Math.round(font * 0.83) + 'px');
    const px = v => Math.round(scale * v);
    const icons = model.rows.some(r => !r.divider &&
        (gitIcons.has(iconFor(r)) || Object.hasOwn(paneIcons, iconFor(r))));
    const gutter = icons ? px(23) : 0;
    ctx.font = regular;
    // A deep path should not stretch the entire menu to the window width.
    const titleWidth = ctx.measureText(model.title).width;
    let needed = (paneTitle.test(model.title) ? Math.min(titleWidth, 32 * metrics.w) : titleWidth) + px(26);
    for (const row of model.rows) {
        if (row.divider) continue;
        ctx.font = small;
        row.badge = row.shortcut ? Math.ceil(ctx.measureText(row.shortcut).width) + px(12) : 0;
        ctx.font = bold;
        needed = Math.max(needed, ctx.measureText(row.text).width + px(26) + gutter +
            (row.badge ? row.badge + px(19) : row.submenu ? px(24) : 0));
    }
    return { ...metrics, regular, bold, small, gutter, needed };
}

function drawMenu(panel, previous, t) {
    const { ctx, width, height, rows, pad, header, model, metrics, Path } = panel;
    const { stroke, scale, font, regular, bold, small, gutter } = metrics;
    const px = v => Math.round(v * scale);
    const ink = '#dce5d3', accent = '#b1e969';
    function shape(x, y, w, h, radius) {
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, radius);
    }
    ctx.clearRect(0, 0, width, height);
    shape(stroke / 2, stroke / 2, width - stroke, height - stroke, px(7));
    ctx.fillStyle = panel.background;
    ctx.fill();
    ctx.lineWidth = stroke;
    ctx.strokeStyle = '#4a5448';
    ctx.stroke();
    ctx.textBaseline = 'middle';
    const left = px(12), right = width - left;
    function arrow(x, y, dy) {
        ctx.beginPath();
        ctx.moveTo(x - px(3), y - dy);
        ctx.lineTo(x, y + dy);
        ctx.lineTo(x + px(3), y - dy);
        ctx.strokeStyle = '#a5bb8b';
        ctx.stroke();
    }
    if (model.title) {
        ctx.font = regular;
        ctx.fillStyle = '#a5bb8b';
        ctx.fillText(model.title, left, pad + Math.round((header - px(3)) / 2), right - left);
        ctx.fillStyle = '#39413b';
        ctx.fillRect(left, pad + header - px(3), right - left, stroke);
    }
    if (model.above) arrow(width / 2, pad + px(4), -px(2));
    if (model.below) arrow(width / 2, height - pad - px(4), px(2));
    for (const row of rows) {
        const center = row.top + Math.round(row.size / 2);
        if (row.divider) {
            ctx.fillStyle = '#39413b';
            ctx.fillRect(left, center, right - left, stroke);
            continue;
        }
        const active = row.y === model.selected;
        const amount = active ? t : row.y === previous ? 1 - t : 0;
        if (amount) {
            ctx.fillStyle = 'rgba(177,233,105,' + (amount * 0.17) + ')';
            shape(pad, row.top, width - 2 * pad, row.size, px(4));
            ctx.fill();
        }
        const badgeLeft = right - row.badge;
        const danger = row.text === 'Kill Pane' || row.text.startsWith('删除');
        const normal = row.disabled ? '#80867e' : danger ? '#ff938d' : active ? accent : ink;
        if (gutter) drawIcon(ctx, row, left + px(7), center, Math.min(px(15), row.size - px(3)),
            row.icon ? rgb(row.ink) : danger || active || row.disabled ? normal : '#b0bea5', Path);
        let x = left + gutter;
        const end = badgeLeft - (row.badge ? px(10) : row.submenu ? px(15) : 0);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, row.top, end - x, row.size);
        ctx.clip();
        for (const run of row.runs) {
            ctx.font = active || run.bold ? bold : regular;
            ctx.fillStyle = !row.disabled && !danger && run.fg !== 0xdce5d3 && run.fg !== 0xb1e969 ?
                rgb(run.fg) : normal;
            ctx.fillText(run.text, x, center);
            x += ctx.measureText(run.text).width;
        }
        ctx.restore();
        if (row.shortcut) {
            const bh = Math.min(Math.round(font + px(2)), row.size - px(3));
            ctx.fillStyle = active ? 'rgba(177,233,105,0.11)' : 'rgba(195,209,200,0.08)';
            shape(badgeLeft, center - Math.floor(bh / 2), row.badge, bh, px(4));
            ctx.fill();
            ctx.font = small;
            ctx.fillStyle = active ? accent : '#acb9ad';
            ctx.fillText(row.shortcut, badgeLeft + px(6), center);
        } else if (row.submenu) {
            ctx.save();
            ctx.translate(right - px(4), center);
            ctx.rotate(-Math.PI / 2);
            arrow(0, 0, px(2));
            ctx.restore();
        }
    }
}

function attachGraphicalMenus(term, settings) {
    const core = term._core;
    const screen = core?.screenElement, mouse = core?._mouseService;
    const win = screen?.ownerDocument?.defaultView;
    const report = mouse?.getMouseReportCoords;
    if (settings?.graphicalMenus === false || !win || !report || !screen.appendChild) return;
    // Only the backdrop is translucent. Keep text, icons and shortcuts
    // at full contrast, even when xterm has a separate Sixel layer.
    const background = backdropColor(settings);
    const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
    const panels = new Map();
    const key = box => [box.left, box.top, box.right, box.bottom].join('/');
    let parent, pendingClick;
    const mapMouse = function (event, element, ...args) {
        const pos = report.call(this, event, element, ...args);
        if (!pos || element !== screen) return pos;
        if (event.type === 'mousedown') {
            pendingClick = event.button === 2 && (!panels.size || [...panels.values()].some(p => p.model.fromGit))
                ? { x: pos.x, y: pos.y, time: win.performance.now() } : undefined;
        }
        if (!panels.size) return pos;
        let hit;
        for (const panel of panels.values()) {
            const { box, css } = panel;
            // A second right-click in Gitoui moves the popup. Preserve the
            // actual click position, including in the old rectangle.
            if (panel.model.fromGit && event.button === 2) continue;
            const target = hitRow(panel, pos.x * panel.metrics.w / css.width, pos.y * panel.metrics.h / css.height);
            if (target === undefined && (pos.col < box.left || pos.col > box.right ||
                pos.row < box.top || pos.row > box.bottom)) continue;
            const row = target ?? box.top;
            const col = clamp(pos.col, box.left + 1, box.right - 1);
            hit = { col, row, x: Math.floor((col + 0.5) * css.width), y: Math.floor((row + 0.5) * css.height) };
            if (target !== undefined) break;
        }
        return hit ?? pos;
    };
    mouse.getMouseReportCoords = mapMouse;

    function remove(id) {
        const panel = panels.get(id);
        if (!panel) return;
        // tmux replaces the parent with the submenu. Start the anchor
        // timeout here so a long hover still opens beside the parent.
        const item = panel.rows.find(r => r.submenu && r.y === panel.model.selected);
        if (item) parent = { x: panel.x, y: panel.y, width: panel.width,
            item: item.top, title: item.text, time: win.performance.now() };
        if (panel.frame != null) win.cancelAnimationFrame(panel.frame);
        panel.canvas.remove();
        panels.delete(id);
    }
    function reset() {
        for (const id of panels.keys()) remove(id);
        parent = pendingClick = undefined;
    }
    function retain(boxes) {
        for (const id of panels.keys()) {
            if (!boxes.some(box => box.menu && box.behind && key(box) === id)) remove(id);
        }
    }
    function show(layer, box, dimensions, metrics, layout) {
        if (!box.menu || !box.behind || !layer._getFont) return false;
        const id = key(box);
        const model = menuModel(term, box, layout);
        if (!model) { remove(id); return false; }
        const { w, h } = metrics;
        const css = dimensions.css.cell;
        const limits = { width: w * term.cols, top: layout?.bottom ?? 0,
            bottom: layout?.footer ?? h * term.rows };
        let panel = panels.get(id);
        const now = win.performance.now();
        let anchor = panel?.anchor;
        if (pendingClick && (!panel || model.fromGit)) {
            if (now - pendingClick.time < 1250) {
                anchor = { x: Math.round(pendingClick.x * w / css.width),
                    y: Math.round(pendingClick.y * h / css.height) };
                parent = undefined;
            }
            pendingClick = undefined;
        }
        const signature = JSON.stringify([model, limits, anchor, layer._getFont(false, false), css.width, css.height]);
        if (signature === panel?.signature) return true;
        const canvas = panel?.canvas ?? screen.ownerDocument.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        const size = Number.parseFloat(layer._getFont(false, false).match(/[\d.]+(?=px)/)?.[0]);
        const font = size > 0 ? size : 0.6 * h;
        const measured = measure(ctx, model, layer, { ...metrics, font });
        const adjacent = panel?.adjacent ?? (parent?.title === model.title && now - parent.time < 1250 ? parent : null);
        const geometry = menuGeometry(box, model, measured, limits, adjacent, anchor);
        if (!geometry) { remove(id); return false; }
        const { width, height, x, y, rows } = geometry;
        ctx.font = measured.regular;
        model.title = fitTitle(ctx, model.title, width - Math.round(26 * metrics.scale));
        const previous = panel?.model.selected;
        if (panel?.frame != null) win.cancelAnimationFrame(panel.frame);
        const animate = panel && previous !== model.selected && !reduced?.matches && settings?.enabled !== false;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        canvas.className = 'kael-graphical-menu';
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:14;border-radius:7px;' +
            'backdrop-filter:' + backdropFilter + ';box-shadow:0 6px 19px rgba(0,0,0,.32),0 1px 4px rgba(0,0,0,.2)';
        Object.assign(canvas.style, { left: x * css.width / w + 'px', top: y * css.height / h + 'px',
            width: width * css.width / w + 'px', height: height * css.height / h + 'px' });
        panel = { ...geometry, box, ctx, canvas, css, metrics: measured, signature, adjacent, anchor, model,
            Path: win.Path2D, background };
        panels.set(id, panel);
        const paint = time => {
            const t = animate ? clamp((time - now) / 95, 0, 1) : 1;
            drawMenu(panel, previous, 1 - (1 - t) ** 3);
            panel.frame = t < 1 ? win.requestAnimationFrame(paint) : undefined;
        };
        paint(now);
        if (canvas.parentElement !== screen) screen.appendChild(canvas);
        return true;
    }
    return { reset, retain, show, dispose() {
        reset();
        if (mouse.getMouseReportCoords === mapMouse) mouse.getMouseReportCoords = report;
    } };
}

module.exports = { attachGraphicalMenus, menuModel, menuGeometry, hitRow, fitTitle };

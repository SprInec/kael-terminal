'use strict';

const { panelBackdrop } = require('./backdrop');
const { attachGraphicalMenus } = require('./graphical-menus');

// tmux menu-border-style and Gitoui's EDGE / MENU_BG. Do not infer a
// popup from box drawing characters alone (they are common in pane contents).
const menuEdge = 0x48533e, menuFill = 0x18212a;
const accents = new Set([0xb1e969, 0x85e6bd, 0xff746c, 0x7ccbff]);
const backdropTitle = /\b(?:(?:CPU|GPU|MEM|DSK)\b|Codex\s*·\s*项目与会话|Gitoui\s*·\s*仓库)/u;
const panelTitle = /^(?:Prefix|◈\s+Kael|操作|删除会话|删除项目|回收站|CPU|GPU|MEM|DSK|Git|Gitoui|Codex|路径|系统|主机|时间|\d+\s+.+·\s+窗格|Kael\s+\/\s+Gitoui|Commit inspector|Checkout · branches|Confirm Git operation|Author history|Timeline|Repository Insights|Source|Smart Search|Branch Focus|File Tree|Branch Manager|Stash Manager|Worktree Manager|Reflog)(?:\s|$)/u;

function boxAt(term, left, top) {
    const buffer = term.buffer.active;
    const line = y => buffer.getLine(buffer.viewportY + y);
    const header = line(top);
    const corner = header?.getCell(left);
    const glyph = corner?.getChars();
    if ((glyph !== '┌' && glyph !== '╭') || !corner.isFgRGB() ||
        corner.isInverse() || corner.isInvisible()) return;
    const color = corner.getFgColor();
    const menu = color === menuEdge && corner.isBgRGB() && corner.getBgColor() === menuFill;
    const rounded = glyph === '╭';
    if (!menu && (!rounded || !corner.isBgDefault())) return;

    const matches = cell => cell?.isFgRGB() && cell.getFgColor() === color &&
        (menu ? cell.isBgRGB() && cell.getBgColor() === menuFill : cell.isBgDefault());
    let right = left + 1;
    for (; right < term.cols; right++) {
        const cell = header.getCell(right);
        if (cell.getChars() === (rounded ? '╮' : '┐') && matches(cell)) break;
    }
    if (right >= term.cols || right < left + 3) return;
    let start = left + 1, end = right;
    while (start < end && header.getCell(start).getChars() === '─') start++;
    while (end > start && header.getCell(end - 1).getChars() === '─') end--;
    if (!menu) {
        const title = header.translateToString(true, start, end).trim();
        // Gitoui animates the green accent when a dialog opens.
        const animated = color >= 0x5c7937 && color <= 0xb1e969 &&
            (color >> 8 & 255) > (color >> 16) && (color & 255) < (color >> 16);
        if (!accents.has(color) && !animated) return;
        if (title ? !panelTitle.test(title) : color !== 0xb1e969) return;
    }

    const dividers = [];
    let bottom = top + 1;
    for (; bottom < term.rows; bottom++) {
        const row = line(bottom);
        const a = row?.getCell(left), b = row?.getCell(right);
        const l = a?.getChars(), r = b?.getChars();
        if (l === (rounded ? '╰' : '└') && r === (rounded ? '╯' : '┘')) {
            if (!matches(a) || !matches(b) || bottom === top + 1) return;
            const rule = row.translateToString(true, left + 1, right);
            if (!/^─+(?:▼─*)?$/.test(rule)) return;
            const arrow = rule.indexOf('▼');
            return { left, top, right, bottom, rounded, menu, color, start, end, dividers,
                marker: arrow < 0 ? undefined : left + arrow + 1 };
        }
        if (l === '├' && r === '┤' && /^─+$/.test(row.translateToString(true, left + 1, right))) dividers.push(bottom);
        else if (l !== '│' || r !== '│') return;
    }
}

function intersects(a, b) {
    return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

// Gitoui changes the selected commit in the same write as the context
// menu. Remember the full width of the last unobstructed selection. The
// new one may be missing its arrow, its end or both under a menu.
const selection = 0x293322;
function selectedCell(line, x) {
    const cell = line?.getCell(x);
    return cell?.isBgRGB() && cell.getBgColor() === selection && !cell.isInverse();
}

function commitSpan(line, x, cols) {
    const cap = line.getCell(x);
    if (!line._line?.getBg || !cap?.isFgRGB() || cap.getFgColor() !== selection ||
        line.getCell(x + 1)?.getChars() !== '' || !selectedCell(line, x + 1)) return;
    // Read the packed background without allocating a cell per column.
    // Badges change the colour but keep the run in RGB mode.
    for (let end = x + 2; end < cols; end++) {
        const bg = line._line.getBg(end);
        if ((bg & 0x03000000) !== 0x03000000) return { start: x, end };
        if ((bg & 0xffffff) === menuFill) return;
    }
    return { start: x, end: cols };
}

function menuSelection(buffer, box, spans) {
    if (!box.menu || box.rounded) return;
    const header = buffer.getLine(buffer.viewportY + box.top);
    if (box.start < box.end && (box.end !== box.start + 1 || header.getCell(box.start)?.getChars() !== '▲')) return;
    for (const row of [box.top, box.bottom]) {
        const line = buffer.getLine(buffer.viewportY + row);
        // A split wide glyph can leave one empty cell beside the edge.
        let before = false, after = false;
        for (const x of [box.left - 1, box.right + 1, box.left - 2, box.right + 2]) {
            if (x < 0 || !selectedCell(line, x)) continue;
            if (x < box.left) before = true;
            else after = true;
            const span = spans.find(s => s.start <= x && x < s.end && s.start <= box.right && s.end > box.left);
            if (span) return { start: span.start, end: span.end, row, prior: span.row };
        }
        // The previous arrow may disappear a write before any menu cells
        // arrive. Two matching sides still determine the entire covered run.
        if (before && after) {
            let start = Math.max(0, box.left - 2), end = box.right + 3;
            // Keep the visible columns as colour references, even when
            // the previous selection was already erased by a partial write.
            while (start > 0 && selectedCell(line, start - 1)) start--;
            while (selectedCell(line, end)) end++;
            return { start, end, row, prior: row };
        }
    }
}

// Gitoui's panels.rs halves each RGB channel (rounding up) outside the
// focused lane. A right click can switch lanes in the same write that hides
// part of the list. The saved pixels then belong to the previous focus.
const commitInk = [0xdce5d3, 0xa5bb8b, 0xc1d88a, 0x929e85];
// Vector markers and badge fills bypass the glyph atlas.
const branchInk = [0xb1e969, 0xf3b849, 0x85e6bd, 0xff746c, 0xb69cff, 0xff9f43, 0x7ccbff];
const mutedInk = rgb => ((rgb >>> 1) & 0x7f7f7f) + (rgb & 0x010101);
const inkState = new Map(commitInk.flatMap(rgb => [[rgb, false], [mutedInk(rgb), true]]));

function rowMuted(line, box, span) {
    // Read only visible commit columns, never the graph or inspector.
    // Ignore styled badges and require a run, not an isolated separator.
    const raw = line?._line;
    if (!raw?.getFg) return;
    let previous;
    for (let col = span.end - 1; col >= span.start; col--) {
        if (col >= box.left && col <= box.right) { col = box.left; previous = undefined; continue; }
        const ink = raw.getFg(col) & 0x03ffffff;
        if ((ink >>> 24) !== 3 || (raw.getBg(col) & 0x03000000) || raw.getCodePoint(col) <= 32) continue;
        const muted = inkState.get(ink & 0xffffff);
        if (muted !== undefined && muted === previous) return muted;
        previous = muted;
    }
}

function refreshCommitInk(layer, buffer, box, w, h) {
    const span = box.selected;
    const saved = box.behind.slices[0];
    const left = Math.max(0, span.start * w - saved.x);
    const right = Math.min(saved.canvas.width, span.end * w - saved.x);
    if (right <= left) return;
    // Use xterm's contrast-adjusted atlas colours, which can differ from
    // the terminal RGB values. Preserve coverage on antialiased glyphs.
    const cache = layer._themeService.colors.contrastCache;
    const ink = rgb => {
        const adjusted = cache?.getColor?.(0, 0x03000000 | rgb);
        return adjusted ? adjusted.rgba >>> 8 : rgb;
    };
    const pairs = commitInk.map(rgb => [ink(rgb), ink(mutedInk(rgb))]);
    for (const rgb of branchInk) pairs.push([rgb, mutedInk(rgb)]);
    const ctx = saved.canvas.getContext('2d');
    let image, changed = false;
    for (let row = box.top; row <= box.bottom; row++) {
        const muted = row !== span.row && rowMuted(buffer.getLine(buffer.viewportY + row), box, span);
        if (muted === undefined) continue;
        image ??= ctx.getImageData(left, 0, right - left, saved.canvas.height);
        const data = image.data, length = (right - left) * h * 4;
        const start = (row - box.top) * length;
        for (let i = start; i < start + length; i += 4) {
            const alpha = data[i + 3];
            if (alpha < 16) continue;
            const tolerance = Math.ceil(255 / alpha);
            for (const pair of pairs) {
                const from = pair[muted ? 0 : 1];
                if (Math.abs(data[i] - (from >> 16)) > tolerance ||
                    Math.abs(data[i + 1] - (from >> 8 & 255)) > tolerance ||
                    Math.abs(data[i + 2] - (from & 255)) > tolerance) continue;
                const to = pair[muted ? 1 : 0];
                data[i] = to >> 16;
                data[i + 1] = to >> 8 & 255;
                data[i + 2] = to & 255;
                changed = true;
                break;
            }
        }
    }
    if (changed) ctx.putImageData(image, left, 0);
}

// Keep the saved underlay independent of the current highlight, including
// when a second right click moves the box across the previously selected row.
// Only read the old selected strip on opening, never during hover repaints.
function removeSelection(ctx, x, y, width, height, span, w, h) {
    if (span.prior === span.row) return;
    const left = Math.max(0, span.start * w - x);
    const right = Math.min(width, span.end * w - x);
    const top = span.prior * h - y;
    if (right <= left || top < 0 || top + h > height) return;
    const image = ctx.getImageData(left, top, right - left, h);
    const data = image.data;
    for (let i = 0; i < data.length; i += 4) {
        if ((data[i] << 16 | data[i + 1] << 8 | data[i + 2]) === selection) data[i + 3] = 0;
    }
    ctx.putImageData(image, left, top);
}

// Read the last painted pixels, before xterm erases the changed rows. Keep
// just the four narrow strips for ordinary dialogs. A second right click can move
// a menu directly across its previous interior, so keep that rectangle too.
function capture(term, live, box, w, h, removed, wide, images) {
    const { left, top, right, bottom } = box;
    const x = left * w, y = top * h, width = (right - left + 1) * w, height = (bottom - top + 1) * h;
    // Gitoui may repeat the entire left rule one cell earlier when a
    // Sixel graph lane straddles the menu edge. Require matching corners
    // and the full-height duplicate, never erase unrelated adjacent text.
    const duplicate = box.menu && left > 0 && duplicateRule(term.buffer.active, box);
    const sides = [];
    let min = left, max = right;
    for (let row = top; row <= bottom; row++) {
        if (duplicate || wide[row]?.has(left - 1)) { sides.push([left - 1, row]); min = Math.min(min, left - 1); }
        if (wide[row]?.has(right)) { sides.push([right + 1, row]); max = Math.max(max, right + 1); }
        // tmux can invalidate a whole Sixel tile when only one of its
        // cells is covered. Preserve the connected part outside the box.
        const tiles = images[row];
        if (!tiles) continue;
        for (const [edge, step] of [[left, -1], [right, 1]]) {
            const id = tiles.get(edge);
            if (!id) continue;
            for (let col = edge + step; tiles.get(col) === id; col += step) {
                sides.push([col, row]);
                min = Math.min(min, col);
                max = Math.max(max, col);
            }
        }
    }
    const image = term._core?.screenElement?.querySelector?.('.xterm-image-layer');
    const slices = [];
    function slice(ax, ay, aw, ah) {
        const canvas = live.ownerDocument.createElement('canvas');
        canvas.width = aw;
        canvas.height = ah;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(live, ax, ay, aw, ah, 0, 0, aw, ah);
        if (image?.width && image.height) {
            ctx.drawImage(image, ax * image.width / live.width, ay * image.height / live.height,
                aw * image.width / live.width, ah * image.height / live.height, 0, 0, aw, ah);
        }
        for (const old of removed) {
            for (const s of old.slices) {
                const dx = s.x - ax, dy = s.y - ay;
                ctx.clearRect(dx, dy, s.canvas.width, s.canvas.height);
                ctx.drawImage(s.canvas, dx, dy);
            }
        }
        // A moved menu can overlap the original selected row. Clear its
        // old colour only after the overlapping saved pixels are in place.
        if (box.selected) removeSelection(ctx, ax, ay, aw, ah, box.selected, w, h);
        slices.push({ canvas, x: ax, y: ay });
    }
    // A cut through a CJK glyph can erase the other cell too. Include that
    // neighbour in the same snapshot, but restore it only if still blank.
    const extraLeft = (left - min) * w;
    const extraRight = (max - right) * w;
    const span = width + extraLeft + extraRight;
    const full = box.menu || box.preview;
    if (full) slice(x - extraLeft, y, span, height);
    else {
        slice(x - extraLeft, y, span, h);
        slice(x - extraLeft, bottom * h, span, h);
        slice(x - extraLeft, y + h, w + extraLeft, height - 2 * h);
        slice(right * w, y + h, w + extraRight, height - 2 * h);
    }
    if (slices.length === (full ? 1 : 4)) return { sides, slices, duplicate };
}

function duplicateRule(buffer, { left, top, bottom }) {
    for (let y = top; y <= bottom; y++) {
        const line = buffer.getLine(buffer.viewportY + y);
        const outside = line?.getCell(left - 1);
        if (!outside?.isBgRGB() || outside.getBgColor() !== menuFill ||
            !outside.isFgRGB() || outside.getFgColor() !== menuEdge ||
            outside.getChars() !== line.getCell(left)?.getChars()) return false;
    }
    return true;
}

function blank(buffer, col, row) {
    const line = buffer.getLine(buffer.viewportY + row);
    const cell = line?.getCell(col);
    return cell?.getWidth() === 1 && !cell.getChars().trim() &&
        !((line._line?.getBg?.(col) & (1 << 28)) && line._line?._extendedAttrs?.[col]?.imageId > 0);
}

// Never show a torn terminal rule while waiting for the complete menu.
// Restore only its marked cells; unrelated output keeps updating normally.
function hideFragment(ctx, buffer, pending, w, h, first, last) {
    const [slice] = pending.behind.slices;
    const { canvas, x, y } = slice;
    const end = (x + canvas.width) / w;
    ctx.save();
    try {
        ctx.beginPath();
        for (let row = Math.max(first, y / h); row <= last && row * h < y + canvas.height; row++) {
            const raw = buffer.getLine(buffer.viewportY + row)?._line;
            if (!raw?.getBg) continue;
            let start;
            for (let col = x / w; col <= end; col++) {
                if (col < end && (raw.getBg(col) & 0x03ffffff) === (0x03000000 | menuFill)) start ??= col;
                else if (start !== undefined) {
                    ctx.rect(start * w, row * h, (col - start) * w, h);
                    start = undefined;
                }
            }
        }
        ctx.clip();
        ctx.clearRect(x, y, canvas.width, canvas.height);
        ctx.drawImage(canvas, x, y);
    } finally {
        ctx.restore();
    }
}

function paint(layer, box, metrics, first, last, topOffset, bottomHeight, term, graphical) {
    const ctx = layer._ctx;
    const { w, h, stroke, scale } = metrics;
    const buffer = term.buffer.active;
    const { left, top, right, bottom, menu, rounded, color, start, end, marker, dividers, behind } = box;
    const x = left * w, y = top * h, width = (right - left + 1) * w, height = (bottom - top + 1) * h;
    // With no trustworthy preceding frame (attach/resize), place the stroke
    // against the cell edge. Never reveal a different window's contents.
    const inset = behind ? Math.floor((w - stroke) / 2) : 0;
    const mid = behind ? Math.floor((h - stroke) / 2) : topOffset;
    const lower = behind ? Math.floor((bottomHeight - stroke) / 2) : bottomHeight - stroke;
    const ax = x + inset, ay = y + mid;
    const aw = width - 2 * inset, ah = bottom * h + lower + stroke - ay;
    const radius = rounded ? Math.min(w - inset, h - mid, lower + stroke, Math.round(w * 0.4)) : 0;
    ctx.save();
    try {
        ctx.beginPath();
        ctx.rect(0, first * h, ctx.canvas.width, (last - first + 1) * h);
        ctx.clip();
        // A graphical menu owns its complete surface. Restore the original
        // terminal rectangle even when the new panel is smaller or shifted.
        // Native dialogs keep content, titles and scroll markers in place.
        ctx.beginPath();
        ctx.rect(x, y, width, height);
        if (!graphical) {
            ctx.rect(x + w, y + h, width - 2 * w, height - 2 * h);
            for (const row of dividers) ctx.rect(x + w, row * h, width - 2 * w, h);
            if (start < end) {
                const pad = behind ? Math.max(0, Math.min(mid, (layer._deviceCharTop ?? 0) - stroke)) : 0;
                ctx.rect(start * w, y + pad, (end - start) * w, h - pad);
            }
            if (marker !== undefined && bottomHeight === h) ctx.rect(marker * w, bottom * h, w, h);
        }
        const duplicate = behind?.duplicate && duplicateRule(buffer, box);
        for (const [col, row] of behind?.sides ?? []) {
            if ((duplicate && col === left - 1) || blank(buffer, col, row)) ctx.rect(col * w, row * h, w, h);
        }
        ctx.clip('evenodd');
        const background = layer._themeService.colors.background.css;
        ctx.clearRect(0, y, ctx.canvas.width, height);
        if (!layer._alpha) {
            ctx.fillStyle = background;
            ctx.fillRect(0, y, ctx.canvas.width, height);
        }
        if (behind && box.selected) {
            const { start, end, row } = box.selected;
            const r = Math.min(Math.round(3 * scale), w / 2, h / 2);
            ctx.fillStyle = '#293322';
            ctx.beginPath();
            ctx.roundRect(start * w, row * h, (end - start) * w, h, r);
            ctx.fill();
        }
        for (const s of behind?.slices ?? []) ctx.drawImage(s.canvas, s.x, s.y);
        if (graphical) return;

        ctx.beginPath();
        ctx.roundRect(ax + stroke / 2, ay + stroke / 2, aw - stroke, ah - stroke, radius);
        // codex-input.js treats #18212a as a marker for the shared terminal
        // background. Match its clear rather than painting a navy rim.
        const clearMenu = menu && layer._fillCells && buffer.getNullCell && !term.hasSelection?.();
        if (layer._alpha && (!menu || clearMenu)) {
            ctx.save();
            ctx.clip();
            ctx.clearRect(ax, ay, aw, ah);
            ctx.restore();
        } else {
            ctx.fillStyle = menu && !clearMenu ? '#18212a' : background;
            ctx.fill();
        }
        ctx.lineWidth = stroke;
        ctx.strokeStyle = ctx.fillStyle = '#' + color.toString(16).padStart(6, '0');
        ctx.stroke();
        for (const row of dividers) {
            ctx.fillRect(ax, row * h + Math.floor((h - stroke) / 2), aw, stroke);
        }
        if (marker !== undefined && bottomHeight !== h) {
            ctx.fillStyle = '#b1e969';
            ctx.fillRect(marker * w, bottom * h + lower, w, stroke);
        }
    } finally {
        ctx.restore();
    }
}

// display-popup is a floating pane in the Kael server. Its OSC 7757
// strokes can have different colours at every cell (progress, focus,
// drag). Reveal the exterior pixels without drawing over those strokes.
function revealFloating(layer, box, frameAt, w, h, stroke, first, last, buffer) {
    const { left, right, top, bottom, behind } = box;
    if (!behind || !frameAt || bottom < first || top > last) return false;
    const gap = Math.min(Math.floor((w - stroke) / 2), Math.floor((h - 2 * stroke) / 2));
    const side = w - gap - stroke;
    const ctx = layer._ctx;
    ctx.save();
    try {
        ctx.beginPath();
        const title = [];
        if (first <= top && top <= last) {
            for (let x = left; x <= right; x++) {
                const frame = frameAt(x, top);
                if (frame?.floating && frame.edges[1]) title.push({ x, frame });
            }
            const titled = title.some(t => t.frame.mode === 1);
            const line = h - stroke - (titled ? Math.floor((h - stroke) / 2) : gap);
            for (const { x, frame } of title) {
                const text = frame.mode === 1 && !frame.boxGlyph;
                const pad = text ? Math.max(0, (layer._deviceCharTop ?? 0) - stroke) : line;
                ctx.rect(x * w, top * h, w, pad);
            }
        }
        if (first <= bottom && bottom <= last) {
            for (let x = left; x <= right; x++) {
                const frame = frameAt(x, bottom);
                if (frame?.floating && frame.edges[0])
                    ctx.rect(x * w, bottom * h + gap + stroke, w, h - gap - stroke);
            }
        }
        for (let y = Math.max(first, top); y <= Math.min(last, bottom); y++) {
            if (frameAt(left, y)?.floating) ctx.rect(left * w, y * h, side, h);
            if (frameAt(right, y)?.floating) ctx.rect((right + 1) * w - side, y * h, side, h);
        }
        for (const [col, row] of behind.sides) {
            if (row < first || row > last) continue;
            if (blank(buffer, col, row) && !frameAt(col, row))
                ctx.rect(col * w, row * h, w, h);
        }
        ctx.clip();
        for (const { x, y, canvas } of behind.slices) {
            ctx.clearRect(x, y, canvas.width, canvas.height);
            ctx.drawImage(canvas, x, y);
        }
    } finally {
        ctx.restore();
    }
    return true;
}

function attachPopupEdges(term, frameAt, settings) {
    const menus = attachGraphicalMenus(term, settings);
    const panel = panelBackdrop(settings);
    // A drag preview can be a complete lime rectangle. Its OSC 7757 fill
    // belongs to the pane border renderer, never to a popup underlay.
    function popupAt(x, y) {
        if (frameAt?.(x, y)?.edges?.some(edge => edge?.fill)) return;
        return boxAt(term, x, y);
    }
    let boxes, source, wide, images, geometry, floating, selections;
    let pending, expired;
    function reset() {
        panel.reset();
        menus?.reset();
        pending = undefined;
        expired = false;
        boxes = [];
        wide = [];
        images = [];
        selections = [];
        geometry = source = floating = undefined;
    }
    reset();
    const change = term.buffer?.onBufferChange?.(reset);
    const resize = term.onResize?.(reset);

    function before(layer, dimensions, first, last, layout) {
        const buffer = term.buffer.active;
        const canvas = layer?._ctx?.canvas;
        if (buffer.type !== 'alternate' || buffer.viewportY !== buffer.baseY ||
            !canvas?.ownerDocument || !layer._ctx.roundRect || !layer._themeService?.colors) {
            if (source) reset();
            return;
        }
        const { width: w, height: h } = dimensions.device.cell;
        const key = [w, h, canvas.width, canvas.height, buffer.baseY].join('/');
        if (source !== canvas || key !== geometry) reset();
        const next = [], nextWide = wide.slice(), nextImages = images.slice();
        const rules = [];
        const nextSelections = selections.filter(s => s.row < first || s.row > last);
        const hasImages = term._core?.screenElement?.querySelector?.('.xterm-image-layer');
        for (const old of boxes) {
            if (old.top >= first && old.top <= last) continue;
            if (old.bottom < first || old.top > last) next.push(old);
            else {
                const box = popupAt(old.left, old.top);
                if (box) next.push(box);
            }
        }
        // Only inspect dirty rows. xterm's raw, allocation-free getters avoid
        // creating BufferCell wrappers for every character on a border pulse.
        for (let row = first; row <= last; row++) {
            const raw = buffer.getLine(buffer.viewportY + row)?._line;
            if (!raw?.getCodePoint || !raw.getWidth) continue;
            nextWide[row] = nextImages[row] = undefined;
            if (hasImages && raw._extendedAttrs) {
                for (const col in raw._extendedAttrs) {
                    const id = raw._extendedAttrs[col]?.imageId;
                    if (id > 0 && +col < term.cols && (raw.getBg(+col) & (1 << 28)))
                        (nextImages[row] ??= new Map()).set(+col, id);
                }
            }
            for (let x = 0; x < term.cols; x++) {
                if (raw.getWidth(x) === 2) (nextWide[row] ??= new Set()).add(x);
                const cp = raw.getCodePoint(x);
                // A tmux + Sixel write can initially contain only every
                // other horizontal stroke, with neither corner present.
                if (source && (cp === 0x2500 || cp === 0x250c || cp === 0x2510) &&
                    (raw.getBg?.(x) & 0x03ffffff) === (0x03000000 | menuFill)) {
                    const cell = buffer.getLine(buffer.viewportY + row).getCell(x);
                    if (cell.isFgRGB() && cell.getFgColor() === menuEdge)
                        rules.push({ x, row });
                }
                if (cp === 0xe0b6 && x + 1 < term.cols) {
                    const span = commitSpan(buffer.getLine(buffer.viewportY + row), x, term.cols);
                    if (span) nextSelections.push({ ...span, row });
                }
                if (cp !== 0x250c && cp !== 0x256d) continue;
                const box = popupAt(x, row);
                if (box) next.push(box);
            }
        }
        // Status previews end immediately above the compact footer. Ordinary
        // dialogs and the prefix hint do not need a full snapshot.
        const preview = layout?.backdrop && layout.tmuxOverlay && !layout.modal &&
            next.find(b => !b.menu && b.bottom === term.rows - 2);
        if (preview) preview.preview = true;
        const same = (a, b) => a.left === b.left && a.right === b.right &&
            a.top === b.top && a.bottom === b.bottom && a.menu === b.menu && !!a.preview === !!b.preview;
        const removed = boxes.filter(a => !next.some(b => same(a, b)));
        // Save the clean raster *before* an incomplete menu can overwrite
        // it. Continue painting other panes. A later batch may only dirty
        // rows below the top, so the renderer revisits the entire box.
        const contains = (b, p) => b.menu && b.left - 1 <= p.x && b.right >= p.x &&
            b.top <= p.row && b.bottom >= p.row;
        if (pending && performance.now() - pending.start > 1000) {
            pending = undefined;
            expired = true;
        }
        const complete = pending && next.find(b => contains(b, pending));
        const fragment = rules.find(p => !next.some(b => contains(b, p)));
        if (!fragment) expired = false;
        if (pending && !complete && (!fragment ||
            Math.abs(fragment.x - pending.x) > 56 || Math.abs(fragment.row - pending.row) > 24))
            pending = undefined;
        if (!pending && fragment && !expired) {
            // Gitoui caps menu width at 54 columns and can extend each
            // side by one for wide characters. Include the neighbouring
            // cell and both possible opening directions.
            const bounds = { menu: true, left: Math.max(0, fragment.x - 57),
                right: Math.min(term.cols - 1, fragment.x + 57), top: Math.max(0, fragment.row - 24),
                bottom: Math.min(term.rows - 1, fragment.row + 24) };
            const old = removed.filter(a => intersects(a, bounds) && (a.menu || a.preview) && a.behind);
            const behind = capture(term, canvas, bounds, w, h, old.map(a => a.behind), wide, images);
            if (behind) pending = { ...fragment, start: performance.now(), behind, wide, images,
                selections: [...selections, ...old.map(a => a.selected).filter(Boolean)] };
        }
        const modal = layout?.modal;
        if (modal && frameAt) {
            const box = { left: modal.x - 1, top: modal.y - 1,
                right: modal.x + modal.w, bottom: modal.y + modal.h, menu: true };
            if (!floating || !same(floating, box)) {
                // During a drag, reuse the initial underlay in the overlap.
                const covered = removed.filter(old => intersects(old, box));
                if (floating && intersects(floating, box)) covered.push(floating);
                if (source && covered.every(old => (old.menu || old.preview) && old.behind))
                    box.behind = capture(term, canvas, box, w, h, covered.map(old => old.behind), wide, images);
                floating = box;
            }
        } else floating = undefined;
        for (const box of next) {
            const previous = boxes.find(a => same(a, box));
            if (previous) {
                box.behind = previous.behind;
                box.selected = previous.selected;
            } else if (box === complete) {
                box.selected = menuSelection(buffer, box, pending.selections);
                box.behind = capture(term, canvas, box, w, h, [pending.behind], pending.wide, pending.images);
            } else if (source) {
                const covered = removed.filter(a => intersects(a, box));
                if (covered.every(a => (a.menu || a.preview) && a.behind)) {
                    const spans = [...selections, ...removed.map(a => a.selected).filter(Boolean)];
                    box.selected = menuSelection(buffer, box, spans);
                    box.behind = capture(term, canvas, box, w, h, covered.map(a => a.behind), wide, images);
                }
            }
            // A second right click may cut a wide character that was
            // completely hidden by the first menu. Carry its original
            // columns along with the pixels, not the menu's own labels.
            if (box.menu && box.behind) {
                for (let y = Math.max(first, box.top); y <= Math.min(last, box.bottom); y++) {
                    for (let x = Math.max(0, box.left - 1); x <= box.right; x++) {
                        if ((box === complete ? pending.wide : wide)[y]?.has(x)) (nextWide[y] ??= new Set()).add(x);
                        else nextWide[y]?.delete(x);
                    }
                }
            }
        }
        if (complete) pending = undefined;
        boxes = next;
        menus?.retain(boxes);
        let target = preview;
        if (floating && layout?.backdrop) {
            const title = buffer.getLine(buffer.viewportY + floating.top)
                ?.translateToString(true, floating.left, floating.right + 1);
            if (backdropTitle.test(title)) target = floating;
        }
        panel.update(layout, target, w, h, term.rows);
        source = canvas;
        geometry = key;
        wide = nextWide;
        images = nextImages;
        selections = nextSelections;
    }

    function after(layer, dimensions, first, last, layout) {
        if ((!boxes.length && !floating && !(pending && menus)) || layer?._ctx?.canvas !== source) return false;
        const { width: w, height: h } = dimensions.device.cell;
        const scale = h / dimensions.css.cell.height;
        const stroke = Math.min(w, h, Math.max(1, Math.round(scale)));
        let changed = floating ? revealFloating(layer, floating, frameAt, w, h, stroke, first, last, term.buffer.active) : false;
        if (pending && menus) {
            hideFragment(layer._ctx, term.buffer.active, pending, w, h, first, last);
            changed = true;
        }
        for (const box of boxes) {
            if (first > box.bottom || last < box.top) continue;
            const top = box.top === 0 ? layout?.bottom ?? 0 : 0;
            const limit = box.bottom === term.rows - 2 ? layout?.bottom : undefined;
            const metrics = { w, h, stroke, scale };
            const graphical = menus?.show(layer, box, dimensions, metrics, layout);
            if (graphical && box.selected && !box.behind.inkReady) {
                refreshCommitInk(layer, term.buffer.active, box, w, h);
                box.behind.inkReady = true;
            }
            paint(layer, box, metrics, first, last, top, Math.max(stroke, limit ?? h), term, graphical);
            changed = true;
        }
        return changed;
    }
    return { before, after, reset,
        covers(col, row) {
            return boxes.some(b => col >= b.left && col <= b.right && row >= b.top && row <= b.bottom);
        },
        get active() { return !!(boxes.length || floating || pending); },
        get pending() { return !!pending; },
        dispose() {
            change?.dispose();
            resize?.dispose();
            reset();
            menus?.dispose();
        },
    };
}

module.exports = { attachPopupEdges, refreshCommitInk };

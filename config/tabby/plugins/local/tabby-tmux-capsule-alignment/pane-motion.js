'use strict';

const { splitPlan, createOpening, drawOpening, openingMs, promptTimeout } = require('./pane-open');

// OSC 7757 carries two independent horizontal edges on a shared title row.
// A float can occlude arbitrary tiled edges. Follow only its complete frame
// while it is active, never treat the uncovered portions as new splits.
function readLayout(term, frames) {
    const buf = term.buffer.active;
    if (!frames?.size || buf.baseY !== buf.viewportY) return null;
    const floating = Array.from(frames.values()).some(row => {
        for (const f of row.values()) if (f.floating) return true;
        return false;
    });
    const panes = [];
    let active;
    for (const [y, row] of frames) {
        for (const [x, frame] of row) {
            if (Boolean(frame.floating) !== floating) continue;
            if (frame.edges[1]?.mask !== 2) continue;
            // A drop outline carries title mode through the corner so it
            // aligns with the eventual title. Real titles start inside it.
            if (frame.mode === 1 && frame.boxGlyph) return null;
            let right = x + 1;
            while (row.get(right)?.edges[1]?.mask === 3) right++;
            if (right <= x + 1 || row.get(right)?.edges[1]?.mask !== 1) return null;
            let bottom = y + 1;
            while (bottom < term.rows && frames.get(bottom)?.get(x)?.edges[2]) bottom++;
            if (bottom <= y + 1 || !frames.get(bottom)?.get(x)?.edges[0]) return null;
            if (floating && (!row.get(right)?.floating || !frames.get(bottom)?.get(x)?.floating ||
                !frames.get(bottom)?.get(right)?.floating)) return null;
            const pane = { x, y, w: right - x + 1, h: bottom - y + 1 };
            panes.push(pane);
            if (buf.cursorX > x && buf.cursorX < right && buf.cursorY > y && buf.cursorY < bottom) {
                active = pane;
            }
        }
    }
    if (!panes.length) return null;
    // A full-screen program can hide or park the cursor. Kael bolds the active title.
    if (!active || term._core?.coreService?.isCursorHidden) {
        for (const pane of panes) {
            const line = buf.getLine(buf.baseY + pane.y);
            for (let i = pane.x + 1; i < pane.x + pane.w - 1; i++) {
                if (line?.getCell(i)?.isBold()) {
                    active = pane;
                    break;
                }
            }
        }
    }
    if (!active) return null;
    const bottom = floating ? term.rows - 1 : panes.reduce((limit, p) => Math.max(limit, p.y + p.h), 0);
    const status = bottom < term.rows && buf.getLine(buf.baseY + term.rows - 1);
    let index, zoom = false;
    if (status) {
        // The managed bar uses a bold numeric index and a zoom icon.
        for (let i = 0; i < term.cols; i++) {
            const cell = status.getCell(i);
            if (cell?.getChars() === '') zoom = true;
            if (index === undefined && cell?.isBold() && /^\d$/.test(cell.getChars())) {
                index = parseInt(status.translateToString(true, i, i + 8), 10);
            }
        }
    }
    const cursor = !term._core?.coreService?.isCursorHidden && term.options?.cursorStyle ?
        { col: buf.cursorX - active.x - 1, row: buf.cursorY - active.y - 1,
            style: term.options.cursorStyle } : null;
    return { panes, active, bottom, index, zoom, floating, cols: term.cols, rows: term.rows, cursor };
}

function same(a, b) {
    return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function transition(before, after) {
    if (!before || !after || before.cols !== after.cols || before.rows !== after.rows ||
        before.bottom !== after.bottom) return null;
    if (Number.isInteger(before.index) && Number.isInteger(after.index) &&
        before.index !== after.index) return 'window';
    if (before.floating || after.floating) {
        if (before.floating === after.floating) return null;
        return after.floating ? 'float' : 'tile';
    }
    if (after.zoom && !before.zoom && after.panes.length === 1) return 'zoom';
    if (before.zoom && !after.zoom && before.panes.length === 1) return 'restore';
    if (before.panes.length < after.panes.length) return 'split';
    if (before.panes.length > after.panes.length) return 'close';
    if (before.panes.some((p, i) => !same(p, after.panes[i]))) return 'resize';
    return same(before.active, after.active) ? null : 'focus';
}

const clamp = x => Math.max(0, Math.min(1, x));
const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x));


function pixels(p, { cw, ch, head }) {
    const y = p.y ? head + p.y * ch : 0;
    return { x: p.x * cw, y, w: p.w * cw, h: (p.y + p.h) * ch + head - y };
}

// Use the same device-pixel insets as canvas-pane-borders, including the
// raised outer title and the two strokes on a shared horizontal border.
function rail(p, style) {
    const { cw, ch, head, shift, stroke, gap } = style;
    const x = p.x * cw + cw - gap - stroke / 2;
    const y = head + (p.y + 1) * ch - Math.floor((ch - stroke) / 2) - stroke / 2 - (p.y && !style.layout ? 0 : shift);
    return { x, y, w: (p.x + p.w - 1) * cw + gap + stroke / 2 - x,
        h: head + (p.y + p.h - 1) * ch + gap + stroke / 2 - y };
}

// Retain the native soft leading edge, but leave the entire swept path lit.
function sweepStrength(position, perimeter, t) {
    const ahead = position - t * perimeter;
    if (ahead <= 0) return 1;
    const lead = Math.min(48, Math.max(6, perimeter * 0.20)) * 0.16;
    return smooth(1 - ahead / lead);
}

const sweepMs = 300;
const flashMs = 200;

// Leave one bright frame at the join, then dip and spring back to the peak.
function flashDim(ms) {
    return 0.38 * smooth((ms - 16) / 74) * smooth((flashMs - ms) / 110);
}

function trace(ctx, p, style, elapsed) {
    const t = Math.min(1, elapsed / sweepMs);
    const { x, y, w, h } = rail(p, style);
    const { cw, ch, stroke, titleGaps } = style;
    const cols = p.w - 1, rows = p.h - 1;
    const perimeter = 2 * (cols + rows);
    // Modulate the live border instead of repainting it a fixed colour.
    // The head retains its native hue and the quiet part reaches 52% brightness.
    ctx.globalAlpha = 1;
    ctx.lineWidth = stroke;
    ctx.lineCap = 'butt';
    function side(x1, y1, x2, y2, offset, cells) {
        if (offset + cells <= t * perimeter) return;
        const gradient = ctx.createLinearGradient(x1, y1, x2, y2);
        const head = (t * perimeter - offset) / cells;
        if (head > 0) gradient.addColorStop(head, 'rgba(0,0,0,0)');
        for (let i = 0; i <= cells; i++) {
            const strength = sweepStrength(offset + i, perimeter, t);
            gradient.addColorStop(i / cells, `rgba(0,0,0,${0.48 * (1 - strength)})`);
        }
        ctx.strokeStyle = gradient;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
    }
    if (elapsed < sweepMs) {
        side(x, y, x + w, y, 0, cols);
        side(x + w, y, x + w, y + h, cols, rows);
        side(x + w, y + h, x, y + h, cols + rows, cols);
        side(x, y + h, x, y, 2 * cols + rows, rows);
    } else {
        // Keep the flash on the original stroke, even on shared dividers.
        ctx.strokeStyle = 'black';
        ctx.globalAlpha = flashDim(elapsed - sweepMs);
        ctx.strokeRect(x, y, w, h);
    }
    for (const [start, end] of titleGaps) ctx.clearRect(start * cw, y - ch / 2, (end - start) * cw, ch);
}

// A soft ribbon along the moving divider. Both ends fade before the corners.
function ribbon(ctx, vertical, at, start, end, style, alpha) {
    if (alpha <= 0 || end <= start) return;
    ctx.save();
    if (vertical) ctx.transform(0, 1, 1, 0, 0, 0);
    const g = ctx.createLinearGradient(start, 0, end, 0);
    g.addColorStop(0, 'transparent');
    g.addColorStop(0.32, style.accent);
    g.addColorStop(0.5, style.tip);
    g.addColorStop(0.68, style.accent);
    g.addColorStop(1, 'transparent');
    ctx.globalAlpha = alpha;
    ctx.shadowColor = style.accent;
    ctx.shadowBlur = style.cw;
    ctx.fillStyle = g;
    ctx.fillRect(start, Math.round(at), end - start, style.stroke * 2);
    ctx.restore();
}

// Parameterize both directions by the same progress (0 = tiled, 1 = full).
// The edge nearest the original pane trails the leading edge. A narrow waist
// travels across the frame without scaling the terminal's glyphs.
function dockGeometry(pane, width, height, progress) {
    const t = clamp(progress);
    // The narrow end always sits at the top or bottom. Full-height
    // side-by-side panes unfold upward from the status bar.
    const origin = pane.y, extent = pane.h;
    const low = pane.x, high = pane.x + pane.w;
    const reversed = origin + extent / 2 >= height / 2;
    const lead = smooth(t / 0.86), lag = smooth((t - 0.14) / 0.86);
    const arc = 16 * t * t * (1 - t) * (1 - t);
    const pull = Math.min(width * 0.17, pane.w * 0.28, height * 0.18) * arc;
    const lift = Math.min(10, extent * 0.05) * arc;
    const a = Math.round(origin * (1 - (reversed ? lead : lag)) + (reversed ? 0 : lift));
    const b = height - Math.round((height - origin - extent) * (1 - (reversed ? lag : lead)) + (reversed ? lift : 0));
    const start = Math.round(low * (1 - lead));
    const end = width - Math.round((width - high) * (1 - lead));
    const neckStart = low * (1 - lag) + pull;
    const neckEnd = width - (width - high) * (1 - lag) - pull;
    const box = { x: start, y: a, w: end - start, h: b - a };
    return { box, reversed, a, b, start, end, neckStart, neckEnd, arc };
}

function dockPath(ctx, geometry, cell) {
    const { reversed, a, b, start, end, neckStart, neckEnd, arc } = geometry;
    const length = b - a;
    const r = Math.min(cell * 1.4 * arc, length / 4, (neckEnd - neckStart) / 4);
    // Local coordinates run from the anchored side to the expanding edge.
    function point(u, v) {
        const axis = reversed ? b - u : a + u;
        return [v, axis];
    }
    ctx.beginPath();
    ctx.moveTo(...point(0, neckStart + r));
    ctx.quadraticCurveTo(...point(0, neckStart), ...point(r, neckStart));
    ctx.bezierCurveTo(...point(length * 0.44, neckStart), ...point(length * 0.56, start),
        ...point(length - r, start));
    ctx.quadraticCurveTo(...point(length, start), ...point(length, start + r));
    ctx.lineTo(...point(length, end - r));
    ctx.quadraticCurveTo(...point(length, end), ...point(length - r, end));
    ctx.bezierCurveTo(...point(length * 0.56, end), ...point(length * 0.44, neckEnd),
        ...point(r, neckEnd));
    ctx.quadraticCurveTo(...point(0, neckEnd), ...point(0, neckEnd - r));
    ctx.closePath();
}

// Only the text layer is captured. Recreate the caret at pane-relative
// coordinates so it travels with the text instead of jumping on the last frame.
function dockCursor(ctx, style, progress, x, y, w, h) {
    const { cw, ch, stroke, cursors, light } = style;
    if (!cursors) return;
    const [small, large] = cursors;
    if (!small || !large) return;
    const u = smooth(progress);
    const col = small.col + (large.col - small.col) * u;
    const row = small.row + (large.row - small.row) * u;
    const left = Math.round(col * cw), top = Math.round(row * ch);
    if (left < 0 || top < 0 || left + cw > w || top + ch > h) return;
    const shape = progress < 0.5 ? small.style : large.style;
    const thickness = Math.max(1, Math.round(1.5 * stroke));
    ctx.globalAlpha = shape === 'block' ? 0.54 : 0.94;
    ctx.fillStyle = light ? '#345569' : '#effffa';
    ctx.fillRect(x + left, y + top + (shape === 'underline' ? ch - thickness : 0),
        shape === 'bar' ? thickness : cw, shape === 'underline' ? thickness : ch);
}

// Interpolate in window coordinates, always vertically. The upper and
// lower edges settle at different times even for a sideways move.
function floatingGeometry(tile, floating, progress) {
    const t = clamp(progress);
    const up = tile.y + tile.h / 2 >= floating.y + floating.h / 2;
    const lead = smooth(t / 0.86), lag = smooth((t - 0.14) / 0.86);
    const along = smooth(t);
    const arc = 16 * t * t * (1 - t) ** 2;
    const lerp = (a, b, u) => a + (b - a) * u;
    const a = Math.round(lerp(tile.y, floating.y, along));
    const b = Math.round(lerp(tile.y + tile.h, floating.y + floating.h, along));
    const start = Math.round(lerp(tile.x, floating.x, lead));
    const end = Math.round(lerp(tile.x + tile.w, floating.x + floating.w, lead));
    const pull = Math.min(tile.w, floating.w, b - a) * arc * 0.13;
    const neckStart = lerp(tile.x, floating.x, lag) + pull;
    const neckEnd = lerp(tile.x + tile.w, floating.x + floating.w, lag) - pull;
    return { reversed: up, a, b, start, end, neckStart, neckEnd, arc };
}

// While a snapshot moves, the page's glass backing must remain visible once.
// A mask hides only the live grid. xterm continues drawing into it, so capture()
// can still read the destination and the status bar remains independently live.
function maskSnapshotLayers(term, live, title, bottom, glass) {
    const restore = [];
    function set(element, property, value) {
        if (!element?.style) return;
        const previous = element.style[property];
        element.style[property] = value;
        restore.push(() => { element.style[property] = previous; });
    }
    if (glass) {
        const edge = 100 * clamp(bottom / live.height);
        set(live, 'maskImage', `linear-gradient(to bottom, transparent ${edge}%, black ${edge}%)`);
        set(title, 'visibility', 'hidden');
        if (live.parentElement?.classList?.contains('kael-pane-layout'))
            set(live.parentElement.querySelector('.kael-pane-viewports'), 'visibility', 'hidden');
        const cursors = term.element.querySelectorAll?.('.kael-liquid-cursor, .xterm-cursor-layer') ?? [];
        for (const cursor of cursors) set(cursor, 'visibility', 'hidden');
    }
    // The image addon can insert a new canvas as the destination renders.
    const images = new Set();
    return {
        hideImage(canvas) {
            if (!canvas || images.has(canvas)) return;
            images.add(canvas);
            set(canvas, 'visibility', 'hidden');
        },
        restore() { for (const undo of restore) undo(); },
    };
}

function clearDockArea(ctx, style, x, y, w, h) {
    if (style.glass) ctx.clearRect(x, y, w, h);
    else {
        ctx.fillStyle = style.background;
        ctx.fillRect(x, y, w, h);
    }
}

function liftDock(ctx, style, arc, floating) {
    const { light, cw, glass } = style;
    ctx.save();
    ctx.shadowBlur = cw * (glass ? 1.6 : floating ? 2.6 : 2.4) * arc;
    ctx.shadowOffsetY = cw * arc * (glass ? 0.23 : floating ? 0.45 : 0);
    const shade = glass ? (light ? 0.14 : 0.23) : floating ? (light ? 0.24 : 0.68) : (light ? 0.19 : 0.54);
    ctx.shadowColor = `rgba(0,0,0,${arc * shade})`;
    // Cast the shadow from a solid silhouette, then knock its interior out.
    ctx.fillStyle = glass ? '#000' : style.background;
    ctx.fill();
    ctx.restore();
    if (glass) {
        ctx.save();
        ctx.clip();
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.restore();
    }
}

function floatDock(ctx, tiled, floating, pane, target, progress, style) {
    const { width, height } = ctx.canvas;
    const { cw, ch, head, accent, stroke, gap } = style;
    if (progress <= 0 || progress >= 1) {
        ctx.drawImage(progress <= 0 ? tiled : floating, 0, 0);
        return;
    }
    const tile = pixels(pane, style);
    const dest = { x: target.x * cw, y: head + target.y * ch, w: target.w * cw, h: target.h * ch };
    tile.w = Math.min(tile.w, width - tile.x);
    tile.h = Math.min(tile.h, height - tile.y);
    const geo = floatingGeometry(tile, dest, progress);
    const { a, b, start, end, neckStart, neckEnd, arc } = geo;
    const blend = smooth(progress);
    const lift = smooth(Math.min(progress, 1 - progress) / 0.18);
    // The floating snapshot already contains the final pane. Exclude that
    // footprint before revealing the expanded background to avoid a twin.
    ctx.drawImage(tiled, 0, 0);
    const top = pane.y ? tile.y + gap + stroke : 0;
    const bottom = Math.min(height, Math.ceil(tile.y + tile.h - ch + gap + stroke));
    clearDockArea(ctx, style, tile.x, top, tile.w, bottom - top);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(dest.x, dest.y, dest.w, dest.h);
    ctx.clip('evenodd');
    ctx.globalAlpha = blend;
    if (style.glass) {
        // Linear interpolation in premultiplied RGBA. Source-over would
        // darken the shared translucent background midway through the move.
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, width, height);
        ctx.globalCompositeOperation = 'lighter';
    }
    ctx.drawImage(floating, 0, 0);
    ctx.restore();
    dockPath(ctx, geo, cw);
    liftDock(ctx, style, arc, true);
    ctx.save();
    ctx.clip();
    const x = Math.round(Math.max(start, neckStart)) + cw;
    const y = a + ch + (pane.y ? 0 : Math.round(head * (1 - blend)));
    const w = Math.floor(Math.min(end, neckEnd)) - cw - x;
    const h = b - ch - y;
    // Switch reflowed text with a single moving cut. Both samples stay at
    // native resolution, with no overlapping glyphs or stretched CJK cells.
    const cut = Math.round(h * smooth((progress - 0.2) / 0.6));
    function body(image, left, row, cols, rows, first, last) {
        const sw = Math.min(w, (cols - 2) * cw), sh = Math.min(last, (rows - 2) * ch) - first;
        if (sw > 0 && sh > 0) ctx.drawImage(image, (left + 1) * cw, head + (row + 1) * ch + first,
            sw, sh, x, y + first, sw, sh);
    }
    body(floating, target.x, target.y, target.w, target.h, 0, cut);
    body(tiled, pane.x, pane.y, pane.w, pane.h, cut, h);
    dockCursor(ctx, style, progress, x, y, w, h);
    ctx.restore();
    ctx.globalAlpha = 0.85 * lift;
    ctx.lineWidth = stroke * 1.6;
    ctx.strokeStyle = accent;
    ctx.stroke();
    if (lift < 1) {
        // Restore just the native frame and title. Never double the text.
        const isTile = progress < 0.5;
        const p = isTile ? pane : target, rect = isTile ? tile : dest;
        const first = isTile ? top : rect.y;
        const last = isTile ? bottom : rect.y + rect.h;
        const textTop = head + (p.y + 1) * ch;
        const textBottom = head + (p.y + p.h - 1) * ch;
        ctx.globalAlpha = 1 - lift;
        ctx.beginPath();
        ctx.rect(rect.x, first, rect.w, textTop - first);
        ctx.rect(rect.x, textBottom, rect.w, last - textBottom);
        ctx.rect(rect.x, textTop, cw, textBottom - textTop);
        ctx.rect(rect.x + rect.w - cw, textTop, cw, textBottom - textTop);
        ctx.clip();
        ctx.drawImage(isTile ? tiled : floating, 0, 0);
    }
}

function dockZoom(ctx, tiled, full, pane, progress, style) {
    const { width, height } = ctx.canvas;
    const { cw, ch, head, light, accent, stroke, gap } = style;
    if (progress <= 0 || progress >= 1) {
        ctx.drawImage(progress <= 0 ? tiled : full, 0, 0);
        return;
    }
    const anchor = pixels(pane, style);
    anchor.w = Math.min(anchor.w, width - anchor.x);
    anchor.h = Math.min(anchor.h, height - anchor.y);
    if (anchor.w <= cw || anchor.h <= ch) return;
    const geometry = dockGeometry(anchor, width, height, progress);
    const { arc, box, neckStart, start } = geometry;
    const edge = rail(pane, style);
    const lift = smooth(Math.min(progress, 1 - progress) / 0.22);

    // Remove the tiled copy while retaining adjacent shared border strokes.
    ctx.drawImage(tiled, 0, 0);
    const top = pane.y ? head + pane.y * ch + gap + stroke : 0;
    const bottom = Math.min(height, Math.ceil(edge.y + edge.h + stroke));
    clearDockArea(ctx, style, anchor.x, top, anchor.w, bottom - top);
    dockPath(ctx, geometry, cw);
    liftDock(ctx, style, arc, false);
    ctx.save();
    ctx.clip();
    // Keep the origin of the text inside the narrowest cross section. Crop
    // the source down to its body so its straight rails never cross the curve.
    const inset = Math.round(neckStart - start);
    const x = box.x + cw + inset;
    const y = box.y + ch + Math.round(head * (pane.y ? smooth(progress) : 1));
    const w = Math.min(width - 2 * cw, box.x + box.w - x - cw);
    const h = Math.min(height - head - 2 * ch + style.footer, box.y + box.h - y - ch + style.footer);
    if (w > 0 && h > 0) {
        ctx.drawImage(full, cw, head + ch, w, h, x, y, w, h);
        dockCursor(ctx, style, progress, x, y, w, h);
    }
    ctx.restore();

    // Fade the original title and rails at the endpoints. Never crossfade
    // text that may have reflowed between the two terminal layouts.
    if (lift < 1) {
        const tiledEnd = progress < 0.5;
        const image = tiledEnd ? tiled : full;
        const left = tiledEnd ? anchor.x : 0;
        const right = tiledEnd ? anchor.x + anchor.w : width;
        const y0 = tiledEnd ? top : 0;
        const y1 = tiledEnd ? bottom : height;
        const bodyTop = head + ch * (tiledEnd ? pane.y + 1 : 1);
        const bodyBottom = tiledEnd ? head + ch * (pane.y + pane.h - 1) : height - ch + style.footer;
        ctx.save();
        ctx.globalAlpha = 1 - lift;
        ctx.beginPath();
        ctx.rect(left, y0, right - left, bodyTop - y0);
        ctx.rect(left, bodyBottom, right - left, y1 - bodyBottom);
        ctx.rect(left, bodyTop, cw, bodyBottom - bodyTop);
        ctx.rect(right - cw, bodyTop, cw, bodyBottom - bodyTop);
        ctx.clip();
        ctx.drawImage(image, 0, 0);
        ctx.restore();
        dockPath(ctx, geometry, cw);
    }
    ctx.globalAlpha = lift * (light ? 0.55 : 0.8);
    ctx.lineWidth = stroke * 1.6;
    ctx.strokeStyle = accent;
    ctx.stroke();
}

// Read the disappearing pane once, before xterm draws its replacement.
// Sample the strongest ink pixel in each small tile, ignoring flat backgrounds.
function sandGrains(data, width, height, cw, ch, limit = 7500) {
    const grains = [];
    const pixels = new Uint32Array(data.buffer, data.byteOffset, width * height);
    const samples = new Uint32Array(8);
    const step = Math.max(2, Math.round(cw / 4));
    const breeze = Math.min(width * 0.42, cw * 22);
    const lift = Math.min(height * 0.27, ch * 4);
    // A fresh gust per event, fixed trajectories throughout its frames.
    let seed = Math.floor(Math.random() * 4294967296), count = 0;
    function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    }
    const wind = 0.76 + random() * 0.48;
    const swirl = random() * Math.PI * 2;
    for (let top = 0; top < height; top += ch) {
        for (let left = 0; left < width; left += cw) {
            const bottom = Math.min(top + ch, height), right = Math.min(left + cw, width);
            // A CJK stroke or underline may occupy a corner. Choose the most
            // common colour around the cell perimeter, not a single pixel.
            const mx = (left + right - 1) >> 1, my = (top + bottom - 1) >> 1;
            samples[0] = top * width + left;
            samples[1] = top * width + mx;
            samples[2] = top * width + right - 1;
            samples[3] = my * width + left;
            samples[4] = my * width + right - 1;
            samples[5] = (bottom - 1) * width + left;
            samples[6] = (bottom - 1) * width + mx;
            samples[7] = (bottom - 1) * width + right - 1;
            let bg = 0, matches = 0;
            for (let a = 0; a < samples.length && matches < 5; a++) {
                let votes = 1;
                for (let b = a + 1; b < samples.length; b++) {
                    if (pixels[samples[a]] === pixels[samples[b]]) votes++;
                }
                if (votes > matches) {
                    bg = samples[a] * 4;
                    matches = votes;
                }
            }
            for (let y = top; y < bottom; y += step) {
                for (let x = left; x < right; x += step) {
                    let best = -1, contrast = 22;
                    for (let j = y; j < Math.min(bottom, y + step); j++) {
                        for (let i = x; i < Math.min(right, x + step); i++) {
                            const k = 4 * (j * width + i);
                            if (!data[k + 3]) continue;
                            const diff = Math.abs(data[k] - data[bg]) + Math.abs(data[k + 1] - data[bg + 1]) +
                                Math.abs(data[k + 2] - data[bg + 2]);
                            if (diff > contrast) {
                                contrast = diff;
                                best = k;
                            }
                        }
                    }
                    if (best < 0) continue;
                    // Reservoir sampling keeps dense lower rows represented too.
                    const slot = ++count <= limit ? count - 1 : Math.floor(random() * count);
                    if (slot >= limit) continue;
                    const px = (best / 4) % width, py = Math.floor(best / 4 / width);
                    const phase = random() * Math.PI * 2;
                    const start = sandFront(px / width, top / height) + random() * 0.085;
                    const gust = Math.sin(swirl + px / (cw * 9) + py / (ch * 3));
                    grains[slot] = {
                        x: px, y: py, color: (data[best] << 16) | (data[best + 1] << 8) | data[best + 2],
                        start, life: Math.min(0.99 - start, 0.28 + random() * 0.26), phase,
                        spin: (random() < 0.5 ? -1 : 1) * (3 + random() * 5),
                        curl: 0.12 + random() * 0.48,
                        dx: breeze * wind * (0.24 + random() * 0.78 + gust * 0.12),
                        dy: lift * (0.15 - random() * 1.2 + gust * 0.24),
                        size: step * (0.52 + random() * 0.62),
                    };
                }
            }
        }
    }
    // Group colours to avoid switching the Canvas fill style per particle.
    return grains.sort((a, b) => a.color - b.color);
}

const sandSweep = 0.38;
function sandFront(x, y) {
    return 0.06 + sandSweep * x + 0.028 * Math.sin(y * 9) + 0.011 * Math.sin(y * 23);
}

function closingPane(before, after) {
    if (before.panes.length !== after.panes.length + 1) return null;
    const changed = before.panes.filter(p => !after.panes.some(q => same(p, q)));
    return changed.includes(before.active) ? before.active : changed[0];
}

function captureInk(pane, live, style) {
    if (!pane) return null;
    const { cw, ch, head } = style;
    const x = (pane.x + 1) * cw, y = (pane.y + 1) * ch;
    const w = Math.min((pane.w - 2) * cw, live.width - x);
    const h = Math.min((pane.h - 2) * ch, live.height - y);
    if (w <= 0 || h <= 0) return null;
    const source = live.ownerDocument.createElement('canvas');
    source.width = w;
    source.height = h;
    const pen = source.getContext('2d', { willReadFrequently: true });
    if (!pen) return null;
    pen.drawImage(live, x, y, w, h, 0, 0, w, h);
    let pixels;
    try {
        pixels = pen.getImageData(0, 0, w, h).data;
    } catch (error) {
        if (error.name === 'SecurityError') return null;
        throw error;
    }
    const grains = sandGrains(pixels, w, h, cw, ch);
    return grains.length ? { source, grains, x, y: y + head, w, h } : null;
}

function drawSand(ctx, t, style) {
    const { source, grains, x, y, w, h } = style.sand;
    const { ch } = style;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.translate(x, y);
    // Reveal the live layout behind the grains without scaling or tinting it.
    if (t < 0.56) {
        ctx.drawImage(source, 0, 0);
        ctx.globalCompositeOperation = 'destination-out';
        for (let row = 0; row < h; row += ch) {
            const edge = (t - sandFront(0, row / h)) * w / sandSweep;
            if (edge <= 0) continue;
            const fade = ctx.createLinearGradient(edge - 0.15 * w, 0, edge, 0);
            fade.addColorStop(0, '#000');
            fade.addColorStop(1, 'transparent');
            ctx.fillStyle = fade;
            ctx.fillRect(0, row, w, ch);
        }
        ctx.globalCompositeOperation = 'source-over';
    }
    drawGrains(ctx, grains, t, ch, h);
}

function drawGrains(ctx, grains, t, ch, h) {
    let color = -1;
    for (const g of grains) {
        const u = (t - g.start) / g.life;
        if (u <= 0 || u >= 1) continue;
        const gust = u * (0.45 + 0.55 * u);
        const arc = ch * Math.sin(Math.PI * u);
        const angle = g.phase + g.spin * u;
        const px = g.x + g.dx * gust + arc * g.curl * 0.6 * Math.cos(angle);
        const py = g.y + g.dy * u + arc *
            (g.curl * Math.sin(angle) + 0.45 * Math.sin(g.y / h * 8 + u * 4));
        if (color !== g.color) {
            color = g.color;
            ctx.fillStyle = '#' + color.toString(16).padStart(6, '0');
        }
        const size = g.size * (1 - 0.76 * u);
        ctx.globalAlpha = smooth(u / 0.10) * (1 - smooth((u - 0.16) / 0.84));
        ctx.fillRect(px, py, size * (1 + gust), size);
    }
}

// Opposite windows share a single integer-pixel seam, so there is neither
// a gap nor a blended duplicate of the text at fractional display scales.
function slideOffsets(width, direction, t) {
    const u = clamp(t);
    const progress = smooth(u);
    const outgoing = -direction * Math.round(width * progress);
    return { outgoing, incoming: outgoing + direction * width };
}

function slide(ctx, old, live, direction, t, style) {
    const { width, height } = ctx.canvas;
    const { outgoing, incoming } = slideOffsets(width, direction, t);
    ctx.drawImage(old, outgoing, 0);
    ctx.drawImage(live, incoming, 0);
    const seam = direction > 0 ? incoming : incoming + width;
    const fade = Math.sin(Math.PI * t);
    if (style.glass) {
        // Tint existing pixels only. A shadow painted over clear pixels would
        // introduce a dark stripe and change the glass opacity at the seam.
        ctx.globalCompositeOperation = 'source-atop';
        ribbon(ctx, true, seam, 0, height, style, fade * 0.32);
        return;
    }
    const edge = ctx.createLinearGradient(seam, 0, seam - direction * style.cw * 3, 0);
    edge.addColorStop(0, style.light ? 'rgba(0,0,0,.15)' : 'rgba(0,0,0,.38)');
    edge.addColorStop(1, 'transparent');
    ctx.globalAlpha = fade;
    ctx.fillStyle = edge;
    ctx.fillRect(seam, 0, -direction * style.cw * 3, height);
    ribbon(ctx, true, seam, 0, height, style, fade * 0.48);
}

// All rows use screen coordinates. Pane count and focus never affect the
// sweep's position, including where it crosses a title or a shared divider.
function entryRows(term) {
    const buf = term.buffer.active;
    const rows = [];
    const stride = Math.max(1, Math.ceil(term.cols * term.rows / 13000));
    for (let y = 0; y < term.rows; y++) {
        const line = buf.getLine(buf.baseY + y);
        const cells = [];
        for (let x = y % stride; line && x < term.cols; x += stride) {
            const cell = line.getCell(x);
            if (!cell || cell.isInvisible() || !cell.getWidth()) continue;
            // Fill half the blank cells with a stable pattern as the glyphs change.
            const hash = Math.imul(x * 101 + y * 37, 0x9e3779b1);
            if (!cell.getChars().trim() && ((hash ^ (hash << 13)) < 0)) continue;
            cells.push(x);
        }
        rows.push(cells);
    }
    return rows;
}

// Reveal the actual xterm layers. Painting a translucent background over
// them would expose the entire session before the wave reaches the text.
function entryMask(host, live, overlay, head, win) {
    const masks = new Map();
    let stops = 'transparent, transparent';
    function apply() {
        const height = live.height + head;
        // CSS masks use CSS pixels, while the overlay uses device pixels.
        const radius = Math.hypot(live.width, height) / 2 * host.clientWidth / live.width;
        for (const layer of host.children) {
            if (layer === overlay || !layer.style ||
                !(layer === live || layer.tagName === 'CANVAS' || layer.className === 'kael-liquid-cursor' || layer.className === 'kael-pane-viewports')) continue;
            if (!masks.has(layer)) masks.set(layer, layer.style.maskImage);
            // Title and status canvases cover only a strip of the viewport.
            const title = layer.className === 'kael-pane-title-layer';
            const status = layer.className === 'kael-status-motion';
            const h = (title || status) && layer.height || live.height;
            const y = title ? 0 : status ? height - h : head;
            layer.style.maskImage = `radial-gradient(circle ${radius}px at 50% ${100 * (height / 2 - y) / h}%, ${stops})`;
        }
    }
    // The status and SIXEL canvases may be created after renderRows starts.
    const observer = win.MutationObserver && new win.MutationObserver(apply);
    observer?.observe(host, { childList: true });
    return {
        reveal(front, band) {
            const edge = front + band * 0.24;
            stops = edge <= 0 ? 'transparent, transparent' :
                `black ${100 * front}%, transparent ${100 * edge}%`;
            apply();
        },
        restore() {
            observer?.disconnect();
            for (const [layer, previous] of masks) layer.style.maskImage = previous;
        },
    };
}

// Keep the grass-green hue fixed as the inner highlight fades outwards.
const entryDark = Array.from({ length: 32 }, (_, i) => `hsl(86, 54%, ${62 - i}%)`);
const entryLight = Array.from({ length: 32 }, (_, i) => `hsl(86, 54%, ${25 + i}%)`);

function revealEntry(ctx, rows, style, t) {
    const { cw, ch, head, light } = style;
    const { width, height } = ctx.canvas;
    const symbols = '01<>/+=:{}[]#&*%';
    const palette = light ? entryLight : entryDark;
    const step = Math.floor(t * 20);
    // One radius for both axes, reaching the corners at the end of the sweep.
    const cx = width / 2, cy = height / 2;
    const radius = Math.hypot(cx, cy);
    const band = 0.28;
    const front = (0.6 * smooth(t) + 0.4 * t) * (1 + band) - band;
    style.mask.reveal(front, band);
    ctx.font = 'bold ' + Math.round(Math.min(ch * 0.85, cw * 1.6)) + 'px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let row = 0; row < rows.length; row++) {
        const y = head + (row + 0.5) * ch - (row === 0 ? style.shift : row === rows.length - 1 ? style.footer : 0);
        const dy = y - cy;
        for (const col of rows[row]) {
            const x = (col + 0.5) * cw;
            const phase = (Math.hypot(x - cx, dy) / radius - front) / band;
            if (phase <= 0 || phase >= 1) continue;
            const seed = Math.imul(col * 101 + row * 37 + step, 0x9e3779b1) >>> 12;
            ctx.globalAlpha = Math.min(1, phase / 0.24, (1 - phase) / 0.4);
            ctx.fillStyle = palette[Math.round(smooth((phase - 0.24) / 0.76) * (palette.length - 1))];
            ctx.fillText(symbols[(seed ^ (seed >>> 8)) % symbols.length], x, y);
        }
    }
}

function paint(ctx, kind, t, old, live, before, after, style) {
    const { cw, ch, head } = style;
    const { width, height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    if (kind === 'attach') {
        revealEntry(ctx, style.entry, style, t);
    } else if (kind === 'window') {
        slide(ctx, old, live, Math.sign(after.index - before.index), t, style);
    } else if (kind === 'float' || kind === 'tile') {
        const out = kind === 'float';
        floatDock(ctx, out ? old : live, out ? live : old, out ? before.active : after.active,
            out ? after.active : before.active, out ? t : 1 - t, style);
    } else if (kind === 'zoom' || kind === 'restore') {
        const zoom = kind === 'zoom';
        dockZoom(ctx, zoom ? old : live, zoom ? live : old,
            zoom ? before.active : after.active, zoom ? t : 1 - t, style);
    } else if (kind === 'close') {
        drawSand(ctx, t, style);
    } else if (kind === 'split') {
        drawOpening(ctx, style.opening, style, t * openingMs);
    } else if (kind === 'resize') {
        // Highlight only the moving edge. Limit overshoot even for a large drag.
        const a = rail(before.active, style), b = rail(after.active, style);
        for (const [vertical, prev, next] of [[true, a.x, b.x], [true, a.x + a.w, b.x + b.w],
            [false, a.y, b.y], [false, a.y + a.h, b.y + b.h]]) {
            if (prev === next) continue;
            const offset = Math.sign(next - prev) * Math.min(cw * 0.55, Math.abs(next - prev) * 0.22);
            const at = next - offset * Math.cos(t * 3 * Math.PI) * (1 - t) ** 2;
            // For a shared divider the upper stroke is clear of the lower pane title.
            const line = !vertical && next === b.y ? head + after.active.y * ch + style.gap : at;
            const start = vertical ? b.y + ch / 2 : b.x;
            const end = vertical ? b.y + b.h : b.x + b.w;
            ribbon(ctx, vertical, line, start, end, style, (1 - t) ** 1.5);
        }
    } else {
        trace(ctx, after.active, style, t * duration.focus);
    }
    ctx.restore();
}

const duration = { attach: 800, focus: sweepMs + flashMs, split: openingMs, close: 520, zoom: 380, restore: 380, float: 380, tile: 380, resize: 240, window: 320 };

// The sweep masks only the unswept part of a full-brightness border.
// Start the breathing cycle from the peak after the brief dimming overlay.
function pulseBrightness(elapsed, period = 4000) {
    const delta = Math.max(0, elapsed - duration.focus);
    const phase = 2 * (delta % period) / period;
    return 1 - 0.48 * smooth(phase <= 1 ? phase : 2 - phase);
}

// Kael's title and status accent are the unmodulated border colour. Only
// retime a matching RGB pulse, leaving progress and notification colours alone.
function focusBase(term, layout, rgb) {
    if (!rgb?.startsWith('02')) return;
    const buf = term.buffer.active, p = layout.active;
    const line = buf.getLine(buf.baseY + p.y);
    const candidates = [];
    for (let x = p.x + 1; x < p.x + p.w - 1; x++) {
        const c = line?.getCell(x);
        if (c?.isBold() && c.isFgRGB?.()) {
            candidates.push(c.getFgColor());
            break;
        }
    }
    const status = buf.getLine(buf.baseY + term.rows - 1)?.getCell(0);
    if (status?.isBgRGB?.()) candidates.push(status.getBgColor());
    const value = parseInt(rgb.slice(2), 16);
    for (const candidate of candidates) {
        const base = [16, 8, 0].map(n => candidate >> n & 255);
        const actual = [16, 8, 0].map(n => value >> n & 255);
        const ratio = Math.max(...actual) / Math.max(...base);
        if (ratio >= 0.51 && ratio <= 1 && base.every((c, i) => Math.abs(c * ratio - actual[i]) <= 1.5)) {
            return base;
        }
    }
}

function attachPaneMotion(term, settings = {}) {
    const doc = term.element?.ownerDocument;
    const win = doc?.defaultView;
    if (!win || settings.enabled === false || settings.paneMotion === false) return;
    const media = win.matchMedia('(prefers-reduced-motion: reduce)');
    const events = new win.AbortController();
    let lastSplit = -Infinity;
    let previous, overlay, frame, sliding, zooming, pulse, opening, promptTimer, prefix = false;
    let maskedLayers, entryLayers, pendingHost, pendingTimer, imageRender;
    let entering = false;
    let missingTimer;
    function clearMissingTimer() {
        if (missingTimer !== undefined) win.clearTimeout(missingTimer);
        missingTimer = undefined;
    }
    function focusPulse(period) {
        if (!pulse) return;
        const elapsed = win.performance.now() - pulse.start;
        return { ...pulse, brightness: pulseBrightness(elapsed, period) };
    }
    function stop() {
        entering = false;
        if (pendingTimer !== undefined) win.clearTimeout(pendingTimer);
        pendingTimer = undefined;
        if (pendingHost) pendingHost.host.style.opacity = pendingHost.opacity;
        pendingHost = undefined;
        entryLayers?.restore();
        entryLayers = undefined;
        win.cancelAnimationFrame(frame);
        if (promptTimer !== undefined) win.clearTimeout(promptTimer);
        promptTimer = undefined;
        opening?.dispose();
        opening = undefined;
        imageRender?.dispose();
        imageRender = undefined;
        maskedLayers?.restore();
        maskedLayers = undefined;
        overlay?.remove();
        overlay = undefined;
        sliding = zooming = undefined;
        prefix = false;
    }
    function reset() {
        clearMissingTimer();
        stop();
        pulse = previous = undefined;
    }
    const opts = { signal: events.signal, capture: true, passive: true };
    term.element.addEventListener('keydown', event => {
        // Let repeated default tmux window shortcuts reverse an in-flight slide.
        if (sliding || zooming) {
            if (['Control', 'Shift', 'Meta', 'Alt'].includes(event.key)) return;
            if (event.ctrlKey && event.key === 'b') {
                prefix = true;
                return;
            }
            const toggleFloat = event.key === 'F' || event.key === '@' ||
                (event.shiftKey && (event.code === 'KeyF' || event.code === 'Digit2'));
            const toggle = zooming?.floating ? toggleFloat : event.key === 'z';
            if (prefix && (zooming ? toggle : /^[npl0-9]$/.test(event.key))) {
                prefix = false;
                return;
            }
        }
        stop();
    }, opts);
    term.element.addEventListener('pointerdown', stop, opts);
    media.addEventListener('change', reset, opts);
    doc.addEventListener('visibilitychange', reset, opts);
    const resize = term.onResize(() => {
        // Compact margins can fit an extra row as soon as the first border
        // arrives. Keep the pending entry or its running clock across the fit.
        if (entering || entryLayers) previous = undefined;
        else reset();
    });
    // Arm only on a fresh alternate buffer, then require Kael OSC borders.
    // Resizing, switching windows or a transient gap in frame metadata must
    // never replay an entrance in an already attached session.
    const buffer = term.buffer.onBufferChange(() => {
        reset();
        entering = settings.attachReveal !== false && term.buffer.active.type === 'alternate' &&
            !doc.hidden && !media.matches;
    });

    function update(live, frames, title = {}, footer = 0, colors, deviceCell) {
        if (!live?.parentElement || doc.hidden || media.matches) return reset();
        const host = live.parentElement;
        const head = title.headroom ?? 0;
        const background = colors?.background?.css ?? term.options?.theme?.background ?? '#101315';
        const rgba = colors?.background?.rgba;
        const transparent = title.alpha || term.options?.allowTransparency || (rgba !== undefined && (rgba & 255) !== 255) ||
            /^transparent$|^rgba\(|^#[\da-f]{6}(?!ff)[\da-f]{2}$/i.test(background);
        const imageLayer = () => host.querySelector?.('canvas.xterm-image-layer');
        const next = readLayout(term, frames);
        if (frames?.size) clearMissingTimer();
        if (!next) {
            if (entryLayers) return;
            if (!entering) {
                // The prefix guide and pane menus can cut through a divider.
                // Keep the last complete layout and capture it before xterm
                // paints the obstruction. Repeated border pulses must not replace it.
                const buf = term.buffer.active;
                if (!previous || buf.baseY !== buf.viewportY) return reset();
                // A clear and the replacement OSC packets can span two paints.
                // Bound the wait when no Kael borders remain at all.
                if (!frames?.size && missingTimer === undefined) {
                    missingTimer = win.setTimeout(reset, 250);
                }
                if (!previous.source) {
                    const cellHeight = deviceCell?.height ?? Math.round(live.height / term.rows);
                    const height = head + Math.min(live.height, cellHeight * previous.bottom - previous.footer);
                    previous.source = capture(height, transparent, imageLayer());
                }
                return;
            }
            // The first OSC border can arrive before the remaining panes.
            // Only hold confirmed Kael frames, and never leave a blank screen.
            if (frames?.size && !pendingHost && host.style) {
                pendingHost = { host, opacity: host.style.opacity };
                host.style.opacity = '0';
                pendingTimer = win.setTimeout(stop, 250);
            }
            return;
        }
        next.footer = footer;
        const before = previous;
        const kind = entering && term.buffer.active.type === 'alternate' ? 'attach' : transition(before, next);
        entering = false;
        previous = next;
        if (!kind) return;
        pulse = undefined;
        const plan = kind === 'split' ? splitPlan(before, next) : null;
        const floating = kind === 'float' || kind === 'tile';
        const zoom = floating || kind === 'zoom' || kind === 'restore';
        const anchor = kind === 'zoom' || kind === 'tile' ? before.active : next.active;
        const turn = zoom && zooming && zooming.floating === floating &&
            zooming.kind !== kind && same(zooming.anchor, anchor);
        const interrupted = (turn || (kind === 'window' && sliding)) ? overlay : null;
        const reverse = turn || (interrupted && sliding?.from === next.index);
        const phase = reverse ? 1 - (turn ? zooming : sliding).progress : 0;
        stop();
        if (!host.clientWidth || !host.clientHeight || (kind === 'split' && !plan)) return;
        const rgbBg = rgba === undefined ? parseInt(background.slice(1, 7), 16) : rgba >>> 8;
        const movingGrid = zoom || kind === 'window';
        const glass = (movingGrid || plan) && transparent;
        const light = ((rgbBg >> 16) * 0.21 + ((rgbBg >> 8) & 255) * 0.72 + (rgbBg & 255) * 0.07) > 150;
        // xterm's ResizeObserver may round the canvas independently from its
        // device cell grid. Use the same integer offsets as the text renderer.
        const cw = deviceCell?.width ?? Math.round(live.width / next.cols);
        const ch = deviceCell?.height ?? Math.round(live.height / next.rows);
        if (cw < 1 || ch < 1) return;
        const stroke = Math.min(cw, Math.floor(ch / 2), Math.max(1, Math.round(live.width / host.clientWidth)));
        const gap = Math.min(Math.floor((cw - stroke) / 2), Math.floor((ch - 2 * stroke) / 2));
        const titleGaps = [];
        const titleRow = frames.get(next.active.y);
        for (let i = next.active.x; i < next.active.x + next.active.w; i++) {
            const f = titleRow.get(i);
            if (f?.mode !== 1 || f.boxGlyph) continue;
            if (titleGaps.at(-1)?.[1] === i) titleGaps.at(-1)[1]++;
            else titleGaps.push([i, i + 1]);
        }
        const edge = frames.get(next.active.y + 1)?.get(next.active.x)?.edges[2];
        const rgb = edge?.colors?.slice(0, 8);
        const accent = rgb?.startsWith('02') ? '#' + rgb.slice(2) : '#b1e969';
        const style = { cw, ch, accent, stroke, layout: title.layout, scale: live.width / host.clientWidth, gap, head, shift: title.shift ?? 0, titleGaps,
            background, glass, footer, light, tip: light ? '#284d34' : '#f7fff1' };
        overlay = doc.createElement('canvas');
        let sourceHeight = live.height;
        overlay.width = live.width;
        overlay.height = head + (kind === 'attach' ? live.height : Math.min(live.height, ch * next.bottom - footer));
        overlay.style.cssText = `position:absolute;left:0;top:${-100 * head / live.height}%;width:100%;height:${100 * overlay.height / live.height}%;pointer-events:none;z-index:7`;
        overlay.setAttribute('aria-hidden', 'true');
        const ctx = overlay.getContext('2d');
        if (!ctx) return stop();
        // xterm paints compact top titles on a separate layer above the grid.
        // Capture both at their native resolution, excluding the raised status bar.
        // Gitoui draws the branch tree on xterm's separate SIXEL canvas.
        // Composite it before dockZoom/floatDock cut the pane body, so it
        // follows the same geometry as the commit rows in both directions.
        function capture(height, alpha, graphics, image = doc.createElement('canvas')) {
            if (image.width !== live.width) image.width = live.width;
            if (image.height !== height) image.height = height;
            const snapshot = image.getContext('2d');
            if (!snapshot) return null;
            snapshot.clearRect(0, 0, image.width, image.height);
            if (!alpha) {
                snapshot.fillStyle = background;
                snapshot.fillRect(0, 0, image.width, image.height);
            }
            snapshot.drawImage(live, 0, head);
            if (graphics?.width && graphics.height) {
                // SIXEL uses CSS pixels while the text grid uses device pixels.
                snapshot.drawImage(graphics, 0, head, live.width, live.height);
            }
            if (title.canvas) snapshot.drawImage(title.canvas, 0, 0);
            return image;
        }
        if (kind === 'attach') {
            overlay.className = 'kael-attach-reveal';
            overlay.style.zIndex = '9';
            style.mask = entryLayers = entryMask(host, live, overlay, head, win);
            style.entry = entryRows(term);
        }
        // Splits draw accents over the live grid from frame zero. Replaying
        // a snapshot here would also replay its background over the new pane.
        let old = interrupted && !reverse ? interrupted : null;
        if (movingGrid && !old) {
            old = before.source || capture(overlay.height, glass, imageLayer());
            if (!old) return stop();
        }
        if ((floating || (glass && kind === 'window')) && before.footer > footer) {
            // The last tiled pane may have raised the status row by a few
            // pixels. Exclude those pixels when the new layout has no footer lift.
            const oldCtx = old.getContext('2d');
            const delta = before.footer - footer;
            clearDockArea(oldCtx, style, 0, old.height - delta, old.width, delta);
        }
        if (kind === 'close') {
            style.sand = captureInk(closingPane(before, next), live, style);
            if (!style.sand) return stop();
        }
        if (plan) {
            opening = createOpening(term, plan, rail(plan.pane, style), live, () => {
                if (promptTimer !== undefined) win.clearTimeout(promptTimer);
                promptTimer = undefined;
                tick(win.performance.now());
            });
            style.opening = opening;
            overlay.className = 'kael-pane-open';
        }
        if (kind === 'window') sliding = { from: before.index, progress: phase };
        if (zoom) {
            style.cursors = kind === 'zoom' || kind === 'float' ? [before.cursor, next.cursor] : [next.cursor, before.cursor];
            zooming = { kind, anchor, floating, progress: phase };
            overlay.className = floating ? 'kael-dock-float' : 'kael-dock-zoom';
        }
        let current, capturedImage, imageDirty = false;
        host.appendChild(overlay);
        if (movingGrid) {
            maskedLayers = maskSnapshotLayers(term, live, title.canvas, overlay.height - head, glass);
            maskedLayers.hideImage(imageLayer());
            // The first text frame may precede the resized graph. Coalesce
            // later image updates into the next tick, keeping the source fixed.
            imageRender = term.onRender?.(() => {
                const layer = imageLayer();
                if (layer || capturedImage) imageDirty = true;
                maskedLayers.hideImage(layer);
            });
        }
        const start = win.performance.now();
        const durationMs = plan && start - lastSplit < 650 ? 300 : duration[kind];
        if (plan) lastSplit = start;
        if (kind === 'attach') paint(ctx, kind, 0, old, current, before, next, style);
        if (kind === 'focus' || plan) {
            const base = focusBase(term, next, rgb);
            if (base) {
                pulse = { pane: next.active, base, start: start + durationMs - duration.focus };
                style.accent = 'rgb(' + base.join(',') + ')';
            }
            // Mask the first frame synchronously to avoid flashing the whole perimeter.
            paint(ctx, kind, 0, old, current, before, next, style);
        }
        function tick(now) {
            const t = phase + Math.max(0, (now - start) / durationMs);
            if (sliding) sliding.progress = t;
            if (zooming) zooming.progress = t;
            if (!live.isConnected || !host.clientWidth || !live.width || !live.height) return stop();
            if (live.width !== overlay.width || live.height !== sourceHeight) {
                if (kind !== 'attach') return stop();
                sourceHeight = live.height;
                overlay.width = live.width;
                overlay.height = head + sourceHeight;
                overlay.style.top = `${-100 * head / sourceHeight}%`;
                overlay.style.height = `${100 * overlay.height / sourceHeight}%`;
                style.cw = Math.round(live.width / term.cols);
                style.ch = Math.round(sourceHeight / term.rows);
                style.entry = entryRows(term);
            }
            if (plan ? !opening.advance(t * openingMs, now - start) : t >= 1) {
                if ((kind === 'focus' || plan) && pulse) term.refresh(next.active.y, next.active.y + next.active.h - 1);
                return stop();
            }
            if (movingGrid) {
                const layer = imageLayer();
                maskedLayers.hideImage(layer);
                if (!current || imageDirty || layer !== capturedImage) {
                    current = capture(overlay.height, glass, layer, current);
                    if (!current) return stop();
                    capturedImage = layer;
                    imageDirty = false;
                }
            }
            paint(ctx, kind, t, old, current, before, next, style);
            if (opening?.waiting) {
                // No frame loop while waiting for a slow shell.
                promptTimer = win.setTimeout(stop, Math.max(0, promptTimeout - (now - start)));
            } else frame = win.requestAnimationFrame(tick);
        }
        // renderRows still holds the previous image here. Wait for xterm to
        // repaint before capturing the destination, without flashing it first.
        if (kind === 'close') {
            paint(ctx, kind, 0, old, current, before, next, style);
        } else if (old) ctx.drawImage(interrupted ?? old, 0, 0);
        frame = win.requestAnimationFrame(tick);
    }

    function needsFullLayout(frames, allFrames) {
        if (entering) return Boolean(frames?.size || pendingHost);
        // Only promote a partial repaint once the covered layout is readable.
        return Boolean(previous?.source && frames?.size && readLayout(term, allFrames()));
    }
    return { update, reset, focusPulse, needsFullLayout, dispose() {
        reset();
        events.abort();
        resize.dispose();
        buffer.dispose();
    } };
}

module.exports = { floatingGeometry, dockGeometry, attachPaneMotion, readLayout, transition, sweepStrength, sandGrains, drawGrains, slideOffsets, closingPane, pulseBrightness, focusBase, flashDim };

'use strict';
// The command palette uses the short title, e.g. "┌── CPU ──┐".
const panelTitle = /[╭┌]─+\s*(?:CPU|GPU)\s*(?:·\s*(?:核心|训练)(?:概览|监控)|─)/;

const codexTitle = /[╭┌]─+\s*Codex\s*·\s*(?:项目与会话|会话概览)/;
function monitorBounds(term, buffer, title = panelTitle, first = 0, last = term.rows - 1) {
    const line = y => buffer.getLine(buffer.viewportY + y);
    for (let top = first; top <= last && top < term.rows - 1; top++) {
        const header = line(top);
        if (!title.test(header?.translateToString(true))) continue;
        // Cell indices differ from string offsets when the title contains CJK.
        let left = -1;
        for (let x = 0; x < term.cols; x++) {
            const ch = header.getCell(x)?.getChars();
            if (ch === '╭' || ch === '┌') left = x;
            if (left < 0 || (ch !== '╮' && ch !== '┐')) continue;
            if (!title.test(header.translateToString(true, left, x))) continue;
            for (let bottom = top + 1; bottom < term.rows; bottom++) {
                const corner = line(bottom)?.getCell(left)?.getChars();
                if (corner === '╰' || corner === '└') return { top, bottom, left, right: x };
            }
        }
    }
    return null;
}

// Both shapes share an outer path. Inset the outline instead of stroking
// across the cell boundary, including at fractional display scales.
function drawSegment(ctx, x, y, width, height, scale, filled, color) {
    // Keep fractional insets so the gap scales smoothly across display densities.
    const gap = Math.max(0.5, 0.55 * scale);
    const w = width - gap;
    const h = Math.max(3, Math.min(height * 0.25, width * 0.69));
    const slant = Math.min(w * 0.25, h * 0.38);
    const inset = Math.min(scale * 0.8, h / 4, (w - slant) / 4);
    const cx = x + width / 2, cy = y + height / 2;
    function contour(d) {
        const dy = h / 2 - d;
        const dx = (w - slant) / 2 - d * Math.hypot(1, slant / h);
        const skew = slant * dy / h;
        ctx.moveTo(cx - dx + skew, cy - dy);
        ctx.lineTo(cx + dx + skew, cy - dy);
        ctx.lineTo(cx + dx - skew, cy + dy);
        ctx.lineTo(cx - dx - skew, cy + dy);
        ctx.closePath();
    }
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    contour(0);
    if (!filled) {
        ctx.globalAlpha *= 0.20;
        contour(inset);
    }
    ctx.fill('evenodd');
    ctx.restore();
}

// Recognize the whole meter inside a Codex popup, using terminal columns
// rather than UTF-16 offsets for the label and the two end markers.
function contextMeter(buffer, bounds, row, col) {
    const line = buffer.getLine(buffer.viewportY + row);
    const above = buffer.getLine(buffer.viewportY + row - 1);
    const char = x => line?.getCell(x)?.getChars();
    let first = col, last = col;
    while (first > bounds.left && char(first) === '━') first--;
    while (last < bounds.right && char(last) === '━') last++;
    if (char(first) === '╺') {
        if (last === first) last++;
        while (last < bounds.right && char(last) === '━') last++;
    } else if (char(last) === '╸' && first === last) {
        first--;
        while (first > bounds.left && char(first) === '━') first--;
    }
    if (char(first) !== '╺' || char(last) !== '╸' || last - first < 5) return null;
    const text = above?.translateToString(true, first, last + 1) || '';
    const match = /^上下文\s*(?:≈\s*)?(\d+(?:\.\d+)?)%\s*(?:([\d,]+) \/ ([\d,]+))?/.exec(text);
    // The small hover card puts its percentage after the bar.
    const inline = !match && /上下文\s*$/.test(line.translateToString(true, bounds.left, first)) &&
        /^\s*(\d+(?:\.\d+)?)%/.exec(line.translateToString(true, last + 1, bounds.right));
    if (!match && !inline) return null;
    const ratio = match?.[2] && !text.includes('…') ?
        Number(match[2].replaceAll(',', '')) / Number(match[3].replaceAll(',', '')) : Number((match || inline)[1]) / 100;
    return { first, last, ratio: Math.max(0, Math.min(1, ratio)) };
}

function drawContextMeter(ctx, meter, row, width, height) {
    // Use square ends for both rectangles. Snap the horizontal edges
    // to physical pixels; preserve subpixel coverage at the advancing end.
    const x = Math.round((meter.first + 0.25) * width);
    const length = Math.round((meter.last + 0.75) * width) - x;
    const h = Math.max(2, Math.round(height * 0.26));
    const y = Math.round((row + 0.5) * height - h / 2);
    const fill = length * meter.ratio;
    ctx.save();
    try {
        ctx.fillStyle = '#354035';
        ctx.fillRect(x, y, length, h);
        if (!fill) return;
        const ramp = ctx.createLinearGradient(x, y, x + fill, y);
        const warm = meter.ratio >= 0.8;
        ramp.addColorStop(0, warm ? '#b1e969' : '#43d6a0');
        ramp.addColorStop(1, warm ? (meter.ratio >= 0.95 ? '#ff846c' : '#f3ce78') : '#b1e969');
        ctx.fillStyle = ramp;
        ctx.fillRect(x, y, fill, h);
    } finally {
        ctx.restore();
    }
}

// Confine the fading strokes to the workspace. Never replace the frame or
// rule characters inside a conversation, file name or another application.
function divider(ctx, col, row, bounds, width, height, glyph, buffer) {
    const x = Math.round((col + 0.5) * width);
    const y = Math.round((row + 0.5) * height);
    const weight = Math.max(1, Math.round(height / 26));
    const top = bounds.top + 6, bottom = bounds.bottom - 5;
    // Check both ends even during partial repaints, without matching text in the transcript.
    const split = glyph !== '─' && row >= top && row <= bottom &&
        buffer.getLine(buffer.viewportY + top)?.getCell(col)?.getChars() === '┬' &&
        buffer.getLine(buffer.viewportY + bottom)?.getCell(col)?.getChars() === '┴';
    const join = split && ((glyph === '┬' && row === top) || (glyph === '┴' && row === bottom));
    if (!join && glyph !== '─' && glyph !== '│') return false;
    const vertical = glyph === '│';
    const metric = vertical && (row === bounds.top + 2 || row === bounds.top + 3);
    const left = Math.round(col * width), right = Math.round((col + 1) * width);
    const start = Math.round(row * height), end = Math.round((row + 1) * height);
    const dx = x - Math.floor(weight / 2), dy = y - Math.floor(weight / 2);
    // Draw all three arms on the same pixel grid as the surrounding rules.
    // Native box glyphs can be one pixel off at odd cell sizes.
    if (split) {
        ctx.save();
        ctx.fillStyle = '#58674c';
        if (join) ctx.fillRect(left, dy, right - left, weight);
        const from = glyph === '┬' ? dy + weight : start;
        const to = glyph === '┴' ? dy : end;
        ctx.fillRect(dx, from, weight, to - from);
        ctx.restore();
        return true;
    }
    const low = vertical ? (metric ? bounds.top + 2 : top) * height : (bounds.left + 1) * width;
    const high = vertical ? (metric ? bounds.top + 4 : bounds.bottom - 5) * height : bounds.right * width;
    if (high <= low || (vertical && (y < low || y > high))) return false;
    const gradient = vertical ? ctx.createLinearGradient(x, low, x, high) : ctx.createLinearGradient(low, y, high, y);
    gradient.addColorStop(0, 'rgba(72,83,62,0)');
    gradient.addColorStop(metric ? .5 : .12, '#58674c');
    if (!metric) gradient.addColorStop(.88, '#58674c');
    gradient.addColorStop(1, 'rgba(72,83,62,0)');
    ctx.save();
    ctx.fillStyle = gradient;
    if (vertical) ctx.fillRect(dx, start, weight, end - start);
    else ctx.fillRect(left, dy, right - left, weight);
    ctx.restore();
    return true;
}

const usageTitle = /[╭┌]─+\s*(?:MEM\s*·\s*内存|DSK\s*·\s*磁盘)占用分析/;

// Cache by canvas layer, never across terminals. Header discovery on ordinary
// shell output only needs to inspect the rows xterm has marked dirty.
const usageCache = new WeakMap();
function usagePanel(layer, term, buffer, first, last) {
    let state = usageCache.get(layer);
    if (!state || state.buffer !== buffer || state.viewport !== buffer.viewportY ||
        state.rows !== term.rows || state.cols !== term.cols) {
        state = { buffer, viewport: buffer.viewportY, rows: term.rows, cols: term.cols };
        usageCache.set(layer, state);
        first = 0;
        last = term.rows - 1;
    }
    const old = state.bounds;
    if (!old || (first <= old.top && last >= old.top) || (first <= old.bottom && last >= old.bottom)) {
        const bounds = monitorBounds(term, buffer, usageTitle, old ? 0 : first, old ? term.rows - 1 : last);
        if (!bounds || !old || bounds.top !== old.top || bounds.bottom !== old.bottom ||
            bounds.left !== old.left || bounds.right !== old.right) {
            state.bounds = bounds;
            state.mapTop = undefined;
            state.runs = [];
        }
    }
    return state;
}

function usageRuns(line, left, right, cell) {
    const runs = [];
    let previous = null;
    for (let x = left; x < right; x++) {
        const c = line?.getCell(x, cell);
        const bg = c?.isBgDefault?.() ? null : c?.getBgColor?.();
        const color = bg == null ? null : (c.isBgRGB?.() ? 0x1000000 + bg : bg);
        if (color === previous) continue;
        if (previous !== null) runs[runs.length - 1].right = x;
        if (color !== null) runs.push({ left: x, right, color });
        previous = color;
    }
    return runs;
}

// Keep full tile geometry for partial repaints, even when only its last row
// changes. Unchanged rows don't require reading any xterm cells.
function usageTiles(buffer, state, first, last) {
    const { bounds } = state;
    const line = row => buffer.getLine(buffer.viewportY + row);
    const left = bounds.left + 3, right = bounds.right - 2, bottom = bounds.bottom - 2;
    if (state.mapTop === undefined || first <= state.mapTop) {
        let top = bounds.top + 1;
        while (top < bottom && !line(top)?.translateToString(true, left, right)?.startsWith('▦  占用分布')) top++;
        if (top !== state.mapTop) {
            state.mapTop = top;
            state.runs = [];
            state.tiles = null;
        }
    }
    if (last <= state.mapTop || first >= bottom) return [];
    const scratch = buffer.getNullCell?.();
    for (let row = state.mapTop + 1; row < bottom; row++) {
        const old = state.runs[row];
        if (old && (row < first || row > last)) continue;
        const runs = usageRuns(line(row), left, right, scratch);
        if (old && old.length === runs.length && old.every((r, i) =>
            r.left === runs[i].left && r.right === runs[i].right && r.color === runs[i].color)) continue;
        state.runs[row] = runs;
        state.tiles = null;
    }
    if (state.tiles) return state.tiles;
    const tiles = [];
    let previous = new Map();
    for (let row = state.mapTop + 1; row < bottom; row++) {
        const current = new Map();
        for (const run of state.runs[row]) {
            let tile = previous.get(run.left);
            if (!tile || tile.right !== run.right || tile.color !== run.color) {
                tile = { ...run, top: row };
                tiles.push(tile);
            }
            tile.bottom = row + 1;
            current.set(run.left, tile);
        }
        previous = current;
    }
    state.tiles = tiles;
    return tiles;
}

// Canvas gradients use the transform in effect at paint time. Share a single
// normalised light field across tiles, including after resizing.
const cushions = new WeakMap();
function cushion(ctx) {
    let glow = cushions.get(ctx);
    if (!glow) {
        glow = ctx.createRadialGradient(.38, .30, .04, .47, .45, .73);
        glow.addColorStop(0, 'rgba(228,255,246,.12)');
        glow.addColorStop(.36, 'rgba(196,230,255,.025)');
        glow.addColorStop(.62, 'rgba(12,23,40,.105)');
        glow.addColorStop(.82, 'rgba(7,16,29,.23)');
        glow.addColorStop(1, 'rgba(4,10,20,.37)');
        cushions.set(ctx, glow);
    }
    return glow;
}

function shadeUsage(ctx, tiles, width, height, first, last) {
    for (const tile of tiles) {
        if (tile.top > last || tile.bottom <= first) continue;
        const x = Math.round(tile.left * width), y = Math.round(tile.top * height);
        const w = Math.round(tile.right * width) - x, h = Math.round(tile.bottom * height) - y;
        const start = Math.round(Math.max(first, tile.top) * height);
        const end = Math.round(Math.min(last + 1, tile.bottom) * height);
        ctx.save();
        try {
            // Normalise each tile independently, including long thin rectangles.
            ctx.translate(x, y);
            ctx.scale(w, h);
            ctx.fillStyle = cushion(ctx);
            ctx.fillRect(0, (start - y) / h, 1, (end - start) / h);
        } finally { ctx.restore(); }
    }
}

// Match the right-aligned table in usage.py. Paint the whole track once,
// including zero values, so fractional device scales leave no seams.
function usageMeter(buffer, bounds, row, col, cell, layer, width, height) {
    const columns = bounds.right - bounds.left - 1;
    if (columns < 78 || row < bounds.top + 5 || row >= bounds.bottom - 2) return null;
    const count = Math.min(74, Math.floor(columns / 3));
    const end = bounds.right - 12, start = end - count;
    if (col !== start) return null;
    const line = buffer.getLine(buffer.viewportY + row);
    if (line?.getCell(bounds.right - 4)?.getChars() !== '%') return null;
    let ticks = 0;
    while (ticks < count && line.getCell(start + ticks)?.getChars() === '━') ticks++;
    if (ticks < count && line.getCell(start + ticks)?.getChars() !== '─') return null;
    const ctx = layer._ctx;
    if (!ctx.roundRect) return null;
    const fg = cell.getFgColor();
    const color = cell.isFgRGB() ? '#' + fg.toString(16).padStart(6, '0') :
        layer._themeService?.colors?.ansi?.[fg]?.css;
    if (ticks && !color) return null;
    const x = Math.round(start * width), span = Math.round(end * width) - x;
    const weight = Math.max(3, Math.round(height * .20));
    const y = Math.round((row + .5) * height - weight / 2);
    function pill(length, fill) {
        ctx.beginPath();
        ctx.roundRect(x, y, length, weight, Math.min(weight, length) / 2);
        ctx.fillStyle = fill;
        ctx.fill();
    }
    ctx.save();
    try {
        pill(span, 'rgba(153,172,165,.15)');
        if (ticks) {
            const length = Math.round((start + ticks) * width) - x;
            pill(length, color);
            if (ticks > 1) {
                const light = ctx.createLinearGradient(x, y, x + length, y);
                light.addColorStop(0, 'rgba(12,27,40,.20)');
                light.addColorStop(.8, 'rgba(255,255,255,0)');
                light.addColorStop(1, 'rgba(255,255,255,.15)');
                pill(length, light);
            }
        }
    } finally { ctx.restore(); }
    return end;
}

function withMonitorBars(term, layer, dimensions, draw) {
    const buffer = term.buffer.active;
    const { width, height } = dimensions.device.cell;
    if (buffer.type !== 'alternate' || term.hasSelection?.() || width < 4 || height < 6) {
        usageCache.delete(layer);
        return draw();
    }
    const native = layer._drawChars;
    const scale = height / dimensions.css.cell.height;
    let bounds, codex, usage;
    const background = layer._drawBackground;
    const usageBounds = () => {
        if (usage === undefined) usage = monitorBounds(term, buffer, usageTitle);
        return usage;
    };
    if (background && layer._ctx?.createRadialGradient) {
        layer._drawBackground = function (first, last) {
            background.call(this, first, last);
            const state = usagePanel(layer, term, buffer, first, last);
            usage = state.bounds;
            if (!usage || last <= usage.top || first >= usage.bottom) return;
            const tiles = usageTiles(buffer, state, first, last);
            shadeUsage(layer._ctx, tiles, width, height, first, last);
        };
    }
    const meters = new Map();
    let meterRow = -1, meterEnd = -1, meterStart = -1;
    layer._drawChars = function (cell, col, row) {
        const glyph = cell.getChars();
        if (usage && (glyph === '━' || glyph === '─')) {
            if (row === meterRow && col >= meterStart && col < meterEnd) return;
            const end = usageMeter(buffer, usage, row, col, cell, layer, width, height);
            if (end !== null) {
                meterRow = row;
                meterStart = col;
                meterEnd = end;
                return;
            }
        }
        if ((glyph === '│' || glyph === '─' || glyph === '┬' || glyph === '┴') && cell.isFgRGB?.() && cell.getFgColor() === 0x48533e) {
            if (codex === undefined) codex = monitorBounds(term, buffer, codexTitle);
            if (codex && col > codex.left + 1 && col < codex.right - 1 &&
                row > codex.top && row < codex.bottom && divider(layer._ctx, col, row, codex, width, height, glyph, buffer)) return;
        }
        if ((glyph === '╺' || glyph === '━' || glyph === '╸') &&
            !cell.isInverse() && !cell.isInvisible()) {
            if (glyph === '━' && cell.isBold?.() && usageBounds() &&
                col > usage.left && col < usage.right && row > usage.top && row < usage.bottom) {
                const fg = cell.getFgColor();
                const color = cell.isFgRGB() ? '#' + fg.toString(16).padStart(6, '0') :
                    layer._themeService?.colors?.ansi?.[fg]?.css;
                if (color) {
                    const ctx = layer._ctx;
                    const thickness = Math.max(3, Math.round(height * .16));
                    const x = Math.round(col * width);
                    ctx.save();
                    ctx.fillStyle = color;
                    ctx.fillRect(x, Math.round((row + .5) * height - thickness / 2),
                        Math.round((col + 1) * width) - x, thickness);
                    ctx.restore();
                    return;
                }
            }
            if (codex === undefined) codex = monitorBounds(term, buffer, codexTitle);
            if (codex && col > codex.left && col < codex.right && row > codex.top && row < codex.bottom) {
                let meter = meters.get(row);
                if (!meter) {
                    meter = contextMeter(buffer, codex, row, col);
                    if (meter) {
                        meters.set(row, meter);
                        drawContextMeter(layer._ctx, meter, row, width, height);
                    }
                }
                if (meter && col >= meter.first && col <= meter.last) return;
            }
        }
        if ((glyph !== '▰' && glyph !== '▱') || cell.isInverse() || cell.isInvisible()) {
            return native.apply(this, arguments);
        }
        if (bounds === undefined) bounds = monitorBounds(term, buffer);
        if (!bounds || col <= bounds.left || col >= bounds.right || row <= bounds.top || row >= bounds.bottom) {
            return native.apply(this, arguments);
        }
        const colors = layer._themeService?.colors;
        const fg = cell.getFgColor();
        const color = glyph === '▱' ? colors?.foreground?.css :
            cell.isFgRGB() ? '#' + fg.toString(16).padStart(6, '0') :
            cell.isFgPalette() ? colors?.ansi[fg]?.css : colors?.foreground?.css;
        if (!color) return native.apply(this, arguments);
        drawSegment(layer._ctx, col * width, row * height, width, height, scale, glyph === '▰', color);
    };
    try { return draw(); } finally {
        layer._drawChars = native;
        if (background) layer._drawBackground = background;
    }
}

module.exports = { withMonitorBars, monitorBounds, contextMeter, drawContextMeter, codexTitle };

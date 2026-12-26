'use strict';
// The command palette uses the short title, e.g. "┌── CPU ──┐".
const panelTitle = /[╭┌]─+\s*(?:CPU|GPU)\s*(?:·\s*(?:核心|训练)(?:概览|监控)|─)/;

const codexTitle = /[╭┌]─+\s*Codex\s*·\s*(?:项目与会话|会话概览)/;
function monitorBounds(term, buffer, title = panelTitle) {
    const line = y => buffer.getLine(buffer.viewportY + y);
    for (let top = 0; top < term.rows - 1; top++) {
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

function withMonitorBars(term, layer, dimensions, draw) {
    const buffer = term.buffer.active;
    const { width, height } = dimensions.device.cell;
    if (buffer.type !== 'alternate' || term.hasSelection?.() || width < 4 || height < 6) return draw();
    const native = layer._drawChars;
    const scale = height / dimensions.css.cell.height;
    let bounds, codex;
    const meters = new Map();
    layer._drawChars = function (cell, col, row) {
        const glyph = cell.getChars();
        if ((glyph === '│' || glyph === '─' || glyph === '┬' || glyph === '┴') && cell.isFgRGB?.() && cell.getFgColor() === 0x48533e) {
            if (codex === undefined) codex = monitorBounds(term, buffer, codexTitle);
            if (codex && col > codex.left + 1 && col < codex.right - 1 &&
                row > codex.top && row < codex.bottom && divider(layer._ctx, col, row, codex, width, height, glyph, buffer)) return;
        }
        if ((glyph === '╺' || glyph === '━' || glyph === '╸') &&
            !cell.isInverse() && !cell.isInvisible()) {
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
    try { return draw(); } finally { layer._drawChars = native; }
}

module.exports = { withMonitorBars, monitorBounds, contextMeter, drawContextMeter, codexTitle };

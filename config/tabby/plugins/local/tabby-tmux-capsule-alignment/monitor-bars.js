'use strict';
// The command palette uses the short title, e.g. "┌── CPU ──┐".
const panelTitle = /[╭┌]─+\s*(?:CPU|GPU)\s*(?:·\s*(?:核心|训练)(?:概览|监控)|─)/;

function monitorBounds(term, buffer) {
    const line = y => buffer.getLine(buffer.viewportY + y);
    for (let top = 0; top < term.rows - 1; top++) {
        const header = line(top);
        if (!panelTitle.test(header?.translateToString(true))) continue;
        // Cell indices differ from string offsets when the title contains CJK.
        let left = -1;
        for (let x = 0; x < term.cols; x++) {
            const ch = header.getCell(x)?.getChars();
            if (ch === '╭' || ch === '┌') left = x;
            if (left < 0 || (ch !== '╮' && ch !== '┐')) continue;
            if (!panelTitle.test(header.translateToString(true, left, x))) continue;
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

function withMonitorBars(term, layer, dimensions, draw) {
    const buffer = term.buffer.active;
    const { width, height } = dimensions.device.cell;
    if (buffer.type !== 'alternate' || term.hasSelection?.() || width < 4 || height < 6) return draw();
    const native = layer._drawChars;
    const scale = height / dimensions.css.cell.height;
    let bounds;
    layer._drawChars = function (cell, col, row) {
        const glyph = cell.getChars();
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

module.exports = { withMonitorBars };

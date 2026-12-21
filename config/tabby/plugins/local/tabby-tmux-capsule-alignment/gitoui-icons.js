'use strict';

// Rust emits one-cell Nerd Font fallbacks. In Tabby, use the neighbouring
// padding to draw the same symbols at a consistent weight across font scales.
const icons = new Set(['', '󰅣', '', '', '', '', '']);

// Both the References panel and inline tags use the xterm atlas baseline.
// Line padding makes the center of a grid cell differ from the visible ink.
function bookmarkCenter(layer, height, bold) {
    const ctx = layer._ctx;
    if (!layer._getFont || !ctx.measureText) return height / 2;
    ctx.save();
    ctx.font = layer._getFont(bold, false);
    ctx.textBaseline = 'ideographic';
    const metrics = ctx.measureText('H0');
    ctx.restore();
    const center = layer._deviceCharTop + layer._deviceCharHeight +
        (metrics.actualBoundingBoxDescent - metrics.actualBoundingBoxAscent) / 2;
    return Number.isFinite(center) ? center : height / 2;
}

function drawIcon(ctx, icon, x, y, cw, ch, colour, scale, selected, center) {
    const size = Math.min(cw * 1.72, ch * 0.79);
    const stroke = Math.min(size * 0.17, Math.max(1.4 * scale, size * 0.113));
    ctx.save();
    ctx.translate((x + 0.5) * cw, y * ch + center);
    ctx.scale(size / 16, size / 16);
    ctx.fillStyle = ctx.strokeStyle = colour;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = stroke * 16 / size;
    const dot = (dx, dy, radius) => {
        ctx.beginPath();
        ctx.arc(dx, dy, radius, 0, Math.PI * 2);
        ctx.fill();
    };
    ctx.beginPath();
    switch (icon) {
        case '󰅣':
            ctx.scale(0.94, 0.94);
            ctx.moveTo(-4, 5);
            ctx.bezierCurveTo(-9, 5, -9, -2, -5, -2);
            ctx.bezierCurveTo(-4, -8, 4, -8, 5, -2);
            ctx.bezierCurveTo(9, -1, 9, 5, 4, 5);
            ctx.closePath(); ctx.stroke();
            break;
        case '':
            ctx.lineJoin = 'miter';
            ctx.moveTo(-4.5, -6); ctx.lineTo(4.5, -6);
            ctx.lineTo(4.5, 6); ctx.lineTo(0, 3.75); ctx.lineTo(-4.5, 6);
            ctx.closePath(); ctx.stroke();
            break;
        case '':
            ctx.moveTo(0, 5); ctx.lineTo(0, -5);
            ctx.moveTo(-4, -1); ctx.lineTo(0, -5); ctx.lineTo(4, -1); ctx.stroke();
            break;
        case '':
            ctx.moveTo(-4, 0); ctx.lineTo(-1, 3); ctx.lineTo(4, -3); ctx.stroke();
            break;
        case '':
            if (selected) ctx.lineWidth *= 1.16;
            ctx.moveTo(-2, -4.5); ctx.lineTo(2.5, 0); ctx.lineTo(-2, 4.5); ctx.stroke();
            break;
        default:
            ctx.arc(0, 0, icon === '' ? 6 : 4, 0, Math.PI * 2);
            ctx.stroke();
            if (icon === '') dot(0, 0, 2.25);
    }
    ctx.restore();
}

// The Powerline fallback is a full semicircle. In Canvas use the same
// small radius at both ends, leaving the arrow and text cells intact.
function drawSelectionEnds(layer, line, col, row, width, height, scale, rgb, cols) {
    const ctx = layer._ctx;
    const radius = Math.min(Math.round(3 * scale), width / 2, height / 2);
    const top = row * height;
    ctx.save();
    ctx.fillStyle = layer._alpha && rgb === comparison ? comparisonTint : '#' + rgb.toString(16).padStart(6, '0');
    ctx.beginPath();
    ctx.roundRect(col * width, top, width, height, [radius, 0, 0, radius]);
    ctx.fill();

    // A type badge can split the fill. Stop at a pane edge or the inspector,
    // never round a badge, an overlaid popup or a neighbouring selection.
    let end = col + 1;
    while (end < cols) {
        const cell = line.getCell(end);
        if (!cell || !cell.isBgRGB() || /[│┃╭╰┌└]/u.test(cell.getChars()) && cell.getBgColor() !== rgb) break;
        end++;
    }
    const last = line.getCell(end - 1);
    const background = layer._themeService?.colors?.background?.css;
    if (end > col + 2 && last?.getBgColor() === rgb && !last.getChars().trim() &&
        (layer._alpha || background)) {
        const right = (end - 1) * width;
        ctx.beginPath();
        ctx.rect(right, top, width, height);
        ctx.roundRect(right, top, width, height, [0, radius, radius, 0]);
        ctx.clip('evenodd');
        if (layer._alpha) ctx.clearRect(right, top, width, height);
        else {
            ctx.fillStyle = background;
            ctx.fillRect(right, top, width, height);
        }
    }
    ctx.restore();
}

// ANSI has no alpha channel. Keep the theme's preblended fallback for
// opaque renderers and let the Canvas background show through in Tabby.
const comparison = 0x2d7870;
const comparisonTint = 'rgba(66, 217, 200, 0.5)';

function withGitouiIcons(term, layer, dimensions, draw) {
    const buffer = term.buffer?.active;
    if (buffer?.type !== 'alternate' || term.hasSelection?.()) return draw();
    const native = layer._drawChars;
    const { width, height } = dimensions.device.cell;
    const scale = height / dimensions.css.cell.height;
    let gitoui;
    const tagCenters = [];
    const fill = layer._fillCells;
    if (layer._alpha && fill) {
        layer._fillCells = function (x, y, count, rows) {
            const ctx = layer._ctx;
            if (rows !== 1 || ctx.fillStyle !== '#2d7870') return fill.apply(this, arguments);
            const line = buffer.getLine(buffer.viewportY + y);
            const cell = line?.getCell(x);
            if (!cell?.isBgRGB() || cell.getBgColor() !== comparison || cell.isInverse())
                return fill.apply(this, arguments);
            if (gitoui === undefined) {
                gitoui = false;
                for (let i = 0; i < term.rows; i++) {
                    const text = buffer.getLine(buffer.viewportY + i)?.translateToString(true);
                    if (text && /\bgitoui\s*(?:[│┃]|$)/.test(text)) { gitoui = true; break; }
                }
            }
            if (!gitoui && !line.translateToString(true).includes('Comparison:'))
                return fill.apply(this, arguments);
            ctx.save();
            try {
                ctx.fillStyle = comparisonTint;
                return fill.apply(this, arguments);
            } finally { ctx.restore(); }
        };
    }
    layer._drawChars = function (cell, col, row) {
        const icon = cell.getChars();
        const cap = icon === '';
        if ((!cap && (!icons.has(icon) || !cell.isBold())) || !cell.isFgRGB() ||
            cell.isInverse() || cell.isInvisible()) {
            return native.apply(this, arguments);
        }
        const line = buffer.getLine(buffer.viewportY + row);
        const before = col > 0 ? line?.getCell(col - 1)?.getChars() || ' ' : ' ';
        const next = line?.getCell(col + 1);
        if (cap) {
            if (next?.getChars() !== '' || !next.isBold() || !next.isBgRGB() ||
                next.getBgColor() !== cell.getFgColor()) return native.apply(this, arguments);
        } else if ((next?.getChars() || ' ') !== ' ' || (before !== ' ' && before !== '')) {
            return native.apply(this, arguments);
        }
        // Probe only on a matching icon, once per redraw. A tmux pane can
        // start below row zero, so do not assume the header is the first row.
        if (gitoui === undefined) {
            gitoui = false;
            for (let y = row - 1; y >= 0; y--) {
                const text = buffer.getLine(buffer.viewportY + y)?.translateToString(true);
                if (text && /\bgitoui\s*(?:[│┃]|$)/.test(text)) { gitoui = true; break; }
            }
        }
        if (!gitoui) return native.apply(this, arguments);
        if (cap) {
            return drawSelectionEnds(layer, line, col, row, width, height, scale, cell.getFgColor(), term.cols);
        }
        const rgb = '#' + cell.getFgColor().toString(16).padStart(6, '0');
        let center = height / 2;
        if (icon === '') {
            // Inline tags have one space after the icon, sidebar tags have two.
            const label = line?.getCell(col + 2);
            const text = label?.getChars() === ' ' ? line.getCell(col + 3) : label;
            const bold = Boolean(text?.isBold?.());
            center = tagCenters[Number(bold)] ??= bookmarkCenter(layer, height, bold);
        }
        drawIcon(layer._ctx, icon, col, row, width, height, rgb, scale, before === '', center);
    };
    try { return draw(); } finally {
        layer._drawChars = native;
        if (fill) layer._fillCells = fill;
    }
}

module.exports = { withGitouiIcons };

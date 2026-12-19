'use strict';

// Different Codex launches can use different Ada shades in adjacent tmux
// panes. Resolve each background run independently, including partial redraws.
const surfaces = new Map();
for (const [composer, history] of [[0x1e1e1e, 0x282828], [0x323232, 0x3c3c3c]]) {
    surfaces.set('#' + composer.toString(16), { color: composer, composer });
    surfaces.set('#' + history.toString(16), { color: history, composer });
}
const foreground = 0xcacaca;

// Match xterm's glyph atlas baseline. Use a stable sample so that typing
// or repainting a single padding row never moves the rules independently.
function inputCenter(layer, height) {
    const ctx = layer._ctx;
    if (!layer._getFont || !ctx.measureText) return height / 2;
    ctx.save();
    ctx.textBaseline = 'ideographic';
    function center(text, bold) {
        ctx.font = layer._getFont(bold, false);
        const metrics = ctx.measureText(text);
        return layer._deviceCharTop + layer._deviceCharHeight +
            (metrics.actualBoundingBoxDescent - metrics.actualBoundingBoxAscent) / 2;
    }
    const midpoint = (center('›', true) + center('Aa0', false)) / 2;
    ctx.restore();
    return Number.isFinite(midpoint) ? midpoint : height / 2;
}

// xterm clears the dirty rows before painting background runs. Leave the
// original surface exposed and let its foreground pass draw all text.
function withCodexInput(term, layer, dimensions, draw) {
    const buffer = term.buffer?.active;
    const fill = layer._fillCells;
    if (!fill || !buffer?.getNullCell || term.hasSelection?.()) return draw();

    const cell = buffer.getNullCell();
    const { width, height } = dimensions.device.cell;
    const ctx = layer._ctx;
    let midpoint;
    function matches(x, y, color) {
        if (y < 0 || y >= term.rows) return false;
        const line = buffer.getLine(buffer.viewportY + y);
        return line?.getCell(x, cell) && !cell.isInverse() && cell.isBgRGB() &&
            cell.getBgColor() === color;
    }
    function prompt(x, y, color) {
        return matches(x, y, color) && cell.getChars() === '›' && cell.isBold() &&
            cell.isFgRGB() && cell.getFgColor() === foreground;
    }
    function inputRow(x, y, { color, composer }) {
        // Padding above a prompt and continuation lines may be repainted alone.
        if (prompt(x, y + 1, color)) return true;
        for (let row = y; matches(x, row, color); row--) {
            if (prompt(x, row, color)) return true;
        }
        // The prompt can scroll above the tmux pane while its text remains.
        if (color === composer || !matches(x, y, color) || !cell.isFgRGB() ||
            cell.getFgColor() !== foreground || cell.getChars().trim()) return false;
        for (let row = y + 1; row < term.rows; row++) {
            if (prompt(x, row, composer)) return true;
            if (/[─┌└╭╰]/u.test(cell.getChars())) break;
        }
        return false;
    }

    layer._fillCells = function (x, y, count, rows) {
        const surface = surfaces.get(ctx.fillStyle);
        if (!surface || rows !== 1 || count < 2 || !matches(x, y, surface.color) ||
            !inputRow(x, y, surface)) return fill.apply(this, arguments);
        const { color, composer } = surface;
        if (color !== composer) return;

        const top = !matches(x, y - 1, color);
        const bottom = !matches(x, y + 1, color);
        if (top === bottom || !matches(x, y, color) || cell.getChars().trim()) return;
        const inset = Math.round(width / 2);
        midpoint ??= inputCenter(layer, height);
        // Bring both rules inward equally, staying inside the padding rows.
        const offset = Math.round(height * 0.1);
        const center = Math.max(offset, Math.min(height - 1 - offset, Math.round(midpoint - 0.5)));
        const lineY = y * height + center + (top ? offset : -offset);
        const left = x * width + inset;
        const length = count * width - 2 * inset;
        const tint = ctx.createLinearGradient(left, 0, left + length, 0);
        tint.addColorStop(0, 'rgba(188, 202, 194, 0)');
        tint.addColorStop(0.05, 'rgba(188, 202, 194, 0.24)');
        tint.addColorStop(0.95, 'rgba(188, 202, 194, 0.24)');
        tint.addColorStop(1, 'rgba(188, 202, 194, 0)');
        ctx.save();
        ctx.fillStyle = tint;
        ctx.fillRect(left, lineY, length, 1);
        ctx.restore();
    };
    try { return draw(); } finally { layer._fillCells = fill; }
}

module.exports = { withCodexInput };

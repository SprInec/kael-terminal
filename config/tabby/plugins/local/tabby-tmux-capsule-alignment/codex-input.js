'use strict';

// Different Codex launches can use different Ada shades in adjacent tmux
// panes. Resolve each background run independently, including partial redraws.
const surfaces = new Map();
for (const [composer, history] of [[0x1e1e1e, 0x282828], [0x323232, 0x3c3c3c]]) {
    surfaces.set('#' + composer.toString(16), { color: composer, composer });
    surfaces.set('#' + history.toString(16), { color: history, composer });
}
const foreground = 0xcacaca;
const panelOpacity = 0.15;
const panelStyle = 'rgba(0, 0, 0, ' + panelOpacity + ')';
const selection = 0x63a8f8;
const menuBase = 0x18212a;
const menuStyle = '#' + menuBase.toString(16);
const menuSelection = 0xb1e969;
const menuSelectionOpacity = 0.20;
const menuSelectionStyle = 'rgba(177, 233, 105, 0.20)';
function blend(base, channels, opacity) {
    return channels.reduce((rgb, channel, index) => {
        const under = base >> (16 - 8 * index) & 255;
        return (rgb << 8) | Math.round(under + (channel - under) * opacity);
    }, 0);
}
function menuComposite(layer) {
    const base = (layer._themeService?.colors?.background?.rgba ?? 0x171717ff) >>> 8;
    return blend(base, [0xb1, 0xe9, 0x69], menuSelectionOpacity);
}
const selectionOpacity = 0.32;
const selectionChannels = [selection >> 16, selection >> 8 & 255, selection & 255];
const selectionStyle = 'rgba(' + [...selectionChannels, selectionOpacity].join(', ') + ')';
const rgbMode = 0x03000000;
const dimFlag = 0x08000000;

// xterm checks glyph contrast against the cell background, even when the
// canvas has already painted a translucent replacement for that background.
function blend(base, channels, opacity) {
    return channels.reduce((rgb, channel, index) => {
        const under = base >> (16 - 8 * index) & 255;
        return (rgb << 8) | Math.round(under + (channel - under) * opacity);
    }, 0);
}

function selectionBackground(layer, approval) {
    let base = (layer._themeService?.colors?.background?.rgba ?? 0x171717ff) >>> 8;
    if (approval) base = blend(base, [0, 0, 0], panelOpacity);
    return blend(base, selectionChannels, selectionOpacity);
}

// A custom justification can replace the question, and the selected row
// can precede the identifying option. Check the entire popup on each redraw.
const approvalQuestion = /^Would you like to (?:run the following command|grant these permissions|make the following edits|send input to the existing terminal)\?/iu;
const approvalOption = /^(?:Yes, (?:just this once|proceed|grant these permissions|and (?:don['’]t ask again|allow (?:these permissions|this host)))|No, (?:and tell Codex|continue without running it|and block this host)|Allow (?:and don['’]t ask me again|for this session))\b/iu;

const activeTab = 0x4c4c4c;
const menuColors = new Set([selection, activeTab, 0x232323, 0x383838,
    ...Array.from(surfaces.values(), surface => surface.color)]);
const menuStyles = new Map(Array.from(menuColors, color => ['#' + color.toString(16), color]));
const menuHint = /Back to bottom|Select Model and Effort|Update Model Permissions|Loading permission profiles|Resume a previous|usage settings.*esc/iu;
const menuKeys = /(?:enter|select|tabs|copy all|navigate|↑\/↓).*·.*esc (?:back|close|cancel|dismiss|exit)/iu;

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

    // Popups replace the composer. Look for Ada's selected chevron or
    // keyboard hints inside a continuous panel, never across a pane divider.
    const panels = [];
    const highlights = new Map();
    const drawChars = layer._drawChars;
    function panelCell(x, y) {
        return y >= 0 && y < term.rows && x >= 0 && x < term.cols &&
            buffer.getLine(buffer.viewportY + y)?.getCell(x, cell) &&
            !cell.isInverse() && cell.isBgRGB() && menuColors.has(cell.getBgColor());
    }
    function menuPanel(x, y, count) {
        const cached = panels.find(p => x >= p.left && x + count <= p.right && y >= p.top && y < p.end);
        if (cached) return cached;
        if (!panelCell(x, y)) return null;
        let left = x, right = x + count, top = y, end = y + 1;
        while (panelCell(left - 1, y)) left--;
        while (panelCell(right, y)) right++;
        while (panelCell(left, top - 1)) top--;
        while (panelCell(left, end)) end++;
        let codex = false, approval = false;
        for (let row = top; row < end; row++) {
            const line = buffer.getLine(buffer.viewportY + row);
            const text = line?.translateToString(true, left, right) ?? '';
            const label = text.replace(/^\s*(?:›\s*)?(?:\d+[.)]\s*)?/u, '');
            if (approvalQuestion.test(label) || approvalOption.test(label)) approval = true;
            if (codex && approval) break;
            if (codex) continue;
            const arrow = /^ *›/u.exec(text);
            if (arrow && panelCell(left + arrow[0].length - 1, row) &&
                cell.getBgColor() === selection && cell.isFgRGB() && cell.getFgColor() === 0x00002e) {
                codex = true;
            }
            if (menuHint.test(text) || menuKeys.test(text)) codex = true;
        }
        const panel = { left, right, top, end, codex, approval };
        panels.push(panel);
        return panel;
    }

    layer._fillCells = function (x, y, count, rows) {
        const style = ctx.fillStyle;
        if (style === menuStyle && rows === 1 && matches(x, y, menuBase)) {
            const line = buffer.getLine(buffer.viewportY + y);
            // Respect xterm's native background run. Expanding across adjacent
            // cells with the same tmux color can cross the menu's left/right edge.
            const left = Math.max(0, x);
            const right = Math.min(term.cols, x + count);
            const inset = Math.min(1, Math.floor((right - left) / 4));
            const highlightLeft = left + inset;
            const highlightRight = right - inset;
            if (highlightRight <= highlightLeft) return;
            let selected = false;
            for (let col = 0; col < term.cols; col++) {
                if (!line?.getCell(col, cell)) break;
                if (!cell.isInverse() && cell.isBgRGB() && cell.getBgColor() === menuBase &&
                    cell.isFgRGB() && cell.getFgColor() === menuSelection && cell.isBold()) {
                    selected = true;
                    break;
                }
            }
            ctx.save();
            if (selected) {
                ctx.fillStyle = menuSelectionStyle;
                ctx.fillRect(highlightLeft * width, y * height,
                    (highlightRight - highlightLeft) * width, height);
                if (!highlights.has(y)) highlights.set(y, []);
                highlights.get(y).push({ start: highlightLeft, end: highlightRight,
                    bg: menuComposite(layer), menu: true });
            } else {
                ctx.clearRect(highlightLeft * width, y * height,
                    (highlightRight - highlightLeft) * width, height);
            }
            ctx.restore();
            return;
        }
        const bg = menuStyles.get(style);
        if (bg === undefined || rows !== 1 || !matches(x, y, bg)) return fill.apply(this, arguments);
        const surface = surfaces.get(style);
        if (!surface || count < 2 || !inputRow(x, y, surface)) {
            const panel = menuPanel(x, y, count);
            if (!panel?.codex) return fill.apply(this, arguments);
            if (panel.approval) {
                ctx.save();
                ctx.fillStyle = panelStyle;
                ctx.fillRect(x * width, y * height, count * width, height);
                ctx.restore();
            }
            if (bg === selection) {
                if (!highlights.has(y)) highlights.set(y, []);
                panel.blended ??= selectionBackground(layer, panel.approval);
                highlights.get(y).push({ start: x, end: x + count, bg: panel.blended });
                ctx.save();
                ctx.fillStyle = selectionStyle;
                ctx.fillRect(x * width, y * height, count * width, height);
                ctx.restore();
            } else if (bg === activeTab) {
                ctx.save();
                ctx.fillStyle = 'rgba(145, 199, 255, 0.72)';
                ctx.fillRect(x * width, (y + 1) * height - 1, count * width, 1);
                ctx.restore();
            }
            return;
        }
        const { color, composer } = surface;
        if (color !== composer) {
            ctx.save();
            ctx.fillStyle = panelStyle;
            ctx.fillRect(x * width, y * height, count * width, height);
            ctx.restore();
            return;
        }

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
    layer._drawChars = function (glyph, x, y) {
        const highlight = highlights.get(y)?.find(run => x >= run.start && x < run.end);
        if (!highlight || !glyph.isBgRGB() ||
                glyph.getBgColor() !== (highlight.menu ? menuBase : selection) || glyph.isInverse()) {
            return drawChars.apply(this, arguments);
        }
        const { fg, bg } = glyph;
        // Keep translucent menu and selection fills while giving xterm the
        // composite background it needs for contrast correction.
        if (!highlight.menu)
            glyph.fg = (fg & 0xff000000) | rgbMode | (glyph.isBold() ? 0xffffff : 0xe6f2ff);
        glyph.bg = (bg & 0xff000000 & ~dimFlag) | rgbMode | highlight.bg;
        try {
            return drawChars.apply(this, arguments);
        } finally {
            glyph.fg = fg;
            glyph.bg = bg;
        }
    };
    try { return draw(); } finally {
        layer._fillCells = fill;
        layer._drawChars = drawChars;
    }
}

module.exports = { withCodexInput };

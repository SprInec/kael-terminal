'use strict';

// Paired with Kael's Blink highlight groups. The RGB values double as
// dark-theme fallbacks in terminals without Canvas alpha compositing.
const treeSelection = '#235653'; // tmux tree-mode-selection-style
const cursorLine = '#23291e'; // Kael Catppuccin Mocha CursorLine
const completionBorder = 0x7bcdb0; // ZLE completion.zsh
// Zsh complist ma, including shells that predate the teal background.
const nativeSelection = new Set(['#214540', '#354528']);
const selectionTint = 'rgba(66, 217, 200, 0.24)';
const underlineFlag = 1 << 28;
const surfaces = new Map([
    [cursorLine, 'rgba(35, 41, 30, 0.50)'],
    [treeSelection, 'rgba(66, 217, 200, 0.30)'],
    ['#121313', null],
    ['#384627', 'rgba(177, 233, 105, 0.24)'],
    ['#244235', 'rgba(92, 217, 170, 0.24)'],
    ['#242b21', 'rgba(165, 187, 139, 0.12)'],
    ['#77876a', 'rgba(165, 187, 139, 0.68)'],
]);

function withBlinkMenu(term, layer, dimensions, draw) {
    const buffer = term.buffer.active;
    const fill = layer._fillCells;
    const chars = layer._drawChars;
    if (term.hasSelection?.()) return draw();
    const ctx = layer._ctx;
    const { width, height } = dimensions.device.cell;
    let legacyRow = -1, nextCell = -1, inkEnd;
    // tmux may park the cursor in another pane or below the menu during
    // partial redraws. Look above the painted row, once per legacy run.
    let promptRow;
    function belowPrompt(y) {
        if (promptRow !== undefined && y > promptRow) return true;
        for (let row = y - 1; row >= 0; row--) {
            const line = buffer.getLine(buffer.viewportY + row);
            if (line?.translateToString(true).includes('❯ ')) {
                promptRow = row;
                return true;
            }
        }
        return false;
    }
    // ZLE uses the normal buffer directly and the alternate one inside tmux.
    if (chars) layer._drawChars = function (cell, x, y) {
        if ((cell.fg & underlineFlag || cell.isBgRGB?.()) && !cell.isInverse() && !cell.isInvisible()) {
            const marked = cell.isBgRGB() && (cell.getBgColor() === 0x214540 || cell.getBgColor() === 0x354528);
            const green = (cell.fg & underlineFlag) && (cell.isFgRGB() ? cell.getFgColor() === 0xb1e969 :
                cell.isFgPalette() && cell.getFgColor() === 2);
            // Old shells only mark the foreground. Normal selections already
            // received their tint during the background pass.
            if (marked || (green && cell.isBold() && cell.isBgDefault() && belowPrompt(y))) {
                if (!marked) {
                    // Defer spaces until another glyph confirms they belong
                    // inside this candidate rather than to column padding.
                    if (y !== legacyRow || x !== nextCell) inkEnd = undefined;
                    legacyRow = y;
                    nextCell = x + cell.getWidth();
                    if (cell.getChars().trim()) {
                        const start = inkEnd ?? x;
                        ctx.save();
                        ctx.fillStyle = selectionTint;
                        ctx.fillRect(start * width, y * height, (nextCell - start) * width, height);
                        ctx.restore();
                        inkEnd = nextCell;
                    }
                }
                const fg = cell.fg;
                // Keep text attributes while forcing RGB white in older tmux shells.
                cell.fg = (fg & 0xfc000000 & ~underlineFlag) | 0x03ffffff;
                try { return chars.apply(this, arguments); }
                finally { cell.fg = fg; }
            }
        }
        if (!cell.isFgRGB() || cell.getFgColor() !== completionBorder ||
            cell.isInverse() || !/^[─│╭╮╰╯┬┴]$/u.test(cell.getChars())) {
            return chars.apply(this, arguments);
        }
        const alpha = ctx.globalAlpha;
        ctx.globalAlpha = alpha * 0.40;
        try { return chars.apply(this, arguments); }
        finally { ctx.globalAlpha = alpha; }
    };
    if (fill) layer._fillCells = function (x, y, count, rows) {
        const style = ctx.fillStyle;
        const menu = nativeSelection.has(style);
        if (!menu && buffer.type !== 'alternate') return fill.apply(this, arguments);
        const tint = menu ? selectionTint : surfaces.get(style);
        if (tint === undefined || rows !== 1) return fill.apply(this, arguments);
        const line = buffer.getLine(buffer.viewportY + y);
        const cell = line?.getCell(x);
        if (!cell?.isBgRGB() || cell.isInverse() || cell.getBgColor() !== parseInt(style.slice(1), 16)) {
            return fill.apply(this, arguments);
        }
        if (menu) {
            // Zsh colors the full column. Use terminal cell widths so a
            // final wide glyph keeps both columns and interior spaces stay lit.
            const end = x + count;
            let first = end, last = x;
            for (let col = x; col < end; col++) {
                const glyph = line.getCell(col, cell);
                if (!glyph?.getChars().trim()) continue;
                if (first === end) first = col;
                last = col + glyph.getWidth();
            }
            if (last <= first) return;
            x = first;
            count = Math.min(last, end) - first;
        }
        // The background pass runs before text. Only tint this run, even
        // when scrolling repaints a single row of the scrollbar.
        ctx.save();
        if (!menu && style !== treeSelection && style !== cursorLine) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.20)';
            ctx.fillRect(x * width, y * height, count * width, height);
        }
        if (tint) {
            ctx.fillStyle = tint;
            ctx.fillRect(x * width, y * height, count * width, height);
        }
        ctx.restore();
    };
    try { return draw(); } finally {
        if (chars) layer._drawChars = chars;
        if (fill) layer._fillCells = fill;
    }
}

module.exports = { withBlinkMenu };

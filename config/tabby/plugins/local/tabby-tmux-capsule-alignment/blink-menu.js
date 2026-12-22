'use strict';

// Paired with Kael's Blink highlight groups. The RGB values double as
// dark-theme fallbacks in terminals without Canvas alpha compositing.
const treeSelection = '#235653'; // tmux tree-mode-selection-style
const cursorLine = '#23291e'; // Kael Catppuccin Mocha CursorLine
const completionBorder = 0x7bcdb0; // ZLE completion.zsh
const nativeSelection = '#354528'; // Zsh complist ma in terminal-tools.zsh
const surfaces = new Map([
    [nativeSelection, 'rgba(177, 233, 105, 0.22)'],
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
    // ZLE uses the normal buffer directly and the alternate one inside tmux.
    if (chars) layer._drawChars = function (cell) {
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
        if (style !== nativeSelection && buffer.type !== 'alternate') return fill.apply(this, arguments);
        const tint = surfaces.get(style);
        if (tint === undefined || rows !== 1) return fill.apply(this, arguments);
        const cell = buffer.getLine(buffer.viewportY + y)?.getCell(x);
        if (!cell?.isBgRGB() || cell.isInverse() || cell.getBgColor() !== parseInt(style.slice(1), 16)) {
            return fill.apply(this, arguments);
        }
        // The background pass runs before text. Only tint this run, even
        // when scrolling repaints a single row of the scrollbar.
        ctx.save();
        if (style !== nativeSelection && style !== treeSelection && style !== cursorLine) {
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

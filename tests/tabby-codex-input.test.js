'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { withCodexInput } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/codex-input');

function render(rows, selected = false, dirty = rows.map((_, y) => y), metrics) {
    const fills = [], lines = [];
    const ctx = {
        createLinearGradient() {
            const stops = [0, 0.05, 0.95, 1];
            return { addColorStop(position, color) {
                assert.equal(position, stops.shift());
                assert.equal(color, position === 0 || position === 1 ?
                    'rgba(188, 202, 194, 0)' : 'rgba(188, 202, 194, 0.24)');
            } };
        },
        measureText: metrics,
        save() {}, restore() {}, fillRect(...args) {
            lines.push(typeof this.fillStyle === 'string' ? [this.fillStyle, ...args] : args);
        } };
    const fill = (x, y) => fills.push(y);
    const layer = { _ctx: ctx, _fillCells: fill, _deviceCharTop: 3, _deviceCharHeight: 18,
        _getFont: bold => bold ? 'bold' : 'regular' };
    const dims = { device: { cell: { width: 10, height: 24 } }, css: { cell: { height: 24 } } };
    const buffer = {
        viewportY: 10,
        getNullCell: () => ({}),
        getLine: index => ({ getCell(x, cell) {
            const [color, glyph = ' ', column = 3, fg = 0xcacaca] = rows[index - 10];
            return Object.assign(cell, {
                isInverse: () => false, isBgRGB: () => x === column, getBgColor: () => color,
                getChars: () => glyph, isBold: () => glyph === '›',
                isFgRGB: () => true, getFgColor: () => fg,
            });
        } }),
    };
    const term = { rows: rows.length, buffer: { active: buffer }, hasSelection: () => selected };
    withCodexInput(term, layer, dims, () => {
        for (const y of dirty) {
            ctx.fillStyle = '#' + rows[y][0].toString(16);
            layer._fillCells(rows[y][2] ?? 3, y, 60, 1);
        }
    });
    assert.equal(layer._fillCells, fill);
    return { fills, lines };
}

const input = 0x1e1e1e, history = 0x282828;
const tint = 'rgba(0, 0, 0, 0.15)';
test('history gets a continuous tinted background and only the composer gets rules', () => {
    const rows = [[history], [history, '›'], [history], [input], [input, '›'], [input], [input]];
    assert.deepEqual(render(rows), { fills: [], lines: [
        [tint, 30, 0, 600, 24], [tint, 30, 24, 600, 24], [tint, 30, 48, 600, 24],
        [35, 86, 590, 1], [35, 154, 590, 1],
    ] });
    assert.deepEqual(render(rows, false, [2]).lines, [[tint, 30, 48, 600, 24]]);
    assert.deepEqual(render(rows, false, [6]), { fills: [], lines: [[35, 154, 590, 1]] });
    assert.deepEqual(render(rows, true), { fills: [0,1,2,3,4,5,6], lines: [] });
});

test('clipped history needs a matching composer in the same pane', () => {
    const rows = [[history], [history, ' ', 70], [input], [input, '›'], [input]];
    assert.deepEqual(render(rows, false, [0,1]), { fills: [1], lines: [[tint, 30, 0, 600, 24]] });
});

test('ordinary dark fills and other prompt colors pass through', () => {
    assert.deepEqual(render([[input], [history], [input, '›', 3, 0xffffff], [0x333333]]),
        { fills: [0,1,2,3], lines: [] });
});

test('rules follow the optical midpoint of the chevron and text on partial repaints', () => {
    const rows = [[input], [input, '›'], [input]];
    function metrics(text) {
        assert.equal(this.textBaseline, 'ideographic');
        assert.equal(this.font, text === '›' ? 'bold' : 'regular');
        return { actualBoundingBoxAscent: text === '›' ? 8 : 10, actualBoundingBoxDescent: -4 };
    }
    const upper = render(rows, false, [0], metrics).lines[0];
    const lower = render(rows, false, [2], metrics).lines[0];
    // Glyph centers are 15 and 14 pixels below the start of the input row.
    assert.equal((upper[1] + lower[1] + 1) / 2, 24 + 14.5);
    assert.equal(lower[1] - upper[1], 44);
});

test('reopening Codex with the other Ada palette preserves history and composer rules', () => {
    const session = (bg, past) => [[past], [past, '›'], [past], [bg], [bg, '›'], [bg]];
    const original = render(session(input, history));
    const reopened = session(0x323232, 0x3c3c3c);
    assert.deepEqual(render(reopened), original);
    assert.deepEqual(render(reopened, false, [3, 5]).lines, original.lines.slice(-2));
    assert.deepEqual(render([[0x3c3c3c], ...reopened.slice(3)]).fills, []);
    assert.deepEqual(render([[history], ...reopened.slice(3)]).fills, [0]);
    assert.deepEqual(render([[0x323232], [0x3c3c3c]]).fills, [0, 1]);
});

// Captured Ada menus have gray padding, a blue selection with navy text,
// and default-foreground labels. The adjacent pane deliberately reuses both colors.
const blue = 0x63a8f8, panel = 0x323232;
function popup(rows, dirty = rows.map((_, i) => i)) {
    const native = [], paint = [], ink = [];
    const ctx = {
        save() {}, restore() {},
        fillRect(...args) { paint.push([this.fillStyle, ...args]); },
    };
    const fill = (x, y) => native.push([x, y]);
    const chars = (cell, x, y) => ink.push([x, y, cell.fg, cell.bg]);
    const layer = { _ctx: ctx, _fillCells: fill, _drawChars: chars };
    const dims = { device: { cell: { width: 9, height: 20 } } };
    const buffer = {
        viewportY: 0, getNullCell: () => ({}),
        getLine(y) {
            const [bg, text] = rows[y];
            return {
                translateToString: (_, start, end) => text.padEnd(42).slice(start, end),
                getCell(x, cell) {
                    const color = x === 42 ? null : bg;
                    return Object.assign(cell, {
                        fg: color === blue ? (x === 2 && text[x] !== '›' ? 0 : 0x0b00002e) : 0x03cacaca,
                        bg: color === blue ? 0x0b63a8f8 : 0x03000000 | color,
                        isInverse: () => false, isBgRGB: () => !!color, getBgColor: () => color,
                        isFgRGB() { return (this.fg & 0x03000000) === 0x03000000; }, getFgColor() { return this.fg & 0xffffff; },
                        getChars: () => text[x] ?? ' ', isBold: () => x === 0,
                    });
                },
            };
        },
    };
    const term = { cols: 85, rows: rows.length, buffer: { active: buffer } };
    withCodexInput(term, layer, dims, () => {
        for (const y of dirty) {
            ctx.fillStyle = '#' + rows[y][0].toString(16);
            for (const x of [0, 43]) layer._fillCells(x, y, 42, 1);
        }
        for (const y of dirty) {
            for (const x of [0, 2, 43]) {
                const cell = buffer.getLine(y).getCell(x, {});
                const original = [cell.fg, cell.bg];
                layer._drawChars(cell, x, y);
                assert.deepEqual([cell.fg, cell.bg], original);
            }
        }
    });
    assert.equal(layer._fillCells, fill);
    assert.equal(layer._drawChars, chars);
    return { native, paint, ink };
}

test('options remain transparent across partial draws and selection ink is local to Codex', () => {
    const rows = [[panel, ''], [blue, '› 1. GPT'], [panel, '  2. Other'], [panel, '']];
    const { native, paint, ink } = popup(rows);
    assert.deepEqual(native, [[43,0], [43,1], [43,2], [43,3]]);
    assert.deepEqual(paint, [['rgba(99, 168, 248, 0.32)', 0, 20, 378, 20]]);
    // The atlas must see the actual dark composite, not opaque #63a8f8.
    // Otherwise xterm's minimum contrast correction turns white into #3f3f3f.
    assert.deepEqual(ink.slice(3, 6), [
        [0, 1, 0x0bffffff, 0x032f455f],
        [2, 1, 0x03e6f2ff, 0x032f455f],
        [43, 1, 0x0b00002e, 0x0b63a8f8],
    ]);
    assert.deepEqual(popup(rows, [3]).native, [[43,3]]);
    assert.deepEqual(popup([[blue, '  › /model']]).paint,
        [['rgba(99, 168, 248, 0.32)', 0, 0, 378, 20]]);
});

test('status and resume surfaces expose the wallpaper and underline the active tab', () => {
    const rows = [[0x4c4c4c, ' Overview '], [0x232323, ''], [panel, ' c copy all · esc close']];
    const { native, paint } = popup(rows);
    assert.deepEqual(native, [[43,0], [43,1], [43,2]]);
    assert.deepEqual(paint, [['rgba(145, 199, 255, 0.72)', 0, 19, 378, 1]]);
});

test('the back-to-bottom hint loses its fill without modifying an adjacent pane', () => {
    assert.deepEqual(popup([[input, ' ↓ Back to bottom · esc ']]).native, [[43,0]]);
});

test('in-session approvals tint the entire panel underneath the selected option', () => {
    const rows = [[panel, '  Would you like to grant these permissions?'],
        [panel, ''], [blue, '› 1. Yes, just this once'], [panel, '  2. No']];
    const { paint, native, ink } = popup(rows);
    assert.deepEqual(native, [[43,0], [43,1], [43,2], [43,3]]);
    assert.deepEqual(paint, [
        [tint, 0, 0, 378, 20], [tint, 0, 20, 378, 20],
        [tint, 0, 40, 378, 20], ['rgba(99, 168, 248, 0.32)', 0, 40, 378, 20],
        [tint, 0, 60, 378, 20],
    ]);
    assert.deepEqual(ink[6], [0, 2, 0x0bffffff, 0x032d435d]);
});

test('custom justifications and partial redraws find approval options below the selection', () => {
    const rows = [[input, '  可以执行这条命令吗？'], [blue, '› 1. Yes'],
        [input, "  2. Yes, and don't ask again for files"]];
    assert.deepEqual(popup(rows, [0]).paint, [[tint, 0, 0, 378, 20]]);
    assert.equal(popup(rows, [1]).paint[0][0], tint);
});

test('permission settings remain transparent outside an in-session request', () => {
    const rows = [[panel, ' Update Model Permissions'], [blue, '› 1. Ask for approval'],
        [panel, '  2. Read Only']];
    assert.deepEqual(popup(rows).paint, [['rgba(99, 168, 248, 0.32)', 0, 20, 378, 20]]);
});

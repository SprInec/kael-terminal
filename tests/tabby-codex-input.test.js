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
        save() {}, restore() {}, fillRect(...args) { lines.push(args); } };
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
test('Ada prompts expose the terminal background and only the composer gets rules', () => {
    const rows = [[history], [history, '›'], [history], [input], [input, '›'], [input], [input]];
    assert.deepEqual(render(rows), { fills: [], lines: [[35, 86, 590, 1], [35, 154, 590, 1]] });
    assert.deepEqual(render(rows, false, [6]), { fills: [], lines: [[35, 154, 590, 1]] });
    assert.deepEqual(render(rows, true), { fills: [0,1,2,3,4,5,6], lines: [] });
});

test('clipped history needs a matching composer in the same pane', () => {
    const rows = [[history], [history, ' ', 70], [input], [input, '›'], [input]];
    assert.deepEqual(render(rows, false, [0,1]).fills, [1]);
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
    assert.deepEqual(render(reopened, false, [3, 5]), original);
    assert.deepEqual(render([[0x3c3c3c], ...reopened.slice(3)]).fills, []);
    assert.deepEqual(render([[history], ...reopened.slice(3)]).fills, [0]);
    assert.deepEqual(render([[0x323232], [0x3c3c3c]]).fills, [0, 1]);
});

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { withBlinkMenu } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/blink-menu');

test('Blink paints the menu and individual scrollbar runs without tinting adjacent cells', () => {
    const calls = [];
    let bg;
    const buffer = { type: 'alternate', viewportY: 0, getLine: () => ({
        getCell: () => ({ isBgRGB: () => true, isInverse: () => false, getBgColor: () => bg }),
    }) };
    const ctx = { save() {}, restore() {}, fillRect(...args) { calls.push([this.fillStyle, ...args]); } };
    const original = () => calls.push('native');
    const layer = { _ctx: ctx, _fillCells: original };
    const dims = { device: { cell: { width: 8, height: 25 } } };
    const base = 'rgba(0, 0, 0, 0.20)';
    withBlinkMenu({ buffer: { active: buffer } }, layer, dims, () => {
        for (const [style, width, overlay] of [
            ['#121313', 20], ['#384627', 20, 'rgba(177, 233, 105, 0.24)'],
            ['#244235', 20, 'rgba(92, 217, 170, 0.24)'],
            ['#242b21', 1, 'rgba(165, 187, 139, 0.12)'], ['#77876a', 1, 'rgba(165, 187, 139, 0.68)'],
        ]) {
            bg = parseInt(style.slice(1), 16);
            ctx.fillStyle = style;
            layer._fillCells(3, 2, width, 1);
            assert.deepEqual(calls.splice(0), (overlay ? [base, overlay] : [base]).map(c => [c, 24, 50, width * 8, 25]));
        }
        bg = 0x23291e;
        ctx.fillStyle = '#23291e';
        layer._fillCells(4, 3, 60, 1);
        assert.deepEqual(calls.splice(0), [['rgba(35, 41, 30, 0.50)', 32, 75, 480, 25]]);
        bg = 0x235653;
        ctx.fillStyle = '#235653';
        layer._fillCells(1, 2, 80, 1);
        assert.deepEqual(calls.splice(0), [['rgba(66, 217, 200, 0.30)', 8, 50, 640, 25]]);
        ctx.fillStyle = '#121313';
        layer._fillCells(3, 2, 1, 1);
        assert.deepEqual(calls, ['native']);
    });
    assert.equal(layer._fillCells, original);
});

test('ZLE frame fades without dimming candidates, pane borders or native selections', () => {
    const ctx = { globalAlpha: 0.75 };
    const chars = () => ctx.globalAlpha;
    const layer = { _ctx: ctx, _drawChars: chars };
    const dims = { device: { cell: { width: 8, height: 25 } } };
    const cell = (glyph, color = 0x7bcdb0, inverse = false) => ({
        isFgRGB: () => true, getFgColor: () => color, getChars: () => glyph, isInverse: () => inverse,
    });
    for (const type of ['normal', 'alternate']) {
        const term = { buffer: { active: { type } } };
        withBlinkMenu(term, layer, dims, () => {
            for (const glyph of '─│╭╮╰╯┬┴') assert.equal(layer._drawChars(cell(glyph)), 0.75 * 0.4);
            assert.equal(layer._drawChars(cell('›')), 0.75);
            assert.equal(layer._drawChars(cell('│', 0x85e6bd)), 0.75);
            assert.equal(layer._drawChars(cell('─', 0x7bcdb0, true)), 0.75);
        });
        assert.equal(layer._drawChars, chars);
        term.hasSelection = () => true;
        withBlinkMenu(term, layer, dims, () => assert.equal(layer._drawChars(cell('╭')), 0.75));
    }
});

test('native Zsh selection gets a single teal tint in normal and tmux buffers', () => {
    for (const type of ['normal', 'alternate']) {
        const calls = [];
        const ctx = { save() {}, restore() {}, fillRect(...rect) { calls.push([this.fillStyle, ...rect]); } };
        const layer = { _ctx: ctx, _fillCells: () => calls.push('native') };
        let color;
        const buffer = { type, viewportY: 4, getLine: y => y === 7 && ({
            getCell: x => ({ isBgRGB: () => true, isInverse: () => false,
                getChars: () => 'localhost'[x - 18] ?? ' ', getWidth: () => 1,
                getBgColor: () => x >= 18 && x < 34 ? color : 0x121313 }),
        }) };
        const dims = { device: { cell: { width: 8, height: 25 } } };
        withBlinkMenu({ buffer: { active: buffer } }, layer, dims, () => {
            for (color of [0x354528, 0x214540]) {
                ctx.fillStyle = '#' + color.toString(16);
                layer._fillCells(18, 3, 16, 1);
            }
            ctx.fillStyle = '#354528';
            layer._fillCells(36, 3, 16, 1);
            if (type === 'normal') {
                ctx.fillStyle = '#121313';
                layer._fillCells(36, 3, 16, 1);
            }
        });
        assert.deepEqual(calls.splice(0, 2), Array(2).fill(['rgba(66, 217, 200, 0.24)', 144, 75, 72, 25]));
        assert.deepEqual(calls, type === 'normal' ? ['native', 'native'] : ['native']);
    }
});

test('an older Zsh in tmux gets a background instead of an underline under the SSH prompt', () => {
    const calls = [];
    const ctx = { save() {}, restore() {}, fillRect(...rect) { calls.push([this.fillStyle, ...rect]); } };
    const underline = 1 << 28;
    const original = 0x0bb1e969 | underline;
    const cell = { fg: original, isFgRGB: () => true, getFgColor: () => 0xb1e969,
        isBold: () => true, isBgRGB: () => false, isBgDefault: () => true, isInverse: () => false, isInvisible: () => false,
        getWidth: () => 1, getChars: () => 'l' };
    const chars = glyph => glyph.fg;
    const layer = { _ctx: ctx, _drawChars: chars };
    const dims = { device: { cell: { width: 8, height: 25 } } };
    let prompt = '│❯ ssh localhost';
    const buffer = { type: 'alternate', baseY: 10, viewportY: 10, cursorY: 9,
        getLine: row => row === 15 ? { translateToString: () => prompt } : undefined };
    const term = { buffer: { active: buffer } };
    withBlinkMenu(term, layer, dims, () => {
        assert.equal(layer._drawChars(cell, 37, 5), original);
        assert.equal(layer._drawChars(cell, 37, 6), 0x0bffffff);
        assert.equal(cell.fg, original);
        for (const bg of [0x354528, 0x214540]) {
            const marked = { ...cell, isBgRGB: () => true, isBgDefault: () => false, getBgColor: () => bg };
            assert.equal(layer._drawChars(marked, 37, 6), 0x0bffffff);
            assert.equal(marked.fg, original);
            assert.equal(layer._drawChars({ ...marked, fg: original & ~underline }, 37, 6), 0x0bffffff);
        }
        assert.equal(layer._drawChars({ ...cell, getWidth: () => 2 }, 38, 6), 0x0bffffff);
        assert.equal(layer._drawChars({ ...cell, isBold: () => false }, 40, 6), original);
        const ansi = { ...cell, isFgRGB: () => false, isFgPalette: () => true, getFgColor: () => 2 };
        assert.equal(layer._drawChars(ansi, 40, 6), 0x0bffffff);
        const space = { ...cell, getChars: () => ' ' };
        layer._drawChars(space, 41, 6);
        layer._drawChars(cell, 42, 6);
        layer._drawChars(space, 43, 6);
        layer._drawChars(space, 44, 6);
    });
    assert.equal(layer._drawChars, chars);
    prompt = 'unrelated output';
    withBlinkMenu(term, layer, dims, () => assert.equal(layer._drawChars(cell, 37, 6), original));
    assert.deepEqual(calls, [
        ['rgba(66, 217, 200, 0.24)', 296, 150, 8, 25],
        ['rgba(66, 217, 200, 0.24)', 304, 150, 16, 25],
        ['rgba(66, 217, 200, 0.24)', 320, 150, 8, 25],
        ['rgba(66, 217, 200, 0.24)', 328, 150, 16, 25],
    ]);
});

test('selection follows the label across redraws, including spaces and a wide last character', () => {
    const rects = [];
    const ctx = { save() {}, restore() {}, fillRect(...rect) { rects.push(rect); } };
    const layer = { _ctx: ctx, _fillCells: () => assert.fail('opaque fill') };
    let cells;
    const buffer = { type: 'alternate', viewportY: 0, getLine: () => ({
        getCell: x => ({ isBgRGB: () => true, isInverse: () => false, getBgColor: () => 0x214540,
            getChars: () => cells[x] ?? ' ', getWidth: () => cells[x] === '中' ? 2 : 1 }),
    }) };
    const dims = { device: { cell: { width: 8, height: 25 } } };
    withBlinkMenu({ buffer: { active: buffer } }, layer, dims, () => {
        for (cells of [[' ', 'a', ' ', '中', '', ' '], ['s', 's', 'h'], [], [...'abcdef']]) {
            ctx.fillStyle = '#214540';
            layer._fillCells(0, 2, 6, 1);
        }
    });
    assert.deepEqual(rects, [[8, 50, 32, 25], [0, 50, 24, 25], [0, 50, 48, 25]]);
});

test('eza uses Yazi-sized glyphs without changing source cells, colors or columns', () => {
    const mapping = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/eza-icons.json');
    const rows = ['  AGENTS.md', '  assets', '  CHANGELOG.md', '  environment.yml',
        '  pyproject.toml', '󰂺  README.md', '  release', '󲗿  assets', ' assets', '  ', '⍱  Vagrantfile', '⍱  expression'];
    const dims = { device: { cell: { width: 8, height: 25 } } };
    for (const type of ['normal', 'alternate']) {
        const buffer = { type, viewportY: 9, getLine(index) {
            const row = [...rows[index - 9]];
            return {
                translateToString: (_, start, end) => row.slice(start, end).join(''),
                getCell: x => x < row.length ? { getChars: () => row[x] } : undefined,
            };
        } };
        const native = (cell, col, row) => [cell.getChars(), cell.getCode(), cell.fg, col, row];
        const layer = { _ctx: {}, _drawChars: native };
        withBlinkMenu({ buffer: { active: buffer } }, layer, dims, () => {
            rows.forEach((row, i) => {
                const raw = [...row][0];
                const cell = { fg: 0x01000004, getChars: () => raw, getCode: () => raw.codePointAt(0),
                    isInverse: () => false, isInvisible: () => false, isBold: () => false,
                    isFgRGB: () => false, isBgDefault: () => true, getWidth: () => 1 };
                const expected = row === '⍱  Vagrantfile' ? '󳊸' :
                    i < 7 && raw !== '' ? mapping[raw] : raw;
                assert.deepEqual(layer._drawChars(cell, 0, i), [expected, expected.codePointAt(0), cell.fg, 0, i]);
                assert.equal(cell.getChars(), raw);
                assert.equal(cell.getCode(), raw.codePointAt(0));
                assert.equal(layer._drawChars({ ...cell, isBold: () => true }, 0, i)[0], raw);
            });
        });
        assert.equal(layer._drawChars, native);
    }
});

test('eza special file highlights stay on the name alone', () => {
    const mapping = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/eza-icons.json');
    const yellow = 0x01000003;
    const name = { fg: yellow | (1 << 27) | (1 << 28), getChars: () => 'R',
        isBold: () => true, isUnderline: () => true, isFgPalette: () => true, getFgColor: () => 3 };
    const line = { translateToString: () => '  ', getCell: () => name };
    const buffer = { viewportY: 0, getLine: () => line };
    const layer = { _ctx: {}, _drawChars: cell => [cell.getChars(), cell.fg] };
    const dims = { device: { cell: { width: 8, height: 25 } } };
    withBlinkMenu({ buffer: { active: buffer } }, layer, dims, () => {
        for (const raw of ['', '󰂺', '']) {
            const icon = { ...name, fg: yellow, getChars: () => raw, getCode: () => raw.codePointAt(0),
                isInverse: () => false, isInvisible: () => false, isBold: () => false,
                isUnderline: () => false, isBgDefault: () => true, getWidth: () => 1 };
            name.isUnderline = () => true;
            assert.deepEqual(layer._drawChars(icon, 0, 0), [mapping[raw], 0]);
            assert.equal(icon.fg, yellow);
            assert.equal(name.fg, 0x19000003);
            name.isUnderline = () => false;
            assert.deepEqual(layer._drawChars(icon, 0, 0), [mapping[raw], yellow]);
        }
    });
});

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { withGitouiIcons } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/gitoui-icons');

test('Gitoui marker strokes are scoped to the visible workspace and restore the native renderer', () => {
    const fills = [], strokes = [];
    let glyph;
    let native = 0, icons = 0, header = ' ~/project    ◆ gitoui ';
    const layer = { _drawChars() { native++; },
        _ctx: { save() {}, restore() { icons++; }, translate() {}, scale() {}, beginPath() {},
            moveTo() {}, lineTo() {}, bezierCurveTo() {}, closePath() {}, arc() {},
            fill() { fills.push(glyph); }, stroke() { strokes.push(glyph); } } };
    const original = layer._drawChars;
    const term = { buffer: { active: { type: 'alternate', viewportY: 0,
        getLine: y => ({ translateToString: () => y ? '' : header, getCell: () => ({ getChars: () => ' ' }) }) } } };
    const dims = { device: { cell: { width: 10, height: 23 } }, css: { cell: { height: 18 } } };
    const render = () => {
        for (glyph of '󰅣X') {
            layer._drawChars({ getChars: () => glyph, isBold: () => true, isInverse: () => false,
                isInvisible: () => false, isFgRGB: () => true, getFgColor: () => 0xb1e969 }, 3, 2);
        }
    };
    withGitouiIcons(term, layer, dims, render);
    assert.deepEqual([native, icons], [2, 7]);
    assert.deepEqual(fills, ['']);
    assert.deepEqual(strokes.slice(0, 2), ['', '󰅣']);
    header = 'editor';
    withGitouiIcons(term, layer, dims, render);
    assert.deepEqual([native, icons], [11, 7]);
    assert.equal(layer._drawChars, original);
});

test('Gitoui uses matching shallow corners only on the selected commit', () => {
    for (const scale of [1, 1.25, 2]) {
        const boxes = [], clears = [];
        const rgb = 0x293322;
        let native = 0;
        const ctx = { save() {}, restore() {}, beginPath() {}, fill() {}, rect() {},
            roundRect(...args) { boxes.push(args); },
            clip(rule) { assert.equal(rule, 'evenodd'); },
            clearRect(...args) { clears.push(args); } };
        const layer = { _alpha: true, _ctx: ctx, _drawChars() { native++; } };
        const glyph = (text, bg) => ({ getChars: () => text, isFgRGB: () => true, getFgColor: () => rgb,
            isBgRGB: () => bg !== undefined, getBgColor: () => bg, isBold: () => text === '',
            isInverse: () => false, isInvisible: () => false });
        const cells = [glyph(''), glyph('', rgb), glyph(' ', rgb), glyph('F', 0x232d20),
            glyph('x', rgb), glyph(' ', rgb), glyph('│'), glyph(''), glyph(' ')];
        const term = { cols: cells.length, buffer: { active: { type: 'alternate', viewportY: 0,
            getLine: () => ({ translateToString: () => '◆ gitoui ', getCell: i => cells[i] }) } } };
        const width = Math.round(10 * scale), height = Math.round(24 * scale);
        const dims = { device: { cell: { width, height } }, css: { cell: { height: 24 } } };
        withGitouiIcons(term, layer, dims, () => {
            layer._drawChars(cells[0], 0, 1);
            layer._drawChars(cells[7], 7, 1);
        });
        const r = Math.round(3 * height / 24);
        assert.deepEqual(boxes, [[0, height, width, height, [r, 0, 0, r]],
            [5 * width, height, width, height, [0, r, r, 0]]]);
        assert.deepEqual(clears, [[5 * width, height, width, height]]);
        assert.equal(native, 1);
    }
});

test('bookmarks follow the text center for inline and sidebar tags at different scales', () => {
    for (const scale of [1, 1.25, 2]) {
        const centers = [];
        const ctx = { save() {}, restore() {}, beginPath() {}, closePath() {}, stroke() {},
            translate(x, y) { centers.push([x, y]); }, scale() {}, moveTo() {}, lineTo() {},
            measureText() {
                assert.equal(this.textBaseline, 'ideographic');
                return { actualBoundingBoxDescent: 0, actualBoundingBoxAscent: (this.font === 'bold' ? 14 : 15) * scale };
            } };
        const layer = { _ctx: ctx, _deviceCharTop: 5 * scale, _deviceCharHeight: 18 * scale,
            _getFont: bold => bold ? 'bold' : 'regular', _drawChars() { assert.fail(); } };
        const term = { buffer: { active: { type: 'alternate', viewportY: 0,
            getLine: y => ({ translateToString: () => y ? '' : '◆ gitoui',
                getCell: col => ({ getChars: () => col === (y === 1 ? 5 : 6) ? 'v' : ' ', isBold: () => y === 1 }) }) } } };
        const cell = { getChars: () => '', isBold: () => true, isFgRGB: () => true, getFgColor: () => 0xd7c183,
            isInverse: () => false, isInvisible: () => false };
        const dims = { device: { cell: { width: 8 * scale, height: 28 * scale } }, css: { cell: { height: 28 } } };
        withGitouiIcons(term, layer, dims, () => {
            layer._drawChars(cell, 3, 1);
            layer._drawChars(cell, 3, 2);
        });
        assert.deepEqual(centers, [[28 * scale, 44 * scale], [28 * scale, 71.5 * scale]]);
    }
});

test('Comparison uses half-opacity teal only in Gitoui on transparent Canvas', () => {
    let text = '◆ gitoui', saved;
    const fills = [];
    const ctx = { fillStyle: '#2d7870', save() { saved = this.fillStyle; },
        restore() { this.fillStyle = saved; } };
    const layer = { _ctx: ctx, _alpha: true, _fillCells() { fills.push(ctx.fillStyle); } };
    const original = layer._fillCells;
    const term = { rows: 1, buffer: { active: { type: 'alternate', viewportY: 0,
        getLine: () => ({ translateToString: () => text, getCell: () => ({
            isBgRGB: () => true, getBgColor: () => 0x2d7870, isInverse: () => false }) }) } } };
    const dims = { device: { cell: { width: 8, height: 25 } }, css: { cell: { height: 25 } } };
    const render = () => withGitouiIcons(term, layer, dims, () => layer._fillCells(0, 0, 12, 1));
    render();
    text = ' Comparison: ';
    render();
    text = 'unrelated';
    render();
    layer._alpha = false;
    text = '◆ gitoui';
    render();
    assert.deepEqual(fills, ['rgba(66, 217, 200, 0.5)', 'rgba(66, 217, 200, 0.5)', '#2d7870', '#2d7870']);
    assert.equal(layer._fillCells, original);
});

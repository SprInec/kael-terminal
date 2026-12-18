'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { withGitouiIcons } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/gitoui-icons');

test('Gitoui marker strokes are scoped to the visible workspace and restore the native renderer', () => {
    let native = 0, icons = 0, header = ' ~/project    ◆ gitoui ';
    const layer = { _drawChars() { native++; },
        _ctx: { save() {}, restore() { icons++; }, translate() {}, scale() {}, beginPath() {},
            moveTo() {}, lineTo() {}, bezierCurveTo() {}, closePath() {}, arc() {}, fill() {}, stroke() {} } };
    const original = layer._drawChars;
    const term = { buffer: { active: { type: 'alternate', viewportY: 0,
        getLine: y => ({ translateToString: () => y ? '' : header, getCell: () => ({ getChars: () => ' ' }) }) } } };
    const dims = { device: { cell: { width: 10, height: 23 } }, css: { cell: { height: 18 } } };
    const render = () => {
        for (const glyph of 'X') {
            layer._drawChars({ getChars: () => glyph, isBold: () => true, isInverse: () => false,
                isInvisible: () => false, isFgRGB: () => true, getFgColor: () => 0xb1e969 }, 3, 2);
        }
    };
    withGitouiIcons(term, layer, dims, render);
    assert.deepEqual([native, icons], [1, 8]);
    header = 'editor';
    withGitouiIcons(term, layer, dims, render);
    assert.deepEqual([native, icons], [10, 8]);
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

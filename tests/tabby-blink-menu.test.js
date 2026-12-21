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

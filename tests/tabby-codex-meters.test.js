'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { attachCodexMeters, meters } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/codex-meters');

function line(value, label = 'Wk', color = label === 'Wk' ? 0xb6c7c1 : 0x8bcca8) {
    const bar = value === 0 ? '─────' : '━━━━━';
    const text = label + '\xa0' + bar + '\xa0' + (value + '%').padStart(4, '\xa0');
    return {
        translateToString: (_, start, end) => text.slice(start, end).replace('%', '%\u2060'),
        getCell(x, cell) {
            return x < text.length && Object.assign(cell, {
                getChars: () => text[x] === '%' ? '%\u2060' : text[x],
                isFgRGB: () => true, getFgColor: () => color, isBold: () => true,
                isInverse: () => false, isBgDefault: () => true,
            });
        },
    };
}

test('only complete, correctly styled Ada meters are decorated', () => {
    assert.equal(meters(line(100, 'Ctx'), 14, {})[0].digits, '100');
    assert.deepEqual(meters(line(100, 'Ctx'), 13, {}), []);
    assert.deepEqual(meters(line(70, 'Wk', 0xffffff), 13, {}), []);
    assert.deepEqual(meters(line(0), 13, {})[0].colors, []);
});

function setup(reduced = false) {
    let now = 0, frame, row;
    const images = [], bars = [];
    const win = {
        matchMedia: () => ({ matches: reduced }), performance: { now: () => now },
        requestAnimationFrame(fn) { frame = fn; return 1; },
        cancelAnimationFrame() { frame = null; },
    };
    const doc = { defaultView: win, createElement: () => ({
        getContext: () => ({ clearRect() {}, drawImage() {} }),
    }) };
    const term = { element: { ownerDocument: doc }, cols: 14, rows: 1, hasSelection: () => false,
        buffer: { active: { getLine: () => row, getNullCell: () => ({}) } } };
    const ctx = { save() {}, restore() {}, clearRect() {}, canvas: {},
        beginPath() {}, clip() {}, fill() {}, roundRect(...args) { bars.push(args); },
        createLinearGradient: () => ({ addColorStop() {} }),
        fillRect(...args) { bars.push(args); },
        drawImage(...args) { images.push(args.slice(5)); } };
    const dims = { device: { cell: { width: 9, height: 20 } }, css: { cell: { height: 20 } } };
    const motion = attachCodexMeters(term);
    return { images, bars, term, motion,
        render(n) {
            row = n === null ? null : line(n);
            motion.update({ _ctx: ctx, _alpha: true }, dims, 0, 0);
        },
        step(ms) {
            now += ms;
            const next = frame;
            frame = null;
            images.length = 0;
            next?.(now);
            return images;
        },
        pending: () => Boolean(frame),
    };
}

test('unchanged digits and percent stay fixed, partial redraws do not restart a roll', () => {
    const m = setup();
    m.render(78);
    assert.equal(m.pending(), false);
    m.render(79);
    assert.deepEqual(m.step(150), [[99,0,9,10], [99,10,9,10]]);
    m.render(79);
    assert.deepEqual(m.step(150), [[99,0,9,20]]);
    assert.equal(m.pending(), false);
    m.render(78);
    assert.deepEqual(m.step(150), [[99,10,9,10], [99,0,9,10]]);
    m.motion.dispose();
    assert.equal(m.pending(), false);
});

test('100 to 99 rolls three cells and cannot repaint a closed pane or resized grid', () => {
    const m = setup();
    m.render(100);
    m.render(99);
    assert.equal(m.step(150).length, 6);
    m.render(null);
    assert.deepEqual(m.step(50), []);
    m.render(9);
    m.term.cols++;
    m.render(10);
    assert.equal(m.pending(), false);
});

test('reduced motion keeps accurate bars without animation and empty rails have no glow', () => {
    const m = setup(true);
    m.render(0);
    assert.deepEqual(m.bars, [[27, 8, 45, 4, 2]]);
    m.render(99);
    assert.equal(m.bars.at(-2)[2], 44);
    m.render(100);
    assert.equal(m.bars.at(-2)[2], 45);
    assert.equal(m.pending(), false);
});

test('reuse text already translated for this paint on ordinary output', () => {
    const row = { translateToString() { assert.fail('translated twice'); } };
    assert.deepEqual(meters(row, 80, {}, 'ordinary output'), []);
});

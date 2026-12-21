'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { deleteRegion } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/vim-delete');
const { sandGrains, drawGrains } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-motion');

test('Vim deletion spans use the last painted pane only while its grid and cursor still match', () => {
    const pane = { x: 66, y: 0, w: 64, h: 31 };
    const term = { cols: 130, rows: 32, buffer: { active: { cursorX: 73, cursorY: 1 } } };
    const header = '1;62;29;6;0;62;28;';
    const read = spans => deleteRegion(header + spans, term, null, pane);
    const r = read('0,6,12;1,6,2');
    assert.deepEqual([r.ox + r.x, r.oy + r.y, r.spans[1].width], [73, 1, 2]);
    for (const malformed of ['0,5,1', '28,6,1', '2,62,1', '1,6,1;1,6,2', '-1,6,1', '0,6,0']) {
        assert.equal(read(malformed), undefined);
    }
    term.buffer.active.cursorX = 2;
    assert.equal(read('0,6,12'), undefined);
    assert.equal(deleteRegion('0;130;32;6;0;130;31;0,6,12', term, new Map()).ox, 0);
});

test('exit gusts vary per burst but replay the same instant consistently', () => {
    const data = new Uint8ClampedArray(80 * 20 * 4);
    for (let x = 3; x < 80; x += 8) data.set([100, 155, 220, 255], 4 * (80 * 9 + x));
    const sample = () => sandGrains(data, 80, 20, 8, 20);
    const grains = sample();
    assert.notDeepEqual(grains, sample());
    assert.ok(grains.every(g => g.start + g.life < 1 && g.dx > 0));
    const at = t => {
        const rects = [];
        drawGrains({ fillRect(...args) { rects.push(args); } }, grains, t, 20, 20);
        return rects;
    };
    assert.ok(at(0.38).length);
    assert.deepEqual(at(0.38), at(0.38));
    assert.deepEqual(at(1), []);
});

test('rapid dd uses bounded overlays without reading back the terminal canvas', () => {
    const { attachVimDelete } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/vim-delete');
    const layers = new Set();
    let handle, tick, resize, now = 0, samples = 0, paints = 0;
    const win = { performance: { now: () => now }, matchMedia: () => ({ matches: false }),
        requestAnimationFrame(fn) { tick = fn; return 1; }, cancelAnimationFrame() { tick = null; } };
    const doc = { defaultView: win, createElement: () => ({
        style: {}, setAttribute() {}, remove() { layers.delete(this); },
        getContext: () => ({ clearRect() {}, scale() {}, fillRect() { paints++; } }),
    }) };
    const live = { width: 4000, height: 2400, isConnected: true, ownerDocument: doc,
        parentElement: { appendChild(c) { layers.add(c); } },
        getContext() { assert.fail('synchronous text canvas access'); } };
    const renderer = { _renderLayers: [{ _ctx: { canvas: live } }],
        dimensions: { device: { cell: { width: 20, height: 40 } } } };
    const sub = { dispose() {} };
    const buf = { type: 'alternate', baseY: 0, viewportY: 0,
        getNullCell: () => ({ getWidth: () => 1, getChars: () => 'a', isInvisible: () => false,
            getFgColor: () => 0x123456, isFgRGB: () => true }),
        getLine: () => ({ getCell(x, cell) { samples++; return cell; } }) };
    const term = { cols: 200, rows: 60, buffer: { active: buf, onBufferChange: () => sub },
        parser: { registerOscHandler(id, fn) { handle = fn; return sub; } },
        onResize(fn) { resize = fn; return sub; } };
    const fx = attachVimDelete(term, renderer, {}, () => null);
    const header = '0;200;60;6;0;200;59;';
    for (let i = 0; i < 50; i++) handle(header + '10,6,25');
    assert.equal(samples, 25);
    assert.equal(layers.size, 1);
    assert.ok([...layers][0].height <= 200);
    tick(160);
    assert.ok(paints > 0 && paints <= 384);
    for (now = 200; now < 500; now += 60) {
        handle(header + Array.from({ length: 59 }, (_, y) => y + ',6,194').join(';'));
        assert.equal(layers.size, 2);
        for (const c of layers) assert.ok(c.width * c.height <= 512 * 1024);
    }
    tick(1100);
    assert.equal(layers.size, 0);
    handle(header + '20,6,12');
    resize();
    assert.equal(layers.size, 0);
    assert.equal(tick, null);
    fx.dispose();
});

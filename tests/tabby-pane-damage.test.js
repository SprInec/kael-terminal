'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { attachPaneDamage, collectDamage } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-damage');

function fixture() {
    const rows = Array.from({ length: 12 }, () => ({
        _data: new Uint32Array(60), _combined: {}, _extendedAttrs: {},
    }));
    const buffer = { ydisp: 2, lines: { get: y => rows[y] } };
    const layout = { flags: 0, ch: 25, views: [
        { id: 9, x: 0, w: 80, first: 1, last: 8 },
        { id: 4, x: 80, w: 80, first: 1, last: 8 },
    ], spans: [] };
    for (let y = 1; y <= 8; y++)
        layout.spans[y] = [{ id: 9, start: 0, end: 10 }, { id: 4, start: 10, end: 20 }];
    const cache = [];
    const plan = (first = 0, last = 9) => collectDamage(cache, layout, buffer, 20, first, last, true);
    return { rows, buffer, layout, plan };
}

test('one frame can change two disjoint bands without touching a neighbour or intermediate lines', () => {
    const { plan, rows } = fixture();
    assert.equal(plan(), undefined);
    rows[3]._data[3] = '窗'.codePointAt(0) | 2 << 22;
    rows[4]._data[4] = 0x03a1b2c3;
    rows[9]._data[5] = 0x03010203;
    const damage = plan();
    assert.deepEqual([...damage.ranges], [[9, [{ first: 1, last: 2 }, { first: 7, last: 7 }]]]);
    assert.deepEqual(damage.holes, [[0, 75, 80, 100], [0, 200, 80, 25], [80, 25, 80, 200]]);
    assert.deepEqual(plan(7, 7).holes, [[0, 175, 80, 25], [80, 175, 80, 25]]);
    // The buffer may be moved, replaced or edited in place during scroll.
    rows[5] = rows[4];
    assert.deepEqual(plan().ranges.get(9), [{ first: 3, last: 3 }]);
});

test('combining clusters, image cells, links and replaced border metadata cannot go stale', () => {
    const { plan, rows } = fixture();
    const line = rows[4];
    line._data[3] = 1 << 21;
    line._combined[1] = 'é';
    line._data[3 * 19 + 2] = 1 << 28;
    line._extendedAttrs[19] = {};
    plan();
    assert.equal(plan().ranges.size, 0);
    line._combined[1] = 'á';
    assert.deepEqual([...plan().ranges.keys()], [9]);
    line._extendedAttrs[19] = {};
    assert.deepEqual([...plan().ranges.keys()], [4]);
    line._data[3 * 13 + 2] = 1 << 28;
    line._extendedAttrs[13] = { imageId: 1 };
    plan();
    assert.equal(plan().ranges.size, 0, 'stationary image tiles need no text repaint');
    line._extendedAttrs[13].tileId = 4;
    assert.deepEqual([...plan().ranges.keys()], [4]);
    line._extendedAttrs[13].imageId++;
    assert.deepEqual([...plan().ranges.keys()], [4]);
    rows[3]._data = new Uint32Array(2);
    assert.equal(plan(), undefined);
});

test('decoration, selection, menu, resize, theme and explicit redraws invalidate retained content', () => {
    const { layout, buffer } = fixture();
    const handlers = {};
    const on = key => fn => {
        handlers[key] = fn;
        return { dispose() { delete handlers[key]; } };
    };
    let selected = false;
    const term = {
        _core: { _bufferService: { buffer }, _themeService: { onChangeColors: on('theme') },
            _decorationService: { onDecorationRegistered: on('decoration') } },
        buffer: { onBufferChange: on('buffer') }, cols: 20,
        onWriteParsed: on('parsed'), onResize: on('resize'), onSelectionChange: on('selection'),
        hasSelection: () => selected,
    };
    const original = () => 37;
    const renderer = { clear: original };
    const damage = attachPaneDamage(term, renderer);
    const layer = { _charAtlas: {} };
    const draw = () => damage.plan(layout, layer, 0, 9, false);
    const write = () => { handlers.parsed(); return draw(); };
    assert.equal(draw(), undefined);
    assert.equal(write().ranges.size, 0);
    assert.equal(draw(), undefined);
    for (const key of ['resize', 'theme', 'buffer', 'decoration', 'selection']) {
        handlers[key]();
        assert.equal(write(), undefined);
        assert.equal(write().ranges.size, 0);
    }
    selected = true;
    assert.equal(write(), undefined);
    selected = false;
    assert.equal(write(), undefined);
    layout.flags = 2;
    assert.equal(write(), undefined);
    layout.flags = 0;
    assert.equal(write(), undefined);
    assert.equal(write().ranges.size, 0);
    assert.equal(renderer.clear(), 37);
    assert.equal(write(), undefined);
    damage.dispose();
    assert.deepEqual(handlers, {});
    assert.equal(renderer.clear, original);
});

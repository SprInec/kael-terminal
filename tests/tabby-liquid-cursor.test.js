'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { shape, flow, glide, trailGeometry, attachLiquidCursor } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/liquid-cursor');

test('device-aligned shapes include both halves of wide characters', () => {
    assert.deepEqual(shape('underline', 1, 2, 2, 9, 18, 1), { x: 8, y: 52, w: 20, h: 2 });
    assert.deepEqual(shape('bar', 1, 2, 1, 9, 18, 1), { x: 9, y: 38, w: 2, h: 16 });
    assert.deepEqual(shape('block', 1, 2, 2, 9, 18, 1), { x: 9, y: 38, w: 18, h: 16 });
    assert.equal(shape('underline', 0, 0, 1, 9, 18, 2).h, 1.5);
    assert(Number.isInteger(shape('underline', 0, 0, 1, 9, 18, 1.25).h * 1.25));
});

test('both directions stretch at most three cells and settle on the latest target', () => {
    const at = x => shape('underline', x, 1, 1, 10, 20, 1);
    for (const [a, b] of [[at(1), at(7)], [at(7), at(1)]]) {
        assert.deepEqual(flow(a, b, 0, 10, 20), a);
        for (let i = 0; i <= 100; i++) {
            const r = flow(a, b, i / 100, 10, 20);
            assert(r.w >= 12 && r.w <= 30 && r.x >= 9 && r.x + r.w <= 81);
        }
        const middle = flow(a, b, 0.3, 10, 20);
        assert(middle.w > 10);
        assert.deepEqual(flow(middle, at(4), 1, 10, 20), at(4));
    }
});

test('shape transitions stay anchored and private API fallback leaves xterm untouched', () => {
    const a = shape('block', 4, 2, 1, 10, 20, 1);
    const b = shape('bar', 4, 2, 1, 10, 20, 1);
    const mid = flow(a, b, 0.4, 10, 20);
    assert(mid.w > b.w && mid.w < a.w);
    assert.equal(mid.x, a.x);
    assert.equal(attachLiquidCursor({}, {}, { liquidCursor: false }), undefined);
    assert.equal(attachLiquidCursor({}, { _renderLayers: [] }), undefined);
});

test('damped head arrives early, decelerates and never passes the insertion point', () => {
    const a = shape('underline', 0, 0, 1, 10, 20, 1);
    const b = shape('underline', 100, 17, 1, 10, 20, 1);
    for (const [start, end] of [[a, b], [b, a]]) {
        assert.deepEqual(glide(start, end, 0), start);
        assert.deepEqual(glide(start, end, 1), end);
        let remaining = Infinity;
        for (let i = 0; i <= 100; i++) {
            const r = glide(start, end, i / 100);
            const gap = Math.abs(r.x - end.x);
            assert(gap <= remaining);
            if (i === 50) assert(gap < 100);
            remaining = gap;
            assert.equal(r.w, 12);
            assert.equal(r.h, 2);
        }
    }
});

test('the trailing edge follows the cursor silhouette in all directions and disappears on arrival', () => {
    for (const style of ['underline', 'bar', 'block']) {
        const start = shape(style, 80, 12, 1, 10, 20, 1);
        for (const [x, y] of [[0, 12], [80, 30], [130, 4], [10, 5], [95, 13], [11, 19]]) {
            const end = shape(style, x, y, 1, 10, 20, 1);
            const at = t => trailGeometry(start, end, glide(start, end, t), t, 10);
            assert.equal(at(0), null);
            const mid = at(0.35);
            assert.equal(mid.angle, Math.atan2(end.y - start.y, end.x - start.x));
            assert(mid.length > 0 && mid.length <= 160);
            assert(at(0.85).length < mid.length);
            assert(at(0.85).opacity < mid.opacity);
            for (const [px, py] of mid.points) {
                assert(px >= 0 && px <= mid.w && py >= 0 && py <= mid.h);
            }
            if (x === 80) assert.equal(mid.w, start.w);
            if (y === 12) assert.equal(mid.h, start.h);
            assert.equal(at(1), null);
        }
    }
});

test('a pane switch survives early cursor moves and temporary hidden frames', () => {
    let tick, clip, resize;
    const media = new EventTarget();
    const win = { matchMedia: () => media, performance: { now: () => 0 },
        requestAnimationFrame(fn) { tick = fn; }, cancelAnimationFrame() { tick = null; } };
    const doc = { defaultView: win, createElement: () => ({
        style: { setProperty() {} }, children: [], setAttribute() {}, remove() {},
        appendChild(el) { this.children.push(el); },
    }) };
    const host = { ownerDocument: doc, appendChild(el) { clip = el; } };
    const layer = { _cursorRenderers: {}, _clearCursor() {}, _render() {},
        _coreBrowserService: { isFocused: true }, _coreService: { isCursorInitialized: true },
        _ctx: { canvas: { parentElement: host } }, _optionsService: { rawOptions: { cursorStyle: 'underline' } },
        _themeService: { colors: { background: { rgba: 255 } } } };
    const sub = { dispose() {} };
    const buf = { type: 'alternate', cursorX: 3, cursorY: 1, baseY: 0, viewportY: 0, getLine: () => null };
    const term = { buffer: { active: buf, onBufferChange: () => sub }, cols: 20, rows: 4,
        onKey: () => sub, onResize(fn) { resize = fn; return sub; } };
    const dims = { cell: { width: 10, height: 20 } };
    const cursor = attachLiquidCursor(term, { _renderLayers: [layer], dimensions: { css: dims, device: dims } });
    const frames = new Map([0, 1, 2].map(y => [y, new Map()]));
    for (const left of [0, 10]) {
        for (let x = 0; x < 10; x++) {
            const mask = x === 0 ? 2 : x === 9 ? 1 : 3;
            frames.get(0).set(left + x, { edges: [null, { mask }] });
            frames.get(2).set(left + x, { edges: [{ mask }] });
        }
        frames.get(1).set(left, { edges: [null, null, { mask: 14 }] });
    }
    const draw = () => { cursor.update(frames); layer._render(); };
    draw();
    for (const x of [14, 3]) {
        if (x === 3) {
            cursor.update(new Map());
            layer._coreService.isCursorHidden = true;
            layer._render();
            layer._coreService.isCursorHidden = false;
        }
        buf.cursorX = x;
        layer._render(); // xterm's cursor callback precedes renderRows
        draw();
        tick(50);
        assert.equal(clip.style.clipPath, 'none');
        assert.equal(clip.children[1].style.display, 'block');
        layer._coreService.isCursorHidden = true;
        layer._render();
        assert.equal(clip.style.display, 'none');
        layer._coreService.isCursorHidden = false;
        draw();
        tick(60);
        assert.equal(clip.children[1].style.display, 'block');
        tick(300);
        assert.match(clip.style.clipPath, /^inset/);
        assert.equal(clip.children[1].style.display, 'none');
        assert.equal(clip.children[0].style.transform, 'translate3d(' + (x * 10 - 1) + 'px,38px,0)');
    }
    buf.cursorX = 14;
    layer._render();
    resize();
    draw();
    assert.equal(tick, null, 'resize discards the previous grid');
    cursor.dispose();
});

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { attachBorderGlow, glowStrength, parseGlow } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/border-glow');
const { geometry, parseLayout } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-layout');

const ack = '\x1b]7760;1\x1b\\';

function setup(settings = {}, motion) {
    const calls = [], sent = [], frames = new Set(), listeners = new Map(), cells = new Map();
    const media = Object.assign(new EventTarget(), { matches: false });
    let clock = 0, intersection;
    const win = {
        performance: { now: () => clock },
        matchMedia: () => media,
        requestAnimationFrame(fn) { frames.add(fn); return fn; },
        cancelAnimationFrame(fn) { frames.delete(fn); },
        IntersectionObserver: class {
            constructor(fn) { intersection = visible => fn([{ isIntersecting: visible }]); }
            observe() {}
            disconnect() { intersection = undefined; }
        },
    };
    const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: win });
    const on = id => fn => { listeners.set(id, fn); return { dispose() { listeners.delete(id); } }; };
    const buffer = {
        type: 'alternate', viewportY: 0, baseY: 0,
        getLine() { return { getCell() { return { isBgDefault: () => true }; } }; },
    };
    const term = {
        element: { ownerDocument: doc, isConnected: true }, modes: { mouseTrackingMode: 'any' },
        _core: { coreService: { triggerDataEvent: text => sent.push(text) } },
        parser: { registerOscHandler: (id, fn) => on(id)(fn) },
        buffer: { active: buffer, onBufferChange: on('buffer') },
        onResize: on('resize'), refresh() { assert.fail('idle animation must not request xterm damage'); },
    };
    const dimensions = {
        device: { cell: { width: 8, height: 25 }, canvas: { width: 400 } },
        css: { cell: { height: 25 }, canvas: { width: 400 } },
    };
    const split = parseLayout('1;50;20;0;1;0;1,1,1,48,8,0;2,1,10,48,8,0', 50, 20);
    const layout = { ...geometry(split, dimensions), surfaces: new Map() };
    const layer = { _ctx: { canvas: {} }, _alpha: true };
    for (const box of layout.views) {
        const ctx = {
            save() {}, restore() {},
            fillRect(...args) { calls.push([box.id, this.fillStyle, ...args]); },
            clearRect(...args) { calls.push([box.id, 'clear', ...args]); },
            drawImage(source, ...args) { assert.equal(source, layer._ctx.canvas); calls.push([box.id, 'copy', ...args]); },
        };
        layout.surfaces.set(box.id, { ctx });
    }
    const borders = { revision: 0, frameAt(x, y) { return cells.get(y * 50 + x); } };
    function put(x, y, side, mask, title = false, colors = '02b1e969') {
        const frame = cells.get(y * 50 + x) ?? { edges: [], offset: 0, floating: false, mode: 0 };
        frame.edges[side] = { mask, colors };
        if (title) frame.mode = 1;
        cells.set(y * 50 + x, frame);
        borders.revision++;
    }
    for (const box of layout.views) {
        for (let x = 0; x < 50; x++) {
            const mask = x === 0 ? 2 : x === 49 ? 1 : 3;
            put(x, box.first - 1, 1, mask, x === 3);
            put(x, box.last + 1, 0, mask);
        }
        for (let y = box.first; y <= box.last; y++) {
            put(0, y, 2, 14);
            put(49, y, 2, 13);
        }
    }
    const glow = attachBorderGlow(term, borders, motion, settings);
    const packet = msg => listeners.get(7760)(msg);
    function render(first = 0, last = 19) { glow.update(layer, dimensions, layout, first, last); }
    function tick(at = clock + 17) {
        clock = at;
        const queue = [...frames];
        frames.clear();
        for (const fn of queue) fn(clock);
    }
    function start(message = '1;1,1,4000,0') {
        packet('?');
        render();
        tick(0);
        assert.deepEqual(sent, [ack]);
        packet(message);
        render();
    }
    return { calls, sent, frames, listeners, cells, borders, put, doc, media, term, buffer,
        intersect: visible => intersection(visible), glow, tick, packet, render, start };
}

test('protocol clocks are bounded, and the sweep wraps the same way as border-glow.h', () => {
    const clocks = parseGlow('1;0,1,4000,3000;98,2,60000,39999', 50);
    assert.deepEqual(clocks.get(0), { mode: 1, period: 4000, origin: -2950 });
    assert.equal(clocks.get(98).mode, 2);
    assert.equal(parseGlow('1', 42).size, 0);
    for (const msg of ['?', '0', '2', '1;', '1;0,1,4000,4000', '1;0,1,4000,-1',
        '1;0,3,4000,20', '1;1,2,999,0', '1;3,2,60001,9', '1;1,1,4000,100;1,2,4000,30']) {
        assert.equal(parseGlow(msg, 0), undefined);
    }
    assert.equal(glowStrength(1, 0), 0);
    assert.equal(glowStrength(1, 0.5), 1);
    assert.equal(glowStrength(2, 0, 100, 0), 1);
    assert.equal(glowStrength(2, 0, 100, 90), 0.5);
    assert.equal(glowStrength(2, 0, 100, 10), 0);
});

test('only negotiate on a mounted alternate Kael grid with mouse reporting', () => {
    const s = setup();
    s.render();
    s.packet('1;1,1,4000,0');
    s.tick();
    assert.equal(s.calls.length, 0);
    assert.deepEqual(s.sent, []);
    s.buffer.type = 'normal';
    s.packet('?');
    s.tick();
    s.buffer.type = 'alternate';
    s.term.modes.mouseTrackingMode = 'none';
    s.render();
    s.tick();
    assert.deepEqual(s.sent, []);
    s.term.modes.mouseTrackingMode = 'any';
    s.listeners.get('resize')();
    s.tick();
    assert.deepEqual(s.sent, []);
    s.render();
    s.tick();
    s.packet('?');
    s.tick();
    assert.deepEqual(s.sent, [ack]);
    s.glow.dispose();
    assert.deepEqual(s.sent, [ack, '\x1b]7760;0\x1b\\']);
    assert.equal(s.listeners.size + s.frames.size, 0);
});

test('idle pulse merges collinear strokes and does not touch the other pane or its title', () => {
    const s = setup();
    s.start();
    assert(s.calls.length <= 12);
    assert(s.calls.every(([id, color, x, y, w, h]) => id === 1 && color === 'rgb(92,121,55)' &&
        (w === 1 || h === 1) && !(x <= 24 && x + w > 24 && y < 19)));
    s.calls.length = 0;
    s.tick(2000);
    assert(s.calls.length > 0);
    assert(s.calls.every(([, color]) => color === 'rgb(177,233,105)'));
    s.packet('1');
    s.calls.length = 0;
    s.tick();
    assert.equal(s.calls.length + s.frames.size, 0, 'tmux owns progress and notification colours');
    s.packet('1;1,1,4000,0');
    s.render();
    assert(s.frames.size);
    s.packet('0');
    assert.equal(s.frames.size, 0);
    assert(!s.glow.active);
});

test('shared rows, occluded side cells, and a drag marker are clipped independently', () => {
    const s = setup();
    s.start('1;1,1,4000,0;2,1,4000,2000');
    const upper = s.calls.find(([id,,x,y,w]) => id === 1 && w > 200 && y > 200);
    const lower = s.calls.find(([id,,x,y,w]) => id === 2 && w > 200 && y < 25);
    assert.equal(upper[3], 9 * 25 + 3 - 6);
    assert.equal(lower[3], 12 + 3 - 6);
    assert.notEqual(upper[1], lower[1]);
    s.cells.delete(3 * 50);
    s.put(0, 4, 2, 14, false, '0ab1e969');
    s.borders.frameAt(0, 4).edges[2].fill = '#203523';
    s.calls.length = 0;
    s.render(3, 4);
    s.tick();
    assert(!s.calls.some(([id,,x,y,w,h]) => id === 1 && x === 4 && y < 5 * 25 - 6 && y + h > 3 * 25 - 6));
    s.calls.length = 0;
    s.cells.delete(5 * 50);
    s.render(5, 5);
    s.tick();
    assert(!s.calls.some(([id,,x,y,w,h]) => id === 1 && x === 4 && y < 6 * 25 - 6 && y + h > 5 * 25 - 6));
});

test('a moving highlight restores just the visible part of a title from the untinted source', () => {
    const s = setup();
    s.start('1;1,2,4000,100');
    assert(s.calls.some(([id, kind, x, y, w, h]) => id === 1 && kind === 'copy' &&
        x === 24 && y === 6 && w === 8 && h === 19));
    s.calls.length = 0;
    s.tick(2000);
    assert(s.calls.some(([, kind]) => kind === 'copy'));
    s.calls.length = 0;
    s.tick(2100);
    assert(!s.calls.some(([, kind]) => kind === 'copy'));
});

test('local breathing follows a focus flash and pauses in hidden or reduced-motion tabs', () => {
    const s = setup({}, { focusPulse(period) {
        assert.equal(period, 2400);
        return { pane: { x: 0, y: 0, w: 50, h: 10 }, base: [177, 233, 105], brightness: 1 };
    } });
    s.start('1;1,1,2400,0');
    assert.equal(s.calls[0][1], 'rgb(177,233,105)');
    for (const reason of ['media', 'doc', 'observer']) {
        function toggle(hidden) {
            if (reason === 'observer') return s.intersect(!hidden);
            if (reason === 'media') s.media.matches = hidden;
            else s.doc.hidden = hidden;
            s[reason].dispatchEvent(new Event(reason === 'media' ? 'change' : 'visibilitychange'));
        }
        toggle(true);
        assert.equal(s.frames.size, 0);
        toggle(false);
        assert.equal(s.frames.size, 1);
    }
    s.buffer.type = 'normal';
    s.listeners.get('buffer')();
    s.glow.dispose();
    assert.deepEqual(s.sent, [ack], 'never send a response after returning to the shell');
    assert.equal(s.frames.size, 0);
    const off = setup({ paneMotion: false });
    off.start();
    assert.equal(off.frames.size, 0);
    assert.equal(off.calls[0][1], 'rgb(177,233,105)');
});

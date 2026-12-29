'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { dockGeometry, readLayout, transition, attachPaneMotion, sweepStrength, sandGrains, slideOffsets, closingPane, pulseBrightness, focusBase, flashDim } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-motion');

// Geometry recorded from Kael tmux at 100x30. The two right panes share row 14.
const whole = [0, 0, 100, 29];
const left = [0, 0, 51, 29], right = [51, 0, 49, 29];
const upper = [51, 0, 49, 15], lower = [51, 14, 49, 15];

function framesFor(rects) {
    const frames = new Map();
    function edge(x, y, side, mask) {
        if (!frames.has(y)) frames.set(y, new Map());
        const line = frames.get(y);
        if (!line.has(x)) line.set(x, { edges: [] });
        line.get(x).edges[side] = { mask };
    }
    for (const [x, y, w, h] of rects) {
        for (let i = 0; i < w; i++) {
            const mask = i === 0 ? 2 : i === w - 1 ? 1 : 3;
            edge(x + i, y, 1, mask);
            edge(x + i, y + h - 1, 0, mask);
        }
        for (let i = 1; i < h - 1; i++) {
            edge(x, y + i, 2, 14);
            edge(x + w - 1, y + i, 2, 13);
        }
    }
    return frames;
}

function terminal([x, y], index = 0, zoom = false) {
    const status = '  demo  ' + index + ' cat ' + (zoom ? '' : '');
    const active = {
        cursorX: x + 1, cursorY: y + 1, baseY: 0, viewportY: 0,
        getLine: row => row === 29 ? {
            getCell: i => ({ getChars: () => status[i] ?? '', isBold: () => true, isInvisible: () => false, getWidth: () => 1 }),
            translateToString: (_, i, j) => status.slice(i, j),
        } : undefined,
    };
    return { rows: 30, cols: 100, buffer: { active } };
}

test('compact borders distinguish focus, layout changes, zoom and window switches', () => {
    const layout = (panes, active, index, zoom) =>
        readLayout(terminal(active, index, zoom), framesFor(panes));
    const initial = layout([whole], whole);
    const two = layout([left, right], right);
    const three = layout([left, upper, lower], lower);
    const focus = layout([left, upper, lower], left);
    const zoom = layout([whole], whole, 0, true);
    const resized = layout([[0, 0, 55, 29], [55, 0, 45, 15], [55, 14, 45, 15]], left);
    assert.deepEqual(three.active, { x: 51, y: 14, w: 49, h: 15 });
    assert.equal(transition(null, initial), null);
    assert.equal(transition(initial, two), 'split');
    assert.equal(transition(two, three), 'split');
    assert.equal(transition(three, focus), 'focus');
    assert.equal(transition(focus, zoom), 'zoom');
    assert.equal(transition(zoom, focus), 'restore');
    assert.equal(transition(focus, resized), 'resize');
    assert.equal(transition(three, two), 'close');
    assert.equal(transition(two, layout([whole], whole, 12)), 'window');
    assert.equal(transition(two, layout([left, right], right)), null);
    assert.equal(transition(two, { ...two, rows: 31 }), null);
    const partial = framesFor([whole]);
    partial.delete(28);
    assert.equal(readLayout(terminal(whole), partial), null);
    const floating = framesFor([whole]);
    floating.get(0).get(0).floating = true;
    assert.equal(readLayout(terminal(whole), floating), null);
});

test('focus adds only a transient border canvas and never dims pane contents', () => {
    const term = terminal(left);
    const media = new EventTarget();
    const cuts = [], images = [], accents = [];
    let tick;
    const host = {
        clientWidth: 900, clientHeight: 510, children: [],
        appendChild(el) { el.parentElement = this; this.children.push(el); },
    };
    const doc = Object.assign(new EventTarget(), {
        defaultView: {
            AbortController, performance: { now: () => 0 }, matchMedia: () => media,
            requestAnimationFrame(fn) { tick = fn; return 1; }, cancelAnimationFrame() { tick = null; },
        },
        createElement(tag) {
            return {
                tag, children: [], style: {}, appendChild: host.appendChild,
                setAttribute() {},
                remove() { this.parentElement.children = this.parentElement.children.filter(el => el !== this); },
                getContext() { return {
                    canvas: this, clearRect(...args) { cuts.push(args); }, save() {}, restore() {},
                    createLinearGradient() { return { addColorStop() {} }; },
                    createRadialGradient() { assert.fail('entry should not paint a halo'); },
                    translate() {}, scale() {}, rect() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, closePath() {}, stroke() {}, strokeRect() { cuts.push(this.globalAlpha); }, beginPath() {}, roundRect() {}, clip() {},
                    fillText(_, x, y) { accents.push([this.fillStyle, this.globalAlpha, x, y]); }, fillRect() {}, fill() {}, drawImage(...args) { images.push(args); },
                }; },
            };
        },
    });
    const live = { parentElement: host, isConnected: true, width: 900, height: 510 };
    term.element = Object.assign(new EventTarget(), { ownerDocument: doc });
    let switchBuffer;
    term.onResize = () => ({ dispose() {} });
    term.buffer.onBufferChange = fn => { switchBuffer = fn; return { dispose() {} }; };
    const motion = attachPaneMotion(term);
    const frames = framesFor([left, right]);
    motion.update(live, frames);
    assert.equal(host.children.length, 0);
    motion.update(live, frames);
    assert.equal(host.children.length, 0);
    term.buffer.active.cursorX = 53;
    frames.get(0).get(55).mode = 1;
    const title = { headroom: 4, shift: 6, canvas: {} };
    motion.update(live, frames, title, 5);
    assert.deepEqual(host.children.map(el => el.tag), ['canvas']);
    assert.equal(host.children[0].height, 493 + 4 - 5);
    tick(120);
    assert(cuts.some(([x, , width]) => x === 55 * 9 && width === 9), 'leave title text clear');
    assert.equal(images.length, 0, 'focus requires no screenshot');
    tick(390);
    assert(cuts.includes(0.38), 'a single full-border flash follows the sweep');
    term.element.dispatchEvent(new Event('keydown'));
    assert.equal(host.children.length, 0);
    assert.equal(tick, null);
    term.buffer.active = terminal(whole, 0, true).buffer.active;
    motion.update(live, framesFor([whole]), title, 5);
    assert.deepEqual(images[0], [live, 0, 4]);
    assert.deepEqual(images[1], [title.canvas, 0, 0]);
    tick(120);
    const slices = images.filter(args => args.length === 9);
    assert.equal(slices.length, 1, 'a single unscaled body without overlaid straight rails');
    for (const [, , , sw, sh, , , dw, dh] of slices) {
        assert.equal(sw, dw, 'preserve glyph width');
        assert.equal(sh, dh, 'preserve glyph height');
    }
    // A second Ctrl+B, z reverses the same animation instead of jumping
    // to a completed zoom and restarting a full-length restore.
    term.element.dispatchEvent(Object.assign(new Event('keydown'), { key: 'b', ctrlKey: true }));
    term.element.dispatchEvent(Object.assign(new Event('keydown'), { key: 'z' }));
    assert.equal(host.children.length, 1);
    term.buffer.active = terminal(right).buffer.active;
    motion.update(live, frames, title, 5);
    assert.equal(host.children.length, 1);
    tick(125);
    assert.equal(host.children.length, 0);
    term.buffer.active = terminal(left).buffer.active;
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    motion.update(live, frames);
    assert.equal(host.children.length, 0);
    media.matches = false;
    term.buffer.active.type = 'alternate';
    const getLine = term.buffer.active.getLine;
    const blank = { getChars: () => ' ', isInvisible: () => false, getWidth: () => 1 };
    term.buffer.active.getLine = row => getLine(row) ?? { getCell: () => blank };
    switchBuffer();
    motion.update(live, new Map());
    motion.update(live, frames);
    assert.equal(host.children[0].className, 'kael-attach-reveal');
    assert.equal(host.children[0].width, live.width);
    assert.equal(host.children[0].height, live.height, 'include status bar on entry');
    tick(400);
    assert.ok(accents.length > 550, 'a dense wave crosses even an empty 100x30 grid');
    const cx = live.width / 2, cy = live.height / 2;
    for (const [, , x, y] of accents) {
        const distance = Math.hypot(x - cx, y - cy) / Math.hypot(cx, cy);
        assert.ok(distance > 0.36 && distance < 0.64, 'glyphs stay in a circular band at mid-sweep');
    }
    const greens = new Set(accents.filter(([, alpha]) => alpha === 1).map(([color]) => color));
    assert.ok(greens.size > 8, 'the wave varies in shade even at full opacity');
    for (const color of greens) assert.match(color, /^hsl\(86, 54%, ([3-5]\d|6[0-2])%\)$/);
    tick(799);
    assert.equal(host.children.length, 1);
    tick(800);
    assert.equal(host.children.length, 0);
    motion.reset();
    motion.update(live, frames);
    assert.equal(host.children.length, 0, 'ordinary refresh must not replay the entrance');
    switchBuffer();
    motion.update(live, frames);
    assert.equal(host.children.length, 1);
    motion.dispose();
    assert.equal(host.children.length, 0);
});

test('the swept path stays at peak through every corner until the full lap ends', () => {
    for (const [perimeter, tail] of [[20, 6], [160, 32], [400, 48]]) {
        assert.equal(sweepStrength(perimeter, perimeter, 0), 0);
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            const head = t * perimeter;
            assert.equal(sweepStrength(head, perimeter, t), 1);
            assert.equal(sweepStrength(head / 2, perimeter, t), 1);
            assert.equal(sweepStrength(0, perimeter, t), 1);
            if (t === 1) continue;
            assert(Math.abs(sweepStrength(head + tail * 0.08, perimeter, t) - 0.5) < 1e-10);
            assert.equal(sweepStrength(head + tail, perimeter, t), 0);
        }
    }
});

test('sand comes only from the closing pane, including branched layouts', () => {
    const top = [0, 0, 100, 15], bottom = [0, 14, 100, 15];
    const layout = (panes, active) => readLayout(terminal(active), framesFor(panes));
    for (const [old, active, next] of [
        [[left, right], left, [whole]], [[left, right], right, [whole]],
        [[top, bottom], top, [whole]], [[top, bottom], bottom, [whole]],
        [[left, upper, lower], lower, [left, right]],
        [[left, upper, lower], upper, [left, right]],
        [[left, upper, lower], left, [top, bottom]],
    ]) {
        const before = layout(old, active);
        assert.equal(closingPane(before, layout(next, next[0])), before.active);
    }
    assert.equal(closingPane(layout([left, upper, lower], left), layout([whole], whole)), null);
});

test('sand preserves ink colours even on a corner and ignores blank backgrounds', () => {
    const data = new Uint8ClampedArray(16 * 8 * 4);
    for (const background of [12, 245]) {
        data.fill(background);
        for (let i = 3; i < data.length; i += 4) data[i] = 255;
        assert.deepEqual(sandGrains(data, 16, 8, 8, 8), []);
        data.set([65, 200, 255, 255], 0);
        data.set([234, 39, 53, 255], 4 * (16 * 4 + 12));
        const grains = sandGrains(data, 16, 8, 8, 8);
        assert.deepEqual(grains.map(g => g.color), [0x41c8ff, 0xea2735]);
        assert(grains[0].start < grains[1].start);
        assert(grains.every(g => g.dx > 0 && g.start >= 0 && g.start + g.life < 1));
        assert.equal(sandGrains(data, 16, 8, 8, 8, 1).length, 1);
    }
});

test('both slide directions meet on one pixel boundary and reverse without jumping', () => {
    for (const width of [900, 1365, 2560]) {
        for (const dir of [-1, 1]) {
            let previous = 0;
            for (let i = 0; i <= 100; i++) {
                const t = i / 100;
                const { outgoing, incoming } = slideOffsets(width, dir, t);
                assert.equal(incoming - outgoing, dir * width);
                assert(Number.isInteger(incoming));
                assert(Math.abs(outgoing) >= previous);
                const reverse = slideOffsets(width, -dir, 1 - t);
                assert(Math.abs(reverse.incoming - outgoing) <= 1);
                assert(Math.abs(reverse.outgoing - incoming) <= 1);
                previous = Math.abs(outgoing);
            }
            assert.equal(previous, width);
        }
    }
});

test('300 ms sweep and 200 ms flash both finish at the native peak', () => {
    const term = terminal(left);
    const layout = readLayout(term, framesFor([left, right]));
    assert.equal(flashDim(0), 0);
    assert.equal(flashDim(90), 0.38);
    assert(flashDim(140) < flashDim(90));
    assert.equal(flashDim(200), 0);
    assert.equal(pulseBrightness(500), 1);
    assert.equal(pulseBrightness(2500), 0.52);
    assert.equal(pulseBrightness(4500), 1);
    assert.equal(pulseBrightness(300), 1);
    assert(pulseBrightness(1000) < pulseBrightness(500));
    for (const rgb of [0xb1e969, 0xffe1ea, 0xb69cff]) {
        const channels = [16, 8, 0].map(n => rgb >> n & 255);
        term.buffer.active.getLine = () => ({ getCell: () => ({
            isBold: () => true, isFgRGB: () => true, getFgColor: () => rgb,
        }) });
        const dim = channels.map(c => Math.round(c * 0.52).toString(16).padStart(2, '0')).join('');
        assert.deepEqual(focusBase(term, layout, '02' + dim), channels);
        assert.equal(focusBase(term, layout, '027ccbff'), undefined);
    }
});

test('Dock silhouette expands vertically for side-by-side, stacked and nested panes', () => {
    const full = { x: 0, y: 0, w: 1365, h: 767 };
    for (const [pane, reversed] of [
        [{ x: 0, y: 0, w: 520, h: 767 }, true],
        [{ x: 520, y: 0, w: 845, h: 767 }, true],
        [{ x: 0, y: 0, w: 1365, h: 330 }, false],
        [{ x: 0, y: 330, w: 1365, h: 437 }, true],
        [{ x: 894, y: 411, w: 471, h: 356 }, true],
        [{ x: 400, y: 176, w: 27, h: 48 }, false],
    ]) {
        const at = t => dockGeometry(pane, full.w, full.h, t);
        assert.deepEqual(at(0).box, pane);
        assert.deepEqual(at(1).box, full);
        assert.equal(at(0.5).box.y, at(0.5).a);
        assert.equal(at(0.5).box.h, at(0.5).b - at(0.5).a);
        assert.equal(at(0.5).reversed, reversed);
        assert(at(0.5).neckStart > at(0.5).start);
        assert(at(0.5).neckEnd < at(0.5).end);
        for (let i = 0; i <= 100; i++) {
            const { box, a, b, neckStart, neckEnd } = at(i / 100);
            assert(b > a && neckEnd > neckStart);
            assert(box.x >= 0 && box.y >= 0 && box.w > 0 && box.h > 0);
            assert(box.x + box.w <= full.w && box.y + box.h <= full.h);
        }
    }
});

test('a complete floating frame slides out and back without treating dragging as tiling', () => {
    const rect = [10, 3, 80, 23];
    function floatingPane(bounds) {
        const frames = framesFor([whole]);
        for (const [y, row] of framesFor([bounds])) {
            for (const [x, value] of row) frames.get(y).set(x, { ...value, floating: true });
        }
        return readLayout(terminal(bounds), frames);
    }
    const normal = readLayout(terminal(right), framesFor([left, right]));
    const out = floatingPane(rect);
    assert.deepEqual(out.active, { x: 10, y: 3, w: 80, h: 23 });
    assert.equal(transition(normal, out), 'float');
    assert.equal(transition(out, normal), 'tile');
    assert.equal(transition(out, floatingPane([4, 4, 52, 18])), null);
});

test('floating motion starts at the tile and ends exactly at the positioned floating frame', () => {
    const { floatingGeometry } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-motion');
    const tile = { x: 520, y: 180, w: 480, h: 300 };
    const target = { x: 100, y: 50, w: 800, h: 400 };
    for (const [t, rect] of [[0, tile], [1, target]]) {
        const frame = floatingGeometry(tile, target, t);
        assert.deepEqual([frame.start, frame.end, frame.a, frame.b],
            [rect.x, rect.x + rect.w, rect.y, rect.y + rect.h]);
        assert.equal(frame.neckStart, frame.start);
        assert.equal(frame.neckEnd, frame.end);
    }
    for (let i = 0; i < 100; i++) {
        const f = floatingGeometry(tile, target, i / 100);
        assert(f.a < f.b && f.start < f.end && f.neckStart < f.neckEnd);
    }
});

function glassFixture(glass = true) {
    const term = terminal(right);
    const media = new EventTarget();
    const cursor = { style: { visibility: 'visible' }, animate: () => ({ pause() {}, cancel() {} }) };
    const title = { canvas: { style: { visibility: '' } }, headroom: 4, alpha: glass };
    const fills = [], composites = [], images = [];
    let tick, resized;
    const host = { clientWidth: 900, clientHeight: 510, children: [],
        appendChild(el) { el.parentElement = this; this.children.push(el); } };
    const doc = Object.assign(new EventTarget(), {
        defaultView: { AbortController, performance: { now: () => 0 }, matchMedia: () => media,
            requestAnimationFrame(fn) { tick = fn; return 1; }, cancelAnimationFrame() { tick = null; } },
        createElement() {
            return { style: {}, setAttribute() {},
                remove() { host.children = host.children.filter(el => el !== this); },
                getContext() {
                    return { canvas: this, clearRect() {}, save() {}, restore() {}, clip() {},
                        setLineDash() {}, strokeRect() {}, drawImage(...args) { images.push(args); }, transform() {},
                        createLinearGradient() { return { addColorStop() {} }; },
                        beginPath() {}, closePath() {}, rect() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
                        bezierCurveTo() {}, fill() {}, stroke() {}, fillRect() { fills.push(this.canvas); },
                        set globalCompositeOperation(value) { composites.push(value); } };
                } };
        },
    });
    term.element = Object.assign(new EventTarget(), { ownerDocument: doc, querySelectorAll: () => [cursor] });
    term.onResize = fn => { resized = fn; return { dispose() {} }; };
    term.buffer.onBufferChange = () => ({ dispose() {} });
    const listeners = new Set();
    term.onRender = fn => {
        listeners.add(fn);
        return { dispose: () => listeners.delete(fn) };
    };
    const motion = attachPaneMotion(term);
    const live = { parentElement: host, isConnected: true, width: 900, height: 510, style: { maskImage: 'none' } };
    const update = (rect, frames, zoom, index = 0) => {
        term.buffer.active = terminal(rect, index, zoom).buffer.active;
        motion.update(live, frames, title, 5, glass ? { background: { css: '#17171780', rgba: 0x17171780 } } : undefined);
    };
    const tiled = framesFor([left, right]);
    function restored() {
        assert.equal(host.children.length, 0);
        assert.equal(live.style.maskImage, 'none');
        assert.equal(title.canvas.style.visibility, '');
        assert.equal(cursor.style.visibility, 'visible');
    }
    return { term, title, live, cursor, host, motion, update, restored, fills, composites, images, listeners,
        tick: ms => tick(ms), resized, tiled };
}

test('prefix guide obscuring a divider keeps the clean source for zoom and float', () => {
    const { term, host, motion, update, restored, images, tick, tiled } = glassFixture();
    const full = framesFor([whole]);
    const rect = [10, 3, 80, 23];
    const floating = framesFor([rect]);
    for (const row of floating.values()) for (const cell of row.values()) cell.floating = true;
    update(right, tiled);
    for (const [source, target, frames, zoom, effect] of [
        [tiled, whole, full, true, 'zoom'], [full, right, tiled, false, 'zoom'],
        [tiled, rect, floating, false, 'float'], [floating, right, tiled, false, 'float'],
    ]) {
        const covered = new Map(source);
        covered.delete(15);
        images.length = 0;
        update(right, covered);
        update(right, covered);
        restored();
        const captures = images.length;
        term.element.dispatchEvent(new Event('keydown'));
        update(target, frames, zoom);
        assert.equal(host.children[0]?.className, 'kael-dock-' + effect);
        assert.ok(captures > 0, 'save the source before the guide is painted');
        assert.equal(images.length, captures + 1, 'use the saved image instead of recapturing the guide');
        tick(390);
        restored();
    }
    motion.dispose();
});

test('an empty paint can precede a toggle but cannot keep a stale source indefinitely', () => {
    const { term, motion, update, restored, tiled, host, tick } = glassFixture();
    const win = term.element.ownerDocument.defaultView;
    let expire;
    win.setTimeout = fn => { expire = fn; return 1; };
    win.clearTimeout = () => { expire = undefined; };
    update(right, tiled);
    update(right, new Map());
    update(whole, framesFor([whole]), true);
    assert.equal(expire, undefined);
    assert.equal(host.children[0]?.className, 'kael-dock-zoom');
    tick(390);
    update(whole, new Map());
    expire();
    update(right, tiled);
    restored();
    motion.dispose();
});

test('dismissed guides and resize do not start stale pane transitions', () => {
    const { motion, update, restored, tiled, resized } = glassFixture();
    update(right, tiled);
    const partial = new Map([[0, tiled.get(0)]]);
    update(right, partial);
    assert.equal(motion.needsFullLayout(partial, () => partial), false);
    assert.equal(motion.needsFullLayout(partial, () => tiled), true);
    update(right, tiled);
    assert.equal(motion.needsFullLayout(partial, () => assert.fail()), false);
    restored();
    update(right, partial);
    resized();
    update(whole, framesFor([whole]), true);
    restored();
    motion.dispose();
});

test('glass zoom and float mask only the live grid, restore on interrupt, and never prefill snapshots', () => {
    const { term, title, live, cursor, host, motion, update, restored, fills, composites, tick, resized, tiled } = glassFixture();
    update(right, tiled);
    update(whole, framesFor([whole]), true);
    assert.match(live.style.maskImage, /transparent 95\./);
    assert.equal(title.canvas.style.visibility, 'hidden');
    assert.equal(cursor.style.visibility, 'hidden');
    tick(180);
    assert(fills.every(canvas => canvas === host.children[0]));
    term.element.dispatchEvent(new Event('pointerdown'));
    restored();
    update(right, tiled);
    tick(400);
    restored();
    const target = [10, 3, 80, 23];
    const floating = framesFor([target]);
    for (const row of floating.values()) for (const frame of row.values()) frame.floating = true;
    update(target, floating);
    tick(190);
    assert.deepEqual(composites, ['destination-out', 'lighter']);
    update(right, tiled);
    tick(80);
    resized();
    restored();
    motion.dispose();
});

test('SIXEL follows zoom, restore, float and tile with delayed image updates', () => {
    for (const glass of [true, false]) {
        const { host, motion, update, restored, images, listeners, tick, tiled, resized } = glassFixture(glass);
        const source = { width: 450, height: 255, style: { visibility: '' } };
        const target = { width: 450, height: 255, style: { visibility: 'visible' } };
        let layer = source;
        host.querySelector = selector => selector === 'canvas.xterm-image-layer' ? layer : null;
        const floating = [10, 3, 80, 23];
        const floatingFrames = framesFor([floating]);
        for (const row of floatingFrames.values()) for (const cell of row.values()) cell.floating = true;
        const draws = canvas => images.filter(args => args[0] === canvas);
        update(right, tiled);
        for (const dest of [[whole, framesFor([whole]), true], [right, tiled],
                            [floating, floatingFrames], [right, tiled]]) {
            images.length = 0;
            update(...dest);
            assert.equal(listeners.size, 1);
            assert.equal(source.style.visibility, 'hidden');
            assert.deepEqual(draws(source), [[source, 0, 4, 900, 510]]);
            layer = null;
            tick(60);
            layer = target;
            for (const fn of listeners) fn();
            assert.equal(target.style.visibility, 'hidden');
            tick(120);
            assert.deepEqual(draws(target), [[target, 0, 4, 900, 510]]);
            for (const fn of listeners) { fn(); fn(); }
            tick(190);
            tick(250);
            assert.equal(draws(target).length, 2);
            assert.equal(draws(source).length, 1);
            tick(390);
            restored();
            assert.equal(listeners.size, 0);
            assert.equal(source.style.visibility, '');
            assert.equal(target.style.visibility, 'visible');
            layer = source;
        }
        update(whole, framesFor([whole]), true);
        tick(100);
        update(right, tiled);
        tick(50);
        resized();
        restored();
        assert.equal(source.style.visibility, '');
        assert.equal(listeners.size, 0);
        motion.dispose();
    }
});

test('glass slides preserve the status strip and restore image layers on reversal and cancellation', () => {
    const { term, live, host, motion, update, restored, fills, composites, images, tick, resized, tiled } = glassFixture();
    const source = { width: 450, height: 255, style: { visibility: '' } };
    const target = { ...source, style: { visibility: 'visible' } };
    let graphics = source;
    host.querySelector = () => graphics;
    const show = index => update(right, tiled, false, index);
    show(0);
    show(1);
    assert.match(live.style.maskImage, /transparent 95\./);
    assert.equal(source.style.visibility, 'hidden');
    graphics = target;
    tick(160);
    assert.equal(target.style.visibility, 'hidden');
    const late = { ...source, style: { visibility: '' } };
    graphics = late;
    tick(170);
    assert.equal(late.style.visibility, 'hidden');
    for (const layer of [source, target]) {
        assert.deepEqual(images.find(([image]) => image === layer), [layer, 0, 4, 900, 510]);
    }
    assert.deepEqual(composites, ['source-atop', 'source-atop']);
    assert(fills.every(canvas => canvas === host.children[0]));
    show(0);
    tick(180);
    restored();
    assert.equal(late.style.visibility, '');
    assert.equal(source.style.visibility, '');
    assert.equal(target.style.visibility, 'visible');
    show(2);
    tick(70);
    show(3);
    assert.equal(host.children.length, 1);
    term.element.dispatchEvent(new Event('pointerdown'));
    restored();
    assert.equal(target.style.visibility, 'visible');
    show(4);
    resized();
    restored();
    motion.dispose();
});

test('attach hides the first frame and reveals each layer once, with early cancellation', () => {
    const term = terminal(right);
    const media = new EventTarget();
    let tick, switchBuffer, timeout, resize;
    const layer = (className, height) => ({ tagName: 'CANVAS', className, height, style: { maskImage: 'none' } });
    const host = { clientWidth: 900, clientHeight: 510, style: { opacity: '0.8' }, children: [],
        appendChild(el) { el.parentElement = this; this.children.push(el); } };
    const doc = Object.assign(new EventTarget(), {
        defaultView: { AbortController, performance: { now: () => 0 }, matchMedia: () => media,
            requestAnimationFrame(fn) { tick = fn; return 1; }, cancelAnimationFrame() { tick = undefined; },
            setTimeout(fn) { timeout = fn; return 1; }, clearTimeout() { timeout = undefined; } },
        createElement() {
            return { ...layer('', 0), setAttribute() {},
                remove() { host.children = host.children.filter(el => el !== this); },
                getContext() {
                    return { canvas: this, clearRect() {}, save() {}, restore() {}, translate() {}, scale() {},
                        createRadialGradient() { return { addColorStop() {} }; }, fillText() {}, fillRect() {} };
                } };
        },
    });
    term.element = Object.assign(new EventTarget(), { ownerDocument: doc });
    term.onResize = fn => { resize = fn; return { dispose() {} }; };
    term.buffer.onBufferChange = fn => { switchBuffer = fn; return { dispose() {} }; };
    term.buffer.active.type = 'alternate';
    const live = Object.assign(layer('xterm-text-layer', 510), { width: 900, isConnected: true });
    const title = layer('kael-pane-title-layer', 21);
    const status = layer('kael-status-motion', 17);
    for (const el of [live, title, status]) host.appendChild(el);
    const motion = attachPaneMotion(term);
    const frames = framesFor([left, right]);
    const partial = new Map([[0, frames.get(0)]]);
    const update = f => motion.update(live, f, { canvas: title, headroom: 4, alpha: true }, 5,
        { background: { css: 'transparent', rgba: 0 } });
    switchBuffer();
    update(partial);
    assert.equal(host.style.opacity, '0');
    term.element.dispatchEvent(new Event('keydown'));
    assert.equal(host.style.opacity, '0.8');
    update(frames);
    assert.equal(tick, undefined);
    switchBuffer();
    update(partial);
    timeout();
    assert.equal(host.style.opacity, '0.8');
    switchBuffer();
    update(partial);
    update(frames);
    assert.equal(timeout, undefined);
    assert.equal(host.style.opacity, '0.8');
    for (const el of [live, title, status]) assert.match(el.style.maskImage, /transparent, transparent/);
    const image = layer('xterm-image-layer', 255);
    host.appendChild(image);
    tick(400);
    assert.match(live.style.maskImage, /black 36%/);
    assert.equal(image.style.maskImage, live.style.maskImage);
    assert.notEqual(status.style.maskImage, live.style.maskImage);
    assert.notEqual(title.style.maskImage, live.style.maskImage);
    update(new Map());
    assert.ok(tick);
    term.element.dispatchEvent(new Event('pointerdown'));
    for (const el of host.children) assert.equal(el.style.maskImage, 'none');
    update(frames);
    assert.equal(tick, undefined);
    switchBuffer();
    update(partial);
    resize();
    assert.equal(host.style.opacity, '0', 'keep the first frame hidden during fitting');
    update(frames);
    const reveal = host.children.at(-1);
    assert.equal(reveal.className, 'kael-attach-reveal');
    // Compact margins can fit another row immediately after the first paint.
    term.rows++;
    live.height += 17;
    host.clientHeight += 17;
    resize();
    update(new Map());
    const fitted = framesFor([[0, 0, 51, 30], [51, 0, 49, 30]]);
    update(fitted);
    tick(400);
    assert.equal(host.children.at(-1), reveal);
    assert.match(live.style.maskImage, /black 36%/);
    assert.equal(reveal.height, live.height + 4);
    const radius = Math.hypot(host.clientWidth, reveal.height) / 2;
    for (const el of [live, title, status, image]) {
        assert.ok(el.style.maskImage.startsWith(`radial-gradient(circle ${radius}px at 50% `));
    }
    tick(800);
    resize();
    update(fitted);
    assert.equal(tick, undefined, 'later resizes must not replay entry');
    assert.equal(host.children.length, 4);
    for (const el of host.children) assert.equal(el.style.maskImage, 'none');
    motion.dispose();
});

test('splits never composite a snapshot over the live pane, even on the first frame', () => {
    for (const pane of [left, right, upper, lower]) {
        const { update, host, motion, images, tick, restored, term, live } = glassFixture();
        const nested = pane === upper || pane === lower;
        update(nested ? right : whole, framesFor(nested ? [left, right] : [whole]));
        update(pane, framesFor(nested ? [left, upper, lower] : [left, right]));
        assert.equal(host.children[0].className, 'kael-pane-open');
        assert.equal(images.length, 0);
        for (const ms of [16, 90, 179, 300]) {
            tick(ms);
            assert.equal(images.length, 0);
        }
        assert.equal(live.style.maskComposite, 'subtract, add');
        term.element.dispatchEvent(new Event('keydown'));
        restored();
        assert.equal(live.style.maskComposite, undefined);
        motion.dispose();
        restored();
    }
});

test('rapid splits settle in 300 ms and release the live grid', () => {
    const { update, host, motion, tick, restored, term, tiled } = glassFixture();
    update(whole, framesFor([whole]));
    update(right, tiled);
    update(lower, framesFor([left, upper, lower]));
    const buf = term.buffer.active;
    buf.cursorX += 2;
    buf.getLine = () => ({ translateToString: () => '❯ ' });
    tick(10);
    tick(299);
    assert.equal(host.children.length, 1);
    tick(301);
    restored();
    motion.dispose();
});

test('drag preview corners align with titled frames without triggering layout animations', () => {
    const { withCanvasPaneBorders } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/canvas-pane-borders');
    const frames = framesFor([left, upper, lower]);
    const preview = framesFor([left, upper, lower]);
    for (const rows of [frames, preview]) {
        for (const [row, columns] of rows) {
            for (const [x, frame] of columns) {
                for (const edge of frame.edges) if (edge) edge.colors = '02b1e969';
                frame.offset = 0;
                frame.mode = 0;
                if (frame.edges[1] && x >= 51 && (x === 54 || rows === preview)) {
                    frame.mode = 1;
                    frame.boxGlyph = true;
                }
            }
        }
    }
    assert.ok(readLayout(terminal(left), frames));
    assert.equal(readLayout(terminal(left), preview), null);
    for (const [width, height, scale] of [[9, 19, 1], [13, 25, 1.5], [18, 38, 2]]) {
        function paint(rows) {
            const strokes = [];
            const layer = {
                _themeService: { colors: {} },
                _ctx: { save() {}, restore() {}, fillRect: (...rect) => strokes.push(rect) },
                _drawBackground() {},
            };
            const dimensions = {
                device: { cell: { width, height }, canvas: { width: width * 100 } },
                css: { canvas: { width: width * 100 / scale } },
            };
            withCanvasPaneBorders(layer, dimensions, rows, { shift: Math.round(5 * scale) },
                () => layer._drawBackground(0, 28));
            return strokes;
        }
        const actual = paint(preview);
        assert.ok(actual.length > 0);
        assert.deepEqual(actual, paint(frames));
    }
});

test('OSC drop shading reaches the inner edge without crossing strokes or shared row gaps', () => {
    const { attachPaneBorders, withCanvasPaneBorders } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/canvas-pane-borders');
    const lines = Array.from({ length: 4 }, () => ({
        length: 3, _extendedAttrs: {}, loadCell() {}, getBg: () => 1 << 28,
        setCell(x, cell) { this._extendedAttrs[x] = cell.extended; },
    }));
    let emit;
    const borders = attachPaneBorders({
        cols: 3, rows: 4,
        parser: { registerOscHandler(code, fn) { assert.equal(code, 7757); emit = fn; } },
        _core: { _bufferService: { buffer: { ybase: 0, ydisp: 0, lines: { get: y => lines[y] } } } },
        buffer: { active: { getNullCell: () => ({ extended: { clone: () => ({}) }, getChars: () => '─' }) } },
    });
    for (const [accent, shade] of [['0ab1e969', '#203523'], ['0a84ceff', '#182d41'], ['0affb477', '#392a20']]) {
        for (const top of [0, 1]) {
            for (const line of lines) line._extendedAttrs = {};
            for (const [x, mask] of ['2', '3', '1'].entries()) {
                emit(`${x};${top};1;1;${top ? '3:02b1e969' : ''};${mask}:${accent};`);
                emit(`${x};${top + 2};1;1;${mask}:${accent};3:02b1e969;`);
            }
            emit(`0;${top + 1};1;0;;;e:${accent}`);
            emit(`2;${top + 1};1;0;;;d:${accent}`);
            const frames = borders.visibleFrames(top, top + 2);
            for (const [width, height, scale] of [[9, 19, 1], [13, 25, 1.5], [18, 38, 2]]) {
                const fills = [];
                const layer = {
                    _themeService: { colors: {} }, _drawBackground() {},
                    _ctx: { save() {}, restore() {}, fillRect(x, y, w, h) {
                        if (this.fillStyle === shade) fills.push([x, y, w, h]);
                    } },
                };
                const dimensions = {
                    device: { cell: { width, height }, canvas: { width: 3 * width } },
                    css: { canvas: { width: 3 * width / scale } },
                };
                const shift = Math.round(5 * scale);
                withCanvasPaneBorders(layer, dimensions, frames, { shift }, () => layer._drawBackground(top, top + 2));
                const stroke = Math.round(scale);
                const gap = Math.floor((width - stroke) / 2);
                const y0 = (top + 1) * height - Math.floor((height - stroke) / 2) - (top ? 0 : shift);
                const y1 = (top + 2) * height + gap;
                // The central cell is already filled by tmux.
                fills.push([width, (top + 1) * height, width, height]);
                const pixels = new Uint8Array(3 * width * 4 * height);
                for (const [x, y, w, h] of fills) {
                    for (let j = y; j < y + h; j++) {
                        for (let i = x; i < x + w; i++) pixels[j * width * 3 + i]++;
                    }
                }
                const expected = new Uint8Array(pixels.length);
                for (let j = y0; j < y1; j++) {
                    expected.fill(1, j * width * 3 + width - gap, j * width * 3 + 2 * width + gap);
                }
                assert.deepEqual(pixels, expected, JSON.stringify({ top, width, height, y0, y1, fills }));
            }
        }
    }
});

test('drop icons share one centered square and leave narrow or unrelated glyphs native', () => {
    const { withCanvasPaneBorders } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/canvas-pane-borders');
    for (const [width, height] of [[8, 25], [13, 30], [16, 50]]) {
        const paths = new Set();
        const shifts = [], scales = [];
        let native = 0;
        class Path { constructor(d) { this.d = d; } }
        const ctx = {
            canvas: { ownerDocument: { defaultView: { Path2D: Path } } },
            save() {}, restore() {}, beginPath() {}, fill() {},
            fillRect(...args) { assert.deepEqual(args, [0, 0, 3 * width, height]); },
            translate(x, y) { shifts.push([x, y]); },
            scale(x, y) { assert.equal(x, y); scales.push(x); },
            roundRect(...args) { assert.deepEqual(args, [0, 0, 24, 24, 5]); },
            stroke(path) { paths.add(path.d); },
        };
        const layer = { _ctx: ctx, _themeService: { colors: {} }, _drawChars() { native++; } };
        const dimensions = { device: { cell: { width, height } }, css: { canvas: { width: 800 } } };
        let pad = ' ';
        let accent = 0xb1e969;
        const cell = { isBold: () => true, isInverse: () => false, isFgRGB: () => true, getFgColor: () => 0x101c18,
            isBgRGB: () => true, getBgColor: () => accent, getChars: () => pad };
        const buffer = { viewportY: 0, getLine: () => ({ getCell: () => cell }) };
        withCanvasPaneBorders(layer, dimensions, new Map([[0, new Map()]]), { shift: 0 }, () => {
            for (const icon of '↗⇄◀▶▲▼×') {
                accent = icon === '⇄' ? 0x84ceff : icon === '×' ? 0xffb477 : 0xb1e969;
                layer._drawChars({ ...cell, getChars: () => icon }, 5, 2);
                const size = Math.round(Math.min(3 * width, height) * 5 / 6);
                assert.deepEqual(scales.splice(0), [size / 24, 7 / 8]);
                assert.deepEqual(shifts.splice(0), [[4 * width, 2 * height],
                    [(3 * width - size) / 2, (height - size) / 2], [1.5, 1.5]]);
            }
            layer._drawChars({ ...cell, getChars: () => 'X' }, 5, 2);
            pad = 'x';
            layer._drawChars({ ...cell, getChars: () => '×' }, 5, 2);
        }, buffer);
        assert.equal(paths.size, 7);
        assert.equal(native, 2);
    }
});

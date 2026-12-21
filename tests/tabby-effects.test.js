'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { attachEffects, deletedRange } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/effects');

test('Tabby and tmux drop the same visible text and colors, respect pane bounds and clean up', () => {
    let key, tick, timer, mounted, disposed = 0;
    const marks = [];
    const colors = [];
    const ctx = {
        clearRect() {},
        createLinearGradient() { return { addColorStop() {} }; },
        createRadialGradient() { return { addColorStop() {} }; },
        beginPath() {}, rect() {}, fill() {}, drawImage() {},
        fillRect() { marks.push('rect'); },
        fillText(char) {
            colors.push(this.fillStyle);
            marks.push(char);
        },
    };
    const screen = {
        clientWidth: 80, clientHeight: 20,
        appendChild(layer) { mounted = layer; },
    };
    const host = { ...screen, clientWidth: 92, clientHeight: 36 };
    const media = new EventTarget();
    const win = Object.assign(new EventTarget(), {
        AbortController, matchMedia: () => media, performance: { now: () => 0 },
        requestAnimationFrame(fn) { tick = fn; },
        cancelAnimationFrame() { tick = null; },
        setTimeout(fn) { timer = fn; },
        clearTimeout() { timer = null; },
    });
    const doc = Object.assign(new EventTarget(), {
        defaultView: win, hasFocus: () => true,
        createElement: () => ({
            getContext: () => ctx, style: {}, setAttribute() {}, isConnected: true,
            remove() { mounted = null; },
        }),
    });
    ctx.canvas = { ownerDocument: doc };
    const element = Object.assign(new EventTarget(), {
        closest: () => ({ parentElement: host }), ownerDocument: doc, contains: () => true, querySelector: () => screen,
    });
    const subscription = { dispose() { disposed++; } };
    let line = '$ ls';
    const term = {
        element, cols: 8, rows: 1,
        onKey(fn) { key = fn; return subscription; },
        onResize() { return subscription; },
        buffer: { active: { baseY: 0, viewportY: 0, cursorY: 0, cursorX: 7,
            getLine: () => ({
                translateToString: () => line,
                getCell: () => ({ getChars: () => 'X' }),
            }),
        } },
    };
    let frames;
    const effects = attachEffects(term, {}, () => frames);
    key({ key: '\r', domEvent: {} });
    assert.equal(mounted, undefined);
    assert.equal(tick, undefined);
    // Actual 80x24 compact tmux layout: full-height left, two panes on the right.
    term.cols = 80;
    term.rows = 24;
    screen.clientWidth = 800;
    screen.clientHeight = 480;
    frames = new Map();
    for (let y = 0; y <= 22; y++) {
        const row = new Map();
        for (let x = 0; x < 80; x++) {
            if (y === 0 || y === 22 || [0, 40, 41, 79].includes(x) || (y === 11 && x > 40)) {
                row.set(x, {});
            }
        }
        frames.set(y, row);
    }
    const buf = term.buffer.active;
    const layout = frames;
    term._core = { _themeService: { colors: {
        foreground: { css: '#eeeeee' }, background: { css: '#111111' },
        ansi: { 9: { css: '#ff4040' } },
    } } };
    term.options = { drawBoldTextInBrightColors: true };
    for (const [left, top, cols, rows] of [[0, 0, 80, 24], [42, 12, 37, 10], [42, 1, 37, 10], [1, 1, 39, 21]]) {
        frames = left ? layout : undefined;
        buf.type = left ? 'alternate' : 'normal';
        buf.cursorX = left || 7;
        buf.cursorY = top;
        buf.getLine = y => ({
            translateToString: () => '$ clear',
            getCell(x) {
                assert(x >= left && x < left + cols && y >= top && y < top + rows);
                const i = x - left;
                return {
                    getChars: () => ['中', 'skip', 'é', 'A', 'secret', 'B'][i] ?? ' ',
                    getWidth: () => i === 0 ? 2 : i === 1 ? 0 : 1,
                    isInvisible: () => i === 4, isBold: () => i === 2,
                    isDim: () => false, isItalic: () => false, isInverse: () => i === 5,
                    getFgColor: () => i === 0 ? 0x0abcde : 1,
                    isFgRGB: () => i === 0, isFgPalette: () => i === 2,
                    getBgColor: () => 0, isBgRGB: () => false, isBgPalette: () => false,
                };
            },
        });
        key({ key: left ? '\x0c' : '\r', domEvent: {} });
        assert.equal(mounted.width, cols * 10);
        assert.equal(mounted.height, rows * 20);
        assert(mounted.style.cssText.includes(`left:${left * 10}px;top:${top * 20}px`));
        marks.length = colors.length = 0;
        tick(0);
        assert.deepEqual(marks, Array(rows).fill(['中', 'é', 'A', 'B']).flat());
        assert.deepEqual(colors, Array(rows).fill(['#0abcde', '#ff4040', '#eeeeee', '#111111']).flat());
        tick(650);
    }
    frames.clear();
    key({ key: '\x0c', domEvent: {} });
    assert.equal(mounted, null);
    timer();
    assert.equal(mounted.className, 'kael-matrix-saver');
    assert.equal(mounted.width, host.clientWidth);
    assert.equal(mounted.height, host.clientHeight);
    assert(mounted.style.cssText.includes('inset:0;width:100%;height:100%'));
    tick(100);
    assert(marks.includes('rect'));
    host.clientWidth = 720;
    host.clientHeight = 420;
    tick(4500);
    assert.equal(mounted.width, 720);
    assert.equal(mounted.height, 420);
    element.dispatchEvent(new Event('keydown'));
    assert.equal(mounted, null);
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    key({ key: '\x0c', domEvent: {} });
    assert.equal(mounted, null);
    effects.dispose();
    assert.equal(disposed, 2);
    assert.equal(timer, null);
    assert.equal(tick, null);
});

test('typing glow waits for visible echo, supports IME and cancels on paste and blur', () => {
    const keys = [];
    const renders = [];
    let now = 0;
    const marks = new Set();
    const source = { width: 800, height: 480, parentElement: { appendChild(c) { marks.add(c); } } };
    const media = new EventTarget();
    const win = Object.assign(new EventTarget(), {
        AbortController, matchMedia: () => media, performance: { now: () => now },
        clearTimeout() {}, cancelAnimationFrame() {},
    });
    const doc = Object.assign(new EventTarget(), {
        defaultView: win, hasFocus: () => true,
        createElement: () => ({
            style: {}, setAttribute() {}, getContext: () => ({ drawImage() {} }),
            animate(frames, options) {
                assert.equal(options.duration, 245);
                return { cancel() {} };
            },
            remove() { marks.delete(this); },
        }),
    });
    const element = Object.assign(new EventTarget(), {
        ownerDocument: doc, contains: () => true, querySelector: () => source,
    });
    const buf = { cursorY: 1, cursorX: 0, baseY: 0, viewportY: 0,
        getLine: () => ({ getCell: x => ({
            isInvisible: () => x === 5, getWidth: () => [2, 4].includes(x) ? 0 : 1,
            getChars: () => 'X',
        }) }),
    };
    const sub = { dispose() {} };
    const term = { element, buffer: { active: buf }, _core: {
        _renderService: { dimensions: { device: { cell: { width: 10, height: 20 } } } },
    }, onKey(fn) { keys.push(fn); return sub; }, onRender(fn) { renders.push(fn); return sub; }, onResize: () => sub };
    const fx = attachEffects(term, { idleSeconds: 0 });
    const refresh = () => renders.forEach(render => render({ start: 0, end: 23 }));
    const type = () => keys.forEach(key => key({ key: "x", domEvent: {} }));
    type();
    refresh();
    assert.equal(marks.size, 0);
    buf.cursorX++;
    refresh();
    assert.equal(marks.size, 1);
    element.dispatchEvent(new Event('paste'));
    assert.equal(marks.size, 0);
    element.dispatchEvent(Object.assign(new Event('compositionend'), { data: '中文' }));
    buf.cursorX += 4;
    refresh();
    assert.equal([...marks][0].width, 40);
    win.dispatchEvent(new Event('blur'));
    assert.equal(marks.size, 0);
    type();
    buf.cursorX++;
    refresh();
    assert.equal(marks.size, 0);
    type();
    now = 400;
    buf.cursorX++;
    refresh();
    assert.equal(marks.size, 0);
    fx.dispose();
});

test('deletion uses the echoed edit range including repeats and wide cells', () => {
    const cells = text => Array.from(text.padEnd(14), glyph => glyph === ' ' ? null : { glyph, width: 1 });
    assert.deepEqual(deletedRange(cells('hello'), cells('helo'), 4, 3, 'back', 1), [3, 4]);
    assert.deepEqual(deletedRange(cells('abcde'), cells('ade'), 1, 1, 'forward', 2), [1, 3]);
    assert.deepEqual(deletedRange(cells('foo bar'), cells('foo '), 7, 4, 'word', 1), [4, 7]);
    assert.deepEqual(deletedRange(cells('foo bar'), cells('foo '), 4, 4, 'right', 1), [4, 7]);
    assert.deepEqual(deletedRange(cells('$ hello'), cells('$ '), 7, 2, 'left', 1), [2, 7]);
    const wide = cells('a中 b');
    wide[1].width = 2;
    assert.deepEqual(deletedRange(wide, cells('ab'), 3, 1, 'back', 1), [1, 3]);
    assert.deepEqual(deletedRange(wide, cells('ab'), 1, 1, 'forward', 1), [1, 3]);
    assert.equal(deletedRange(cells('abc'), cells('abc'), 3, 2, 'back', 1), undefined);
    assert.equal(deletedRange(cells('abc'), cells('xyz'), 2, 1, 'back', 1), undefined);
});

test('Matrix rain uses fixed vertical tracks with varied depth and speed', () => {
    const { rainField } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/matrix-saver');
    const streams = rainField(1280, 720, 12);
    assert.deepEqual(streams, rainField(1280, 720, 12));
    assert(streams.every(s => s.x >= 0 && s.x < 1280));
    assert(new Set(streams.map(s => s.speed)).size > 10);
    assert(streams[0].line < streams.at(-1).line * 0.5);
    assert(streams.every(s => s.speed > 0 && s.span > s.length * s.line));
});

test('rain uses only SPESBOT letters in both cases, including across the center', () => {
    const { matrixSaver, symbols } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/matrix-saver');
    assert.equal(symbols, 'SPESBOTspesbot');
    const letters = new Set();
    const tiles = new Set();
    const pen = { fillText(c) { letters.add(c); } };
    const doc = { createElement: () => ({ getContext: () => pen }) };
    const draw = matrixSaver({
        canvas: { ownerDocument: doc },
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
        drawImage(atlas, sx, sy, sw, sh, x, y) {
            tiles.add(Math.floor((x + sw / 2) / 320) + ',' + Math.floor((y + sh / 2) / 180));
        },
    }, 960, 540);
    for (const time of [0, 3, 6.6, 11, 14, 30]) draw(time);
    assert.deepEqual(letters, new Set(symbols));
    for (let x = 0; x < 3; x++) {
        for (let y = 0; y < 3; y++) assert(tiles.has(x + ',' + y));
    }
});

test('deleted ink immediately drifts right in the original color, including on the bottom row', () => {
    const keys = [], text = [], dust = [];
    let render, tick, mounted, samples = 0;
    const media = new EventTarget();
    const win = Object.assign(new EventTarget(), {
        AbortController, matchMedia: () => media, performance: { now: () => 0 },
        requestAnimationFrame(fn) { tick = fn; }, cancelAnimationFrame() { tick = null; },
        setTimeout() {}, clearTimeout() {},
    });
    const screen = { clientWidth: 240, clientHeight: 80, appendChild(layer) { mounted = layer; } };
    const doc = Object.assign(new EventTarget(), {
        defaultView: win, hasFocus: () => true,
        createElement() {
            const layer = { ownerDocument: this, isConnected: true, style: {}, setAttribute() {},
                remove() { mounted = null; } };
            layer.getContext = () => ({
                canvas: layer, clearRect() {},
                fillText(c) { if (this.canvas === mounted) text.push(c); },
                fillRect(x, y, size) { dust.push({ x, y, size, color: this.fillStyle, alpha: this.globalAlpha }); },
                getImageData(x, y, w, h) {
                    samples++;
                    const data = new Uint8ClampedArray(w * h * 4);
                    for (let i = 2; i < 20; i++) data[4 * (w * 6 + i) + 3] = 255;
                    return { data };
                },
            });
            return layer;
        },
    });
    const element = Object.assign(new EventTarget(), {
        ownerDocument: doc, contains: () => true, querySelector: () => screen,
    });
    const buf = { baseY: 0, viewportY: 0, cursorX: 12, cursorY: 3,
        getLine: () => ({ getCell: i => i === 10 && buf.cursorX === 12 ? {
            getChars: () => '中', getWidth: () => 2, isBold: () => false, isItalic: () => false,
            isDim: () => false, isInverse: () => false, isFgRGB: () => true, getFgColor: () => 0x85e6bd,
        } : null }),
    };
    const sub = { dispose() {} };
    const term = { element, cols: 24, rows: 4, buffer: { active: buf },
        onKey(fn) { keys.push(fn); return sub; }, onRender(fn) { render = fn; return sub; },
        onResize: () => sub };
    const fx = attachEffects(term, { idleSeconds: 0, typingGlow: false, enterFeedback: false });
    for (const key of keys) key({ key: '\x7f', domEvent: {} });
    buf.cursorX = 10;
    render({ start: 3, end: 3 });
    tick(0);
    assert.deepEqual(text, []);
    assert.equal(dust.length, 18);
    assert.ok(dust.every(f => f.color === '#85e6bd' && f.alpha > 0 && f.alpha < 1));
    const first = dust.splice(0);
    tick(105);
    const mid = dust.splice(0);
    tick(220);
    assert.equal(samples, 1);
    assert.equal(dust.length, first.length);
    assert.deepEqual(text, []);
    for (const [i, f] of dust.entries()) {
        assert.ok(f.x > mid[i].x && mid[i].x > first[i].x);
        assert.ok(f.size < mid[i].size && f.alpha < mid[i].alpha);
        assert.ok(Math.abs(f.y - first[i].y) < 16);
    }
    tick(480);
    assert.equal(mounted, null);
    assert.equal(tick, null);
    fx.dispose();
});

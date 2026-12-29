'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { splitPlan, borderPath, createOpening, drawOpening } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-open');

const whole = { x: 0, y: 0, w: 100, h: 29 };
const left = { x: 0, y: 0, w: 51, h: 29 };
const right = { x: 51, y: 0, w: 49, h: 29 };
const top = { x: 51, y: 0, w: 49, h: 15 };
const bottom = { x: 51, y: 14, w: 49, h: 15 };
const box = { x: 17, y: 23, w: 480, h: 252 };

test('both fronts start at the shared divider and meet halfway around the new frame', () => {
    for (const [active, start, end] of [
        [left, [497, 149], [17, 149]], [right, [17, 149], [497, 149]],
        [top, [257, 275], [257, 23]], [bottom, [257, 23], [257, 275]],
    ]) {
        const nested = active === top || active === bottom;
        const plan = splitPlan({ panes: nested ? [left, right] : [whole] },
            { panes: nested ? [left, top, bottom] : [left, right], active });
        const path = borderPath(box, plan);
        assert.deepEqual(path.point(0), start);
        assert.deepEqual(path.point(path.perimeter / 2), end);
        assert.deepEqual(path.point(-path.perimeter / 2), end);
    }
    assert.equal(splitPlan({ panes: [left, right] }, { panes: [left, top, bottom], active: left }), null);
    assert.equal(splitPlan({ panes: [whole] }, { panes: [left, top, bottom], active: bottom }), null);
});

test('a delayed prompt reveals once, only from inside the target pane', () => {
    let rendered, disposed = false, resumes = 0, text = '';
    const term = {
        element: {},
        onRender(cb) { rendered = cb; return { dispose() { disposed = true; } }; },
        buffer: { active: { baseY: 0, getLine(row) {
            assert(row > 14 && row < 28);
            return { translateToString(trim, x, end) {
                assert.deepEqual([trim, x, end], [true, 52, 99]);
                return text;
            } };
        } } },
    };
    const plan = { pane: bottom, vertical: false, near: false };
    const opening = createOpening(term, plan, box, null, () => { resumes++; });
    assert(opening.advance(0));
    assert(opening.advance(461));
    assert(opening.waiting);
    rendered({ start: 0, end: 14 });
    assert.equal(resumes, 0);
    text = '项目 ❯';
    rendered({ start: 15, end: 16 });
    assert.equal(resumes, 1);
    assert(opening.advance(620));
    assert.equal(opening.ready, 670);
    rendered({ start: 15, end: 16 });
    assert(opening.advance(1049));
    assert.equal(opening.advance(1050), false);
    opening.dispose();
    assert(disposed);
    text = '';
    const blank = createOpening(term, plan, box, null);
    assert(blank.advance(1099));
    assert.equal(blank.advance(1100), false);
    blank.dispose();
});

test('opening in any direction leaves the pane background visible', () => {
    const beam = { addColorStop() {} };
    const style = { cw: 10, ch: 18, head: 0, stroke: 2, titleGaps: [],
        background: '#101315', accent: '#b1e969', tip: '#f7fff1' };
    const ctx = {
        save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
        setLineDash() {}, strokeRect() {}, transform() {}, moveTo() {}, bezierCurveTo() {}, stroke() {}, createLinearGradient() { return beam; },
        fillRect() {
            assert([style.background, beam, style.accent, style.tip].includes(this.fillStyle),
                'unexpected split fill ' + this.fillStyle);
        },
    };
    for (const pane of [left, right, top, bottom]) {
        const plan = { pane, vertical: pane.h === whole.h, near: pane === left || pane === top };
        const state = { plan, box, path: borderPath(box, plan), ready: null };
        drawOpening(ctx, state, style, 90);
        state.ready = 150;
        drawOpening(ctx, state, style, 250);
    }
});

test('silk follows the split and only the input caret gets an underline', () => {
    const style = { cw: 10, ch: 18, head: 4, stroke: 2, titleGaps: [], glass: true };
    for (const [pane, direction] of [
        [left, 'left'], [right, 'right'],
        [top, 'top'], [bottom, 'bottom'],
    ]) {
        const plan = { pane, vertical: pane.h === whole.h, near: pane === left || pane === top };
        let cancelled = false, strands = 0, matrix, pen;
        const fade = { pause() {}, cancel() { cancelled = true; } };
        const cursor = { animate(frames, options) {
            assert.equal(options.duration, 100);
            assert.deepEqual(frames, [{ opacity: 0 }, { opacity: 1 }]);
            return fade;
        } };
        let render;
        const term = { onRender(cb) { render = cb; }, element: { querySelectorAll: () => [cursor] },
            buffer: { active: { baseY: 0, cursorX: pane.x + 11, cursorY: pane.y + 2, getLine: () => ({ translateToString: () => '❯' }) } } };
        const live = { width: 1000, height: 540, style: { maskImage: 'none' } };
        const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
            setLineDash() {}, strokeRect() {}, fillRect(...args) {
                if (args[3] === 3) pen = args;
            },
            transform(...args) { matrix = args; }, moveTo() {}, bezierCurveTo() {}, stroke() { strands++; },
            createLinearGradient() { return { addColorStop() {} }; } };
        const state = createOpening(term, plan, box, live);
        state.advance(16);
        assert.equal(state.ready, 80);
        drawOpening(ctx, state, style, 80);
        const sign = plan.near ? -1 : 1;
        assert.deepEqual(matrix.slice(0, 4), plan.vertical ? [sign, 0, 0, 1] : [0, sign, 1, 0], direction);
        const layers = strands - 1; // The first frame also links the ridge to the pen.
        assert(layers >= 10 && layers <= 50);
        assert(live.style.maskImage.includes('to right, transparent 0%, black 0%'));
        drawOpening(ctx, state, style, 200);
        const start = (pane.x + 1) * 10;
        assert.equal(pen, undefined, 'no underline during the sweep');
        term.buffer.active.cursorY++;
        render({ start: pane.y + 1, end: pane.y + 3 });
        state.advance(328);
        drawOpening(ctx, state, style, 328);
        assert.equal(pen[0], start + 100);
        assert.equal(pen[1], (pane.y + 4) * 18 + 1);
        assert.equal(fade.currentTime, 0);
        state.advance(430);
        assert.equal(fade.currentTime, 50);
        drawOpening(ctx, state, style, 460);
        assert.equal(live.style.maskImage, 'none');
        drawOpening(ctx, state, style, 400);
        assert.equal(strands, 3 * layers + 1);
        assert.equal(state.advance(460), false);
        state.dispose();
        assert(cancelled);
    }
});

test('delayed Starship prompt highlights the wide path before the short marker', () => {
    const fade = { pause() {}, cancel() {} };
    const term = {
        element: { querySelectorAll: () => [{ animate: () => fade }] },
        buffer: { active: { baseY: 0, cursorX: 54, cursorY: 16,
            getLine(row) { return {
                translateToString: () => row === 15 ? '~/KaelTerminal/项目' : '❯ ',
                getCell: col => ({ getChars: () => col === 68 ? '目' : '', getWidth: () => 2 }),
            }; },
        } },
    };
    const live = { width: 1000, height: 540, style: { maskImage: 'none' } };
    const state = createOpening(term, { pane: bottom }, box, live);
    const style = { cw: 10, ch: 18, head: 0, stroke: 1, glass: true };
    const strokes = [], curves = [], colors = [], glyphs = [];
    const pixels = new Uint8ClampedArray(180 * 18 * 4);
    pixels.set([10, 160, 20, 255], 8);
    const paint = {
        drawImage() {}, getImageData() { return { data: pixels }; },
        putImageData() {}, fillRect() {},
        createLinearGradient() { return { addColorStop(_, color) { colors.push(color); } }; },
    };
    live.ownerDocument = { createElement: () => ({ getContext: () => paint }) };
    const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
        createLinearGradient() { return { addColorStop() {} }; },
        transform() {}, moveTo() {}, bezierCurveTo(...args) { curves.push(args); }, stroke() {},
        drawImage(_, ...rect) { glyphs.push(rect); },
        fillRect(...rect) { strokes.push(rect); } };
    state.advance(620);
    drawOpening(ctx, state, style, 790);
    assert.deepEqual(strokes, []);
    assert.deepEqual(glyphs, [[520, 270, 180, 18]]);
    assert.equal(pixels[3], 0);
    assert.equal(pixels[11], 255);
    assert.equal(paint.globalCompositeOperation, 'source-in');
    assert.deepEqual(colors, ['#ffffff00', '#ffffff48', '#ffffff', '#ffffff00']);
    assert.equal(live.style.maskComposite, 'subtract, add, add');
    drawOpening(ctx, state, style, 892);
    assert.deepEqual(curves.at(-1).slice(-2), [520, 304]);
    state.advance(980);
    drawOpening(ctx, state, style, 980);
    assert.equal(strokes.at(-1)[1], 304);
    assert(Math.abs(strokes.at(-1)[0] + strokes.at(-1)[2] - 550) < 3);
    assert.equal(fade.currentTime, 0);
    state.advance(1020);
    assert.equal(fade.currentTime, 50);
    state.dispose();
    assert.equal(live.style.maskImage, 'none');
});

test('small panes use fewer strands and the ribbon stays Kael green', () => {
    const style = { cw: 10, ch: 18, head: 0, stroke: 1, titleGaps: [], background: '#101315' };
    function strands(pane) {
        const plan = { pane, vertical: true, near: false };
        const state = { plan, box, path: borderPath(box, plan), ready: 80,
            layout: { row: 1, end: 4, cursor: { x: 4, y: 1 } } };
        let count = 0;
        const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
            transform() {}, moveTo() {}, bezierCurveTo() {}, fillRect() {}, setLineDash() {},
            strokeRect() { assert(['black', '#b1e969'].includes(this.strokeStyle)); },
            stroke() { count++; assert.equal(this.strokeStyle, '#b1e969'); },
            createLinearGradient() { return { addColorStop(_, color) { assert(color.startsWith('#b1e969')); } }; },
        };
        drawOpening(ctx, state, style, 170);
        return count;
    }
    assert(strands({ x: 0, y: 0, w: 14, h: 6 }) < strands(left));
});

test('a short path still gets a separate return even when the marker is longer', () => {
    const term = { element: {}, buffer: { active: {
        baseY: 0, cursorX: 3, cursorY: 2,
        getLine: row => ({ translateToString: () => row === 1 ? '~' : '❯ ',
            getCell: x => ({ getChars: () => x === 1 ? '~' : '', getWidth: () => 1 }) }),
    } } };
    const opening = createOpening(term, { pane: left, vertical: true }, box, null);
    opening.advance(16);
    assert.deepEqual(opening.layout, { row: 1, end: 2, cursor: { x: 3, y: 2 } });
    opening.dispose();
});

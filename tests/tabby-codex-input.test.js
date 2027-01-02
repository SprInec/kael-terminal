'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { withCodexInput } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/codex-input');

function render(rows, selected = false, dirty = rows.map((_, y) => y), metrics, frames, frameAt) {
    const fills = [], lines = [];
    const ctx = {
        createLinearGradient() {
            const stops = [0, 0.12, 0.88, 1];
            return { addColorStop(position, color) {
                assert.equal(position, stops.shift());
                if (position === 0 || position === 1) assert.equal(color, 'rgba(194, 205, 201, 0)');
                else assert.match(color, /^rgba\(194, 205, 201, 0\.1[47]\)$/);
            } };
        },
        measureText: metrics,
        save() {}, restore() {}, fillRect(...args) {
            lines.push(typeof this.fillStyle === 'string' ? [this.fillStyle, ...args] : args);
        } };
    const fill = (x, y) => fills.push(y);
    const layer = { _ctx: ctx, _fillCells: fill, _deviceCharTop: 3, _deviceCharHeight: 18,
        _getFont: bold => bold ? 'bold' : 'regular' };
    const dims = { device: { cell: { width: 10, height: 24 } }, css: { cell: { height: 24 } } };
    const buffer = {
        viewportY: 10,
        getNullCell: () => ({}),
        getLine: index => ({ getCell(x, cell) {
            const [color, glyph = ' ', column = 3, fg = 0xcacaca, bold = glyph === '›', end = column + 1] = rows[index - 10];
            return Object.assign(cell, {
                isInverse: () => false, isBgRGB: () => x >= column && x < end, getBgColor: () => color,
                getChars: () => glyph, isBold: () => bold,
                isFgRGB: () => true, getFgColor: () => fg,
            });
        } }),
    };
    const term = { rows: rows.length, buffer: { active: buffer }, hasSelection: () => selected };
    withCodexInput(term, layer, dims, () => {
        for (const y of dirty) {
            ctx.fillStyle = '#' + rows[y][0].toString(16);
            layer._fillCells(rows[y][2] ?? 3, y, 60, 1);
        }
    }, undefined, frames, frameAt);
    assert.equal(layer._fillCells, fill);
    return { fills, lines };
}

const input = 0x1e1e1e, history = 0x282828;
const tint = 'rgba(0, 0, 0, 0.20)';
const approvalTint = 'rgba(0, 0, 0, 0.15)';
test('history gets a continuous tinted background and only the composer gets an underline', () => {
    const rows = [[history], [history, '›'], [history], [input], [input, '›'], [input], [input]];
    assert.deepEqual(render(rows), { fills: [], lines: [
        [tint, 30, 0, 600, 24], [tint, 30, 24, 600, 24], [tint, 30, 48, 600, 24],
        [35, 154, 590, 1],
    ] });
    assert.deepEqual(render(rows, false, [2]).lines, [[tint, 30, 48, 600, 24]]);
    assert.deepEqual(render(rows, false, [6]), { fills: [], lines: [[35, 154, 590, 1]] });
    assert.deepEqual(render(rows, true), { fills: [0,1,2,3,4,5,6], lines: [] });
});

test('image preview rows above the composer stay transparent on partial repaints', () => {
    for (const bg of [input, 0x323232, 0x212121]) {
        const rows = [[bg], [bg], [bg], [bg], [bg], [bg, '›'], [bg]];
        assert.deepEqual(render(rows), { fills: [], lines: [[35, 154, 590, 1]] });
        assert.deepEqual(render(rows, false, [2]), { fills: [], lines: [] });
        assert.deepEqual(render(rows, true, [2]).fills, [2]);
        for (const divider of [[bg, '│'], [history], [bg, ' ', 70]]) {
            rows[3] = divider;
            assert.deepEqual(render(rows, false, [2]).fills, [2]);
        }
    }
});

test('subdued history chevrons use the same 20% black tint on every row', () => {
    for (const bg of [history, 0x3c3c3c]) {
        const rows = [[bg], [bg, '›', 3, 0x858585, false], [bg], [bg], [bg], [bg]];
        const lines = rows.map((_, y) => [tint, 30, y * 24, 600, 24]);
        assert.deepEqual(render(rows.slice(1, 2)), { fills: [], lines: lines.slice(0, 1) });
        assert.deepEqual(render(rows), { fills: [], lines });
        assert.deepEqual(render(rows, false, [4]), { fills: [], lines: [lines[4]] });
        assert.deepEqual(render(rows, true).fills, [0, 1, 2, 3, 4, 5]);
    }
});

test('clipped history needs a matching composer in the same pane', () => {
    const rows = [[history], [history, ' ', 70], [input], [input, '›'], [input]];
    assert.deepEqual(render(rows, false, [0,1]), { fills: [1], lines: [[tint, 30, 0, 600, 24]] });
});

test('zoomed history keeps the padding tint when the chevron scrolls above a table', () => {
    for (const [bg, composer] of [[history, input], [0x3c3c3c, 0x323232]]) {
        const rows = [[0x171717], [bg, ' ', 3, 0x858585], [bg, ' ', 3, 0x858585],
            [bg], [0x171717], [composer], [composer, '›'], [composer]];
        const lines = [1, 2, 3].map(y => [tint, 30, y * 24, 600, 24]);
        assert.deepEqual(render(rows, false, [1, 2, 3]), { fills: [], lines });
        assert.deepEqual(render(rows, false, [2]), { fills: [], lines: [lines[1]] });
        rows[4] = [0x171717, '─'];
        assert.deepEqual(render(rows, false, [2]).fills, [2]);
    }
});

test('Max and Ultra keep the composer transparent across full and partial repaints', () => {
    for (const bg of [input, 0x323232]) {
        for (const [mark, ink] of [
            ['›', 0xf7b555], ['»', 0xbc8cf7], // Ada with terminal color replies
            ['›', 0xffb242], ['»', 0xba82ff], // fallback palette
        ]) {
            const rows = [[bg], [bg, mark, 3, ink, true], [bg], [bg]];
            assert.deepEqual(render(rows), { fills: [], lines: [[35, 82, 590, 1]] });
            assert.deepEqual(render(rows, false, [3]), { fills: [], lines: [[35, 82, 590, 1]] });
            rows[1][4] = false;
            assert.deepEqual(render(rows).fills, [0, 1, 2, 3]);
        }
    }
    for (const [mark, ink] of [['»', 0xf7b555], ['›', 0xbc8cf7]]) {
        assert.deepEqual(render([[input], [input, mark, 3, ink, true], [input]]).fills, [0, 1, 2]);
    }
});

test('ordinary dark fills and other prompt colors pass through', () => {
    assert.deepEqual(render([[input], [history], [input, '›', 3, 0xffffff], [0x333333]]),
        { fills: [0,1,2,3], lines: [] });
});

test('the underline follows the optical midpoint of the chevron and text on partial repaints', () => {
    const rows = [[input], [input, '›'], [input]];
    function metrics(text) {
        assert.equal(this.textBaseline, 'ideographic');
        assert.equal(this.font, text === '›' ? 'bold' : 'regular');
        return { actualBoundingBoxAscent: text === '›' ? 8 : 10, actualBoundingBoxDescent: -4 };
    }
    assert.deepEqual(render(rows, false, [0], metrics).lines, []);
    const lower = render(rows, false, [2], metrics).lines[0];
    // Glyph centers are 15 and 14 pixels below the start of the input row.
    assert.equal(lower[1], 48 + 14 - 2);
});

test('reopening Codex with the other Ada palette preserves history and composer underline', () => {
    const session = (bg, past) => [[past], [past, '›'], [past], [bg], [bg, '›'], [bg]];
    const original = render(session(input, history));
    const reopened = session(0x323232, 0x3c3c3c);
    assert.deepEqual(render(reopened), original);
    assert.deepEqual(render(reopened, false, [3, 5]).lines, original.lines.slice(-1));
    assert.deepEqual(render([[0x3c3c3c], ...reopened.slice(3)]).fills, []);
    assert.deepEqual(render([[history], ...reopened.slice(3)]).fills, [0]);
    assert.deepEqual(render([[0x323232], [0x3c3c3c]]).fills, [0, 1]);
});

// Captured Ada menus have gray padding, a blue selection with navy text,
// and default-foreground labels. The adjacent pane deliberately reuses both colors.
const blue = 0x63a8f8, panel = 0x323232;
function popup(rows, dirty = rows.map((_, i) => i)) {
    const native = [], paint = [], ink = [];
    const ctx = {
        save() {}, restore() {},
        fillRect(...args) { paint.push([this.fillStyle, ...args]); },
    };
    const fill = (x, y) => native.push([x, y]);
    const chars = (cell, x, y) => ink.push([x, y, cell.fg, cell.bg]);
    const layer = { _ctx: ctx, _fillCells: fill, _drawChars: chars };
    const dims = { device: { cell: { width: 9, height: 20 } } };
    const buffer = {
        viewportY: 0, getNullCell: () => ({}),
        getLine(y) {
            const [bg, text] = rows[y];
            return {
                translateToString: (_, start, end) => text.padEnd(42).slice(start, end),
                getCell(x, cell) {
                    const color = x === 42 ? null : bg;
                    return Object.assign(cell, {
                        fg: color === blue ? (x === 2 && text[x] !== '›' ? 0 : 0x0b00002e) : 0x03cacaca,
                        bg: color === blue ? 0x0b63a8f8 : 0x03000000 | color,
                        isInverse: () => false, isBgRGB: () => !!color, getBgColor: () => color,
                        isFgRGB() { return (this.fg & 0x03000000) === 0x03000000; }, getFgColor() { return this.fg & 0xffffff; },
                        getChars: () => text[x] ?? ' ', isBold: () => x === 0,
                    });
                },
            };
        },
    };
    const term = { cols: 85, rows: rows.length, buffer: { active: buffer } };
    withCodexInput(term, layer, dims, () => {
        for (const y of dirty) {
            ctx.fillStyle = '#' + rows[y][0].toString(16);
            for (const x of [0, 43]) layer._fillCells(x, y, 42, 1);
        }
        for (const y of dirty) {
            for (const x of [0, 2, 43]) {
                const cell = buffer.getLine(y).getCell(x, {});
                const original = [cell.fg, cell.bg];
                layer._drawChars(cell, x, y);
                assert.deepEqual([cell.fg, cell.bg], original);
            }
        }
    });
    assert.equal(layer._fillCells, fill);
    assert.equal(layer._drawChars, chars);
    return { native, paint, ink };
}

test('options remain transparent across partial draws and selection ink is local to Codex', () => {
    const rows = [[panel, ''], [blue, '› 1. GPT'], [panel, '  2. Other'], [panel, '']];
    const { native, paint, ink } = popup(rows);
    assert.deepEqual(native, [[43,0], [43,1], [43,2], [43,3]]);
    assert.deepEqual(paint, [['rgba(99, 168, 248, 0.32)', 0, 20, 378, 20]]);
    // The atlas must see the actual dark composite, not opaque #63a8f8.
    // Otherwise xterm's minimum contrast correction turns white into #3f3f3f.
    assert.deepEqual(ink.slice(3, 6), [
        [0, 1, 0x0bffffff, 0x032f455f],
        [2, 1, 0x03e6f2ff, 0x032f455f],
        [43, 1, 0x0b00002e, 0x0b63a8f8],
    ]);
    assert.deepEqual(popup(rows, [3]).native, [[43,3]]);
    assert.deepEqual(popup([[blue, '  › /model']]).paint,
        [['rgba(99, 168, 248, 0.32)', 0, 0, 378, 20]]);
});

test('status and resume surfaces expose the wallpaper and underline the active tab', () => {
    const rows = [[0x4c4c4c, ' Overview '], [0x232323, ''], [panel, ' c copy all · esc close']];
    const { native, paint } = popup(rows);
    assert.deepEqual(native, [[43,0], [43,1], [43,2]]);
    assert.deepEqual(paint, [['rgba(145, 199, 255, 0.72)', 0, 19, 378, 1]]);
});

test('the back-to-bottom hint loses its fill without modifying an adjacent pane', () => {
    assert.deepEqual(popup([[input, ' ↓ Back to bottom · esc ']]).native, [[43,0]]);
});

test('in-session approvals tint the entire panel underneath the selected option', () => {
    const rows = [[panel, '  Would you like to grant these permissions?'],
        [panel, ''], [blue, '› 1. Yes, just this once'], [panel, '  2. No']];
    const { paint, native, ink } = popup(rows);
    assert.deepEqual(native, [[43,0], [43,1], [43,2], [43,3]]);
    assert.deepEqual(paint, [
        [approvalTint, 0, 0, 378, 20], [approvalTint, 0, 20, 378, 20],
        [approvalTint, 0, 40, 378, 20], ['rgba(99, 168, 248, 0.32)', 0, 40, 378, 20],
        [approvalTint, 0, 60, 378, 20],
    ]);
    assert.deepEqual(ink[6], [0, 2, 0x0bffffff, 0x032d435d]);
});

test('custom justifications and partial redraws find approval options below the selection', () => {
    const rows = [[input, '  可以执行这条命令吗？'], [blue, '› 1. Yes'],
        [input, "  2. Yes, and don't ask again for files"]];
    assert.deepEqual(popup(rows, [0]).paint, [[approvalTint, 0, 0, 378, 20]]);
    assert.equal(popup(rows, [1]).paint[0][0], approvalTint);
});

test('a floating pane can hide the approval heading and selection on a one-row redraw', () => {
    for (const bg of [input, panel]) {
        const rows = [[bg, '     completion` (p)'],
            [bg, '  3. No, and tell Codex what to do differently (esc)'], [bg, '']];
        for (const y of [2, 0, 1]) {
            const { native, paint } = popup(rows, [y]);
            assert.deepEqual(native, [[43, y]]);
            assert.deepEqual(paint, [[approvalTint, 0, y * 20, 378, 20]]);
        }
        // A generic answer without a Codex identifier is not enough.
        rows[1][1] = '  2. Yes, proceed';
        assert.deepEqual(popup(rows, [2]).native, [[0, 2], [43, 2]]);
    }
});

test('permission settings remain transparent outside an in-session request', () => {
    const rows = [[panel, ' Update Model Permissions'], [blue, '› 1. Ask for approval'],
        [panel, '  2. Read Only']];
    assert.deepEqual(popup(rows).paint, [['rgba(99, 168, 248, 0.32)', 0, 20, 378, 20]]);
});

test('scrolling past the chevron keeps history below the Codex tabs tinted in this pane only', () => {
    for (const bg of [history, 0x3c3c3c]) {
        const rows = [[blue, ' 优化输入框… ×                 +  ›'], [bg, '  表格内容'], [bg, ''], [bg, '  方案三']];
        const expected = [1, 2, 3].map(y => [tint, 0, y * 20, 378, 20]);
        assert.deepEqual(popup(rows, [1, 2, 3]).paint, expected);
        assert.deepEqual(popup(rows, [3]).paint, expected.slice(-1));
        assert.deepEqual(popup(rows, [3]).native, [[43, 3]]);
        assert.deepEqual(popup([[blue, 'unrelated'], ...rows.slice(1)], [1]).paint, []);
    }
});

test('quoted replies stay tinted while an approval replaces the composer', () => {
    for (const bg of [history, 0x3c3c3c]) {
        const rows = [[bg, ''], [bg, '↪ Re: 现在可以重启吗？'], [bg, ''], [bg, '  可以'], [bg, ''],
            [0, ''], [panel, '  Would you like to run the following command?'], [blue, '› 1. Yes']];
        const dirty = [0, 1, 2, 3, 4];
        const expected = dirty.map(y => [tint, 0, y * 20, 378, 20]);
        assert.deepEqual(popup(rows, dirty).paint, expected);
        for (const y of dirty) {
            const { paint, native } = popup(rows, [y]);
            assert.deepEqual(paint, [expected[y]]);
            assert.deepEqual(native, [[43, y]]);
        }
        for (const text of ['  Re: ordinary text', '↪ unrelated']) {
            rows[1] = [bg, text];
            assert.deepEqual(popup(rows, dirty).paint, []);
        }
    }
});

test('clipped history above the return hint retains its 20% fill', () => {
    const rows = [[history, '  quoted'], [history, ''], [input, 'New activity · ↓ Back to bottom · esc']];
    assert.deepEqual(popup(rows, [0]).paint, [[tint, 0, 0, 378, 20]]);
});

test('prompt glow follows the underline pulse and respects pane changes and reduced motion', t => {
    let seed = 37;
    t.mock.method(Math, 'random', () => (seed = seed * 16807 % 2147483647) / 2147483647);
    const { attachCodexRipples } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/codex-input');
    const media = new EventTarget();
    let now = 0, tick, input;
    let mark = '›', ink = 0xcacaca;
    const win = Object.assign(new EventTarget(), { performance: { now: () => now }, matchMedia: () => media,
        requestAnimationFrame(fn) { tick = fn; return 1; }, cancelAnimationFrame() { tick = null; } });
    const doc = Object.assign(new EventTarget(), { defaultView: win });
    const buf = { cursorX: 20, cursorY: 3, viewportY: 0, baseY: 0, getNullCell: () => ({}),
        getLine: y => ({ getCell(x, cell) {
            return Object.assign(cell, { isBgRGB: () => x >= 4 && x < 44 && y >= 1 && y <= 4,
                getBgColor: () => 0x323232, isInverse: () => false, isBold: () => true,
                getChars: () => x === 4 && y === 2 ? mark : ' ', isFgRGB: () => true, getFgColor: () => ink });
        } }) };
    const sub = { dispose() {} };
    const refreshed = [];
    const term = { rows: 12, cols: 90, element: { ownerDocument: doc },
        buffer: { active: buf, onBufferChange: () => sub }, onData(fn) { input = fn; return sub; },
        onResize: () => sub, refresh(a, b) { assert.equal(a, b); refreshed.push(a); } };
    const waves = attachCodexRipples(term);
    const points = [], glow = [];
    const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, stroke() {
            if (this.strokeStyle?.glow && this.globalAlpha > 0) glow.push(this.globalAlpha);
        },
        createLinearGradient() { return { glow: true, addColorStop() {} }; }, moveTo() {}, lineTo(x, y) { points.push([x, y]); } };
    const paint = (x, row = 4) => waves.draw(ctx, {}, x, row, 40, 45, 390, row === 1 ? 38 : 106, 10, 24, 1);
    input('\x1b[D');
    assert.equal(tick, undefined);
    let firstWave;
    for (const key of ['中', 'a', '\x7f', '\r']) {
        if (key === 'a') ink = 0xf7b555;
        if (key === '\x7f') { mark = '»'; ink = 0xbc8cf7; }
        input(key);
        now += 20;
        tick(now);
        assert.deepEqual(refreshed.splice(0), [2, 4]);
        assert.equal(paint(4, 1), false);
        assert.deepEqual(points, []);
        glow.length = 0;
        now += 70;
        tick(now);
        assert.equal(paint(45, 1), false);
        assert.equal(paint(4, 2), false);
        assert.equal(paint(4, 1), false);
        assert.deepEqual(points, []);
        assert.equal(glow.length, 0);
        assert.equal(paint(45), false);
        assert.equal(paint(4), true);
        assert.ok(glow.length > 0, 'the underline still glows');
        assert.equal(waves.promptGlow(4, 2), Math.max(...glow));
        assert.equal(waves.promptGlow(45, 2), 0);
        assert.equal(waves.promptGlow(4, 1), 0);
        assert.ok(points.some(([, y]) => Math.abs(y - 106.5) > 0.3));
        assert.ok(points.every(([x, y]) => x >= 45 && x <= 435 && Math.abs(y - 106.5) <= 4.624));
        if (key === 'a') assert.notDeepEqual(points, firstWave, 'different keys vary the waveform');
        if (key === '中') {
            firstWave = points.splice(0);
            paint(4);
            assert.deepEqual(points, firstWave, 'redrawing the same frame does not resample noise');
            const right = points.filter(([x]) => x > 205).map(([, y]) => y);
            assert.ok(Math.max(...right) - Math.min(...right) > 3.4, 'a single edit still has visible peak-to-trough motion');
            const lobes = right.filter(y => Math.abs(y - 106.5) > 0.8).map(y => Math.sign(y - 106.5));
            assert.ok(lobes.filter((sign, i) => i && sign !== lobes[i - 1]).length >= 3);
        }
        points.length = 0;
        refreshed.length = 0;
        now += 300;
        assert.ok(waves.promptGlow(4, 2) < Math.max(...glow));
        now += 400;
        tick(now);
        assert.deepEqual(refreshed.splice(0), [2, 4]);
        assert.equal(paint(4, 1), false);
        assert.equal(paint(4), false);
        assert.equal(waves.promptGlow(4, 2), 0);
    }
    // Hold the random shape and emission times fixed, varying only the
    // number of edits in each 120 ms period, including auto-repeat.
    function amplitude(key, interval) {
        seed = 37;
        for (let elapsed = 0; elapsed <= 480; elapsed += interval) {
            input(key);
            if (elapsed < 480) now += interval;
        }
        now += 90;
        tick(now);
        assert.equal(paint(4, 1), false);
        assert.deepEqual(points, []);
        assert.equal(paint(4), true);
        const y = points.splice(0).map(point => point[1]);
        now += 800;
        tick(now);
        return Math.max(...y) - Math.min(...y);
    }
    for (const key of ['a', '\x7f', '\x1b[3~']) {
        const slow = amplitude(key, 120);
        const medium = amplitude(key, 60);
        const fast = amplitude(key, 30);
        assert.ok(slow < medium && medium < fast, 'faster edits increase the lower wave');
        assert.ok(fast <= 9.248);
    }
    input('a');
    buf.cursorX = 50;
    tick(++now);
    assert.equal(paint(4), false);
    buf.cursorX = 20;
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    input('b');
    assert.equal(paint(4), false);
    waves.dispose();
});

test('unfocused Codex side thread keeps transparent padding and only the underline on partial repaints', () => {
    const bg = 0x212121;
    const rows = [[bg], [bg, '›', 3, 0x858585, false], [bg], [bg]];
    const expected = [[35, 82, 590, 1]];
    assert.deepEqual(render(rows), { fills: [], lines: expected });
    assert.deepEqual(render(rows, false, [0]).lines, []);
    assert.deepEqual(render(rows, false, [3]).lines, expected);
    assert.deepEqual(render([[bg], [bg], [bg]]).fills, [0, 1, 2]);
    assert.deepEqual(render([[bg, '›'], [bg]]).fills, [0, 1]);
    assert.deepEqual(render([[bg], [bg, '›', 70], [bg]]).fills, [0, 1, 2]);
});

test('a clipped history row below an unfocused grey tab stays translucent', () => {
    const rows = [[0x4a4a4a, ' 优化输入框… ×              +  ›'], [0x3c3c3c, '']];
    assert.deepEqual(popup(rows, [1]).paint, [[tint, 0, 20, 378, 20]]);
    assert.deepEqual(popup(rows, [1]).native, [[43, 1]]);
});

test('tmux context menu splits history and composer without exposing solid fragments', () => {
    for (const [composer, past] of [[input, history], [0x323232, 0x3c3c3c]]) {
        const menu = 0x18212a;
        const colors = [past, past, past, null, composer, composer, composer];
        const runs = [], native = [];
        const ctx = { save() {}, restore() {}, createLinearGradient: () => ({ addColorStop() {} }),
            fillRect(...rect) { runs.push([typeof this.fillStyle === 'string' ? this.fillStyle : 'rule', ...rect]); } };
        const layer = { _ctx: ctx, _fillCells(x, y) { native.push([x, y]); } };
        const buffer = { viewportY: 0, getNullCell: () => ({}), getLine: y => ({
            translateToString: (_, start) => y === 3 && start === 42 ? ' · esc' : '',
            getCell(x, cell) {
                const bg = x >= 16 && x < 42 ? menu : x === 62 ? null :
                    y === 3 && x >= 42 && x < 48 ? composer : colors[y];
                const glyph = x === 0 && (y === 1 || y === 5) ? '›' :
                    x === 42 && y === 1 ? '文' : ' ';
                return Object.assign(cell, { isInverse: () => false, isBgRGB: () => !!bg,
                    getBgColor: () => bg, getChars: () => glyph, isBold: () => y === 5,
                    isFgRGB: () => true, getFgColor: () => 0xcacaca });
            },
        }) };
        const term = { cols: 80, rows: colors.length, buffer: { active: buffer } };
        const dims = { device: { cell: { width: 8, height: 24 } } };
        // Repaint only the exposed right fragments, without painting the prompt first.
        withCodexInput(term, layer, dims, () => {
            for (const y of [0, 1, 2, 3, 4, 5, 6]) {
                ctx.fillStyle = '#' + (colors[y] ?? composer).toString(16);
                layer._fillCells(42, y, y === 3 ? 6 : 20, 1);
            }
            ctx.fillStyle = '#' + composer.toString(16);
            layer._fillCells(63, 5, 17, 1);
        });
        assert.deepEqual(native, [[63, 5]]);
        assert.deepEqual(runs, [[tint, 336, 0, 160, 24], [tint, 336, 24, 160, 24],
            [tint, 336, 48, 160, 24], ['rule', 340, 154, 152, 1]]);
    }
});

test('a menu from another pane can hide the entire Codex prompt and its left border', () => {
    for (const color of [input, 0x323232, 0x212121]) {
        const right = 70, menuEnd = 29;
        let last = 3, gap = false;
        const buffer = { viewportY: 0, getNullCell: () => ({}), getLine: y => ({
            translateToString: () => '',
            getCell(x, cell) {
                const menu = y <= last && x >= 4 && x < menuEnd;
                const blank = gap && x === menuEnd && y === 2;
                const bg = menu ? 0x18212a : !blank && y >= 1 && y <= 3 && x >= 12 && x < right ? color : null;
                const glyph = menu ? '│' : x === 12 && y === 2 ? '›' : x === 32 && y === 2 ? '文' : ' ';
                return Object.assign(cell, { isInverse: () => false, isBgRGB: () => !!bg,
                    isBgDefault: () => !bg, getBgColor: () => bg, getChars: () => glyph,
                    isBold: () => glyph === '›', isFgRGB: () => true, getFgColor: () => 0xcacaca });
            },
        }) };
        const term = { cols: 90, rows: 6, buffer: { active: buffer } };
        const edge = { edges: [null, null, { mask: 13 }], codexLeft: true };
        const dims = { device: { cell: { width: 8, height: 25 } } };
        function paint(y, x = menuEnd) {
            const result = [];
            const ctx = { fillStyle: '#' + color.toString(16), save() {}, restore() {},
                createLinearGradient: () => ({ addColorStop() {} }),
                fillRect(...args) { result.push(args); } };
            const layer = { _ctx: ctx, _fillCells() { result.push('native'); } };
            const frames = new Map([[y, new Map([[right, edge]])]]);
            withCodexInput(term, layer, dims, () => layer._fillCells(x, y, right - x, 1), undefined, frames);
            return result;
        }
        assert.deepEqual(paint(2), []);
        assert.deepEqual(paint(1), []);
        assert.deepEqual(paint(3), [[236, 84, 320, 1]]);
        gap = true;
        assert.deepEqual(paint(2, menuEnd + 1), []);
        assert.deepEqual(paint(3), [[236, 84, 320, 1]]);
        gap = false;
        edge.codexLeft = false;
        assert.deepEqual(paint(2), ['native']);
        edge.codexLeft = true;
        last = 2;
        assert.deepEqual(paint(3, 12), [[100, 84, 456, 1]]);
        last = -1;
        assert.deepEqual(paint(2, 12), []);
    }
});

test('a pane menu over clipped history keeps both sides tinted on independent repaints', () => {
    for (const [past, composer] of [[history, input], [0x3c3c3c, 0x323232]]) {
        const colors = [past, past, past, past, null, composer, composer, composer];
        let gap = -1;
        let gapGlyph = ' ';
        const buffer = { viewportY: 0, getNullCell: () => ({}), getLine: y => ({
            translateToString: () => '',
            getCell(x, cell) {
                const cut = y === 2 && x === gap;
                const bg = cut ? null : y >= 1 && x >= 18 && x < 36 ? 0x18212a : x < 80 ? colors[y] : null;
                return Object.assign(cell, {
                    isBgDefault: () => bg === null,
                    isInverse: () => false, isBgRGB: () => !!bg, getBgColor: () => bg,
                    getChars: () => cut ? gapGlyph : x === 0 && y === 6 ? '›' : ' ',
                    isBold: () => false, isFgRGB: () => true, getFgColor: () => 0x858585,
                });
            },
        }) };
        const term = { cols: 80, rows: colors.length, buffer: { active: buffer } };
        function paint(x, y, count, frameAt) {
            const fills = [];
            const ctx = { fillStyle: '#' + past.toString(16), save() {}, restore() {},
                fillRect(...args) { fills.push([this.fillStyle, ...args]); } };
            const layer = { _ctx: ctx, _fillCells() { fills.push('native'); } };
            withCodexInput(term, layer, { device: { cell: { width: 8, height: 25 } } },
                () => layer._fillCells(x, y, count, 1), undefined, undefined, frameAt);
            return fills;
        }
        for (const y of [1, 2, 3]) {
            assert.deepEqual(paint(0, y, 18), [[tint, 0, y * 25, 144, 25]]);
            assert.deepEqual(paint(36, y, 44), [[tint, 288, y * 25, 352, 25]]);
        }
        assert.deepEqual(paint(0, 0, 80), [[tint, 0, 0, 640, 25]]);
        // A menu slicing a two-cell glyph leaves a single cleared cell.
        for (const column of [36, 17]) {
            gap = column;
            const leftWidth = gap === 17 ? 17 : 18;
            const rightStart = gap === 36 ? 37 : 36;
            assert.deepEqual(paint(0, 2, leftWidth), [[tint, 0, 50, leftWidth * 8, 25]]);
            assert.deepEqual(paint(rightStart, 2, 80 - rightStart),
                [[tint, rightStart * 8, 50, (80 - rightStart) * 8, 25]]);
        }
        const border = x => x === gap ? { edges: [null, null, { mask: 12 }] } : undefined;
        assert.deepEqual(paint(0, 2, 17, border), ['native']);
        gapGlyph = '│';
        assert.deepEqual(paint(0, 2, 17), ['native']);
        gap = -1;
        colors[6] = null;
        assert.deepEqual(paint(0, 2, 18), ['native']);
    }
});

test('only the composer chevron shrinks and shifts right without changing stroke weight', () => {
    for (const scale of [1, 1.25, 2]) {
        let mark = '›', ink = 0xcacaca;
        const calls = [];
        const ctx = {
            save() {}, restore() {}, beginPath() {}, clip() {},
            rect(...r) { calls.push(r); },
            moveTo(...point) { calls.push(point); }, lineTo(...point) { calls.push(point); },
            globalAlpha: 1, stroke() { calls.push([this.lineWidth, this.strokeStyle, this.globalAlpha]); },
            measureText(c) {
                assert.equal(c, '>');
                return { actualBoundingBoxLeft: -scale, actualBoundingBoxRight: (c === '>' ? 9 : 5) * scale,
                    actualBoundingBoxAscent: (c === '>' ? 12 : 10) * scale, actualBoundingBoxDescent: -4 * scale };
            },
        };
        const layer = { _ctx: ctx, _getFont: bold => bold ? 'bold' : 'regular', _deviceCharTop: 3 * scale,
            _deviceCharHeight: 18 * scale, _fillCells() {}, _drawChars(_, x) { calls.push(x); } };
        const buf = { viewportY: 0, getNullCell: () => ({}), getLine: y => ({
            getCell(x, cell) {
                return Object.assign(cell, { isInverse: () => false, isBgRGB: () => true,
                    getBgColor: () => x < 3 ? history : input, getChars: () => y === 1 ? mark : ' ',
                    isFgRGB: () => true, getFgColor: () => ink, isBold: () => true });
            },
        }) };
        const dims = { device: { cell: { width: 10 * scale, height: 24 * scale } } };
        withCodexInput({ rows: 3, buffer: { active: buf } }, layer, dims, () => {
            for (const x of [0, 3, 5]) layer._drawChars(buf.getLine(1).getCell(x, {}), x, 1);
        });
        const stroke = Math.max(1.5, 1.44 * scale);
        const left = 30 * scale + 2.4 * scale;
        const top = 24 * scale + Math.round(9 * scale) + 0.4 * scale;
        assert.deepEqual(calls, [0, [30 * scale, 24 * scale, 10 * scale, 24 * scale],
            [left + stroke / 2, top + stroke / 2], [left + 7.2 * scale - stroke / 2, top + 3.6 * scale],
            [left + stroke / 2, top + 7.2 * scale - stroke / 2], [stroke, 'rgba(194, 205, 201, 0.3)', 1], 5]);
        calls.length = 0;
        ink = 0xf7b555;
        withCodexInput({ rows: 3, buffer: { active: buf } }, layer, dims, () => {
            layer._drawChars(buf.getLine(1).getCell(3, {}), 3, 1);
        }, { promptGlow: (x, y) => x === 3 && y === 1 ? 0.7 : 0 });
        assert.deepEqual(calls.slice(-2), [[stroke, 'rgba(194, 205, 201, 0.3)', 1],
            [stroke, 'rgba(174, 219, 204, 0.5)', 0.7]]);
        calls.length = 0;
        mark = '»';
        ink = 0xbc8cf7;
        withCodexInput({ rows: 3, buffer: { active: buf } }, layer, dims, () => {
            layer._drawChars(buf.getLine(1).getCell(3, {}), 3, 1);
        });
        assert.equal(calls.length, 8); // clip, two three-point chevrons, one stroke
        assert.ok(calls[2][0] < calls[4][0]);
        assert.ok(calls[5][0] < 40 * scale);
    }
});

test('a lower-left shell leaves the scrollback hint visible to the right of its border', () => {
    const hint = '↓ Back to bottom · esc';
    const title = { edges: [null, { mask: 3 }, null] };
    const side = { edges: [null, null, { mask: 12 }], floating: true };
    const frames = new Map([[29, new Map([[1, { ...title, floating: true }]])],
        [35, new Map([[1, side], [52, side]])]]);
    const lookup = (x, y) => frames.get(y)?.get(x);
    for (const bg of [history, 0x3c3c3c]) {
        const rows = Array.from({ length: 43 }, (_, y) => ' '.repeat(237).split(''));
        rows[29][1] = '╭';
        rows[29][52] = '╮';
        rows[35][1] = rows[35][52] = '│';
        rows[35].splice(107, hint.length, ...hint);
        const buffer = { viewportY: 0, getNullCell: () => ({}), getLine: y => ({
            translateToString: (_, start, end) => rows[y].slice(start, end).join('').trimEnd(),
            getCell(x, cell) {
                return Object.assign(cell, {
                    isInverse: () => false, isBgRGB: () => y >= 1 && y <= 27 && x >= 1 && x <= 235,
                    getBgColor: () => bg, getChars: () => rows[y][x],
                    isFgRGB: () => true, getFgColor: () => 0x858585,
                });
            },
        }) };
        const term = { cols: 237, rows: rows.length, buffer: { active: buffer } };
        function paint(frameAt) {
            const fills = [];
            const ctx = { fillStyle: '#' + bg.toString(16), save() {}, restore() {},
                fillRect(...args) { fills.push([this.fillStyle, ...args]); } };
            const layer = { _ctx: ctx, _fillCells() { fills.push('native'); } };
            withCodexInput(term, layer, { device: { cell: { width: 8, height: 25 } } },
                () => layer._fillCells(1, 9, 235, 1), undefined, new Map(), frameAt);
            return fills;
        }
        const expected = [[tint, 8, 225, 1880, 25]];
        assert.deepEqual(paint(lookup), expected);
        assert.deepEqual(paint(undefined), expected);
        rows[35][52] = ' ';
        assert.deepEqual(paint(lookup), expected); // Only OSC metadata marks the edge.
        rows[35][52] = '│';
        frames.set(32, new Map([[235, title]]));
        assert.deepEqual(paint(lookup), ['native']);
        frames.delete(32);
        rows[35].fill(' ', 107, 107 + hint.length);
        rows[35].splice(5, hint.length, ...hint);
        assert.deepEqual(paint(lookup), ['native']);
        assert.deepEqual(paint(undefined), ['native']);
    }
});

test('a later message identifies clipped history above a floating Codex pane', () => {
    for (const bg of [history, 0x3c3c3c]) {
        const padding = [bg, ' ', 3, 0x858585, false, 63];
        const message = [bg, '›', 3, 0x858585, false, 63];
        const rows = [[0], ...Array(13).fill(padding), [0], [0, '•'], [0],
            padding, message, padding, [0], [0, '╭'], [input, '›']];
        const title = { edges: [null, { mask: 3 }, null] };
        const borders = new Map([[0, title], [21, { ...title, floating: true }]]);
        const paint = dirty => render(rows, false, dirty, undefined, new Map(),
            (x, y) => x === 3 ? borders.get(y) : undefined);
        const dirty = [...Array.from({ length: 13 }, (_, i) => i + 1), 17, 18, 19];
        assert.deepEqual(paint(dirty), { fills: [], lines: dirty.map(y => [tint, 30, y * 24, 600, 24]) });
        assert.deepEqual(paint([7]).lines, [[tint, 30, 168, 600, 24]]);
        borders.set(16, title);
        assert.deepEqual(paint([7]).fills, [7]);
        borders.delete(16);
        rows[18] = [...message.slice(0, 5), 40];
        assert.deepEqual(paint([7]).fills, [7]);
        rows[18] = [bg === history ? 0x3c3c3c : history, ...message.slice(1)];
        assert.deepEqual(paint([7]).fills, [7]);
    }
});

test('a float below clipped history hides the composer even outside the dirty row', () => {
    const title = { edges: [null, { mask: 3 }, null] };
    const side = { edges: [null, null, { mask: 12 }] };
    for (const bg of [history, 0x3c3c3c]) {
        const rows = [[0], [bg, ' ', 3, 0x858585], [bg], [0], [0], [0]];
        const frames = new Map([
            [0, new Map([[3, title]])],
            [1, new Map([[2, side], [63, side]])],
            [5, new Map([[3, { ...title, floating: true }]])],
        ]);
        const paint = y => render(rows, false, [y], undefined, new Map(), (x, row) => frames.get(row)?.get(x));
        for (const y of [1, 2]) {
            assert.deepEqual(paint(y), { fills: [], lines: [[tint, 30, y * 24, 600, 24]] });
        }
        frames.set(4, new Map([[3, title]]));
        assert.deepEqual(paint(2).fills, [2]); // A different pane below.
        frames.delete(4);
        frames.get(1).delete(63);
        assert.deepEqual(paint(2).fills, [2]); // An ordinary partial-width fill.
    }
});

test('clipped table history uses the exposed composer when a lower-left float covers the prompt', () => {
    const side = { edges: [null, null, { mask: 12 }] };
    const title = { edges: [null, { mask: 3 }, null] };
    for (const [bg, composer] of [[history, input], [0x3c3c3c, 0x323232]]) {
        const rows = [[0], [bg, ' ', 3, 0x858585], [bg], [0, '╭'], [0], [composer, ' ', 20, 0xcacaca, false, 63]];
        const frames = new Map([
            [1, new Map([[2, side], [63, side]])],
            [3, new Map([[4, { ...title, floating: true }]])],
            [5, new Map([[19, { ...side, floating: true }], [63, side]])],
        ]);
        const paint = dirty => render(rows, false, dirty, undefined, new Map(), (x, y) => frames.get(y)?.get(x));
        assert.deepEqual(paint([1, 2]).lines, [[tint, 30, 24, 600, 24], [tint, 30, 48, 600, 24]]);
        assert.deepEqual(paint([1]).fills, []);
        frames.set(4, new Map([[62, title]]));
        assert.deepEqual(paint([1]).fills, [1]);
        frames.delete(4);
        rows[5] = [composer === input ? 0x323232 : input, ' ', 20, 0xcacaca, false, 63];
        assert.deepEqual(paint([1]).fills, [1]);
    }
});

test('a floating pane hiding Codex prompts leaves translucent right fragments on partial paints', () => {
    for (const [composer, message] of [[input, history], [0x323232, 0x3c3c3c]]) {
        const rows = [[message], [composer], [composer], [composer]];
        const edge = { edges: [null, null, { mask: 13 }] };
        const row = new Map([[2, { ...edge, floating: true }], [63, edge]]);
        const frames = new Map(rows.map((_, y) => [y, row]));
        const paint = y => render(rows, false, [y], undefined, frames);
        assert.deepEqual(paint(0), { fills: [], lines: [[tint, 30, 0, 600, 24]] });
        assert.deepEqual(paint(1), { fills: [], lines: [] });
        assert.deepEqual(paint(2), { fills: [], lines: [] });
        assert.deepEqual(paint(3), { fills: [], lines: [[35, 82, 590, 1]] });
        row.delete(63);
        assert.deepEqual(paint(0).fills, [0]);
        row.set(63, edge);
        row.set(2, edge);
        assert.deepEqual(paint(1).fills, [1]);
    }
});

test('status previews keep the exposed composer transparent even on single-row repaints', () => {
    for (const [color, start, accent] of [[input, 0, 0xb1e969], [0x323232, 12, 0xb1e969],
        [input, 12, 0x85e6bd]]) {
        const right = start + 63;
        let corner = '╯';
        const buffer = { viewportY: 10, getNullCell: () => ({}), getLine(index) {
            const y = index - 10;
            return { translateToString: () => '', getCell(x, cell) {
                const covered = x >= start && x <= right;
                const bg = !covered && y >= 3 && y <= 5;
                const glyph = x === right ? (y === 7 ? corner : '│') :
                    covered && y === 7 ? '─' : x === 0 && y === 4 ? '›' : ' ';
                return Object.assign(cell, { isInverse: () => false, isBgRGB: () => bg,
                    getBgColor: () => color, getChars: () => glyph, isBold: () => glyph === '›',
                    isFgRGB: () => true, getFgColor: () => covered ? accent : 0xcacaca });
            } };
        } };
        const term = { cols: 100, rows: 9, buffer: { active: buffer } };
        const native = [], rules = [];
        const ctx = { save() {}, restore() {}, createLinearGradient: () => ({ addColorStop() {} }),
            fillRect(...rect) { rules.push(rect); } };
        const layer = { _ctx: ctx, _fillCells(x, y) { native.push([x, y]); } };
        const dims = { device: { cell: { width: 8, height: 24 } } };
        function paint(x, y, count) {
            withCodexInput(term, layer, dims, () => {
                ctx.fillStyle = '#' + color.toString(16);
                layer._fillCells(x, y, count, 1);
            });
        }
        for (const y of [5, 3, 4]) paint(right + 1, y, 98 - right);
        if (start) paint(0, 5, start);
        assert.deepEqual(native, []);
        assert.deepEqual(rules, [[(right + 1) * 8 + 4, 130, (97 - right) * 8, 1],
            ...(start ? [[4, 130, start * 8 - 8, 1]] : [])]);
        corner = '│';
        paint(right + 1, 4, 98 - right);
        assert.deepEqual(native, [[right + 1, 4]]);
    }
});

test('selected text keeps its highlight while trailing padding follows the Codex surface', () => {
    for (const color of [history, 0x3c3c3c, input, 0x323232]) {
        const composer = color === input || color === 0x323232;
        for (const inverse of [true, false]) {
            const native = [], tinted = [];
            const ctx = { save() {}, restore() {}, fillRect(...rect) { tinted.push([this.fillStyle, ...rect]); } };
            const layer = { _ctx: ctx, _fillCells(x, y, count) { native.push([x, count]); } };
            const buffer = { viewportY: 0, getNullCell: () => ({}), getLine: () => ({
                translateToString: () => '',
                getCell(x, cell) {
                    const selected = x >= 3 && x < 15;
                    const swapped = selected && !inverse;
                    return Object.assign(cell, {
                        isInverse: () => selected && inverse, isBgRGB: () => x > 0 && x !== 20,
                        getBgColor: () => swapped ? 0xcacaca : color,
                        isFgRGB: () => true, getFgColor: () => swapped ? color : 0xcacaca,
                        isBold: () => x === 1,
                        getChars: () => x === 1 ? '›' : selected ? '文' : ' ',
                    });
                },
            }) };
            const term = { cols: 24, rows: 1, buffer: { active: buffer } };
            withCodexInput(term, layer, { device: { cell: { width: 8, height: 24 } } }, () => {
                ctx.fillStyle = '#cacaca';
                layer._fillCells(3, 0, 12, 1);
                ctx.fillStyle = '#' + color.toString(16);
                layer._fillCells(15, 0, 5, 1);
                layer._fillCells(21, 0, 3, 1);
            });
            assert.deepEqual(native, [[3, 12], [21, 3]]);
            assert.deepEqual(tinted, composer ? [] : [[tint, 120, 0, 40, 24]]);
        }
    }
});

test('a left drop preview preserves the exposed history, input and rule on single-row paints', () => {
    const edge = { edges: [null, null, { mask: 13 }], codexLeft: true };
    for (const [composer, message] of [[input, history], [0x323232, 0x3c3c3c]]) {
        for (const fill of ['#203523', '#182d41', '#392a20']) {
            const cut = { edges: [null, null, { mask: 13, fill }] };
            const rows = [[message, '文'], [message, ' '], [0], [composer], [composer], [composer]];
            const line = new Map([[2, cut], [63, edge]]);
            const paint = y => render(rows, false, [y], undefined, new Map([[y, line]]));
            assert.deepEqual(paint(0), { fills: [], lines: [[tint, 30, 0, 600, 24]] });
            assert.deepEqual(paint(1), { fills: [], lines: [[tint, 30, 24, 600, 24]] });
            assert.deepEqual(paint(3), { fills: [], lines: [] });
            assert.deepEqual(paint(4), { fills: [], lines: [] });
            assert.deepEqual(paint(5), { fills: [], lines: [[35, 130, 590, 1]] });
            line.set(2, { edges: [{ mask: 1, fill }, null, null] });
            assert.deepEqual(paint(0).fills, []);
            line.set(2, { edges: [null, null, { mask: 14, fill }] });
            assert.deepEqual(paint(0).fills, [0]);
            line.set(2, edge);
            assert.deepEqual(paint(3).fills, [3]);
        }
    }
});

test('a drop cutting a wide glyph only restores short runs up to the first Codex divider', () => {
    const cut = { edges: [null, null, { mask: 13, fill: '#203523' }] };
    const side = { edges: [null, null, { mask: 13 }], codexLeft: true };
    const edges = new Map([[36, cut], [73, side]]);
    const native = [], painted = [];
    const ctx = { fillStyle: '#3c3c3c', save() {}, restore() {}, fillRect: (...args) => painted.push(args) };
    const layer = { _ctx: ctx, _fillCells: (...args) => native.push(args) };
    const line = { translateToString: () => '文', getCell: (x, cell) => Object.assign(cell, {
        isInverse: () => false, isBgDefault: () => x === 37, isBgRGB: () => x >= 38 && x < 50,
        getBgColor: () => 0x3c3c3c, getChars: () => x === 37 ? ' ' : '文', isFgRGB: () => false,
    }) };
    const buffer = { viewportY: 0, getNullCell: () => ({}), getLine: () => line };
    const term = { rows: 1, cols: 90, buffer: { active: buffer } };
    const draw = () => withCodexInput(term, layer, { device: { cell: { width: 8, height: 25 } } },
        () => { ctx.fillStyle = '#3c3c3c'; layer._fillCells(38, 0, 12, 1); },
        undefined, new Map(), x => edges.get(x));
    draw();
    assert.deepEqual(painted, [[304, 0, 96, 25]]);
    edges.set(55, { ...side, codexLeft: false });
    draw();
    assert.deepEqual(native, [[38, 0, 12, 1]]);
});

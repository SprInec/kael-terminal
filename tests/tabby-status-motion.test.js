'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { statusParts, liquid, prefixWidth, plot } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');

function fixture(prefix) {
    const cells = [];
    const add = (s, fg, bg = 1, bold = false) => {
        for (const text of s) {
            cells.push({ text, foreground: fg, background: bg, bold });
            if (text === '中') cells.push({ text: '', foreground: fg, background: bg });
        }
    };
    add('  demo ', 2, 3);
    const sessionEnd = cells.length;
    add('', 3);
    if (prefix) add('  PFX ', 4, 5);
    add(' 0 ', 0x7f8d72);
    add('中', 0x929e85);
    add('●', 0x85e6bd);
    add(' 12 logs ', 7, 8, true);
    add('', 8);
    add('  ', undefined);
    add(' main ', 7);
    add('●', 0xd7c183);
    add(' │  CPU ', 7);
    add('······', 0x48533e);
    add('▁', 0xa59f78);
    add('▁   8%', 0xa5a378);
    add(' │ 󰢮 ', 7);
    add('████████ 100%', 0x62ffce);
    return { sessionEnd, barBackground: 1, cells };
}

test('status geometry handles wide labels, multi-digit indices, prefix and Git dots', () => {
    const a = statusParts(fixture(false)), b = statusParts(fixture(true));
    assert.equal(a.active.id, '12');
    assert.equal(a.active.left, 6);
    assert.equal(b.prefix, 8);
    assert.deepEqual(a.active, b.active);
    assert.equal(b.dots.length, 1);
    assert.equal(b.dots[0].col - a.dots[0].col, 8);
    assert.equal(statusParts({ cells: [] }), null);
});

test('sparklines keep missing readings blank and distinguish low usage within one height bin', () => {
    const { graphs } = statusParts(fixture(true));
    assert.equal(graphs.length, 2);
    assert.deepEqual(graphs[0].values, [null, null, null, null, null, null, 0.04, 0.08]);
    assert.deepEqual(graphs[1].values, Array(8).fill(1));
});

test('liquid tab stretches both ways and elastic prefix settles without queued frames', () => {
    const a = { left: 0, right: 8 }, b = { left: 24, right: 35 };
    for (const [from, to] of [[a,b], [b,a]]) {
        assert.deepEqual(liquid(from, to, 0), from);
        const mid = liquid(from, to, 90);
        assert(mid.right - mid.left > 11);
        assert.deepEqual(liquid(mid, from, 0), mid);
        assert.deepEqual(liquid(from, to, 320), to);
    }
    assert(prefixWidth(0,8,60) > 8);
    assert.equal(prefixWidth(0,8,165),8);
    assert.equal(prefixWidth(8,0,165),0);
});

test('pixel graphs reclaim every unused digit while the next field stays anchored', () => {
    for (const gpu of [false, true]) {
        for (const pct of [0, 9, 10, 99, 100, 99, 9]) {
            const status = fixture(false);
            const start = status.cells.findIndex(c => c.text === '');
            const columns = 12 - String(pct + '%').length;
            const text = (gpu ? '󰢮 GPU ' : ' CPU ') + '⣀'.repeat(columns) + ' ' + pct + '% │';
            status.cells.splice(start, status.cells.length, ...Array.from(text, c => ({
                text: c, background: 1, foreground: gpu ? 0x629f80 : 0x859f78,
            })));
            const [graph] = statusParts(status).graphs;
            assert.equal(graph.columns, columns);
            assert.equal(graph.values.length, 2 * columns);
            assert.equal(graph.values.at(-1), pct / 100);
            assert.deepEqual(graph.values.slice(0, 2), [0.03, 0.04]);
            assert.equal(graph.col + columns + 1 + (pct + '%').length, start + 19);
            for (const scale of [1, 1.25, 2]) {
                const rects = [];
                const ctx = {
                    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
                    fillRect(...args) { rects.push(args); },
                };
                const width = Math.round(9 * scale), height = Math.round(18 * scale);
                plot(ctx, { ...graph, bar: 1 }, { width, height, scale }, Infinity);
                assert.deepEqual(rects.shift(), [graph.col * width, 0, columns * width, height]);
                for (const [x, y, w, h] of rects) {
                    assert([x,y,w,h].every(Number.isInteger));
                    assert(x >= graph.col * width && x + w <= (graph.col + columns) * width);
                    assert(y >= 0 && y + h <= height);
                    assert.equal(w, h);
                }
            }
        }
    }
});

test('window index changes distinguish membership from renames, selection and clipping', () => {
    const { windowChange } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');
    const state = statusParts(fixture(false));
    assert.deepEqual(state.windows.map(w => w.id), ['0', '12']);
    const expanded = { ...state, windows: [state.windows[0], { id: '7', left: 6, right: 12 }, state.windows[1]] };
    assert.equal(windowChange(state, expanded).item.id, '7');
    assert.equal(windowChange(state, expanded).adding, true);
    assert.equal(windowChange(expanded, state).adding, false);
    assert.equal(windowChange(state, statusParts(fixture(true))), null);
    assert.equal(windowChange(state, { ...expanded, session: 'other' }), null);
    assert.equal(windowChange(state, { ...expanded, windows: [{ id: '2', left: 1 }, ...state.windows] }), null);
});

test('resource rolls and dividers ignore percentages in directory names and git state', () => {
    const { reservedColumns } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');
    const fixtureRow = fixture(false);
    const suffix = Array.from(' │  MEM 37% │  DSK 8% │  0.08 │  92% │  17:28',
        text => ({ text, foreground: 0xa5bb8b, background: 1 }));
    fixtureRow.cells.push(...suffix);
    const parts = statusParts(fixtureRow);
    assert.equal(parts.dividers.length, 7);
    assert.deepEqual(parts.numbers.map(n => n.digits), ['8', '100', '37', '8']);
    for (const n of parts.numbers) assert.equal(fixtureRow.cells[n.end].text, '%');
    const roll = { start: 50, from: { digits: '100' }, to: { digits: '9' } };
    assert.equal(reservedColumns(roll, 100), 2);
    assert.equal(reservedColumns(roll, 260), 0);
});

test('theme interpolation can retarget mid-flight and settles the background last', () => {
    const { rgbMix, themeAt } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');
    const from = { accent: 0xb1e969, bar: 0x171b16, tab: 0x293322 };
    const theme = { accent: 0xffe1ea, bar: 0x21191e, tab: 0x392630 };
    const state = { theme: { from, start: 0 }, parts: { theme } };
    assert.equal(rgbMix(0, 0xffffff, 0.5), 0x808080);
    const mid = themeAt(state, 150);
    assert.equal(mid.accent, rgbMix(from.accent, theme.accent, 0.5));
    assert.equal(themeAt(state, 300).accent, theme.accent);
    assert.notEqual(themeAt(state, 300).bar, theme.bar);
    assert.equal(themeAt(state, 620).bar, theme.bar);
    const redirected = { theme: { from: mid, start: 150 }, parts: { theme: from } };
    assert.deepEqual(themeAt(redirected, 150), mid);
});

test('oversized icons retain their own ink on both sides without crossing a segment boundary', () => {
    const { inkOwner } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');
    const cells = [
        { text: '', background: 1, icon: true },
        { text: ' ', background: 1 },
        { text: '', background: 1, icon: true },
        { text: ' ', background: 2 },
        { text: '', background: 2, icon: true },
        { text: '5', background: 2 },
    ];
    assert.equal(inkOwner(cells, 1, -1), 0);
    assert.equal(inkOwner(cells, 1, 1), 2);
    assert.equal(inkOwner(cells, 3, -1), 3);
    assert.equal(inkOwner(cells, 3, 1), 4);
    assert.equal(inkOwner(cells, 5, -1), 5);
});

test('inactive dividers keep native columns across prefix changes and exclude lookalikes', () => {
    for (const prefix of [false, true]) {
        const status = fixture(prefix);
        const first = statusParts(status);
        const col = first.tabs + first.active.right;
        status.cells.splice(col, 0, { text: '', thin: true, background: 1, foreground: 0x48533e },
            { text: '', thin: false, background: 1, foreground: 0x929e85 });
        const parts = statusParts(status);
        assert.deepEqual(parts.separators, [col]);
        assert.deepEqual(parts.active, first.active);
        assert.deepEqual(parts.dots, first.dots);
    }
});

test('Powerline tabs nest around the session or Prefix arrow with equal gaps at both ends', () => {
    const { tabBounds } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');
    for (const scale of [1, 1.25, 2]) {
        const width = Math.round(9 * scale);
        const g = { width, scale };
        for (const origin of [10 * width, 18 * width]) {
            const first = tabBounds(origin, origin + 9 * width, origin, g);
            const gap = Math.round(scale * 1.5);
            assert.equal(first.left + width, origin + gap);
            assert.equal(first.right, origin + 9 * width - gap);
            const middle = tabBounds(origin + 9 * width, origin + 19 * width, origin, g);
            assert.equal(middle.left - first.right, 2 * gap);
            assert.equal(middle.right, origin + 19 * width - gap);
            let previous = 0;
            for (let i = 0; i <= 9 * width; i++) {
                const bounds = tabBounds(origin, origin + i, origin, g);
                const size = bounds.right - bounds.left;
                assert(size >= previous);
                if (i === 0) assert.equal(size, 0);
                previous = size;
                assert(Number.isInteger(bounds.left) && Number.isInteger(bounds.right));
            }
        }
    }
});

test('default tmux background keeps native arrows, active labels, notifications and meters', () => {
    const { findStatuses } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/canvas-status');
    const row = fixture(false);
    for (const c of row.cells) if (c.background === 1) c.background = undefined;
    const notch = row.cells.find(c => c.text === '' && c.background === 8);
    Object.assign(notch, { inverse: true, foreground: 8, background: undefined });
    const line = {
        translateToString: () => row.cells.map(c => c.text).join(''),
        getCell(i, cell) {
            const c = row.cells[i];
            return Object.assign(cell, {
                getChars: () => c.text, isBold: () => c.bold, isInverse: () => c.inverse,
                getBgColor: () => c.background, isBgRGB: () => c.background !== undefined,
                getFgColor: () => c.foreground, isFgRGB: () => c.foreground !== undefined,
            });
        },
    };
    const term = { rows: 2, cols: row.cells.length, hasSelection: () => false,
        _core: { _themeService: { colors: { background: { rgba: 0x18202a80 } } } },
        buffer: { active: { baseY: 0, viewportY: 0, getNullCell: () => ({}),
            getLine: i => i === 1 ? line : null } },
    };
    const status = findStatuses(term, 1, 1).get(1);
    assert.equal(status.nativeBackground, true);
    assert.equal(status.barBackground, 0x18202a);
    const parts = statusParts(status);
    assert.equal(parts.active.id, '12');
    assert.equal(parts.dots.length, 1);
    assert.equal(parts.graphs.length, 2);
    assert.equal(status.cells[row.cells.indexOf(notch)].solid, true);
});

function projectStatus(path, branch, suffix) {
    const status = fixture(false);
    const cells = status.cells;
    cells.splice(cells.findIndex(c => c.text === ''));
    for (const text of ` ${path} │  ${branch} ${suffix} │  12:00`) {
        cells.push({ text, foreground: 7, background: 1 });
        if (text === '中') cells.push({ text: '', foreground: 7, background: 1 });
    }
    return statusParts(status);
}

test('project motion clips to destination cells and ignores status-only changes', () => {
    const { projectChanges, drawProject } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');
    const old = projectStatus('repo › 中', 'main', '✓');
    const previous = { parts: old, moves: [], ink: { image: {} } };
    assert.deepEqual(projectChanges(previous, projectStatus('repo › 中', 'main', '!2'), 5), []);
    const next = projectStatus('repo › 中 › src', 'topic', '=1 !2');
    const moves = projectChanges(previous, next, 10);
    assert.deepEqual(moves.map(m => m.duration), [180, 220]);
    assert.equal(moves[0].from.right - moves[0].from.left, 9);
    const rects = [];
    const ctx = { save() {}, restore() {}, clip() {}, beginPath() {}, drawImage() {},
        rect(...args) { rects.push(args); } };
    const state = { moves, parts: next, ink: { image: {} }, g: { width: 8, height: 18 } };
    drawProject(ctx, state, 100, next.end * 8);
    assert.deepEqual(rects, next.fields.map(f => [8 * f.left, 0, 8 * (f.right - f.left), 18]));
    assert.equal(projectChanges(state, old, 100)[0].duration, 160);
    const pending = projectChanges(state, projectStatus('repo › 中 › src', 'topic', '!1'), 105);
    assert.deepEqual(pending.map(m => m.start), [10, 10]);
});

test('GitHub and GitLab leave the same divider gap as CPU across display scales', () => {
    const { withCanvasStatuses } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/canvas-status');
    for (const width of [9, 12, 18]) {
        const height = width * 2;
        const cell = { isBold: () => false, isItalic: () => false, isInverse: () => false,
            isInvisible: () => false, isDim: () => false };
        const gaps = [];
        const ctx = {
            canvas: { height }, save() {}, restore() {},
            measureText(text) {
                const size = parseFloat(this.font);
                const [left, right] = { '': [0.090, 1.110], '': [0.086, 1.114] }[text] ?? [0, 0.72];
                return { actualBoundingBoxLeft: -left * size, actualBoundingBoxRight: right * size,
                    actualBoundingBoxAscent: size * 0.7, actualBoundingBoxDescent: size * 0.02 };
            },
            fillText(text, x) { gaps.push(width * 3.5 - x - this.measureText(text).actualBoundingBoxRight); },
        };
        const layer = { _ctx: ctx, _getFont: () => (width / 0.6) + 'px mono',
            _drawChars() { assert.fail('unexpected atlas fallback'); } };
        const renderer = { dimensions: { device: { cell: { width, height } }, css: { cell: { height } } } };
        for (const icon of ['', '', '']) {
            const cells = Array.from(' ' + icon + ' │', text => ({ text, foreground: 0x929e85 }));
            withCanvasStatuses(renderer, layer, new Map([[0, { cells }]]), () => layer._drawChars(cell, 1, 0));
        }
        assert.equal(gaps.length, 3);
        for (const gap of gaps.slice(1)) assert(Math.abs(gap - gaps[0]) <= 1, gaps.join(','));
    }
});

test('detached tmux bar leaves a small bottom margin without moving its top or shrinking Yazi', () => {
    const { withCanvasStatuses } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/canvas-status');
    for (const [height, scale, gap] of [[25, 1, 3], [32, 1.25, 4], [50, 2, 6]]) {
        const renderer = { dimensions: { device: { cell: { width: 8, height } },
            css: { cell: { height: height / scale } } } };
        const clears = [];
        const ctx = { canvas: { width: 800, height: 2 * height }, save() {}, restore() {},
            clearRect(...args) { clears.push(args); },
            measureText: () => ({ actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }) };
        const layer = { _ctx: ctx, _alpha: true, _getFont: () => '14px mono', _deviceCharTop: 3, _deviceCharHeight: 16 };
        const yazi = {}, bar = { sessionEnd: 8, nativeBackground: true };
        const statuses = new Map([[0, yazi], [1, bar]]);
        withCanvasStatuses(renderer, layer, statuses, () => {}, {});
        assert.equal(yazi.geometry.height, height);
        assert.equal(bar.geometry.top, height);
        assert.equal(bar.geometry.height, height - gap);
        assert.equal(bar.geometry.centerY, height + (height - gap) / 2);
        assert.deepEqual(clears, [[0, 2 * height - gap, 800, gap]]);
        withCanvasStatuses(renderer, layer, statuses, () => {});
        assert.equal(bar.geometry.height, height);
        assert.equal(clears.length, 1);
    }
});

test('tmux icon pairs and triples have equal gaps and stay centered', () => {
    const { withCanvasStatuses } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/canvas-status');
    const stack = [], positions = [];
    let offset = 0;
    const ctx = {
        canvas: { height: 20 }, save() { stack.push(offset); }, restore() { offset = stack.pop(); },
        translate(x) { offset += x; },
        measureText: () => ({ actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
        drawImage(_, sx, sy, sw, sh, x) { positions.push(x + offset); },
    };
    const layer = { _ctx: ctx, _getFont: () => '15px mono',
        _drawChars(_, col) { ctx.drawImage(null, 0, 0, 10, 20, col * 10, 0, 10, 20); } };
    const cell = { width: 10, height: 20 };
    const renderer = { dimensions: { device: { cell }, css: { cell } } };
    const cells = Array.from('󸂀      ', text => ({ text }));
    withCanvasStatuses(renderer, layer, new Map([[0, { cells }]]), () => {
        for (const col of [0, 3, 6, 9]) layer._drawChars({}, col, 0);
    });
    assert.deepEqual(positions.splice(0), [5, 30, 55, 90]);
    for (const pair of ['󸂀  ', '󸂁  ', '  ']) {
        const cells = Array.from(pair, text => ({ text }));
        withCanvasStatuses(renderer, layer, new Map([[0, { cells }]]), () => {
            for (const col of [0, 3]) layer._drawChars({}, col, 0);
        });
        assert.deepEqual(positions.splice(0), [3, 28]);
    }
    assert.equal(offset, 0);
});

test('Codex divider fades like CPU without splitting an active Codex tab', () => {
    const status = fixture(false);
    const cells = text => Array.from(text, text => ({ text, foreground: 7, background: 1 }));
    status.cells.splice(status.cells.findIndex(c => c.text === 'l'), 0, ...cells('󸂀 '));
    const first = status.cells.findIndex(c => c.text === '│');
    status.cells.splice(first, 0, ...cells('│ 󸂀 3 ◆1 ▶2 '));
    const parts = statusParts(status);
    assert.ok(parts.end > status.cells.findIndex(c => c.text === '󸂀'));
    assert.deepEqual(parts.dividers, status.cells.flatMap((c, i) => c.text === '│' ? [i] : []));
});

test('Codex breathes on glyphs only and stops after the result sweep', () => {
    const { drawCodexMotion } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/status-motion');
    const status = fixture(false);
    const first = status.cells.findIndex(c => c.text === '│');
    status.cells.splice(first, 0, ...Array.from('│ 󸂀 3 ◆1 !2 ✓3 ▶2 ', text =>
        ({ text, foreground: 0x85e6bd, background: 1 })));
    const parts = statusParts(status);
    assert.deepEqual(parts.codex.map(item => item.mark), ['󸂀', '◆', '!', '✓', '▶']);
    for (const item of parts.codex) item.start = 100;
    const glyphs = [];
    const ctx = { save() {}, restore() {}, drawImage(image, sx, sy, sw, sh, x, y, w, h) {
        assert.deepEqual([sx, sy, sw, sh], [x, y, w, h]);
        glyphs.push({x, w, alpha: this.globalAlpha});
    }};
    const state = { parts, ink: {image: {}}, g: { width: 10, height: 30 } };
    assert.equal(drawCodexMotion(ctx, state, 500), true);
    assert.equal(glyphs.length, 10);
    assert.ok(glyphs.every(r => r.x > first * 10 && r.alpha >= 0 && r.alpha <= .5));
    assert.notEqual(glyphs[2].alpha, glyphs[3].alpha);
    parts.codex = parts.codex.slice(2, 4);
    assert.equal(drawCodexMotion(ctx, state, 1250), false);
});

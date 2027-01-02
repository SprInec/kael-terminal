'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { attachPopupEdges, refreshCommitInk } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/popup-edges');

function setup(scale = 1, frameAt) {
    const cols = 40, rows = 16;
    const w = Math.round(scale * 8), h = Math.round(scale * 25);
    const operations = [], captures = [];
    const pixels = {
        save() {}, restore() {}, beginPath() {}, clip() {}, fill() { operations.push(['background', this.fillStyle]); },
        clearRect(...args) { operations.push(['clear', ...args]); },
        drawImage(...args) { operations.push(['blit', ...args]); },
        rect(...args) { operations.push(['clip', ...args]); },
        roundRect(...args) { operations.push(['edge', ...args]); },
        stroke() { operations.push(['stroke', this.strokeStyle, this.lineWidth]); },
        fillRect(...args) { operations.push(['fill', ...args]); },
    };
    const ownerDocument = {
        createElement() {
            const draws = [];
            const result = { style: {}, getContext: () => ({
                clearRect() {}, drawImage(...args) { draws.push(args); },
                getImageData(...area) {
                    result.reads.push(area);
                    return { data: [41, 51, 34, 255, 220, 229, 211, 255] };
                },
                putImageData(image) { result.stripped = image.data; },
            }), draws, reads: [] };
            captures.push(result);
            return result;
        },
    };
    const canvas = pixels.canvas = { width: cols * w, height: rows * h, ownerDocument };
    const layer = { _ctx: pixels, _alpha: true, _deviceCharTop: 4, _fillCells() {},
        _themeService: { colors: { background: { css: '#171717' } } } };
    const dimensions = { device: { cell: { width: w, height: h } }, css: { cell: { height: 25 } } };
    let cells;
    const clear = () => { cells = Array.from({ length: rows }, () => Array(cols).fill(' ')); };
    clear();
    function put(x, y, text) {
        for (const ch of text) {
            cells[y][x++] = ch;
            if (/\p{Script=Han}/u.test(ch)) cells[y][x++] = '';
        }
    }
    const image = { width: cols * 8, height: rows * 25 };
    const buffer = {
        type: 'alternate', viewportY: 0, baseY: 0, color: 0x48533e, menu: true,
        getNullCell() {},
        getLine(y) {
            if (!cells[y]) return;
            const width = x => cells[y][x] === '' ? 0 : cells[y][x + 1] === '' ? 2 : 1;
            const bg = x => {
                if (buffer.commit?.row === y && (x < buffer.commit.left || x > buffer.commit.right))
                    return x > buffer.commit.start && x < buffer.commit.end ? 0x293322 : undefined;
                return buffer.menu ? 0x18212a : undefined;
            };
            return {
                _line: { getWidth: width, getCodePoint: x => cells[y][x].codePointAt(0) ?? 0,
                    getBg: x => bg(x) === undefined ? 0 : 0x03000000 | bg(x) },
                translateToString: (_, from, to) => cells[y].slice(from, to).join(''),
                getCell: x => ({
                    isFgRGB: () => true, getFgColor: () => cells[y][x] === '' ? 0x293322 : buffer.color,
                    isBgRGB: () => bg(x) !== undefined, getBgColor: () => bg(x),
                    isBgDefault: () => !buffer.menu, isInverse: () => false, isInvisible: () => false,
                    getChars: () => cells[y][x], getWidth: () => width(x),
                }),
            };
        },
    };
    const term = { cols, rows, buffer: { active: buffer }, _core: { screenElement: { querySelector: () => image } } };
    function menu(x = 4, y = 3, header = '┌─ 中文 ──┐') {
        [header, '│  Zoom   │', '├─────────┤', '│  Float  │', '└─────────┘'].forEach((line, i) => put(x, y + i, line));
    }
    function select(row, start, end, left = cols, right = cols) {
        clear();
        buffer.commit = { row, start, end, left, right };
        put(start, row, '');
    }
    function panel(x = 4, y = 3, title = 'CPU') {
        buffer.color = 0x85e6bd;
        buffer.menu = false;
        [`╭─ ${title} ───╮`, '│  88%    │', '╰─────────╯'].forEach((line, i) => put(x, y + i, line));
    }
    const edges = attachPopupEdges(term, frameAt);
    function render(first = 0, last = rows - 1, layout) {
        operations.length = 0;
        if (edges.pending) { first = 0; last = rows - 1; }
        edges.before(layer, dimensions, first, last, layout);
        const painted = edges.after(layer, dimensions, first, last, layout);
        assert.equal(painted, operations.length > 0);
        return operations;
    }
    return { render, put, clear, select, menu, panel, edges, captures, image, buffer, canvas, w, h };
}

test('a sparse Gitoui top rule keeps the pre-write pixels and selection until the full box arrives', () => {
    for (const prior of [1, 3]) {
        const { render, select, put, menu, captures, edges, w, h } = setup();
        select(prior, 2, 24);
        render();
        // tmux may emit alternating horizontal strokes outside its next
        // synchronized batch. Even the top-left corner can arrive later.
        select(3, 2, 24, 8, 18);
        put(9, 3, '─ ─ ─ ─ ─┐');
        assert.deepEqual(render(1, 3), []);
        assert.equal(edges.pending, true);
        assert.equal(captures.length, 1);
        const clean = captures[0];
        put(8, 3, '┌─────────┐');
        render(3, 3);
        assert.equal(captures.length, 1);
        menu(8, 3, '┌─────────┐');
        const ops = render(4, 7);
        assert.equal(edges.pending, false);
        assert.equal(captures.length, 2);
        assert.deepEqual(captures[1].draws.at(-1), [clean, -8*w, -3*h]);
        assert.ok(ops.some(a => a[0] === 'background' && a[1] === '#293322'));
        assert.ok(ops.some(a => a[0] === 'blit' && a[1] === captures[1]));
        render(4, 4);
        assert.equal(captures.length, 2);
    }
});

test('a cancelled or resized menu cannot reveal stale pixels in a later menu', () => {
    for (const scenario of ['cancel', 'reset']) {
        const { render, select, put, menu, captures, edges } = setup();
        select(1, 2, 24);
        render();
        put(11, 3, '─ ─');
        render(3, 3);
        assert.ok(edges.pending);
        if (scenario === 'reset') edges.reset();
        else { put(11, 3, '   '); render(3, 3); }
        assert.ok(!edges.pending);
        menu(8, 3, '┌─────────┐');
        render();
        assert.ok(!captures.slice(1).some(c => c.draws.some(a => a[0] === captures[0])));
    }
});

test('Gitoui keeps the selection when the previous arrow vanishes before the menu packet', () => {
    const { render, select, menu, edges } = setup();
    render();
    select(3, 2, 24, 8, 18);
    menu(8, 3, '┌─────────┐');
    const ops = render();
    const fill = ops.findIndex(op => op[0] === 'background' && op[1] === '#293322');
    assert.ok(fill > 0);
    assert.deepEqual(ops[fill - 1], ['edge', 3*8, 3*25, 21*8, 25, 3]);
    assert.ok(edges.active && edges.covers(8, 3) && edges.covers(18, 7));
    assert.equal(edges.covers(7, 3), false);
    select(3, 2, 24);
    render();
    assert.equal(edges.active, false);
    assert.equal(edges.covers(8, 3), false);
});

test('a branch switch updates both bright and muted text under the displaced Gitoui menu', () => {
    const full = 0xdce5d3, muted = 0x6e736a, adjusted = 0x7d8179;
    const rgba = (rgb, alpha = 255) => [rgb >> 16, rgb >> 8 & 255, rgb & 255, alpha];
    const contrastCache = { getColor(bg, fg) {
        if (fg === (0x03000000 | muted)) return { rgba: adjusted * 256 + 255 };
    } };
    const layer = { _themeService: { colors: { contrastCache } } };
    for (const above of [true, false]) {
        const row = above ? 7 : 3;
        const cells = new Uint8ClampedArray(5 * 4 * 4);
        const line = (i, rgb, badge) => cells.set([
            ...rgba(rgb, 170), ...rgba(badge), ...rgba(0x293322), ...rgba(0, 0),
        ], i * 16);
        line(0, adjusted, 0x43735f);
        line(1, full, 0x85e6bd);
        line(2, adjusted, 0x43735f);
        line(3, full, 0x85e6bd);
        line(4, adjusted, 0x43735f);
        const ctx = {
            getImageData(x, y, w, h) {
                assert.deepEqual([x, y, w, h], [0, 0, 4, 5]);
                return { data: cells.slice() };
            },
            putImageData(image) { cells.set(image.data); },
        };
        const canvas = { width: 4, height: 5, getContext: () => ctx };
        const box = { top: 3, bottom: 7, left: 8, right: 11, selected: { start: 2, end: 20, row },
            behind: { slices: [{ canvas, x: 8, y: 3 }] } };
        const buffer = { viewportY: 0, getLine(y) {
            return { _line: {
                getCodePoint: x => (y === 6 || (y === 5 && x > 7)) ? 32 : 65,
                getFg: x => {
                    assert.ok(x >= 2 && x < 20 && (x < 8 || x > 11));
                    return 0x03000000 | (y === 4 ? 0x616c45 : 0xc1d88a);
                },
                getBg: () => 0,
            } };
        } };
        refreshCommitInk(layer, buffer, box, 1, 1);
        const actual = cells.slice();
        // The SHA outside the menu supplies the lane state for the hidden
        // subject. No visible ink on row 6 means keep the original pixels.
        line(0, full, 0x85e6bd);
        line(1, adjusted, 0x43735f);
        line(2, full, 0x85e6bd);
        line(4, full, 0x85e6bd);
        assert.deepEqual(actual, cells);
    }
});

test('Gitoui repaints the selected commit behind the exposed edge before restoring its glyphs', () => {
    for (const dpr of [1, 1.25, 2]) {
        const { render, select, menu, captures, w, h } = setup(dpr);
        select(1, 2, 24);
        render();
        select(3, 2, 24, 8, 18);
        menu(8, 3, '┌─────────┐');
        const check = (ops, row) => {
            const fill = ops.findIndex(a => a[0] === 'background' && a[1] === '#293322');
            assert.ok(fill > 0 && fill < ops.findIndex(a => a[0] === 'blit'));
            assert.deepEqual(ops[fill - 1], ['edge', 2*w, row*h, 22*w, h, Math.round(3*dpr)]);
            assert.ok(fill < ops.findIndex(a => a[0] === 'stroke'));
        };
        check(render(), 3);
        check(render(3, 3), 3);
        assert.equal(captures.length, 1);
        assert.equal(captures[0].reads.length, 0);
        // Reopen upwards, across both the previous box and the inspector.
        select(7, 2, 24, 15, 25);
        menu(15, 3, '┌─────────┐');
        check(render(), 7);
        assert.deepEqual(captures[1].reads, [[0, 0, 9*w, h]]);
        assert.deepEqual(captures[1].stripped, [41, 51, 34, 0, 220, 229, 211, 255]);
        check(render(7, 7), 7);
        assert.equal(captures[1].reads.length, 1);
    }
});

test('Gitoui highlight does not spill into a graph lane, a titled tmux menu or an unrelated box', () => {
    const { render, select, menu, w, h } = setup();
    select(1, 7, 25);
    render();
    select(3, 7, 25, 4, 14);
    menu(4, 3, '┌─────────┐');
    assert.deepEqual(render().find(a => a[0] === 'edge'), ['edge', 7*w, 3*h, 18*w, h, 3]);
    for (const [x, title] of [[9, '┌─ 中文 ──┐'], [26, '┌─────────┐']]) {
        select(1, 7, 25);
        render();
        select(3, 7, 25, x, x+10);
        menu(x, 3, title);
        assert.ok(!render().some(a => a[0] === 'background' && a[1] === '#293322'));
    }
});

test('tmux title, dividers and scroll markers keep their terminal columns at each DPI', () => {
    for (const scale of [1, 1.25, 2]) {
        const { render, menu, captures, image, canvas, w, h } = setup(scale);
        render();
        menu();
        const ops = render();
        const stroke = Math.round(scale);
        const side = Math.floor((w - stroke) / 2), mid = Math.floor((h - stroke) / 2);
        assert.equal(captures.length, 1);
        assert.deepEqual(captures[0].draws, [
            [canvas, 4*w, 3*h, 11*w, 5*h, 0, 0, 11*w, 5*h],
            [image, 32, 75, 88, 125, 0, 0, 11*w, 5*h],
        ]);
        assert.deepEqual(ops.find(a => a[0] === 'edge'), [
            'edge', 4*w+side+stroke/2, 3*h+mid+stroke/2, 11*w-2*side-stroke, 4*h, 0,
        ]);
        assert.deepEqual(ops.find(a => a[0] === 'fill'), ['fill', 4*w+side, 5*h+mid, 11*w-2*side, stroke]);
        assert.ok(ops.some(a => a[0] === 'clip' && a[1] === 6*w && a[2] === 3*h + 4 - stroke && a[3] === 6*w));
        assert.ok(!ops.some(a => a[0] === 'background'));
        assert.ok(ops.some(a => a[0] === 'clear' && a[1] === 4*w+side && a[2] === 3*h+mid));
        menu(4, 3, '┌───────▲─┐');
        assert.ok(render(3, 3).some(a => a[0] === 'clip' && a[1] === 12*w && a[3] === w));
        assert.equal(captures.length, 1);
    }
});

test('Gitoui partial paints, direct menu movement and close do not capture the menu itself', () => {
    const { render, put, menu, clear, captures, w, h } = setup();
    put(3, 4, '宽');
    render();
    menu(4, 3, '┌─────────┐');
    put(3, 4, ' ');
    assert.ok(render().some(a => a[0] === 'clip' && a[1] === 3*w && a[2] === 4*h && a[3] === w));
    assert.equal(captures.length, 1);
    const first = captures[0];
    put(6, 4, 'Unzoom');
    assert.equal(render(4, 4).find(a => a[0] === 'blit')[1], first);
    assert.equal(captures.length, 1);
    assert.deepEqual(render(9, 11), []);
    clear();
    menu(8, 5, '┌─────────┐');
    render();
    assert.equal(captures.length, 2);
    assert.deepEqual(captures[1].draws.at(-1), [first, -5*w, -2*h]);
    clear();
    assert.deepEqual(render(), []);
});

test('successive right clicks preserve both halves of a previously hidden wide glyph at the top edge', () => {
    const { render, put, menu, clear, w, h } = setup();
    put(7, 6, '宽');
    render();
    for (const x of [4, 8]) {
        clear();
        menu(x, 3, '┌─────────┐');
        render();
    }
    clear();
    menu(6, 6, '┌─────────┐');
    const blit = render().find(op => op[0] === 'blit');
    // The second box must include the first column of 宽 (x=7), even
    // though that cell appeared blank while the first box was open.
    assert.ok(blit);
    assert.ok(blit[1].draws.some(([old, dx, dy]) => old.width === 12*w && dx === w && dy === -3*h));
});

function panelLayout(h) {
    const ownerDocument = { createElement() {
        return { style: {}, children: [], ownerDocument,
            appendChild(node) { node.parent = this; this.children.push(node); },
            remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); } };
    } };
    return { tmuxOverlay: true, backdrop: ownerDocument.createElement(),
        sx: 1, sy: 1, bottom: 5, footer: 14 * h + 5 };
}

test('status hover blurs one saved frame through updates and stays above the footer', () => {
    const { render, panel, captures, clear, h, w } = setup();
    const layout = panelLayout(h);
    render();
    panel(4, 12);
    render(12, 14, layout);
    const [node] = layout.backdrop.children;
    assert.equal(node.children[0], captures[0]);
    assert.deepEqual([captures[0].width, captures[0].height], [11*w, 3*h]);
    assert.equal(node.children[1].style.backdropFilter, 'blur(7px)');
    assert.equal(node.children[1].style.backgroundColor, 'rgba(26,30,29,0.65)');
    assert.ok(parseFloat(node.style.top) + parseFloat(node.style.height) <= layout.footer - layout.bottom);
    render(13, 13, layout);
    assert.equal(layout.backdrop.children[0], node);
    assert.equal(captures.length, 1);
    clear();
    render(12, 14, layout);
    assert.equal(layout.backdrop.children.length, 0);
});

test('monitor, Codex session and Gitoui repository popups reuse the saved background until reset', () => {
    for (const [title, enabled] of [
        ['CPU', true], ['GPU ·', true], ['MEM ·', true], ['DSK ·', true],
        ['Codex · 项目与会话', true], ['Codex · 其他', false],
        ['Gitoui · 仓库', true], ['Gitoui · 其他', false],
    ]) {
        const { render, put, edges, captures, h } = setup(1, () => ({ floating: true, edges: [] }));
        const layout = panelLayout(h);
        layout.modal = { x: 5, y: 4, w: 26, h: 3 };
        render();
        put(6, 3, title);
        render(3, 7, layout);
        const [node] = layout.backdrop.children;
        if (!enabled) assert.equal(node, undefined);
        else {
            assert.equal(node.children[0], captures[0]);
            assert.equal(node.children[1].style.backdropFilter, 'blur(7px)');
            assert.equal(node.children[1].style.backgroundColor, 'rgba(26,30,29,0.65)');
            render(4, 4, layout);
            assert.equal(layout.backdrop.children[0], node);
        }
        edges.reset();
        assert.equal(layout.backdrop.children.length, 0);
    }
});

test('legacy rounded preview stores just four strips and fits its stroke inside the compact rail', () => {
    const { render, panel, captures, h, w } = setup();
    render();
    panel(4, 12);
    const ops = render(12, 14, { bottom: 5 });
    assert.deepEqual(captures.map(c => [c.width, c.height]), [[11*w, h], [11*w, h], [w, h], [w, h]]);
    const edge = ops.find(a => a[0] === 'edge');
    assert.equal(edge[2] + edge[4], 14*h + 2.5);
    assert.ok(edge[5] > 0);
    assert.deepEqual(ops.find(a => a[0] === 'stroke'), ['stroke', '#85e6bd', 1]);
});

test('first paint, reset, scrollback, ordinary boxes and broken frames never expose unrelated pixels', () => {
    const { render, menu, clear, put, panel, edges, buffer, h, w } = setup();
    menu();
    assert.deepEqual(render().find(a => a[0] === 'edge'), ['edge', 4*w+0.5, 3*h+0.5, 11*w-1, 5*h-1, 0]);
    clear();
    render();
    menu();
    assert.ok(render().some(a => a[0] === 'blit'));
    edges.reset();
    assert.ok(!render().some(a => a[0] === 'blit'));
    buffer.viewportY++;
    assert.deepEqual(render(), []);
    buffer.viewportY--;
    buffer.color = 0xffffff;
    assert.deepEqual(render(), []);
    buffer.color = 0x48533e;
    put(4, 4, 'X');
    assert.deepEqual(render(), []);
    clear();
    panel(4, 4, 'XYZ');
    assert.deepEqual(render(), []);
    edges.dispose();
});

test('a repeated Gitoui graph edge restores the adjacent Sixel column only for a complete duplicate', () => {
    const { render, menu, put, captures, w, h } = setup();
    render();
    menu(4, 3, '┌─────────┐');
    for (const [i, ch] of Array.from('┌│├│└').entries()) put(3, 3 + i, ch);
    const outside = a => a[0] === 'clip' && a[1] === 3*w && a[3] === w && a[4] === h;
    assert.equal(render().filter(outside).length, 5);
    assert.equal(captures[0].width, 12*w);
    put(3, 4, 'A');
    assert.equal(render(4, 4).filter(outside).length, 0);
});

test('modal tmux panes expose all four outer strips without replacing their animated border', () => {
    const frameAt = (x, y) => ({
        floating: true, edges: [{ mask: 3 }, { mask: 3 }], mode: y === 3 && x === 8 ? 1 : 0,
    });
    const { render, captures, w, h } = setup(1, frameAt);
    render();
    const layout = { modal: { x: 5, y: 4, w: 9, h: 3 } };
    const ops = render(3, 7, layout);
    assert.equal(captures.length, 1);
    const strip = (x, y, width, height) => ops.some(a => a[0] === 'clip' &&
        a[1] === x && a[2] === y && a[3] === width && a[4] === height);
    assert.ok(strip(4*w, 3*h, w, 12));
    assert.ok(strip(8*w, 3*h, w, 3));
    assert.ok(strip(4*w, 4*h, 4, h));
    assert.ok(strip(15*w - 4, 4*h, 4, h));
    assert.ok(strip(9*w, 7*h + 4, w, 21));
    assert.ok(!ops.some(a => a[0] === 'stroke'));
    render(4, 4, layout);
    assert.equal(captures.length, 1);
    assert.deepEqual(render(), []);
});

test('OSC 7757 drag fills stay with pane borders, even during partial popup revalidation', () => {
    let drag = true;
    const { render, put, panel, buffer, captures } = setup(1, (x, y) => x === 4 && y === 3 ?
        { edges: [null, { fill: drag ? '#203523' : undefined }] } : undefined);
    render();
    panel(4, 3, 'CPU');
    put(4, 3, '╭─────────╮');
    buffer.color = 0xb1e969;
    assert.deepEqual(render(), []);
    assert.equal(captures.length, 0);
    drag = false;
    panel(4, 3, 'CPU');
    assert.ok(render().some(op => op[0] === 'stroke'));
    drag = true;
    assert.deepEqual(render(4, 4), []);
    assert.equal(captures.length, 4);
});

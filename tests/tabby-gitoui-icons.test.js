'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { withGitouiIcons } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/gitoui-icons');

test('Gitoui marker strokes are scoped to the visible workspace and restore the native renderer', () => {
    const fills = [], strokes = [];
    let glyph;
    let native = 0, icons = 0, header = ' ~/project    ◆ gitoui ';
    const layer = { _drawChars() { native++; },
        _ctx: { save() {}, restore() { icons++; }, translate() {}, scale() {}, beginPath() {},
            moveTo() {}, lineTo() {}, bezierCurveTo() {}, closePath() {}, arc() {},
            fill() { fills.push(glyph); }, stroke() { strokes.push(glyph); } } };
    const original = layer._drawChars;
    const term = { buffer: { active: { type: 'alternate', viewportY: 0,
        getLine: y => ({ translateToString: () => y ? '' : header, getCell: () => ({ getChars: () => ' ' }) }) } } };
    const dims = { device: { cell: { width: 10, height: 23 } }, css: { cell: { height: 18 } } };
    const render = () => {
        for (glyph of '󰅣X') {
            layer._drawChars({ getChars: () => glyph, isBold: () => true, isInverse: () => false,
                isInvisible: () => false, isFgRGB: () => true, getFgColor: () => 0xb1e969 }, 3, 2);
        }
    };
    withGitouiIcons(term, layer, dims, render);
    assert.deepEqual([native, icons], [2, 7]);
    assert.deepEqual(fills, ['']);
    assert.deepEqual(strokes.slice(0, 2), ['', '󰅣']);
    header = 'editor';
    withGitouiIcons(term, layer, dims, render);
    assert.deepEqual([native, icons], [11, 7]);
    assert.equal(layer._drawChars, original);
});

test('Gitoui uses matching shallow corners only on the selected commit', () => {
    for (const scale of [1, 1.25, 2]) {
        const boxes = [], clears = [];
        const rgb = 0x293322;
        let native = 0;
        const ctx = { save() {}, restore() {}, beginPath() {}, fill() {}, rect() {},
            roundRect(...args) { boxes.push(args); },
            clip(rule) { assert.equal(rule, 'evenodd'); },
            clearRect(...args) { clears.push(args); } };
        const layer = { _alpha: true, _ctx: ctx, _drawChars() { native++; } };
        const glyph = (text, bg) => ({ getChars: () => text, isFgRGB: () => true, getFgColor: () => rgb,
            isBgRGB: () => bg !== undefined, getBgColor: () => bg, isBold: () => text === '',
            isInverse: () => false, isInvisible: () => false });
        const cells = [glyph(''), glyph('', rgb), glyph(' ', rgb), glyph('F', 0x232d20),
            glyph('x', rgb), glyph(' ', rgb), glyph('│'), glyph(''), glyph(' ')];
        const term = { cols: cells.length, buffer: { active: { type: 'alternate', viewportY: 0,
            getLine: () => ({ translateToString: () => '◆ gitoui ', getCell: i => cells[i] }) } } };
        const width = Math.round(10 * scale), height = Math.round(24 * scale);
        const dims = { device: { cell: { width, height } }, css: { cell: { height: 24 } } };
        withGitouiIcons(term, layer, dims, () => {
            layer._drawChars(cells[0], 0, 1);
            layer._drawChars(cells[7], 7, 1);
        });
        const r = Math.round(3 * height / 24);
        assert.deepEqual(boxes, [[0, height, width, height, [r, 0, 0, r]],
            [5 * width, height, width, height, [0, r, r, 0]]]);
        assert.deepEqual(clears, [[5 * width, height, width, height]]);
        assert.equal(native, 1);
        // A menu corner interrupting the same selection must not round
        // off the last space before the top stroke.
        cells[6] = glyph('┌', 0x18212a);
        boxes.length = clears.length = 0;
        withGitouiIcons(term, layer, dims, () => layer._drawChars(cells[0], 0, 1));
        assert.deepEqual(boxes, [[0, height, width, height, [r, 0, 0, r]]]);
        assert.deepEqual(clears, []);
    }
});

test('bookmarks and the history triangle follow the text center at different scales', () => {
    for (const scale of [1, 1.25, 2]) {
        const centers = [];
        const triangle = [];
        const ctx = { save() {}, restore() {}, beginPath() { triangle.length = 0; }, closePath() {}, stroke() {},
            fill() { assert.deepEqual(triangle, [[-3, -3.5], [3, 0], [-3, 3.5]]); },
            translate(x, y) { centers.push([x, y]); }, scale() {},
            moveTo(x, y) { triangle.push([x, y]); }, lineTo(x, y) { triangle.push([x, y]); },
            measureText() {
                assert.equal(this.textBaseline, 'ideographic');
                return { actualBoundingBoxDescent: 0, actualBoundingBoxAscent: (this.font === 'bold' ? 14 : 15) * scale };
            } };
        const layer = { _ctx: ctx, _deviceCharTop: 5 * scale, _deviceCharHeight: 18 * scale,
            _getFont: bold => bold ? 'bold' : 'regular', _drawChars() { assert.fail(); } };
        const term = { buffer: { active: { type: 'alternate', viewportY: 0,
            getLine: y => ({ translateToString: () => y ? '' : '◆ gitoui',
                getCell: col => ({ getChars: () => col === (y === 1 ? 5 : 6) ? 'v' : ' ', isBold: () => y === 1 }) }) } } };
        const cell = { getChars: () => '', isBold: () => true, isFgRGB: () => true, getFgColor: () => 0xd7c183,
            isInverse: () => false, isInvisible: () => false };
        const dims = { device: { cell: { width: 8 * scale, height: 28 * scale } }, css: { cell: { height: 28 } } };
        withGitouiIcons(term, layer, dims, () => {
            layer._drawChars(cell, 3, 1);
            layer._drawChars(cell, 3, 2);
            layer._drawChars({ ...cell, getChars: () => '▸' }, 3, 3);
        });
        assert.deepEqual(centers, [[28 * scale, 44 * scale], [28 * scale, 71.5 * scale],
            [28 * scale, 100 * scale]]);
    }
});

test('Comparison uses half-opacity teal only in Gitoui on transparent Canvas', () => {
    let text = '◆ gitoui', saved;
    const fills = [];
    const ctx = { fillStyle: '#2d7870', save() { saved = this.fillStyle; },
        restore() { this.fillStyle = saved; } };
    const layer = { _ctx: ctx, _alpha: true, _fillCells() { fills.push(ctx.fillStyle); } };
    const original = layer._fillCells;
    const term = { rows: 1, buffer: { active: { type: 'alternate', viewportY: 0,
        getLine: () => ({ translateToString: () => text, getCell: () => ({
            isBgRGB: () => true, getBgColor: () => 0x2d7870, isInverse: () => false }) }) } } };
    const dims = { device: { cell: { width: 8, height: 25 } }, css: { cell: { height: 25 } } };
    const render = () => withGitouiIcons(term, layer, dims, () => layer._fillCells(0, 0, 12, 1));
    render();
    text = ' Comparison: ';
    render();
    text = 'unrelated';
    render();
    layer._alpha = false;
    text = '◆ gitoui';
    render();
    assert.deepEqual(fills, ['rgba(66, 217, 200, 0.5)', 'rgba(66, 217, 200, 0.5)', '#2d7870', '#2d7870']);
    assert.equal(layer._fillCells, original);
});

test('commit badges centre visible ink with equal padding and keep the next cell intact', () => {
    for (const scale of [1, 1.25, 2]) {
        for (const name of ['FEAT', 'FIX', 'REFACTOR', 'UI', 'MERGE']) {
            const w = Math.round(8 * scale), h = Math.round(25 * scale);
            const above = 11 * scale, below = scale;
            const boxes = [], text = [], cleared = [], native = [], clips = [];
            const ctx = {
                save() {}, restore() {}, beginPath() {}, fill() {}, fillRect() {},
                rect(...args) { this.bounds = args; },
                clip() { clips.push(this.bounds); },
                clearRect(...args) { cleared.push(args); },
                roundRect(...args) { boxes.push(args); },
                measureText(label) {
                    assert.ok(name.startsWith(label));
                    assert.equal(this.font, 'bold');
                    return { actualBoundingBoxAscent: above, actualBoundingBoxDescent: below };
                },
                fillText(...args) { text.push(args); },
            };
            const layer = { _ctx: ctx, _alpha: true, _getFont: bold => bold ? 'bold' : 'regular',
                _drawChars(cell) { native.push(cell.getChars()); } };
            const cells = [...('' + name + 'X')].map((char, i) => {
                const body = i > 0 && i <= name.length;
                return { getChars: () => char, isFgRGB: () => true, getFgColor: () => body ? 0x151a17 : 0xff8b82,
                    isBgRGB: () => body || scale === 2, getBgColor: () => body ? 0xff8b82 : 0x293322,
                    isBold: () => body, isInvisible: () => false, isInverse: () => false };
            });
            const term = { buffer: { active: { type: 'alternate', viewportY: 0,
                getLine: y => ({ translateToString: () => y ? '' : '◆ gitoui', getCell: i => cells[i] }) } } };
            const dims = { device: { cell: { width: w, height: h } }, css: { cell: { height: 23 } } };
            const draw = () => cells.forEach((cell, i) => layer._drawChars(cell, i, 1));
            withGitouiIcons(term, layer, dims, draw);
            assert.deepEqual(native, ['X']);
            assert.deepEqual(cleared, [[w, h, w * name.length, h]]);
            const [x, y, width, height, radius] = boxes[0];
            const [label, center, baseline] = text[0];
            assert.equal(label, name);
            assert.equal(center, x + width / 2);
            const inset = Math.round(h * 0.08);
            assert.deepEqual([y, height, radius], [h + inset, h - 2 * inset, Math.min(height * 0.18, w * 0.42)]);
            assert.equal(baseline - above - y, y + height - baseline - below);

            // A tmux menu can replace just the right cap. Keep its border native.
            const cap = cells[name.length + 1];
            cells[name.length + 1] = { getChars: () => '│', isFgRGB: () => false };
            native.length = 0;
            withGitouiIcons(term, layer, dims, draw);
            assert.deepEqual(native, ['│', 'X']);
            assert.deepEqual(cleared[1], cleared[0]);
            assert.deepEqual(clips, [[x, h, width - w, h]]);
            assert.deepEqual(boxes[1], boxes[0]);
            assert.deepEqual(text[1], text[0]);

            // Closing the menu restores the original width.
            cells[name.length + 1] = cap;
            native.length = 0;
            withGitouiIcons(term, layer, dims, draw);
            assert.deepEqual(boxes[2], boxes[0]);
            assert.equal(clips.length, 1);
            assert.deepEqual(native, ['X']);

            // A missing cap without a border is still an unrecognised span.
            cells.splice(name.length + 1, 1);
            native.length = 0;
            withGitouiIcons(term, layer, dims, draw);
            assert.equal(native.join(''), '' + name + 'X');
            assert.equal(boxes.length, 3);

            // A menu crossing the letters must not restore full-height ANSI fill.
            cells.splice(name.length, 1, { getChars: () => '├' });
            native.length = 0;
            withGitouiIcons(term, layer, dims, draw);
            assert.deepEqual(native, ['├', 'X']);
            assert.deepEqual(clips[1], [x, h, name.length * w, h]);
            assert.deepEqual(boxes[3], [x, y, width - w, height, radius]);
            assert.deepEqual(text[3], [name.slice(0, -1), center - w / 2, baseline, width - 2 * w]);
        }
    }
});

test('weekday labels, heatmap and counts move together without shifting rules or adjacent panes', () => {
    const dims = { device: { cell: { width: 8, height: 25 } }, css: { cell: { height: 25 } } };
    const stack = [], offsets = [], boxes = [];
    let dy = 0;
    const ctx = { save() { stack.push(dy); }, restore() { dy = stack.pop(); }, translate(x, y) { dy += y; },
        fillRect(x, y, w, h) { boxes.push([this.fillStyle, x, y + dy, w, h]); } };
    const layer = { _ctx: ctx, _drawChars() { offsets.push(dy); } };
    const heading = { translateToString: (_, start, end) =>
        start === undefined || (start === 11 && end === 21) ? '按星期提交' : '' };
    for (const [i, day] of [...'一二三四五六日'].entries()) {
        const cells = [...('周 ' + day + '   \u{f0764} │  ─         3 │X')].map(c => ({
            getChars: () => c, isFgRGB: () => true, getFgColor: () => 0xf3b849,
            isInverse: () => false, isInvisible: () => false,
        }));
        const line = { length: cells.length, getCell: x => cells[x] };
        const term = { buffer: { active: { type: 'alternate', viewportY: 4,
            getLine: y => y === 5 ? heading : line } } };
        offsets.length = 0;
        withGitouiIcons(term, layer, dims, () => {
            for (const x of [0, 2, 6, 8, 11, 21, 23, 24]) layer._drawChars(cells[x], x, i + 2);
        });
        const shift = [6, 4, 2, 0, -2, -4, -6][i];
        assert.deepEqual(offsets, [shift, shift, 0, shift, shift, 0, 0]);
        const box = ['#f3b849', 48, (i + 2) * 25 + 9 + shift, 8, 8];
        assert.deepEqual(boxes.pop(), box);
        withGitouiIcons(term, layer, dims, () => layer._drawChars(cells[6], 6, i + 2));
        assert.deepEqual(boxes.pop(), box);

        // Without the chart, only alternating rows have a weekday label.
        cells[0] = { getChars: () => '│' };
        cells[2] = { getChars: () => i % 2 ? ' ' : day };
        term.buffer.active.getLine = y => y === 4 ? { translateToString: () => ' H 全部历史 ' } :
            y === i + 6 ? line : y === 6 ? { getCell: () => ({ getChars: () => '一' }) } : undefined;
        withGitouiIcons(term, layer, dims, () => layer._drawChars(cells[6], 6, i + 2));
        assert.deepEqual(boxes.pop(), box);
    }
});

test('weekday bars thicken only the coloured run beneath the matching heading', () => {
    for (const height of [18, 23, 36]) {
        const boxes = [], native = [];
        const ctx = { save() {}, restore() {}, fillRect(...args) { boxes.push([this.fillStyle, ...args]); } };
        const layer = { _ctx: ctx, _drawChars(cell, x) { native.push(x); } };
        const dims = { device: { cell: { width: 9, height } }, css: { cell: { height: 18 } } };
        const cells = [...'│  ━━━──  3'].map(char => ({
            getChars: () => char, isBold: () => char === '━', isFgRGB: () => true,
            getFgColor: () => 0xf3b849, isInverse: () => false, isInvisible: () => false,
        }));
        const term = { buffer: { active: { type: 'alternate', viewportY: 4, getLine: y => ({
            length: cells.length, getCell: x => cells[x],
            translateToString: (_, start, end) => y === 5 && start === 3 && end === 13 ? '按星期提交' : '',
        }) } } };
        const draw = row => cells.forEach((cell, x) => layer._drawChars(cell, x, row));
        withGitouiIcons(term, layer, dims, () => draw(8));
        const h = Math.round(height * 0.36);
        assert.deepEqual(boxes, [['#f3b849', 27, 8 * height + Math.round((height - h) / 2), 27, h]]);
        assert.deepEqual(native, [0, 1, 2, 6, 7, 8, 9, 10]);
        native.length = 0;
        withGitouiIcons(term, layer, dims, () => draw(9));
        assert.equal(native.length, cells.length);
        assert.equal(boxes.length, 1);
    }
});

test('inline branch and tag badges align with FEAT and preserve reference gaps', () => {
    for (const scale of [1, 1.25, 2]) {
        const w = Math.round(8 * scale), h = Math.round(25 * scale);
        const boxes = [], labels = [], native = [], strokes = [], cells = [], clips = [], fills = [];
        const ctx = { save() {}, restore() {}, beginPath() {}, closePath() {}, fill() {}, clip() {},
            rect(...args) { clips.push(args); }, clearRect() {}, fillRect(...args) { fills.push(args); }, translate() {}, scale() {}, arc() {},
            moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, stroke() { strokes.push([this.strokeStyle, this.globalAlpha]); },
            roundRect(...args) { boxes.push(args); },
            measureText(name) {
                return { actualBoundingBoxAscent: 10 * scale,
                    actualBoundingBoxDescent: (name.includes('origin') ? 4 : 2) * scale };
            },
            fillText(text, x, y) { labels.push([text, this.font, this.fillStyle, y, x, this.textAlign]); } };
        const layer = { _ctx: ctx, _alpha: true, _getFont: bold => bold ? 'bold' : 'regular',
            _drawChars(cell) { native.push(cell.getChars()); } };
        function add(str, fg, bg, hover = false) {
            for (const char of str) {
                const width = char === '中' ? 2 : 1;
                const cell = { getChars: () => char, getWidth: () => width, isBold: () => true,
                    isFgRGB: () => true, getFgColor: () => fg, isBgRGB: () => bg !== undefined,
                    getBgColor: () => bg, isInvisible: () => false, isInverse: () => false,
                    isUnderline: () => hover };
                cells.push(cell);
                if (width === 2) cells.push({ getWidth: () => 0, getChars: () => '' });
            }
        }
        add('  main  ', 0x7ccbff, 0x293322);
        add(' ⎇ origin/中…  ', 0x3e6680);
        add('  v1.0  ', 0xd7c183, undefined, true);
        add('', 0xb1e969);
        add('FEAT', 0x151a17, 0xb1e969);
        add('', 0xb1e969);
        add(' X', 0xdce5d3);
        const term = { cols: cells.length, buffer: { active: { type: 'alternate', viewportY: 0,
            getLine: y => ({ translateToString: () => y ? '' : '◆ gitoui', getCell: i => cells[i] }) } } };
        const dims = { device: { cell: { width: w, height: h } }, css: { cell: { height: 25 } } };
        const draw = () => cells.forEach((cell, i) => { if (cell.getWidth()) layer._drawChars(cell, i, 1); });
        withGitouiIcons(term, layer, dims, draw);
        assert.deepEqual(labels.map(l => l.slice(0, 3)), [
            ['main', 'bold', '#7ccbff'], ['origin/中…', 'regular', '#929aa3'],
            ['v1.0', 'regular', '#d7c183'], ['FEAT', 'bold', '#151a17']]);
        assert.equal(new Set(labels.map(l => l[3])).size, 1);
        assert.deepEqual(strokes.filter((_, i) => i % 2 === 0), [
            ['#7ccbff', 0.30], ['#393f45', 0.36], ['#d7c183', 0.44]]);
        assert.equal(boxes.length, 4);
        // Only icon panels get a fill. The selected row must show through.
        assert.deepEqual(fills, boxes.slice(0, 3).map(([x, y, , height]) =>
            [x, y, Math.round(Math.min(2.5 * w, height)), height]));
        for (const [, top, , height, radius] of boxes)
            assert.deepEqual([top, height, radius], [boxes[3][1], boxes[3][3], boxes[3][4]]);
        for (const i of [0, 1, 2]) {
            const [x, , width, height] = boxes[i];
            assert.equal(x + width + w, boxes[i + 1][0]);
            const split = Math.round(Math.min(2.5 * w, height));
            assert.equal(labels[i][4], x + (width + split) / 2);
            assert.equal(labels[i][5], 'center');
        }
        assert.equal(native.join('').trim(), 'X');

        // Cover the end of the first name with a menu. Its edge stays native.
        const original = cells[6];
        cells[6] = { ...original, getChars: () => '│', getFgColor: () => 0x48533e };
        labels.length = native.length = 0;
        withGitouiIcons(term, layer, dims, draw);
        assert.deepEqual(clips, [[0, boxes[0][1], 6 * w, boxes[0][3]]]);
        assert.equal(labels[0][0], 'mai');
        assert.match(native.join(''), /│/);
        cells[6] = original;

        // A search match has a separate background and must remain visible.
        cells[4].getBgColor = () => 0xffaa00;
        labels.length = native.length = 0;
        withGitouiIcons(term, layer, dims, draw);
        assert.equal(labels.length, 3);
        assert.match(native.join(''), / main/);
    }
});

test('References and Checkout share the badge icons and keep provider outlines inside the icon cells', () => {
    for (const scale of [1, 1.25, 2]) {
        const w = Math.round(8 * scale), h = Math.round(25 * scale);
        const centers = [], paths = [], native = [];
        const ctx = { save() {}, restore() {}, beginPath() {}, clip() {}, closePath() {}, fill() {},
            translate(...xy) { centers.push(xy); }, scale() {}, moveTo() {}, lineTo() {},
            fillRect() { assert.fail('Reference icons must leave the row background intact'); },
            stroke() { assert.equal(this.strokeStyle, '#7ccbff'); paths.push(this.strokeStyle); },
            quadraticCurveTo() { paths.push('curve'); }, bezierCurveTo() { paths.push('fork'); },
            arc() { paths.push('circle'); } };
        const layer = { _ctx: ctx, _drawChars(cell) { native.push(cell.getChars()); } };
        const rows = ['⠇ gitoui', '│    main', '│  ⎇  topic', '│    v1.0',
            '│    upstream/main', '│   origin/topic', '     unrelated'];
        const term = { cols: 40, buffer: { active: { type: 'alternate', viewportY: 0,
            getLine: y => ({ translateToString: () => rows[y], getCell: x => ({
                getChars: () => [...rows[y]][x], isBold: () => true, isFgRGB: () => true,
                getFgColor: () => 0x7ccbff, isInvisible: () => false, isInverse: () => false,
            }) }) } } };
        const dims = { device: { cell: { width: w, height: h } }, css: { cell: { height: 25 } } };
        const shapes = [];
        withGitouiIcons(term, layer, dims, () => {
            for (let row = 1; row < rows.length; row++) {
                const x = row === 5 ? 2 : 3;
                layer._drawChars(term.buffer.active.getLine(row).getCell(x), x, row);
                shapes.push(paths.splice(0));
            }
        });
        assert.deepEqual(native, ['']);
        assert.deepEqual(shapes[0], shapes[1]);
        assert.equal(new Set(shapes.slice(1, 5).map(String)).size, 4);
        assert.equal(centers.length, 5);
        centers.forEach(([x, y], i) => {
            const col = i === 4 ? 2 : 3;
            assert.deepEqual([x, y], [(col + 0.5) * w, (i + 1.5) * h]);
        });
    }
});

test('Gitoui status arrows share a stroke, follow the text baseline and stay scoped', () => {
    const rows = ['  main   10   0   ◆ gitoui', ' HEAD  ⎇ main   10   2', ' other  2'];
    const strokes = [], native = [];
    let angle, center;
    const ctx = { save() {}, restore() {}, scale() {}, beginPath() {}, moveTo() {}, lineTo() {},
        translate(x, y) { center = y; angle = 0; }, rotate(a) { angle = a; },
        measureText: () => ({ actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 0 }),
        stroke() { strokes.push([angle, center, this.lineWidth]); } };
    const layer = { _ctx: ctx, _getFont: () => '14px monospace', _deviceCharTop: 1, _deviceCharHeight: 16,
        _drawChars(cell) { native.push(cell.getChars()); } };
    const getLine = y => ({ translateToString: () => rows[y],
        getCell: x => ({ getChars: () => rows[y][x], isBold: () => rows[y][x] === '',
            isFgRGB: () => true, getFgColor: () => 0x67eacf, isInverse: () => false, isInvisible: () => false }) });
    const term = { buffer: { active: { type: 'alternate', viewportY: 0, getLine } } };
    const dims = { device: { cell: { width: 8, height: 24 } }, css: { cell: { height: 24 } } };
    withGitouiIcons(term, layer, dims, () => {
        rows.forEach((row, y) => {
            for (const match of row.matchAll(/[]/g))
                layer._drawChars(getLine(y).getCell(match.index), match.index, y);
        });
    });
    assert.deepEqual(strokes.map(([a, y]) => [a, y]),
        [[0, 11], [Math.PI, 11], [Math.PI / 2, 35], [0, 35], [Math.PI, 35]]);
    assert.equal(new Set(strokes.map(s => s[2])).size, 1);
    assert.deepEqual(native, ['']);
});

test('Context menu icons use the References scale, stroke and centre only in Gitoui gutters', () => {
    const icons = [...'↶⇄↩↑↓✓'];
    for (const scale of [1, 1.25, 1.5, 2]) {
        const w = Math.round(9 * scale), h = Math.round(24 * scale);
        const sizes = [], centres = [], strokes = [], native = [];
        const ctx = {
            save() {}, restore() {}, beginPath() {}, closePath() {}, arc() {}, roundRect() {},
            moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, fill() {},
            scale(x, y) { sizes.push([x, y]); },
            translate(x, y) { centres.push([x, y]); },
            stroke() { strokes.push([this.lineWidth, this.strokeStyle]); },
        };
        const layer = { _ctx: ctx, _drawChars(cell) { native.push(cell.getChars()); } };
        const rows = ['◆ gitoui', '│  ⎇  topic', ...icons.map(c => ' │ ' + c + '  操作'), '   ↑  outside'];
        const buffer = { type: 'alternate', viewportY: 0, getLine: y => ({
            translateToString: () => rows[y],
            getCell: x => ({ getChars: () => [...rows[y]][x], isBold: () => true,
                isFgRGB: () => true, getFgColor: () => 0x85e6bd,
                isInvisible: () => false, isInverse: () => false }),
        }) };
        const term = { cols: 80, buffer: { active: buffer } };
        const dims = { device: { cell: { width: w, height: h } }, css: { cell: { height: 24 } } };
        const draw = () => rows.slice(1).forEach((_, i) =>
            layer._drawChars(buffer.getLine(i + 1).getCell(3), 3, i + 1));
        withGitouiIcons(term, layer, dims, draw);
        assert.deepEqual(native, ['↑']);
        assert.equal(strokes.length, icons.length + 1);
        for (let i = 1; i <= icons.length; i++) {
            assert.deepEqual(sizes[i], sizes[0]);
            assert.deepEqual(strokes[i], strokes[0]);
            assert.deepEqual(centres[i], [3.5 * w, (i + 1.5) * h]);
        }
        rows[0] = 'shell';
        withGitouiIcons(term, layer, dims, draw);
        assert.equal(native.length, rows.length);
    }
});

test('Gitoui centers top and bottom rules like tmux, including partial repaints', () => {
    for (const scale of [1, 1.25, 2]) {
        const w = Math.round(9 * scale), h = Math.round(24 * scale), t = Math.round(scale);
        const rows = ['◆ gitoui', ' ┌──▲─┐', ' │ Git│', ' ├────┤', ' │Zoom│', ' └────┘'];
        const cell = (x, y) => {
            const ch = rows[y][x];
            return { getChars: () => ch, isInverse: () => false, isInvisible: () => false,
                isFgRGB: () => true, getFgColor: () => ch === '▲' ? 0xb1e969 : 0x48533e,
                isBgRGB: () => x > 0 && y > 0, getBgColor: () => 0x18212a };
        };
        const term = { rows: rows.length, cols: 8, buffer: { active: {
            type: 'alternate', viewportY: 0, getLine: y => ({
                translateToString: () => rows[y], getCell: x => cell(x, y),
            }),
        } } };
        const dims = { device: { cell: { width: w, height: h } }, css: { cell: { height: 24 } } };
        const fills = [], native = [];
        const layer = { _ctx: { save() {}, restore() {}, fillRect(...args) { fills.push(args); } },
            _drawChars(c) { native.push(c.getChars()); } };
        const paint = (x, y) => withGitouiIcons(term, layer, dims, () => layer._drawChars(cell(x, y), x, y));
        paint(1, 1);
        paint(6, 5);
        paint(1, 2);
        paint(6, 4);
        paint(4, 1);
        paint(1, 3);
        paint(2, 1);
        paint(2, 5);
        const mid = Math.floor((h - t) / 2);
        assert.deepEqual(fills, [
            [w, h+mid, t, h-mid], [w, h+mid, w, t],
            [7*w-t, 5*h, t, mid+t], [6*w, 5*h+mid, w, t],
            [w, 2*h, t, h], [7*w-t, 4*h, t, h],
            [w, 3*h, t, h], [w, 3*h+mid, w, t],
            [2*w, h+mid, w, t], [2*w, 5*h+mid, w, t],
        ]);
        rows[1] = ' ┌ sh ┐';
        paint(1, 1);
        rows[1] = ' ┌────┐';
        rows[0] = 'editor';
        paint(6, 4);
        assert.deepEqual(native, ['▲', '┌', '│']);
    }
});

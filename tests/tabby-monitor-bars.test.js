'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { withMonitorBars } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/monitor-bars');

test('filled and empty meters share a centerline and leave a gap at each scale', () => {
    for (const scale of [1, 1.25, 1.5, 2]) {
        const width = Math.round(8 * scale), height = Math.round(25 * scale);
        const lines = ['╭─ CPU  ·  核心概览 ─╮', '', '╰'];
        const term = { rows: 4, cols: 30, buffer: { active: { viewportY: 0, type: 'alternate',
            getLine: y => ({ translateToString: () => lines[y], getCell: x => ({ getChars: () => lines[y]?.[x] }) }) } } };
        const paths = [];
        let native = 0;
        const layer = { _drawChars() { native++; }, _themeService: { colors: { foreground: { css: '#cacaca' } } },
            _ctx: { save() { this.globalAlpha = 1; }, restore() {}, beginPath() { this.points = []; },
                moveTo(x,y) { this.points.push([x,y]); }, lineTo(x,y) { this.points.push([x,y]); }, closePath() {},
                fill(rule) { assert.equal(rule, 'evenodd'); paths.push([this.globalAlpha, this.points]); } } };
        const dims = { device: { cell: { width, height } }, css: { cell: { height: 25 } } };
        withMonitorBars(term, layer, dims, () => {
            for (const [col, glyph] of [[1,'▰'], [2,'▱'], [3,'▱'], [22,'▱'], [4,'█']]) {
                layer._drawChars({ getChars: () => glyph, isInverse: () => false, isInvisible: () => false,
                    getFgColor: () => 0x85e6bd, isFgRGB: () => true }, col, 1);
            }
        });
        assert.equal(native, 2);
        assert.deepEqual(paths.map(p => p[0]), [1, 0.20, 0.20]);
        const outer = paths[0][1];
        const gap = paths[1][1][0][0] - outer[1][0];
        assert.ok(gap / scale > 2.3 && gap / scale < 2.5);
        assert.ok(Math.abs((outer[2][1] - outer[0][1]) / scale - 5.52) < 0.01);
        for (const [i, [,points]] of paths.entries()) {
            assert.equal(points.length, i ? 8 : 4);
            for (const [x] of points) assert.ok(x > (i + 1) * width && x < (i + 2) * width);
            assert.equal((points[0][1] + points[2][1]) / 2, 1.5 * height);
            if (i) assert.deepEqual(points.slice(0, 4).map(p => p[1]), paths[0][1].map(p => p[1]));
        }
    }
});

test('Codex context meter has one square-ended track with pixel-aligned edges and fractional fill', () => {
    for (const scale of [1, 1.25, 1.5, 2]) {
        for (const used of [0, 1, 1234, 9999, 10000]) {
            const width = 8.4 * scale, height = 24.5 * scale;
            const lines = ['┌── Codex · 项目与会话 ' + '─'.repeat(48) + '┐',
                '│ 上下文 ≈ ' + Math.round(used / 100) + '%   ' + used + ' / 10,000',
                '│ ╺' + '━'.repeat(40) + '╸', '└'];
            const term = { rows: 4, cols: 80, buffer: { active: { viewportY: 0, type: 'alternate',
                getLine: y => ({ translateToString: (_, a, b) => lines[y]?.slice(a, b),
                    getCell: x => ({ getChars: () => lines[y]?.[x] }) }) } } };
            const paths = [], stops = [];
            let native = 0;
            const ctx = { save() {}, restore() {},
                fillRect(...args) { paths.push(args); },
                createLinearGradient() { return { addColorStop: (_, color) => stops.push(color) }; } };
            const layer = { _drawChars() { native++; }, _ctx: ctx };
            const dims = { device: { cell: { width, height } }, css: { cell: { height: 24.5 } } };
            const draw = () => {
                for (let i = 2; i <= 43; i++) layer._drawChars({ getChars: () => lines[2][i],
                    isInverse: () => false, isInvisible: () => false }, i, 2);
            };
            withMonitorBars(term, layer, dims, draw);
            assert.equal(native, 0);
            assert.equal(paths.length, used ? 2 : 1);
            const [x, y, length, h] = paths[0];
            assert.ok([x,y,length,h].every(Number.isInteger));
            assert.equal(paths[0].length, 4);
            if (used) {
                const fill = paths[1];
                assert.equal(fill[0], x);
                assert.equal(fill[1], y);
                assert.equal(fill[2], length * (used / 10000));
                assert.equal(fill[3], h);
                assert.equal(fill.length, 4);
                assert.equal(stops.length, 2);
            }
            lines[1] = 'unrelated';
            withMonitorBars(term, layer, dims, draw);
            assert.equal(native, 42);
        }
    }
});

test('Codex column joins meet both rules at odd and fractional cell sizes', () => {
    const lines = ['┌── Codex · 项目与会话 ' + '─'.repeat(60) + '┐', ...Array(24).fill(''), '└'];
    lines[6] = '─'.repeat(24) + '┬─';
    lines[20] = '─'.repeat(24) + '┴─';
    const term = { rows: lines.length, cols: 90, buffer: { active: { viewportY: 0, type: 'alternate',
        getLine: y => ({ translateToString: (_, a, b) => lines[y]?.slice(a, b),
            getCell: x => ({ getChars: () => lines[y]?.[x] }) }) } } };
    for (const [width, height] of [[8, 25], [9, 27], [10.5, 31.25], [16, 50]]) {
        const dims = { device: { cell: { width, height } }, css: { cell: { height: 25 } } };
        const paths = [], native = [];
        const layer = { _drawChars(cell) { native.push(cell.getChars()); }, _ctx: {
            save() {}, restore() {}, fillRect(...args) { paths.push(args); },
            createLinearGradient() { return { addColorStop() {} }; } } };
        const paint = (glyph, col, row) => withMonitorBars(term, layer, dims, () =>
            layer._drawChars({ getChars: () => glyph, isFgRGB: () => true, getFgColor: () => 0x48533e }, col, row));
        for (const [y, glyph, step] of [[6, '┬', 1], [20, '┴', -1]]) {
            paint('─', 23, y);
            paint(glyph, 24, y);
            paint('│', 24, y + step);
            const [left, across, stem, body] = paths.splice(0);
            assert.equal(left[0] + left[2], across[0]);
            assert.equal(left[1], across[1]);
            assert.equal(stem[0], body[0]);
            assert.equal(stem[2], across[3]);
            assert.equal(stem[2], body[2]);
            assert.equal(step > 0 ? stem[1] + stem[3] : body[1] + body[3], step > 0 ? body[1] : stem[1]);
            assert.equal(step > 0 ? across[1] + across[3] : stem[1] + stem[3], step > 0 ? stem[1] : across[1]);
        }
        paint('┬', 24, 12);
        assert.deepEqual(native, ['┬']);
    }
});

test('usage tiles shade a complete rectangle even on partial repaint, bars stay centered', () => {
    for (const title of ['MEM · 内存占用分析', 'DSK · 磁盘占用分析']) {
        const lines = ['┌── ' + title + ' ──────────┐', '', '   ▦  占用分布', '', '', '', '', '', '└'];
        const reads = new Set();
        let split = 10;
        const buffer = { type: 'alternate', viewportY: 0, getLine(y) {
            return {
                translateToString: (_, a, b) => lines[y]?.slice(a, b),
                getCell(x) {
                    reads.add(y);
                    return { getChars: () => lines[y]?.[x], isBgDefault: () => false,
                        getBgColor: () => x < split ? 23 : 24 };
                }
            };
        }};
        const term = { rows: lines.length, cols: 40, buffer: { active: buffer } };
        const rects = [], scales = [], stops = [];
        const ctx = { save() {}, restore() {}, translate() {},
            scale(...args) { scales.push(args); },
            createRadialGradient() { return { addColorStop(offset) { stops.push(offset); } }; },
            fillRect(...args) { rects.push(args); } };
        const background = () => {};
        const layer = { _ctx: ctx, _drawBackground: background, _drawChars: assert.fail };
        const dims = { device: { cell: { width: 8, height: 25 } }, css: { cell: { height: 25 } } };
        withMonitorBars(term, layer, dims, () => {
            layer._drawBackground(4, 4);
            layer._drawChars({ getChars: () => '━', isBold: () => true, isInvisible: () => false,
                isInverse: () => false, getFgColor: () => 0x85e6bd, isFgRGB: () => true }, 6, 1);
        });
        assert.equal(layer._drawBackground, background);
        assert.equal(scales.length, 2);
        assert.deepEqual(scales[0], [56, 75]);
        assert.equal(stops.length, 5);
        assert.deepEqual(rects[0], [0, 1 / 3, 1, 1 / 3]);
        assert.deepEqual(rects[2], [48, 36, 8, 4]);
        reads.clear();
        const repaint = (first, last) => withMonitorBars(term, layer, dims,
            () => layer._drawBackground(first, last));
        repaint(5, 5);
        assert.deepEqual([...reads], [5]);
        assert.equal(stops.length, 5);
        split = 12;
        repaint(3, 5);
        assert.deepEqual(scales.at(-2), [72, 75]);
        const count = rects.length;
        lines[0] = '';
        repaint(0, 8);
        assert.equal(rects.length, count);
        lines[0] = '┌── ' + title + ' ──────────┐';
        repaint(0, 8);
        assert.equal(rects.length, count + 2);
    }
});

test('MEM and DSK table meters use one continuous rounded track and proportional fill', () => {
    for (const ticks of [0, 1, 16, 33]) {
        const header = '┌── MEM · 内存占用分析'.padEnd(101, '─') + '┐';
        const row = ' '.repeat(56) + '━'.repeat(ticks) + '─'.repeat(33 - ticks) + '      50%';
        const lines = [header, '', '', '', '', row, '', '', '└'];
        const cell = glyph => ({ getChars: () => glyph, isInverse: () => false, isInvisible: () => false,
            getFgColor: () => 0x85e6bd, isFgRGB: () => true, isBold: () => glyph === '━' });
        const buffer = { type: 'alternate', viewportY: 0, getLine: y => ({
            translateToString: (_, a, b) => lines[y]?.slice(a, b),
            getCell: x => cell(lines[y]?.[x])
        }) };
        const term = { rows: lines.length, cols: 102, buffer: { active: buffer } };
        const paths = [];
        const ctx = { save() {}, restore() {}, beginPath() {}, fill() {},
            roundRect(...args) { paths.push(args); }, createRadialGradient: assert.fail,
            createLinearGradient() { return { addColorStop() {} }; } };
        const layer = { _ctx: ctx, _drawBackground() {}, _drawChars: assert.fail };
        const dims = { device: { cell: { width: 8, height: 25 } }, css: { cell: { height: 25 } } };
        withMonitorBars(term, layer, dims, () => {
            layer._drawBackground(0, 8);
            for (let i = 56; i < 89; i++) layer._drawChars(cell(row[i]), i, 5);
        });
        assert.deepEqual(paths[0], [448, 135, 264, 5, 2.5]);
        assert.equal(paths.length, ticks ? ticks === 1 ? 2 : 3 : 1);
        if (ticks) assert.deepEqual(paths[1], [448, 135, 8 * ticks, 5, 2.5]);
    }
});

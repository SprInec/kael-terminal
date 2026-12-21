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

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { splitPlan, borderPath, createOpening } =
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

test('a delayed prompt assembles once, only from inside the target pane', () => {
    let rendered, disposed = false, captures = 0, resumes = 0, text = '';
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
    const opening = createOpening(term, plan, box, () => { captures++; return {}; }, () => { resumes++; });
    assert(opening.advance(0));
    assert(opening.advance(401));
    assert(opening.waiting);
    assert.equal(captures, 0);
    rendered({ start: 0, end: 14 });
    assert.equal(resumes, 0);
    text = '项目 ❯';
    rendered({ start: 15, end: 16 });
    assert.equal(resumes, 1);
    assert(opening.advance(620));
    assert.equal(opening.ready, 620);
    rendered({ start: 15, end: 16 });
    assert(opening.advance(829));
    assert.equal(opening.advance(830), false);
    assert.equal(captures, 1);
    opening.dispose();
    assert(disposed);
    const blank = createOpening(term, plan, box, () => null);
    assert(blank.advance(1099));
    assert.equal(blank.advance(1100), false);
    blank.dispose();
});

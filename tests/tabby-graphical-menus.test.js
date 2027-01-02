'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    attachGraphicalMenus, menuModel, menuGeometry, hitRow, fitTitle,
} = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/graphical-menus');

function fixture() {
    const cells = new Map();
    const box = { left: 3, top: 2, right: 30, bottom: 6, start: 5, end: 10, menu: true,
        dividers: [4], behind: {} };
    const put = (y, x, text, fg = 0xdce5d3, bold = false) => {
        for (const ch of text) {
            const width = /\p{Script=Han}/u.test(ch) ? 2 : 1;
            cells.get(y)[x++] = { ch, width, fg, bold };
            if (width > 1) cells.get(y)[x++] = { width: 0 };
        }
    };
    for (let row = 2; row <= 6; row++) cells.set(row, []);
    put(2, 5, ' Test');
    put(3, 5, '复制 中文', 0xb1e969, true);
    put(3, 24, '(C-y)');
    put(5, 5, 'Move');
    const buffer = {
        viewportY: 0, getNullCell() {},
        getLine(y) {
            return {
                translateToString: (_, from, end) => cells.get(y).slice(from, end).map(c => c?.ch).join(''),
                getCell(x) {
                    const c = cells.get(y)[x] || {};
                    return {
                        getWidth: () => c.width ?? 1, getChars: () => c.ch || '',
                        isFgRGB: () => !!c.fg, getFgColor: () => c.fg,
                        isBgRGB: () => !c.missing, getBgColor: () => 0x18212a,
                        isInverse: () => false, isInvisible: () => false,
                        isBold: () => !!c.bold, isDim: () => false,
                    };
                },
            };
        },
    };
    const paints = [], fills = [], frames = new Map(), children = new Set();
    const ctx = {
        clearRect() {}, beginPath() {}, roundRect() {}, fill() { fills.push(this.fillStyle); }, stroke() {},
        fillRect() {}, clip() {}, save() {}, restore() {}, rect() {}, translate() {},
        rotate() {}, lineTo() {}, moveTo() {}, measureText: s => ({ width: s.length * 8 }),
        fillText: (...args) => paints.push(args),
    };
    const win = {
        performance: { now: () => 10 },
        requestAnimationFrame(fn) { frames.set(1, fn); return 1; },
        cancelAnimationFrame(id) { frames.delete(id); },
    };
    const screen = {
        ownerDocument: {
            defaultView: win, createElement() {
                return { style: {}, getContext: () => ctx, setAttribute() {}, remove() { children.delete(this); } };
            },
        },
        appendChild(node) { children.add(node); node.parentElement = this; },
        querySelector: () => undefined,
    };
    const report = e => ({ x: e.x, y: e.y, col: Math.floor(e.x / 8), row: Math.floor(e.y / 25) });
    const mouse = { getMouseReportCoords: report };
    const term = { cols: 40, rows: 16, buffer: { active: buffer }, _core: { screenElement: screen, _mouseService: mouse } };
    const layer = { _getFont: () => '14px monospace' };
    const dimensions = { css: { cell: { width: 8, height: 25 } } };
    const metrics = { w: 8, h: 25, stroke: 1, scale: 1, font: 14, needed: 174 };
    return { cells, box, put, term, screen, mouse, report, children, frames, paints, fills, layer, dimensions, metrics };
}

test('menu titles keep the deepest full components within the pixel budget', () => {
    const ctx = { measureText: s => ({ width: Array.from(s).reduce((n, c) =>
        n + (/\p{Mark}/u.test(c) ? 0 : /\p{Script=Han}/u.test(c) ? 16 : 8), 0) }) };
    const prefix = '2 · zsh · ';
    const fit = (s, limit) => fitTitle(ctx, prefix + s, ctx.measureText(prefix).width + limit);
    assert.equal(fit('/tmp/demo', 72), prefix + '/tmp/demo');
    assert.equal(fit('/a/very long directory/项目/src', 80), prefix + '…/项目/src');
    assert.equal(fit('…artial/worktrees/中文 项目', 88), prefix + '…/中文 项目');
    assert.equal(fit('/a/folder-écho', 40), prefix + '…écho');
    assert.equal(fitTitle(ctx, 'Move & Resize', 130), 'Move & Resize');
});

test('menu spacing adds 4px per item and adapts to short screens without shrinking hit targets separately', () => {
    const { box, term, metrics } = fixture();
    const model = menuModel(term, box);
    for (const [height, line] of [[350, 25], [89, 23], [85, 21]]) {
        const view = menuGeometry(box, model, metrics, { width: 320, top: 0, bottom: height });
        assert.equal(view.line, line);
        assert.deepEqual(view.rows.map(r => r.size), [line, 7, line]);
        assert.ok(view.height <= height);
    }
});

test('only the backdrop is translucent, even over Sixel', () => {
    for (const opacity of [undefined, 0.8, 1]) {
        const { box, term, layer, dimensions, metrics, screen, children, fills } = fixture();
        screen.querySelector = () => ({ className: 'xterm-image-layer' });
        const menu = attachGraphicalMenus(term, { menuOpacity: opacity });
        assert.ok(menu.show(layer, box, dimensions, metrics));
        assert.equal(fills[0], 'rgba(26,30,29,' + (opacity ?? 0.65) + ')');
        assert.match([...children][0].style.cssText, /backdrop-filter:blur\(7px\)/);
        assert.equal([...children][0].style.opacity, undefined);
        menu.dispose();
    }
});

test('Kael menu reads wide and empty cells, hotkeys and Gitoui icons from the terminal', () => {
    const { box, cells, put, term } = fixture();
    const menu = menuModel(term, box, { tmuxOverlay: true });
    assert.equal(menu.title, 'Test');
    assert.equal(menu.selected, 3);
    assert.equal(menu.rows[0].text, '复制 中文');
    assert.equal(menu.rows[0].shortcut, 'Ctrl+y');
    assert.equal(menu.rows[2].submenu, true);
    put(3, 5, '  复制提交信息', 0xb1e969, true);
    put(5, 5, 'Zoom', 0x778070);
    box.start = box.end;
    box.marker = 27;
    const git = menuModel(term, box, { tmuxOverlay: false });
    assert.equal(git.fromGit, true);
    assert.equal(git.below, true);
    assert.equal(git.rows[0].icon, '');
    assert.equal(git.rows[0].text, '复制提交信息');
    assert.equal(git.rows[2].disabled, true);
    cells.get(3)[5].missing = true;
    assert.equal(menuModel(term, box), undefined);
});

test('compact row hit testing excludes title, separators and padding at different device scales', () => {
    for (const scale of [1, 1.25, 2]) {
        const { box, term } = fixture();
        const metrics = { w: 8*scale, h: Math.round(25*scale), scale, font: 14*scale, needed: 174*scale };
        const limits = { width: 500*scale, top: 6*scale, bottom: 380*scale };
        const menu = menuModel(term, box);
        const layout = menuGeometry(box, menu, metrics, limits);
        const panel = { ...layout, box };
        const x = panel.x + 20*scale;
        assert.ok(panel.height < metrics.h*5);
        assert.equal(hitRow(panel, x, panel.y + 2), box.top);
        for (const [i, y] of [3, box.top, 5].entries()) {
            const row = panel.rows[i];
            assert.equal(hitRow(panel, x, panel.y + row.top + row.size/2), y);
        }
        assert.equal(hitRow(panel, x, panel.y + panel.height), undefined);
        assert.equal(hitRow(panel, panel.x, panel.y + panel.height - 10), box.top);
        const right = menuGeometry(box, menu, metrics, limits, { x: 10, width: 100, y: 35, item: 5 });
        assert.ok(right.x > 110);
        const left = menuGeometry(box, menu, metrics, limits,
            { x: limits.width - 105, width: 100, y: limits.bottom - 20, item: 10 });
        assert.ok(left.x + left.width < limits.width - 105);
        assert.equal(left.y + left.height, limits.bottom);
    }
});

test('a separate canvas maps hits to native rows and releases animations and mouse on close', () => {
    const { box, term, layer, dimensions, metrics, mouse, screen, children, frames, paints, put, report } = fixture();
    assert.equal(attachGraphicalMenus(term, { graphicalMenus: false }), undefined);
    const menu = attachGraphicalMenus(term);
    const show = () => menu.show(layer, box, dimensions, metrics, { tmuxOverlay: true });
    assert.equal(show(), true);
    const [canvas] = children;
    assert.equal(canvas.className, 'kael-graphical-menu');
    assert.match(canvas.style.cssText, /pointer-events:none/);
    const count = paints.length;
    assert.ok(paints.some(([t]) => t === 'Ctrl+y'));
    show();
    assert.equal(paints.length, count, 'unchanged content does not trigger another rasterization');
    const bottom = parseFloat(canvas.style.top) + parseFloat(canvas.style.height);
    const last = { x: parseFloat(canvas.style.left) + 18, y: bottom - 12 };
    assert.equal(mouse.getMouseReportCoords(last, screen).row, 5);
    assert.equal(mouse.getMouseReportCoords({ x: last.x, y: bottom + 2 }, screen).row, box.top);
    assert.deepEqual(mouse.getMouseReportCoords(last, {}), report(last));
    put(3, 5, '复制 中文');
    put(5, 5, 'Move', 0xb1e969, true);
    show();
    assert.equal(children.size, 1);
    assert.equal(frames.size, 1);
    menu.retain([]);
    assert.equal(children.size, 0);
    assert.equal(frames.size, 0);
    assert.deepEqual(mouse.getMouseReportCoords(last, screen), report(last));
    menu.dispose();
    assert.equal(mouse.getMouseReportCoords, report);
});

test('right clicks anchor the canvas in CSS pixels and flip near the lower right', () => {
    for (const [x, y] of [[41, 69], [310, 385]]) {
        const { term, box, layer, mouse, screen, children, dimensions, metrics, put } = fixture();
        const menu = attachGraphicalMenus(term);
        const scaled = { ...metrics, w: 16, h: 50, scale: 2 };
        const show = () => menu.show(layer, box, dimensions, scaled, { tmuxOverlay: true });
        mouse.getMouseReportCoords({ type: 'mousedown', button: 2, x, y }, screen);
        assert.ok(show());
        const [{ style }] = children;
        const left = parseFloat(style.left), top = parseFloat(style.top);
        assert.equal(left, x === 41 ? x : x - parseFloat(style.width));
        assert.equal(top, y === 69 ? y : y - parseFloat(style.height));
        const last = { x: left + 20, y: top + parseFloat(style.height) - 12 };
        assert.equal(mouse.getMouseReportCoords(last, screen).row, 5);
        put(5, 5, 'Move', 0xb1e969, true);
        show();
        assert.equal(parseFloat(style.left), left);
        assert.equal(parseFloat(style.top), top);
        menu.dispose();
    }
});

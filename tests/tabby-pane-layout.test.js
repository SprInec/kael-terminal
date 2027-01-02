'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseLayout, geometry, attachPaneLayout, paintViewport } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-layout');

const split = '1;100;30;4;9;0;9,1,1,49,27,0;3,52,1,47,13,0;5,52,15,47,13,0';
const dims = (width = 8, height = 25, scale = 1) => ({
    device: { cell: { width, height } }, css: { cell: { width: width / scale, height: height / scale } },
});

test('only a complete partition of the current client can create pane surfaces', () => {
    const layout = parseLayout(split, 100, 30);
    assert.deepEqual(layout.panes.map(p => p.id), [3, 5, 9]);
    assert.equal(layout.active, 9);
    const floats = parseLayout(split.replace(';0;', ';4;') + ';8,13,3,45,20,1;6,23,5,30,12,1', 100, 30);
    assert.deepEqual(floats.panes.map(p => p.id), [3, 5, 9, 8, 6]);
    for (const msg of [
        '0', split + ';', split + ';3,52,1,47,13,0', split + ';0,1,1,101,1,1',
        split.replace(';100;', ';99;'), split.replace(';30;', ';31;'), split.replace(';9;', ';12;'),
        split.replace('49,27', '49,26'), split.replace('52,15', '52,14'),
        split.replace('52,15', '53,15'), split.replace(';0;', ';4;'), split.replace(';0;', ';8;'),
        split.replace('1,1', '0,1'), split.replace('9,1', '-1,1'), split.replace(';4;', ';bad;'),
        split + ';1,2,2,3,4,1', split.replace('1;100', '2;100'), '1'.repeat(33000),
    ]) assert.equal(parseLayout(msg, 100, 30), undefined, msg.slice(0, 90));
});

test('tile rails own disjoint pixels, preserving a whole extra body row at each scale', () => {
    for (const [w, h, dpr] of [[8, 25, 1], [11, 33, 1.25], [16, 50, 2]]) {
        const layout = parseLayout(split, 100, 30);
        const { views, title, bottom, footer, extra, footerShift } = geometry(layout, dims(w, h, dpr));
        const [top, lower, left] = views;
        const stroke = Math.round(dpr), rail = stroke + Math.floor((w - stroke) / 2);
        const visibleGap = footer + stroke - (28 * h + rail);
        assert.equal(visibleGap, Math.round(6 * dpr) + Math.floor(w / 2));
        assert.equal(title + bottom, h);
        assert.equal(bottom, rail + Math.round(2 * dpr));
        assert.equal(top.y, bottom);
        assert.equal(left.x + left.w, top.x);
        assert.equal(left.h, 27 * h + title + bottom + extra);
        assert.equal(top.h + lower.h, left.h);
        assert.equal(top.y + top.h, lower.y);
        assert.equal(lower.y + lower.h, footer);
        assert.equal(footer + h - bottom - extra, 29 * h);
        assert.equal(footer + footerShift, 29 * h);
        assert.equal(top.x + top.w, 100 * w);
        assert.equal(lower.y + title, 15 * h);
    }
});

test('insufficient headroom or a tiny font caps only the outer gap', () => {
    const layout = parseLayout(split, 100, 30);
    const full = geometry(layout, dims());
    assert.equal(full.extra, 7);
    assert.equal(full.footerShift, 12);
    for (const available of [0, 1.5, 3, 6, 10]) {
        const reduced = geometry(layout, dims(), 6, available);
        assert.equal(reduced.extra, Math.min(Math.floor(available), 7));
        assert.deepEqual(reduced.views[0], full.views[0]);
        assert.equal(reduced.views[1].y, full.views[1].y);
        assert.equal(reduced.title, full.title);
    }
    const small = geometry(layout, dims(3, 6), 8);
    assert.equal(small.footerShift, 0);
    assert.equal(small.footer, 29 * 6);
    assert.ok(small.views.every(view => view.h > 0 && view.y + view.h <= small.footer));
});

test('status gap uses device pixels when the canvas height rounds up at 125%', () => {
    const metrics = dims(10, 32, 1.25);
    metrics.css.cell.height = 1101 / 43;
    const g = geometry(parseLayout(split, 100, 30), metrics, 6, 12, 1.25);
    assert.equal(g.footer + 1 - (28 * 32 + 5), 13);
});

function fakeCanvas() {
    const calls = [];
    const canvas = { calls, dataset: {}, style: {}, setAttribute() {}, remove() { this.removed = true; } };
    const ctx = { canvas, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
        translate(...a) { calls.push(['translate', ...a]); },
        drawImage(...a) { calls.push(['image', ...a]); },
        clearRect(...a) { calls.push(['clear', ...a]); } };
    canvas.getContext = () => ctx;
    return canvas;
}

function setup(resetEdges = () => {}, settings = {}, borders) {
    const frames = new Set(), timers = new Set(), nodes = [];
    const win = {
        requestAnimationFrame(fn) { frames.add(fn); return fn; },
        cancelAnimationFrame(fn) { frames.delete(fn); },
        setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    };
    const ownerDocument = { defaultView: win, createElement(tag) {
        if (tag !== 'div') return fakeCanvas();
        const children = [];
        return { ownerDocument, children, style: {}, setAttribute() {},
            appendChild(view) { if (view.dataset) nodes.push(view); children.push(view); },
            remove() { for (const view of children) view.remove(); } };
    } };
    const root = { ownerDocument, isConnected: true, parentElement: { clientHeight: 725 },
        style: { height: 'auto', overflow: 'visible', marginTop: '' } };
    const screen = { ownerDocument, style: { top: '', setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
        classList: { add() {}, remove() {} }, getBoundingClientRect: () => ({ top: 12 }),
        appendChild(node) { nodes.push(node); node.parentElement = this; }, insertBefore() {} };
    const live = fakeCanvas();
    live.style.visibility = 'visible';
    live.parentElement = screen;
    const caret = { style: { translate: '' } };
    screen.querySelectorAll = () => [caret];
    const original = (event, el) => event.clientY - el.getBoundingClientRect().top;
    const mouse = { getCoords: original, getMouseReportCoords: original };
    const handlers = {};
    const on = key => fn => { handlers[key] = fn; return { dispose: () => delete handlers[key] }; };
    const term = { element: root, cols: 100, rows: 30, onResize: on('resize'), onCursorMove: on('cursor'), refresh() {},
        parser: { registerOscHandler: (key, fn) => on(key)(fn) }, buffer: { active: { type: 'alternate', viewportY: 0, baseY: 0 },
            onBufferChange: on('buffer') }, _core: { screenElement: screen, _mouseService: mouse } };
    const fit = { proposeDimensions: () => ({ cols: 100, rows: 29 }), fit() {} };
    const layer = { _ctx: live.getContext(), _drawChars(cell, x, y) {
        this._ctx.canvas.calls.push(['glyph', cell, x, y]);
    }, _drawForeground(first, last) {
        for (let y = first; y <= last; y++) {
            this._drawChars('左', 3, y);
            this._drawChars('右', 52, y);
        }
    } };
    const panes = attachPaneLayout({ xterm: term, fitAddon: fit }, { _renderLayers: [layer] }, settings, resetEdges, borders);
    return { handlers, nodes, layer, panes, term, screen, root, fit, mouse, original, live, frames, timers };
}

test('pane tint is clipped independently of status popups and the footer across resizes', () => {
    for (const menuOpacity of [undefined, 0.4, 0]) {
        const { handlers, panes, layer, screen } = setup(undefined, { menuOpacity });
        const layers = [];
        screen.insertBefore = node => {
            layers.push(node);
            node.remove = () => layers.splice(layers.indexOf(node), 1);
        };
        handlers[7759](split);
        panes.prepare(layer, dims());
        const [backdrop, host] = layers;
        assert.equal(backdrop.className, 'kael-pane-backdrop');
        assert.equal(host.className, 'kael-pane-viewports');
        const [tint] = backdrop.children;
        assert.equal(backdrop.style.backgroundColor, undefined);
        assert.equal(backdrop.style.backdropFilter, undefined);
        assert.equal(tint.style.backgroundColor, 'rgba(26,30,29,' + (menuOpacity ?? 0.65) + ')');
        assert.equal(tint.style.backdropFilter, 'blur(7px)');
        const initial = tint.style.clipPath;
        assert.equal(initial, 'path("M413 19H795V347H413ZM413 366H795V697H413ZM5 19H403V697H5Z")');
        assert.equal(backdrop.style.pointerEvents, 'none');
        handlers[7759](split.replace(';0;', ';4;') + ';8,13,3,45,20,1');
        const g = panes.prepare(layer, dims(11, 32, 1.25));
        assert.equal(layers.length, 2);
        assert.notEqual(tint.style.clipPath, initial);
        assert.match(tint.style.clipPath, /M110\.4 .*H514\.4V585\.6H110\.4Z/);
        assert.equal(backdrop.style.width, g.width * g.sx + 'px');
        assert.equal(backdrop.style.top, g.bottom * g.sy + 'px');
        assert.equal(backdrop.style.height, (g.footer - g.bottom) * g.sy + 'px');
        panes.dispose();
        assert.equal(layers.length, 0);
    }
});

test('pane tint follows title strokes, survives occlusion and cuts a gap around floats', () => {
    let mode = 1;
    const borders = { revision: 1, frameAt: (x, y) => mode == null ? undefined :
        { mode, edges: [null, {}], floating: y === 2 } };
    const { handlers, panes, layer } = setup(undefined, {}, borders);
    handlers[7759](split);
    const clip = () => panes.prepare(layer, dims()).backdrop.children[0].style.clipPath;
    const titled = clip();
    assert.match(titled, /M413 10H795V347H413ZM413 360H795V697H413Z/);
    mode = undefined;
    borders.revision++;
    assert.equal(clip(), titled);
    mode = 0;
    borders.revision++;
    assert.match(clip(), /M413 19H795/);
    handlers[7759](split.replace(';0;', ';4;') + ';8,13,3,45,20,1');
    const floating = clip();
    // The tile stops at x=96, the float starts at x=101. Its right edge
    // ends at x=467 and the tile behind resumes at x=472.
    assert.match(floating, /M5 44H96V594H5Z/);
    assert.match(floating, /M472 44H795/);
    assert.match(floating, /M101 66H467V572H101Z/);
    panes.dispose();
});

test('opening menus over an existing float keeps the underlay and tracks actual popup panes separately', () => {
    let resets = 0;
    const { handlers, panes, layer } = setup(() => resets++);
    const floated = split.replace(';9;0;', ';6;4;') + ';6,15,4,58,16,1';
    const draw = msg => {
        handlers[7759](msg);
        return panes.prepare(layer, dims());
    };
    const old = draw(floated);
    assert.equal(resets, 1);
    for (const flags of [6, 6, 4, 6, 4]) {
        const frame = draw(floated.replace(';6;4;', ';6;' + flags + ';'));
        assert.equal(frame, old);
        assert.equal(frame.tmuxOverlay, flags === 6);
        assert.equal(frame.modal, undefined);
        assert.equal(resets, 1);
    }
    const popup = floated.replace(';6;4;', ';8;6;') + ';8,20,5,50,12,1';
    assert.equal(draw(popup).modal.id, 8);
    assert.equal(draw(popup.replace(',20,5,', ',21,6,')).modal.x, 21);
    assert.equal(draw(floated).modal, undefined);
    assert.equal(resets, 1);
    draw(floated.replace(',15,4,', ',16,4,'));
    assert.equal(resets, 2, 'a real float move still invalidates old pixels');
    panes.dispose();
});

test('xterm paints CJK directly in the right contexts, leaving undamaged panes alone', () => {
    const { handlers, nodes, layer, panes, live } = setup();
    handlers[7759](split);
    panes.prepare(layer, dims());
    const viewport = id => nodes.find(n => n.dataset.paneId === String(id));
    const native = layer._drawForeground;
    panes.render(layer, () => layer._drawForeground(15, 15));
    const glyphs = node => node.calls.filter(a => a[0] === 'glyph');
    assert.deepEqual(glyphs(viewport(9)), [['glyph', '左', 3, 15]]);
    assert.deepEqual(glyphs(viewport(5)), [['glyph', '右', 52, 15]]);
    assert.deepEqual(viewport(3).calls, []);
    assert.deepEqual(glyphs(live), []);
    assert.equal(layer._ctx.canvas, live);
    assert.equal(layer._drawForeground, native);
    assert.equal(viewport(9).dataset.active, 'true');
    handlers[7759](split.replace(';9;0;', ';5;2;'));
    panes.prepare(layer, dims());
    panes.render(layer, () => layer._drawForeground(12, 12));
    assert.deepEqual(glyphs(live), [['glyph', '左', 3, 12], ['glyph', '右', 52, 12]]);
    assert.equal(viewport(5).dataset.active, 'true');
    assert.equal(nodes.length, 4);
    handlers[7759]('1;100;30;4;5;1;5,1,1,98,27,0');
    panes.prepare(layer, dims());
    assert.equal(viewport(5).width, 800);
    assert.ok(viewport(3).removed && viewport(9).removed);
    assert.throws(() => panes.render(layer, () => { throw Error('cancel'); }), /cancel/);
    assert.equal(layer._drawForeground, native);
    panes.dispose();
    assert.ok(nodes.every(n => n.removed));
});

test('the local tab edge sets the visible gap, with no layout jump at a sub-row resize', () => {
    const { handlers, panes, layer, root, screen, fit, nodes } = setup();
    let headroom = 15;
    root.parentElement.closest = () => ({ getBoundingClientRect: () => ({ left: 400 }) });
    root.parentElement.getBoundingClientRect = () => ({ height: 725 + headroom });
    screen.getBoundingClientRect = () => ({ top: 30, left: 409 });
    handlers[7759](split);
    const bar = () => nodes.find(n => n.dataset.paneId === 'status');
    for (const space of [15, 4, 12]) {
        headroom = space;
        assert.equal(fit.proposeDimensions().rows, 30);
        const g = panes.prepare(layer, dims());
        assert.equal(g.extra, Math.min(10, space));
        const barTop = parseFloat(bar().style.top);
        assert.equal(barTop + 1 - (28 * 25 + 4), Math.min(13, space + 3));
        assert.equal(parseFloat(root.style.height) + parseFloat(root.style.marginTop), 725);
        assert.equal(parseFloat(root.style.marginTop) + parseFloat(screen.style.top) + barTop, 700);
        assert.equal(parseFloat(screen.style['--kael-footer-offset']), -g.footerShift);
        assert.equal(parseFloat(screen.style['--kael-footer-top']), barTop);
    }
    panes.dispose();
    assert.equal(root.style.marginTop, '');
    assert.equal(screen.style['--kael-footer-offset'], undefined);
    assert.equal(screen.style['--kael-footer-top'], undefined);
});

test('both mouse protocols, PTY resizing, fallback, detach and disposal are reversible', () => {
    const { handlers, panes, layer, root, screen, mouse, fit, live, term, original, timers, frames } = setup();
    assert.equal(fit.proposeDimensions().rows, 29);
    handlers[7759](split);
    const g = panes.prepare(layer, dims());
    assert.equal(fit.proposeDimensions().rows, 30);
    assert.equal(root.style.height, '732px');
    assert.equal(root.style.marginTop, '-7px');
    assert.equal(live.style.visibility, 'hidden');
    for (const method of ['getMouseReportCoords', 'getCoords']) {
        const hit = y => mouse[method]({ clientY: y + 12 }, screen);
        assert.equal(hit(25), 25);
        assert.equal(hit(g.footer - 1), g.footer - 1);
        assert.equal(hit(g.footer), 725);
        assert.equal(hit(g.footer + 24), 749);
    }
    term.buffer.active.cursorY = 29;
    handlers.cursor();
    assert.match(screen.querySelectorAll()[0].style.translate, /--kael-footer-offset/);
    handlers[7759]('0');
    assert.equal(screen.querySelectorAll()[0].style.translate, '');
    assert.equal(root.style.height, 'auto');
    assert.equal(root.style.marginTop, '');
    assert.equal(root.style.overflow, 'visible');
    assert.equal(live.style.visibility, 'visible');
    assert.equal(fit.proposeDimensions().rows, 29);
    handlers[7759](split);
    term.rows++;
    handlers.resize();
    assert.equal(timers.size, 1);
    handlers[7759]('0');
    term.rows--;
    handlers[7759](split);
    assert.equal(fit.proposeDimensions().rows, 29, 'a fixed-size server must not trigger a resize loop');
    term.buffer.active.type = 'normal';
    handlers.buffer();
    handlers[7759](split);
    assert.equal(fit.proposeDimensions().rows, 29);
    panes.dispose();
    assert.equal(mouse.getCoords, original);
    assert.equal(mouse.getMouseReportCoords, original);
    assert.equal(timers.size + frames.size, 0);
    assert.deepEqual(handlers, {});
});

test('fractional scales remap the detached status row for mouse reports and selection', () => {
    const { handlers, panes, layer, screen, mouse } = setup();
    handlers[7759](split);
    for (const [cw, ch, scale] of [[10, 31, 1.25], [12, 38, 1.5], [16, 50, 2]]) {
        const g = panes.prepare(layer, dims(cw, ch, scale));
        for (const method of ['getMouseReportCoords', 'getCoords']) {
            const hit = deviceY => mouse[method]({ clientY: 12 + deviceY * g.sy }, screen) * scale;
            assert.ok(Math.abs(hit(g.footer - 1) - (g.footer - 1)) < 1e-6);
            assert.ok(Math.abs(hit(g.footer + 1) - (29 * ch + 1)) < 1e-6);
            assert.ok(Math.abs(hit(g.footer + ch - 1) - (30 * ch - 1)) < 1e-6);
        }
    }
    panes.dispose();
});

test('overlapping transparent floats are composited only once', () => {
    const canvas = fakeCanvas();
    paintViewport({ ctx: canvas.getContext() }, {}, { x: 10, y: 5, w: 60, h: 80 },
        15, 30, [{ x: 20, y: 21, w: 30, h: 20 }, { x: 35, y: 40, w: 12, h: 20 }]);
    assert.deepEqual(canvas.calls.filter(a => a[0] === 'clear'), [
        ['clear', 0, 10, 60, 15], ['clear', 10, 16, 30, 20],
    ]);
});

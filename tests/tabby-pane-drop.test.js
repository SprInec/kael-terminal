'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseDrop, dropBounds, withLegacyDrop, attachPaneDrop } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/pane-drop');
const { cursorOcclusion } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/renderer');

const packet = '1;2;2;6;0;3;7;0;78;32;157;42';
const layout = { windowId: 2, flags: 0, bottom: 6, footer: 1063, sy: 1,
    views: [{ id: 2 }, { id: 6 }] };
const metrics = { width: 8, height: 25, gap: 3, stroke: 1 };

test('preview follows the eventual rails including shared rows and the space reclaimed on move', () => {
    const drop = parseDrop(packet, 237, 44);
    assert.deepEqual(dropBounds(drop, layout, metrics), { x: 628, y: 815, w: 632, h: 239 });
    assert.deepEqual(dropBounds(drop, { ...layout, bottom: 12, footer: 2126 },
        { width: 16, height: 50, gap: 7, stroke: 2 }), { x: 1255, y: 1630, w: 1266, h: 479 });
    for (const state of [{ windowId: 3 }, { views: [{ id: 6 }] }, { flags: 1 }, { footer: 1052 }])
        assert.equal(dropBounds(drop, { ...layout, ...state }, metrics), undefined);
    for (const raw of ['0', packet + ';1', packet.replace(';7;', ';8;'), packet.replace(';7;', ';2;'),
        packet.replace(';78;', ';-1;'), packet.replace(';157;', ';237;'), packet.replace(';42', ';43')])
        assert.equal(parseDrop(raw, 237, 44), undefined, raw);
});

test('old tmux drop tints suppress only isolated Powerline caps, restoring Yazi colours on cancel', () => {
    const applied = [];
    const layer = { _drawChars(cell) { applied.push([cell.text, cell.fg]); } };
    const edge = mask => ({ edges: [null, null, { mask, fill: '#203523' }] });
    const frames = new Map([[41, new Map([[78, edge(14)], [157, edge(13)]])]]);
    const glyph = { text: '', fg: 0x0317210f, isFgRGB: () => true, isBgRGB: () => true,
        getBgColor: () => 0x203523, getFgColor() { return this.fg & 0xffffff; }, getChars() { return this.text; } };
    const normal = layer._drawChars;
    withLegacyDrop(layer, frames, () => {
        for (const text of ['','','N']) { glyph.text = text; layer._drawChars(glyph, 84, 41); }
        assert.equal(glyph.fg, 0x0317210f);
        glyph.text = '';
        layer._drawChars(glyph, 149, 40);
        layer._drawChars(glyph, 158, 41);
    });
    assert.deepEqual(applied, [['N', 0x03dce5d3], ['', 0x0317210f], ['', 0x0317210f]]);
    assert.equal(layer._drawChars, normal);
});

test('drag cancellation in margins is restricted to titles and cleans up input listeners', () => {
    const win = Object.assign(new EventTarget(), { AbortController, setTimeout, cancelAnimationFrame() {} });
    const screen = Object.assign(new EventTarget(), { ownerDocument: { defaultView: win }, style: { cursor: '' },
        getBoundingClientRect: () => ({ left: 6, top: -7, right: 1902 }) });
    const report = e => ({ col: 4, row: 0, x: e.clientX, y: e.clientY });
    const mouse = { getMouseReportCoords: report };
    const sub = () => ({ dispose() {} });
    const term = { _core: { screenElement: screen, _mouseService: mouse }, parser: { registerOscHandler: sub },
        onResize: sub, buffer: { onBufferChange: sub } };
    let boxGlyph = true;
    const drops = attachPaneDrop(term, { current: layout }, { frameAt: () => ({ mode: 1, boxGlyph }) }, {});
    const press = () => screen.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0 }));
    const up = () => mouse.getMouseReportCoords({ type: 'mouseup', clientX: -100, clientY: 300 }, screen);
    press();
    assert.equal(up().y, 300);
    boxGlyph = false;
    press();
    assert.equal(screen.style.cursor, 'grabbing');
    assert.equal(up().y, -7 + layout.footer + 1);
    assert.equal(screen.style.cursor, '');
    drops.dispose();
    assert.equal(mouse.getMouseReportCoords, report);
    press();
    assert.equal(screen.style.cursor, '');
});

test('window previews mask both native and liquid cursors, restoring their original opacity', () => {
    const nodes = ['', '0.65'].map(opacity => ({ style: { opacity } }));
    const hide = cursorOcclusion({ querySelectorAll: () => nodes });
    hide(true);
    hide(true);
    assert.deepEqual(nodes.map(node => node.style.opacity), ['0', '0']);
    hide(false);
    assert.deepEqual(nodes.map(node => node.style.opacity), ['', '0.65']);
});

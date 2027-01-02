'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { attachPathLinks, hitTest, linkAt, openBitmap } =
    require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/path-links');

test('paths, punctuation, quoted spaces, and line numbers stay distinct from URLs', () => {
    for (const value of ['/home/ubuntu/project/output/', 'result.png', './config/settings.yaml',
        'src/main.cpp:128', '~/Downloads/', '../中文/图片.jpg', '.gitignore']) {
        const text = '输出：' + value + '，下一项';
        for (let i = 3; i < 3 + value.length; i++) assert.equal(linkAt(text, i)?.value, value);
        assert.equal(linkAt(text, 3 + value.length), undefined);
    }
    assert.equal(linkAt('│src/main.cpp:12│', 5).value, 'src/main.cpp:12');
    assert.equal(linkAt('see `my file.py:20`', 9).value, 'my file.py:20');
    for (const text of ['https://example.com/img.png?src=a.png', 'v1.2.3', 'ordinary text', '1/12', '//example.org/result.png']) {
        for (let i = 0; i < text.length; i++) assert.equal(linkAt(text, i), undefined);
    }
});

function fixture() {
    const cells = [...'│测试：图.png  │x.md│'].flatMap(ch => ch.charCodeAt(0) > 255 && ch !== '│' ? [ch, ''] : [ch]);
    const borders = new Map(cells.flatMap((ch, i) => ch === '│' ? [[i, { codexLeft: true, codexRight: true }]] : []));
    const frames = new Map([[1, borders]]);
    const line = { getCell: x => ({ getChars: () => cells[x], getWidth: () => !cells[x] ? 0 : cells[x + 1] === '' ? 2 : 1 }) };
    const element = new EventTarget();
    const doc = new EventTarget();
    doc.defaultView = new EventTarget();
    const rule = { style: {}, remove() { this.removed = true; } };
    doc.createElement = () => rule;
    const screen = { ownerDocument: doc, style: { cursor: 'text' }, appendChild() {} };
    const noop = () => ({ dispose() {} });
    const xterm = {
        cols: cells.length, buffer: { active: { viewportY: 0, getLine: () => line } },
        modes: { mouseTrackingMode: 'drag' }, onRender: noop, onResize: noop, onScroll: noop, focus() {},
        _core: {
            screenElement: screen,
            _mouseService: { getMouseReportCoords: e => ({ col: e.clientX / 10, row: 1 }) },
            _renderService: { dimensions: { css: { cell: { width: 10, height: 20 } } } },
        },
    };
    const input = [];
    const tab = { frontend: { xterm, element }, sendInput: data => input.push(data) };
    return { tab, doc, screen, rule, frames, input, element, xterm };
}

test('wide glyphs and adjacent panes use physical columns', () => {
    const { frames, xterm } = fixture();
    assert.deepEqual(hitTest(xterm, frames, { col: 8, row: 1 }),
        { left: 7, end: 13, col: 8, row: 1, floating: false, value: '图.png' });
    assert.equal(hitTest(xterm, frames, { col: 15, row: 1 }), undefined);
    assert.equal(hitTest(xterm, frames, { col: 16, row: 1 }).value, 'x.md');
    assert.equal(hitTest(xterm, new Map(), { col: 8, row: 1 }), undefined);
});

class Mouse extends Event {
    constructor(type, { clientX = 80, clientY = 21, button = 0 } = {}) {
        super(type, { cancelable: true });
        Object.assign(this, { clientX, clientY, button });
    }
}

test('graphical menus own hover and clicks even when mapped onto path text', () => {
    const { tab, frames, input, element, doc, rule, screen, xterm } = fixture();
    let menu, redraw;
    screen.querySelector = selector => selector === '.kael-graphical-menu' && menu;
    xterm.onRender = fn => { redraw = fn; return { dispose() {} }; };
    const adapter = attachPathLinks(tab, () => frames);
    element.dispatchEvent(new Mouse('mousemove'));
    assert.equal(rule.style.display, 'block');
    // A keyboard-opened menu can repaint away from a stationary pointer.
    menu = {};
    redraw({ start: 4, end: 10 });
    assert.equal(rule.style.display, 'none');
    assert.equal(screen.style.cursor, 'text');
    // The mouse service still reports a path under the menu title or Paste.
    element.dispatchEvent(new Mouse('mousemove'));
    assert.equal(rule.style.display, 'none');
    assert.ok(element.dispatchEvent(new Mouse('mousedown')));
    assert.ok(doc.dispatchEvent(new Mouse('mouseup')));
    assert.deepEqual(input, []);
    menu = undefined;
    element.dispatchEvent(new Mouse('mousemove'));
    assert.equal(rule.style.display, 'block');
    assert.ok(element.dispatchEvent(new Mouse('mousedown', { button: 2 })));
    assert.equal(rule.style.display, 'none');
    assert.equal(screen.style.cursor, 'text');
    adapter.dispose();
});

test('hover and release send coordinates once, drag restores ordinary selection, dispose cleans up', t => {
    const { tab, frames, input, element, doc, rule, screen } = fixture();
    global.MouseEvent = Mouse;
    t.after(() => delete global.MouseEvent);
    const adapter = attachPathLinks(tab, () => frames);
    let native = 0;
    element.addEventListener('mousedown', () => native++);
    element.dispatchEvent(new Mouse('mousemove'));
    assert.equal(rule.style.width, '60px');
    assert.match(rule.style.cssText, /height:1px;background:#63a8f8/);
    assert.equal(rule.style.top, '39px');
    assert.equal(screen.style.cursor, 'pointer');
    element.dispatchEvent(new Mouse('mousedown'));
    assert.equal(input.length, 0);
    doc.dispatchEvent(new Mouse('mouseup'));
    assert.deepEqual(input, ['\x1b[<24;9;2M\x1b[<24;9;2m\x1b[<28;9;2M\x1b[<28;9;2m']);
    assert.equal(native, 0);
    element.dispatchEvent(new Mouse('mousedown'));
    doc.dispatchEvent(new Mouse('mousemove', { clientX: 100 }));
    doc.dispatchEvent(new Mouse('mouseup', { clientX: 100 }));
    assert.equal(native, 1);
    assert.equal(input.length, 1);
    assert.equal(screen.style.cursor, 'text');
    adapter.dispose();
    assert.ok(rule.removed);
});

test('floating contents are clickable, mixed layers, borders and stale presses are not', () => {
    const { tab, frames, input, element, doc, rule, xterm } = fixture();
    const row = frames.get(1);
    row.get(0).floating = true;
    assert.equal(hitTest(xterm, frames, { col: 8, row: 1 }), undefined);
    row.get(15).floating = true;
    const adapter = attachPathLinks(tab, (first, last) => {
        assert.deepEqual([first, last], [1, 1]);
        return frames;
    });
    element.dispatchEvent(new Mouse('mousemove'));
    assert.equal(rule.style.display, 'block');
    element.dispatchEvent(new Mouse('mousedown'));
    doc.dispatchEvent(new Mouse('mouseup'));
    assert.deepEqual(input, ['\x1b[<24;9;2M\x1b[<24;9;2m\x1b[<28;9;2M\x1b[<28;9;2m']);
    element.dispatchEvent(new Mouse('mousedown'));
    row.get(0).floating = row.get(15).floating = false;
    doc.dispatchEvent(new Mouse('mouseup'));
    element.dispatchEvent(new Mouse('mousedown'));
    doc.defaultView.dispatchEvent(new Event('blur'));
    doc.dispatchEvent(new Mouse('mouseup'));
    assert.equal(input.length, 1);
    assert.equal(rule.style.display, 'none');
    xterm.buffer.active.baseY = 2;
    assert.equal(hitTest(xterm, frames, { col: 8, row: 1 }), undefined);
    adapter.dispose();
});

test('a shared border only enables the Codex side and stale clicks are cancelled', () => {
    const { tab, frames, input, element, doc, rule, screen } = fixture();
    const row = frames.get(1);
    row.get(15).codexRight = false;
    const adapter = attachPathLinks(tab, () => frames);
    let native = 0;
    element.addEventListener('mousedown', () => native++);
    const other = { clientX: 160 };
    element.dispatchEvent(new Mouse('mousemove', other));
    assert.equal(rule.style.display, 'none');
    assert.equal(screen.style.cursor, 'text');
    element.dispatchEvent(new Mouse('mousedown', other));
    doc.dispatchEvent(new Mouse('mouseup', other));
    assert.equal(native, 1);
    element.dispatchEvent(new Mouse('mousemove'));
    assert.equal(screen.style.cursor, 'pointer');
    element.dispatchEvent(new Mouse('mousedown'));
    row.set(0, {});
    row.set(15, {});
    doc.dispatchEvent(new Mouse('mouseup'));
    element.dispatchEvent(new Mouse('mousemove'));
    assert.equal(screen.style.cursor, 'text');
    element.dispatchEvent(new Mouse('mousedown'));
    assert.equal(native, 2);
    assert.deepEqual(input, []);
    adapter.dispose();
});
test('Sixel image click, stale mouseup and plain path', () => {
 const {tab,xterm,frames,element,doc,input,screen}=fixture();
 const attrs={8:{imageId:1}};
 xterm._core.buffer={lines:{get:y=>({_extendedAttrs:attrs})}};
 const canvas={};
 xterm._addonManager={_addons:[{instance:{getImageAtBufferCell:(x,y)=>x===8&&y===1?canvas:null}}]};
 const opened=[];
 const adapter=attachPathLinks(tab,()=>frames,c=>opened.push(c));
 element.dispatchEvent(new Mouse('mousemove'));
 assert.equal(screen.style.cursor,'pointer');
 element.dispatchEvent(new Mouse('mousedown'));doc.dispatchEvent(new Mouse('mouseup'));
 assert.deepEqual(opened,[canvas]);
 assert.deepEqual(input, ['\x1b[<24;9;2M\x1b[<24;9;2m']);
 element.dispatchEvent(new Mouse('mousedown'));attrs[8].imageId=2;doc.dispatchEvent(new Mouse('mouseup'));
 assert.equal(opened.length,1); assert.equal(input.length,1);
 delete attrs[8];element.dispatchEvent(new Mouse('mousedown'));doc.dispatchEvent(new Mouse('mouseup'));
 assert.equal(input.length,2);adapter.dispose();
});

test('open the unique original or retain a private preview when lookup or viewer fails', async () => {
    const fs = require('node:fs/promises');
    const canvas = { toBlob: done => done(new Blob(['preview'])) };
    for (const mode of ['match', 'ambiguous', 'missing', 'timeout', 'failed']) {
        let temp, cleanup;
        const opened = [];
        async function lookup(file) {
            temp = file;
            assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
            if (mode === 'timeout') throw new Error('timeout');
            if (mode === 'missing') return file + '.missing';
            return mode === 'ambiguous' ? null : __filename;
        }
        async function open(file) {
            opened.push(file);
            if (mode === 'failed' && file === __filename) throw new Error('viewer failed');
        }
        await openBitmap(canvas, lookup, open, fn => { cleanup = fn; });
        if (mode === 'match') assert.deepEqual(opened, [__filename]);
        else {
            assert.deepEqual(opened, mode === 'failed' ? [__filename, temp] : [temp]);
            assert.equal(await fs.readFile(temp, 'utf8'), 'preview');
            await cleanup();
        }
        await assert.rejects(fs.access(temp), { code: 'ENOENT' });
    }
});

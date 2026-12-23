'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { attachFileDrop } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/file-drop');

function fixture(tmux = false) {
    const element = new EventTarget();
    const input = [];
    const xterm = {
        modes: { bracketedPasteMode: tmux, mouseTrackingMode: tmux ? 'drag' : 'none' },
        _core: { _mouseService: { getMouseReportCoords: () => ({ col: 89, row: 4 }) } },
        focus() { this.focused = true; },
    };
    const tab = {
        frontend: { element, xterm },
        config: { store: { terminal: {} } },
        sendInput: data => input.push(data),
    };
    const adapter = attachFileDrop(tab, () => new Map([[0, new Map()]]), {
        getPathForFile: file => file.nativePath,
    });
    function fire(type, files = [], urls = '') {
        const event = new Event(type, { cancelable: true });
        event.dataTransfer = {
            files, types: files.length ? ['Files'] : ['text/uri-list'],
            getData: key => key === 'text/uri-list' ? urls : '',
        };
        element.dispatchEvent(event);
        return event;
    }
    return { element, input, xterm, adapter, fire };
}

test('drop files, images and directories once, in order, without submitting', () => {
    const { element, input, xterm, adapter, fire } = fixture();
    let nativeDrops = 0;
    element.addEventListener('drop', () => nativeDrops++);
    const files = [{ nativePath: '/tmp/a.txt' }, { nativePath: "/tmp/图 片's.png" }, { path: '/tmp/$(dir)' }];
    assert.equal(fire('dragover', files).dataTransfer.dropEffect, 'copy');
    assert.ok(fire('drop', files).defaultPrevented);
    assert.equal(nativeDrops, 0);
    assert.ok(xterm.focused);
    assert.deepEqual(input, ["/tmp/a.txt '/tmp/图 片'\\''s.png' '/tmp/$(dir)' "]);
    adapter.dispose();
    fire('drop', files);
    assert.equal(nativeDrops, 1);
    assert.equal(input.length, 1);
});

test('select the tmux pane at the drop coordinates before a single bracketed paste', () => {
    const { fire, input } = fixture(true);
    fire('drop', [], '# comment\r\nfile:///tmp/drop%20test\r\nfile://server/share\r\nhttps://example.org');
    assert.deepEqual(input, ["\x1b[<24;90;5M\x1b[<24;90;5m\x1b[200~'/tmp/drop test' \x1b[201~"]);
});

test('leave unrelated drops alone and block terminal controls in filenames', () => {
    const { fire, input } = fixture();
    assert.equal(fire('drop', [], 'https://example.org').defaultPrevented, false);
    fire('drop', [{ path: '/tmp/a\nb' }, { path: '/tmp/\x1b[201~' }]);
    assert.deepEqual(input, []);
});

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { patchCanvasCursor } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/renderer');

test('Canvas grid redraw preserves the active cursor blink phase', () => {
    const calls = [];
    const blink = { isPaused: false };
    const layer = {
        _state: { width: 1, style: 'underline' },
        _cursorBlinkStateManager: { value: blink },
        _optionsService: { rawOptions: { cursorBlink: true } },
        _clearAll() { calls.push('clear all'); },
        _clearCursor() { calls.push('clear cursor'); },
        _render(resetBlink) { calls.push(['render', resetBlink]); },
        handleGridChanged() { calls.push('restart blink'); },
        handleCursorMove() { calls.push('cursor moved'); },
    };
    const originalGridChanged = layer.handleGridChanged;
    const originalCursorMove = layer.handleCursorMove;
    const undo = patchCanvasCursor({ _renderLayers: [layer] });

    calls.length = 0;
    layer.handleGridChanged(0, 3);
    assert.deepEqual(calls, [['render', false]]);
    assert.equal(layer.handleCursorMove, originalCursorMove);

    calls.length = 0;
    blink.isPaused = true;
    layer.handleGridChanged(0, 3);
    assert.deepEqual(calls, ['restart blink']);

    undo();
    assert.equal(layer.handleGridChanged, originalGridChanged);
});

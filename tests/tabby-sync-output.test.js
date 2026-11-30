'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { SyncFrameBatcher } = require('../config/tabby/plugins/local/tabby-sync-output/frame-batcher');

const begin = '\x1b[?2026h';
const end = '\x1b[?2026l';
const sixel = '\x1bP9;1;0q"1;1;64;6#1;2;100;0;0#1!64~\x1b\\';

test('a synchronized frame batches split input without forwarding mode markers', () => {
    const writes = [];
    const batcher = new SyncFrameBatcher(text => writes.push(text));
    batcher.feed(`before${begin.slice(0, 4)}`);
    batcher.feed(`${begin.slice(4)}text${begin}${sixel.slice(0, -1)}`);
    assert.deepEqual(writes, ['before']);
    batcher.feed(`${sixel.slice(-1)}${end}after`);
    assert.deepEqual(writes, ['before', `text${sixel}`, 'after']);
});

test('a size-limited flush preserves an unfinished Sixel sequence', () => {
    const writes = [];
    const batcher = new SyncFrameBatcher(text => writes.push(text), { limit: 24 });
    batcher.feed(`${begin}${sixel.slice(0, 30)}`);
    assert.equal(batcher.active, false);
    assert.equal(writes.join(''), sixel.slice(0, 30));
    batcher.feed(`${sixel.slice(30)}${end}`);
    assert.equal(writes.join(''), sixel);
});

test('a watchdog flush preserves the escape prefix of a split Sixel terminator', () => {
    const writes = [];
    let flush;
    const batcher = new SyncFrameBatcher(text => writes.push(text), {
        setTimeout(callback) { flush = callback; return 1; },
        clearTimeout() {},
    });
    batcher.feed(`${begin}${sixel.slice(0, -1)}`);
    assert.deepEqual(writes, []);
    flush();
    assert.equal(writes.join(''), sixel.slice(0, -1));
    batcher.feed(`${sixel.slice(-1)}${end}`);
    assert.equal(writes.join(''), sixel);
});

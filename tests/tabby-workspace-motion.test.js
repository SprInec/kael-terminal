'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const plugin = '../config/tabby/plugins/local/tabby-tmux-capsule-alignment/';
const { layout, transitions, attachWorkspaceMotion } = require(plugin + 'workspace-motion');
const { contextMeter } = require(plugin + 'monitor-bars');

function grid() {
    const cells = Array.from({length: 32}, () => Array(160).fill(' '));
    function write(x,y,text) {
        for (const c of text) {
            cells[y][x++] = c;
            if (/[\u4e00-\u9fff]/.test(c)) cells[y][x++] = '';
        }
    }
    const buffer = { viewportY: 0, type: 'alternate', getLine: y => ({
        translateToString: (_, a, b) => cells[y].slice(a, b).join('').trimEnd(),
        getCell: x => ({getChars: () => cells[y][x]}),
    }) };
    const bounds = {top: 0, bottom: 31, left: 0, right: 159};
    write(0, 0, '┌── Codex · 项目与会话');
    write(159, 0, '┐');
    write(0, 31, '└');
    write(31, 2, 'Codex Workspace');
    write(96, 2, '● 03');
    write(32, 6, '┬');
    write(104, 6, '┬');
    write(106, 7, '会话详情');
    write(34, 8, '▎');
    write(106, 12, '上下文    68.4%');
    write(106, 13, '╺' + '━'.repeat(44) + '╸');
    const term = {cols: 160, rows: 32, buffer: {active: buffer}};
    return {write, term, buffer, bounds, read: () => layout(term, buffer, bounds)};
}

test('workspace maps terminal columns, selection, counters and decimal context', () => {
    const {read, write} = grid();
    const from = read();
    assert.equal(from.detail, 104);
    assert.equal(from.split, 32);
    assert.equal(from.stats[0].digits, '03');
    assert.ok(Math.abs(from.meters[0].ratio - .684) < 1e-8);
    assert.equal(transitions(null, from)[0].duration, 180);
    write(96, 2, '● 04');
    write(34, 8, ' ');
    write(34, 10, '▎');
    write(106, 12, '上下文    78.4%');
    write(3, 28, 'ID 12345678-1234-1234-1234-123456789abc');
    const to = read();
    assert.deepEqual(transitions(from, to).map(job => job.duration), [220,120,160,320]);
    assert.equal(transitions(from, {...from, split:0})[0].duration, 200);
    assert.equal(transitions(from, {...from, project:'another'})[0].duration, 150);
    write(12, 9, '╭─ 操作 ───────────╮');
    write(12, 14, '╰');
    assert.equal(transitions(to, read())[0].duration, 120);
});

test('a token update fades metrics without moving the session selection', () => {
    const {read, write} = grid();
    write(106, 15, 'Token 用量   12.3K');
    const from = read();
    write(106, 15, 'Token 用量   15.7K');
    assert.deepEqual(transitions(from, read()).map(j => [j.type, j.duration]), [['values',220]]);
});

test('hover meter uses context percentage on its own line', () => {
    const {bounds, write, buffer} = grid();
    write(3, 18, '上下文  ╺━━━━━━━━━━╸  61.2%');
    assert.equal(contextMeter(buffer, bounds, 18, 15).ratio, .612);
});

test('temporary animations restore the native canvas and honor reduced motion', () => {
    const {term} = grid();
    const calls = [];
    const ctx = {canvas:{}, clearRect() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
        drawImage(...args) {calls.push(args);} };
    const media = {matches: false};
    let tick;
    const win = {matchMedia: () => media, requestAnimationFrame: cb => {tick = cb; return 1;},
        cancelAnimationFrame: () => {tick = null;}, performance:{now: () => 10}};
    term.element = {ownerDocument:{defaultView:win, createElement: () => ({getContext: () => ctx})}};
    const motion = attachWorkspaceMotion(term);
    const update = () => motion.update({_ctx:ctx}, {device:{cell:{width:9,height:23}}}, 0, 31);
    update();
    assert.ok(tick);
    tick(300);
    assert.equal(calls.at(-1).length, 3);
    motion.dispose();
    assert.equal(tick, null);
    media.matches = true;
    update();
    assert.equal(tick, null);
    assert.equal(attachWorkspaceMotion(term, {statusMotion:false}), undefined);
});

test('moving or resizing a workspace never replays its opening animation', () => {
    const {term, write} = grid();
    let now = 0, tick, fades = 0;
    const ctx = {canvas: {}, clearRect() {}, drawImage() {}, save() {}, restore() {},
        beginPath() {}, rect() { fades++; }, clip() {}};
    const win = {matchMedia: () => ({matches: false}), performance: {now: () => now},
        requestAnimationFrame: cb => { tick = cb; return 1; }, cancelAnimationFrame: () => { tick = null; }};
    term.element = {ownerDocument: {defaultView: win, createElement: () => ({getContext: () => ctx})}};
    const motion = attachWorkspaceMotion(term);
    function render() {
        motion.restore();
        motion.update({_ctx: ctx}, {device: {cell: {width: 8.4, height: 24.5}}}, 0, 31);
        now += 30;
    }
    render();
    assert.ok(tick);
    write(150, 0, '┐');
    render();
    assert.equal(tick, null);
    write(0, 0, '  ┌── Codex · 项目与会话');
    write(2, 31, '└');
    write(150, 0, '  ┐');
    render();
    write(31, 2, '               ');
    render();
    write(31, 2, 'Codex Workspace');
    render();
    assert.equal(fades, 1);
    assert.equal(tick, null);
    now += 300;
    write(96, 2, '● 04');
    render();
    assert.ok(tick, 'counter animation resumes after resizing');
    motion.dispose();
});

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { commandRows } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/enter-feedback');

function row(text, wrapped = false, hidden = -1) {
    const cells = [];
    for (const ch of text) {
        const wide = ch === '中' || ch === '文';
        cells.push([ch, wide ? 2 : 1]);
        if (wide) cells.push(['', 0]);
    }
    return {
        isWrapped: wrapped,
        translateToString(_, start, end) { return cells.slice(start, end).map(([c]) => c).join(''); },
        getCell(i) {
            const [c, width] = cells[i] ?? ['', 1];
            return { getChars: () => c, getWidth: () => width, isInvisible: () => i === hidden };
        },
    };
}

function spans(lines, cursorX, left = 0, cols = 24, type = 'normal') {
    const buf = { baseY: 0, cursorX, cursorY: lines.length - 1, type, getLine: i => lines[i] };
    return commandRows(buf, { left, cols, top: 0 })?.map(({ y, start, end }) => [y, start, end]);
}

test('Enter excludes prompt, suggestion and trailing blanks; handles wide cells and empty commands', () => {
    assert.deepEqual(spans([row('❯ echo 中文 ignored')], 11), [[0, 2, 11]]);
    assert.deepEqual(spans([row('❯   ')], 4), [[0, 2, 2]]);
    assert.deepEqual(spans([row('$ echo   ')], 9), [[0, 2, 6]]);
    assert.deepEqual(spans([row('foo │❯ ls    │')], 9, 5, 8, 'alternate'), [[0, 7, 9]]);
});

test('Enter follows wrapped and continuation lines in reverse reading order', () => {
    assert.deepEqual(spans([row('❯ abcdef'), row('ghi', true)], 3, 0, 8),
        [[1, 0, 3], [0, 2, 8]]);
    assert.deepEqual(spans([row('❯ echo "'), row('∙ 中文"')], 7),
        [[1, 2, 7], [0, 2, 8]]);
    assert.deepEqual(spans([row('│❯ abcdef│'), row('│ghi     │')], 4, 1, 8, 'alternate'),
        [[1, 1, 4], [0, 3, 9]]);
});

test('Enter skips unrelated output, incomplete prompts and concealed cells', () => {
    assert.equal(spans([row('Password: ')], 10), undefined);
    assert.equal(spans([row('ordinary output')], 15), undefined);
    assert.equal(spans([row('❯ abc', false, 3)], 5), undefined);
    assert.equal(spans([row('∙ orphan')], 8), undefined);
});

test('the Enter light travels over the Starship header, excluding command and output', () => {
    const { starshipRows } = require('../config/tabby/plugins/local/tabby-tmux-capsule-alignment/enter-feedback');
    const pane = { left: 0, top: 0, cols: 24 };
    const lines = [row('unrelated output'), row('  kael 11:30:28 project'), row('on  main',true), row('❯ echo 中文')];
    const buf = { baseY: 0, getLine: i => lines[i], cursorX: 11, cursorY: 3 };
    const command = commandRows(buf, pane);
    const highlights = () => starshipRows(buf, pane, command);
    assert.deepEqual(highlights().map(r => r.y), [2,1]);
    lines[1] = row('previous output');
    assert.deepEqual(highlights(), []);
    lines[1] = row('  kael 11:30:28 project',false,3);
    assert.deepEqual(highlights(), []);
    lines[3] = row('❯ ');
    assert.deepEqual(starshipRows(buf, pane, commandRows(buf,pane)), []);
});

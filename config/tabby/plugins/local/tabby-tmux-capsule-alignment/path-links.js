'use strict';

const patterns = require('./path-patterns.json');
const tokens = new RegExp(patterns.tokens, 'gu');
const pathLike = new RegExp(patterns.path, 'u');

function linkAt(text, index) {
    for (const match of text.matchAll(tokens)) {
        if (match.index > index) break;
        if (match[0].includes('://')) continue;
        const value = match[1] ?? match[2] ?? match[3] ?? match[0].replace(/[.,;!?]+$/u, '');
        const start = match.index + (match[4] ? 0 : 1);
        if (index >= start && index < start + value.length && pathLike.test(value)) {
            return { start, end: start + value.length, value };
        }
    }
}

// Buffer cells can contain combining marks, surrogate pairs or a wide glyph's
// empty second cell. Keep the mapping to screen columns while decoding the row.
function hitTest(term, frames, position) {
    if (!position || !frames?.size) return;
    const { col, row } = position;
    if (!Number.isInteger(col) || col < 0 || col >= term.cols) return;
    const borders = frames.get(row);
    if (!borders || borders.has(col)) return;
    let left = col, right = col;
    while (left > 0 && !borders.has(left - 1)) left--;
    while (right + 1 < term.cols && !borders.has(right + 1)) right++;
    if (!left || right === term.cols - 1) return;
    // No metadata (including older tmux servers) means native mouse handling.
    if (!borders.get(left - 1)?.codexRight || !borders.get(right + 1)?.codexLeft) return;
    // Both sides must belong to the same layer. A floating edge next
    // to a tiled edge bounds a clipped fragment of the background pane.
    const floating = !!borders.get(left - 1)?.floating;
    if (floating !== !!borders.get(right + 1)?.floating) return;
    const buf = term.buffer.active;
    if (buf.viewportY !== (buf.baseY ?? buf.viewportY)) return;
    const line = buf.getLine(buf.viewportY + row);
    if (!line) return;
    // The image add-on stores the Sixel bitmap separately from the text cells.
    const imageId = term._core?.buffer?.lines?.get(buf.viewportY + row)?._extendedAttrs?.[col]?.imageId;
    if (imageId > 0) {
        const addon = term._addonManager?._addons?.find(a => a.instance?.getImageAtBufferCell)?.instance;
        if (addon) return { row, col, floating, value: imageId, addon, y: buf.viewportY + row };
    }
    const columns = [];
    let text = '', index;
    for (let x = left; x <= right; x++) {
        const cell = line.getCell(x);
        if (!cell?.getWidth()) continue;
        if (x <= col && col < x + cell.getWidth()) index = text.length;
        const chars = cell.getChars() || ' ';
        for (let i = 0; i < chars.length; i++) columns.push(x);
        text += chars;
    }
    if (index === undefined) return;
    const link = linkAt(text, index);
    if (!link) return;
    return { row, col, floating, value: link.value, left: columns[link.start], end: columns[link.end] ?? right + 1 };
}

// Compare the clicked pixels with local Codex references. No shell interpolation.
async function findOriginal(file) {
    const path = require('path');
    const helper = path.join(__dirname, 'image-original.py');
    return new Promise(resolve => require('child_process').execFile(
        '/usr/bin/python3', ['-I', helper, file], { timeout: 2800, maxBuffer: 8192 },
        (err, name) => resolve(!err && path.isAbsolute(name) && !/[\x00-\x1f]/.test(name) ? name : null)));
}
function openLocal(file) {
    return new Promise((resolve, reject) => require('child_process').execFile(
        '/usr/bin/xdg-open', [file], err => err ? reject(err) : resolve()));
}

async function openBitmap(canvas, lookup = findOriginal, open = openLocal, schedule = setTimeout) {
    const fs = require('fs').promises;
    const path = require('path');
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Unable to encode Sixel preview');
    const dir = await fs.mkdtemp(path.join(require('os').tmpdir(), 'kael-preview-'));
    const file = path.join(dir, 'preview.png');
    async function clean() {
        await fs.unlink(file).catch(() => {});
        await fs.rmdir(dir).catch(() => {});
    }
    try {
        await fs.writeFile(file, new Uint8Array(await blob.arrayBuffer()), { mode: 0o600, flag: 'wx' });
        const original = await lookup(file).catch(() => null);
        if (original) {
            try {
                await fs.access(original);
                await open(original);
                return clean();
            } catch { /* Missing or unreadable original: use the displayed bitmap. */ }
        }
        await open(file);
        schedule(clean, 600000);
    } catch (err) {
        await clean();
        throw err;
    }
}

function attachPathLinks(tab, visibleFrames, openImage = openBitmap) {
    const { element, xterm: term } = tab.frontend;
    const core = term._core;
    const screen = core.screenElement ?? term.element?.querySelector('.xterm-screen');
    if (!screen || !core._mouseService?.getMouseReportCoords) return;
    const doc = screen.ownerDocument;
    const rule = doc.createElement('div');
    rule.style.cssText = 'position:absolute;pointer-events:none;z-index:10;height:1px;background:#63a8f8;display:none';
    screen.appendChild(rule);
    let press, previousCursor, hovered, suppressClick = false;

    // Graphical menus remap mouse coordinates to hidden tmux cells. Paths
    // in the title and Paste preview belong to the menu, not the pane.
    const menuOpen = () => screen.querySelector?.('.kael-graphical-menu');

    function lookup(event) {
        if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
            term.modes.mouseTrackingMode === 'none' || menuOpen()) return;
        const pos = core._mouseService.getMouseReportCoords(event, screen);
        if (pos) return hitTest(term, visibleFrames(pos.row, pos.row), pos);
    }
    function clear() {
        hovered = undefined;
        rule.style.display = 'none';
        if (previousCursor !== undefined) {
            screen.style.cursor = previousCursor;
            previousCursor = undefined;
        }
    }
    function hover(event) {
        if (press || event.buttons) return clear();
        const link = lookup(event);
        if (!link) return clear();
        hovered = event;
        if (link.addon) {
            rule.style.display = 'none';
            previousCursor ??= screen.style.cursor;
            screen.style.cursor = 'pointer';
            return;
        }
        const { width, height } = core._renderService.dimensions.css.cell;
        Object.assign(rule.style, {
            display: 'block', left: link.left * width + 'px',
            width: (link.end - link.left) * width + 'px', top: ((link.row + 1) * height - 1) + 'px',
        });
        previousCursor ??= screen.style.cursor;
        screen.style.cursor = 'pointer';
    }
    function down(event) {
        suppressClick = false;
        if (event.button === 2) return clear();
        if (event.button !== 0 || press) return;
        const link = lookup(event);
        if (!link) return;
        press = { event, link };
        event.preventDefault();
        event.stopImmediatePropagation();
        term.focus();
    }
    function move(event) {
        if (!press) return;
        const start = press.event;
        if (event.buttons === 0) return cancel();
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 4) return;
        // Restore the ordinary xterm press before the first drag movement.
        // Keep press set during dispatch so our own listener passes it through.
        try {
            start.target?.dispatchEvent(new MouseEvent('mousedown', start));
        } finally {
            cancel();
        }
    }
    function up(event) {
        if (!press || event.button !== 0) return;
        const { link, event: start } = press;
        press = undefined;
        suppressClick = true;
        event.preventDefault();
        event.stopImmediatePropagation();
        const end = lookup(event);
        if (!end || end.floating !== link.floating || end.end !== link.end ||
            end.row !== link.row || end.left !== link.left || end.value !== link.value ||
            Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) >= 4) return;
        // The captured press never reaches tmux's MouseDown1Pane. Use the
        // focus-only binding after drag and stale-click checks, even for
        // missing paths and images opened entirely in Tabby.
        const coords = ';' + (link.col + 1) + ';' + (link.row + 1);
        const focus = '\x1b[<24' + coords;
        const selectPane = focus + 'M' + focus + 'm';
        if (link.addon) {
            tab.sendInput(selectPane);
            const canvas = link.addon.getImageAtBufferCell(link.col, link.y);
            if (canvas) Promise.resolve(openImage(canvas)).catch(err => console.error('Kael image preview', err));
            return;
        }
        // SGR Ctrl+Alt+Shift+left. Only coordinates cross the terminal boundary.
        const mouse = '\x1b[<28' + coords;
        tab.sendInput(selectPane + mouse + 'M' + mouse + 'm');
    }
    function click(event) {
        if (!suppressClick) return;
        suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }
    function cancel() {
        press = undefined;
        suppressClick = false;
        clear();
    }
    const listeners = [[element, 'mousemove', hover], [element, 'mouseleave', clear],
        [element, 'mousedown', down], [element, 'click', click], [doc, 'mousemove', move],
        [doc, 'mouseup', up], [doc.defaultView, 'blur', cancel]];
    for (const [target, name, fn] of listeners) target.addEventListener(name, fn, true);
    // Output may scroll underneath a stationary pointer.
    const redraw = term.onRender(({ start, end }) => {
        if (!hovered) return;
        if (menuOpen()) return clear();
        const pos = core._mouseService.getMouseReportCoords(hovered, screen);
        if (!pos) clear();
        else if (start <= pos.row && pos.row <= end) hover(hovered);
    });
    const resize = term.onResize(cancel);
    const scroll = term.onScroll(cancel);
    return { dispose() {
        for (const [target, name, fn] of listeners) target.removeEventListener(name, fn, true);
        redraw.dispose();
        resize.dispose();
        scroll.dispose();
        cancel();
        rule.remove();
    } };
}

module.exports = { attachPathLinks, hitTest, linkAt, openBitmap };

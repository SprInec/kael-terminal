'use strict';

const { readLayout, drawGrains } = require('./pane-motion');

// OSC 7758 contains only Neovim grid dimensions, window bounds and visible
// deleted spans. Reject stale coordinates after a resize or focus change.
function deleteRegion(message, term, frames, previous) {
    if (message.length > 8192 || !/^[0-9,;]+$/.test(message)) return;
    const [mux, cols, rows, left, top, right, bottom, ...lines] = message.split(';');
    const [w, h, x, y, end, floor] = [cols, rows, left, top, right, bottom].map(Number);
    if (!lines.length || lines.length > h || !(x < end && end <= w && y < floor && floor <= h)) return;
    let ox = 0, oy = 0;
    if (mux === '1') {
        let pane = readLayout(term, frames)?.active;
        const buf = term.buffer.active;
        // tmux temporarily hides the cursor and redraws its borders in chunks.
        // A previous frame is usable only if its pane still owns the cursor.
        if (!pane && previous && buf.cursorX > previous.x && buf.cursorX < previous.x + previous.w - 1 &&
            buf.cursorY > previous.y && buf.cursorY < previous.y + previous.h - 1) pane = previous;
        if (!pane || w !== pane.w - 2 || h !== pane.h - 2) return;
        ox = pane.x + 1;
        oy = pane.y + 1;
    } else if (mux !== '0' || w !== term.cols || h !== term.rows || frames?.size) return;
    const spans = [];
    for (const line of lines) {
        if (!/^\d+,\d+,\d+$/.test(line)) return;
        const [row, col, width] = line.split(',').map(Number);
        if (row < y || row >= floor || col < x || width < 1 || col + width > end ||
            row <= (spans.at(-1)?.row ?? -1)) return;
        spans.push({ row, col, width });
    }
    return { ox, oy, x, y, end, floor, spans };
}

const duration = 520;
const maxParticles = 384;
const maxPixels = 512 * 1024;

// Read cells before xterm applies the edit. Reading pixels from the live
// Canvas forces a GPU sync and can switch the entire text layer to software.
function collectGrains(buf, region, colors, cw, ch) {
    const { ox, oy, spans } = region;
    const cell = buf.getNullCell();
    const grains = [];
    const total = spans.reduce((n, span) => n + span.width, 0);
    const stride = Math.max(1, Math.ceil(total / 1024));
    let seen = 0;
    for (const { row, col, width } of spans) {
        const line = buf.getLine(buf.viewportY + oy + row);
        if (!line) continue;
        for (let i = 0; i < width; i += stride) {
            if (!line.getCell(ox + col + i, cell) || cell.isInvisible() || !cell.getWidth() ||
                !cell.getChars().trim()) continue;
            const fg = cell.getFgColor();
            const color = cell.isFgRGB() ? fg : ((cell.isFgPalette() && colors?.ansi?.[fg]) ||
                colors?.foreground)?.rgba >>> 8;
            const n = Math.max(1, Math.min(12, Math.ceil(maxParticles * stride / total))) * cell.getWidth();
            for (let j = 0; j < n; j++) {
                // Reservoir sampling spreads the fixed budget across all lines.
                const slot = ++seen <= maxParticles ? seen - 1 : Math.floor(Math.random() * seen);
                if (slot >= maxParticles) continue;
                const curl = 0.12 + Math.random() * 0.48;
                const start = 0.04 + 0.38 * i / width + Math.random() * 0.08;
                grains[slot] = {
                    x: (ox + col + i + Math.random() * cell.getWidth()) * cw,
                    y: (oy + row + 0.22 + Math.random() * 0.56) * ch,
                    color, start, curl, life: Math.min(0.99 - start, 0.28 + Math.random() * 0.26),
                    phase: Math.random() * Math.PI * 2, spin: (Math.random() < 0.5 ? -1 : 1) * (3 + Math.random() * 5),
                    dx: cw * Math.min(16, 4 + width * 0.32) * (0.35 + Math.random() * 0.65),
                    dy: -ch * (curl + Math.random() * 0.3),
                    size: Math.max(2, cw / 4) * (0.52 + Math.random() * 0.62),
                };
            }
        }
    }
    return grains;
}

function attachVimDelete(term, renderer, settings = {}, frames) {
    const layer = renderer._renderLayers?.[0];
    const live = layer?._ctx?.canvas;
    const doc = live?.ownerDocument, win = doc?.defaultView;
    if (!win || !term.parser?.registerOscHandler || settings.enabled === false || settings.deleteFall === false) return;
    const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
    let frame, previous, last = -Infinity;
    const bursts = [];
    function stop() {
        win.cancelAnimationFrame(frame);
        frame = undefined;
        last = -Infinity;
        for (const b of bursts) b.canvas.remove();
        bursts.length = 0;
    }
    function tick(now) {
        if (!live.isConnected || doc.hidden || reduced.matches) return stop();
        while (bursts.length && now - bursts[0].time >= duration) bursts.shift().canvas.remove();
        for (const b of bursts) {
            b.ctx.clearRect(0, 0, b.width, b.height);
            drawGrains(b.ctx, b.grains, (now - b.time) / duration, b.ch, b.height);
        }
        frame = bursts.length ? win.requestAnimationFrame(tick) : undefined;
    }
    const event = term.parser.registerOscHandler(7758, message => {
        const buf = term.buffer.active;
        const now = win.performance.now();
        if (now - last < 50 || doc.hidden || reduced.matches || !live.parentElement || !live.width || !live.height ||
            buf.type !== 'alternate' || buf.baseY !== buf.viewportY || term.hasSelection?.()) return true;
        const region = deleteRegion(message, term, frames(), previous);
        if (!region) return true;
        const { ox, oy, x, y, end, floor, spans } = region;
        const { width: cw, height: ch } = renderer.dimensions.device.cell;
        const grains = collectGrains(buf, region, layer._themeService?.colors, cw, ch);
        if (!grains.length) return true;

        // Keep the small overlay inside the editor, leaving room for the gust.
        const left = Math.max((ox + x) * cw, Math.floor(Math.min(...grains.map(g => g.x))) - ch);
        const right = Math.min((ox + end) * cw, Math.max(...grains.map(g => g.x + g.dx)) + ch);
        const top = (oy + Math.max(y, spans[0].row - 2)) * ch;
        const bottom = (oy + Math.min(floor, spans.at(-1).row + 3)) * ch;
        const canvas = doc.createElement('canvas');
        canvas.className = 'kael-vim-delete';
        const width = Math.ceil(right - left), height = bottom - top;
        // Bound GPU memory even for a full-window delete on a HiDPI display.
        const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)));
        canvas.width = Math.max(1, Math.floor(width * scale));
        canvas.height = Math.max(1, Math.floor(height * scale));
        canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:6;' +
            `left:${100 * left / live.width}%;top:${100 * top / live.height}%;` +
            `width:${100 * width / live.width}%;height:${100 * height / live.height}%`;
        canvas.setAttribute('aria-hidden', 'true');
        const ctx = canvas.getContext('2d');
        if (!ctx) return true;
        if (scale < 1) ctx.scale(canvas.width / width, canvas.height / height);
        for (const g of grains) { g.x -= left; g.y -= top; }
        if (bursts.length >= 2) bursts.shift().canvas.remove();
        live.parentElement.appendChild(canvas);
        last = now;
        bursts.push({ time: now, grains, canvas, ctx, ch, width, height });
        if (frame === undefined) frame = win.requestAnimationFrame(tick);
        return true;
    });
    function reset() {
        previous = undefined;
        stop();
    }
    const resize = term.onResize(reset);
    const buffer = term.buffer.onBufferChange(reset);
    return {
        update(visible) {
            const active = readLayout(term, visible)?.active;
            if (active) previous = active;
        },
        dispose() { reset(); event.dispose(); resize.dispose(); buffer.dispose(); },
    };
}

module.exports = { attachVimDelete, deleteRegion };

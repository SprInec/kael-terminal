'use strict';

const { borderMetrics } = require('./canvas-pane-borders');

// tmux computes the proposed rectangle on a copy of its layout tree. It
// includes the space released by the source and both outer border cells.
const guide = 2, swap = 3;
const labels = ['', '', '拖到另一窗格', '交换位置', '左侧', '右侧', '上方', '下方'];

function parseDrop(message, cols, rows) {
    if (message.length > 144 || !/^1(?:;\d{1,10}){11}$/.test(message)) return;
    const [, windowId, source, target, a, b, action, small, left, top, right, bottom] = message.split(';').map(Number);
    if (action < guide || action >= labels.length || small > 1 ||
        (action === guide) !== (source === target) || left + 2 > right || top + 2 > bottom ||
        right >= cols || bottom >= rows - 1) return;
    return { windowId, source, target, a, b, action, small, left, top, right, bottom };
}

function dropBounds(drop, layout, metrics) {
    if (!drop || !layout || drop.windowId !== layout.windowId || layout.flags & 1 ||
        !layout.views.some(p => !p.floating && p.id === drop.source) ||
        !layout.views.some(p => !p.floating && p.id === drop.target)) return;
    const { width: cw, height: ch, gap, stroke } = metrics;
    const x = (drop.left + 1) * cw - gap - stroke;
    const y = (drop.top + 1) * ch - Math.floor((ch - stroke) / 2) - stroke + Math.floor(layout.bottom / 2);
    const right = drop.right * cw + gap + stroke;
    const bottom = drop.bottom * ch + gap + stroke;
    if (x < 0 || y < layout.bottom || right > layout.width || bottom > layout.footer) return;
    return { x, y, w: right - x, h: bottom - y };
}

function drawBadge(ctx, action, small, color, x, y, size) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 24, size / 24);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(0, 0, 24, 24, 6);
    ctx.fill();
    ctx.translate(12, 12);
    ctx.strokeStyle = '#102019';
    ctx.lineWidth = 2;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    const arrow = y => {
        ctx.moveTo(-7, y); ctx.lineTo(7, y);
        ctx.moveTo(2, y - 5); ctx.lineTo(7, y); ctx.lineTo(2, y + 5);
    };
    if (small) {
        ctx.moveTo(-5, -5); ctx.lineTo(5, 5); ctx.moveTo(-5, 5); ctx.lineTo(5, -5);
    } else if (action === swap) {
        for (let i = 0; i < 2; i++) {
            ctx.moveTo(-7, -3); ctx.lineTo(7, -3); ctx.lineTo(3, -7);
            ctx.rotate(Math.PI);
        }
    } else {
        const angle = action === guide ? -0.25 : [1, 0, -0.5, 0.5][action - 4];
        ctx.rotate(angle * Math.PI);
        arrow(0);
    }
    ctx.stroke();
    ctx.restore();
}

function drawDrop(ctx, drop, metrics, family, titleGaps) {
    const { width: w, height: h } = ctx.canvas;
    const { stroke, scale } = metrics;
    const { action, small, a, b } = drop;
    const accent = small ? '#ffb477' : action === swap ? '#84ceff' : '#b1e969';
    const tint = small ? '#442b19' : action === swap ? '#152e42' : '#203723';
    ctx.clearRect(0, 0, w, h);
    if (action !== guide) {
        // Translucency applies to the preview only. The underlying pane
        // keeps all its glyphs, Sixel image tiles and status colours.
        ctx.fillStyle = tint + 'b8';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = accent;
        ctx.lineWidth = stroke;
        ctx.strokeRect(stroke / 2, stroke / 2, w - stroke, h - stroke);
        // Respect existing title gaps along the proposed top edge.
        for (const [left, right] of titleGaps) ctx.clearRect(left, 0, right - left, stroke);
    }
    const pad = Math.round(12 * scale);
    const icon = Math.min(Math.round(20 * scale), w - 4 * stroke, h - 4 * stroke);
    if (icon < 6) return;
    const label = small ? '空间不足' : labels[action];
    let title = small || action === guide ? label : action === swap ?
        a + ' 与 ' + b + ' ' + label : a + ' 移到 ' + b + ' ' + label;
    let tip = small ? '请移到更大的窗格' : action === guide ? '边缘分屏  ·  中央交换' : '松开确认  ·  Esc 取消';
    const font = 'bold ' + Math.round(14 * scale) + 'px ' + family;
    const sub = Math.round(12 * scale) + 'px ' + family;
    const gap = Math.round(9 * scale);
    ctx.font = font;
    if (ctx.measureText(title).width + icon + gap + 3 * pad > w) title = label;
    if (ctx.measureText(title).width + icon + gap + 3 * pad > w) title = '';
    const titleWidth = icon + (title ? gap + Math.ceil(ctx.measureText(title).width) : 0);
    ctx.font = sub;
    if (!title || h < 84 * scale || ctx.measureText(tip).width + 3 * pad > w) tip = '';
    const line = tip ? Math.round(23 * scale) : 0;
    const width = Math.max(titleWidth, Math.ceil(ctx.measureText(tip).width)) + 2 * pad;
    const height = icon + line + 2 * pad;
    const ix = Math.round((w - titleWidth) / 2), iy = Math.round((h - icon - line) / 2);
    if (width + 4 * stroke <= w && height + 4 * stroke <= h) {
        ctx.fillStyle = '#101811f2';
        ctx.beginPath();
        ctx.roundRect(Math.round((w - width) / 2), iy - pad, width, height, 9 * scale);
        ctx.fill();
        ctx.lineWidth = stroke;
        ctx.strokeStyle = accent + '66';
        ctx.stroke();
    }
    drawBadge(ctx, action, small, accent, ix, iy, icon);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = accent;
    ctx.font = font;
    if (title) ctx.fillText(title, ix + icon + gap, iy + icon / 2);
    if (tip) {
        ctx.textAlign = 'center';
        ctx.fillStyle = '#b8c7b5';
        ctx.font = sub;
        ctx.fillText(tip, w / 2, iy + icon + line - 6 * scale);
    }
}

// Pre-7761 servers flatten the pane into one colour while dragging. A
// Powerline cap on its own would leave a pair of bright triangles floating
// on that tint. Only suppress caps on rows with an actual drop stroke.
function withLegacyDrop(layer, frames, draw) {
    if (!frames?.size) return draw();
    const tints = new Map();
    for (const [y, row] of frames) {
        let left;
        for (const [x, f] of row) {
            const edge = f.edges[2];
            if (!edge?.fill) continue;
            if (edge.mask === 14) left = x;
            if (edge.mask === 13 && left !== undefined) {
                tints.set(y, { left, right: x, bg: parseInt(edge.fill.slice(1), 16) });
                break;
            }
        }
    }
    if (!tints.size) return draw();
    const native = layer._drawChars;
    layer._drawChars = function (cell, x, y) {
        const tint = tints.get(y);
        if (tint && x > tint.left && x < tint.right && cell.isBgRGB() && cell.getBgColor() === tint.bg) {
            const char = cell.getChars();
            if (char === '' || char === '' || char === '' || char === '') return;
            if (cell.isFgRGB() && cell.getFgColor() === 0x17210f) {
                const fg = cell.fg;
                cell.fg = (fg & 0xff000000) | 0xdce5d3;
                try { return native.call(this, cell, x, y); } finally { cell.fg = fg; }
            }
        }
        return native.call(this, cell, x, y);
    };
    try { return draw(); } finally { layer._drawChars = native; }
}

function attachPaneDrop(term, panes, borders, renderer, onChange) {
    const screen = term._core?.screenElement, win = screen?.ownerDocument?.defaultView;
    if (!panes || !borders || !win || !term.parser?.registerOscHandler) return;
    let drop, canvas, frame, last, pressed;
    const events = new win.AbortController();
    const opts = { signal: events.signal, capture: true };
    function clear() {
        if (frame != null) win.cancelAnimationFrame(frame);
        canvas?.remove();
        const hadDrop = !!drop;
        drop = canvas = frame = last = undefined;
        if (hadDrop) onChange?.();
    }
    function update() {
        frame = undefined;
        if (!drop) return;
        const layout = panes.current;
        const metrics = borderMetrics(renderer.dimensions);
        const bounds = dropBounds(drop, layout, metrics);
        if (!bounds || term.buffer.active.type !== 'alternate') return clear();
        if (last === layout && canvas) return;
        last = layout;
        const { x, y, w, h } = bounds;
        if (!canvas) {
            canvas = screen.ownerDocument.createElement('canvas');
            canvas.className = 'kael-pane-drop';
            canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:9';
            canvas.setAttribute('aria-hidden', 'true');
            screen.appendChild(canvas);
        }
        canvas.width = w; canvas.height = h;
        Object.assign(canvas.style, { left: x * layout.sx + 'px', top: y * layout.sy + 'px',
            width: w * layout.sx + 'px', height: h * layout.sy + 'px' });
        const ctx = canvas.getContext('2d');
        if (!ctx) return clear();
        const titleGaps = [];
        for (let col = drop.left + 1; col < drop.right; col++) {
            const cell = borders.frameAt(col, drop.top);
            if (cell?.mode !== 1 || cell.boxGlyph) continue;
            const start = col * metrics.width - x;
            if (titleGaps.at(-1)?.[1] === start) titleGaps.at(-1)[1] += metrics.width;
            else titleGaps.push([start, start + metrics.width]);
        }
        drawDrop(ctx, drop, { ...metrics, scale: 1 / layout.sy }, term.options?.fontFamily || 'monospace', titleGaps);
        onChange?.();
    }
    const subscription = term.parser.registerOscHandler(7761, message => {
        const next = parseDrop(message, term.cols, term.rows);
        if (!next) { clear(); return true; }
        drop = next;
        last = undefined;
        // Motion between targets may carry no VT text and no renderRows.
        if (frame == null) frame = win.requestAnimationFrame(update);
        return true;
    });
    const mouse = term._core._mouseService;
    const report = mouse.getMouseReportCoords;
    function release() {
        if (pressed) screen.style.cursor = pressed.cursor;
        pressed = undefined;
    }
    function cancel() {
        // Finish the native gesture on the status row, which is never a
        // drop target. This also removes xterm's document drag listeners.
        if (pressed && panes.current && term.buffer.active.type === 'alternate') {
            const rect = screen.getBoundingClientRect();
            screen.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, button: 0,
                clientX: rect.left + 1, clientY: rect.top + panes.current.footer * panes.current.sy + 1 }));
        }
        release();
        clear();
    }
    screen.addEventListener('pointerdown', ev => {
        const layout = panes.current;
        if (!layout || ev.button !== 0 || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey ||
            layout.flags & 3 || term.modes?.mouseTrackingMode === 'none') return;
        const point = report.call(mouse, ev, screen);
        const edge = point && borders.frameAt(point.col, point.row);
        if (!edge || edge.floating || edge.boxGlyph || edge.mode !== 1) return;
        pressed = { cursor: screen.style.cursor };
        screen.style.cursor = 'grabbing';
        if (ev.isTrusted && screen.setPointerCapture && !screen.hasPointerCapture(ev.pointerId)) {
            try { screen.setPointerCapture(ev.pointerId); }
            catch (error) { if (error.name !== 'NotFoundError') throw error; }
        }
    }, opts);
    // xterm clamps out-of-bounds coordinates into the nearest pane. A
    // release in a margin or outside the window should cancel, not move it.
    const mappedReport = function (event, element, ...args) {
        const layout = panes.current;
        const up = event.type === 'mouseup';
        if (pressed && layout && element === screen &&
            (event.type === 'mousemove' || event.type === 'mouseup')) {
            const rect = screen.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX >= rect.right ||
                event.clientY < rect.top + layout.bottom * layout.sy) {
                event = { clientX: rect.left + 1, clientY: rect.top + layout.footer * layout.sy + 1 };
            }
        }
        const position = report.call(this, event, element, ...args);
        if (pressed && element === screen && up) release();
        return position;
    };
    mouse.getMouseReportCoords = mappedReport;
    win.addEventListener('mouseup', () => {
        const owner = pressed;
        if (owner) win.setTimeout(() => { if (pressed === owner) release(); }, 0);
    }, opts);
    win.addEventListener('blur', cancel, { ...opts, capture: false });
    screen.addEventListener('pointercancel', cancel, opts);
    const resize = term.onResize(clear);
    const buffer = term.buffer.onBufferChange(() => { clear(); release(); });
    return { update, get active() { return !!canvas; }, dispose() {
        events.abort();
        clear();
        release();
        resize.dispose();
        buffer.dispose();
        subscription.dispose();
        if (mouse.getMouseReportCoords === mappedReport) mouse.getMouseReportCoords = report;
    } };
}

module.exports = { attachPaneDrop, parseDrop, dropBounds, withLegacyDrop };

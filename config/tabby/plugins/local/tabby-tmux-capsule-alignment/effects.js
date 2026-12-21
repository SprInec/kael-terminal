'use strict';

const { matrixSaver } = require('./matrix-saver');
const { createEnterFeedback } = require('./enter-feedback');

// The overlay never writes to the PTY or replaces an xterm key handler.
function attachEffects(term, settings = {}, visibleFrames) {
    if (settings.enabled === false) return;
    const root = term.element;
    const doc = root?.ownerDocument;
    const win = doc?.defaultView;
    if (!win) return;
    const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
    const idle = settings.idleSeconds ?? 120;
    const events = new win.AbortController();
    const enter = settings.enterFeedback !== false && term.onRender ?
        createEnterFeedback(term, events, visibleFrames, cursorPane) : null;
    const typing = settings.typingGlow !== false && term.onRender ? attachTypingGlow(term, reduced, events) : null;
    let timer, frame, canvas, scattering, sleeping = false;
    const deletion = settings.deleteFall !== false && term.onRender ?
        attachDeleteScatter(term, reduced, events, visibleFrames, (pane, glyphs) => {
            if (scattering && samePane(pane, scattering.pane)) scattering.queue.push(...glyphs);
            else play('delete', pane, glyphs);
        }) : null;

    function stop() {
        win.cancelAnimationFrame(frame);
        canvas?.remove();
        canvas = scattering = undefined;
        sleeping = false;
    }

    function play(kind, pane, edits) {
        stop();
        const screen = root.querySelector('.xterm-screen');
        if (!screen?.clientWidth || !screen.clientHeight || reduced.matches || doc.hidden ||
            !doc.hasFocus() || !root.contains(doc.activeElement)) return;
        // Tabby's positioned host includes the margins and title above the xterm grid.
        const saver = kind === 'matrix';
        const host = saver ? (root.closest?.('.content')?.parentElement ?? screen) : screen;
        let w = host.clientWidth, h = host.clientHeight;
        let position = 'inset:0;width:100%;height:100%';
        if (!saver) {
            pane ??= cursorPane(term, visibleFrames?.());
            if (!pane) return;
            const x = Math.ceil(w * pane.left / term.cols);
            const y = Math.ceil(h * pane.top / term.rows);
            w = Math.floor(w * (pane.left + pane.cols) / term.cols) - x;
            h = Math.floor(h * (pane.top + pane.rows) / term.rows) - y;
            position = `left:${x}px;top:${y}px`;
        }
        if (w <= 0 || h <= 0) return;
        const layer = doc.createElement('canvas');
        const ctx = layer.getContext('2d');
        if (!ctx) return;
        canvas = layer;
        layer.width = w;
        layer.height = h;
        layer.style.cssText = `position:absolute;${position};pointer-events:none;z-index:12`;
        layer.setAttribute('aria-hidden', 'true');
        host.appendChild(layer);
        sleeping = saver;
        if (saver) {
            layer.className = 'kael-matrix-saver';
            layer.style.background = '#010906';
        }
        if (edits) {
            layer.className = 'kael-delete-scatter';
            scattering = { pane, queue: edits };
        }
        let draw = sleeping ? matrixSaver(ctx, w, h) :
            edits ? deleteScatter(ctx, w, h, term, pane, edits) : clearFall(ctx, w, h, term, pane);
        const start = win.performance.now();
        let previous = -Infinity;
        function tick(now) {
            if (!layer.isConnected || !screen.clientWidth) return stop();
            if (now - previous >= (sleeping ? 32 : 0)) {
                previous = now;
                if (sleeping && (host.clientWidth !== w || host.clientHeight !== h)) {
                    w = layer.width = host.clientWidth;
                    h = layer.height = host.clientHeight;
                    if (!w || !h) return stop();
                    draw = matrixSaver(ctx, w, h);
                }
                if (!sleeping) ctx.clearRect(0, 0, w, h);
                if (!draw((now - start) / 1000)) return stop();
            }
            frame = win.requestAnimationFrame(tick);
        }
        frame = win.requestAnimationFrame(tick);
    }

    function activity() {
        if (sleeping) stop();
        win.clearTimeout(timer);
        if (idle > 0 && !reduced.matches && !doc.hidden && doc.hasFocus() &&
            root.contains(doc.activeElement)) {
            timer = win.setTimeout(() => play('matrix'), idle * 1000);
        }
    }
    function reset() {
        enter?.stop();
        deletion?.clear();
        typing?.clear();
        stop();
        activity();
    }
    const options = { signal: events.signal, passive: true, capture: true };
    for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown', 'paste', 'focusin']) {
        root.addEventListener(type, activity, options);
    }
    root.addEventListener('focusout', reset, options);
    win.addEventListener('blur', reset, options);
    win.addEventListener('focus', activity, options);
    doc.addEventListener('visibilitychange', reset, options);
    reduced.addEventListener('change', reset, options);
    const resize = term.onResize(() => { if (!sleeping) reset(); });
    const key = term.onKey(({ key, domEvent }) => {
        if (reduced.matches || domEvent.repeat || domEvent.isComposing) return;
        const buf = term.buffer.active;
        if (buf.viewportY !== buf.baseY) return;
        if (key === '\x0c') return play('fall');
        if (key !== '\r' || domEvent.altKey || domEvent.ctrlKey || domEvent.shiftKey || domEvent.metaKey) return;
        const line = buf.getLine(buf.baseY + buf.cursorY);
        const end = line?.translateToString(true, Math.max(0, buf.cursorX - 8), buf.cursorX);
        if (/(?:^|\s)clear\s*$/.test(end)) play('fall');
        else enter?.play();
    });
    activity();
    return { dispose() {
        events.abort();
        enter?.dispose();
        deletion?.dispose();
        typing?.dispose();
        resize.dispose();
        key.dispose();
        win.clearTimeout(timer);
        stop();
    } };
}

// Arm the effect only for direct input. Keep coordinates and a count, never
// the keystrokes. The glow uses the pixels that xterm actually displays.
function attachTypingGlow(term, reduced, events) {
    const root = term.element;
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    const active = new Set();
    let pending;

    function clear() {
        pending = undefined;
        for (const item of active) item.cancel();
        active.clear();
    }

    function arm(count) {
        const buf = term.buffer.active;
        if (reduced.matches || buf.baseY !== buf.viewportY || count < 1 || count > 16) return;
        const now = win.performance.now();
        if (pending && pending.x === buf.cursorX && pending.y === buf.cursorY && now - pending.at < 150) {
            count += pending.count;
        }
        pending = { x: buf.cursorX, y: buf.cursorY, count: Math.min(16, count), at: now };
    }

    const opts = { signal: events.signal, capture: true, passive: true };
    for (const type of ['paste', 'pointerdown', 'compositionstart']) root.addEventListener(type, clear, opts);
    root.addEventListener('compositionend', e => arm(Array.from(e.data ?? '').length), opts);
    const input = term.onKey(({ key, domEvent }) => {
        if (domEvent.isComposing) return;
        if (domEvent.ctrlKey || domEvent.altKey || domEvent.metaKey ||
            !/^[^\s\p{Cc}]$/u.test(key)) return clear();
        arm(1);
    });

    const render = term.onRender(({ start, end }) => {
        if (!pending) return;
        const { x, y, count, at } = pending;
        const buf = term.buffer.active;
        if (reduced.matches || doc.hidden || !doc.hasFocus() || !root.contains(doc.activeElement) ||
            win.performance.now() - at > 350 || buf.baseY !== buf.viewportY || buf.cursorY !== y ||
            buf.cursorX < x || buf.cursorX > x + count * 2) return clear();
        if (y < start || y > end || buf.cursorX === x) return;
        pending = undefined;
        const line = buf.getLine(buf.baseY + y);
        const source = root.querySelector('canvas.xterm-text-layer');
        const cell = term._core?._renderService?.dimensions?.device?.cell;
        if (!line || !source || !cell || !source.width || !source.height) return;
        let visible = 0;
        for (let i = x; i < buf.cursorX; i++) {
            const c = line.getCell(i);
            if (!c || c.isInvisible()) return;
            if (c.getWidth() && c.getChars().trim()) visible++;
        }
        if (!visible || visible > count) return;
        const w = cell.width * (buf.cursorX - x), h = cell.height;
        const glow = doc.createElement('canvas');
        glow.width = w;
        glow.height = h;
        glow.className = 'kael-typing-glow';
        glow.setAttribute('aria-hidden', 'true');
        const ctx = glow.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(source, x * cell.width, y * h, w, h, 0, 0, w, h);
        const bg = term._core._themeService?.colors.background.rgba >>> 8;
        const light = ((bg >> 8) & 255) > 150;
        const sx = 100 / source.width, sy = 100 / source.height;
        glow.style.cssText = `position:absolute;pointer-events:none;z-index:4;` +
            `left:${x * cell.width * sx}%;top:${y * h * sy}%;width:${w * sx}%;height:${h * sy}%;` +
            `mix-blend-mode:${light ? 'multiply' : 'screen'};filter:contrast(1.65) blur(1.35px)`;
        source.parentElement.appendChild(glow);
        const anim = glow.animate([{ opacity: 0.15 }, { opacity: light ? 0.42 : 0.8, offset: 0.15 },
            { opacity: 0 }], { duration: 245, easing: 'ease-out', fill: 'both' });
        const remove = () => { glow.remove(); active.delete(item); };
        const item = { cancel() { anim.cancel(); remove(); } };
        anim.onfinish = remove;
        if (active.size >= 6) active.values().next().value.cancel();
        active.add(item);
    });
    return { clear, dispose() { clear(); input.dispose(); render.dispose(); } };
}

// Kael tmux marks border and title cells with OSC 7757. Follow the cursor's
// row first, then stop at the first border across that span in either direction.
function cursorPane(term, frames) {
    const buf = term.buffer.active;
    if (!frames?.size) {
        // Avoid spilling across panes while tmux is repainting its alternate screen.
        if (buf.type === 'alternate') return null;
        return { left: 0, top: 0, cols: term.cols, rows: term.rows };
    }
    const { cursorX: x, cursorY: y } = buf;
    const borders = frames.get(y);
    if (!borders || borders.has(x)) return null;
    let left = x, right = x;
    while (left > 0 && !borders.has(left - 1)) left--;
    while (right + 1 < term.cols && !borders.has(right + 1)) right++;
    function blocked(row) {
        for (const col of frames.get(row)?.keys() ?? []) {
            if (col >= left && col <= right) return true;
        }
        return false;
    }
    let top = y, bottom = y;
    while (top > 0 && !blocked(top - 1)) top--;
    while (bottom + 1 < term.rows && !blocked(bottom + 1)) bottom++;
    // Incomplete frames can't safely distinguish pane contents from the status bar.
    if (!left || !top || right >= term.cols - 1 || bottom >= term.rows - 1) return null;
    return { left, top, cols: right - left + 1, rows: bottom - top + 1 };
}

function textColor(cell, colors, options) {
    const inverse = cell.isInverse();
    let index = inverse ? cell.getBgColor() : cell.getFgColor();
    if (inverse ? cell.isBgRGB() : cell.isFgRGB()) {
        return '#' + index.toString(16).padStart(6, '0');
    }
    if (inverse ? cell.isBgPalette() : cell.isFgPalette()) {
        if (!inverse && index < 8 && cell.isBold() && options.drawBoldTextInBrightColors) index += 8;
        if (colors?.ansi?.[index]) return colors.ansi[index].css;
    }
    const key = inverse ? 'background' : 'foreground';
    return colors?.[key]?.css ?? options.theme?.[key] ?? (inverse ? '#000' : '#fff');
}

// Only animate an edit after the terminal has echoed it. Cursor movement
// identifies a backward deletion even when the line contains repeated text.
const deleteKeys = new Map([
    ['\x7f', 'back'], ['\x08', 'back'], ['\x1b[3~', 'forward'],
    ['\x17', 'word'], ['\x15', 'left'], ['\x0b', 'right'],
]);

function deletedRange(old, next, x, end, kind, count) {
    const backward = kind === 'back' || kind === 'word' || kind === 'left';
    if (backward ? end >= x : end !== x) return;
    const first = backward ? end : x;
    if (first < 0 || first >= old.length) return;
    const same = (a, b) => a?.glyph === b?.glyph && a?.width === b?.width;
    for (let i = 0; i < first; i++) if (!same(old[i], next[i])) return;
    let last = x;
    if (kind === 'right') {
        last = old.length;
        while (last > first && same(old[last - 1], next[last - 1])) last--;
        for (let i = first; i < last; i++) if (next[i]?.glyph?.trim()) return;
    } else if (kind === 'forward') {
        // Try each possible batched repeat, keeping the unchanged suffix.
        for (let n = 0; n < count && last < old.length; n++) {
            last += old[last]?.width || 1;
            if (old.slice(last).every((c, i) => same(c, next[first + i])) &&
                next.slice(old.length - (last - first)).every(c => !c?.glyph?.trim())) break;
            if (n + 1 === count) return;
        }
    } else if (kind === 'back' && old.slice(first, last).filter(c => c?.width).length > count) {
        return;
    }
    // Zsh autosuggestions can replace deleted text with a dim version.
    if (!old.some((c, i) => i >= first && (!same(c, next[i]) || c?.alpha !== next[i]?.alpha ||
        c?.color !== next[i]?.color))) return;
    return [first, last];
}

function attachDeleteScatter(term, reduced, events, visibleFrames, scatter) {
    const root = term.element, win = root.ownerDocument.defaultView;
    let pending, timeout;
    function clear() {
        pending = undefined;
        win.clearTimeout(timeout);
    }
    function read(buf, pane) {
        const line = buf.getLine(buf.baseY + buf.cursorY);
        const sample = glyphReader(term);
        return Array.from({ length: pane.cols }, (_, i) => sample(line?.getCell(pane.left + i)));
    }
    const opts = { signal: events.signal, passive: true, capture: true };
    for (const type of ['paste', 'pointerdown', 'compositionstart', 'wheel']) root.addEventListener(type, clear, opts);
    const input = term.onKey(({ key, domEvent }) => {
        const kind = deleteKeys.get(key);
        const buf = term.buffer.active;
        if (!kind || domEvent.isComposing || reduced.matches || buf.viewportY !== buf.baseY) return clear();
        const pane = cursorPane(term, visibleFrames?.());
        if (!pane) return clear();
        const x = buf.cursorX - pane.left;
        if (pending && pending.kind === kind && pending.x === x && pending.row === buf.cursorY) {
            pending.count++;
        } else {
            pending = { kind, pane, x, row: buf.cursorY, cells: read(buf, pane), count: 1 };
        }
        win.clearTimeout(timeout);
        timeout = win.setTimeout(clear, 400);
    });
    const render = term.onRender(({ start, end }) => {
        if (!pending) return;
        const { pane, row, x, cells, kind, count } = pending;
        const buf = term.buffer.active;
        if (reduced.matches || buf.viewportY !== buf.baseY || row !== buf.cursorY) return clear();
        if (row < start || row > end) return;
        const current = cursorPane(term, visibleFrames?.());
        if (!current || !samePane(current, pane)) return clear();
        const next = read(buf, pane);
        const range = deletedRange(cells, next, x, buf.cursorX - pane.left, kind, count);
        if (!range) return;
        clear();
        const removed = [];
        for (let i = range[0]; i < range[1]; i++) {
            if (cells[i]?.glyph.trim()) removed.push({ ...cells[i], col: i, row: row - pane.top });
        }
        if (removed.length) scatter(pane, removed);
    });
    return { clear, dispose() { clear(); input.dispose(); render.dispose(); } };
}

function samePane(a, b) {
    return a.left === b.left && a.top === b.top && a.cols === b.cols && a.rows === b.rows;
}

function glyphReader(term) {
    const options = term.options ?? {};
    const core = term._core;
    const colors = core?._themeService?.colors ??
        core?._renderService?._renderer?.value?._renderLayers?.[0]?._themeService?.colors ??
        core?._colorManager?.colors;
    return entry => {
        if (!entry || entry.isInvisible?.() || entry.getWidth?.() === 0) return null;
        const glyph = entry.getChars();
        if (!glyph.trim()) return null;
        const weight = entry.isBold() ? options.fontWeightBold ?? 'bold' : options.fontWeight ?? 'normal';
        return { glyph, width: entry.getWidth?.() || 1, color: textColor(entry, colors, options),
            font: (entry.isItalic() ? 'italic ' : '') + weight + ' ', alpha: entry.isDim() ? 0.5 : 1 };
    };
}

function glyphFont(term, cell) {
    const options = term.options ?? {};
    return (options.fontSize ?? cell * 0.7) + 'px ' + (options.fontFamily ?? 'monospace');
}

// Sample the original strokes once. Store only particle positions and colors
// after the edit, and never sample the visible canvas or the new input.
function deleteScatter(ctx, w, h, term, { cols, rows }, edits) {
    const width = w / cols, cell = h / rows;
    const font = glyphFont(term, cell);
    const mask = ctx.canvas.ownerDocument.createElement('canvas');
    mask.width = Math.ceil(2 * width) + 2;
    mask.height = Math.ceil(cell);
    const pen = mask.getContext('2d', { willReadFrequently: true });
    if (!pen?.getImageData) return () => false;
    pen.textBaseline = 'middle';
    const particles = [];

    function emit(bit, now) {
        pen.clearRect(0, 0, mask.width, mask.height);
        pen.font = bit.font + font;
        pen.fillText(bit.glyph, 1, mask.height / 2);
        const pixels = pen.getImageData(0, 0, mask.width, mask.height).data;
        const ink = [];
        for (let i = 3; i < pixels.length; i += 4) {
            if (pixels[i] >= 48) ink.push(i >> 2);
        }
        const count = Math.min(ink.length, 18 * bit.width);
        for (let i = 0; i < count; i++) {
            const pixel = ink[Math.floor((i + Math.random()) * ink.length / count)];
            const localX = pixel % mask.width - 0.5;
            const x = bit.col * width + localX;
            const y = (bit.row + 0.5) * cell + Math.floor(pixel / mask.width) + 0.5 - mask.height / 2;
            // The leading edge lifts off first. Sample motion parameters once
            // so trajectories stay continuous at any refresh rate.
            const lag = Math.max(0, 1 - localX / (bit.width * width));
            const reach = Math.max(0, w - x - 1);
            particles.push({
                x, y, color: bit.color, alpha: bit.alpha,
                start: now + 0.032 * lag + 0.025 * Math.random(),
                life: 0.28 + 0.14 * Math.random(),
                dx: Math.min(width * (2.4 + Math.random() * 4.2), reach * (0.55 + 0.43 * Math.random())),
                dy: cell * (Math.random() - 0.5) * 1.15,
                phase: Math.random() * Math.PI * 2,
                size: Math.min(2.5, cell * (0.05 + 0.06 * Math.random())),
            });
        }
    }

    return now => {
        if (edits.length) {
            for (let i = Math.max(0, edits.length - 256); i < edits.length; i++) emit(edits[i], now);
            edits.length = 0;
            pen.clearRect(0, 0, mask.width, mask.height);
            if (particles.length > 4608) particles.splice(0, particles.length - 4608);
        }
        let keep = 0;
        for (const f of particles) {
            const t = Math.max(0, (now - f.start) / f.life);
            if (t >= 1) continue;
            particles[keep++] = f;
            const drift = t * (2 - t);
            const swirl = Math.sin(Math.PI * t) * Math.sin(f.phase + 6 * t) * cell * 0.14;
            const size = f.size * (1 - 0.7 * t);
            ctx.globalAlpha = f.alpha * (1 - t * t) * 0.9;
            ctx.fillStyle = f.color;
            ctx.fillRect(f.x + f.dx * drift - size / 2, f.y + f.dy * drift + swirl - size / 2, size, size);
        }
        particles.length = keep;
        return keep > 0;
    };
}

// Ctrl+L and clear retain the full-pane character fall.
function clearFall(ctx, w, h, term, { left, top, cols, rows }) {
    const buf = term.buffer.active;
    const bits = [];
    const cell = h / rows;
    const font = glyphFont(term, cell);
    const sample = glyphReader(term);
    ctx.textBaseline = 'middle';
    for (let y = 0; y < rows; y++) {
        const line = buf.getLine(buf.viewportY + top + y);
        for (let x = 0; x < cols; x++) {
            const glyph = sample(line?.getCell(left + x));
            if (glyph) bits.push({ ...glyph, x: x * w / cols, y: (y + 0.5) * cell,
                delay: Math.random() * 0.12, vx: (Math.random() - 0.5) * 50 });
        }
    }
    let currentFont;
    return t => {
        let keep = 0;
        for (const bit of bits) {
            const p = Math.max(0, t - bit.delay) / 0.48;
            const y = bit.y + h * p * p;
            if (p >= 1 || y - cell > h) continue;
            bits[keep++] = bit;
            if (currentFont !== bit.font) ctx.font = (currentFont = bit.font) + font;
            ctx.globalAlpha = bit.alpha * (1 - p);
            ctx.fillStyle = bit.color;
            ctx.fillText(bit.glyph, bit.x + bit.vx * p, y);
        }
        bits.length = keep;
        return keep > 0;
    };
}

module.exports = { attachEffects, deletedRange };

'use strict';

const { shape } = require('./liquid-cursor');

const mainPrompt = /^(?:❯|❮|[$#%]|(?:\S+@\S+|\[[^\]]+\])[$#%]) /u;
const continuation = /^(?:∙|>) /u;
const clamp = x => Math.min(1, Math.max(0, x));
const ease = x => clamp(x) ** 2 * (3 - 2 * clamp(x));

// Fingerprint only the visible span. A redraw or scroll must never replay a
// submitted command over unrelated output. Do not retain the input string.
function fingerprint(line, left, end) {
    if (!line) return null;
    let hash = 2166136261;
    for (let i = left; i < end; i++) {
        const cell = line.getCell(i);
        if (!cell || cell.isInvisible()) return null;
        const text = cell.getChars();
        hash = Math.imul(hash ^ cell.getWidth(), 16777619);
        for (let j = 0; j < text.length; j++) hash = Math.imul(hash ^ text.charCodeAt(j), 16777619);
    }
    return hash;
}

// Work in terminal columns, not JavaScript string offsets. Stop at the cursor:
// a dim autosuggestion to its right has not been submitted.
function commandRows(buf, pane) {
    const { left, top, cols } = pane;
    const rows = [];
    for (let y = buf.cursorY; y >= top && rows.length < 12; y--) {
        const line = buf.getLine(buf.baseY + y);
        if (!line) return null;
        const end = y === buf.cursorY ? Math.min(left + cols, buf.cursorX) : left + cols;
        if (end < left) return null;
        const text = line.translateToString(false, left, end);
        const wrapped = Boolean(line.isWrapped);
        const prompt = !wrapped && text.match(mainPrompt);
        const more = !wrapped && text.match(continuation);
        const marker = prompt || more;
        let start = left;
        if (marker) {
            let length = 0;
            while (length < marker[0].length && start < end) {
                const cell = line.getCell(start);
                length += cell.getChars().length || 1;
                start += cell.getWidth() || 1;
            }
        }
        let right = start;
        for (let x = start; x < end; x++) {
            const cell = line.getCell(x);
            if (!cell || cell.isInvisible()) return null;
            if (cell.getChars().trim()) right = Math.min(end, x + cell.getWidth());
        }
        const signature = fingerprint(line, left, right);
        if (signature === null) return null;
        rows.push({ y, start, end: right, signature });
        if (prompt) return rows;
        // tmux redraws wrapped lines as separate physical rows.
        if (!more && !wrapped && (buf.type !== 'alternate' ||
            !buf.getLine(buf.baseY + y - 1)?.getCell(left + cols - 1)?.getChars())) return null;
    }
    return null;
}

// Kael Starship prints its OS / host / clock ribbon above the input marker.
// Work backwards from the rightmost occupied cell, including wrapped prompts.
function starshipRows(buf, pane, command) {
    const marker = command.at(-1);
    if (!command.some(r => r.end > r.start) ||
        !/^[❯❮]$/.test(buf.getLine(buf.baseY + marker.y)?.getCell(pane.left)?.getChars())) return [];
    const rows = [];
    const { left, top, cols } = pane;
    let text = '';
    for (let y = marker.y - 1; y >= top && rows.length < 8; y--) {
        const line = buf.getLine(buf.baseY + y);
        if (!line) break;
        let end = left;
        for (let x = left; x < left + cols; x++) {
            const c = line.getCell(x);
            if (!c || c.isInvisible()) return [];
            if (c.getChars().trim()) end = Math.min(left + cols, x + c.getWidth());
        }
        if (end === left) break;
        text = line.translateToString(false, left, left + cols) + text;
        rows.push({ y, start: left, end, signature: fingerprint(line, left, end) });
        const icon = line.getCell(left);
        if ((icon.isFgRGB?.() && icon.getFgColor() === 0xeaa06c) ||
            (/^\p{Co}/u.test(text) && /\b\d\d:\d\d:\d\d\b/.test(text))) return rows;
        if (!line.isWrapped && buf.type !== 'alternate') break;
    }
    return [];
}

// Leave the original type in place. Extract only stroke pixels for the light
// pass so cell backgrounds cannot turn into a bright bar.
function strokeMask(source, row, cw, ch, light) {
    const mask = source.ownerDocument.createElement('canvas');
    mask.width = (row.end - row.start) * cw;
    mask.height = ch;
    const pen = mask.getContext('2d', { willReadFrequently: true });
    if (!pen) return null;
    pen.drawImage(source, row.start * cw, row.y * ch, mask.width, ch, 0, 0, mask.width, ch);
    let image;
    try {
        image = pen.getImageData(0, 0, mask.width, ch);
    } catch (error) {
        if (error.name === 'SecurityError') return null;
        throw error;
    }
    const data = image.data;
    const pixels = new Uint32Array(data.buffer);
    for (let left = 0; left < mask.width; left += cw) {
        // A wide glyph can touch the top-left pixel. Use the modal colour
        // along the top and bottom edges instead of assuming it is blank.
        const counts = new Map();
        let best = 0, bg = left * 4;
        for (const y of [0, ch - 1]) {
            for (let x = left; x < left + cw; x++) {
                const index = y * mask.width + x;
                const count = (counts.get(pixels[index]) ?? 0) + 1;
                counts.set(pixels[index], count);
                if (count > best) {
                    best = count;
                    bg = index * 4;
                }
            }
        }
        const r = data[bg], g = data[bg + 1], b = data[bg + 2];
        for (let y = 0; y < ch; y++) {
            for (let x = left; x < left + cw; x++) {
                const i = (y * mask.width + x) * 4;
                const contrast = Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g), Math.abs(data[i + 2] - b));
                data[i + 3] *= clamp((contrast - 8) / 85);
                for (let k = 0; k < 3; k++) {
                    const v = data[i + k];
                    data[i + k] = light ? v * 0.45 : v + (255 - v) * 0.42;
                }
            }
        }
    }
    pen.putImageData(image, 0, 0);
    return mask;
}

function createEnterFeedback(term, events, visibleFrames, cursorPane) {
    const root = term.element, doc = root.ownerDocument, win = doc.defaultView;
    let layer, frame, render, hidden, handoff, last = -Infinity;

    function stop() {
        win.cancelAnimationFrame(frame);
        render?.dispose();
        hidden?.cancel();
        handoff?.cancel();
        layer?.remove();
        layer = render = hidden = handoff = undefined;
    }
    const opts = { signal: events.signal, capture: true, passive: true };
    for (const event of ['keydown', 'pointerdown', 'wheel', 'paste', 'compositionstart']) {
        root.addEventListener(event, stop, opts);
    }
    const buffer = term.buffer.onBufferChange?.(stop);

    function play() {
        stop();
        const buf = term.buffer.active;
        const core = term._core;
        const source = root.querySelector('canvas.xterm-text-layer');
        const dims = core?._renderService?.dimensions;
        if (!source?.width || !source.height || !dims?.device?.cell || !dims.css?.cell?.width || !doc.hasFocus() ||
            !root.contains(doc.activeElement) || core.coreService?.isCursorHidden ||
            buf.baseY !== buf.viewportY || doc.hidden) return;
        const pane = cursorPane(term, visibleFrames?.());
        if (!pane) return;
        if (buf.type === 'alternate') {
            const title = buf.getLine(buf.baseY + pane.top - 1)?.translateToString(true, pane.left, pane.left + pane.cols);
            if (/\b(n?vim|vi|view|yazi|less|htop|btop|fzf|gitui|gitoui)\b/i.test(title)) return;
        }
        const command = commandRows(buf, pane);
        if (!command) return;
        const rows = starshipRows(buf, pane, command);
        const firstRow = rows.at(-1)?.y ?? buf.cursorY;
        const rowCount = buf.cursorY - firstRow + 1;
        const cells = rows.reduce((n, row) => n + row.end - row.start, 0);
        const { width: cw, height: ch } = dims.device.cell;
        if (!cw || !ch) return;
        const scale = cw / dims.css.cell.width;
        const bg = core._themeService?.colors.background.rgba >>> 8;
        const light = ((bg >> 8) & 255) > 150;
        const col = Math.min(buf.cursorX, pane.left + pane.cols - 1);
        const cursor = shape(term.options.cursorStyle, col, buf.cursorY, 1, cw / scale, ch / scale, scale);
        const x = pane.left * cw, y = firstRow * ch;
        const width = pane.cols * cw, height = ch * rowCount;
        const masks = [];
        let offset = 0;
        for (const row of rows) {
            if (row.start === row.end) continue;
            const mask = strokeMask(source, row, cw, ch, light);
            if (mask) masks.push({ row, mask, offset });
            offset += cw * (row.end - row.start);
        }
        layer = doc.createElement('canvas');
        layer.className = 'kael-enter-feedback';
        layer.setAttribute('aria-hidden', 'true');
        layer.width = width;
        layer.height = height;
        layer.style.cssText = `position:absolute;pointer-events:none;z-index:6;left:${100 * pane.left / term.cols}%;` +
            `top:${100 * firstRow / term.rows}%;width:${100 * pane.cols / term.cols}%;height:${100 * rowCount / term.rows}%`;
        const ctx = layer.getContext('2d');
        if (!ctx) return stop();
        source.parentElement.appendChild(layer);
        const start = win.performance.now();
        const gain = start - last < 300 ? 0.48 : 1;
        last = start;
        const duration = cells ? Math.min(320, 180 + cells * 2.5) : 140;
        const radius = cw * Math.min(12, Math.max(2.5, cells * 0.32));
        const clip = root.querySelector('.kael-liquid-cursor');
        // Suppress the stationary cursor only until the actual handoff.
        if (clip?.style.display === 'block') {
            hidden = clip.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 140 });
        }
        const initialX = buf.cursorX, initialY = buf.cursorY;
        let moved = false, scroll = 0;
        const matches = (active, shift) => rows.every(row =>
            fingerprint(active.getLine(active.baseY + row.y - shift), pane.left, row.end) === row.signature);
        render = term.onRender(() => {
            const active = term.buffer.active;
            if (active.baseY !== active.viewportY || active.cursorY < pane.top ||
                active.cursorY >= pane.top + pane.rows || active.cursorX < pane.left ||
                active.cursorX > pane.left + pane.cols) return stop();
            if (active.type === 'alternate') {
                const current = cursorPane(term, visibleFrames?.());
                if (!current || current.left !== pane.left || current.top !== pane.top ||
                    current.cols !== pane.cols || current.rows !== pane.rows) return stop();
            }
            if (!matches(active, scroll)) {
                // tmux can scroll a pane without advancing the outer buffer.
                let shift = scroll + 1;
                const max = Math.min(firstRow - pane.top, scroll + 4);
                while (shift <= max && !matches(active, shift)) shift++;
                if (shift > max) return stop();
                scroll = shift;
                layer.style.top = 100 * (firstRow - scroll) / term.rows + '%';
            }
            if (!moved && (active.cursorX !== initialX || active.cursorY !== initialY || scroll)) {
                moved = true;
                if (hidden) {
                    hidden.cancel();
                    handoff = clip.animate([{ opacity: 0.18 }, { opacity: 1 }],
                        { duration: 110, easing: 'ease-out' });
                }
            }
        });

        function tick(now) {
            const ms = Math.max(0, now - start);
            if (ms >= duration || !layer.isConnected) return stop();
            ctx.clearRect(0, 0, width, height);
            if (cells && ms > 45) {
                const progress = (ms - 45) / (duration - 45);
                const distance = progress * (offset + 2 * radius) - radius;
                ctx.save();
                ctx.globalAlpha = gain;
                ctx.shadowColor = light ? '#197c9e' : '#a7fff4';
                ctx.shadowBlur = 3.5 * scale;
                for (const { row, mask, offset: at } of masks) {
                    const center = mask.width - (distance - at);
                    if (center < -radius || center > mask.width + radius) continue;
                    const left = row.start * cw - x, top = row.y * ch - y;
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(left, top, mask.width, ch);
                    ctx.clip();
                    ctx.drawImage(mask, left, top);
                    const peak = left + center;
                    const fade = ctx.createLinearGradient(peak - radius, 0, peak + radius, 0);
                    fade.addColorStop(0, 'transparent');
                    fade.addColorStop(0.45, '#fff');
                    fade.addColorStop(1, 'transparent');
                    ctx.globalCompositeOperation = 'destination-in';
                    ctx.shadowBlur = 0;
                    ctx.globalAlpha = 1;
                    ctx.fillStyle = fade;
                    ctx.fillRect(left, top, mask.width, ch);
                    ctx.restore();
                }
                ctx.restore();
            }
            if (ms < 140) {
                const f = ms < 40 ? 1 - 0.35 * ease(ms / 40) : ms < 95 ?
                    0.65 + 0.6 * ease((ms - 40) / 55) : 1.25 - 0.25 * ease((ms - 95) / 45);
                const w = cursor.w * scale * f;
                ctx.globalAlpha = gain * (moved ? ease((140 - ms) / 85) : 1) * (term.options.cursorStyle === 'block' ? 0.6 : 1);
                ctx.fillStyle = light ? '#345569' : '#effffa';
                ctx.shadowColor = light ? '#238ca5' : '#8ceeff';
                ctx.shadowBlur = scale * 5 * Math.sin(Math.PI * ms / 140);
                ctx.fillRect((cursor.x + cursor.w / 2) * scale - x - w / 2,
                    cursor.y * scale - y, w, cursor.h * scale);
                ctx.shadowBlur = 0;
            }
            frame = win.requestAnimationFrame(tick);
        }
        tick(start);
    }
    return { play, stop, dispose() { stop(); buffer?.dispose(); } };
}

module.exports = { createEnterFeedback, commandRows, starshipRows };

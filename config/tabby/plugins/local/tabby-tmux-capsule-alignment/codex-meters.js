'use strict';

const duration = 300;
const labels = { Wk: 0xb6c7c1, Ctx: 0x8bcca8 };
const css = rgb => '#' + rgb.toString(16).padStart(6, '0');

// Match the provider's label, five rail cells and bold percentage. Use cell
// coordinates: a CJK pane to the left makes string offsets unreliable.
function meters(line, cols, cell, text) {
    const result = [];
    if (!line || !/Wk|Ctx/u.test(text ?? line.translateToString(true))) return result;
    for (let x = 0; x < cols; x++) {
        if (!line.getCell(x, cell) || !cell.isFgRGB()) continue;
        const label = cell.getChars() === 'W' ? 'Wk' : cell.getChars() === 'C' ? 'Ctx' : null;
        if (!label || cell.getFgColor() !== labels[label]) continue;
        const text = line.translateToString(false, x, x + 14).replace(/\u2060/g, '');
        const match = /^(Wk|Ctx)\s([━╸─]{5})(\s{1,3})(100|[1-9]?\d)%/u.exec(text);
        if (!match || match[1] !== label) continue;
        const bar = x + label.length + 1;
        const end = x + match[0].length - 1;
        if (end >= cols || !line.getCell(end, cell)?.isBold() || !cell.getChars().startsWith('%')) continue;
        const colors = [];
        let valid = true;
        for (let i = x; i <= end; i++) {
            if (!line.getCell(i, cell) || !cell.isBgDefault() || cell.isInverse()) {
                valid = false;
                break;
            }
            if (i >= bar && i < bar + 5 && match[2][i - bar] !== '─' && cell.isFgRGB()) {
                colors.push(css(cell.getFgColor()));
            }
        }
        if (valid) result.push({ label, bar, end, digits: match[4], colors });
        x = end;
    }
    return result;
}

function drawBar(ctx, meter, y, w, h, scale) {
    const x = meter.bar * w, length = w * 5;
    const thickness = Math.min(h, Math.max(3, Math.round(4 * scale)));
    const top = y + Math.round((h - thickness) / 2);
    const { colors, digits } = meter;
    ctx.clearRect(x, y, length, h);
    ctx.beginPath();
    ctx.roundRect(x, top, length, thickness, thickness / 2);
    ctx.fillStyle = '#48514f';
    ctx.fill();
    if (!colors.length || digits === '0') return;

    const percent = Number(digits);
    const filled = percent === 100 ? length :
        Math.min(length - 1, Math.max(1, Math.round(length * percent / 100)));
    const gradient = ctx.createLinearGradient(x, 0, x + filled, 0);
    if (colors.length === 1) gradient.addColorStop(0, colors[0] + '99');
    colors.forEach((color, i) => gradient.addColorStop(colors.length === 1 ? 1 : i / (colors.length - 1), color));
    ctx.save();
    ctx.clip();
    ctx.fillStyle = gradient;
    ctx.fillRect(x, top, filled, thickness);
    // A small bright cap gives the endpoint contrast even near 100%.
    const tip = Math.min(filled, Math.max(2, Math.round(2 * scale)));
    ctx.shadowColor = colors.at(-1);
    ctx.shadowBlur = Math.round(scale * 4);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.fillRect(x + filled - tip, top, tip, thickness);
    ctx.restore();
}

// Copy the native raster so the terminal's font, baseline and antialiasing
// remain identical at fractional scale factors. The percent sign stays put.
function rollDigits(ctx, state, now) {
    const { from, to, start, x, y, w, h } = state;
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    const direction = Number(to.digits) > Number(from.digits) ? -1 : 1;
    const offset = direction * Math.round(h * t * t * (3 - 2 * t));
    for (let i = 0; i < 3; i++) {
        if (from.digits.at(-1 - i) === to.digits.at(-1 - i)) continue;
        const sx = (2 - i) * w, dx = x + sx;
        ctx.clearRect(dx, y, w, h);
        for (const [image, dy] of [[from.image, offset], [to.image, offset - direction * h]]) {
            const height = h - Math.abs(dy);
            if (height > 0) ctx.drawImage(image, sx, Math.max(0, -dy), w, height,
                dx, y + Math.max(0, dy), w, height);
        }
    }
    if (t === 1) state.from = null;
}

function attachCodexMeters(term, settings = {}, present) {
    const doc = term.element?.ownerDocument, win = doc?.defaultView;
    if (!win || settings.enabled === false) return;
    const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
    const states = new Map();
    let frame, context, geometry;
    function reset() {
        if (frame !== undefined) win.cancelAnimationFrame(frame);
        frame = undefined;
        states.clear();
    }
    function tick(now) {
        frame = undefined;
        let active = false;
        for (const state of states.values()) {
            if (!state.from) continue;
            rollDigits(context, state, doc.hidden || reduced.matches || term.hasSelection() ? Infinity : now);
            present?.(state.row, state.row);
            if (state.from) active = true;
        }
        if (active) frame = win.requestAnimationFrame(tick);
    }
    function update(layer, dimensions, first, last, rowText) {
        const buf = term.buffer.active;
        const ctx = layer._ctx;
        const { width: w, height: h } = dimensions.device.cell;
        const key = [term.cols, term.rows, w, h, buf.type].join('/');
        if (context !== ctx || geometry !== key) {
            reset();
            context = ctx;
            geometry = key;
        }
        if (!layer._alpha || buf.viewportY !== buf.baseY || term.hasSelection()) {
            // A selection in another pane may leave this row outside the
            // dirty rectangle. Finish it before dropping the animation.
            for (const state of states.values()) {
                if (state.from && (state.row < first || state.row > last)) {
                    rollDigits(ctx, state, Infinity);
                    present?.(state.row, state.row);
                }
            }
            reset();
            return;
        }
        const animate = !doc.hidden && settings.statusMotion !== false && !reduced.matches;
        const now = win.performance.now();
        const cell = buf.getNullCell();
        const dirty = new Set();
        for (const [id, state] of states) if (state.row >= first && state.row <= last) dirty.add(id);
        ctx.save();
        for (let row = first; row <= last; row++) {
            const line = buf.getLine(buf.viewportY + row);
            const bars = meters(line, term.cols, cell, rowText?.[row]);
            for (const meter of bars) {
                const y = row * h;
                drawBar(ctx, meter, y, w, h, h / dimensions.css.cell.height);
                // A shorter field belongs to the old provider. Do not roll
                // across its moving percent sign.
                if (!animate || meter.end - meter.bar !== 9) continue;
                const id = [row, meter.label, meter.end].join('/');
                dirty.delete(id);
                let state = states.get(id);
                const { digits } = meter;
                // Shell output can repaint the same row many times per second.
                // Cache only the three number cells and reuse them until a change.
                if (!state || state.to.digits !== digits) {
                    const x = (meter.end - 3) * w;
                    const image = doc.createElement('canvas');
                    image.width = 3 * w;
                    image.height = h;
                    image.getContext('2d').drawImage(ctx.canvas, x, y, 3 * w, h, 0, 0, 3 * w, h);
                    state = { row, x, y, w, h, to: { digits, image }, from: state?.to, start: now };
                    states.set(id, state);
                }
                if (state.from) {
                    rollDigits(ctx, state, now);
                    if (frame === undefined) frame = win.requestAnimationFrame(tick);
                }
            }
            if (bars.length) present?.(row, row);
        }
        ctx.restore();
        for (const id of dirty) states.delete(id);
    }
    return { update, dispose: reset };
}

module.exports = { attachCodexMeters, meters };

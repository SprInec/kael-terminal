'use strict';

const clamp = t => Math.max(0, Math.min(1, t));
const smooth = t => clamp(t) ** 2 * (3 - 2 * clamp(t));
const green = '#b1e969';
const openingMs = 460;
const revealMs = 380;
const promptTimeout = 1100;

// Match an exact subdivision. Ignore bulk rearrangements and detached
// splits elsewhere in the window rather than masking an unrelated pane.
function splitPlan(before, after) {
    if (after.panes.length !== before.panes.length + 1) return null;
    const pane = after.active;
    const parent = before.panes.find(p => p.x <= pane.x && p.y <= pane.y &&
        p.x + p.w >= pane.x + pane.w && p.y + p.h >= pane.y + pane.h);
    if (!parent) return null;
    const vertical = pane.h === parent.h && pane.w < parent.w;
    if (!vertical && !(pane.w === parent.w && pane.h < parent.h)) return null;
    const [axis, size, cross, span] = vertical ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
    const near = pane[axis] === parent[axis];
    const end = p => p[axis] + p[size];
    const sibling = after.panes.find(p => p !== pane && p[cross] === parent[cross] &&
        p[span] === parent[span] && (near ? end(p) === end(parent) : p[axis] === parent[axis]));
    if (!sibling) return null;
    const overlap = near ? end(pane) - sibling[axis] : end(sibling) - pane[axis];
    if (overlap !== 0 && (vertical || overlap !== 1)) return null;
    return { pane, vertical, near };
}

// Offset along a clockwise perimeter, starting at the upper left corner.
function borderPath(box, plan) {
    const { x, y, w, h } = box;
    const perimeter = 2 * (w + h);
    const origin = plan.vertical ? (plan.near ? w + h / 2 : perimeter - h / 2) :
        (plan.near ? w + h + w / 2 : w / 2);
    const halfSeam = (plan.vertical ? h : w) / 2;
    function point(distance) {
        const d = (origin + distance + perimeter) % perimeter;
        if (d <= w) return [x + d, y];
        if (d <= w + h) return [x + w, y + d - w];
        if (d <= 2 * w + h) return [x + 2 * w + h - d, y + h];
        return [x, y + perimeter - d];
    }
    return { origin, perimeter, halfSeam, point };
}

function drawGrowth(ctx, state, style, ms) {
    const { box, path } = state;
    const { stroke, cw, titleGaps, ch } = style;
    const { origin, perimeter, halfSeam, point } = path;
    const distance = halfSeam * smooth(ms / 80) +
        (perimeter / 2 - halfSeam) * smooth((ms - 80) / 200);
    const { x, y, w, h } = box;
    ctx.save();
    ctx.lineWidth = stroke;
    ctx.strokeStyle = 'black';
    // A single unlit dash shrinks as the two fronts travel opposite ways.
    if (ms < 280) {
        ctx.setLineDash([perimeter - 2 * distance, 2 * distance]);
        ctx.lineDashOffset = -origin - distance;
        ctx.globalAlpha = 0.72;
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
        const power = smooth(ms / 30) * smooth((280 - ms) / 50);
        const tail = Math.min(distance, cw * 10, perimeter / 7);
        ctx.shadowColor = green;
        ctx.shadowBlur = cw * 0.7;
        for (const direction of [-1, 1]) {
            for (let i = 0; i < 7; i++) {
                const offset = direction * (distance - tail + i * tail / 7);
                ctx.globalAlpha = power * ((i + 1) / 7) ** 2;
                ctx.strokeStyle = green;
                ctx.setLineDash([Math.max(stroke, tail / 7), perimeter]);
                const segment = origin + offset - (direction < 0 ? tail / 7 : 0);
                ctx.lineDashOffset = -((segment + perimeter) % perimeter);
                ctx.strokeRect(x, y, w, h);
            }
            const [px, py] = point(direction * distance);
            ctx.globalAlpha = power;
            ctx.fillStyle = green;
            ctx.fillRect(px - stroke, py - stroke, stroke * 2, stroke * 2);
        }
    } else {
        // A short highlight spreads from the edge opposite the divider.
        const u = clamp((ms - 280) / 180);
        const spread = perimeter * (0.02 + 0.24 * smooth(u));
        ctx.setLineDash([2 * spread, perimeter]);
        ctx.lineDashOffset = -((origin + perimeter / 2 - spread) % perimeter);
        ctx.strokeStyle = ctx.shadowColor = green;
        ctx.shadowBlur = cw * 0.65;
        ctx.globalAlpha = 0.55 * Math.sin(Math.PI * u) ** 2;
        ctx.strokeRect(x, y, w, h);
    }
    ctx.restore();
    // Let xterm show the exact glyphs underneath, including the raised title.
    for (const [start, end] of titleGaps) ctx.clearRect(start * cw, y - ch / 2, (end - start) * cw, ch);
}

// On transparent terminals subtract only the unrevealed rectangle from
// the live text layer. CSS percentages keep the mask aligned at any DPR.
function maskBody(live, x, y, w, h) {
    const css = (live.parentElement?.querySelector?.('.kael-pane-viewports') ?? live).style;
    const props = ['maskImage', 'maskPosition', 'maskSize', 'maskRepeat', 'maskComposite'];
    const saved = props.map(key => css[key]);
    css.maskRepeat = 'no-repeat';
    return {
        update(bands) {
            const positions = ['0 0'], sizes = ['100% 100%'], images = ['linear-gradient(black, black)'];
            for (const { offset, height, edge } of bands) {
                positions.push(`${100 * x / (live.width - w)}% ${100 * (y + offset) / (live.height - height)}%`);
                sizes.push(`${100 * w / live.width}% ${100 * height / live.height}%`);
                const stop = 100 * edge / w;
                images.push(`linear-gradient(to right, transparent ${stop}%, black ${stop}%)`);
            }
            css.maskPosition = positions.join(', ');
            css.maskSize = sizes.join(', ');
            css.maskComposite = bands.length === 1 ? 'subtract, add' : 'subtract, add, add';
            css.maskImage = images.join(', ');
        },
        restore() { props.forEach((key, i) => { css[key] = saved[i]; }); },
    };
}

// Draw in seam-relative coordinates. Only the silk follows the split
// direction. The prompt always reads from left to right.
function aurora(ctx, state, style, x, y, w, h, ms) {
    const { vertical, near, pane } = state.plan;
    const span = vertical ? h : w, extent = vertical ? w : h;
    const scale = Math.min(extent / 500, span / 330, style.cw / 10);

    // Limit separation on wide windows so the ridge stays with the ribbon.
    const lag = Math.min(15, 3600 * scale / extent);
    const sign = near ? -1 : 1;
    ctx.save();
    if (vertical) ctx.transform(sign, 0, 0, 1, near ? x + w : x, y);
    else ctx.transform(0, sign, 1, 0, x, near ? y + h : y);
    // Stagger a soft wake, a gauze of fine strands and one bright ridge.
    const count = Math.max(8, Math.min(48, Math.round(Math.min(w / style.cw, h / style.ch * 3))));
    ctx.strokeStyle = green;
    for (let i = -1; i <= count; i++) {
        const haze = i === -1, ridge = i === count;
        const f = haze || ridge ? 0.5 : i / (count - 1);
        const delay = haze ? 2 * lag : ridge ? 0 : lag;
        const u = smooth((ms - delay) / 300);
        if (u === 0 || u === 1) continue;
        const pos = (extent + 126 * scale) * u + (55 * (f - 0.5) - 36) * scale;
        ctx.lineWidth = haze ? 10 * scale : style.stroke * (ridge ? 1.2 : 1);
        ctx.globalAlpha = Math.sin(Math.PI * u) ** 0.65 *
            (haze ? 0.035 : ridge ? 0.72 : 0.018 + 0.115 * Math.sin(f * Math.PI) ** 6);
        ctx.shadowColor = green;
        ctx.shadowBlur = haze ? 16 * scale : ridge ? 5 * scale : 0;
        ctx.beginPath();
        ctx.moveTo(pos + 40 * scale, 0);
        ctx.bezierCurveTo(pos + (135 - 180 * f) * scale, span * 0.3,
            pos + (-180 + 220 * f) * scale, span * 0.64, pos - 45 * scale, span);
        ctx.stroke();
        // A wisp peels from the ridge and feeds the start of the first line.
        if (ridge && state.layout?.cursor && ms < 90) {
            const baseline = (state.layout.row - pane.y - 0.5) * style.ch;
            const origin = near ? extent : 0;
            const start = vertical ? origin : origin + sign * baseline;
            const end = vertical ? baseline : 0;
            ctx.globalAlpha = 0.18 * Math.sin(Math.PI * ms / 90) ** 2;
            ctx.lineWidth = style.stroke;
            ctx.beginPath();
            ctx.moveTo(pos + 40 * scale, 0);
            ctx.bezierCurveTo(pos + 48 * scale, span * 0.08, start + sign * scale * 25, end, start, end);
            ctx.stroke();
        }
    }
    ctx.restore();
}

// Starship often puts the input marker on a second, very short line.
// Use terminal cells (including wide glyphs), never JS string lengths.
function promptLayout(buf, pane) {
    const left = pane.x + 1, right = pane.x + pane.w - 1;
    const { cursorX: x, cursorY: y } = buf;
    const cursor = x >= left && x < right && y > pane.y && y < pane.y + pane.h - 1 ? { x, y } : null;
    let row, end = left;
    for (let r = pane.y + 1; r < pane.y + pane.h - 1; r++) {
        const line = buf.getLine(buf.baseY + r);
        if (!line?.translateToString(true, left, right).trim()) continue;
        row ??= r;
        if (cursor && r >= y) break;
        if (!cursor) break;
        for (let col = right - 1; col >= end; col--) {
            const cell = line.getCell?.(col);
            if (!cell?.getChars().trim()) continue;
            end = Math.min(right, col + (cell.getWidth() || 1));
            row = r;
            break;
        }
    }
    if (row === undefined) return null;
    if (cursor && x > left && end === left) return { row: y, end: x, cursor };
    return end > left ? { row, end, cursor } : { row, end: right, cursor: null };
}

// Slow down near the end of the path without pausing at the branch name.
function writingProgress(t) {
    return 0.72 * smooth(t) + 0.28 * smooth(t / 0.76);
}

function settle(t) {
    if (t < 0.42) return 1.5 - 0.58 * smooth(t / 0.42);
    if (t < 0.72) return 0.92 + 0.13 * smooth((t - 0.42) / 0.3);
    return 1.05 - 0.05 * smooth((t - 0.72) / 0.28);
}

function returnArc(ctx, x, y, length, drop, t, style) {
    if (t <= 0 || t >= 1) return;
    const u = smooth(t);
    ctx.lineWidth = style.stroke;
    ctx.strokeStyle = ctx.fillStyle = green;
    ctx.globalAlpha = 0.14 * Math.sin(Math.PI * t);
    ctx.beginPath();
    ctx.moveTo(x + length, y);
    ctx.bezierCurveTo(x + length, y + drop * 0.6, x, y + drop * 0.4, x, y + drop);
    ctx.stroke();
    // Same cubic as the guide above, sampled at t.
    const dy = drop * (1.8 * t - 2.4 * t * t + 1.6 * t ** 3);
    ctx.globalAlpha = 0.64;
    ctx.fillRect(x + length * (1 - u), y + dy, style.stroke * 2, style.stroke * 2);
}

// Extract just the prompt's ink at native resolution. The most frequent
// pixel in each cell is its background, including on transparent canvases.
function promptInk(live, x, y, width, height, cell) {
    if (!live?.ownerDocument || !width) return null;
    const canvas = live.ownerDocument.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const paint = canvas.getContext('2d', { willReadFrequently: true });
    if (!paint) return null;
    paint.drawImage(live, x, y, width, height, 0, 0, width, height);
    let image;
    try {
        image = paint.getImageData(0, 0, width, height);
    } catch (error) {
        if (error.name === 'SecurityError') return null;
        throw error;
    }
    const data = image.data, pixels = new Uint32Array(data.buffer);
    const counts = new Map();
    for (let start = 0; start < width; start += cell) {
        counts.clear();
        let bg = 0, best = 0;
        const end = Math.min(width, start + cell);
        for (let row = 0; row < height; row++) {
            for (let col = start; col < end; col++) {
                const i = row * width + col;
                const count = (counts.get(pixels[i]) || 0) + 1;
                counts.set(pixels[i], count);
                if (count > best) { best = count; bg = i * 4; }
            }
        }
        const [r, g, b, a] = data.subarray(bg, bg + 4);
        for (let row = 0; row < height; row++) {
            for (let col = start; col < end; col++) {
                const i = (row * width + col) * 4;
                const contrast = Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g),
                    Math.abs(data[i + 2] - b), Math.abs(data[i + 3] - a));
                data[i + 3] = Math.min(data[i + 3], contrast * 2);
            }
        }
    }
    return { paint, image, canvas };
}

function shimmer(ctx, ink, left, y, length, ch, cw, pen, elapsed, duration) {
    if (!ink || elapsed >= duration + 55) return;
    const { paint, image, canvas } = ink;
    const white = '#ffffff';
    const span = Math.min(7 * cw, Math.max(2 * cw, length * 0.45));
    const center = pen - span * 0.26 + span * smooth((elapsed - duration) / 55);
    const scale = canvas.width / length;
    const shine = paint.createLinearGradient((center - span) * scale, canvas.height,
        (center + span * 0.3) * scale, 0);
    shine.addColorStop(0, white + '00');
    shine.addColorStop(0.45, white + '48');
    shine.addColorStop(0.8, white);
    shine.addColorStop(1, white + '00');
    paint.putImageData(image, 0, 0);
    paint.globalCompositeOperation = 'source-in';
    paint.fillStyle = shine;
    paint.fillRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, y, pen, ch);
    ctx.clip();
    ctx.shadowColor = white;
    ctx.shadowBlur = cw * 0.48;
    ctx.globalAlpha = smooth(elapsed / 25);
    ctx.drawImage(canvas, left, y, length, ch);
    ctx.restore();
}

function reveal(ctx, state, style, left, top, w, h, ms) {
    const elapsed = state.ready === null ? 0 : Math.max(0, ms - state.ready);
    if (elapsed >= revealMs) {
        state.mask?.restore();
        state.mask = null;
        return;
    }
    const { cw, ch } = style;
    const { pane } = state.plan;
    const { cursor, row, end } = state.layout ?? {};
    const length = end === undefined ? w : (end - pane.x - 1) * cw;
    const split = cursor && row < cursor.y;
    const duration = (split ? 160 : 230) + Math.min(50, length / cw * 1.5);
    const pen = length * writingProgress(elapsed / duration);
    const edge = pen + (w - length) * smooth((elapsed - duration) / 35);
    const height = split ? (cursor.y - pane.y - 1) * ch : h;
    const bands = [{ offset: 0, height, edge }];
    const marker = elapsed - duration - 70;
    const target = cursor ? (cursor.x - pane.x - 1) * cw : 0;
    const finish = target * smooth(marker / 40);
    if (split) bands.push({ offset: height, height: h - height,
        edge: finish + (w - target) * smooth((marker - 40) / 30) });
    if (style.glass) {
        state.mask ??= maskBody(state.live, left, top - style.head, w, h);
        state.mask.update(bands);
    } else {
        ctx.save();
        ctx.fillStyle = style.background;
        for (const band of bands) {
            ctx.fillRect(left + band.edge, top + band.offset, w - band.edge, band.height);
        }
        ctx.restore();
    }
    if (!cursor || !elapsed) return;
    return () => {
        const thickness = Math.ceil(1.5 * (style.scale ?? style.stroke));
        const baseline = r => top + (r - pane.y) * ch - thickness;
        const y = top + (row - pane.y - 1) * ch;
        if (state.ink === undefined && elapsed < duration + 55)
            state.ink = promptInk(state.live, left, y - style.head, length, ch, cw);
        shimmer(ctx, state.ink, left, y, length, ch, cw, pen, elapsed, duration);
        ctx.save();
        ctx.shadowColor = green;
        ctx.shadowBlur = cw * 0.65;
        const handoff = elapsed - duration;
        if (split) {
            const mid = y + ch / 2;
            returnArc(ctx, left, mid, length, baseline(cursor.y) - mid, handoff / 70, style);
        }
        // Only the input caret has a baseline. Never draw a rule under text.
        const arrival = split ? marker - 40 : handoff;
        if (arrival > 0) {
            ctx.fillStyle = green;
            ctx.globalAlpha = smooth(arrival / 22) * smooth((revealMs - elapsed) / 60);
            ctx.fillRect(left + target, baseline(cursor.y), cw * settle((elapsed - 290) / 90), thickness);
        }
        ctx.restore();
    };
}

// A blank shell can finish opening before its first text arrives.
function createOpening(term, plan, box, live, resume) {
    const pane = plan.pane;
    const state = { box, path: borderPath(box, plan), plan, live, ready: null };
    let dirty = true;
    const cursors = term.element.querySelectorAll?.('.kael-liquid-cursor, .xterm-cursor-layer') ?? [];
    // Drive cursor opacity from the same clock as the pen, even for late shells.
    const fades = Array.from(cursors, cursor => {
        const fade = cursor.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, fill: 'both' });
        fade.pause();
        return fade;
    });
    const rendered = term.onRender?.(({ start, end }) => {
        if (end <= pane.y || start >= pane.y + pane.h - 1) return;
        dirty = true;
        // Reveal a late prompt on the same paint that first displays it.
        if (state.waiting) resume();
    });
    state.dispose = () => {
        state.mask?.restore();
        rendered?.dispose();
        for (const fade of fades) fade.cancel();
    };
    state.advance = (ms, realMs = ms) => {
        if (state.ready === null && realMs >= promptTimeout) return false;
        if (dirty) {
            dirty = false;
            const layout = promptLayout(term.buffer.active, pane);
            if (layout) {
                if (layout.row !== state.layout?.row || layout.end !== state.layout?.end)
                    state.ink = undefined;
                state.layout = layout;
                state.ready ??= Math.max(80, ms + 50);
            }
        }
        if (state.ready !== null) {
            const alpha = smooth((ms - state.ready - 320) / 60);
            for (const fade of fades) fade.currentTime = 100 * alpha;
        }
        state.waiting = state.ready === null && ms >= openingMs;
        return ms < openingMs || state.waiting || ms < state.ready + revealMs;
    };
    return state;
}

function drawOpening(ctx, state, style, ms) {
    const { cw, ch, head, stroke } = style;
    const { plan, box } = state;
    const { pane } = plan;
    const left = (pane.x + 1) * cw, top = head + (pane.y + 1) * ch;
    const w = (pane.w - 2) * cw, h = (pane.h - 2) * ch;
    if (w > 0 && h > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, w, h);
        ctx.clip();
        const paintPen = reveal(ctx, state, style, left, top, w, h, ms);
        const silkMs = state.ready === null ? 0 : ms - state.ready + 50;
        if (silkMs > 0 && silkMs < 330)
            aurora(ctx, state, style, left, top, w, h, silkMs);
        paintPen?.();
        ctx.restore();
    }
    if (ms < openingMs) {
        // Keep shadows off the next pane and the status bar.
        ctx.save();
        ctx.beginPath();
        ctx.rect(box.x - stroke, box.y - stroke, box.w + 2 * stroke, box.h + 2 * stroke);
        ctx.clip();
        drawGrowth(ctx, state, style, ms);
        ctx.restore();
    }
}

if (typeof module !== 'undefined') module.exports = { splitPlan, borderPath, createOpening, drawOpening, openingMs, promptTimeout };

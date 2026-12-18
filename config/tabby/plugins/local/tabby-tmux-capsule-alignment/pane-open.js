'use strict';

const clamp = t => Math.max(0, Math.min(1, t));
const smooth = t => clamp(t) ** 2 * (3 - 2 * clamp(t));
const openingMs = 400;
const assemblyMs = 210;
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
    const { stroke, cw, accent, tip, titleGaps, ch } = style;
    const { origin, perimeter, halfSeam, point } = path;
    const distance = halfSeam * smooth(ms / 90) +
        (perimeter / 2 - halfSeam) * smooth((ms - 80) / 220);
    const { x, y, w, h } = box;
    ctx.save();
    ctx.lineWidth = stroke;
    ctx.strokeStyle = 'black';
    // A single unlit dash shrinks as the two fronts travel opposite ways.
    if (ms < 300) {
        ctx.setLineDash([perimeter - 2 * distance, 2 * distance]);
        ctx.lineDashOffset = -origin - distance;
        ctx.globalAlpha = 0.72;
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
        const power = smooth(ms / 30) * smooth((310 - ms) / 50);
        const tail = Math.min(distance, cw * 10, perimeter / 7);
        ctx.shadowColor = accent;
        ctx.shadowBlur = cw * 0.7;
        for (const direction of [-1, 1]) {
            for (let i = 0; i < 7; i++) {
                const offset = direction * (distance - tail + i * tail / 7);
                ctx.globalAlpha = power * ((i + 1) / 7) ** 2;
                ctx.strokeStyle = i === 6 ? tip : accent;
                ctx.setLineDash([Math.max(stroke, tail / 7), perimeter]);
                const segment = origin + offset - (direction < 0 ? tail / 7 : 0);
                ctx.lineDashOffset = -((segment + perimeter) % perimeter);
                ctx.strokeRect(x, y, w, h);
            }
            const [px, py] = point(direction * distance);
            ctx.globalAlpha = power;
            ctx.fillStyle = tip;
            ctx.fillRect(px - stroke, py - stroke, stroke * 2, stroke * 2);
        }
    } else {
        ctx.globalAlpha = 0.28 * Math.sin(Math.PI * clamp((ms - 300) / 100)) ** 2;
        ctx.strokeRect(x, y, w, h);
    }
    ctx.restore();
    // Let xterm show the exact glyphs underneath, including the raised title.
    for (const [start, end] of titleGaps) ctx.clearRect(start * cw, y - ch / 2, (end - start) * cw, ch);
}

function assemble(ctx, ink, progress, style) {
    const { x, y, w, h, grains } = ink;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.translate(x, y);
    let color = -1;
    for (const g of grains) {
        const u = clamp((progress - g.start * 0.45) / 0.74);
        if (u <= 0 || u >= 1) continue;
        const remaining = (1 - u) ** 2;
        const px = g.x + g.dx * remaining * 0.54;
        const py = g.y + g.dy * remaining + style.ch * 0.42 * Math.sin(g.phase) * Math.sin(u * Math.PI);
        if (color !== g.color) {
            color = g.color;
            ctx.fillStyle = '#' + color.toString(16).padStart(6, '0');
        }
        const size = g.size * (0.55 + 0.45 * u);
        ctx.globalAlpha = smooth(u / 0.2) * (1 - smooth((u - 0.65) / 0.35));
        ctx.fillRect(px, py, size, size);
    }
    ctx.restore();
}

// Read back only once, after xterm has actually painted the new prompt.
// A blank shell can finish opening before its first text arrives.
function createOpening(term, plan, box, capture, resume) {
    const pane = plan.pane;
    const state = { box, path: borderPath(box, plan), plan, ink: null, ready: null };
    let dirty = true;
    const cursors = term.element.querySelectorAll?.('.kael-liquid-cursor, .xterm-cursor-layer') ?? [];
    const fades = Array.from(cursors, cursor => cursor.animate(
        [{ opacity: 0 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], { duration: openingMs }));
    const rendered = term.onRender?.(({ start, end }) => {
        if (state.ready !== null || end <= pane.y || start >= pane.y + pane.h - 1) return;
        dirty = true;
        // Capture a late prompt on the same paint that first displays it.
        if (state.waiting) resume();
    });
    state.dispose = () => {
        rendered?.dispose();
        for (const fade of fades) fade.cancel();
    };
    state.advance = ms => {
        if (state.ready === null && ms >= promptTimeout) return false;
        if (state.ready === null && dirty) {
            dirty = false;
            const buf = term.buffer.active;
            for (let row = pane.y + 1; row < pane.y + pane.h - 1; row++) {
                const line = buf.getLine(buf.baseY + row);
                if (!line?.translateToString(true, pane.x + 1, pane.x + pane.w - 1).trim()) continue;
                state.ink = capture();
                if (state.ink) {
                    state.ready = Math.max(150, ms);
                    state.waiting = false;
                }
                break;
            }
        }
        state.waiting = state.ready === null && ms >= openingMs;
        return ms < openingMs || state.waiting || ms < state.ready + assemblyMs;
    };
    return state;
}

function drawOpening(ctx, state, old, style, ms) {
    const { cw, ch, head, background, stroke } = style;
    const { plan, box, ink, ready } = state;
    const { pane, vertical, near } = plan;
    const left = (pane.x + 1) * cw, top = head + (pane.y + 1) * ch;
    const w = (pane.w - 2) * cw, h = (pane.h - 2) * ch;
    const progress = ready === null ? 0 : clamp((ms - ready) / assemblyMs);
    // Mask only the new interior. Revealing live pixels preserves CJK,
    // ligatures, selection and updates from a running command.
    if (ms < openingMs || ink) {
        ctx.fillStyle = background;
        ctx.globalAlpha = ready === null ? 1 - smooth((ms - 300) / 100) :
            1 - smooth((progress - 0.47) / 0.52);
        ctx.fillRect(left, top, w, h);
        ctx.globalAlpha = 1;
    }
    if (ms < 180) {
        const u = smooth((ms - 30) / 150);
        const extent = vertical ? w : h;
        const remaining = Math.round((1 - u) * extent);
        const x = left + (vertical && !near ? w - remaining : 0);
        const y = top + (!vertical && !near ? h - remaining : 0);
        const width = vertical ? remaining : w, height = vertical ? h : remaining;
        // For a leading split tmux already moved the old origin into the
        // sibling. Replaying its old pixels here would duplicate the prompt.
        if (!near && width && height) ctx.drawImage(old, x, y, width, height, x, y, width, height);
        ctx.save();
        ctx.globalAlpha = 0.085 * (1 - u);
        ctx.fillStyle = style.light ? '#18323c' : '#000000';
        ctx.fillRect(x, y, width, height);
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, w, h);
        ctx.clip();
        const front = vertical ? (near ? x + width : x) : (near ? y + height : y);
        const back = front + (near ? 1 : -1) * Math.min(8 * cw, extent * 0.6);
        const beam = vertical ? ctx.createLinearGradient(front, 0, back, 0) :
            ctx.createLinearGradient(0, front, 0, back);
        beam.addColorStop(0, style.accent);
        beam.addColorStop(1, 'transparent');
        const power = Math.sin(Math.PI * u);
        ctx.globalAlpha = 0.16 * power;
        ctx.fillStyle = beam;
        if (vertical) ctx.fillRect(front, top, back - front, h);
        else ctx.fillRect(left, front, w, back - front);
        ctx.fillStyle = style.accent;
        ctx.shadowColor = style.accent;
        ctx.shadowBlur = cw;
        ctx.globalAlpha = 0.76 * power;
        if (vertical) ctx.fillRect(front - stroke / 2, top, stroke, h);
        else ctx.fillRect(left, front - stroke / 2, w, stroke);
        ctx.restore();
    }
    if (ink && progress < 1) assemble(ctx, ink, progress, style);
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

module.exports = { splitPlan, borderPath, createOpening, drawOpening, openingMs, promptTimeout };

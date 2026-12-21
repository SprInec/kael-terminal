'use strict';

const { readLayout } = require('./pane-motion');

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const interpolate = (a, b, t) => a + (b - a) * t;

function shape(style, col, row, width, cw, ch, scale) {
    const thickness = Math.round(clamp(ch * 0.125, 2, 3) * scale) / scale;
    const w = Math.min(width, 2) * cw;
    const x = col * cw, y = row * ch;
    if (style === 'bar') return { x, y: y + thickness, w: thickness, h: ch - thickness };
    if (style === 'block') return { x, y: y + thickness, w, h: ch - thickness };
    // Align the bottom edge and paint fractional coverage only on the top pixel.
    const line = Math.ceil(1.5 * scale) / scale;
    const extra = Math.round(cw * 0.12 * scale) / scale;
    return { x: x - extra, y: y + ch - line, w: w + 2 * extra, h: line };
}

// The leading and trailing edges have different response times. Retarget from
// the last painted bounds so a burst of input never queues up animations.
function flow(a, b, t, cw, ch) {
    if (t >= 1) return b;
    const dx = b.x - a.x, dy = b.y - a.y;
    const lead = response(t, 8);
    const tail = response(t, 4);
    const progress = 1 - (1 - t) ** 3;
    let x = interpolate(a.x, b.x, progress);
    let y = interpolate(a.y, b.y, progress);
    let w = interpolate(a.w, b.w, progress);
    const h = interpolate(a.h, b.h, progress);
    if (Math.abs(dy) < 0.5 && Math.abs(dx) > 0.5) {
        const front = interpolate(a.x + a.w, b.x + b.w, dx > 0 ? lead : tail);
        x = interpolate(a.x, b.x, dx > 0 ? tail : lead);
        w = clamp(front - x, Math.min(a.w, b.w), 3 * cw);
        if (dx > 0) x = front - w;
    } else if (Math.abs(dx) > cw && Math.abs(dy) >= ch * 0.75) {
        y -= Math.sin(progress * Math.PI) * ch * 0.18;
    }
    return { x, y, w, h };
}

// A critically damped response sampled in elapsed time, not frame counts.
// The insertion point arrives early, then the rear edge catches up.
function response(t, rate) {
    if (t <= 0 || t >= 1) return clamp(t, 0, 1);
    const step = x => 1 - (1 + x) * Math.exp(-x);
    return step(rate * t) / step(rate);
}

function glide(a, b, t) {
    if (t >= 1) return b;
    const u = response(t, 8);
    return {
        x: interpolate(a.x, b.x, u), y: interpolate(a.y, b.y, u),
        w: interpolate(a.w, b.w, u), h: interpolate(a.h, b.h, u),
    };
}

// Sweep the actual cursor silhouette between the slower tail and faster
// head. The two supporting corners depend on the direction of travel.
function trailGeometry(start, dest, rect, t, cw) {
    // A damped spring on the tail only. Keep the insertion point exact.
    const lag = (response(t, 8) - response(t, 4)) *
        (1 + 0.35 * Math.sin(t * Math.PI * 3) * (1 - t));
    const dx = dest.x - start.x + (dest.w - start.w) / 2;
    const dy = dest.y - start.y + (dest.h - start.h) / 2;
    const distance = Math.hypot(dx, dy);
    const length = Math.min(distance * lag, cw * 16);
    if (length < 0.5) return null;
    const sx = dx * length / distance, sy = dy * length / distance;
    const x = rect.x - Math.max(0, sx), y = rect.y - Math.max(0, sy);
    const w = rect.w + Math.abs(sx), h = rect.h + Math.abs(sy);
    const frontX = sx >= 0 ? rect.w : 0, frontY = sy >= 0 ? rect.h : 0;
    const rearX = rect.w - frontX, rearY = rect.h - frontY;
    const headX = Math.max(0, sx), headY = Math.max(0, sy);
    const tailX = Math.max(0, -sx), tailY = Math.max(0, -sy);
    // Stop at the two rear-facing sides so a translucent block remains legible.
    const points = [
        [tailX + rearX, tailY + rearY],
        [tailX + frontX, tailY + rearY],
        [headX + frontX, headY + rearY],
        [headX + rearX, headY + rearY],
        [headX + rearX, headY + frontY],
        [tailX + rearX, tailY + frontY],
    ];
    return { x, y, w, h, points, length, angle: Math.atan2(dy, dx),
        opacity: 0.78 * Math.min(1, lag * 4, length / cw) };
}

function attachLiquidCursor(term, renderer, settings = {}) {
    if (settings.enabled === false || settings.liquidCursor === false) return;
    const layer = renderer._renderLayers?.find(l => l._cursorRenderers && l._clearCursor);
    const host = layer?._ctx?.canvas?.parentElement;
    const doc = host?.ownerDocument;
    const win = doc?.defaultView;
    if (!win || !layer._coreBrowserService || !layer._coreService || !layer._render) return;
    const media = win.matchMedia('(prefers-reduced-motion: reduce)');
    const nativeRender = layer._render;
    const clip = doc.createElement('div');
    const ink = doc.createElement('div');
    clip.className = 'kael-liquid-cursor';
    clip.setAttribute('aria-hidden', 'true');
    clip.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:5;display:none';
    ink.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;transform-origin:0 0';
    const trail = doc.createElement('div');
    trail.className = 'kael-cursor-trail';
    trail.style.cssText = 'position:absolute;left:0;top:0;display:none;pointer-events:none;' +
        'z-index:-1';
    clip.appendChild(ink);
    clip.appendChild(trail);
    host.appendChild(clip);
    function clearTrail() {
        trail.style.display = 'none';
    }

    function drawTrail(start, dest, rect, t, cw) {
        const trailBox = trailGeometry(start, dest, rect, t, cw);
        if (!trailBox) return clearTrail();
        const { x, y, w, h, points, angle, opacity } = trailBox;
        trail.style.display = 'block';
        trail.style.width = w + 'px';
        trail.style.height = h + 'px';
        trail.style.opacity = String(opacity);
        trail.style.transform = `translate3d(${x}px,${y}px,0)`;
        trail.style.clipPath = `polygon(${points.map(([a, b]) => a + 'px ' + b + 'px').join(',')})`;
        trail.style.setProperty('--direction', (angle + Math.PI / 2) + 'rad');
    }

    let last, painted, parked, pane, frame, breath, fade, glow, lastMove = -Infinity;

    function reset() {
        win.cancelAnimationFrame(frame);
        frame = undefined;
        fade?.cancel();
        breath?.cancel();
        breath = last = painted = parked = undefined;
        clearTrail();
        clip.style.display = 'none';
    }

    function wake(blink) {
        breath?.cancel();
        breath = blink ? ink.animate([{ opacity: 1 }, { opacity: 0.42 }, { opacity: 1 }],
            { delay: 320, duration: 1800, iterations: Infinity, easing: 'ease-in-out' }) : undefined;
    }

    function paint(rect) {
        painted = rect;
        ink.style.transform = `translate3d(${rect.x}px,${rect.y}px,0)`;
        ink.style.width = rect.w + 'px';
        ink.style.height = rect.h + 'px';
    }

    function render(...args) {
        const buf = term.buffer.active;
        const service = layer._coreService;
        const cell = renderer.dimensions?.css?.cell;
        const options = layer._optionsService.rawOptions;
        const style = options.cursorStyle || 'block';
        const col = Math.min(buf.cursorX, term.cols - 1), row = buf.cursorY;
        const alternate = buf.type === 'alternate';
        const area = alternate ? pane : undefined;
        // Leave standalone full-screen editors and unfocused cursors to xterm.
        if (media.matches || !service.isCursorInitialized || !layer._coreBrowserService.isFocused ||
            !cell?.width || !cell.height || buf.viewportY !== buf.baseY || area?.editor) {
            if (last || parked) reset();
            return nativeRender.apply(this, args);
        }
        // xterm can move the cursor before renderRows delivers the new pane.
        // tmux also hides it while painting borders and the prefix guide.
        if (service.isCursorHidden || (alternate && (!area ||
            col <= area.x || col >= area.x + area.w - 1 || row <= area.y || row >= area.y + area.h - 1))) {
            if (last) {
                const source = alternate && last.bounds ?
                    { last, painted, crossing: clip.style.clipPath === 'none' } : undefined;
                reset();
                parked = source;
            }
            return nativeRender.apply(this, args);
        }
        const { width: cw, height: ch } = cell;
        const scale = renderer.dimensions.device.cell.width / cw;
        const width = buf.getLine(buf.baseY + row)?.getCell(col)?.getWidth() || 1;
        const bg = layer._themeService.colors.background.rgba >>> 8;
        const light = ((bg >> 16) * 0.21 + ((bg >> 8) & 255) * 0.72 + (bg & 255) * 0.07) > 150;
        const underline = style === 'underline';
        const block = style === 'block';
        const color = light ? '#345569' : '#effffa';
        const tint = light ? '#188798' : '#abf9ff';
        const appearance = style + ':' + light + ':' + scale;
        if (glow !== appearance) {
            ink.style.borderRadius = '0';
            const fraction = (1.5 * scale) % 1;
            const edge = Math.round(fraction * 255).toString(16).padStart(2, '0');
            const vertical = fraction ? `linear-gradient(to bottom,${color}${edge} 0 ${1 / scale}px,${color} ${1 / scale}px)` : color;
            const horizontal = fraction ? `linear-gradient(to right,${color}${edge} 0 ${1 / scale}px,${color} ${1 / scale}px)` : color;
            ink.style.background = underline ? vertical : block ? `linear-gradient(${color}22,${tint}35),${color}77` : horizontal;
            ink.style.boxShadow = underline ? 'none' : light ?
                '0 0 0 1px #38434d99' : `0 0 3px ${tint}85`;
            trail.style.background = `linear-gradient(var(--direction),${color}00,${tint}85 45%,${color})`;
            glow = appearance;
        }
        const bounds = area ? [area.x, area.y, area.w, area.h].join('/') : '';
        const resume = parked && area && (parked.crossing || parked.last.bounds !== bounds) &&
            parked.last.cw === cw && parked.last.ch === ch;
        if (resume) {
            ({ last, painted } = parked);
            layer._clearCursor();
            clip.style.display = 'block';
        }
        parked = undefined;
        const blink = options.cursorBlink;
        const sameGrid = last && last.bounds === bounds && last.cw === cw && last.ch === ch;
        if (!resume && sameGrid && last.col === col && last.row === row && last.width === width &&
            last.style === style && last.blink === blink) return;

        const dest = shape(style, col, row, width, cw, ch, scale);
        if (style === 'underline') {
            const lo = area ? area.x + 1 : 0;
            const hi = area ? area.x + area.w - 1 : term.cols;
            dest.w = Math.min(dest.w, (hi - lo) * cw);
            dest.x = clamp(dest.x, lo * cw, hi * cw - dest.w);
        }
        const now = win.performance.now();
        if (!last) {
            layer._clearCursor();
            clip.style.display = 'block';
        }
        const clipPath = area ? `inset(${(area.y + 1) * ch}px ${(term.cols - area.x - area.w + 1) * cw}px ${(term.rows - area.y - area.h + 1) * ch}px ${(area.x + 1) * cw}px)` : 'none';
        const crossing = area && last?.bounds && last.cw === cw && last.ch === ch &&
            (last.bounds !== bounds || clip.style.clipPath === 'none');
        clip.style.clipPath = crossing ? 'none' : clipPath;
        win.cancelAnimationFrame(frame);
        clearTrail();
        wake(blink);
        const start = painted;
        const distance = start ? Math.hypot((start.x - dest.x) / cw, (start.y - dest.y) / ch) : 0;
        // Threshold by logical cells so fast typing cannot amplify a one-cell move.
        const far = crossing || (sameGrid && last.style === style &&
            (row !== last.row || Math.abs(col - last.col) > 2));
        fade?.cancel();
        if (!far && (!sameGrid || (alternate && block && last.style === style))) {
            paint(dest);
            if (!sameGrid && last) fade = clip.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 95 });
        } else {
            const ms = far ? clamp(88 + Math.sqrt(distance) * 17, 115, 245) :
                last.style !== style ? 100 : now - lastMove < 65 ? 34 : distance <= 1 ? 56 : 90;
            function move(time) {
                const t = clamp((time - now) / ms, far ? 0 : 0.08, 1);
                paint(far ? glide(start, dest, t) : flow(start, dest, t, cw, ch));
                if (far) drawTrail(start, dest, painted, t, cw);
                if (t < 1) frame = win.requestAnimationFrame(move);
                else if (crossing) clip.style.clipPath = clipPath;
            }
            // Start on the same refresh as the glyph change.
            move(now);
        }
        lastMove = now;
        last = { col, row, width, cw, ch, bounds, style, blink };
    }

    layer._render = render;
    const refresh = () => layer._render(false);
    const input = term.onKey(() => { if (last) wake(last.blink); });
    const resize = term.onResize(reset);
    const buffer = term.buffer.onBufferChange(() => { pane = undefined; reset(); });
    media.addEventListener('change', refresh);
    return {
        update(frames) {
            pane = undefined;
            if (!frames?.size) return;
            const active = readLayout(term, frames)?.active;
            if (!active) return;
            const buf = term.buffer.active;
            const title = buf.getLine(buf.baseY + active.y)?.translateToString(true, active.x, active.x + active.w);
            pane = { ...active, editor: /\b(?:n?vim|view)\b/i.test(title) };
        },
        dispose() {
            reset();
            input.dispose();
            resize.dispose();
            buffer.dispose();
            media.removeEventListener('change', refresh);
            clip.remove();
            if (layer._render === render) layer._render = nativeRender;
        },
    };
}

module.exports = { attachLiquidCursor, flow, glide, shape, trailGeometry };

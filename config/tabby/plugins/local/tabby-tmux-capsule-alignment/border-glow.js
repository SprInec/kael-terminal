'use strict';

const { borderMetrics, drawHorizontal, drawSide, titleInset, titledTopColumns } = require('./canvas-pane-borders');

// 7759 owns pane identity and geometry, 7757 owns visible cells and colours.
// 7760 adds only a clock for each pane. Progress and notices stay with tmux.
const protocol = 7760;
const pulse = 1;
const step = 1000 / 60;

function parseGlow(message, now) {
    if (message.length > 12288) return;
    const [version, ...entries] = message.split(';');
    if (version !== '1' || entries.length > 256) return;
    const clocks = new Map();
    for (const item of entries) {
        if (!/^\d{1,10},[12],\d{4,5},\d{1,5}$/.test(item)) return;
        const [id, mode, period, phase] = item.split(',').map(Number);
        if (clocks.has(id) || period < 1000 || period > 60000 || phase >= period) return;
        clocks.set(id, { mode, period, origin: now - phase });
    }
    return clocks;
}

const ease = t => t * t * (3 - 2 * t);

// Match border-glow.h including the asymmetric leading edge at the wrap.
function glowStrength(mode, phase, length, position) {
    if (mode === pulse) return ease(1 - Math.abs(2 * phase - 1));
    const tail = Math.max(6, Math.min(48, length * 0.2));
    let distance = phase * length - position;
    if (distance < 0) distance += length;
    if (distance < tail) return ease(1 - distance / tail);
    return ease(Math.max(0, 1 - (length - distance) / (tail * 0.16)));
}

function colour(rgb, brightness) {
    const channel = shift => Math.round((rgb >> shift & 255) * brightness);
    return 'rgb(' + channel(16) + ',' + channel(8) + ',' + channel(0) + ')';
}

function titlePeak(rgb) {
    const channel = shift => {
        const c = rgb >> shift & 255;
        return c + Math.floor((255 - c) / 5);
    };
    return 'rgb(' + channel(16) + ',' + channel(8) + ',' + channel(0) + ')';
}

// Record just the visible strokes. A shared row has two owners, and each
// canvas starts partway through the row. Match the static renderer's cut.
function buildTrack(box, surface, clock, borders, layout, metrics, term, layer) {
    const { width: w, height: h, gap, stroke } = metrics;
    const left = box.x / w, right = left + box.w / w - 1;
    const top = box.first - 1, bottom = box.last + 1;
    const width = right - left, height = bottom - top;
    const length = 2 * (width + height);
    const rects = [], titles = [], cells = [];
    const columns = new Map();
    for (let x = left; x <= right; x++) {
        const frame = borders.frameAt(x, top);
        if (frame) columns.set(x, frame);
    }
    const titled = titledTopColumns(columns);
    const line = term.buffer.active.getLine(term.buffer.active.viewportY + top);
    const pen = {
        fillRect(x, y, width, height) {
            const last = rects.at(-1);
            // One solid run per side for a breathing frame, even on a
            // very wide terminal. A sweep keeps the individual samples.
            if (clock.mode === pulse && last?.rgb === this.fillStyle) {
                if (x === last.x + last.w && y === last.y && height === last.h) {
                    last.w += width;
                    return;
                }
                if (y === last.y + last.h && x === last.x && width === last.w) {
                    last.h += height;
                    return;
                }
            }
            rects.push({ x, y, w: width, h: height, rgb: this.fillStyle, position: this.position });
        },
    };
    function cell(x, y, side, position) {
        const frame = y === top ? columns.get(x) : borders.frameAt(x, y);
        if (!frame || frame.floating !== box.floating) return;
        const edge = frame.edges[side];
        // A drag guide reserves just one of the two strokes. Keep its
        // partner live, but never cover the guide with the old pane's hue.
        if (!edge || edge.fill) return;
        const i = edge.colors.length === 8 ? 0 : frame.offset * 8;
        if (edge.colors.slice(i, i + 2) !== '02') return;
        const rgb = parseInt(edge.colors.slice(i + 2, i + 8), 16);
        const px = x * w - box.x, py = y * h - box.y;
        cells.push({ x, y, frame });
        if (side === 1 && frame.mode === 1 && !frame.boxGlyph) {
            if (clock.mode !== pulse && layer._alpha && line?.getCell(x)?.isBgDefault()) {
                titles.push({ x: px, y: Math.max(0, py), w, h: h + Math.min(0, py),
                    peak: titlePeak(rgb), position });
            }
            return;
        }
        pen.position = position;
        if (side === 2) drawSide(pen, edge, rgb, px, py, w, h, gap, stroke);
        else {
            const inset = side === 0 ? gap :
                titleInset(titled.has(x), top, box.floating, h, gap, stroke, -Math.floor(layout.bottom / 2), layout);
            drawHorizontal(pen, edge, rgb, px, py, w, h, gap, stroke, side === 0, inset);
        }
    }
    for (let x = left; x <= right; x++) cell(x, top, 1, x - left);
    for (let y = top + 1; y < bottom; y++) cell(right, y, 2, width + y - top);
    for (let x = left; x <= right; x++) cell(x, bottom, 0, width + height + right - x);
    for (let y = top + 1; y < bottom; y++) cell(left, y, 2, length - (y - top));
    return { box, ctx: surface.ctx, clock, length, left, top, width, height, rects, titles, cells };
}

function paintTrack(track, now, source, motion, still, force) {
    const { ctx, box, clock, length, left, top, width, height, rects, titles } = track;
    const phase = ((now - clock.origin) % clock.period + clock.period) % clock.period / clock.period;
    const focus = clock.mode === pulse && motion?.focusPulse(clock.period);
    const focused = focus && focus.pane.x === left && focus.pane.y === top &&
        focus.pane.w === width + 1 && focus.pane.h === height + 1 &&
        rects[0]?.rgb === (focus.base[0] << 16 | focus.base[1] << 8 | focus.base[2]);
    const brightness = focused ? focus.brightness : 0.52 + 0.48 * glowStrength(pulse, phase);
    ctx.save();
    try {
        let previous;
        for (const r of rects) {
            const factor = still ? 1 : clock.mode === pulse ? brightness :
                0.52 + 0.48 * glowStrength(clock.mode, phase, length, r.position);
            if (!force && r.factor === factor) continue;
            r.factor = factor;
            if (previous !== r.rgb || clock.mode !== pulse) ctx.fillStyle = colour(r.rgb, factor);
            previous = r.rgb;
            ctx.fillRect(r.x, r.y, r.w, r.h);
        }
        // The text canvas remains the untinted glyph cache. Colour only
        // the moving highlight, preserving antialiasing and transparent gaps.
        for (const t of titles) {
            const strength = still ? 0 : glowStrength(clock.mode, phase, length, t.position);
            if (!strength && !t.lit) continue;
            ctx.clearRect(t.x, t.y, t.w, t.h);
            ctx.drawImage(source, t.x + box.x, t.y + box.y, t.w, t.h, t.x, t.y, t.w, t.h);
            t.lit = !!strength;
            if (!strength) continue;
            ctx.save();
            ctx.globalCompositeOperation = 'source-atop';
            ctx.globalAlpha = strength;
            ctx.fillStyle = t.peak;
            ctx.fillRect(t.x, t.y, t.w, t.h);
            ctx.restore();
        }
    } finally {
        ctx.restore();
    }
}

function attachBorderGlow(term, borders, motion, settings = {}) {
    const doc = term.element?.ownerDocument, win = doc?.defaultView;
    const service = term._core?.coreService;
    if (!borders || !win?.requestAnimationFrame || !service?.triggerDataEvent || !term.parser?.registerOscHandler) return;
    const media = win.matchMedia('(prefers-reduced-motion: reduce)');
    let queried = false, agreed = false, visible = true, frame, response;
    let previous = -Infinity;
    let clocks, current, revision, tracks = [];
    const now = () => win.performance.now();
    function supported() {
        const mouse = term.modes?.mouseTrackingMode;
        return current && term.element?.isConnected && term.buffer.active.type === 'alternate' &&
            term.buffer.active.viewportY === term.buffer.active.baseY && mouse && mouse !== 'none';
    }
    const reduced = () => media.matches || settings.enabled === false || settings.paneMotion === false;
    function stop() {
        if (frame != null) win.cancelAnimationFrame(frame);
        frame = undefined;
    }
    function clear() {
        stop();
        current = revision = undefined;
        tracks = [];
    }
    function respond() {
        response = undefined;
        if (!queried || agreed || !supported()) return;
        // Only answer a real Kael session. The first 7759 can cause a fit
        // and another 7759 before the mouse protocol and borders are ready.
        const { layout, metrics } = current;
        if (!layout.views.some(v => borders.frameAt(v.x / metrics.width, v.first)?.edges[2])) return;
        agreed = true;
        service.triggerDataEvent('\x1b]7760;1\x1b\\');
    }
    function schedule() {
        if (frame != null || !tracks.length || doc.hidden || !visible || reduced()) return;
        frame = win.requestAnimationFrame(time => {
            frame = undefined;
            if (!supported() || doc.hidden || !visible) return;
            // Keep breathing at most 60 Hz on high-refresh displays.
            if (time - previous >= step - 0.5) {
                previous = time;
                paint(false);
            }
            schedule();
        });
    }
    function paint(force = true) {
        if (!current || !tracks.length) return;
        const time = now();
        for (const track of tracks) paintTrack(track, time, current.source, motion, reduced(), force);
    }
    function visibility() {
        stop();
        if (doc.hidden || !visible || !supported()) return;
        paint();
        schedule();
    }
    function rebuild() {
        tracks = [];
        if (!current || !clocks?.size) return;
        const { layout, metrics, layer } = current;
        for (const box of layout.views) {
            const surface = layout.surfaces.get(box.id);
            const clock = clocks.get(box.id);
            if (!surface || !clock) continue;
            const track = buildTrack(box, surface, clock, borders, layout, metrics, term, layer);
            if (track.rects.length || track.titles.length) tracks.push(track);
        }
        revision = borders.revision;
    }
    function update(layer, dimensions, layout, first, last) {
        if (!layout?.surfaces || !layer?._ctx?.canvas) return clear();
        const fresh = current?.layout !== layout || current?.source !== layer._ctx.canvas;
        if (fresh) current = { layout, metrics: borderMetrics(dimensions), layer, source: layer._ctx.canvas };
        if (queried && !agreed && response == null) response = win.requestAnimationFrame(respond);
        if (!clocks?.size || !supported()) return;
        // A menu can erase a stroke without sending any new OSC annotation.
        if (fresh || revision !== borders.revision || tracks.some(t => t.cells.some(c =>
            c.y >= first && c.y <= last && borders.frameAt(c.x, c.y) !== c.frame))) rebuild();
        if (doc.hidden || !visible) return;
        paint();
        schedule();
    }
    const packet = term.parser.registerOscHandler(protocol, message => {
        if (message === '?') {
            queried = true;
            if (!agreed && response == null) response = win.requestAnimationFrame(respond);
        } else if (message === '0') {
            clocks = undefined;
            clear();
        } else if (agreed) {
            const next = parseGlow(message, now());
            if (!next) return true;
            clocks = next;
            revision = undefined;
            if (!next.size) {
                tracks = [];
                stop();
            }
        }
        return true;
    });
    const resize = term.onResize(clear);
    const buffer = term.buffer.onBufferChange(() => {
        queried = agreed = false;
        clocks = undefined;
        clear();
    });
    media.addEventListener('change', visibility);
    doc.addEventListener('visibilitychange', visibility);
    const observer = win.IntersectionObserver && new win.IntersectionObserver(entries => {
        visible = entries.at(-1).isIntersecting;
        visibility();
    });
    observer?.observe(term.element);
    return {
        update,
        get active() { return agreed && !!clocks; },
        dispose() {
            if (agreed && supported()) service.triggerDataEvent('\x1b]7760;0\x1b\\');
            clear();
            if (response != null) win.cancelAnimationFrame(response);
            observer?.disconnect();
            media.removeEventListener('change', visibility);
            doc.removeEventListener('visibilitychange', visibility);
            resize.dispose();
            buffer.dispose();
            packet.dispose();
        },
    };
}

module.exports = { attachBorderGlow, parseGlow, glowStrength };

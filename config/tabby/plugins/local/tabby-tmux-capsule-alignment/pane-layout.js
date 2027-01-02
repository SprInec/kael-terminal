'use strict';

const { backdropColor, backdropFilter } = require('./backdrop');
const { borderMetrics, titleInset } = require('./canvas-pane-borders');
const { attachPaneDamage } = require('./pane-damage');

// OSC 7759 describes pane bodies, in the same grid as OSC 7757. The layout
// never contains shell text. A delayed packet for a different tty size must
// not resize this terminal or allocate canvases of the sender's choosing.
function parseLayout(message, cols, rows) {
    if (!message || message.length > 32768 || !/^[0-9,;]+$/.test(message)) return;
    const [version, width, height, windowId, active, flags, ...items] = message.split(';');
    if (version !== '1' || width !== String(cols) || height !== String(rows) ||
        !/^\d{1,10}$/.test(windowId) || !/^\d{1,10}$/.test(active) || !/^[0-7]$/.test(flags) ||
        !items.length || items.length > 256) return;
    const ids = new Set(), tiles = [], floats = [];
    let area = 0, floatingArea = 0;
    for (const item of items) {
        if (!/^\d{1,10}(,\d{1,5}){4},[01]$/.test(item)) return;
        const [id, x, y, w, h, floating] = item.split(',').map(Number);
        if (ids.has(id) || !x || !y || !w || !h || x + w >= cols || y + h >= rows - 1) return;
        ids.add(id);
        const pane = { id, x, y, w, h, floating: !!floating };
        if (floating) {
            floatingArea += (w + 2) * (h + 2);
            floats.push(pane);
        } else {
            // Cut each shared row between its two strokes. The resulting
            // rectangles must partition the whole workspace without holes.
            if (tiles.some(p => x < p.x + p.w + 2 && p.x < x + w + 2 &&
                y < p.y + p.h + 1 && p.y < y + h + 1)) return;
            area += (w + 2) * (h + 1);
            tiles.push(pane);
        }
    }
    if (!ids.has(+active) || area !== cols * (rows - 2) || floatingArea > 3 * cols * rows ||
        !!floats.length !== !!(flags & 4)) return;
    // Focusing a tile also changes tmux's z-order. It must not invalidate
    // a menu underlay when the tiled geometry is unchanged.
    tiles.sort((a, b) => a.id - b.id);
    return { cols, rows, windowId: +windowId, active: +active, flags: +flags, panes: tiles.concat(floats) };
}

// Reclaim a complete row without compressing glyphs. The top title and
// bottom rail share one cell's pixel budget. The cut also splits interior
// separators, giving every viewport its own title, body and bottom rail.
function geometry(layout, dimensions, left = 6, headroom = Infinity, dpr) {
    const { width: cw, height: ch } = dimensions.device.cell;
    const scale = ch / dimensions.css.cell.height;
    const stroke = Math.min(cw, Math.floor(ch / 2), Math.max(1, Math.round(scale)));
    const inset = Math.min(Math.floor((cw - stroke) / 2), Math.floor((ch - 2 * stroke) / 2));
    // Interior separators keep their existing cut. Only the outer rail
    // borrows the spare pixels above the grid to match the left margin.
    const rail = stroke + inset;
    const bottom = rail + Math.max(0, Math.min(Math.floor(ch / 3) - rail, Math.round(2 * scale)));
    const title = ch - bottom;
    const width = layout.cols * cw;
    // Mirror canvas-status.js: the session block starts half a cell in
    // from the left and has its own inset above the coloured pixels.
    const statusInset = Math.min(Math.round(scale), Math.floor((ch - 1) / 2));
    // xterm rounds the CSS canvas height. Use the actual pixel ratio to
    // round a DOM offset (6px at 125% must round to 8, never 7).
    const gap = Math.round(left * (dpr || scale)) + Math.floor(cw / 2) - statusInset;
    const extra = Math.max(0, Math.min(gap + rail - bottom, title, Math.floor(headroom * scale)));
    const footerShift = title - extra;
    const footer = (layout.rows - 1) * ch - footerShift;
    const views = layout.panes.map(p => {
        const y = (p.y - 1) * ch + (p.floating ? 0 : bottom);
        const limit = p.y + p.h === layout.rows - 2 ? footer : (p.y + p.h) * ch + (p.floating ? ch : bottom);
        return { id: p.id, first: p.y, last: p.y + p.h - 1, floating: p.floating, x: (p.x - 1) * cw, y: Math.max(y, bottom),
            w: (p.w + 2) * cw, h: Math.min(limit, footer) - Math.max(y, bottom) };
    });
    return { width, ch, bottom, title, extra, footer, footerShift, views };
}

function createViewport(parent, id) {
    const canvas = parent.ownerDocument.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.className = 'kael-pane-viewport';
    canvas.dataset.paneId = String(id);
    canvas.style.cssText = 'position:absolute;pointer-events:none';
    parent.appendChild(canvas);
    return { canvas, ctx };
}

// xterm owns VT parsing, glyph shaping and the Sixel atlas. Use its text
// layer as the raster cache. Only present damaged rows to each independent
// backing store, at 1:1 device pixels, including fractional desktop scales.
function paintViewport(view, source, box, first, last, occluders) {
    const { ctx } = view;
    const { x, y, w, h } = box;
    const top = Math.max(y, first), end = Math.min(y + h, last);
    if (top >= end) return;
    ctx.clearRect(0, top - y, w, end - top);
    ctx.drawImage(source, x, top, w, end - top, 0, top - y, w, end - top);
    // tmux already composited occluding panes into its backing grid.
    // Punch their footprint out of lower layers, including transparent ones.
    for (const other of occluders) {
        if (other.x < x + w && other.x + other.w > x && other.y < end && other.y + other.h > top)
            ctx.clearRect(other.x - x, other.y - y, other.w, other.h);
    }
}

// Keep the parser, atlas and input services shared, but send glyphs straight
// to each pane's own context. xterm iterates in visual order, including joined
// glyphs and the empty second cell of a wide character. Route runs by column,
// without serializing cells back to escape sequences or measuring strings.
function renderPaneText(layer, boxes, views, rows, first, last, ch, foreground, damage) {
    const shared = layer._ctx, draw = layer._drawChars;
    const targets = [];
    for (const box of boxes) {
        const top = Math.max(first, box.first);
        const end = Math.min(last, box.last);
        if (end < top) continue;
        const bands = damage ? damage.ranges.get(box.id) : [{ first: top, last: end }];
        if (!bands) continue;
        const view = views.get(box.id);
        // Seed each dirty band with its native background and draw glyphs
        // directly into the viewport. Disjoint bands share one clip.
        targets.push({ box, view, bands });
        view.ctx.save();
        view.ctx.beginPath();
        for (const band of bands) {
            paintViewport(view, shared.canvas, box, band.first * ch, (band.last + 1) * ch, []);
            view.ctx.rect(0, band.first * ch - box.y, box.w, (band.last + 1 - band.first) * ch);
        }
        view.ctx.clip();
        view.ctx.translate(-box.x, -box.y);
    }
    let previous, spans, index, currentSpan, skip;
    layer._drawChars = function (cell, x, y) {
        if (previous !== y) {
            previous = y;
            spans = rows[y];
            index = 0;
            currentSpan = undefined;
            skip = false;
        }
        while (spans && index < spans.length && x >= spans[index].end) index++;
        const span = spans?.[index];
        if (span && x >= span.start) {
            if (damage && currentSpan !== span) {
                currentSpan = span;
                skip = !damage.ranges.get(span.id)?.some(b => y >= b.first && y <= b.last);
            }
            if (skip) return;
            this._ctx = span.ctx;
        } else this._ctx = shared;
        return draw.call(this, cell, x, y);
    };
    try {
        foreground.call(layer, first, last);
    } finally {
        layer._ctx = shared;
        layer._drawChars = draw;
        for (const { view } of targets) view.ctx.restore();
    }
    // Keep a composite for the next popup's underlay, motion captures and
    // post-processing. Neither this copy nor the VT grid is shown on screen.
    for (const { box, view, bands } of targets) {
        for (const band of bands) {
            const top = band.first * ch, height = (band.last + 1 - band.first) * ch;
            shared.clearRect(box.x, top, box.w, height);
            shared.drawImage(view.canvas, 0, top - box.y, box.w, height, box.x, top, box.w, height);
        }
    }
}

// Keep the exposed margins of floating panes clear, just as paintViewport
// removes their footprint from the underlying text canvases.
function subtractFloat(rects, box) {
    const result = [];
    for (const r of rects) {
        const l = Math.max(r.l, box.x), t = Math.max(r.t, box.y);
        const b = Math.min(r.b, box.y + box.h), right = Math.min(r.r, box.x + box.w);
        if (l >= right || t >= b) { result.push(r); continue; }
        if (r.t < t) result.push({ ...r, b: t });
        if (r.b > b) result.push({ ...r, t: b });
        if (r.l < l) result.push({ l: r.l, t, r: l, b });
        if (r.r > right) result.push({ l: right, t, r: r.r, b });
    }
    return result;
}

// Clip the tint and the blur together. Use device pixels until the final
// CSS conversion so fractional scale factors match the canvas strokes.
function clipBackdrop(layout, dimensions, borders, style) {
    if (layout.clipReady && layout.clipRevision === borders?.revision) return;
    const { sx, sy, bottom, views } = layout;
    const { width, height, gap, stroke } = borderMetrics(dimensions);
    let changed = !layout.clipReady;
    for (const box of views) {
        let titled = false, complete = true;
        const row = box.first - 1;
        for (let x = box.x / width; x < (box.x + box.w) / width; x++) {
            const frame = borders?.frameAt(x, row);
            if (!frame?.edges[1] || frame.floating !== box.floating) complete = false;
            else if (frame.mode === 1) { titled = true; break; }
        }
        // A menu may temporarily replace the title cells.
        if (!complete && !titled && box.titled !== undefined) continue;
        if (box.titled !== titled) changed = true;
        box.titled = titled;
    }
    layout.clipReady = true;
    layout.clipRevision = borders?.revision;
    if (!changed) return;
    let rects = [];
    for (const box of views) {
        if (box.floating) rects = subtractFloat(rects, box);
        const inset = titleInset(box.titled, box.first - 1, box.floating, height,
            gap, stroke, -Math.floor(bottom / 2), layout);
        rects.push({ l: box.x + width - gap, r: box.x + box.w - width + gap,
            t: Math.max(box.y, box.first * height - inset),
            b: Math.min(box.y + box.h, (box.last + 1) * height + gap) });
    }
    const path = rects.map(({ l, t, r, b }) =>
        `M${l * sx} ${(t - bottom) * sy}H${r * sx}V${(b - bottom) * sy}H${l * sx}Z`).join('');
    style.clipPath = `path("${path}")`;
}

function attachPaneLayout(frontend, renderer, settings, resetEdges, borders) {
    const term = frontend.xterm, core = term._core;
    const fit = frontend.fitAddon, propose = fit?.proposeDimensions;
    const screen = core.screenElement, root = term.element, win = root?.ownerDocument.defaultView;
    const mouse = core._mouseService;
    if (settings?.paneLayout === false || !win || !screen || !propose || !mouse?.getCoords ||
        !mouse.getMouseReportCoords || !term.parser?.registerOscHandler || !renderer._renderLayers?.[0]?._drawChars) return;

    let layout, key, baseKey, current, source, host, backdrop, tint, bar, refit, timeout, enabled = false, disposed = false;
    let blockedSize, saved, repaint = false, local = false, measure = false;
    const damage = settings?.partialRedraw === false ? null : attachPaneDamage(term, renderer);
    const views = new Map();
    const shifted = new Map();
    const originalCoords = mouse.getCoords;
    const originalReport = mouse.getMouseReportCoords;
    const compatible = () => term.buffer.active.type === 'alternate' &&
        term.buffer.active.baseY === term.buffer.active.viewportY;
    const sizeKey = () => [layout?.cols, layout?.rows, layout?.windowId].join('/');
    const scheduleFit = () => {
        if (refit != null) return;
        refit = win.requestAnimationFrame(() => {
            refit = undefined;
            if (disposed || !root.isConnected || !root.parentElement?.clientHeight) return;
            if (frontend.resizeHandler) frontend.resizeHandler();
            else fit.fit();
        });
    };
    const proposeLayout = function () {
        const dims = propose.call(this);
        if (!enabled || !dims || !compatible()) return dims;
        // A drag can change the spare space without changing the row count.
        measure = true;
        return { ...dims, rows: dims.rows + 1 };
    };
    fit.proposeDimensions = proposeLayout;

    // The screen itself moves, so all body layers (IME, links, images,
    // selection and cursor) already agree on local coordinates. Only the
    // detached footer has a different origin. Preserve xterm's native
    // half-cell selection logic and its pixel mouse protocol.
    function remap(event, element) {
        if (!current || element !== screen) return event;
        const y = event.clientY - screen.getBoundingClientRect().top;
        if (y < current.footer * current.sy) return event;
        return { clientX: event.clientX, clientY: event.clientY + current.footerShift * current.sy };
    }
    const report = function (event, element, ...args) {
        return originalReport.call(this, remap(event, element), element, ...args);
    };
    const coords = function (event, element, ...args) {
        return originalCoords.call(this, remap(event, element), element, ...args);
    };
    mouse.getMouseReportCoords = report;
    mouse.getCoords = coords;

    // A tmux command prompt temporarily replaces the status bar. Move
    // both the native caret and the IME anchor with the detached row.
    function syncCursor() {
        const footer = current && term.buffer.active.cursorY === term.rows - 1;
        if (footer && !shifted.size) {
            for (const el of screen.querySelectorAll?.('.xterm-cursor-layer, .xterm-helpers') ?? []) {
                shifted.set(el, el.style.translate);
                el.style.translate = '0 var(--kael-footer-offset, 0px)';
            }
        } else if (!footer && shifted.size) {
            for (const [el, translate] of shifted) el.style.translate = translate;
            shifted.clear();
        }
    }
    const cursor = term.onCursorMove?.(syncCursor);

    function unmount() {
        damage?.reset();
        if (saved) {
            source.style.visibility = saved.visibility;
            root.style.height = saved.height;
            root.style.marginTop = saved.marginTop;
            root.style.overflow = saved.overflow;
            screen.style.top = saved.top;
            screen.style.removeProperty('--kael-footer-offset');
            screen.style.removeProperty('--kael-footer-top');
            screen.classList.remove('kael-pane-layout');
            backdrop.remove();
            host.remove();
            bar.canvas.remove();
        }
        views.clear();
        current = saved = host = backdrop = tint = bar = source = undefined;
        syncCursor();
    }
    function disable() {
        win.clearTimeout(timeout);
        unmount();
        layout = key = baseKey = undefined;
        resetEdges();
        if (enabled) {
            enabled = false;
            scheduleFit();
            term.refresh(0, term.rows - 1);
        }
    }

    const packet = term.parser.registerOscHandler(7759, message => {
        if (message === '0') {
            // A smaller second client may have fixed the window size. Don't
            // oscillate between two PTY sizes trying to acquire the extra row.
            if (enabled && layout && layout.rows !== term.rows) blockedSize = sizeKey();
            disable();
            return true;
        }
        if (!compatible()) return true;
        const next = parseLayout(message, term.cols, term.rows);
        if (!next) return true;
        const dimensions = p => [p.id, p.x, p.y, p.w, p.h, +p.floating].join(',');
        // OSC 7759's overlay bit also covers context menus and previews.
        // display-popup adds a pane. A menu over an existing float must
        // keep that float in the base layout, including its saved pixels.
        const front = next.panes.at(-1);
        if (front.floating && (next.flags & 2) &&
            (layout?.windowId !== next.windowId || layout.modal?.id === front.id ||
             !layout.panes.some(p => p.id === front.id))) {
            next.modal = front;
        }
        const modal = next.modal;
        const base = [next.windowId, next.cols, next.rows, next.flags & 1,
            ...next.panes.filter(p => p !== modal).map(dimensions)].join(';');
        const nextKey = modal ? base + ';modal,' + dimensions(modal) : base;
        if (base !== baseKey) resetEdges();
        baseKey = base;
        if (nextKey !== key) {
            repaint = true;
            key = nextKey;
        }
        layout = next;
        win.clearTimeout(timeout);
        if (!enabled && blockedSize !== sizeKey() && term.rows >= 5 && term.cols >= 6) {
            enabled = true;
            scheduleFit();
        }
        return true;
    });
    const buffer = term.buffer.onBufferChange(() => {
        blockedSize = undefined;
        disable();
    });
    const resize = term.onResize(() => {
        if (!enabled) return;
        unmount();
        win.clearTimeout(timeout);
        // An old server, a manual window size or a renderer swap may leave
        // this client without a matching layout. Never keep a clipped shell.
        timeout = win.setTimeout(() => {
            if (layout && layout.rows !== term.rows) blockedSize = sizeKey();
            disable();
        }, 1200);
    });

    function mount(canvas) {
        const parent = screen.ownerDocument.createElement('div');
        parent.className = 'kael-pane-viewports';
        parent.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:0';
        parent.setAttribute('aria-hidden', 'true');
        const footer = createViewport(screen, 'status');
        if (!footer) return false;
        footer.canvas.className = 'kael-pane-footer';
        footer.canvas.setAttribute('aria-hidden', 'true');
        host = parent;
        bar = footer;
        source = canvas;
        saved = { visibility: source.style.visibility, height: root.style.height, marginTop: root.style.marginTop,
            overflow: root.style.overflow, top: screen.style.top };
        // Status previews can cross pane gaps. Only clip the pane tint,
        // leaving the panel backdrop free to use its own outline.
        backdrop = screen.ownerDocument.createElement('div');
        backdrop.className = 'kael-pane-backdrop';
        backdrop.setAttribute('aria-hidden', 'true');
        Object.assign(backdrop.style, { position: 'absolute', left: '0', pointerEvents: 'none',
            zIndex: '0' });
        tint = screen.ownerDocument.createElement('div');
        tint.className = 'kael-pane-tint';
        Object.assign(tint.style, { position: 'absolute', inset: '0',
            backgroundColor: backdropColor(settings), backdropFilter });
        backdrop.appendChild(tint);
        screen.insertBefore(backdrop, source);
        screen.insertBefore(host, source);
        screen.classList.add('kael-pane-layout');
        source.style.visibility = 'hidden';
        root.style.overflow = 'clip';
        repaint = true;
        return true;
    }

    function place(view, box, sx, sy) {
        const canvas = view.canvas;
        if (canvas.width !== box.w) canvas.width = box.w;
        if (canvas.height !== box.h) canvas.height = box.h;
        Object.assign(canvas.style, { left: box.x * sx + 'px', top: box.y * sy + 'px',
            width: box.w * sx + 'px', height: box.h * sy + 'px' });
    }

    function prepare(layer, dimensions) {
        if (!enabled || !layout || layout.cols !== term.cols || layout.rows !== term.rows ||
            !compatible() || !dimensions?.css?.cell?.height || !layer?._ctx?.canvas) return;
        const canvas = layer._ctx.canvas;
        const { width: cw, height: ch } = dimensions.device.cell;
        const { width: widthCSS, height: heightCSS } = dimensions.css.cell;
        if (cw < 2 || ch < 6 || canvas.parentElement !== screen) {
            blockedSize = sizeKey();
            disable();
            return;
        }
        if (source && source !== canvas) unmount();
        if (!source && !mount(canvas)) { blockedSize = sizeKey(); disable(); return; }
        if (measure || current?.key !== key || current.cw !== cw || current.ch !== ch ||
            current.widthCSS !== widthCSS || current.heightCSS !== heightCSS) {
            measure = false;
            const sx = widthCSS / cw, sy = heightCSS / ch;
            const parent = root.parentElement;
            const tab = parent?.closest?.('terminaltab') ?? parent?.parentElement;
            const bounds = tab?.getBoundingClientRect?.();
            const left = bounds ? screen.getBoundingClientRect().left - bounds.left : undefined;
            const height = (term.rows - 1) * heightCSS;
            const space = parent?.getBoundingClientRect?.();
            // The title is centred below the top of the cell. Its empty
            // leading can absorb a rounding shortfall without moving text
            // into the neighbouring row or clipping the title.
            const leading = Math.max(0, (layer._deviceCharTop ?? 0) - 1) * sy;
            const headroom = space ? space.height - height + Math.min(2, leading) : undefined;
            const metrics = geometry(layout, dimensions, left, headroom, win.devicePixelRatio);
            current = { ...metrics, backdrop, modal: layout.modal, sx, sy, key, cw, widthCSS, heightCSS, spans: [], surfaces: views };
            // Grow upwards into Tabby's padding and whole-row rounding
            // remainder. Keep the same footprint for FitAddon and the bar.
            root.style.marginTop = -metrics.extra * sy + 'px';
            root.style.height = height + metrics.extra * sy + 'px';
            screen.style.top = -metrics.bottom * sy + 'px';
            screen.style.setProperty('--kael-footer-offset', -metrics.footerShift * sy + 'px');
            screen.style.setProperty('--kael-footer-top', metrics.footer * sy + 'px');
            Object.assign(backdrop.style, { top: metrics.bottom * sy + 'px',
                width: metrics.width * sx + 'px', height: (metrics.footer - metrics.bottom) * sy + 'px' });
            const ids = new Set();
            for (const box of metrics.views) {
                const view = views.get(box.id) ?? createViewport(host, box.id);
                if (!view) { blockedSize = sizeKey(); disable(); return; }
                views.set(box.id, view);
                ids.add(box.id);
                const span = { id: box.id, start: box.x / cw, end: (box.x + box.w) / cw, ctx: view.ctx };
                for (let row = box.first; row <= box.last; row++) (current.spans[row] ??= []).push(span);
                place(view, box, sx, sy);
                view.canvas.style.zIndex = box.floating ? '1' : '0';
            }
            for (const row of current.spans) row?.sort((a, b) => a.start - b.start);
            for (const [id, view] of views) {
                if (ids.has(id)) continue;
                view.canvas.remove();
                views.delete(id);
            }
            place(bar, { x: 0, y: metrics.footer, w: metrics.width, h: ch }, sx, sy);
            repaint = true;
        }
        clipBackdrop(current, dimensions, borders, tint.style);
        for (const [id, view] of views) {
            const active = id === layout.active ? 'true' : 'false';
            if (view.canvas.dataset.active !== active) view.canvas.dataset.active = active;
        }
        current.windowId = layout.windowId;
        current.flags = layout.flags;
        current.tmuxOverlay = !!(layout.flags & 2);
        local = false;
        syncCursor();
        return current;
    }

    function render(layer, draw, first, last, overlay) {
        const foreground = layer._drawForeground;
        // A tmux overlay can straddle any number of panes. Shape its glyphs
        // once across the full row before clipping into the visible surfaces.
        if (!current || !foreground || (layout.flags & 6) || overlay) {
            damage?.reset();
            return draw();
        }
        const plan = damage?.plan(current, layer, first, last, repaint);
        const ctx = layer._ctx;
        if (plan) {
            // Preserve the shared underlay too: menus, motion and image
            // captures all read this layer before the next redraw.
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, ctx.canvas.width, ctx.canvas.height);
            for (const rect of plan.holes) ctx.rect(...rect);
            ctx.clip('evenodd');
        }
        layer._drawForeground = function (start, end) {
            renderPaneText(this, current.views, views, current.spans, start, end, current.ch, foreground, plan);
            local = true;
        };
        try {
            return draw();
        } catch (error) {
            damage?.reset();
            throw error;
        } finally {
            if (plan) ctx.restore();
            layer._drawForeground = foreground;
        }
    }

    function paint(first, last, edgesOnly = false) {
        if (!current) return;
        const { views: boxes, ch, width } = current;
        const start = repaint ? 0 : first * ch, end = repaint ? term.rows * ch : (last + 1) * ch;
        const floats = boxes.filter(b => b.floating);
        for (const box of boxes) {
            if (box.floating) floats.shift();
            const view = views.get(box.id);
            if (edgesOnly && local && !repaint) {
                // Native glyphs already landed in their final canvases.
                paintViewport(view, source, box, start, Math.min(end, box.first * ch), floats);
                paintViewport(view, source, box, Math.max(start, (box.last + 1) * ch), end, floats);
            } else paintViewport(view, source, box, start, end, floats);
        }
        // The status animator takes ownership of its own transparent strip.
        const animated = !!source.style.clipPath;
        const wasHidden = bar.canvas.style.visibility === 'hidden';
        if (animated !== wasHidden) bar.canvas.style.visibility = animated ? 'hidden' : '';
        if (!animated && (wasHidden || end > (term.rows - 1) * ch))
            paintViewport(bar, source, { x: 0, y: (term.rows - 1) * ch, w: width, h: ch }, 0, term.rows * ch, []);
        repaint = false;
    }
    return { prepare, paint, render, get current() { return current; }, dispose() {
        disposed = true;
        win.cancelAnimationFrame(refit);
        win.clearTimeout(timeout);
        damage?.dispose();
        packet.dispose();
        buffer.dispose();
        cursor?.dispose();
        resize.dispose();
        unmount();
        if (fit.proposeDimensions === proposeLayout) fit.proposeDimensions = propose;
        if (mouse.getMouseReportCoords === report) mouse.getMouseReportCoords = originalReport;
        if (mouse.getCoords === coords) mouse.getCoords = originalCoords;
        if (enabled && root.isConnected) frontend.resizeHandler?.();
    } };
}

module.exports = { attachPaneLayout, parseLayout, geometry, paintViewport };

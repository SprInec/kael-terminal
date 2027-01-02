'use strict';

// Keep the terminal raster and menu labels at full contrast.
const backdropFilter = 'blur(7px)';
function backdropColor(settings) {
    const opacity = settings?.menuOpacity;
    const alpha = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 0.65;
    return 'rgba(26,30,29,' + alpha + ')';
}

// tmux replaces the covered cells. Put the pre-popup raster back below
// the live glyphs, with the same CSS blur and tint as a graphical menu.
function panelBackdrop(settings) {
    let node, previous;
    function reset() {
        node?.remove();
        node = previous = undefined;
    }
    function update(layout, box, w, h, rows) {
        if (!box || !layout?.backdrop) return reset();
        const { sx, sy, bottom, footer, backdrop } = layout;
        const saved = box.behind?.slices[0];
        const stroke = Math.max(1, Math.round(1 / sy));
        const gap = Math.floor((w - stroke) / 2);
        const inset = box.preview ? (saved ? gap : 0) : w - gap - stroke;
        const left = box.left * w + inset;
        const top = box.top * h + (box.preview && !saved ? 0 : Math.floor((h - stroke) / 2));
        const rail = box.bottom === rows - 2 ? bottom : h;
        const end = Math.min(footer, box.bottom * h + (box.preview ?
            (saved ? Math.floor((rail + stroke) / 2) : rail) : gap + stroke));
        const width = (box.right - box.left + 1) * w - 2 * inset;
        const key = [left, top, width, end, bottom, sx, sy].join('/');
        if (previous?.key === key && previous.saved === saved && previous.parent === backdrop) return;
        reset();
        const doc = backdrop.ownerDocument;
        node = doc.createElement('div');
        node.className = 'kael-panel-backdrop';
        Object.assign(node.style, { position: 'absolute', overflow: 'hidden', pointerEvents: 'none',
            left: left * sx + 'px', top: (top - bottom) * sy + 'px',
            width: width * sx + 'px', height: (end - top) * sy + 'px',
            borderRadius: box.preview ? Math.round(w * 0.4) * sx + 'px' : '0' });
        if (saved) {
            const { canvas, x, y } = saved;
            Object.assign(canvas.style, { position: 'absolute', left: (x - left) * sx + 'px',
                top: (y - top) * sy + 'px', width: canvas.width * sx + 'px', height: canvas.height * sy + 'px' });
            node.appendChild(canvas);
        }
        const tint = doc.createElement('div');
        Object.assign(tint.style, { position: 'absolute', inset: '0', backdropFilter,
            backgroundColor: backdropColor(settings) });
        node.appendChild(tint);
        backdrop.appendChild(node);
        previous = { key, saved, parent: backdrop };
    }
    return { update, reset };
}

module.exports = { backdropColor, backdropFilter, panelBackdrop };

'use strict';

const frameOsc = 7757;
const extendedFlag = 1 << 28;
const paletteFlag = 0x01000000;
const rgbFlag = 0x02000000;
// OSC 7757 marks only the preview stroke, never its neighbour on a shared row.
// Match the default pane tints in redraw_drop_hint.
const dropFills = new Map([
    ['0ab1e969', '#203523'], ['0a84ceff', '#182d41'], ['0affb477', '#392a20'],
]);
const left = 1;
const right = 2;
const up = 4;
const down = 8;
const topTitleMode = 1;
const bottomTitleMode = 3;
const frameModeMask = 3;
const floatingFrameFlag = 4;
// Direction refers to the pane relative to this border, not the active pane.
const codexLeftFlag = 8;
const codexRightFlag = 16;
const fallbackBorder = /^[─│┌┐└┘├┤┬┴┼╭╮╰╯╴╵╶╷]$/u;

function readEdge(field, count) {
    if (!field) return null;
    const match = /^([1-9a-f]):([0-9a-f]+)$/.exec(field);
    if (!match || (match[2].length !== 8 && match[2].length !== count * 8)) return undefined;
    return { mask: parseInt(match[1], 16), colors: match[2], fill: dropFills.get(match[2]) };
}

function attachPaneBorders(terminal) {
    const service = terminal._core?._bufferService;
    if (!service || !terminal.parser?.registerOscHandler) return null;
    const frames = new WeakMap();
    let revision = 0;
    const subscription = terminal.parser.registerOscHandler(frameOsc, message => {
        const fields = message.split(';');
        if (fields.length !== 7 || fields.slice(0, 4).some(field => !/^\d+$/.test(field))) return true;
        const [column, row, count, flags] = fields.slice(0, 4).map(Number);
        if (row >= terminal.rows || count < 1 || column + count > terminal.cols ||
            flags > (codexLeftFlag | codexRightFlag | floatingFrameFlag | frameModeMask)) return true;
        const mode = flags & frameModeMask;
        const floating = Boolean(flags & floatingFrameFlag);
        const codexLeft = Boolean(flags & codexLeftFlag);
        const codexRight = Boolean(flags & codexRightFlag);

        const buffer = service.buffer;
        const line = buffer.lines.get(buffer.ybase + row);
        if (!line?.loadCell || !line.setCell || column + count > line.length) return true;
        const edges = fields.slice(4).map(field => readEdge(field, count));
        if (edges.includes(undefined)) return true;
        revision++;

        const cell = terminal.buffer.active.getNullCell();
        const defaultAttributes = cell.extended;
        const titleRow = mode === topTitleMode || mode === bottomTitleMode;
        for (let offset = 0; offset < count; offset++) {
            const x = column + offset;
            cell.extended = defaultAttributes;
            line.loadCell(x, cell);
            const attributes = cell.extended.clone();
            const boxGlyph = titleRow && fallbackBorder.test(cell.getChars());
            frames.set(attributes, { mode, edges, offset, boxGlyph, floating, codexLeft, codexRight });
            // BufferLine replaces this reference on a normal write, including clears and overlays.
            cell.extended = attributes;
            cell.bg |= extendedFlag;
            line.setCell(x, cell);
        }
        return true;
    });

    return {
        dispose: () => subscription.dispose(),
        get revision() { return revision; },
        // Single-cell lookup for context outside the current repaint.
        frameAt(x, y) {
            const buffer = service.buffer;
            if (buffer.ydisp !== buffer.ybase || x < 0 || x >= terminal.cols) return;
            const line = buffer.lines.get(buffer.ydisp + y);
            if (line?.getBg?.(x) & extendedFlag) return frames.get(line._extendedAttrs?.[x]);
        },
        visibleFrames(first, last) {
            const result = new Map();
            const buffer = service.buffer;
            if (buffer.ydisp !== buffer.ybase) return result;
            for (let row = first; row <= last; row++) {
                const line = buffer.lines.get(buffer.ydisp + row);
                if (!line?._extendedAttrs || !line.getBg) continue;
                let rowFrames;
                for (const column in line._extendedAttrs) {
                    const attributes = line._extendedAttrs[column];
                    const x = Number(column);
                    if (x >= terminal.cols || !(line.getBg(x) & extendedFlag)) continue;
                    const frame = frames.get(attributes);
                    if (frame) (rowFrames ??= new Map()).set(x, frame);
                }
                if (rowFrames?.size) result.set(row, rowFrames);
            }
            return result;
        },
    };
}

function edgeColor(edge, offset, colors) {
    const start = edge.colors.length === 8 ? 0 : 8 * offset;
    const value = parseInt(edge.colors.slice(start, start + 8), 16);
    if (value & rgbFlag) return '#' + edge.colors.slice(start + 2, start + 8);
    if (value & paletteFlag) return colors.ansi[value & 255]?.css ?? colors.foreground.css;
    if (value === 8) return colors.foreground.css;
    if (value === 9) return colors.background.css;
    const index = value >= 90 && value <= 97 ? value - 82 : value;
    return colors.ansi[index]?.css ?? colors.foreground.css;
}

function titledTopColumns(columns) {
    // A title can span several packets. Align its entire edge, including both corners.
    const titled = new Set();
    let start = 0;
    let end = -1;
    let hasTitle = false;
    let previous;
    function finish() {
        if (hasTitle) {
            for (let column = start; column <= end; column++) titled.add(column);
        }
        hasTitle = false;
    }

    for (const [column, frame] of columns) {
        const edge = frame.edges[1];
        if (!edge || !(edge.mask & left) || column !== end + 1 ||
            !(previous?.edges[1]?.mask & right) || previous.floating !== frame.floating) {
            finish();
            start = column;
        }
        previous = frame;
        if (!edge) continue;
        end = column;
        hasTitle ||= frame.mode === topTitleMode;
    }
    finish();
    return titled;
}

function borderMetrics(dimensions) {
    const { width, height } = dimensions.device.cell;
    const pixelRatio = dimensions.device.canvas?.width / dimensions.css.canvas?.width ||
        height / dimensions.css.cell.height;
    const stroke = Math.min(width, Math.floor(height / 2), Math.max(1, Math.round(pixelRatio)));
    // Mirror the side strokes so both have the same whole-pixel clearance as the horizontal strokes.
    const gap = Math.min(Math.floor((width - stroke) / 2), Math.floor((height - 2 * stroke) / 2));
    return { width, height, gap, stroke };
}

function titleInset(titled, row, floating, height, gap, stroke, shift, layout) {
    const inset = titled ? Math.floor((height - stroke) / 2) : gap;
    return inset + (!floating && (row === 0 || (layout && titled)) ? shift : 0);
}

// The animated renderer records these same rectangles in pane-local coordinates.
function drawHorizontal(context, edge, color, x, y, width, height, gap, stroke, upper, inset = gap) {
    const { mask, fill } = edge;
    const lineY = y + (upper ? inset : height - inset - stroke);
    const stem = mask & right ? width - gap - stroke : gap;
    if (fill) {
        // Both strokes bound a corner. Neither the outer margin nor the
        // gap between two independent horizontal lines belongs to the fill.
        const start = mask & left ? 0 : stem + stroke;
        const end = mask & right ? width : stem;
        context.fillStyle = fill;
        context.fillRect(x + start, upper ? y : lineY + stroke, end - start, inset);
    }
    context.fillStyle = color;
    if (mask === (left | right)) {
        context.fillRect(x, lineY, width, stroke);
        return;
    }
    if (mask & right) context.fillRect(x + stem, lineY, width - stem, stroke);
    else context.fillRect(x, lineY, stem + stroke, stroke);
    if (upper) context.fillRect(x + stem, y, stroke, inset);
    else context.fillRect(x + stem, lineY + stroke, stroke, inset);
}

function drawSide(context, edge, color, x, y, width, height, gap, stroke) {
    const stem = edge.mask & right ? width - gap - stroke : gap;
    if (edge.fill) {
        context.fillStyle = edge.fill;
        context.fillRect(x + (edge.mask & right ? stem + stroke : 0), y, gap, height);
    }
    context.fillStyle = color;
    const length = edge.mask & down ? height : Math.floor(height / 2);
    context.fillRect(x + stem, y + (edge.mask & up ? 0 : height - length), stroke, length);
}

function drawFrames(layer, dimensions, rows, topShift, pulse, layout) {
    const pane = pulse?.pane;
    const tint = pulse && 'rgb(' + pulse.base.map(c => Math.round(c * pulse.brightness)).join(',') + ')';
    function border(edge, offset, column, row, side) {
        const native = edgeColor(edge, offset, colors);
        if (!pane || !native.startsWith('#') || native.length !== 7 ||
            column < pane.x || column >= pane.x + pane.w) return native;
        const matches = side === 0 ? row === pane.y + pane.h - 1 :
            side === 1 ? row === pane.y :
            row > pane.y && row < pane.y + pane.h - 1 &&
            (column === pane.x || column === pane.x + pane.w - 1);
        if (!matches) return native;
        // Keep unrelated status colours, even on the same pane.
        const value = parseInt(native.slice(1), 16);
        const r = value >> 16, g = value >> 8 & 255, b = value & 255;
        const ratio = Math.max(r, g, b) / Math.max(...pulse.base);
        const [red, green, blue] = pulse.base;
        return ratio >= 0.51 && ratio <= 1 && Math.abs(red * ratio - r) <= 1.5 &&
            Math.abs(green * ratio - g) <= 1.5 && Math.abs(blue * ratio - b) <= 1.5 ? tint : native;
    }
    const { width, height, gap, stroke } = borderMetrics(dimensions);
    const colors = layer._themeService.colors;
    const context = layer._ctx;
    context.save();
    try {
        for (const [row, columns] of rows) {
            const y = row * height;
            const titled = titledTopColumns(columns);
            for (const [column, { edges: [upper, lower, side], offset, mode, boxGlyph, floating }] of columns) {
                const x = column * width;
                if (upper) {
                    drawHorizontal(context, upper, border(upper, offset, column, row, 0),
                        x, y, width, height, gap, stroke, true);
                }
                if (lower && (mode !== topTitleMode || boxGlyph)) {
                    drawHorizontal(context, lower, border(lower, offset, column, row, 1),
                        x, y, width, height, gap, stroke, false,
                        titleInset(titled.has(column), row, floating, height, gap, stroke, topShift, layout));
                }
                if (side) {
                    drawSide(context, side, border(side, offset, column, row, 2), x, y, width, height, gap, stroke);
                }
            }
        }
    } finally {
        context.restore();
    }
}

// Draw inside the three cells reserved by tmux. Font fallback gives the
// diagonal and exchange glyphs different baselines and sometimes two cells.
const dropIcons = new Map([
    ['↗', 'M4 12H20 M12 4V20 M7 9L4 12L7 15 M17 9L20 12L17 15 M9 7L12 4L15 7 M9 17L12 20L15 17'],
    ['⇄', 'M4 8H20L16 4 M20 16H4L8 20'],
    ['◀', 'M20 12H4 M11 5L4 12L11 19'],
    ['▶', 'M4 12H20 M13 5L20 12L13 19'],
    ['▲', 'M12 20V4 M5 11L12 4L19 11'],
    ['▼', 'M12 4V20 M5 13L12 20L19 13'],
    ['×', 'M6 6L18 18 M6 18L18 6'],
]);

function drawDropIcon(ctx, cell, column, row, buffer, { width, height }) {
    if (!buffer || !cell.isBold() || !cell.isFgRGB() || cell.getFgColor() !== 0x101c18 ||
        !cell.isBgRGB() || cell.isInverse() || column < 1) return false;
    const path = dropIcons.get(cell.getChars());
    const Path = ctx.canvas?.ownerDocument?.defaultView?.Path2D ?? globalThis.Path2D;
    if (!path || !Path) return false;
    const accent = cell.getBgColor().toString(16);
    const fill = dropFills.get('0a' + accent);
    if (!fill) return false;
    const line = buffer.getLine(buffer.viewportY + row);
    for (const x of [column - 1, column + 1]) {
        const pad = line?.getCell(x);
        if (!pad?.isBgRGB() || pad.getBgColor() !== cell.getBgColor() || pad.getChars().trim()) return false;
    }

    const w = 3 * width;
    // Leave equal breathing room on both axes. A 24 × 25 badge gets
    // a centered 20 × 20 square, with a 14-pixel arrow inside it.
    const size = Math.round(Math.min(w, height) * 5 / 6);
    ctx.save();
    try {
        ctx.translate((column - 1) * width, row * height);
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, w, height);
        ctx.translate((w - size) / 2, (height - size) / 2);
        ctx.scale(size / 24, size / 24);
        ctx.fillStyle = '#' + accent;
        ctx.beginPath();
        ctx.roundRect(0, 0, 24, 24, 5);
        ctx.fill();
        ctx.strokeStyle = '#101c18';
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.lineWidth = 2;
        ctx.translate(1.5, 1.5);
        ctx.scale(7 / 8, 7 / 8);
        ctx.stroke(new Path(path));
    } finally {
        ctx.restore();
    }
    return true;
}

function withCanvasPaneBorders(layer, dimensions, rows, title, draw, buffer) {
    if (!rows.size || !layer._themeService?.colors || !dimensions.css.canvas.width) return draw();
    const drawBackground = layer._drawBackground;
    const drawChars = layer._drawChars;
    const context = layer._ctx;
    const titleContext = title.canvas?.getContext('2d') ?? context;
    const titleOffset = (title.canvas ? title.headroom : 0) - title.shift;
    layer._drawBackground = function (first, last) {
        drawBackground.call(this, first, last);
        drawFrames(this, dimensions, rows, title.shift, title.pulse, title.layout);
    };
    layer._drawChars = function (cell, column, row) {
        const frame = rows.get(row)?.get(column);
        if (frame?.mode === 0 || frame?.boxGlyph) return;
        if (!frame && drawDropIcon(this._ctx, cell, column, row, buffer, dimensions.device.cell)) return;
        if ((row === 0 || title.layout) && title.shift && frame?.mode === topTitleMode && !frame.floating) {
            // Keep the native glyphs intact when the title extends above the main canvas.
            this._ctx = titleContext;
            titleContext.save();
            titleContext.translate(0, titleOffset);
            try {
                return drawChars.call(this, cell, column, row);
            } finally {
                titleContext.restore();
                this._ctx = context;
            }
        }
        return drawChars.call(this, cell, column, row);
    };
    try {
        return draw();
    } finally {
        layer._drawBackground = drawBackground;
        layer._drawChars = drawChars;
    }
}

module.exports = { attachPaneBorders, withCanvasPaneBorders, borderMetrics, drawHorizontal, drawSide, titleInset, titledTopColumns };

'use strict';

// xterm 5 BufferLine stores [content, foreground, background]. Only reuse
// pixels when the actual words match. No hashes, canvas readback or text
// decoding. Combined characters and extended attributes live outside the
// packed array, so compare those separately or conservatively repaint.
const extended = 1 << 28;
const combined = 1 << 21;

function changed(line, cache, start, end) {
    const data = line._data;
    for (let x = start; x < end; x++) {
        const i = x * 3;
        if (cache.words[i] !== data[i] || cache.words[i + 1] !== data[i + 1] ||
            cache.words[i + 2] !== data[i + 2]) return true;
        if ((data[i] & combined) && cache.strings[x] !== line._combined?.[x]) return true;
        if (data[i + 2] & extended) {
            const attr = line._extendedAttrs?.[x];
            // Border markers are replaced by OSC 7757. The image addon
            // mutates existing tiles, so keep their values, not references.
            if (!attr || attr !== cache.edges[x]) return true;
            if (x !== start && x !== end - 1) {
                const image = cache.images?.[x];
                if (!image || image.id !== attr.imageId || image.tile !== attr.tileId ||
                    image.ext !== attr.ext || image.url !== attr.urlId) return true;
            }
        }
    }
    return false;
}

function snapshot(line, cols, prior) {
    const record = prior?.words.length === cols * 3 ? prior : { words: new Uint32Array(cols * 3) };
    record.words.set(line._data.subarray(0, cols * 3));
    record.strings = { ...line._combined };
    record.edges = { ...line._extendedAttrs };
    record.images = undefined;
    for (const col in record.edges) {
        const attr = record.edges[col];
        if (attr?.imageId > 0 && (record.words[3 * col + 2] & extended)) {
            (record.images ??= {})[col] = { id: attr.imageId, tile: attr.tileId, ext: attr.ext, url: attr.urlId };
        }
    }
    return record;
}

// Each dirty range is local to one pane. A full-width xterm damage report
// for two log panes must not repaint the editor between them. Keep the
// entire width of each changed row for CJK, ligatures and custom widgets.
function collectDamage(cache, layout, buffer, cols, first, last, reuse) {
    const ranges = new Map();
    for (let y = first; y <= last; y++) {
        const spans = layout.spans[y];
        if (!spans?.length) continue;
        const line = buffer.lines.get(buffer.ydisp + y);
        if (!line || !(line._data instanceof Uint32Array) || line._data.length < cols * 3) {
            cache.length = 0;
            return;
        }
        const prior = cache[y];
        let update = false;
        for (const span of spans) {
            if (reuse && prior && !changed(line, prior, span.start, span.end)) continue;
            update = true;
            if (!reuse) continue;
            let bands = ranges.get(span.id);
            if (!bands) ranges.set(span.id, bands = []);
            const tail = bands.at(-1);
            if (tail && tail.last + 1 === y) tail.last = y;
            else bands.push({ first: y, last: y });
        }
        if (update) cache[y] = snapshot(line, cols, prior);
    }
    if (!reuse) return;
    const holes = [];
    for (const box of layout.views) {
        const start = Math.max(first, box.first);
        const end = Math.min(last, box.last) + 1;
        if (start >= end) continue;
        let from = start;
        for (const band of ranges.get(box.id) ?? []) {
            if (from < band.first) holes.push([box.x, from * layout.ch, box.w, (band.first - from) * layout.ch]);
            from = band.last + 1;
        }
        if (from < end) holes.push([box.x, from * layout.ch, box.w, (end - from) * layout.ch]);
        // A checkerboard of small clips costs more than the original pass.
        if (holes.length > 64) return;
    }
    return holes.length ? { ranges, holes } : undefined;
}

function attachPaneDamage(term, renderer) {
    const core = term._core;
    const service = core?._bufferService;
    if (!service || !term.onWriteParsed) return;
    const cache = [];
    let parsed = false, layout, atlas;
    function reset() { cache.length = 0; parsed = false; layout = atlas = undefined; }
    const events = [
        term.onWriteParsed(() => { parsed = true; }),
        term.onResize(reset), term.buffer.onBufferChange(reset),
        term.onSelectionChange?.(reset),
        core._themeService?.onChangeColors?.(reset),
        core._optionsService?.onOptionChange?.(reset),
        core._decorationService?.onDecorationRegistered?.(reset),
        core._decorationService?.onDecorationRemoved?.(reset),
    ];
    // Explicit repaint requests may carry changed context without changed
    // cells, e.g. an animated composer, a new font or a selection.
    const clear = renderer.clear;
    function invalidate(...args) {
        reset();
        return clear.apply(this, args);
    }
    if (clear) renderer.clear = invalidate;

    function plan(current, layer, first, last, forced) {
        const write = parsed;
        parsed = false;
        if (current !== layout || atlas !== layer._charAtlas || forced) reset();
        if (!current || (current.flags & 6) || term.hasSelection?.() || !service.buffer?.lines?.get) {
            reset();
            return;
        }
        layout = current;
        atlas = layer._charAtlas;
        return collectDamage(cache, current, service.buffer, term.cols, first, last, write && !forced);
    }
    return { plan, reset, dispose() {
        if (renderer.clear === invalidate) renderer.clear = clear;
        for (const event of events) event?.dispose();
        reset();
    } };
}

module.exports = { attachPaneDamage, collectDamage };

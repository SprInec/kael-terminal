'use strict';

const symbols = 'SPESBOTspesbot';

function noise(n) {
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// Cache the rain glyphs once per size and palette.
function alphabet(ctx, size, palette) {
    const atlas = ctx.canvas.ownerDocument.createElement('canvas');
    const slot = Math.ceil(size * 1.4);
    atlas.width = slot * symbols.length;
    atlas.height = slot * palette.length;
    const pen = atlas.getContext('2d');
    pen.font = Math.round(size) + 'px "Liberation Mono", monospace';
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    for (let i = 0; i < palette.length; i++) {
        pen.fillStyle = palette[i];
        for (let j = 0; j < symbols.length; j++) {
            pen.fillText(symbols[j], (j + 0.5) * slot, (i + 0.5) * slot, size);
        }
    }
    return (hash, color, x, y) => {
        const column = Math.floor(hash * symbols.length);
        ctx.drawImage(atlas, column * slot, color * slot, slot, slot,
            Math.round(x - slot / 2), Math.round(y - slot / 2), slot, slot);
    };
}

// Each stream stays on one vertical axis. Depth controls speed and scale.
function rainField(w, h, spacing) {
    const streams = [];
    const count = Math.ceil(w / spacing * 0.61);
    for (let i = 0; i < count; i++) {
        const origin = noise(101 + i) * w;
        const strands = 1 + Math.floor(noise(i + 251) * 5);
        for (let j = 0; j < strands; j++) {
            const id = 5011 * i + 379 * j;
            const depth = noise(id + 190);
            const line = spacing * (0.62 + depth * 1.23);
            const length = Math.ceil(4 + h / line * (0.1 + 0.46 * noise(id + 144)));
            const span = h + line * length + h * noise(id + 221);
            streams.push({ id, depth, line, length, span,
                x: (w + origin + (j - strands / 2) * spacing * 0.84) % w,
                speed: (4 + depth * 9) * line,
                offset: noise(id + 52) * span });
        }
    }
    return streams.sort((a, b) => a.depth - b.depth);
}

function matrixSaver(ctx, w, h) {
    const palette = ['#086043', '#0da068', '#15eb87', '#65ffac', '#aeffdb', '#f1fff5', '#65efde'];
    const spacing = Math.max(12, Math.ceil(w / 136), Math.ceil(h / 70));
    const streams = rainField(w, h, spacing);
    const field = ctx.createRadialGradient(w * 0.46, h * 0.51, 0, w / 2, h / 2, Math.hypot(w, h) / 2);
    field.addColorStop(0, '#02140f');
    field.addColorStop(0.68, '#010b0b');
    field.addColorStop(1, '#000404');
    const rain = [0.58, 0.94, 1.37].map(size => alphabet(ctx, spacing * size, palette));
    // Fine vertical traces break up the gaps between wider streams.
    const dust = Array.from({ length: Math.min(950, Math.ceil(w * h / 1400)) }, (_, i) => ({
        x: w * noise(i + 732), phase: noise(i + 815), speed: 0.02 + 0.11 * noise(i + 290),
        length: 1 + spacing * 0.85 * noise(i + 425) ** 6,
    }));

    return seconds => {
        ctx.globalAlpha = 1;
        ctx.fillStyle = field;
        ctx.fillRect(0, 0, w, h);
        for (const stream of streams) {
            const { speed, depth, length, offset, span, id, line, x } = stream;
            const head = (seconds * speed + offset) % span;
            const sprite = rain[depth < 0.43 ? 0 : depth < 0.84 ? 1 : 2];
            for (let age = 0; age < length; age++) {
                const y = head - age * line;
                if (y < -line || y > h + line) continue;
                const grain = noise(id + age * 37);
                if (grain < 0.14 && age > 1) continue;
                const strength = (1 - age / length) ** 1.52;
                const hash = noise(id + age * 19 + Math.floor(seconds * (1 + depth * 3) + grain) * 97);
                ctx.globalAlpha = (0.29 + depth * 0.7) * (0.14 + strength * 0.86) *
                    (age === 0 ? 1 : 0.58 + grain * 0.42);
                const color = age === 0 ? 5 : age === 1 ? (id % 3 ? 3 : 6) : Math.floor(strength * 3);
                sprite(hash, color, x, y);
            }
        }
        ctx.fillStyle = '#78ffd1';
        for (const d of dust) {
            const pos = (seconds * d.speed + d.phase) % 1;
            ctx.globalAlpha = 0.34 * Math.sin(Math.PI * pos) ** 2 * (0.4 + 0.6 * Math.cos(pos * 21) ** 2);
            ctx.fillRect(d.x, pos * h, 1, d.length);
        }

        return true;
    };
}

if (typeof module !== 'undefined') module.exports = { matrixSaver, rainField, symbols };

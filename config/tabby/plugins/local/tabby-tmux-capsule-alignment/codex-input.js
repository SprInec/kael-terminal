'use strict';

// Different Codex launches can use different Ada shades in adjacent tmux
// panes. Resolve each background run independently, including partial redraws.
const surfaces = new Map();
for (const [composer, history] of [[0x1e1e1e, 0x282828], [0x323232, 0x3c3c3c]]) {
    surfaces.set('#' + composer.toString(16), { color: composer, composer });
    surfaces.set('#' + history.toString(16), { color: history, composer });
}
const inactiveComposer = 0x212121;
const foreground = 0xcacaca;
const isHistoryMark = mark => mark === '›';
const isPromptMark = mark => mark === '›' || mark === '»';

// Codex changes Max and Ultra ink when the terminal answers OSC 10/11.
// Keep the fallback palette for launches without color replies.
function activePrompt(cell) {
    if (!cell.isBold() || !cell.isFgRGB()) return false;
    const mark = cell.getChars(), ink = cell.getFgColor();
    return (mark === '›' && (ink === foreground || ink === 0xf7b555 || ink === 0xffb242)) ||
        (mark === '»' && (ink === 0xbc8cf7 || ink === 0xba82ff));
}

const composerInk = opacity => `rgba(194, 205, 201, ${opacity})`;
const glowInk = opacity => `rgba(174, 219, 204, ${opacity})`;
const ruleInk = composerInk(0.17);
const promptInk = composerInk(0.3);
const glowPeak = glowInk(0.5);
const historyStyle = 'rgba(0, 0, 0, 0.20)';
const panelOpacity = 0.15;
const panelStyle = 'rgba(0, 0, 0, ' + panelOpacity + ')';
const selection = 0x63a8f8;
const menuBase = 0x18212a;
const menuStyle = '#' + menuBase.toString(16);
const menuSelection = 0xb1e969;
const menuSelectionOpacity = 0.20;
const menuSelectionStyle = 'rgba(177, 233, 105, 0.20)';
function blend(base, channels, opacity) {
    return channels.reduce((rgb, channel, index) => {
        const under = base >> (16 - 8 * index) & 255;
        return (rgb << 8) | Math.round(under + (channel - under) * opacity);
    }, 0);
}
function menuComposite(layer) {
    const base = (layer._themeService?.colors?.background?.rgba ?? 0x171717ff) >>> 8;
    return blend(base, [0xb1, 0xe9, 0x69], menuSelectionOpacity);
}
const selectionOpacity = 0.32;
const selectionChannels = [selection >> 16, selection >> 8 & 255, selection & 255];
const selectionStyle = 'rgba(' + [...selectionChannels, selectionOpacity].join(', ') + ')';
const rgbMode = 0x03000000;
const dimFlag = 0x08000000;

// xterm checks glyph contrast against the cell background, even when the
// canvas has already painted a translucent replacement for that background.
function blend(base, channels, opacity) {
    return channels.reduce((rgb, channel, index) => {
        const under = base >> (16 - 8 * index) & 255;
        return (rgb << 8) | Math.round(under + (channel - under) * opacity);
    }, 0);
}

function selectionBackground(layer, approval) {
    let base = (layer._themeService?.colors?.background?.rgba ?? 0x171717ff) >>> 8;
    if (approval) base = blend(base, [0, 0, 0], panelOpacity);
    return blend(base, selectionChannels, selectionOpacity);
}

// A custom justification can replace the question, and the selected row
// can precede the identifying option. Check the entire popup on each redraw.
const approvalQuestion = /^Would you like to (?:run the following command|grant these permissions|make the following edits|send input to the existing terminal)\?/iu;
const codexRefusal = /^No, and tell Codex\b/iu;
const approvalOption = /^(?:Yes, (?:just this once|proceed|grant these permissions|and (?:don['’]t ask again|allow (?:these permissions|this host)))|No, (?:continue without running it|and block this host)|Allow (?:and don['’]t ask me again|for this session))\b/iu;

const activeTab = 0x4c4c4c;
const inactiveThreadTab = 0x4a4a4a;
const menuColors = new Set([selection, activeTab, 0x232323, 0x383838,
    ...Array.from(surfaces.values(), surface => surface.color)]);
const menuStyles = new Map(Array.from(menuColors, color => ['#' + color.toString(16), color]));
// The unfocused side thread has its own composer shade and a dim
// chevron. Do not add that shade to the popup or keyboard-input palettes.
surfaces.set('#212121', { color: inactiveComposer, composer: inactiveComposer });
const menuHint = /Back to bottom|Select Model and Effort|Update Model Permissions|Loading permission profiles|Resume a previous|usage settings.*esc/iu;
const menuKeys = /(?:enter|select|tabs|copy all|navigate|↑\/↓).*·.*esc (?:back|close|cancel|dismiss|exit)/iu;
const returnHint = /↓\s*Back to bottom\s*·\s*esc/i;

// Match xterm's glyph atlas baseline. Use a stable sample so that typing
// or repainting a single padding row never moves the underline.
function inputCenter(layer, height) {
    const ctx = layer._ctx;
    if (!layer._getFont || !ctx.measureText) return height / 2;
    ctx.save();
    ctx.textBaseline = 'ideographic';
    function center(text, bold) {
        ctx.font = layer._getFont(bold, false);
        const metrics = ctx.measureText(text);
        return layer._deviceCharTop + layer._deviceCharHeight +
            (metrics.actualBoundingBoxDescent - metrics.actualBoundingBoxAscent) / 2;
    }
    const midpoint = (center('›', true) + center('Aa0', false)) / 2;
    ctx.restore();
    return Number.isFinite(midpoint) ? midpoint : height / 2;
}

// Size the prompt relative to the terminal's ASCII > while keeping the
// original text cell and cursor coordinates intact.
function drawPrompt(layer, glyph, x, y, width, height, ripples) {
    const ctx = layer._ctx;
    if (!layer._getFont || !ctx.measureText || !glyph.isFgRGB() || glyph.isInvisible?.()) return false;
    ctx.save();
    try {
        ctx.font = layer._getFont(!!glyph.isBold(), false);
        ctx.textBaseline = 'ideographic';
        ctx.textAlign = 'left';
        const target = ctx.measureText('>');
        const inkWidth = Math.min(width, target.actualBoundingBoxLeft + target.actualBoundingBoxRight);
        const inkHeight = Math.min(height, target.actualBoundingBoxAscent + target.actualBoundingBoxDescent);
        const baseline = layer._deviceCharTop + layer._deviceCharHeight;
        if (![inkWidth, inkHeight, baseline].every(v => Number.isFinite(v) && v > 0)) return false;
        // Keep the stroke and vertical center while nudging the smaller mark right.
        const stroke = Math.max(1.5, Math.min(inkWidth, inkHeight) * 0.18);
        const w = inkWidth * 0.9, h = inkHeight * 0.9;
        const left = x * width + Math.min(width - w, width * 0.6 - w / 2);
        const top = y * height + Math.round(baseline - target.actualBoundingBoxAscent) + (inkHeight - h) / 2;
        ctx.beginPath();
        ctx.rect(x * width, y * height, width, height);
        ctx.clip();
        ctx.beginPath();
        ctx.lineWidth = stroke;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.strokeStyle = promptInk;
        if (glyph.isDim?.()) ctx.globalAlpha *= 0.5;
        const step = glyph.getChars() === '»' ? w / 2 : 0;
        for (const start of step ? [left, left + step] : [left]) {
            ctx.moveTo(start + stroke / 2, top + stroke / 2);
            ctx.lineTo(start + (w - step) - stroke / 2, top + h / 2);
            ctx.lineTo(start + stroke / 2, top + h - stroke / 2);
        }
        ctx.stroke();
        const glow = ripples?.promptGlow(x, y);
        if (glow > 0) {
            ctx.strokeStyle = glowPeak;
            ctx.globalAlpha *= glow;
            ctx.stroke();
        }
        return true;
    } finally {
        ctx.restore();
    }
}

// Animate only a confirmed composer. Keep coordinates and timing, never input text.
function attachCodexRipples(term, settings = {}) {
    const doc = term.element?.ownerDocument;
    const win = doc?.defaultView;
    if (!win || !term.onData || settings.enabled === false || settings.codexRipples === false) return;
    const media = win.matchMedia('(prefers-reduced-motion: reduce)');
    let active, frame;
    function refreshComposer({ prompt, row }) {
        for (const y of [prompt, row]) {
            if (y >= 0 && y < term.rows) term.refresh(y, y);
        }
    }
    function sampleWave(w, now) {
        const t = Math.max(0, Math.min(1, (now - w.time) / w.life));
        const strength = w.power * Math.min(1, t * 9) * (1 - t) ** 1.3;
        return { t, strength, glow: Math.min(1, strength * 0.55) };
    }
    function stop() {
        if (frame !== undefined) win.cancelAnimationFrame(frame);
        frame = undefined;
        const old = active;
        active = undefined;
        if (old) refreshComposer(old);
    }
    function tick(now) {
        frame = undefined;
        if (!active) return;
        const buf = term.buffer.active;
        if (media.matches || doc.hidden || term.hasSelection?.() || buf.baseY !== buf.viewportY ||
            buf.cursorX < active.left || buf.cursorX >= active.right ||
            buf.cursorY < active.prompt || buf.cursorY >= active.row) return stop();
        active.waves = active.waves.filter(w => now - w.time < w.life);
        if (!active.waves.length) return stop();
        refreshComposer(active);
        frame = win.requestAnimationFrame(tick);
    }
    const data = term.onData(key => {
        if (!key || media.matches || doc.hidden || term.hasSelection?.()) return;
        const send = key === '\r';
        const erase = /^(?:\x7f|\x08|\x17|\x15|\x0b|\x1b\[3~)$/.test(key);
        if (!send && !erase && /[\x00-\x1f\x7f]/.test(key)) return;
        const buf = term.buffer.active;
        if (buf.baseY !== buf.viewportY) return;
        const { cursorX: x, cursorY: y } = buf;
        const cell = buf.getNullCell();
        function at(col, row) {
            return col >= 0 && col < term.cols && row >= 0 && row < term.rows &&
                buf.getLine(buf.viewportY + row)?.getCell(col, cell) && cell.isBgRGB() && !cell.isInverse();
        }
        if (!at(x, y)) return;
        const color = cell.getBgColor();
        if (color !== 0x1e1e1e && color !== 0x323232) return;
        const same = (col, row) => at(col, row) && cell.getBgColor() === color;
        let left = x, prompt = y, row = y, right = x + 1;
        while (same(left - 1, y)) left--;
        while (same(left, prompt) && !isPromptMark(cell.getChars())) prompt--;
        if (!same(left, prompt) || !activePrompt(cell)) return;
        while (same(left, row + 1)) row++;
        if (row <= y || !same(x, row)) return;
        while (same(right, row)) right++;
        if (!active || active.left !== left || active.right !== right || active.row !== row || active.prompt !== prompt) {
            stop();
            active = { left, right, row, prompt, waves: [], lastEdit: -Infinity, pace: 0 };
        }
        active.prompt = prompt;
        const time = win.performance.now();
        const waves = active.waves;
        // Measure every edit, including repeats coalesced into a single wave.
        // Smooth the cadence so a single fast pair doesn't jump to full height.
        const interval = time - active.lastEdit;
        active.lastEdit = send ? -Infinity : time;
        const rate = Math.max(0, Math.min(1, (360 - interval) / 330));
        active.pace = send || interval >= 450 ? 0 : active.pace * 0.55 + rate * 0.45;
        const gain = send ? 1 : 0.45 + 0.55 * active.pace;
        const recent = waves.at(-1);
        if (!send && recent && !recent.send && time - recent.time < 115) {
            recent.gain = gain;
            return;
        }
        if (send) for (const w of waves) w.power *= 0.3;
        // Keep the shape random but control its height independently of overlap.
        const power = send ? 2.8 : 2.6;
        waves.push({ x, time, send, gain, life: (send ? 680 : 590) * (0.9 + Math.random() * 0.2),
            reach: send ? 0.55 : 0.32, power: power * (0.96 + Math.random() * 0.22),
            wavelength: 45 + Math.random() * 23, skew: (Math.random() - 0.5) * 0.38,
            phase: Math.random() * 2 * Math.PI, speed: 0.84 + Math.random() * 0.32,
            overtone: 0.1 + Math.random() * 0.14 });
        if (frame === undefined) frame = win.requestAnimationFrame(tick);
    });
    const size = term.onResize(stop);
    const buffer = term.buffer.onBufferChange(stop);
    const blur = term.onSelectionChange?.(() => { if (term.hasSelection()) stop(); });
    media.addEventListener('change', stop);
    doc.addEventListener('visibilitychange', stop);
    win.addEventListener('blur', stop);
    return {
        promptGlow(x, y) {
            if (!active || x !== active.left || y !== active.prompt) return 0;
            const now = win.performance.now();
            // Use the brightest pulse so rapid edits never stack on the same stroke.
            return active.waves.reduce((peak, w) => Math.max(peak, sampleWave(w, now).glow), 0);
        },
        draw(ctx, tint, x, y, count, left, length, lineY, width, height, scale) {
            if (!active || active.left !== x || active.right !== x + count) return false;
            if (y !== active.row) return false;
            const now = win.performance.now();
            const waves = active.waves.map(w => {
                const { t, strength, glow } = sampleWave(w, now);
                const wavelength = Math.min(w.wavelength * scale, length / 4);
                const reach = 1.2 * Math.min(length * w.reach, scale * (w.send ? 340 : 185));
                return { origin: (w.x + 0.5) * width - left, gain: w.gain,
                    radius: reach * w.speed * t * (1.35 - 0.35 * t),
                    frequency: 2 * Math.PI / wavelength, skew: w.skew,
                    phase: w.phase + 5 * t, overtone: w.overtone,
                    spread: wavelength * (1.14 + 0.26 * t),
                    strength, glow };
            });
            const centerY = lineY + 0.5;
            const limit = 0.68 * Math.min(6.8 * scale, height * 0.32,
                centerY - y * height - 1, (y + 1) * height - centerY - 1);
            ctx.save();
            ctx.beginPath();
            ctx.rect(left, y * height, length, height);
            ctx.clip();
            ctx.beginPath();
            ctx.moveTo(left, centerY);
            for (let i = 0; i < length; i += 2) {
                let offset = 0, weight = 0;
                for (const w of waves) {
                    // Soften the meeting point of the two outgoing wave trains.
                    const dx = i - w.origin;
                    const distance = Math.sqrt(dx * dx + (4 * scale) ** 2) + dx * w.skew - w.radius;
                    const u = distance / w.spread;
                    if (Math.abs(u) >= 3) continue;
                    const amplitude = w.strength * Math.exp(-u * u);
                    // Vary spacing slowly and add a shorter, faster secondary ripple.
                    const phase = distance * w.frequency;
                    const crest = Math.sin(phase + 0.62 * Math.sin(phase * 0.47 + w.phase));
                    const ripple = w.overtone * Math.sin(phase * 1.83 - w.phase);
                    offset += amplitude * w.gain * (crest + ripple);
                    weight += amplitude * (1 + w.overtone);
                }
                // Limit overlapping keystrokes without flattening individual crests.
                const edge = Math.min(1, i / (length * 0.07), (length - i) / (length * 0.07));
                ctx.lineTo(left + i, centerY - limit * edge * offset / Math.max(2.65, weight));
            }
            ctx.lineTo(left + length, centerY);
            ctx.lineWidth = 1;
            ctx.strokeStyle = tint;
            ctx.stroke();
            for (const w of waves) {
                for (const side of [-1, 1]) {
                    const center = w.origin + side * w.radius / (1 + side * w.skew);
                    const fade = Math.min(1, center / (length * 0.12), (length - center) / (length * 0.12));
                    if (fade <= 0) continue;
                    const span = 1.7 * w.spread;
                    const glow = ctx.createLinearGradient(left + center - span, 0, left + center + span, 0);
                    glow.addColorStop(0, glowInk(0));
                    glow.addColorStop(0.5, glowPeak);
                    glow.addColorStop(1, glowInk(0));
                    ctx.globalAlpha = fade * w.glow;
                    ctx.strokeStyle = glow;
                    ctx.stroke();
                }
            }
            ctx.restore();
            return true;
        },
        dispose() {
            stop();
            data.dispose();
            size.dispose();
            buffer.dispose();
            blur?.dispose();
            media.removeEventListener('change', stop);
            doc.removeEventListener('visibilitychange', stop);
            win.removeEventListener('blur', stop);
        },
    };
}

// xterm clears the dirty rows before painting background runs. Leave the
// original surface exposed and let its foreground pass draw all text.
function withCodexInput(term, layer, dimensions, draw, ripples, frames, frameAt) {
    const buffer = term.buffer?.active;
    const fill = layer._fillCells;
    if (!fill || !buffer?.getNullCell || term.hasSelection?.()) return draw();

    const cell = buffer.getNullCell();
    const { width, height } = dimensions.device.cell;
    const ctx = layer._ctx;
    let midpoint;
    function matches(x, y, color) {
        if (y < 0 || y >= term.rows) return false;
        const line = buffer.getLine(buffer.viewportY + y);
        return line?.getCell(x, cell) && !cell.isInverse() && cell.isBgRGB() &&
            cell.getBgColor() === color;
    }
    function prompt(x, y, color) {
        if (!matches(x, y, color) || !isPromptMark(cell.getChars())) return false;
        if (color === inactiveComposer) {
            // Require the padded composer shape, not just a grey background.
            return matches(x, y - 1, color) && !cell.getChars().trim() &&
                matches(x, y + 1, color);
        }
        return activePrompt(cell);
    }
    // When the chevron scrolls out, the history block touches the fixed
    // tab strip. Only inspect this pane's columns, even on a one-row redraw.
    const clipped = new Map();
    function underTabs(x, y, count) {
        if (y < 0) return false;
        const header = buffer.getLine(buffer.viewportY + y)?.translateToString?.(true, x, x + count);
        if (!header || !/[×✕✖]|\+\s*[›»>]\s*$/u.test(header)) return false;
        for (let col = x; col < x + count; col++) {
            if (matches(col, y, selection) || matches(col, y, inactiveThreadTab) || matches(col, y, activeTab)) return true;
        }
        return false;
    }
    // A lower-left float can hide both the prompt and the first column
    // of its own title. Follow the unobscured side of the underlying pane
    // and verify the composer fragment ends against the float.
    function exposedComposer(x, right, start, composer) {
        for (let row = start; row < term.rows; row++) {
            const edge = frameAt(right - 1, row);
            if (edge?.edges[0] || edge?.edges[1]) break;
            if (!matches(right - 1, row, composer) || !frameAt(right, row)?.edges[2]) continue;
            let left = right - 1;
            while (left > x && matches(left - 1, row, composer)) left--;
            if (left > x && frameAt(left - 1, row)?.floating) return true;
        }
        return false;
    }
    // The scrollback hint is centered, so a shell covering the prompt can
    // leave it visible. Only read the strip beyond the shell's right side.
    function hintBesideFloat(x, right, start) {
        for (let row = start; row < term.rows; row++) {
            const edge = frameAt?.(right - 1, row);
            if (edge?.edges[0] || edge?.edges[1]) break;
            const line = buffer.getLine(buffer.viewportY + row);
            const text = line?.translateToString?.(true, x, right);
            if (!text || !returnHint.test(text)) continue;
            // OSC frame positions are cell offsets, not string indices.
            // The box glyphs also work before the annotations arrive.
            for (let col = right - 1; col > x; col--) {
                const side = frameAt?.(col, row);
                if (side?.edges[2] || (line.getCell(col, cell) && cell.getChars() === '│')) {
                    if ((!side || side.floating) && returnHint.test(line.translateToString(true, col + 1, right)))
                        return true;
                    break;
                }
            }
        }
        return false;
    }
    function clippedHistory(x, top, count, color, composer) {
        if (underTabs(x, top, count)) return true;
        // A float can cover the composer while the chevron has scrolled
        // above the tiled title. The title and float may both be outside
        // the dirty rows, so read their OSC attributes from the buffer.
        const title = top >= 0 && frameAt?.(x, top);
        const tiled = title?.edges?.[1] && !title.floating &&
            frameAt(x - 1, top + 1)?.edges[2] && frameAt(x + count, top + 1)?.edges[2];
        // In a zoomed pane the block can start directly below the pane title.
        // Table rows may have dim margins. Look for normal ink in the same
        // block's padding, even when only a table row is being repainted.
        let row = top + 1, defaultInk = false;
        for (; matches(x, row, color); row++) {
            // A reply has its own header instead of ›. During approval there
            // is no composer below it to identify the surrounding padding.
            if (/^[↪↳→]$/u.test(cell.getChars())) {
                const header = buffer.getLine(buffer.viewportY + row)?.translateToString?.(true, x, x + count);
                if (header && /^[↪↳→]\s*Re:/u.test(header)) return true;
            }
            if (!cell.getChars().trim() && cell.isFgRGB() && cell.getFgColor() === foreground) defaultInk = true;
        }
        if (frameAt && exposedComposer(x, x + count, row, composer)) return true;
        for (; row < term.rows; row++) {
            const edge = frameAt?.(x, row);
            if (edge?.floating && tiled && defaultInk) return true;
            if (edge?.floating) return hintBesideFloat(x, x + count, row);
            if (edge?.edges[0] || edge?.edges[1]) break;
            // A later user message survives even when the composer is
            // covered. Its subdued chevron uses the history palette, and
            // the clipped block's left margin may be dim on every row.
            if (matches(x, row, color) && isHistoryMark(cell.getChars()) &&
                matches(x + count - 1, row, color)) return true;
            if (prompt(x, row, composer) && defaultInk) return true;
            if (/[┌╭]/u.test(cell.getChars())) return hintBesideFloat(x, x + count, row);
            if (/[─└╰]/u.test(cell.getChars())) break;
            // The prompt can be subdued while a pane menu is open. Confirm
            // the padded composer in the same columns as the history.
            if (isPromptMark(cell.getChars()) && matches(x, row, composer) &&
                matches(x, row - 1, composer) && matches(x, row + 1, composer) &&
                matches(x + count - 1, row, composer)) {
                for (let col = x + 1; col < x + count - 1; col++) {
                    if (matches(col, row, menuBase)) return true;
                }
            }
            const text = buffer.getLine(buffer.viewportY + row)?.translateToString?.(true, x, x + count);
            if (text && returnHint.test(text)) return true;
        }
        return false;
    }
    function inputRow(x, y, count, { color, composer }) {
        // A quoted or queued message can use a subdued chevron instead of
        // the bold composer prompt. Recheck its first row on partial repaints.
        const isMark = color === composer ? isPromptMark : isHistoryMark;
        let top = matches(x, y + 1, color) && isMark(cell.getChars()) ? y + 1 : y;
        for (; matches(x, top, color); top--) {
            if (!isMark(cell.getChars())) continue;
            if (color !== composer || prompt(x, top, color)) return true;
        }
        if (color === composer) {
            // Attachments add several rows above the prompt. Follow the blank
            // left margin even when only one thumbnail row is being repainted.
            for (let row = y; matches(x, row, color); row++) {
                if (cell.getChars().trim()) return prompt(x, row, color);
            }
            return false;
        }
        const key = [x, top, count, color].join(':');
        if (!clipped.has(key)) clipped.set(key, clippedHistory(x, top, count, color, composer));
        return clipped.get(key);
    }

    // Status previews use the default background and carry no pane frame
    // metadata. Follow their right edge to the corner above the status bar,
    // even when only one row is dirty and the prompt is completely hidden.
    function besidePreview(x, y) {
        const bottom = term.rows - 2;
        if (x < 2 || y > bottom) return false;
        function border(col, row, glyphs) {
            return buffer.getLine(buffer.viewportY + row)?.getCell(col, cell) &&
                glyphs.includes(cell.getChars()) && !cell.isInverse() && cell.isFgRGB() &&
                (cell.getFgColor() === 0xb1e969 || cell.getFgColor() === 0x85e6bd);
        }
        if (!border(x - 1, y, ['│', '╮', '╯'])) return false;
        return border(x - 1, bottom, ['╯']) && border(x - 2, bottom, ['─']);
    }

    // tmux can encode selected text as reverse video or swapped RGB.
    // Leave the highlight native and recover the prompt for the suffix.
    function selectedText(x, y, { color }) {
        if (!buffer.getLine(buffer.viewportY + y)?.getCell(x, cell) ||
            !cell.isBgRGB() || !cell.isFgRGB()) return false;
        return cell.isInverse()
            ? cell.getBgColor() === color && cell.getFgColor() === foreground
            : cell.getBgColor() === foreground && cell.getFgColor() === color;
    }

    // tmux clears the exposed half of a wide glyph cut by a menu. Allow
    // one blank cell at either edge, without painting it or crossing frames.
    function historyAcrossMenu(col, y, step, color) {
        const inside = () => col >= 0 && col < term.cols;
        function seek(bg) {
            if (!inside()) return false;
            if (matches(col, y, bg)) return true;
            if (frameAt?.(col, y) || cell.isInverse() || cell.getChars().trim() ||
                (cell.isBgDefault ? !cell.isBgDefault() : cell.isBgRGB())) return false;
            col += step;
            return inside() && matches(col, y, bg);
        }
        if (!seek(menuBase)) return null;
        do { col += step; } while (inside() && matches(col, y, menuBase));
        if (!seek(color)) return null;
        do { col += step; } while (inside() && matches(col, y, color));
        return col;
    }

    // The drop outline can hide the prompt itself. Only the preview's
    // right stroke (or its two right corners) can start an exposed suffix.
    function besideDrop(x, y, count) {
        const row = frames?.get(y);
        const at = col => row?.get(col) ?? frameAt?.(col, y);
        if (x < 1 || at(x)) return false;
        const rightStroke = col => at(col)?.edges.some(edge =>
            edge?.fill && (edge.mask === 13 || edge.mask === 1));
        if (!rightStroke(x - 1)) {
            // A wide glyph bisected by the preview leaves one cleared cell.
            const line = buffer.getLine(buffer.viewportY + y);
            if (x < 2 || !rightStroke(x - 2) || at(x - 1) ||
                !line?.getCell(x - 1, cell) || !cell.isBgDefault?.() || cell.getChars().trim()) return false;
        }
        const end = x + count;
        if (end === term.cols || at(end)?.edges[2]) return true;
        // Short runs such as the scrollback hint end before the pane edge.
        // Require a Codex flag on the first divider to their right.
        for (let col = end; col < term.cols; col++) {
            const border = at(col);
            if (border) return !!border.codexLeft;
        }
        return false;
    }

    // A menu or selection splits a background run. Look through only its
    // contiguous cells to recover the original prompt column. The fill and
    // rule still use the visible fragment's coordinates.
    function composerColumn(x, y, count, surface) {
        const menu = x > 0 && matches(x - 1, y, menuBase);
        const row = frames?.get(y);
        // A menu opened in a neighbouring pane can cover both the left
        // divider and the prompt. The opposite divider still identifies
        // the Codex pane, including on a one-row repaint.
        const end = x + count;
        if (surface.color === surface.composer &&
            (row?.get(end) ?? frameAt?.(end, y))?.codexLeft) {
            if (menu) return end - 1;
            // A wide glyph cut by tmux leaves one blank beside the menu.
            if (x >= 2 && matches(x - 2, y, menuBase) && !row?.has(x - 1) &&
                !frameAt?.(x - 1, y) && buffer.getLine(buffer.viewportY + y)?.getCell(x - 1, cell) &&
                cell.isBgDefault?.() && !cell.getChars().trim()) return end - 1;
            // The menu may stop at the prompt row. Follow the unobscured
            // right margin to keep the rule on the full-width padding row.
            for (const adjacent of [y - 1, y + 1]) {
                if (matches(x, adjacent, menuBase) && matches(end - 1, adjacent, surface.color))
                    return end - 1;
            }
        }
        // Both halves need the same pane bounds, even when only the left
        // half is dirty. Never extend the actual paint across the menu.
        if (surface.color !== surface.composer) {
            const right = historyAcrossMenu(end, y, 1, surface.color);
            if (right !== null && inputRow(x, y, right - x, surface)) return x;
            const before = historyAcrossMenu(x - 1, y, -1, surface.color);
            if (before !== null && inputRow(before + 1, y, end - before - 1, surface)) return before + 1;
        }
        if (menu || (x > 0 && selectedText(x - 1, y, surface))) {
            let left = x - 1;
            while (left > 0 && (menu ? matches(left - 1, y, menuBase) :
                selectedText(left - 1, y, surface))) left--;
            const end = left;
            while (left > 0 && matches(left - 1, y, surface.color)) left--;
            if (left < end && inputRow(left, y, end - left, surface)) return left;
        }
        // A floating pane can replace the chevron and every column to its
        // left. Recognize only the exposed suffix up to the tiled right edge.
        // Use this row's frame metadata so partial paints work during a drag.
        if (besideDrop(x, y, count) || besidePreview(x, y)) return x;
        if (row?.get(x - 1)?.floating && !row.has(x) &&
            (x + count === term.cols || row.get(x + count)?.edges[2])) return x;
        return count >= 2 && inputRow(x, y, count, surface) ? x : null;
    }

    // Popups replace the composer. Look for Ada's selected chevron or
    // keyboard hints inside a continuous panel, never across a pane divider.
    const panels = [];
    const highlights = new Map();
    const drawChars = layer._drawChars;
    function panelCell(x, y) {
        return y >= 0 && y < term.rows && x >= 0 && x < term.cols &&
            buffer.getLine(buffer.viewportY + y)?.getCell(x, cell) &&
            !cell.isInverse() && cell.isBgRGB() && menuColors.has(cell.getBgColor());
    }
    function menuPanel(x, y, count) {
        const cached = panels.find(p => x >= p.left && x + count <= p.right && y >= p.top && y < p.end);
        if (cached) return cached;
        if (!panelCell(x, y)) return null;
        let left = x, right = x + count, top = y, end = y + 1;
        while (panelCell(left - 1, y)) left--;
        while (panelCell(right, y)) right++;
        while (panelCell(left, top - 1)) top--;
        while (panelCell(left, end)) end++;
        let codex = false, approval = false;
        for (let row = top; row < end; row++) {
            const line = buffer.getLine(buffer.viewportY + row);
            const text = line?.translateToString(true, left, right) ?? '';
            const label = text.replace(/^\s*(?:›\s*)?(?:\d+[.)]\s*)?/u, '');
            // A floating pane may cover both the question and the blue row.
            // This option identifies Codex and the approval on its own.
            if (codexRefusal.test(label)) {
                codex = true;
                approval = true;
                break;
            }
            if (approvalQuestion.test(label) || approvalOption.test(label)) approval = true;
            if (codex && approval) break;
            if (codex) continue;
            const arrow = /^ *›/u.exec(text);
            if (arrow && panelCell(left + arrow[0].length - 1, row) &&
                cell.getBgColor() === selection && cell.isFgRGB() && cell.getFgColor() === 0x00002e) {
                codex = true;
            }
            if (menuHint.test(text) || menuKeys.test(text)) codex = true;
        }
        const panel = { left, right, top, end, codex, approval };
        panels.push(panel);
        return panel;
    }

    layer._fillCells = function (x, y, count, rows) {
        const style = ctx.fillStyle;
        if (style === menuStyle && rows === 1 && matches(x, y, menuBase)) {
            const line = buffer.getLine(buffer.viewportY + y);
            // Respect xterm's native background run. Expanding across adjacent
            // cells with the same tmux color can cross the menu's left/right edge.
            const left = Math.max(0, x);
            const right = Math.min(term.cols, x + count);
            const inset = Math.min(1, Math.floor((right - left) / 4));
            const highlightLeft = left + inset;
            const highlightRight = right - inset;
            if (highlightRight <= highlightLeft) return;
            let selected = false;
            for (let col = 0; col < term.cols; col++) {
                if (!line?.getCell(col, cell)) break;
                if (!cell.isInverse() && cell.isBgRGB() && cell.getBgColor() === menuBase &&
                    cell.isFgRGB() && cell.getFgColor() === menuSelection && cell.isBold()) {
                    selected = true;
                    break;
                }
            }
            ctx.save();
            if (selected) {
                ctx.fillStyle = menuSelectionStyle;
                ctx.fillRect(highlightLeft * width, y * height,
                    (highlightRight - highlightLeft) * width, height);
                if (!highlights.has(y)) highlights.set(y, []);
                highlights.get(y).push({ start: highlightLeft, end: highlightRight,
                    bg: menuComposite(layer), menu: true });
            } else {
                ctx.clearRect(highlightLeft * width, y * height,
                    (highlightRight - highlightLeft) * width, height);
            }
            ctx.restore();
            return;
        }
        const surface = surfaces.get(style);
        const bg = surface?.color ?? menuStyles.get(style);
        if (bg === undefined || rows !== 1 || !matches(x, y, bg)) return fill.apply(this, arguments);
        const anchor = surface && composerColumn(x, y, count, surface);
        // A centered return hint can protrude from behind the menu into the
        // top padding. Its remaining "· esc" must not create a second rule.
        if (anchor === null && surface.color === surface.composer && x > 0 &&
            matches(x - 1, y, menuBase) && matches(x, y + 1, bg) &&
            /^\s*(?:·\s*)?esc\s*$/i.test(buffer.getLine(buffer.viewportY + y)?.translateToString?.(true, x, x + count)) &&
            composerColumn(x, y + 1, count, surface) !== null) return;
        if (anchor == null) {
            const panel = menuPanel(x, y, count);
            if (!panel?.codex) return fill.apply(this, arguments);
            if (panel.approval) {
                ctx.save();
                ctx.fillStyle = panelStyle;
                ctx.fillRect(x * width, y * height, count * width, height);
                ctx.restore();
            }
            if (bg === selection) {
                if (!highlights.has(y)) highlights.set(y, []);
                panel.blended ??= selectionBackground(layer, panel.approval);
                highlights.get(y).push({ start: x, end: x + count, bg: panel.blended });
                ctx.save();
                ctx.fillStyle = selectionStyle;
                ctx.fillRect(x * width, y * height, count * width, height);
                ctx.restore();
            } else if (bg === activeTab) {
                ctx.save();
                ctx.fillStyle = 'rgba(145, 199, 255, 0.72)';
                ctx.fillRect(x * width, (y + 1) * height - 1, count * width, 1);
                ctx.restore();
            }
            return;
        }
        const { color, composer } = surface;
        if (color !== composer) {
            ctx.save();
            ctx.fillStyle = historyStyle;
            ctx.fillRect(x * width, y * height, count * width, height);
            ctx.restore();
            return;
        }

        const top = !matches(anchor, y - 1, color);
        const bottom = !matches(anchor, y + 1, color);
        if (count < 2 || top || !bottom || !matches(anchor, y, color) || cell.getChars().trim()) return;
        const inset = Math.round(width / 2);
        midpoint ??= inputCenter(layer, height);
        // Keep the underline inside the bottom padding row.
        const offset = Math.round(height * 0.1);
        const center = Math.max(offset, Math.min(height - 1 - offset, Math.round(midpoint - 0.5)));
        const lineY = y * height + center - offset;
        const left = x * width + inset;
        const length = count * width - 2 * inset;
        const tint = ctx.createLinearGradient(left, 0, left + length, 0);
        tint.addColorStop(0, composerInk(0));
        tint.addColorStop(0.12, ruleInk);
        tint.addColorStop(0.88, ruleInk);
        tint.addColorStop(1, composerInk(0));
        if (ripples?.draw(ctx, tint, x, y, count, left, length, lineY, width, height,
            height / dimensions.css.cell.height)) return;
        ctx.save();
        ctx.fillStyle = tint;
        ctx.fillRect(left, lineY, length, 1);
        ctx.restore();
    };
    layer._drawChars = function (glyph, x, y) {
        if (isPromptMark(glyph.getChars()) && glyph.isBgRGB() && !glyph.isInverse()) {
            const bg = glyph.getBgColor();
            if ((bg === 0x1e1e1e || bg === 0x323232 || bg === inactiveComposer) &&
                (x === 0 || !matches(x - 1, y, bg)) && matches(x, y - 1, bg) &&
                matches(x, y + 1, bg) && prompt(x, y, bg) &&
                drawPrompt(layer, glyph, x, y, width, height, ripples)) return;
        }
        const highlight = highlights.get(y)?.find(run => x >= run.start && x < run.end);
        if (!highlight || !glyph.isBgRGB() ||
                glyph.getBgColor() !== (highlight.menu ? menuBase : selection) || glyph.isInverse()) {
            return drawChars.apply(this, arguments);
        }
        const { fg, bg } = glyph;
        // Keep translucent menu and selection fills while giving xterm the
        // composite background it needs for contrast correction.
        if (!highlight.menu)
            glyph.fg = (fg & 0xff000000) | rgbMode | (glyph.isBold() ? 0xffffff : 0xe6f2ff);
        glyph.bg = (bg & 0xff000000 & ~dimFlag) | rgbMode | highlight.bg;
        try {
            return drawChars.apply(this, arguments);
        } finally {
            glyph.fg = fg;
            glyph.bg = bg;
        }
    };
    try { return draw(); } finally {
        layer._fillCells = fill;
        layer._drawChars = drawChars;
    }
}

module.exports = { withCodexInput, attachCodexRipples };

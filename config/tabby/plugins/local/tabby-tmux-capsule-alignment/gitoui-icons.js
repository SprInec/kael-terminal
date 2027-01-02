'use strict';

// Rust emits one-cell Nerd Font fallbacks. In Tabby, use the neighbouring
// padding to draw the same symbols at a consistent weight across font scales.
const gitouiHeader = /\bgitoui\s*(?:[│┃]|$)/;
const icons = new Set(['', '󰅣', '', '', '', '', '', '▸']);

// Align inline icons to the xterm atlas baseline.
// Line padding makes the center of a grid cell differ from the visible ink.
function textCenter(layer, height, bold) {
    const ctx = layer._ctx;
    if (!layer._getFont || !ctx.measureText) return height / 2;
    ctx.save();
    ctx.font = layer._getFont(bold, false);
    ctx.textBaseline = 'ideographic';
    const metrics = ctx.measureText('H0');
    ctx.restore();
    const center = layer._deviceCharTop + layer._deviceCharHeight +
        (metrics.actualBoundingBoxDescent - metrics.actualBoundingBoxAscent) / 2;
    return Number.isFinite(center) ? center : height / 2;
}

function drawIcon(ctx, icon, x, y, cw, ch, colour, scale, selected, center) {
    const size = Math.min(cw * 1.72, ch * 0.79);
    const stroke = Math.min(size * 0.17, Math.max(1.4 * scale, size * 0.113));
    ctx.save();
    ctx.translate((x + 0.5) * cw, y * ch + center);
    ctx.scale(size / 16, size / 16);
    ctx.fillStyle = ctx.strokeStyle = colour;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = stroke * 16 / size;
    const dot = (dx, dy, radius) => {
        ctx.beginPath();
        ctx.arc(dx, dy, radius, 0, Math.PI * 2);
        ctx.fill();
    };
    ctx.beginPath();
    switch (icon) {
        case '󰅣':
            ctx.scale(0.94, 0.94);
            ctx.moveTo(-4, 5);
            ctx.bezierCurveTo(-9, 5, -9, -2, -5, -2);
            ctx.bezierCurveTo(-4, -8, 4, -8, 5, -2);
            ctx.bezierCurveTo(9, -1, 9, 5, 4, 5);
            ctx.closePath(); ctx.stroke();
            break;
        case '':
            ctx.lineJoin = 'miter';
            ctx.moveTo(-4.5, -6); ctx.lineTo(4.5, -6);
            ctx.lineTo(4.5, 6); ctx.lineTo(0, 3.75); ctx.lineTo(-4.5, 6);
            ctx.closePath(); ctx.stroke();
            break;
        case '':
        case '':
        case '':
            if (icon === '') ctx.rotate(Math.PI / 2);
            if (icon === '') ctx.rotate(Math.PI);
            ctx.moveTo(0, 5); ctx.lineTo(0, -5);
            ctx.moveTo(-4, -1); ctx.lineTo(0, -5); ctx.lineTo(4, -1); ctx.stroke();
            break;
        case '':
            ctx.moveTo(-4, 0); ctx.lineTo(-1, 3); ctx.lineTo(4, -3); ctx.stroke();
            break;
        case '▸':
            ctx.moveTo(-3, -3.5); ctx.lineTo(3, 0); ctx.lineTo(-3, 3.5);
            ctx.closePath(); ctx.fill();
            break;
        case '':
            if (selected) ctx.lineWidth *= 1.16;
            ctx.moveTo(-2, -4.5); ctx.lineTo(2.5, 0); ctx.lineTo(-2, 4.5); ctx.stroke();
            break;
        default:
            ctx.arc(0, 0, icon === '' ? 6 : 4, 0, Math.PI * 2);
            ctx.stroke();
            if (icon === '') dot(0, 0, 2.25);
    }
    ctx.restore();
}

// The Powerline fallback is a full semicircle. In Canvas use the same
// small radius at both ends, leaving the arrow and text cells intact.
function drawSelectionEnds(layer, line, col, row, width, height, scale, rgb, cols) {
    const ctx = layer._ctx;
    const radius = Math.min(Math.round(3 * scale), width / 2, height / 2);
    const top = row * height;
    ctx.save();
    ctx.fillStyle = layer._alpha && rgb === comparison ? comparisonTint : '#' + rgb.toString(16).padStart(6, '0');
    ctx.beginPath();
    ctx.roundRect(col * width, top, width, height, [radius, 0, 0, radius]);
    ctx.fill();

    // A type badge can split the fill. Stop at a pane edge or the inspector,
    // never round a badge, an overlaid popup or a neighbouring selection.
    let end = col + 1;
    while (end < cols) {
        const cell = line.getCell(end);
        if (!cell || !cell.isBgRGB() || /[│┃╭╰┌└]/u.test(cell.getChars()) && cell.getBgColor() !== rgb) break;
        end++;
    }
    const last = line.getCell(end - 1);
    const background = layer._themeService?.colors?.background?.css;
    // When the menu interrupts a selected row the fill continues above
    // or below its border. Rounding here would leave a dark notch.
    const edge = end < cols && line.getCell(end);
    const interrupted = edge?.isBgRGB?.() && edge.getBgColor() === 0x18212a;
    if (!interrupted && end > col + 2 && last?.getBgColor() === rgb && !last.getChars().trim() &&
        (layer._alpha || background)) {
        const right = (end - 1) * width;
        ctx.beginPath();
        ctx.rect(right, top, width, height);
        ctx.roundRect(right, top, width, height, [0, radius, radius, 0]);
        ctx.clip('evenodd');
        if (layer._alpha) ctx.clearRect(right, top, width, height);
        else {
            ctx.fillStyle = background;
            ctx.fillRect(right, top, width, height);
        }
    }
    ctx.restore();
}

const commitTypes = new Set(['FEAT', 'FIX', 'PERF', 'REFACTOR', 'DOCS', 'TEST', 'CHORE', 'UI', 'MERGE']);
const cssRgb = rgb => '#' + rgb.toString(16).padStart(6, '0');

// Match the complete Gitoui label before taking over any cells. A popup can
// cut a badge in half, and the selection arrow uses the same left cap.
function commitBadge(line, col, cap) {
    const fill = cap.getFgColor();
    let text = '', ink;
    for (let i = 1; i <= 9; i++) {
        const cell = line.getCell(col + i);
        const char = cell?.getChars();
        // The menu can cover the cap or part of the label. Only paint
        // visible letters, keeping their usual one-cell margin on the left.
        if (text && /^[│┃├┌└╭╰]$/u.test(char)) {
            for (const name of commitTypes) {
                if (name.startsWith(text)) return { text, ink, fill, clipped: true };
            }
            return;
        }
        if (!cell?.isFgRGB?.() || cell.isInverse() || cell.isInvisible()) return;
        if (char === '') {
            if (cell.getFgColor() === fill && commitTypes.has(text)) return { text, ink, fill, clipped: false };
            return;
        }
        if (!cell.isBold() || !cell.isBgRGB() || cell.getBgColor() !== fill || !/^[A-Z]$/.test(char)) return;
        ink ??= cell.getFgColor();
        if (cell.getFgColor() !== ink) return;
        text += char;
    }
}

// Reference and commit-type badges share the same device-pixel geometry.
function badgeBox(row, cw, ch) {
    const inset = Math.max(1, Math.round(ch * 0.08));
    const h = ch - 2 * inset;
    return { top: row * ch + inset, h, radius: Math.min(h * 0.18, cw * 0.42) };
}

// Git ref names cannot contain spaces. The sidebar uses two spaces after
// its icon. Leave search highlights native and stop at a tmux menu edge.
function referenceBadge(line, col, icon, cell, cols) {
    if (!line || col < 1 || (line.getCell(col - 1)?.getChars() || ' ') !== ' ' ||
        (line.getCell(col + 1)?.getChars() || ' ') !== ' ') return;
    const accent = cell.getFgColor();
    let name = '';
    for (let i = col + 2; i < cols; i++) {
        const part = line.getCell(i);
        if (!part) return;
        if (part.getWidth?.() === 0) continue;
        const char = part.getChars();
        if (name && /^[│┃├┌└╭╰]$/u.test(char) && part.getFgColor() !== accent) {
            return { name, accent, icon, end: i, clipped: true, hover: cell.isUnderline?.() };
        }
        if (char === ' ' || !char) {
            if (!name || i + 1 >= cols || (line.getCell(i + 1)?.getChars() || ' ') !== ' ') return;
            return { name, accent, icon, end: i + 1, hover: cell.isUnderline?.() };
        }
        if (!part.isBold() || !part.isFgRGB() || part.getFgColor() !== accent ||
            part.isInverse() || part.isInvisible() || part.isBgRGB() !== cell.isBgRGB() ||
            (part.isBgRGB() && part.getBgColor() !== cell.getBgColor())) return;
        name += char;
    }
}

// Menu rows reserve the same three cells as References. Coordinates are in
// the shared 16-unit icon box, with the origin at the centre of the row.
const menuIcons = new Set('↶⇄↩↑↓✓');
function drawMenuPath(ctx, icon) {
    const line = (x, y, ...points) => {
        ctx.moveTo(x, y);
        for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    };
    const node = (x, y) => {
        ctx.moveTo(x + 1.9, y);
        ctx.arc(x, y, 1.9, 0, 2 * Math.PI);
    };
    switch (icon) {
        case '':
            line(-2.5, -2.5, 6, -2.5, 6, 6, -2.5, 6);
            ctx.closePath();
            line(-6, 2, -6, -6, 2, -6);
            break;
        case '↶':
            ctx.arc(0, 0, 5.8, Math.PI * 0.86, -Math.PI * 0.9, true);
            line(-6.5, -6, -5.6, -1.8, -1.5, -2.7);
            break;
        case '⇄':
            line(-6, -3, 6, -3, 3, -6);
            line(6, 3, -6, 3, -3, 6);
            break;
        case '':
            ctx.moveTo(3.6, 0);
            ctx.arc(0, 0, 3.6, 0, 2 * Math.PI);
            line(-7, 0, -3.6, 0); line(3.6, 0, 7, 0);
            break;
        case '↩':
            line(-2.5, -6, -6, -2.5, -2.5, 1);
            line(-6, -2.5, 2, -2.5);
            ctx.bezierCurveTo(7.5, -2.5, 7.5, 5.5, 2, 5.5);
            ctx.lineTo(-2.5, 5.5);
            break;
        case '':
            node(-4, -5); node(-4, 5); node(4.5, 3.5);
            line(-4, -3.1, -4, 3.1);
            ctx.moveTo(-4, -3.1);
            ctx.bezierCurveTo(-4, 0.5, 4.5, -2, 4.5, 1.6);
            break;
        case '↑':
        case '↓': {
            const d = icon === '↑' ? 1 : -1;
            line(0, -6 * d, 0, 2 * d);
            line(-3.5, -2.5 * d, 0, -6 * d, 3.5, -2.5 * d);
            line(-6, 2 * d, -6, 5.5 * d, 6, 5.5 * d, 6, 2 * d);
            break;
        }
        case '':
            line(-6, -4, 6, -4);
            line(-2, -4, -2, -6.5, 2, -6.5, 2, -4);
            line(-4.5, -4, -3.8, 6, 3.8, 6, 4.5, -4);
            line(-1.4, -1, -1.4, 3); line(1.4, -1, 1.4, 3);
            break;
        case '':
            line(-6.5, 5, -6.5, -5, -1.5, -5, 0.5, -3, 6.5, -3, 6.5, 5);
            ctx.closePath();
            break;
        case '✓':
            line(-6, 0, -2, 4, 6, -5);
            break;
    }
    ctx.stroke();
}

function drawReferenceIcon(ctx, icon, x, y, size, ink = '#111820') {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 16, size / 16);
    ctx.lineWidth = 1.55;
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = ink;
    ctx.beginPath();
    if (menuIcons.has(icon)) {
        drawMenuPath(ctx, icon);
    } else if (icon === '') {
        // GitHub outline with open space between the tail and the body.
        ctx.lineWidth = 1.45;
        ctx.moveTo(2.6, 7);
        ctx.lineTo(2.6, 4.9);
        ctx.quadraticCurveTo(2.6, 3.6, 1.8, 3);
        ctx.bezierCurveTo(5.8, 2.6, 7.6, -0.6, 5.3, -3.7);
        ctx.quadraticCurveTo(5.8, -5.2, 5.3, -6.8);
        ctx.quadraticCurveTo(3.7, -6.7, 2.3, -5.6);
        ctx.quadraticCurveTo(0, -6.2, -2.3, -5.6);
        ctx.quadraticCurveTo(-3.7, -6.7, -5.3, -6.8);
        ctx.quadraticCurveTo(-5.8, -5.2, -5.3, -3.7);
        ctx.bezierCurveTo(-7.6, -0.6, -5.8, 2.6, -1.8, 3);
        ctx.quadraticCurveTo(-2.6, 3.6, -2.6, 4.9);
        ctx.lineTo(-2.6, 7);
        ctx.moveTo(-2.6, 5.4);
        ctx.bezierCurveTo(-6, 6.3, -5.3, 3.4, -7.3, 3.3);
        ctx.stroke();
    } else if (icon === '') {
        // GitLab fox, with the two inner folds meeting at the chin.
        ctx.lineWidth = 1.35;
        ctx.moveTo(-7.4, 1.1); ctx.lineTo(-5, -6.7);
        ctx.lineTo(-3, -1.5); ctx.lineTo(3, -1.5);
        ctx.lineTo(5, -6.7); ctx.lineTo(7.4, 1.1);
        ctx.lineTo(0, 7); ctx.closePath();
        ctx.moveTo(-3, -1.5); ctx.lineTo(0, 7); ctx.lineTo(3, -1.5);
        ctx.stroke();
    } else if (icon === '') {
        // Rounded shoulder and a solid eye remain distinct at small sizes.
        ctx.moveTo(-4.8, -6.3);
        ctx.lineTo(-0.5, -6.3);
        ctx.quadraticCurveTo(0.2, -6.3, 0.8, -5.7);
        ctx.lineTo(6.1, -0.4);
        ctx.quadraticCurveTo(7.2, 0.7, 6.1, 1.8);
        ctx.lineTo(1.8, 6.1);
        ctx.quadraticCurveTo(0.7, 7.2, -0.4, 6.1);
        ctx.lineTo(-5.7, 0.8);
        ctx.quadraticCurveTo(-6.3, 0.2, -6.3, -0.5);
        ctx.lineTo(-6.3, -4.8);
        ctx.quadraticCurveTo(-6.3, -6.3, -4.8, -6.3);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(-2.8, -2.8, 1.35, 0, Math.PI * 2);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
    } else {
        ctx.moveTo(-3.8, -3.5); ctx.lineTo(-3.8, 3.5);
        ctx.moveTo(-3.8, 3.4);
        ctx.bezierCurveTo(-3.8, -1.3, 3.8, 1.8, 3.8, -2.7);
        for (const [dx, dy] of [[-3.8, -5.3], [-3.8, 5.3], [3.8, -4.5]]) {
            ctx.moveTo(dx + 1.8, dy);
            ctx.arc(dx, dy, 1.8, 0, 2 * Math.PI);
        }
        ctx.stroke();
    }
    ctx.restore();
}

function referenceIconWidth(cw, h) {
    return Math.round(Math.min(2.5 * cw, h));
}

function drawReferencePanel(ctx, icon, accent, x, top, split, h) {
    ctx.fillStyle = accent;
    ctx.fillRect(x, top, split, h);
    drawReferenceIcon(ctx, icon, x + split / 2, top + h / 2, Math.min(split, h) * 0.72);
}

// References, Checkout and context menus have a border and two spaces before
// the name. Draw only inside the three cells reserved for the icon.
function isReferenceRow(line, col) {
    const at = i => i < 0 ? '' : line?.getCell(i)?.getChars();
    return (at(col - 2) === '│' || at(col - 3) === '│') &&
        !(at(col + 2) || '').trim() && Boolean(at(col + 3)?.trim());
}

function drawReferenceRowIcon(ctx, icon, accent, col, row, cw, ch) {
    const { top, h } = badgeBox(row, cw, ch);
    const size = referenceIconWidth(cw, h) * 0.72;
    drawReferenceIcon(ctx, icon, (col + 0.5) * cw, top + h / 2, size, accent);
}

function drawReferenceBadge(layer, ref, col, row, cw, ch, scale) {
    const ctx = layer._ctx;
    if (!layer._getFont || !ctx.measureText || !ctx.roundRect) return false;
    const { top, h, radius } = badgeBox(row, cw, ch);
    const x = (col - 1) * cw, visible = (ref.end - col + 1) * cw;
    const w = visible + (ref.clipped ? cw : 0);
    const head = ref.icon === '', accent = cssRgb(ref.accent);
    // Gitoui halves the RGB channels on inactive lanes, including the icon.
    const muted = Math.max(ref.accent >> 16, (ref.accent >> 8) & 255, ref.accent & 255) <= 128;
    const border = Math.max(1, Math.round(scale));
    const split = referenceIconWidth(cw, h);
    ctx.save();
    try {
        ctx.font = layer._getFont(head, false);
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'center';
        const { actualBoundingBoxAscent: above, actualBoundingBoxDescent: below } = ctx.measureText(ref.name);
        if (!(above + below > 0 && above + below <= h)) return false;
        // Keep Latin names on one baseline even with descenders or underscores.
        // Allow taller fallback glyphs to shift just enough to clear the border.
        const caps = ctx.measureText('H0');
        const baseline = (h + caps.actualBoundingBoxAscent - caps.actualBoundingBoxDescent) / 2;
        const pad = Math.min(border + 1, (h - above - below) / 2);
        const offset = Math.max(above + pad, Math.min(baseline, h - below - pad));
        if (ref.clipped) {
            ctx.beginPath();
            ctx.rect(x, top, visible, h);
            ctx.clip();
        }
        ctx.beginPath();
        ctx.roundRect(x, top, w, h, radius);
        ctx.clip();
        // Leave the row background intact behind the name, even on hover.
        ctx.save();
        ctx.globalAlpha = ref.hover ? 0.44 : head ? 0.30 : 0.36;
        ctx.strokeStyle = head || ref.hover ? accent : muted ? '#393f45' : '#505963';
        ctx.lineWidth = border * 2;
        ctx.stroke();
        ctx.restore();
        // Paint the icon panel last so the grey outline only frames the name.
        drawReferencePanel(ctx, ref.icon, accent, x, top, split, h);
        ctx.fillStyle = head || ref.hover ? accent : muted ? '#929aa3' : '#e2e8ef';
        const nameWidth = w - split;
        ctx.fillText(ref.name, x + split + nameWidth / 2, top + offset, nameWidth - cw * 1.5);
        return true;
    } finally { ctx.restore(); }
}

function drawCommitBadge(layer, cap, badge, col, row, cw, ch) {
    const ctx = layer._ctx;
    if (!layer._getFont || !ctx.measureText || !ctx.roundRect) return false;
    const bg = cap.isBgRGB() ? cap.getBgColor() : undefined;
    const base = bg === undefined ? layer._themeService?.colors?.background?.css : cssRgb(bg);
    if (!layer._alpha && !base) return false;
    ctx.save();
    try {
        ctx.font = layer._getFont(true, false);
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'center';
        const { actualBoundingBoxAscent: above, actualBoundingBoxDescent: below } = ctx.measureText(badge.text);
        const { top, h, radius } = badgeBox(row, cw, ch);
        if (!(above + below > 0 && above + below <= h)) return false;
        const x = col * cw, y = row * ch, w = (badge.text.length + 2) * cw;
        // Clip the original shape instead of resizing and recentring it.
        if (badge.clipped) {
            ctx.beginPath();
            ctx.rect(x, y, w - cw, ch);
            ctx.clip();
        }
        // Replace the full-height ANSI background underneath the letters.
        // The cap cells already have the correct row colour.
        const body = [x + cw, y, badge.text.length * cw, ch];
        if (layer._alpha) ctx.clearRect(...body);
        if (!layer._alpha || bg !== undefined) {
            ctx.fillStyle = layer._alpha && bg === comparison ? comparisonTint : base;
            ctx.fillRect(...body);
        }
        ctx.fillStyle = cssRgb(badge.fill);
        ctx.beginPath();
        ctx.roundRect(x, top, w, h, radius);
        ctx.fill();
        ctx.fillStyle = cssRgb(badge.ink);
        // Centre the visible capitals, independent of font descent or line padding.
        ctx.fillText(badge.text, x + w / 2, y + (ch + above - below) / 2, w - cw);
        return true;
    } finally { ctx.restore(); }
}

// Keep the seven rows inside their terminal hit boxes. Move the outer
// weekdays towards Thursday, leaving both vertical rules continuous.
function weekdayShift(day, height) {
    return Math.sign(3 - day) * Math.round(Math.abs(3 - day) * height * 0.075);
}

function weekdayRow(buffer, col, row, height) {
    const y = buffer.viewportY + row;
    const line = buffer.getLine(y);
    if (!line || col + 2 >= line.length) return;
    const day = '一二三四五六日'.indexOf(line.getCell(col + 2)?.getChars() || ' ');
    if (day < 0 || row <= day) return;
    const heading = buffer.getLine(y - day - 1);
    if (!heading?.translateToString(true).includes('按星期提交')) return;
    let divider = col + 4;
    while (divider < line.length && line.getCell(divider).getChars() !== '│') divider++;
    if (divider + 13 > line.length ||
        heading.translateToString(true, divider + 3, divider + 13) !== '按星期提交') return;
    let end = divider + 1;
    while (end < line.length && line.getCell(end).getChars() !== '│') end++;
    return { row, start: col, divider, end, dy: weekdayShift(day, height) };
}

// A partial repaint can start at a tile. In the heatmap-only layout
// Gitoui omits 周 and labels just Monday, Wednesday, Friday and Sunday.
function heatmapRow(buffer, col, row, height) {
    const y = buffer.viewportY + row;
    const line = buffer.getLine(y);
    for (let x = col - 1; x >= 0; x--) {
        const c = line?.getCell(x)?.getChars();
        if (c === '周') return weekdayRow(buffer, x, row, height);
        if (c !== '│') continue;
        const start = x + 2;
        if (col !== start && (col < start + 4 || (col - start) % 2)) return;
        for (let day = 0; day < 7 && day + 2 <= row; day++) {
            const monday = y - day;
            if (buffer.getLine(monday)?.getCell(start)?.getChars() !== '一') continue;
            const tab = buffer.getLine(monday - 2)?.translateToString(true, start, start + 12);
            if (!tab?.match(/H (近 30 天|全部历史)/)) continue;
            let end = col + 1;
            while (end < line.length && line.getCell(end).getChars() !== '│') end++;
            return { row, start, divider: end, end, dy: weekdayShift(day, height) };
        }
        return;
    }
}

// Box-drawing characters can ignore bold in the xterm atlas. Paint the
// filled run once, preserving the native thin track and Gitoui's hover RGB.
function drawWeekdayBar(buffer, ctx, cell, col, row, cw, ch) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (col < 3 || line?.getCell(col - 3)?.getChars() !== '│') return 0;
    for (let dy = 1; dy <= Math.min(7, row); dy++) {
        const above = buffer.getLine(buffer.viewportY + row - dy);
        if (above?.translateToString(true, col, col + 10) !== '按星期提交') continue;
        const color = cell.getFgColor();
        let end = col + 1;
        while (end < line.length) {
            const next = line.getCell(end);
            if (next.getChars() !== '━' || !next.isBold() || !next.isFgRGB() ||
                next.getFgColor() !== color || next.isInverse() || next.isInvisible()) break;
            end++;
        }
        const thickness = Math.max(2, Math.round(ch * 0.36));
        ctx.save();
        ctx.fillStyle = cssRgb(color);
        ctx.fillRect(col * cw, row * ch + Math.round((ch - thickness) / 2), (end - col) * cw, thickness);
        ctx.restore();
        return end;
    }
    return 0;
}

// ANSI has no alpha channel. Keep the theme's preblended fallback for
// opaque renderers and let the Canvas background show through in Tabby.
const comparison = 0x2d7870;
const comparisonTint = 'rgba(66, 217, 200, 0.5)';

// Find the untitled Gitoui menu even if xterm repaints just one side.
// Native tmux menus share these colors but have a title in the top rule.
function contextFrame(term, buffer, col, row) {
    const line = y => buffer.getLine(buffer.viewportY + y);
    const at = (x, y) => line(y)?.getCell(x);
    const menu = c => c?.isBgRGB?.() && c.getBgColor() === 0x18212a;
    let left = col, top = row;
    while (left > 0 && menu(at(left - 1, row))) left--;
    while (top > 0 && /^[│├└]$/.test(at(left, top)?.getChars())) top--;
    if (at(left, top)?.getChars() !== '┌') return null;
    let right = left + 1;
    while (right < term.cols && /^[─▲]$/.test(at(right, top)?.getChars())) right++;
    if (right >= term.cols || at(right, top)?.getChars() !== '┐') return null;
    let bottom = top + 1;
    while (bottom < term.rows && /^[│├]$/.test(at(left, bottom)?.getChars())) bottom++;
    if (bottom >= term.rows || at(left, bottom)?.getChars() !== '└' ||
        at(right, bottom)?.getChars() !== '┘') return null;
    for (let y = top - 1; y >= 0; y--) {
        if (gitouiHeader.test(line(y)?.translateToString(true))) return { left, right, top, bottom };
    }
    return null;
}

// Center horizontal rules in their rows like tmux. Stop each side at the
// corner so a partial repaint cannot extend past the top or bottom rule.
function drawContextEdge(ctx, frame, col, row, glyph, w, h, scale) {
    const x = col * w, y = row * h, stroke = Math.max(1, Math.round(scale));
    const mid = Math.floor((h - stroke) / 2);
    ctx.save();
    ctx.fillStyle = '#48533e';
    if (col === frame.left || col === frame.right) {
        const start = row === frame.top ? mid : 0;
        const end = row === frame.bottom ? mid + stroke : h;
        ctx.fillRect(col === frame.left ? x : x + w - stroke, y + start, stroke, end - start);
    }
    if (glyph !== '│') ctx.fillRect(x, y + mid, w, stroke);
    ctx.restore();
}

function withGitouiIcons(term, layer, dimensions, draw) {
    const buffer = term.buffer?.active;
    if (buffer?.type !== 'alternate' || term.hasSelection?.()) return draw();
    const native = layer._drawChars;
    const { width, height } = dimensions.device.cell;
    const scale = height / dimensions.css.cell.height;
    let gitoui;
    const textCenters = [];
    const fill = layer._fillCells;
    if (layer._alpha && fill) {
        layer._fillCells = function (x, y, count, rows) {
            const ctx = layer._ctx;
            if (rows !== 1 || ctx.fillStyle !== '#2d7870') return fill.apply(this, arguments);
            const line = buffer.getLine(buffer.viewportY + y);
            const cell = line?.getCell(x);
            if (!cell?.isBgRGB() || cell.getBgColor() !== comparison || cell.isInverse())
                return fill.apply(this, arguments);
            if (gitoui === undefined) {
                gitoui = false;
                for (let i = 0; i < term.rows; i++) {
                    const text = buffer.getLine(buffer.viewportY + i)?.translateToString(true);
                    if (text && gitouiHeader.test(text)) { gitoui = true; break; }
                }
            }
            if (!gitoui && !line.translateToString(true).includes('Comparison:'))
                return fill.apply(this, arguments);
            ctx.save();
            try {
                ctx.fillStyle = comparisonTint;
                return fill.apply(this, arguments);
            } finally { ctx.restore(); }
        };
    }
    let frame;
    let paintedRow = -1, paintedStart, paintedEnd;
    function drawCell(cell, col, row) {
        const icon = cell.getChars();
        if (/^[┌┐└┘├┤│─▲▼]$/.test(icon) && cell.isBgRGB?.() && cell.getBgColor() === 0x18212a &&
            cell.isFgRGB() && !cell.isInverse() && !cell.isInvisible()) {
            const marker = icon === '▲' || icon === '▼';
            if (cell.getFgColor() !== (marker ? 0xb1e969 : 0x48533e)) return native.apply(this, arguments);
            if (frame === undefined) frame = contextFrame(term, buffer, col, row);
            if (frame && col >= frame.left && col <= frame.right && row >= frame.top && row <= frame.bottom) {
                if (marker) return native.apply(this, arguments);
                return drawContextEdge(layer._ctx, frame, col, row, icon, width, height, scale);
            }
        }
        if (icon === '━' && cell.isBold() && cell.isFgRGB() && !cell.isInverse() && !cell.isInvisible()) {
            const end = drawWeekdayBar(buffer, layer._ctx, cell, col, row, width, height);
            if (!end) return native.apply(this, arguments);
            paintedRow = row;
            paintedStart = col;
            paintedEnd = end;
            return;
        }
        // The commit list uses a bold up arrow. Counts use regular weight.
        const statusArrow = icon === '' || icon === '' || (icon === '' && !cell.isBold());
        const branch = icon === '⎇' || icon === '';
        const provider = icon === '' || icon === '';
        const menu = menuIcons.has(icon);
        const cap = icon === '';
        if ((!cap && !statusArrow && ((!branch && !provider && !menu && !icons.has(icon)) || !cell.isBold())) || !cell.isFgRGB() ||
            cell.isInverse() || cell.isInvisible()) {
            return native.apply(this, arguments);
        }
        const line = buffer.getLine(buffer.viewportY + row);
        const before = col > 0 ? line?.getCell(col - 1)?.getChars() || ' ' : ' ';
        const next = line?.getCell(col + 1);
        const reference = branch || icon === '';
        const sidebar = (reference || provider || menu) && isReferenceRow(line, col);
        if ((provider || menu) && !sidebar) return native.apply(this, arguments);
        if (menu && line.getCell(col - 2)?.getChars() !== '│') return native.apply(this, arguments);
        const ref = reference && !sidebar && referenceBadge(line, col, icon, cell, term.cols);
        if (branch && !sidebar && (!ref || (icon === '' && gitouiHeader.test(line.translateToString(true)))))
            return native.apply(this, arguments);
        let badge;
        if (cap) {
            if (next?.getChars() === '') {
                if (!next.isBold() || !next.isBgRGB() || next.getBgColor() !== cell.getFgColor())
                    return native.apply(this, arguments);
            } else {
                badge = line && commitBadge(line, col, cell);
                if (!badge) return native.apply(this, arguments);
            }
        } else if ((next?.getChars() || ' ') !== ' ' || (before !== ' ' && before !== '')) {
            return native.apply(this, arguments);
        }
        // The header itself can be the first row painted.
        if (statusArrow) {
            const text = line?.translateToString(true) || '';
            if (text.includes(' ') && gitouiHeader.test(text)) gitoui = true;
            else if (!text.includes('HEAD  ')) return native.apply(this, arguments);
            const bold = cell.isBold();
            const center = textCenters[Number(bold)] ??= textCenter(layer, height, bold);
            return drawIcon(layer._ctx, icon, col, row, width, height,
                cssRgb(cell.getFgColor()), scale, false, center);
        }
        // Probe only on a matching icon, once per redraw. A tmux pane can
        // start below row zero, so do not assume the header is the first row.
        if (gitoui === undefined) {
            gitoui = false;
            for (let y = row - 1; y >= 0; y--) {
                const text = buffer.getLine(buffer.viewportY + y)?.translateToString(true);
                if (text && gitouiHeader.test(text)) { gitoui = true; break; }
            }
        }
        if (!gitoui) return native.apply(this, arguments);
        if (sidebar) {
            return drawReferenceRowIcon(layer._ctx, icon, cssRgb(cell.getFgColor()), col, row, width, height);
        }
        if (ref) {
            if (!drawReferenceBadge(layer, ref, col, row, width, height, scale))
                return native.apply(this, arguments);
            paintedRow = row;
            paintedStart = col;
            paintedEnd = ref.end;
            return;
        }
        if (badge) {
            if (!drawCommitBadge(layer, cell, badge, col, row, width, height))
                return native.apply(this, arguments);
            paintedRow = row;
            paintedStart = col;
            paintedEnd = col + badge.text.length + (badge.clipped ? 1 : 2);
            return;
        }
        if (cap) {
            return drawSelectionEnds(layer, line, col, row, width, height, scale, cell.getFgColor(), term.cols);
        }
        const rgb = '#' + cell.getFgColor().toString(16).padStart(6, '0');
        let center = height / 2;
        if (icon === '▸') {
            // The graph separates the marker from the bold date and SHA.
            center = textCenters[1] ??= textCenter(layer, height, true);
        } else if (icon === '') {
            // Inline tags have one space after the icon, sidebar tags have two.
            const label = line?.getCell(col + 2);
            const text = label?.getChars() === ' ' ? line.getCell(col + 3) : label;
            const bold = Boolean(text?.isBold?.());
            center = textCenters[Number(bold)] ??= textCenter(layer, height, bold);
        }
        drawIcon(layer._ctx, icon, col, row, width, height, rgb, scale, before === '', center);
    }
    let weekday;
    layer._drawChars = function (cell, col, row) {
        if (row === paintedRow && col > paintedStart && col < paintedEnd) return;
        const char = cell.getChars();
        if (char === '周') weekday = weekdayRow(buffer, col, row, height);
        const tile = char === '\u{f0764}';
        const compactLabel = /^[一三五日]$/.test(char) && col >= 2 &&
            buffer.getLine(buffer.viewportY + row)?.getCell(col - 2)?.getChars() === '│';
        if ((tile || compactLabel) && (weekday?.row !== row || col < weekday.start || col >= weekday.end))
            weekday = heatmapRow(buffer, col, row, height);
        if (!weekday || weekday.row !== row || col < weekday.start ||
            col === weekday.divider || col >= weekday.end) return drawCell.apply(this, arguments);
        const ctx = layer._ctx;
        ctx.save();
        try {
            if (tile && col < weekday.divider && cell.isFgRGB() && !cell.isInverse() && !cell.isInvisible()) {
                // Use the same centre as the bar, independent of font baseline and atlas clipping.
                ctx.fillStyle = cssRgb(cell.getFgColor());
                ctx.fillRect(col * width, row * height + Math.round((height - width) / 2) + weekday.dy, width, width);
                return;
            }
            ctx.translate(0, weekday.dy);
            return drawCell.apply(this, arguments);
        } finally { ctx.restore(); }
    };
    try { return draw(); } finally {
        layer._drawChars = native;
        if (fill) layer._fillCells = fill;
    }
}

module.exports = { withGitouiIcons, drawReferenceIcon };

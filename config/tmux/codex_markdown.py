"""Markdown for the read-only Codex transcript. Emit terminal cells, never ANSI."""
import re
import unicodedata
from itertools import zip_longest

from status import trim, width


INLINE = re.compile(
    r'\\([\\`*_~\[\]#|])'
    r'|(?P<ticks>`{1,3})(.+?)(?P=ticks)'
    r'|!?\[([^\[\]]+)\]\(([^)]+)\)'
    r'|(?P<strong>\*\*|__|~~)(?=\S)(.{1,3000}?)(?<!\s)(?P=strong)'
    r'|(?<!\w)(?P<em>[*_])(?=\S)(.{1,3000}?)(?<!\s)(?P=em)(?!\w)')
LIST = re.compile(r'^( *)([-+*]|\d{1,9}[.)]) +(?:\[([ xX])\] +)?')
FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')


def inline(text, ui, base):
    start = 0
    for match in INLINE.finditer(text):
        if match.start() > start:
            yield text[start:match.start()], base
        escape, ticks, code, label, link, strong, value, emphasis, italic = match.groups()
        if escape:
            yield escape, base
        elif ticks:
            yield code, ui.CAP
        elif label:
            yield label, ui.MINT
            if label != link:
                yield ' (' + link + ')', ui.SECONDARY
        elif strong:
            yield value, ui.DIM if strong == '~~' else ui.STAT_BUSY
        else:
            yield italic, ui.AMBER
        start = match.end()
    if start < len(text):
        yield text[start:], base


def wrapped(spans, room, prefix=(), continuation=()):
    """Wrap before painting so scroll offsets count actual terminal rows."""
    line = list(prefix)
    used = sum(width(text) for text, _ in line)
    for text, tone in spans:
        start = 0
        for i, char in enumerate(text):
            size = width(char)
            if used + size > room:
                if start < i:
                    line.append((text[start:i], tone))
                yield line
                line = list(continuation)
                used = sum(width(part) for part, _ in line)
                start = i
            used += size
        if start < len(text):
            line.append((text[start:], tone))
    yield line


def cells(line):
    return [part.strip() for part in re.split(r'(?<!\\)\|', line.strip().strip('|'))]


def table(rows, room, ui):
    count = len(rows[0])
    size = (room - 3 * (count - 1)) // count
    if size < 5:
        for row in rows[1:]:
            for name, value in zip(rows[0], row):
                yield from wrapped(inline(name + ' · ' + value, ui, ui.TEXT), room)
            yield []
        return
    for i, row in enumerate(rows):
        tone = ui.TEXT if i else ui.STAT_BUSY
        columns = [wrapped(inline(value, ui, tone), size) for value in row]
        for parts in zip_longest(*columns, fillvalue=()):
            line = []
            for j, part in enumerate(parts):
                line.extend(part)
                if j + 1 < count:
                    pad = size - sum(width(text) for text, _ in part)
                    line.append((' ' * pad + ' │ ', ui.RULE))
            yield line
        if not i:
            yield [('─┼─'.join(['─' * size] * count), ui.RULE)]


def blocks(text, room, ui):
    # Keep literal hashes in code. Unlike tmux status formats these cells are
    # drawn directly to curses, so only terminal controls need stripping.
    lines = [''.join(c for c in line.expandtabs(4) if not unicodedata.category(c).startswith('C'))
             for line in text.splitlines()]
    fence = ''
    i = 0
    while i < len(lines):
        line = lines[i]
        i += 1
        if fence:
            if line.strip().startswith(fence) and not line.strip().strip(fence[0]):
                fence = ''
                yield [('╰' + '─' * (room - 1), ui.RULE)]
            else:
                bar = [('│ ', ui.RULE)]
                yield from wrapped([(line, ui.TEXT)], room, bar, bar)
            continue
        if match := FENCE.match(line):
            fence, lang = match.groups()
            title = trim('╭─ ' + (lang.strip() or '代码') + ' ', room)
            yield [(title, ui.MINT), ('─' * (room - width(title)), ui.RULE)]
            continue
        if '|' in line and i < len(lines) and '|' in lines[i]:
            head, divider = cells(line), cells(lines[i])
            if (len(head) == len(divider) > 1 and
                    all(re.fullmatch(r':?-{3,}:?', col) for col in divider)):
                rows = [head]
                i += 1
                while i < len(lines) and '|' in lines[i]:
                    row = cells(lines[i])
                    if len(row) != len(head):
                        break
                    rows.append(row)
                    i += 1
                yield from table(rows, room, ui)
                continue
        prefix = []
        tone = ui.TEXT
        if re.fullmatch(r' {0,3}([-*_])(?: *\1){2,} *', line):
            yield [('─' * room, ui.RULE)]
            continue
        if match := re.match(r'^ {0,3}(#{1,6}) +(.+)', line):
            level, line = match.groups()
            tone = ui.STAT_BUSY if len(level) <= 2 else ui.STAT_ON
            prefix = [('▌ ' if len(level) <= 2 else '◆ ', tone)]
        elif match := re.match(r'^ {0,3}> ?(.*)', line):
            line = match[1]
            bar = [('│ ', ui.JADE)]
            yield from wrapped(inline(line, ui, ui.SECONDARY), room, bar, bar)
            continue
        elif match := LIST.match(line):
            indent, marker, task = match.groups()
            color = ui.ACCENT
            if task:
                marker, color = ('✓', ui.JADE) if task != ' ' else ('□', ui.AMBER)
            elif marker in '-+*':
                marker = '•'
            prefix = [(trim(indent + marker, room - 3) + ' ', color)]
            line = line[match.end():]
        pad = [(' ' * width(prefix[0][0]), tone)] if prefix else []
        yield from wrapped(inline(line, ui, tone), room, prefix, pad)


def render(text, room, ui):
    for spans in blocks(text, max(4, room), ui):
        yield ''.join(value for value, _ in spans), spans

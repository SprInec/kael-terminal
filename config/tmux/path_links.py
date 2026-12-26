"""Resolve a Tabby click against the receiving tmux pane's current directory."""
import json
import os
from pathlib import Path
import re
import sys

pattern_file = Path(__file__).with_name('path-patterns.json')
if not pattern_file.is_file():  # Running from the source checkout.
    pattern_file = Path(__file__).parents[1] / 'tabby/plugins/local/tabby-tmux-capsule-alignment/path-patterns.json'
patterns = json.loads(pattern_file.read_text())
TOKENS = re.compile(patterns['tokens'])
PATH = re.compile(patterns['path'])
IMAGES = {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.avif',
          '.ico', '.heic', '.heif', '.tif', '.tiff', '.jxl'}


def token_at(text, index):
    if index is None:
        return None
    for match in TOKENS.finditer(text):
        group = match.lastindex
        if group is None:  # URL
            continue
        value = match[group]
        if group == 4:
            value = value.rstrip('.,;!?')
        if match.start(group) <= index < match.start(group) + len(value) and PATH.fullmatch(value):
            return value
    return None


def command(client, pane, cwd, token, modal=False):
    if not token or not Path(cwd).is_absolute():
        return None
    if not PATH.fullmatch(token):
        return None
    name, _, line = token.partition(':')
    path = Path(cwd) / (Path(name).expanduser() if name.startswith('~/') else name)
    try:
        if path.is_dir():
            return ['xdg-open', str(path)] if not line else None
        if not path.is_file() or name.endswith('/'):
            return None
    except OSError:
        return None
    if path.suffix.lower() in IMAGES:
        return ['xdg-open', str(path)]
    data = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
    binary = os.environ.get('KAEL_TMUX_BIN') or data / 'kael-terminal/bin/tmux'
    # Multiple popup arguments use execvp. Never interpolate file names into
    # shell commands, tmux formats or Neovim Ex commands.
    return [str(binary), 'display-popup', *(['-N'] if modal else []), '-E', '-c', client, '-t', pane,
            '-d', cwd.replace('#', '##'), '-w', '88%', '-h', '84%', '-b', 'rounded',
            '-S', 'fg=#b1e969', 'nvim', *(['+' + line] if line else []), '--', str(path)]


if __name__ == '__main__':
    # Older servers dispatched clicks from all applications. Ignore their
    # requests while they continue running during an upgrade.
    if len(sys.argv) != 7 or sys.argv[-1] not in ('codex-pane', 'codex-modal'):
        sys.exit(0)
    client, pane, cwd, offset, text, mode = sys.argv[1:]
    try:
        index = len(text.encode('utf-8')[:int(offset)].decode('utf-8'))
    except (UnicodeError, ValueError):
        sys.exit(0)
    args = command(client, pane, cwd, token_at(text, index), mode == 'codex-modal')
    if args:
        os.execvp(args[0], args)

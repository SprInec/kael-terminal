'use strict';

const { fileURLToPath } = require('node:url');

function localPaths(transfer, webUtils) {
    const paths = [];
    for (const file of transfer.files) {
        const path = webUtils?.getPathForFile?.(file) || file.path;
        if (path) paths.push(path);
    }
    // Some Linux file managers provide only a URI list for directories.
    if (!paths.length) {
        for (const uri of transfer.getData('text/uri-list').split(/\r?\n/)) {
            if (!/^file:\/\//i.test(uri)) continue;
            try {
                paths.push(fileURLToPath(uri));
            } catch {
                // Ignore malformed URLs and non-local hosts.
            }
        }
    }
    return paths.filter(path => path.startsWith('/') && !/[\x00-\x1f\x7f]/.test(path));
}

function quotePath(path) {
    return /^[a-zA-Z0-9_./-]+$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'";
}

function paneFocus(terminal, visibleFrames, event) {
    // Only Kael tmux emits the pane frames. Don't send mouse escapes to plain shells.
    if (terminal.modes.mouseTrackingMode === 'none' || !visibleFrames()?.size) return '';
    const core = terminal._core;
    const position = core._mouseService.getMouseReportCoords(event, core.screenElement);
    if (!position) return '';
    // Ctrl+Alt+left is bound to select-pane in independent-borders.conf.
    const mouse = `\x1b[<24;${position.col + 1};${position.row + 1}`;
    return mouse + 'M' + mouse + 'm';
}

function attachFileDrop(tab, visibleFrames, webUtils) {
    const { element, xterm } = tab.frontend;
    function dragOver(event) {
        const transfer = event.dataTransfer;
        if (!transfer || !Array.from(transfer.types).some(type => type === 'Files' || type === 'text/uri-list')) return;
        event.preventDefault();
        transfer.dropEffect = 'copy';
    }
    function drop(event) {
        if (!event.dataTransfer) return;
        const paths = localPaths(event.dataTransfer, webUtils);
        if (!paths.length && !event.dataTransfer.files.length) return;
        event.preventDefault();
        // Tabby's own bubbling drop handler would insert every file a second time.
        event.stopImmediatePropagation();
        if (!paths.length) return;
        const focus = paneFocus(xterm, visibleFrames, event);
        let text = paths.map(quotePath).join(' ') + ' ';
        if (xterm.modes.bracketedPasteMode && tab.config.store.terminal.bracketedPaste !== false) {
            text = '\x1b[200~' + text + '\x1b[201~';
        }
        xterm.focus();
        tab.sendInput(focus + text);
    }
    element.addEventListener('dragover', dragOver, { capture: true });
    element.addEventListener('drop', drop, { capture: true });
    return { dispose() {
        element.removeEventListener('dragover', dragOver, { capture: true });
        element.removeEventListener('drop', drop, { capture: true });
    } };
}

module.exports = { attachFileDrop };

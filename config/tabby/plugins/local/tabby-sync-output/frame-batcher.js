'use strict';

// Buffer DECSET 2026 frames before xterm parses them. This keeps transport
// packet boundaries from exposing intermediate cursor positions in xterm 5.
// Escape strings are tracked so embedded sequences in OSC/DCS remain data.
class SyncFrameBatcher {
    constructor(emit, options = {}) {
        this.emit = emit;
        this.setTimer = options.setTimeout || ((callback, delay) => setTimeout(callback, delay));
        this.clearTimer = options.clearTimeout || (timer => clearTimeout(timer));
        this.timeout = options.timeout || 1000;
        this.limit = options.limit || 1024 * 1024;
        this.state = 'ground';
        this.sequence = '';
        this.stringKind = '';
        this.active = false;
        this.frame = '';
        this.plain = '';
        this.timer = null;
    }

    append(text) {
        if (this.active) {
            this.frame += text;
            if (this.frame.length > this.limit) this.finish();
        } else {
            this.plain += text;
        }
    }

    flushPlain() {
        if (!this.plain) return;
        const text = this.plain;
        this.plain = '';
        this.emit(text);
    }

    start() {
        if (this.active) return; // DECSET is idempotent.
        this.flushPlain();
        this.active = true;
        this.timer = this.setTimer(() => this.finish(), this.timeout);
    }

    finish() {
        if (!this.active) return;
        if (this.timer !== null) this.clearTimer(this.timer);
        this.timer = null;
        this.active = false;
        const text = this.frame;
        this.frame = '';
        if (text) this.emit(text);
    }

    feed(text) {
        // Scan ordinary runs in native code. Only control boundaries need
        // the state machine, including a split OSC/DCS terminator.
        // Complete SGR sequences cannot change synchronization. Keep
        // fragmented or oversized CSI input on the bounded parser path.
        const ground = /\x1b(?!\[[0-9;:]{0,250}m)|[\x90\x98\x9b\x9d-\x9f]/g;
        const string = /[\x18\x1a\x1b\x9c]/g;
        const osc = /[\x07\x18\x1a\x1b\x9c]/g;
        for (let i = 0; i < text.length;) {
            if (this.state === 'ground' || this.state === 'string') {
                const pattern = this.state === 'ground' ? ground : this.stringKind === 'osc' ? osc : string;
                pattern.lastIndex = i;
                const end = pattern.test(text) ? pattern.lastIndex - 1 : text.length;
                if (end > i) {
                    if (this.active && this.frame.length + end - i > this.limit) {
                        let cut = i + this.limit - this.frame.length + 1;
                        if (cut < end && /[\ud800-\udbff]/.test(text[cut - 1]) &&
                            /[\udc00-\udfff]/.test(text[cut])) cut++;
                        this.append(text.slice(i, cut));
                        i = cut;
                    }
                    if (end > i) this.append(text.slice(i, end));
                    if (end === text.length) break;
                    i = end;
                }
            }
            const char = String.fromCodePoint(text.codePointAt(i));
            i += char.length;
            switch (this.state) {
            case 'ground':
                if (char === '\x1b') {
                    this.sequence = char;
                    this.state = 'escape';
                } else if (char === '\x9b') {
                    this.sequence = char;
                    this.state = 'csi';
                } else if ('\x90\x98\x9d\x9e\x9f'.includes(char)) {
                    this.append(char);
                    this.stringKind = char === '\x9d' ? 'osc' : 'other';
                    this.state = 'string';
                } else {
                    this.append(char);
                }
                break;
            case 'escape':
                if (char === '[') {
                    this.sequence += char;
                    this.state = 'csi';
                } else if (']P_^X'.includes(char)) {
                    this.append(this.sequence + char);
                    this.sequence = '';
                    this.stringKind = char === ']' ? 'osc' : 'other';
                    this.state = 'string';
                } else if (char === '\x1b') {
                    this.append(this.sequence);
                    this.sequence = char;
                } else {
                    this.append(this.sequence + char);
                    this.sequence = '';
                    this.state = 'ground';
                }
                break;
            case 'csi': {
                this.sequence += char;
                if (char >= '@' && char <= '~') {
                    const sequence = this.sequence;
                    this.sequence = '';
                    this.state = 'ground';
                    // This batcher owns mode 2026. A forced flush can occur in
                    // the middle of a Sixel DCS, so forward its payload verbatim.
                    if (/^(?:\x1b\[|\x9b)\?2026h$/.test(sequence)) this.start();
                    else if (/^(?:\x1b\[|\x9b)\?2026l$/.test(sequence)) this.finish();
                    else this.append(sequence);
                } else if (char === '\x18' || char === '\x1a' || this.sequence.length > 256) {
                    this.append(this.sequence);
                    this.sequence = '';
                    this.state = 'ground';
                } else if (char === '\x1b') {
                    this.append(this.sequence.slice(0, -1));
                    this.sequence = char;
                    this.state = 'escape';
                }
                break;
            }
            case 'string':
                this.append(char);
                if (char === '\x1b') this.state = 'string-escape';
                else if (char === '\x9c' || char === '\x18' || char === '\x1a' ||
                    (char === '\x07' && this.stringKind === 'osc')) this.state = 'ground';
                break;
            case 'string-escape':
                this.append(char);
                if (char === '\\' || char === '\x9c' || char === '\x18' || char === '\x1a') this.state = 'ground';
                else if (char !== '\x1b') this.state = 'string';
                break;
            }
        }
        this.flushPlain();
    }

    dispose() {
        if (this.timer !== null) this.clearTimer(this.timer);
        this.timer = null;
        this.active = false;
        this.frame = this.plain = this.sequence = '';
    }
}

module.exports = { SyncFrameBatcher };

'use strict';

const { Injectable, NgModule } = require('@angular/core');
const { ConfigProvider } = require('tabby-core');
const { TerminalDecorator } = require('tabby-terminal');
const { attachCapsuleAlignment } = require('./renderer');
const { attachEffects } = require('./effects');
const { attachFileDrop } = require('./file-drop');
const { attachPathLinks } = require('./path-links');

class CapsuleAlignmentDecorator extends TerminalDecorator {
    constructor() {
        super();
        this.adapters = new Map();
    }

    attach(tab) {
        if (this.adapters.has(tab)) return;
        const adapter = attachCapsuleAlignment(tab.frontend, tab.config?.store?.kaelEffects);
        if (adapter) {
            const effects = attachEffects(tab.frontend.xterm, tab.config?.store?.kaelEffects, adapter.visibleFrames);
            const fileDrop = attachFileDrop(tab, adapter.visibleFrames, require('electron').webUtils);
            const pathLinks = attachPathLinks(tab, adapter.visibleFrames);
            this.adapters.set(tab, { dispose() {
                fileDrop.dispose();
                pathLinks?.dispose();
                effects?.dispose();
                adapter.dispose();
            } });
        }
    }

    detach(tab) {
        this.adapters.get(tab)?.dispose();
        this.adapters.delete(tab);
        super.detach(tab);
    }
}

Injectable()(CapsuleAlignmentDecorator);

// Tabby's config proxy only exposes keys registered by a provider.
class EffectsConfig extends ConfigProvider {
    defaults = {
        kaelEffects: {
            enabled: true, idleSeconds: 120, liquidCursor: true, typingGlow: true,
            enterFeedback: true, deleteFall: true, paneLayout: true, partialRedraw: true, paneMotion: true,
            graphicalMenus: true, menuOpacity: 0.65,
            statusMotion: true, attachReveal: true, codexRipples: true,
        },
    };
}
Injectable()(EffectsConfig);

class CapsuleAlignmentModule {}
NgModule({
    providers: [
        { provide: ConfigProvider, useClass: EffectsConfig, multi: true },
        { provide: TerminalDecorator, useClass: CapsuleAlignmentDecorator, multi: true },
    ],
})(CapsuleAlignmentModule);

module.exports = { default: CapsuleAlignmentModule };

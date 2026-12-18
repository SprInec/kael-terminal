'use strict';

const { Injectable, NgModule } = require('@angular/core');
const { TerminalDecorator } = require('tabby-terminal');
const { attachCapsuleAlignment } = require('./renderer');
const { attachEffects } = require('./effects');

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
            this.adapters.set(tab, { dispose() {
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

class CapsuleAlignmentModule {}
NgModule({
    providers: [{ provide: TerminalDecorator, useClass: CapsuleAlignmentDecorator, multi: true }],
})(CapsuleAlignmentModule);

module.exports = { default: CapsuleAlignmentModule };

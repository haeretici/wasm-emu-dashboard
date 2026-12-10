/**
 * Global hotkey editor. Saves through GlobalHotkeys and asks when a key
 * is already a global action or a controller binding on any system.
 */

const HotkeyEditor = {
    listeningId: null,
    _keyHandler: null,
    _pending: null,
    _accepted: false,

    init() {
        document.getElementById('btnResetHotkeys').addEventListener('click', () => this.resetDefaults());
        document.getElementById('hotkeyConflictConfirm').addEventListener('click', () => this.confirmPending());
        document.getElementById('hotkeyConflictModal').addEventListener('hidden.bs.modal', () => {
            if (this._accepted) {
                this._accepted = false;
                return;
            }
            this.finishPending(false);
        });
        this.render();
    },

    setStatus(message, type) {
        const el = document.getElementById('hotkeyStatus');
        if (!el) return;
        el.className = `alert alert-${type || 'secondary'} py-2 small mb-3`;
        el.textContent = message;
    },

    render() {
        const container = document.getElementById('hotkeyGroups');
        const groups = [];
        GlobalHotkeys.actions.forEach((action) => {
            let group = groups.find((entry) => entry.name === action.group);
            if (!group) {
                group = { name: action.group, actions: [] };
                groups.push(group);
            }
            group.actions.push(action);
        });

        container.innerHTML = groups.map((group) => {
            const rows = group.actions.map((action) => this.renderRow(action)).join('');
            return `
                <div class="card bg-dark border-secondary shadow-sm mb-3">
                    <div class="card-header border-secondary py-2">
                        <span class="small text-muted fw-bold">${this.escape(group.name)}</span>
                    </div>
                    <div class="card-body p-0">
                        <table class="table table-sm table-dark mb-0 align-middle">
                            <tbody>${rows}</tbody>
                        </table>
                    </div>
                </div>`;
        }).join('');

        container.querySelectorAll('[data-hotkey-bind]').forEach((input) => {
            input.addEventListener('click', () => this.startListen(input.getAttribute('data-hotkey-bind')));
            input.addEventListener('keydown', (event) => {
                event.preventDefault();
            });
        });
        container.querySelectorAll('[data-hotkey-clear]').forEach((button) => {
            button.addEventListener('click', () => {
                this.stopListen();
                const id = button.getAttribute('data-hotkey-clear');
                GlobalHotkeys.set(id, null);
                this.notifyOpener();
                this.render();
                this.setStatus(`${GlobalHotkeys.label(id)} cleared.`, 'info');
            });
        });

        if (this.listeningId) {
            const active = container.querySelector(`[data-hotkey-bind="${this.listeningId}"]`);
            if (active) {
                active.classList.add('binding-listening');
                active.value = 'Press a key…';
            }
        }
    },

    renderRow(action) {
        const code = GlobalHotkeys.get(action.id);
        const shown = this.escape(GlobalHotkeys.formatCode(code));
        const hold = action.hold ? ' <span class="text-muted">(hold)</span>' : '';
        return `
            <tr>
                <td class="ps-3">${this.escape(action.label)}${hold}</td>
                <td style="width: 180px;">
                    <input type="text" class="form-control form-control-sm binding-input font-monospace" readonly
                           data-hotkey-bind="${this.escape(action.id)}"
                           value="${shown}"
                           placeholder="Unbound"
                           title="Click, then press a key. Esc cancels.">
                </td>
                <td class="pe-3 text-end" style="width: 80px;">
                    <button type="button" class="btn btn-sm btn-outline-danger py-0" data-hotkey-clear="${this.escape(action.id)}">Clear</button>
                </td>
            </tr>`;
    },

    startListen(actionId) {
        this.stopListen();
        this.listeningId = actionId;
        this.render();
        this.setStatus(`Press a key for ${GlobalHotkeys.label(actionId)}. Esc cancels.`, 'warning');
        this._keyHandler = (event) => this.onCaptureKey(event);
        window.addEventListener('keydown', this._keyHandler, true);
    },

    stopListen() {
        if (this._keyHandler) {
            window.removeEventListener('keydown', this._keyHandler, true);
            this._keyHandler = null;
        }
        this.listeningId = null;
    },

    async onCaptureKey(event) {
        if (!this.listeningId || event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.code === 'Escape' || event.ctrlKey || event.altKey || event.metaKey) {
            const id = this.listeningId;
            this.stopListen();
            this.render();
            this.setStatus(event.code === 'Escape' ? 'Cancelled.' : 'Use a key without Ctrl, Alt, or Meta.', 'secondary');
            return;
        }
        const actionId = this.listeningId;
        const code = event.code;
        this.stopListen();
        await this.assign(actionId, code);
    },

    async assign(actionId, code) {
        if (GlobalHotkeys.get(actionId) === code) {
            this.render();
            this.setStatus(`${GlobalHotkeys.label(actionId)} already uses ${GlobalHotkeys.formatCode(code)}.`, 'info');
            return;
        }

        let conflicts;
        try {
            conflicts = await GlobalHotkeys.describeConflicts(code, actionId);
        } catch (e) {
            console.error(e);
            conflicts = { globalHits: [], controllers: [], controllerError: true };
        }

        const blocked = conflicts.globalHits.length > 0
            || conflicts.controllers.length > 0
            || conflicts.controllerError;
        if (blocked) {
            const ok = await this.ask(this.conflictHtml(code, conflicts));
            if (!ok) {
                this.render();
                this.setStatus('Left the previous key in place.', 'secondary');
                return;
            }
        }

        const clearIds = conflicts.globalHits.map((hit) => hit.id);
        if (clearIds.length) GlobalHotkeys.replace(actionId, code, clearIds);
        else GlobalHotkeys.set(actionId, code);
        this.notifyOpener();
        this.render();
        this.setStatus(`${GlobalHotkeys.label(actionId)} set to ${GlobalHotkeys.formatCode(code)}.`, 'success');
    },

    async resetDefaults() {
        this.stopListen();
        const problems = [];
        for (let i = 0; i < GlobalHotkeys.actions.length; i++) {
            const action = GlobalHotkeys.actions[i];
            if (!action.defaultCode) continue;
            const conflicts = await GlobalHotkeys.controllerConflicts(action.defaultCode);
            if (conflicts.error || conflicts.hits.length > 0) {
                problems.push({ action, hits: conflicts.hits, error: conflicts.error });
            }
        }
        if (problems.length) {
            const ok = await this.ask(this.resetConflictHtml(problems));
            if (!ok) {
                this.setStatus('Defaults were not restored.', 'secondary');
                return;
            }
        }
        GlobalHotkeys.resetDefaults();
        this.notifyOpener();
        this.render();
        this.setStatus('Defaults restored.', 'success');
    },

    conflictHtml(code, conflicts) {
        const key = this.escape(GlobalHotkeys.formatCode(code));
        const known = conflicts.globalHits.length > 0 || conflicts.controllers.length > 0;
        const parts = [known
            ? `<p class="mb-2"><strong>${key}</strong> is already used.</p>`
            : `<p class="mb-2">Controller profiles could not all be read for <strong>${key}</strong>.</p>`];
        if (conflicts.globalHits.length) {
            const items = conflicts.globalHits.map((hit) =>
                `<li>${this.escape(hit.group)} — ${this.escape(hit.label)}</li>`
            ).join('');
            parts.push(`<div class="mb-2">Other global hotkeys<ul class="mb-0">${items}</ul></div>`);
        }
        parts.push(this.controllerListHtml(conflicts.controllers));
        const notes = [];
        if (conflicts.globalHits.length) notes.push('Using it here clears the other global hotkey.');
        if (conflicts.controllers.length) notes.push('Controller bindings stay, so the key still presses those buttons.');
        if (conflicts.controllerError && known) {
            notes.push('Some controller profiles could not be read.');
        }
        if (notes.length) parts.push(`<p class="mb-0 text-muted">${notes.join(' ')}</p>`);
        return parts.join('');
    },

    resetConflictHtml(problems) {
        const items = [];
        let error = false;
        problems.forEach((problem) => {
            if (problem.error) error = true;
            problem.hits.forEach((hit) => {
                items.push(
                    `<li>${this.escape(GlobalHotkeys.formatCode(problem.action.defaultCode))} — ` +
                    `${this.escape(problem.action.label)} is ${this.escape(this.controllerLine(hit))}</li>`
                );
            });
        });
        const list = items.slice(0, 12).join('');
        const extra = items.length > 12 ? `<li>and ${items.length - 12} more</li>` : '';
        const unread = error ? '<p class="mb-0 text-muted">Some controller profiles could not be read.</p>' : '';
        return `<p class="mb-2">Some default keys are also controller buttons.</p><ul>${list}${extra}</ul>${unread}`;
    },

    controllerListHtml(hits) {
        if (!hits.length) return '';
        const shown = hits.slice(0, 12).map((hit) => `<li>${this.escape(this.controllerLine(hit))}</li>`).join('');
        const extra = hits.length > 12 ? `<li>and ${hits.length - 12} more</li>` : '';
        return `<div class="mb-2">Controller bindings<ul class="mb-1">${shown}${extra}</ul></div>`;
    },

    controllerLine(hit) {
        const port = hit.port ? ` port ${hit.port}` : '';
        return `${hit.systemName} — ${hit.profileName}${port} — ${hit.buttonLabel}`;
    },

    ask(html) {
        const lead = document.getElementById('hotkeyConflictLead');
        const body = document.getElementById('hotkeyConflictBody');
        lead.textContent = '';
        body.innerHTML = html;
        const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('hotkeyConflictModal'));
        return new Promise((resolve) => {
            this._pending = resolve;
            modal.show();
        });
    },

    confirmPending() {
        const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('hotkeyConflictModal'));
        this._accepted = true;
        this.finishPending(true);
        modal.hide();
    },

    finishPending(ok) {
        if (!this._pending) return;
        const resolve = this._pending;
        this._pending = null;
        resolve(ok);
    },

    notifyOpener() {
        try {
            if (window.opener && !window.opener.closed && window.opener.GlobalHotkeys) {
                window.opener.GlobalHotkeys.reload(true);
            }
        } catch (e) {
            /* opener from another origin cannot be touched */
        }
    },

    escape(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }
};

document.addEventListener('DOMContentLoaded', () => HotkeyEditor.init());

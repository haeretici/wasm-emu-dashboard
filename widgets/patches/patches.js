/**
 * Disc patch manager widget.
 *
 * The core and the MEMFS image live in the opener window. This window only
 * renders the catalog, stores the enabled selection through PsxPatcher, and
 * asks the opener to check, apply, or revert.
 */
(function () {
    'use strict';

    const main = window.opener;
    const patcher = main && main.PsxPatcher;
    let lastStatus = null;

    function byId(id) {
        return document.getElementById(id);
    }

    function setMessage(text, kind) {
        const el = byId('statusMessage');
        el.textContent = text;
        el.className = `alert alert-${kind || 'secondary'} py-2 small mb-3`;
    }

    function formatScope(entry) {
        const parts = [];
        if (entry.volume) parts.push(entry.volume);
        const discs = Array.isArray(entry.discs) ? entry.discs : [];
        if (discs.length === 1) parts.push(`Disc ${discs[0]}`);
        else if (discs.length > 1) parts.push(`Discs ${discs.join(', ')}`);
        if (entry.requiresReboot === false) parts.push('no reboot');
        return parts.join(' · ') || 'Any disc';
    }

    function renderList(status) {
        const tbody = byId('patchList');
        tbody.innerHTML = '';
        const enabled = new Set(status.enabled || []);

        if (!status.state) {
            tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4">No game is loaded.</td></tr>';
            return;
        }
        if (!status.state.supported) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 4;
            td.className = 'text-center text-muted py-4';
            td.textContent = status.state.reason || 'Unsupported disc image.';
            tr.appendChild(td);
            tbody.appendChild(tr);
            return;
        }
        if (!status.catalog.length) {
            tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4">No patches match this disc volume.</td></tr>';
            return;
        }

        for (const entry of status.catalog) {
            const tr = document.createElement('tr');

            const tdOn = document.createElement('td');
            const wrap = document.createElement('div');
            wrap.className = 'form-check form-switch';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'form-check-input';
            checkbox.checked = enabled.has(entry.id);
            checkbox.dataset.patchId = entry.id;
            checkbox.addEventListener('change', async () => {
                try {
                    await patcher.setEnabled(entry.id, checkbox.checked);
                    await refresh(false, true);
                } catch (error) {
                    setMessage(error.message, 'danger');
                }
            });
            wrap.appendChild(checkbox);
            tdOn.appendChild(wrap);
            tr.appendChild(tdOn);

            const tdName = document.createElement('td');
            const title = document.createElement('div');
            title.className = 'fw-semibold';
            title.textContent = entry.name || entry.id;
            tdName.appendChild(title);
            const sub = document.createElement('div');
            sub.className = 'text-muted small';
            sub.textContent = entry.id;
            tdName.appendChild(sub);
            if (entry.hasMetadata === false) {
                const warning = document.createElement('div');
                warning.className = 'text-warning small';
                warning.textContent = 'No patch.json; file operations are unavailable.';
                tdName.appendChild(warning);
            }
            tr.appendChild(tdName);

            const tdScope = document.createElement('td');
            tdScope.className = 'small text-muted';
            tdScope.textContent = formatScope(entry);
            tr.appendChild(tdScope);

            const tdOrder = document.createElement('td');
            tdOrder.className = 'small text-muted';
            tdOrder.textContent = String(entry.order || 0);
            tr.appendChild(tdOrder);

            tbody.appendChild(tr);
        }
    }

    function renderStatus(status) {
        lastStatus = status;
        const state = status.state;
        const game = byId('gameLine');
        const disc = byId('discLine');
        if (!state) {
            game.textContent = 'No game is loaded. Load a PlayStation disc first.';
            disc.textContent = '';
        } else {
            game.textContent = `${main.currentRomName || state.romName || 'Current game'}${state.volumeLabel ? ` · ${state.volumeLabel}` : ''}`;
            disc.textContent = state.supported
                ? `${state.layout} · ${state.imageSize.toLocaleString()} bytes`
                : (state.reason || 'unsupported');
        }

        if (!state) {
            setMessage('Load a PlayStation disc in the emulator window first.', 'warning');
        } else if (!state.supported) {
            setMessage(state.reason || 'Disc patches need a raw cue/bin or iso image.', 'danger');
        } else if (status.catalogError) {
            setMessage(`Patch catalog: ${status.catalogError}`, 'warning');
        } else {
            const applied = patcher.hasAppliedPatches() ? 'patches are applied in memory' : 'no patch is applied';
            setMessage(`${status.catalog.length} compatible patch${status.catalog.length === 1 ? '' : 'es'}; ${applied}.`, 'secondary');
        }

        renderList(status);
        const supported = !!(state && state.supported);
        byId('btnRefresh').disabled = false;
        byId('btnImport').disabled = false;
        byId('btnCheck').disabled = !supported || patcher.hasAppliedPatches();
        byId('btnApply').disabled = !supported;
        byId('btnRevert').disabled = !supported || !patcher.hasAppliedPatches();
    }

    function renderReport(report) {
        const log = byId('patchLog');
        log.textContent = '';
        const lines = (report && report.lines) || [];
        if (!lines.length) {
            log.textContent = report && report.error ? report.error : 'Done.';
            return;
        }
        for (const line of lines) {
            const row = document.createElement('div');
            row.className = line.level === 'error'
                ? 'text-danger'
                : line.level === 'ok' ? 'text-success' : 'text-muted';
            row.textContent = `[${line.level || 'info'}] ${line.text}`;
            log.appendChild(row);
        }
        if (report.rebooted) {
            const row = document.createElement('div');
            row.className = 'text-info';
            row.textContent = '[info] The core rebooted with the in-memory image.';
            log.appendChild(row);
        }
        log.scrollTop = log.scrollHeight;
    }

    function selectedIds() {
        const ids = [];
        document.querySelectorAll('#patchList input[type="checkbox"]').forEach((box) => {
            if (box.checked) ids.push(box.dataset.patchId);
        });
        return ids;
    }

    async function refresh(forceCatalog, keepLog) {
        if (!patcher) return;
        try {
            if (forceCatalog) await patcher.loadCatalog(true);
            const status = await patcher.getStatus();
            renderStatus(status);
        } catch (error) {
            setMessage(error.message, 'danger');
            if (!keepLog) renderReport({ lines: [{ level: 'error', text: error.message }] });
        }
    }

    async function run(label, action) {
        if (!patcher) return;
        const buttons = ['btnRefresh', 'btnCheck', 'btnApply', 'btnRevert', 'btnImport'].map(byId);
        buttons.forEach((button) => { button.disabled = true; });
        setMessage(`${label}…`, 'info');
        try {
            const report = await action();
            await refresh(false, true);
            renderReport(report);
            if (report && report.ok) setMessage(`${label}: done.`, 'success');
            else setMessage(`${label}: ${report && report.error ? report.error : 'failed'}.`, 'danger');
        } catch (error) {
            await refresh(false, true);
            renderReport({ lines: [{ level: 'error', text: error.message }] });
            setMessage(error.message, 'danger');
        }
    }

    function bind() {
        byId('btnRefresh').addEventListener('click', async () => {
            if (!patcher) return;
            try {
                await patcher.loadCatalog(true);
                await refresh(false, true);
                setMessage('Patch catalog refreshed.', 'secondary');
            } catch (error) {
                setMessage(error.message, 'danger');
            }
        });

        byId('btnCheck').addEventListener('click', () => run('Check', () => patcher.check(selectedIds())));
        byId('btnApply').addEventListener('click', () => run('Apply & reboot', () => patcher.applyAndReboot(selectedIds())));
        byId('btnRevert').addEventListener('click', () => run('Revert', () => patcher.revertAndReboot()));

        byId('btnCopyReport').addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(byId('patchLog').textContent);
                setMessage('Report copied.', 'secondary');
            } catch (error) {
                setMessage('Could not copy the report.', 'warning');
            }
        });

        byId('btnImport').addEventListener('click', () => byId('importPatchFolder').click());
        byId('importPatchFolder').addEventListener('change', async (event) => {
            const files = event.target.files;
            if (!files || !files.length || !patcher) return;
            try {
                setMessage('Importing patch folder…', 'info');
                const entry = await patcher.importLocalPatch(files);
                event.target.value = '';
                await refresh(true, true);
                setMessage(`Imported ${entry.name}. Enable it, then click Apply & Reboot.`, 'success');
            } catch (error) {
                setMessage(error.message, 'danger');
                renderReport({ lines: [{ level: 'error', text: error.message }] });
            }
        });
    }

    async function init() {
        if (!main || !patcher) {
            setMessage('Open this window from the PlayStation page so it can reach the emulator.', 'danger');
            return;
        }
        bind();
        await refresh(true, false);
    }

    void init();
})();

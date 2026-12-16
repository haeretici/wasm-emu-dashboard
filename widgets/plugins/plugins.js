/**
 * Game plugin manager widget.
 *
 * The main window owns the plugin catalog, IndexedDB state, and the cheat
 * groups. This popup only renders the list and toggles the enabled set.
 */
(function () {
    'use strict';

    const main = window.opener;
    const manager = main && main.GamePlugins;

    function byId(id) {
        return document.getElementById(id);
    }

    function setMessage(text, kind) {
        const element = byId('statusMessage');
        element.textContent = text;
        element.className = `alert alert-${kind || 'secondary'} py-2 small mb-3`;
    }

    function pluginWindowUrl(entry) {
        const url = new URL(`../../${entry.entryPath}`, window.location.href);
        url.searchParams.set('systemId', entry.systemId);
        url.searchParams.set('gameId', entry.gameId);
        url.searchParams.set('pluginId', entry.pluginId);
        return url.href;
    }

    function openPlugin(entry, event) {
        event.preventDefault();
        const name = `plugin-${entry.gameId}-${entry.pluginId}-${Date.now()}`;
        const child = window.open(pluginWindowUrl(entry), name, 'popup=yes,width=1200,height=760,location=no');
        if (!child) {
            setMessage('The plugin window was blocked. Allow popups for this site.', 'warning');
        }
    }

    function enabledFor(status, entry) {
        const state = status.games && status.games[entry.gameId];
        return !!state && Array.isArray(state.enabled) && state.enabled.includes(entry.id);
    }

    function renderList(status) {
        const tbody = byId('pluginList');
        tbody.innerHTML = '';

        if (!status.catalog.length) {
            tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4">No plugins match this game.</td></tr>';
            return;
        }

        for (const entry of status.catalog) {
            const row = document.createElement('tr');

            const tdOn = document.createElement('td');
            const wrap = document.createElement('div');
            wrap.className = 'form-check form-switch';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'form-check-input';
            checkbox.checked = enabledFor(status, entry);
            checkbox.dataset.pluginId = entry.id;
            checkbox.addEventListener('change', async () => {
                checkbox.disabled = true;
                try {
                    await manager.setEnabled(entry.id, checkbox.checked);
                    await refresh(false);
                } catch (error) {
                    setMessage(error.message, 'danger');
                    checkbox.checked = !checkbox.checked;
                } finally {
                    checkbox.disabled = false;
                }
            });
            wrap.appendChild(checkbox);
            tdOn.appendChild(wrap);
            row.appendChild(tdOn);

            const tdName = document.createElement('td');
            const link = document.createElement('a');
            link.href = pluginWindowUrl(entry);
            link.className = 'fw-semibold text-decoration-none';
            link.textContent = entry.name || entry.pluginId;
            link.addEventListener('click', (event) => openPlugin(entry, event));
            tdName.appendChild(link);
            const sub = document.createElement('div');
            sub.className = 'text-muted small';
            sub.textContent = entry.id;
            tdName.appendChild(sub);
            row.appendChild(tdName);

            const tdGame = document.createElement('td');
            tdGame.className = 'small text-muted';
            tdGame.textContent = entry.gameName || entry.gameId;
            row.appendChild(tdGame);

            const tdDescription = document.createElement('td');
            tdDescription.className = 'small text-muted';
            tdDescription.textContent = entry.description || '';
            row.appendChild(tdDescription);

            tbody.appendChild(row);
        }
    }

    function renderStatus(status) {
        const context = status.context || {};
        const hasGame = !!(context.romName || context.volume);
        const gameLine = byId('gameLine');
        const catalogLine = byId('catalogLine');
        if (!hasGame) {
            gameLine.textContent = 'No game is loaded. Load a game first.';
            catalogLine.textContent = '';
        } else {
            gameLine.textContent = `${context.romName || 'Current game'}${context.volume ? ` · ${context.volume}` : ''}`;
            catalogLine.textContent = `${status.catalog.length} plugin${status.catalog.length === 1 ? '' : 's'}`;
        }

        if (!hasGame) {
            setMessage('Load a game in the emulator window first.', 'warning');
        } else if (status.catalogError) {
            setMessage(`Plugin catalog: ${status.catalogError}`, 'warning');
        } else if (!status.catalog.length) {
            const volume = context.volume || 'no volume';
            setMessage(`No plugin matches ${volume} · ${context.romName || 'unknown file'}.`, 'secondary');
        } else {
            let enabled = 0;
            for (const entry of status.catalog) {
                if (enabledFor(status, entry)) enabled++;
            }
            let text = `${status.catalog.length} plugin${status.catalog.length === 1 ? '' : 's'} available, ${enabled} enabled.`;
            if (status.lastApply && status.lastApply.applied > 0) {
                text += ` ${status.lastApply.applied} code${status.lastApply.applied === 1 ? '' : 's'} ${status.lastApply.ready ? 'active' : 'queued for the next boot'}.`;
            }
            setMessage(text, 'secondary');
        }

        renderList(status);
        byId('btnRefresh').disabled = false;
        byId('btnApply').disabled = !hasGame || !status.catalog.length;
    }

    async function refresh(forceCatalog) {
        if (!manager) return;
        try {
            if (forceCatalog) await manager.loadCatalog(true);
            const status = await manager.getStatus();
            renderStatus(status);
        } catch (error) {
            setMessage(error.message, 'danger');
        }
    }

    function bind() {
        byId('btnRefresh').addEventListener('click', async () => {
            try {
                await manager.loadCatalog(true);
                await refresh(false);
                setMessage('Plugin catalog refreshed.', 'secondary');
            } catch (error) {
                setMessage(error.message, 'danger');
            }
        });

        byId('btnApply').addEventListener('click', async () => {
            byId('btnApply').disabled = true;
            try {
                const result = await manager.apply();
                await refresh(false);
                if (result && result.applied > 0) {
                    const suffix = result.ready ? '' : ' They will apply when the game boots.';
                    setMessage(`Applied ${result.applied} plugin code${result.applied === 1 ? '' : 's'}.${suffix}`, 'success');
                } else if (result && result.failed > 0) {
                    setMessage(`${result.failed} plugin code${result.failed === 1 ? '' : 's'} were rejected.`, 'warning');
                } else {
                    setMessage('No enabled plugin has an active encounter.', 'secondary');
                }
            } catch (error) {
                setMessage(error.message, 'danger');
            } finally {
                byId('btnApply').disabled = false;
            }
        });
    }

    async function init() {
        if (!main || !manager) {
            setMessage('Open this window from the PlayStation page so it can reach the emulator.', 'danger');
            return;
        }
        bind();
        await refresh(true);
    }

    void init();
})();

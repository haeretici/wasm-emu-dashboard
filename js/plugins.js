/**
 * Per-game plugin state and cheat injection.
 *
 * The catalog lives beside the dashboard in plugins/<system>/<game>/.
 * A plugin is enabled per game, and each plugin owns a small JSON object in
 * plugins_config. Plugins that output GameShark codes contribute those codes
 * to __pluginCheatGroups so the normal PlayStation cheat pass applies them
 * every frame without replacing the user's own cheat list.
 */
(function (global) {
    'use strict';

    const STORE = 'plugins_config';

    function pluginLibraryUrl() {
        const scripts = document.getElementsByTagName('script');
        for (const script of scripts) {
            if (script.src && /\/js\/plugins\.js(?:\?|$)/.test(script.src)) {
                // This file sits in js/, not js/psx/, so one level up reaches
                // the dashboard root whether it is mounted at / or /romdashboard/.
                return new URL('../plugins/library.php', script.src).href;
            }
        }
        return new URL('plugins/library.php', global.location.href).href;
    }

    function currentGameContext() {
        const systemId = (global.GlobalConfiguration && global.GlobalConfiguration.systemId)
            || (typeof getPageSystemId === 'function' ? getPageSystemId() : null)
            || 'nes';
        const romName = global.currentRomName || '';
        const disc = global.PsxDiscState;
        const volume = systemId === 'psx' && disc ? (disc.volumeLabel || '') : '';
        return { systemId, romName, volume };
    }

    function emptyGameState() {
        return { enabled: [], data: {} };
    }

    class GamePlugins {
        constructor() {
            this.catalog = null;
            this.catalogPromise = null;
            this.catalogKey = '';
            this.catalogError = '';
            this.catalogUrl = '';
            this.lastApply = null;
            this.refreshToken = 0;
        }

        context() {
            return currentGameContext();
        }

        contextKey(context) {
            return `${context.systemId}|${context.volume}|${context.romName}`;
        }

        async loadCatalog(force = false) {
            const context = this.context();
            const key = this.contextKey(context);
            if (!force && this.catalog && this.catalogKey === key) return this.catalog;
            if (this.catalogPromise && this.catalogKey === key) return this.catalogPromise;
            if (force) {
                this.catalog = null;
                this.catalogPromise = null;
            }
            this.catalogKey = key;
            this.catalogError = '';
            const requestKey = key;
            this.catalogPromise = (async () => {
                const finish = (entries) => {
                    if (this.catalogKey === requestKey) this.catalog = entries;
                    return entries;
                };
                if (!context.romName && !context.volume) {
                    return finish([]);
                }
                try {
                    const url = new URL(pluginLibraryUrl());
                    url.searchParams.set('action', 'catalog');
                    url.searchParams.set('systemId', context.systemId);
                    if (context.volume) url.searchParams.set('volume', context.volume);
                    if (context.romName) url.searchParams.set('rom', context.romName);
                    this.catalogUrl = url.href;
                    const response = await fetch(url.href, { cache: 'no-store' });
                    if (!response.ok) {
                        this.catalogError = `The plugin catalog returned HTTP ${response.status} (${url.pathname}).`;
                        return finish([]);
                    }
                    const text = await response.text();
                    if (!text.trim().startsWith('{')) {
                        this.catalogError = `The plugin catalog did not return JSON (${url.pathname}). Serve the dashboard with PHP.`;
                        return finish([]);
                    }
                    const data = JSON.parse(text);
                    if (data && data.ok && Array.isArray(data.plugins)) {
                        return finish(data.plugins);
                    }
                    this.catalogError = (data && data.error) || 'The plugin catalog reported an error.';
                    return finish([]);
                } catch (error) {
                    this.catalogError = error.message;
                    return finish([]);
                }
            })();
            return this.catalogPromise;
        }

        async catalogForContext() {
            return this.loadCatalog(false);
        }

        async _readGameState(gameId) {
            const context = this.context();
            try {
                const stored = await idbGet(`plugins_${context.systemId}_${gameId}`, STORE, context.systemId);
                if (!stored || typeof stored !== 'object') return emptyGameState();
                return {
                    enabled: Array.isArray(stored.enabled)
                        ? stored.enabled.filter((id) => typeof id === 'string')
                        : [],
                    data: stored.data && typeof stored.data === 'object' ? stored.data : {},
                };
            } catch (error) {
                return emptyGameState();
            }
        }

        async _writeGameState(gameId, state) {
            const context = this.context();
            await idbSet(`plugins_${context.systemId}_${gameId}`, {
                enabled: state.enabled,
                data: state.data,
                updatedAt: Date.now(),
            }, STORE, context.systemId);
        }

        async findEntry(pluginKey, gameId) {
            const catalog = await this.loadCatalog(false);
            return catalog.find((entry) => entry.id === pluginKey
                && (!gameId || entry.gameId === gameId)) || null;
        }

        async getStatus() {
            const context = this.context();
            const catalog = await this.catalogForContext();
            const games = {};
            for (const entry of catalog) {
                if (!games[entry.gameId]) {
                    games[entry.gameId] = await this._readGameState(entry.gameId);
                }
            }
            return {
                context,
                catalog,
                games,
                lastApply: this.lastApply,
                catalogError: this.catalogError,
            };
        }

        isEnabledInStatus(status, entry) {
            const state = status.games && status.games[entry.gameId];
            return !!state && state.enabled.includes(entry.id);
        }

        async setEnabled(pluginKey, enabled) {
            const entry = await this.findEntry(pluginKey);
            if (!entry) throw new Error(`Plugin not found in the catalog: ${pluginKey}`);
            const state = await this._readGameState(entry.gameId);
            const current = new Set(state.enabled);
            if (enabled) current.add(entry.id);
            else current.delete(entry.id);
            state.enabled = Array.from(current);
            await this._writeGameState(entry.gameId, state);
            await this.apply();
            return Array.from(current);
        }

        async getPluginData(pluginKey, gameId) {
            const entry = await this.findEntry(pluginKey, gameId);
            if (!entry) throw new Error(`Plugin not found in the catalog: ${pluginKey}`);
            const state = await this._readGameState(entry.gameId);
            return state.data[entry.id] || null;
        }

        async setPluginData(pluginKey, data, gameId) {
            const entry = await this.findEntry(pluginKey, gameId);
            if (!entry) throw new Error(`Plugin not found in the catalog: ${pluginKey}`);
            const state = await this._readGameState(entry.gameId);
            state.data[entry.id] = data;
            await this._writeGameState(entry.gameId, state);
            return data;
        }

        /**
         * Collect the cheat lines from every enabled plugin and hand them to
         * the PlayStation cheat engine. Manual cheats live in a separate group
         * list, so this does not clear the user's saved codes.
         */
        async apply() {
            const catalog = await this.loadCatalog(false);
            const gameIds = Array.from(new Set(catalog.map((entry) => entry.gameId)));
            const cheats = [];
            const enabled = [];
            for (const gameId of gameIds) {
                const state = await this._readGameState(gameId);
                for (const pluginKey of state.enabled) {
                    const data = state.data[pluginKey];
                    if (!data || data.active === false) continue;
                    enabled.push(pluginKey);
                    if (!Array.isArray(data.cheats)) continue;
                    for (const code of data.cheats) {
                        if (typeof code === 'string' && code.trim()) cheats.push(code.trim());
                    }
                }
            }

            let result = { applied: 0, failed: 0, unsupported: false };
            const ready = !!(global.gameModule && global.PsxRam
                && typeof global.PsxRam.pointer === 'function' && global.PsxRam.pointer());
            if (!global.gameModule || typeof global.applyPluginCheatList !== 'function') {
                result = { applied: 0, failed: 0, unsupported: true };
            } else {
                result = global.applyPluginCheatList(global.gameModule, cheats);
            }
            this.lastApply = {
                applied: result.applied,
                failed: result.failed,
                unsupported: result.unsupported,
                ready,
                cheats,
                enabled,
                at: Date.now(),
            };
            void this.refreshPanel();
            return this.lastApply;
        }

        async refreshPanel(status) {
            if (typeof document === 'undefined') return;
            const label = document.getElementById('pluginsGameLabel');
            const summary = document.getElementById('pluginsSummary');
            if (!label || !summary) return;

            const context = this.context();
            if (!context.romName && !context.volume) {
                label.textContent = 'Load a game to manage plugins';
                summary.textContent = 'No game loaded.';
                return;
            }
            label.textContent = `${context.romName || 'Current game'}${context.volume ? ` · ${context.volume}` : ''}`;

            const token = ++this.refreshToken;
            try {
                const info = status || await this.getStatus();
                if (token !== this.refreshToken) return;
                if (info.catalogError) {
                    summary.textContent = `Plugin catalog: ${info.catalogError}`;
                    return;
                }
                let enabledCount = 0;
                for (const entry of info.catalog) {
                    if (this.isEnabledInStatus(info, entry)) enabledCount++;
                }
                let text = `${info.catalog.length} plugin${info.catalog.length === 1 ? '' : 's'} available, ${enabledCount} enabled.`;
                if (this.lastApply && this.lastApply.unsupported) {
                    text += ' Load a game to apply cheats.';
                } else if (this.lastApply && this.lastApply.applied > 0) {
                    text += ` ${this.lastApply.applied} code${this.lastApply.applied === 1 ? '' : 's'} ${this.lastApply.ready ? 'active' : 'queued for the next boot'}.`;
                } else if (this.lastApply && this.lastApply.failed > 0) {
                    text += ` ${this.lastApply.failed} code${this.lastApply.failed === 1 ? '' : 's'} rejected.`;
                }
                summary.textContent = text;
            } catch (error) {
                summary.textContent = error.message;
            }
        }

        async autoApplyForBoot() {
            const context = this.context();
            if (!context.romName && !context.volume) {
                this.catalog = [];
                await this.refreshPanel();
                return null;
            }
            await this.loadCatalog(true);
            return this.apply();
        }
    }

    global.GamePlugins = new GamePlugins();

    global.applyStoredPluginsForCurrentGame = async function () {
        try {
            return await global.GamePlugins.autoApplyForBoot();
        } catch (error) {
            console.warn('[GamePlugins] Auto-apply failed:', error.message);
            return null;
        }
    };

    global.GamePluginUtils = {
        pluginLibraryUrl,
        currentGameContext,
    };
})(window);

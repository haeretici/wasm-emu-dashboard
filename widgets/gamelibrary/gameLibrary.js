/**
 * Game Library widget. Lists ROMs from games/ when PHP is serving the page,
 * and ROMs stored in IndexedDB when they are not already on disk.
 * Loads a game into the parent emulator via window.opener.loadRomBuffer().
 * The main window boots one core from index.html?system=, so a click whose
 * library system differs from that page reloads the main window onto the
 * game's system and waits for that core before handing it the ROM.
 */

// Systems the main window can actually boot. Library-only ids (sms, gb) have no core.
const MAIN_WINDOW_SYSTEM_IDS = ['nes', 'snes', 'md', 'psx'];
const OPENER_SYSTEM_WAIT_MS = 60000;

const GAMES_STORE_NAME = 'games';
const PICTURE_STORE_NAME = 'pictures';

async function gzipDecompress(data) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

const GameLibrary = {
    systemId: null,
    games: [],
    pictureUrls: {},
    fuse: null,
    loadingRom: null,
    serverCatalogAvailable: false,
    editingRomId: null,
    deletingRomId: null,
    editModal: null,
    deleteModal: null,

    getDisplayName(game) {
        const title = game.meta?.title;
        if (title != null && title !== '') return title;
        return game.meta?.name || game.id;
    },

    buildGameRecord(id, meta, pictureBlob) {
        const record = {
            id,
            meta: meta || { name: id },
            hasPicture: pictureBlob instanceof Blob,
            pictureBlob: pictureBlob instanceof Blob ? pictureBlob : null,
        };
        record.name = record.meta.name || id;
        record.displayName = this.getDisplayName(record);
        return record;
    },

    rebuildFuseIndex() {
        this.fuse = new Fuse(this.games, {
            keys: ['displayName', 'name', 'meta.title'],
            threshold: 0.35,
            ignoreLocation: true,
        });
    },

    sortGames() {
        this.games.sort((a, b) =>
            a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' })
        );
    },

    getInitialSystemId(systems) {
        const params = new URLSearchParams(window.location.search);
        const requested = params.get('systemId');
        if (requested && window.EmuHardwareMap[requested]) {
            return requested;
        }
        if (requested) {
            console.warn(`[GameLibrary] Unknown systemId "${requested}", using default.`);
        }
        return systems[0]?.[0] || 'nes';
    },

    init() {
        const systemSelect = document.getElementById('systemSelect');
        const systems = Object.entries(window.EmuHardwareMap);
        systemSelect.innerHTML = systems.map(([id, hw]) =>
            `<option value="${id}">${hw.name}</option>`
        ).join('');

        this.editModal = new bootstrap.Modal(document.getElementById('editMetaModal'));
        this.deleteModal = new bootstrap.Modal(document.getElementById('deleteConfirmModal'));

        systemSelect.addEventListener('change', () => this.switchSystem(systemSelect.value));
        document.getElementById('btnRefresh').addEventListener('click', () => this.refresh());
        document.getElementById('btnExportAll').addEventListener('click', () => this.exportAllLibrary());
        document.getElementById('btnImportAll').addEventListener('click', () => {
            document.getElementById('libraryImportInput').click();
        });
        document.getElementById('libraryImportInput').addEventListener('change', (event) => {
            this.importAllLibrary(event);
        });
        document.getElementById('searchInput').addEventListener('input', () => this.render());
        document.getElementById('btnClearSearch').addEventListener('click', () => {
            const input = document.getElementById('searchInput');
            input.value = '';
            input.classList.remove('is-filtering');
            this.render();
            input.focus();
        });
        document.getElementById('btnSaveMeta').addEventListener('click', () => this.saveEditedMeta());
        document.getElementById('btnConfirmDelete').addEventListener('click', () => this.confirmDelete());
        document.getElementById('editMetaModal').addEventListener('shown.bs.modal', () => {
            document.getElementById('editMetaTitle')?.focus();
        });

        const initialSystem = this.getInitialSystemId(systems);
        systemSelect.value = initialSystem;
        this.switchSystem(initialSystem);
        this.setupRomDropImport();
    },

    async exportAllLibrary() {
        try {
            const systemCount = await downloadAllLibraryExport();
            if (systemCount > 0) {
                this.setStatus(
                    `Exported library for ${systemCount} system${systemCount === 1 ? '' : 's'}.`,
                    'success'
                );
            }
        } catch (e) {
            console.error(e);
            this.setStatus('Failed to export library.', 'danger');
        }
    },

    async importAllLibrary(event) {
        await handleLibraryImport(event);
    },

    setupRomDropImport() {
        const grid = document.getElementById('gameGrid');
        if (!grid) return;

        setupRomFileDropZone(grid, (files) => this.importDroppedRoms(files));
    },

    async importDroppedRoms(files) {
        const romFiles = Array.from(files).filter((file) => isKnownRomFilename(file.name));
        if (romFiles.length === 0) {
            this.setStatus('No recognized ROM files in drop.', 'warning');
            return;
        }

        let imported = 0;
        let lastImportedName = null;
        let lastImportedBuffer = null;
        let lastImportedSystemId = null;

        for (const file of romFiles) {
            const detected = resolveRomSystem(file.name, this.systemId);
            const targetSystemId = detected.systemId;

            if (targetSystemId !== this.systemId) {
                const systemSelect = document.getElementById('systemSelect');
                if (systemSelect) systemSelect.value = targetSystemId;
                await this.switchSystem(targetSystemId);
            }

            try {
                const buffer = await readFileToArrayBuffer(file);
                await persistRomToLibrary(file.name, buffer, targetSystemId);
                imported++;
                lastImportedName = file.name;
                lastImportedBuffer = buffer;
                lastImportedSystemId = targetSystemId;
            } catch (e) {
                console.error(e);
                this.setStatus(`Failed to import ${file.name}: ${e.message}`, 'danger');
                await this.refresh();
                return;
            }
        }

        await this.refresh();

        const openerSystemId = window.opener?.GlobalConfiguration?.systemId
            ?? (typeof window.opener?.getPageSystemId === 'function' ? window.opener.getPageSystemId() : null);
        const canLoadInOpener = romFiles.length === 1
            && window.opener?.loadRomBuffer
            && lastImportedSystemId === openerSystemId;

        if (canLoadInOpener) {
            window.opener.AudioContextManager?.unlockFromUserAction?.();
            this.loadingRom = lastImportedName;
            this.render();
            this.setStatus(`Loading ${lastImportedName}…`, 'secondary');

            try {
                window.opener.currentRomName = lastImportedName;
                await window.opener.loadRomBuffer(lastImportedBuffer);
                this.setStatus(`Imported and loaded ${lastImportedName} in emulator.`, 'success');
                window.close();
            } catch (e) {
                console.error(e);
                this.setStatus(`Imported ${lastImportedName}, but failed to load: ${e.message}`, 'warning');
            } finally {
                this.loadingRom = null;
                this.render();
            }
            return;
        }

        this.setStatus(
            `Imported ${imported} ROM${imported === 1 ? '' : 's'} into library.`,
            'success'
        );
    },

    async switchSystem(systemId) {
        this.systemId = systemId;
        GlobalConfiguration.systemId = systemId;
        document.getElementById('systemTitle').textContent =
            `${window.EmuHardwareMap[systemId]?.name || systemId} Library`;
        await this.refresh();
    },

    async refresh() {
        this.revokePictureUrls();
        this.setStatus('Loading library…', 'secondary');

        try {
            const catalog = await fetchServerGameCatalog(true);
            this.serverCatalogAvailable = !!catalog;
            let removed = 0;
            if (catalog) {
                removed = await forgetServerRomsInIndexedDB(catalog);
            }

            const serverEntries = catalog?.games?.[this.systemId] || [];
            const serverNames = serverCatalogNames(catalog, this.systemId);
            const entries = await idbGetAllEntries(GAMES_STORE_NAME, this.systemId);
            this.games = [];

            for (const entry of serverEntries) {
                if (!entry?.name || !entry.files?.length) continue;
                const meta = { name: entry.name };
                if (entry.title) meta.title = entry.title;
                const pictureBlob = await idbGet(entry.name, PICTURE_STORE_NAME, this.systemId);
                const record = this.buildGameRecord(`server:${entry.id}`, meta, pictureBlob);
                record.source = 'server';
                record.files = entry.files;
                this.games.push(record);
            }

            for (const [key, value] of Object.entries(entries)) {
                if (key.startsWith('meta_')) continue;
                if (!(value instanceof Blob)) continue;
                if (serverNames.has(key)) continue;

                const meta = entries[`meta_${key}`] || { name: key };
                const pictureBlob = await idbGet(key, PICTURE_STORE_NAME, this.systemId);
                const record = this.buildGameRecord(key, meta, pictureBlob);
                record.source = 'browser';
                this.games.push(record);
            }

            this.sortGames();
            this.rebuildFuseIndex();
            this.render();
            this.setLibraryStatus(removed);
        } catch (e) {
            console.error(e);
            this.games = [];
            this.render();
            this.setStatus('Failed to load game library.', 'danger');
        }
    },

    setLibraryStatus(removed) {
        const serverCount = this.games.filter((game) => game.source === 'server').length;
        const browserCount = this.games.length - serverCount;
        let message;

        if (this.games.length === 0) {
            message = this.serverCatalogAvailable
                ? 'No games for this system in games/ or in the browser.'
                : 'No games saved for this system yet. The server catalog is unavailable, so only browser ROMs can be listed.';
            this.setStatus(message, 'warning');
            return;
        }

        const noun = `game${this.games.length === 1 ? '' : 's'}`;
        if (serverCount && browserCount) {
            message = `${this.games.length} ${noun} (${serverCount} on disk, ${browserCount} in the browser).`;
        } else if (serverCount) {
            message = `${serverCount} ${noun} from the games folder.`;
        } else {
            message = `${browserCount} ${noun} in the browser.`;
        }

        if (removed > 0) {
            message += ` Removed ${removed} browser cop${removed === 1 ? 'y' : 'ies'} already in games/.`;
        }

        const openerReady = !!window.opener?.loadRomBuffer;
        message += openerReady
            ? ' Click a game to load it.'
            : ' Open from the emulator window to enable loading.';
        this.setStatus(message, 'info');
    },

    getFilteredGames() {
        const query = document.getElementById('searchInput')?.value.trim() || '';
        const searchInput = document.getElementById('searchInput');
        if (searchInput) {
            searchInput.classList.toggle('is-filtering', query.length > 0);
        }
        if (!query) return this.games;
        if (!this.fuse) return this.games;
        return this.fuse.search(query).map((result) => result.item);
    },

    revokePictureUrls() {
        for (const url of Object.values(this.pictureUrls)) {
            URL.revokeObjectURL(url);
        }
        this.pictureUrls = {};
    },

    getPictureUrl(game) {
        if (!game.pictureBlob) return null;
        if (!this.pictureUrls[game.id]) {
            this.pictureUrls[game.id] = URL.createObjectURL(game.pictureBlob);
        }
        return this.pictureUrls[game.id];
    },

    openEditModal(romId) {
        const game = this.games.find((g) => g.id === romId);
        if (!game || game.source === 'server') return;

        this.editingRomId = romId;
        document.getElementById('editMetaRomName').value = game.id;
        document.getElementById('editMetaTitle').value =
            game.meta?.title != null ? game.meta.title : '';
        this.editModal.show();
    },

    async saveEditedMeta() {
        if (!this.editingRomId) return;

        const romId = this.editingRomId;
        const titleInput = document.getElementById('editMetaTitle');
        const trimmedTitle = titleInput.value.trim();

        try {
            const metaKey = `meta_${romId}`;
            const existing = await idbGet(metaKey, GAMES_STORE_NAME) || { name: romId };
            const meta = { ...existing, name: romId };

            if (trimmedTitle) {
                meta.title = trimmedTitle;
            } else {
                delete meta.title;
            }

            await idbSet(metaKey, meta, GAMES_STORE_NAME);

            const game = this.games.find((g) => g.id === romId);
            if (game) {
                game.meta = meta;
                game.displayName = this.getDisplayName(game);
            }

            this.sortGames();
            this.rebuildFuseIndex();
            this.editModal.hide();
            this.editingRomId = null;
            this.render();
            this.setStatus(`Updated metadata for ${this.getDisplayName(game)}.`, 'success');
        } catch (e) {
            console.error(e);
            this.setStatus('Failed to save game metadata.', 'danger');
        }
    },

    openDeleteModal(romId) {
        const game = this.games.find((g) => g.id === romId);
        if (!game || game.source === 'server') return;

        this.deletingRomId = romId;
        document.getElementById('deleteConfirmGameName').textContent = this.getDisplayName(game);
        this.deleteModal.show();
    },

    async confirmDelete() {
        if (!this.deletingRomId) return;

        const romId = this.deletingRomId;
        const displayName = this.getDisplayName(this.games.find((g) => g.id === romId));

        try {
            await idbDelete(romId, GAMES_STORE_NAME);
            await idbDelete(`meta_${romId}`, GAMES_STORE_NAME);
            await idbDelete(romId, PICTURE_STORE_NAME);

            if (this.pictureUrls[romId]) {
                URL.revokeObjectURL(this.pictureUrls[romId]);
                delete this.pictureUrls[romId];
            }

            this.games = this.games.filter((g) => g.id !== romId);
            this.rebuildFuseIndex();
            this.deleteModal.hide();
            this.deletingRomId = null;
            this.render();

            if (this.games.length === 0) {
                this.setStatus('Library is now empty.', 'warning');
            } else {
                this.setStatus(`Removed ${displayName} from library.`, 'success');
            }
        } catch (e) {
            console.error(e);
            this.setStatus('Failed to remove game from library.', 'danger');
        }
    },

    render() {
        const grid = document.getElementById('gameGrid');
        if (!grid) return;

        const visibleGames = this.getFilteredGames();

        if (this.games.length === 0) {
            const hint = this.serverCatalogAvailable
                ? 'Put ROMs in the matching <strong>games/</strong> folder, or drop files here.'
                : 'Drop ROM files here or use <strong>Load ROM</strong> in the emulator.';
            grid.innerHTML = `
                <div class="col-12 text-center text-muted py-5">
                    <i class="bi bi-inbox display-4 d-block mb-3 opacity-50"></i>
                    <p class="mb-0">No games in the library for this system.</p>
                    <p class="small">${hint}</p>
                </div>`;
            return;
        }

        if (visibleGames.length === 0) {
            grid.innerHTML = `
                <div class="col-12 text-center text-muted py-5">
                    <i class="bi bi-search display-4 d-block mb-3 opacity-50"></i>
                    <p class="mb-0">No games match your filter.</p>
                </div>`;
            return;
        }

        grid.innerHTML = visibleGames.map((game) => {
            const pictureUrl = this.getPictureUrl(game);
            const thumb = pictureUrl
                ? `<img src="${pictureUrl}" alt="" loading="lazy">`
                : `<i class="bi bi-controller game-thumb-placeholder" aria-hidden="true"></i>`;
            const isLoading = this.loadingRom === game.id;
            const displayName = this.getDisplayName(game);
            const isServer = game.source === 'server';
            const tooltip = game.meta?.title
                ? `${displayName} (${game.name})`
                : displayName;
            const leading = isServer
                ? `<span class="game-action-btn" title="Read from the games folder"><i class="bi bi-hdd"></i></span>`
                : `<button type="button"
                                    class="btn btn-link game-action-btn remove-btn"
                                    title="Remove"
                                    aria-label="Remove ${escapeHtml(displayName)}">
                                <i class="bi bi-trash"></i>
                            </button>`;
            const trailing = isServer
                ? '<span class="game-action-btn"></span>'
                : `<button type="button"
                                    class="btn btn-link game-action-btn edit-btn"
                                    title="Edit"
                                    aria-label="Edit ${escapeHtml(displayName)}">
                                <i class="bi bi-pencil"></i>
                            </button>`;

            return `
                <div class="col">
                    <div class="card game-card bg-dark border-secondary h-100 shadow-sm${isLoading ? ' loading' : ''}"
                         data-rom-id="${escapeHtml(game.id)}">
                        <div class="game-thumb border-bottom border-secondary" data-action="load" title="Load ${escapeHtml(tooltip)}">
                            ${thumb}
                        </div>
                        <div class="card-footer game-card-footer border-secondary py-1 px-2 bg-dark">
                            ${leading}
                            <p class="game-title small" data-action="load" title="${escapeHtml(tooltip)}">
                                ${escapeHtml(displayName)}
                            </p>
                            ${trailing}
                        </div>
                    </div>
                </div>`;
        }).join('');

        grid.querySelectorAll('.game-card').forEach((card) => {
            const romId = card.dataset.romId;

            card.querySelector('.edit-btn')?.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openEditModal(romId);
            });

            card.querySelector('.remove-btn')?.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openDeleteModal(romId);
            });

            card.querySelectorAll('[data-action="load"]').forEach((el) => {
                const activate = () => this.loadGame(romId);
                el.addEventListener('click', activate);
                el.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        activate();
                    }
                });
            });
        });
    },

    /**
     * Page system of the main window, or null while it is navigating.
     * PageSystemConfig is the core that was booted, not a library-side override.
     */
    openerPageSystemId(opener) {
        try {
            if (!opener || opener.closed) return null;
            if (typeof opener.getPageSystemId === 'function') {
                return opener.getPageSystemId();
            }
            return opener.PageSystemConfig?.systemId
                || opener.GlobalConfiguration?.systemId
                || null;
        } catch (e) {
            return null;
        }
    },

    openerCoreReady(opener, systemId) {
        try {
            if (!opener || opener.closed) return false;
            if (this.openerPageSystemId(opener) !== systemId) return false;
            return !!(opener.gameModule && typeof opener.loadRomBuffer === 'function');
        } catch (e) {
            return false;
        }
    },

    /**
     * Reload the main window onto systemId when its booted core differs,
     * then wait until that core can accept a ROM.
     */
    async ensureOpenerSystem(systemId) {
        const opener = window.opener;
        if (!opener || opener.closed) {
            throw new Error('parent emulator window is not available.');
        }

        let pageSystems = MAIN_WINDOW_SYSTEM_IDS;
        try {
            if (Array.isArray(opener.PageSystem?.VALID_SYSTEM_IDS)) {
                pageSystems = opener.PageSystem.VALID_SYSTEM_IDS;
            }
        } catch (e) {
            pageSystems = MAIN_WINDOW_SYSTEM_IDS;
        }
        if (!pageSystems.includes(systemId)) {
            const name = window.EmuHardwareMap[systemId]?.name || systemId;
            throw new Error(`${name} is not available in the main window.`);
        }

        if (this.openerCoreReady(opener, systemId)) {
            return;
        }

        const currentId = this.openerPageSystemId(opener);
        const needsNavigation = currentId !== systemId;
        let previousTimeOrigin = null;
        if (needsNavigation) {
            try {
                previousTimeOrigin = opener.performance?.timeOrigin ?? null;
            } catch (e) {
                previousTimeOrigin = null;
            }

            const name = window.EmuHardwareMap[systemId]?.name || systemId;
            this.setStatus(`Switching main window to ${name}…`, 'secondary');

            let nextUrl;
            try {
                nextUrl = new URL('index.html', opener.location.href);
            } catch (e) {
                throw new Error('Cannot switch the main window system.');
            }
            nextUrl.searchParams.set('system', systemId);
            opener.location.assign(nextUrl.href);
        }

        const deadline = Date.now() + OPENER_SYSTEM_WAIT_MS;
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            const next = window.opener;
            if (!next || next.closed) {
                throw new Error('parent emulator window is not available.');
            }
            if (needsNavigation) {
                let timeOrigin = null;
                try {
                    timeOrigin = next.performance?.timeOrigin ?? null;
                } catch (e) {
                    continue;
                }
                // Same time origin means the previous document is still current.
                if (timeOrigin == null || timeOrigin === previousTimeOrigin) continue;
            }
            if (this.openerCoreReady(next, systemId)) {
                return;
            }
        }

        const name = window.EmuHardwareMap[systemId]?.name || systemId;
        throw new Error(`Timed out waiting for the main window to switch to ${name}.`);
    },

    async loadGame(romName) {
        if (this.loadingRom) return;

        // Same-window gesture: unlock audio before the first await when the
        // main window is already on this system. A system switch reloads that
        // document, so the new page shows its own "click to enable audio".
        window.opener?.AudioContextManager?.unlockFromUserAction?.();

        if (!window.opener || window.opener.closed) {
            this.setStatus('Cannot load game: parent emulator window is not available.', 'danger');
            return;
        }

        this.loadingRom = romName;
        this.render();
        const game = this.games.find((g) => g.id === romName);
        const displayName = game ? this.getDisplayName(game) : romName;
        this.setStatus(`Loading ${displayName}…`, 'secondary');

        try {
            await this.ensureOpenerSystem(this.systemId);
            this.setStatus(`Loading ${displayName}…`, 'secondary');

            if (game?.source === 'server') {
                await this.loadServerGame(game);
            } else {
                await this.loadBrowserGame(romName);
            }

            this.setStatus(`Loaded ${displayName} in emulator.`, 'success');
            window.close();
        } catch (e) {
            console.error(e);
            this.setStatus(`Failed to load ${displayName}: ${e.message}`, 'danger');
        } finally {
            this.loadingRom = null;
            this.render();
        }
    },

    async loadBrowserGame(romName) {
        const romBlob = await idbGet(romName, GAMES_STORE_NAME);
        if (!(romBlob instanceof Blob)) {
            throw new Error(`ROM "${romName}" not found in library.`);
        }

        const decompressed = await gzipDecompress(await romBlob.arrayBuffer());
        const arrayBuffer = decompressed.buffer.slice(
            decompressed.byteOffset,
            decompressed.byteOffset + decompressed.byteLength
        );

        window.opener.currentRomName = romName;
        await window.opener.loadRomBuffer(arrayBuffer);
        this.assertOpenerAcceptedRom();
    },

    async loadServerGame(game) {
        const files = game.files || [];
        if (files.length === 0) {
            throw new Error('This game has no files in the games folder.');
        }

        const base = new URL('./', serverLibraryUrl());
        if (this.systemId === 'psx' && typeof window.opener.importPsxDiscFiles === 'function') {
            const discFiles = [];
            for (const file of files) {
                const response = await fetch(new URL(file.url, base));
                if (!response.ok) {
                    throw new Error(`Could not read ${file.name} from games/.`);
                }
                discFiles.push(new File([await response.arrayBuffer()], file.name));
            }
            const ok = await window.opener.importPsxDiscFiles(discFiles);
            if (!ok) {
                throw new Error('PlayStation core did not accept the disc.');
            }
            this.assertOpenerAcceptedRom();
            return;
        }

        const boot = files[0];
        const response = await fetch(new URL(boot.url, base));
        if (!response.ok) {
            throw new Error(`Could not read ${boot.name} from games/.`);
        }
        window.opener.currentRomName = game.name;
        await window.opener.loadRomBuffer(await response.arrayBuffer());
        this.assertOpenerAcceptedRom();
    },

    assertOpenerAcceptedRom() {
        if (!window.opener || window.opener.closed) {
            throw new Error('parent emulator window is not available.');
        }
        if (!window.opener.isLoaded) {
            throw new Error('Emulator did not start the game.');
        }
    },

    setStatus(msg, type = 'info') {
        const el = document.getElementById('statusMessage');
        if (!el) return;
        el.className = `alert alert-${type} py-2 small mb-0`;
        el.textContent = msg;
    },
};

document.addEventListener('DOMContentLoaded', () => GameLibrary.init());
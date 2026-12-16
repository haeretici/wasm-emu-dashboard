/**
 * In-browser disc patch manager.
 *
 * Patch definitions stay in projects/<game>/patches/. The browser reads them
 * from romdashboard/patches/library.php, verifies the pristine bytes in the
 * loaded MEMFS image, and writes only the test copy. The offline rebuild and
 * xdelta3 steps remain the distribution path.
 */
(function (global) {
    'use strict';

    const STORE = 'patches_config';
    const SYSTEM_ID = 'psx';

    function patchLibraryUrl() {
        const scripts = document.getElementsByTagName('script');
        for (const script of scripts) {
            if (script.src && /\/js\/psx\/patch\.js(?:\?|$)/.test(script.src)) {
                return new URL('../../patches/library.php', script.src).href;
            }
        }
        return new URL('patches/library.php', global.location.href).href;
    }

    function patchFileUrl(id, path) {
        const url = new URL(patchLibraryUrl());
        url.searchParams.set('action', 'file');
        url.searchParams.set('id', id);
        url.searchParams.set('path', path);
        return url.href;
    }

    function patchGameKey(name) {
        return String(name || '')
            .replace(/\.[^.]+$/, '')
            .replace(/\s*[([{]\s*(?:disc|cd|disk)\s*\d+(?:\s*of\s*\d+)?\s*[\])}]\s*/gi, ' ')
            .replace(/[^A-Za-z0-9]+/g, ' ')
            .trim()
            .toLowerCase();
    }

    function normalizeIds(ids) {
        if (!ids) return [];
        if (typeof ids === 'string') return [ids];
        return Array.from(ids).filter((id) => typeof id === 'string' && id);
    }

    function hexToBytes(text, line, field) {
        const clean = String(text || '').trim();
        if (!clean || clean.length % 2 || /[^0-9a-f]/i.test(clean)) {
            throw new Error(`patches.txt:${line}: invalid ${field} hex`);
        }
        const out = new Uint8Array(clean.length / 2);
        for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
        return out;
    }

    function bytesToHex(bytes, limit = 64) {
        const take = Math.min(bytes.length, limit);
        let text = '';
        for (let i = 0; i < take; i++) text += bytes[i].toString(16).padStart(2, '0');
        return bytes.length > limit ? `${text}...` : text;
    }

    function bytesEqual(a, b) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }

    function parseOffset(text, line) {
        const clean = String(text || '').trim();
        let value;
        if (/^0x/i.test(clean)) value = parseInt(clean.slice(2), 16);
        else if (/^0o/i.test(clean)) value = parseInt(clean.slice(2), 8);
        else if (/^0b/i.test(clean)) value = parseInt(clean.slice(2), 2);
        else if (/^[0-9]+$/.test(clean)) value = parseInt(clean, 10);
        else value = NaN;
        if (!Number.isFinite(value) || value < 0) throw new Error(`patches.txt:${line}: invalid offset: ${text}`);
        return value;
    }

    function parseManifest(text, patchId) {
        const edits = [];
        const replacements = [];
        const lines = String(text || '').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const raw = lines[i].trim();
            if (!raw || raw.startsWith('#')) continue;
            const fields = raw.split(/\s+/);
            const line = i + 1;
            if (fields.length === 4) {
                const oldBytes = hexToBytes(fields[2], line, 'old');
                const newBytes = hexToBytes(fields[3], line, 'new');
                if (oldBytes.length !== newBytes.length) {
                    throw new Error(`patches.txt:${line}: old and new lengths differ`);
                }
                edits.push({
                    line,
                    path: fields[0],
                    offset: parseOffset(fields[1], line),
                    old: oldBytes,
                    new: newBytes,
                });
                continue;
            }
            if (fields.length === 5 && fields[1].toLowerCase() === 'replace') {
                replacements.push({
                    line,
                    path: fields[0],
                    oldSha256: fields[2].toLowerCase(),
                    source: fields[3],
                    newSha256: fields[4].toLowerCase(),
                });
                continue;
            }
            throw new Error(`${patchId}/patches.txt:${line}: unrecognized line: ${raw}`);
        }
        if (!edits.length && !replacements.length) {
            throw new Error(`${patchId}/patches.txt: no patch entries`);
        }
        return { edits, replacements };
    }

    async function fetchText(url) {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
        return response.text();
    }

    async function fetchJson(url) {
        const text = await fetchText(url);
        const trimmed = text.trim();
        if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
            throw new Error(`${url}: response is not JSON (is PHP serving the page?)`);
        }
        return JSON.parse(trimmed);
    }

    async function fetchBytes(url, offset, length) {
        let target = url;
        if (typeof offset === 'number' && typeof length === 'number') {
            const ranged = new URL(url);
            ranged.searchParams.set('offset', String(offset));
            ranged.searchParams.set('length', String(length));
            target = ranged.href;
        }
        const response = await fetch(target, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Could not read ${target}: HTTP ${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
    }

    function getStored() {
        return typeof idbGet === 'function' ? idbGet : null;
    }

    function setStored() {
        return typeof idbSet === 'function' ? idbSet : null;
    }

    class PsxPatcher {
        constructor() {
            this.state = null;
            this.romName = '';
            this.gameKey = '';
            this.disc = null;
            this.iso = null;
            this.journal = null;
            this.appliedIds = [];
            this.catalog = null;
            this.catalogPromise = null;
            this.catalogError = '';
            this.catalogAvailable = null;
            this.localPatches = null;
        }

        onDiscLoaded(state) {
            this.state = state || null;
            this.romName = (state && state.romName) || global.currentRomName || '';
            this.gameKey = patchGameKey(this.romName);
            this.disc = null;
            this.iso = null;
            this.journal = null;
            this.appliedIds = [];
            this.localPatches = null;
            this.catalog = null;
            this.catalogPromise = null;
            this.catalogError = '';
            this.catalogAvailable = null;
        }

        /**
         * A cue reload rewrites only the cue in MEMFS; the patched bin is still
         * there. Keep the journal instead of failing an old-byte check.
         */
        keepAppliedForBoot(state) {
            this.state = state || this.state;
            this.romName = (state && state.romName) || this.romName || global.currentRomName || '';
            this.gameKey = patchGameKey(this.romName);
            if (this.disc && this.state) this.state.imageSize = this.disc.size;
        }

        resetForNewDisc() {
            this.onDiscLoaded(this.state);
        }

        hasAppliedPatches() {
            return !!this.journal;
        }

        _ensureGameKey() {
            if (!this.gameKey) {
                this.romName = this.romName || global.currentRomName || '';
                this.gameKey = patchGameKey(this.romName);
            }
            return this.gameKey;
        }

        _ensureDisc() {
            if (!this.disc || !this.iso) {
                const state = this.state || global.PsxDiscState;
                if (!state || !state.supported || !state.imagePath) {
                    throw new Error((state && state.reason) || 'No supported PlayStation disc image is loaded.');
                }
                if (!this.disc) this.disc = new global.PsxDiscIO(global.gameModule, state.imagePath);
                this.iso = new global.PsxIso(this.disc);
            }
            return this.disc;
        }

        async loadCatalog(force = false) {
            if (this.catalogPromise && !force) return this.catalogPromise;
            if (force) {
                this.catalogPromise = null;
                this.catalog = null;
                this.catalogAvailable = null;
            }
            this.catalogPromise = (async () => {
                let patches = [];
                this.catalogError = '';
                try {
                    const url = new URL(patchLibraryUrl());
                    url.searchParams.set('action', 'catalog');
                    const response = await fetch(url.href, { cache: 'no-store' });
                    if (response.ok) {
                        const text = await response.text();
                        if (text.trim().startsWith('{')) {
                            const data = JSON.parse(text);
                            if (data && data.ok && Array.isArray(data.patches)) {
                                this.catalogAvailable = data.available !== false;
                                patches = data.patches;
                            } else if (data && data.ok === false) {
                                this.catalogAvailable = false;
                                this.catalogError = data.error || 'The patch catalog reported an error.';
                            }
                        } else {
                            this.catalogAvailable = false;
                            this.catalogError = 'The patch catalog did not return JSON. Serve the repository root with PHP.';
                        }
                    } else {
                        this.catalogAvailable = false;
                        this.catalogError = `The patch catalog returned HTTP ${response.status}.`;
                    }
                } catch (error) {
                    this.catalogAvailable = false;
                    this.catalogError = error.message;
                }
                const local = await this._loadLocalPatches();
                this.catalog = patches.concat(local);
                return this.catalog;
            })();
            return this.catalogPromise;
        }

        async _loadLocalPatches() {
            if (this.localPatches) return this.localPatches;
            const getter = getStored();
            if (!getter) return [];
            try {
                this._ensureGameKey();
                const stored = await getter(`patches_local_${this.gameKey}`, STORE, SYSTEM_ID);
                this.localPatches = Array.isArray(stored) ? stored : [];
            } catch (error) {
                this.localPatches = [];
            }
            return this.localPatches;
        }

        _isCompatible(entry) {
            const state = this.state || global.PsxDiscState;
            if (!state || !state.supported) return false;
            if (entry.volume && entry.volume !== state.volumeLabel) return false;
            return true;
        }

        async catalogForDisc() {
            const catalog = await this.loadCatalog();
            return catalog
                .filter((entry) => this._isCompatible(entry))
                .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name || '').localeCompare(String(b.name || '')));
        }

        async getEnabledIds() {
            const getter = getStored();
            if (!getter) return [];
            this._ensureGameKey();
            try {
                const stored = await getter(`patches_${this.gameKey}`, STORE, SYSTEM_ID);
                return Array.isArray(stored && stored.enabled) ? stored.enabled.filter((id) => typeof id === 'string') : [];
            } catch (error) {
                return [];
            }
        }

        async setEnabled(id, enabled) {
            const setter = setStored();
            if (!setter) throw new Error('IndexedDB is not available.');
            this._ensureGameKey();
            const current = new Set(await this.getEnabledIds());
            if (enabled) current.add(id);
            else current.delete(id);
            await setter(`patches_${this.gameKey}`, {
                enabled: Array.from(current),
                updatedAt: Date.now(),
            }, STORE, SYSTEM_ID);
            void this.refreshPanel();
            return Array.from(current);
        }

        async getStatus() {
            const state = this.state || global.PsxDiscState || null;
            let catalog = [];
            if (state && state.supported) {
                catalog = await this.catalogForDisc();
            }
            const enabled = await this.getEnabledIds();
            return {
                state,
                catalog,
                enabled,
                applied: this.appliedIds.slice(),
                hasJournal: this.hasAppliedPatches(),
                catalogError: this.catalogError,
                catalogAvailable: this.catalogAvailable,
            };
        }

        async refreshPanel(status) {
            if (typeof document === 'undefined') return;
            const panel = document.getElementById('patchPanel');
            const label = document.getElementById('patchGameLabel');
            const summary = document.getElementById('patchSummary');
            if (!label || !summary) return;
            if (!status && !this.catalog) await this.loadCatalog();
            const hasLocalPatches = !!(this.catalog && this.catalog.some((entry) => entry.local));
            const visible = this.catalogAvailable === true || hasLocalPatches;
            if (panel) panel.classList.toggle('d-none', !visible);
            if (!visible) return;

            const state = this.state || global.PsxDiscState;
            if (!state) {
                label.textContent = 'Load a game to manage disc patches';
                summary.textContent = 'No disc loaded.';
                return;
            }
            label.textContent = `${this.romName || 'Current disc'}${state.volumeLabel ? ` · ${state.volumeLabel}` : ''}`;
            if (!state.supported) {
                summary.textContent = state.reason || 'Disc patches need a raw cue/bin or iso.';
                return;
            }
            try {
                const info = status || await this.getStatus();
                const available = info.catalog ? info.catalog.length : 0;
                const enabled = info.enabled ? info.enabled.length : 0;
                let text = `${available} patch${available === 1 ? '' : 'es'} available, ${enabled} enabled.`;
                if (this.hasAppliedPatches()) text += ' Applied in memory.';
                if (info.catalogError) text += ` Catalog: ${info.catalogError}`;
                if (this.lastReport && this.lastReport.ok === false) text += ` Last run: ${this.lastReport.error}`;
                summary.textContent = text;
            } catch (error) {
                summary.textContent = error.message;
            }
        }

        async _loadPatchDefs(ids) {
            const catalog = await this.loadCatalog();
            const byId = new Map(catalog.map((entry) => [entry.id, entry]));
            const defs = [];
            for (const id of ids) {
                const entry = byId.get(id);
                if (!entry) throw new Error(`Patch not found in the catalog: ${id}`);
                if (!this._isCompatible(entry)) throw new Error(`Patch ${id} does not match this disc volume.`);
                let manifestText = entry.manifestText;
                if (!manifestText) {
                    manifestText = await fetchText(patchFileUrl(id, 'patches.txt'));
                }
                let metadata = entry.patchJson || null;
                if (!metadata && !entry.local && entry.hasMetadata !== false) {
                    try {
                        metadata = await fetchJson(patchFileUrl(id, 'patch.json'));
                    } catch (error) {
                        metadata = null;
                    }
                }
                const manifest = parseManifest(manifestText, id);
                const fileOps = Array.isArray(metadata && metadata.files) ? metadata.files : [];
                defs.push({ entry, manifest, fileOps, metadata });
            }
            return defs.sort((a, b) => (Number(a.metadata && a.metadata.order) || 0) - (Number(b.metadata && b.metadata.order) || 0));
        }

        _entrySource(entry, path) {
            if (entry.sources && Object.prototype.hasOwnProperty.call(entry.sources, path)) {
                const value = entry.sources[path];
                return value instanceof Uint8Array ? value : new Uint8Array(value);
            }
            return null;
        }

        async _readSource(entry, path, offset, length) {
            const local = this._entrySource(entry, path);
            if (local) {
                if (typeof offset !== 'number') return local;
                return local.subarray(offset, offset + length);
            }
            return fetchBytes(patchFileUrl(entry.id, path), offset, length);
        }

        _addRange(ranges, key, start, end, label) {
            const list = ranges.get(key) || [];
            for (const item of list) {
                if (start < item.end && end > item.start) {
                    throw new Error(`${key}: patch ranges overlap (${label} conflicts with ${item.label}).`);
                }
            }
            list.push({ start, end, label });
            ranges.set(key, list);
        }

        async _prepare(defs, report) {
            this._ensureDisc();
            const prepared = { edits: [], files: [] };
            const ranges = new Map();

            for (const def of defs) {
                const entry = def.entry;
                report.lines.push({ level: 'info', text: `Patch: ${entry.name || entry.id}` });

                for (const edit of def.manifest.edits) {
                    const file = this.iso.lookup(edit.path);
                    const found = this.iso.readFileRange(file, edit.offset, edit.old.length);
                    if (!bytesEqual(found, edit.old)) {
                        throw new Error(`${entry.id}/patches.txt:${edit.line}: ${file.path}+0x${edit.offset.toString(16)}: expected ${bytesToHex(edit.old, 512)} but found ${bytesToHex(found, 512)}`);
                    }
                    this._addRange(ranges, file.path, edit.offset, edit.offset + edit.old.length, `${entry.id}:${edit.line}`);
                    prepared.edits.push({ edit, file });
                    report.lines.push({
                        level: 'ok',
                        text: `${file.path}+0x${edit.offset.toString(16)}: ${edit.old.length} bytes verified`,
                    });
                }

                for (const replacement of def.manifest.replacements) {
                    const file = this.iso.lookup(replacement.path);
                    const oldBytes = this.iso.readFile(file);
                    const oldHash = await global.PsxIsoUtil.sha256Hex(oldBytes);
                    if (oldHash !== replacement.oldSha256) {
                        throw new Error(`${entry.id}/patches.txt:${replacement.line}: ${file.path}: expected sha256 ${replacement.oldSha256} but found ${oldHash}`);
                    }
                    const newBytes = await this._readSource(entry, replacement.source);
                    const newHash = await global.PsxIsoUtil.sha256Hex(newBytes);
                    if (newHash !== replacement.newSha256) {
                        throw new Error(`${entry.id}/patches.txt:${replacement.line}: ${file.path}: replacement sha256 ${newHash} does not match ${replacement.newSha256}`);
                    }
                    if (newBytes.length !== file.size) {
                        throw new Error(`${entry.id}/patches.txt:${replacement.line}: ${file.path}: replacement size 0x${newBytes.length.toString(16)} differs from 0x${file.size.toString(16)}; use patch.json relocate mode.`);
                    }
                    this._addRange(ranges, file.path, 0, file.size, `${entry.id}:replace`);
                    prepared.files.push({ file, oldBytes, newBytes, newSha256: replacement.newSha256 });
                    report.lines.push({ level: 'ok', text: `${file.path}: replacement hash verified` });
                }

                for (const op of def.fileOps) {
                    if (!op.source) {
                        throw new Error(`${entry.id}/patch.json: file operation for ${op.path || 'unknown'} has no source.`);
                    }
                    const file = this.iso.lookup(op.path);
                    const oldBytes = this.iso.readFile(file);
                    if (typeof op.oldSize === 'number' && op.oldSize !== file.size) {
                        throw new Error(`${entry.id}/patch.json: ${file.path}: size 0x${file.size.toString(16)} does not match oldSize 0x${op.oldSize.toString(16)}`);
                    }
                    if (op.oldSha256) {
                        const oldHash = await global.PsxIsoUtil.sha256Hex(oldBytes);
                        if (oldHash !== String(op.oldSha256).toLowerCase()) {
                            throw new Error(`${entry.id}/patch.json: ${file.path}: expected sha256 ${op.oldSha256} but found ${oldHash}`);
                        }
                    }
                    const newSize = typeof op.newSize === 'number' ? op.newSize : oldBytes.length;
                    const sourceOffset = typeof op.sourceOffset === 'number' ? op.sourceOffset : 0;
                    const sourceLength = typeof op.sourceLength === 'number' ? op.sourceLength : undefined;
                    const sourceBytes = await this._readSource(entry, op.source, sourceLength === undefined ? undefined : sourceOffset, sourceLength);
                    const newBytes = new Uint8Array(newSize);
                    newBytes.set(oldBytes.subarray(0, Math.min(oldBytes.length, newSize)), 0);
                    if (sourceOffset + sourceBytes.length > newSize) {
                        throw new Error(`${entry.id}/patch.json: ${file.path}: replacement range 0x${sourceOffset.toString(16)}+0x${sourceBytes.length.toString(16)} exceeds newSize 0x${newSize.toString(16)}`);
                    }
                    newBytes.set(sourceBytes, sourceOffset);
                    if (op.newSha256) {
                        const newHash = await global.PsxIsoUtil.sha256Hex(newBytes);
                        if (newHash !== String(op.newSha256).toLowerCase()) {
                            throw new Error(`${entry.id}/patch.json: ${file.path}: new sha256 ${newHash} does not match ${op.newSha256}`);
                        }
                    }
                    if (newBytes.length < oldBytes.length) {
                        throw new Error(`${entry.id}/patch.json: ${file.path}: shrinking a file is not supported in the browser.`);
                    }
                    this._addRange(ranges, file.path, 0, Math.max(file.size, newBytes.length), `${entry.id}:file`);
                    prepared.files.push({
                        file,
                        oldBytes,
                        newBytes,
                        newSha256: op.newSha256 ? String(op.newSha256).toLowerCase() : '',
                    });
                    report.lines.push({
                        level: 'ok',
                        text: `${file.path}: ${newBytes.length === oldBytes.length ? 'same-size replacement' : `grows to ${newBytes.length} bytes`} verified`,
                    });
                }
            }
            return prepared;
        }

        async _applyPrepared(prepared, journal) {
            for (const item of prepared.edits) {
                journal.actions.push({
                    kind: 'edit',
                    file: item.file,
                    offset: item.edit.offset,
                    oldBytes: item.edit.old,
                });
                this.iso.writeFileRange(item.file, item.edit.offset, item.edit.new);
                const readback = this.iso.readFileRange(item.file, item.edit.offset, item.edit.new.length);
                if (!bytesEqual(readback, item.edit.new)) {
                    throw new Error(`${item.file.path}+0x${item.edit.offset.toString(16)}: readback mismatch`);
                }
            }

            for (const item of prepared.files) {
                if (item.newBytes.length === item.oldBytes.length) {
                    journal.actions.push({
                        kind: 'file',
                        file: item.file,
                        oldBytes: item.oldBytes,
                    });
                    this.iso.writeFileRange(item.file, 0, item.newBytes);
                    const hash = await this.iso.hashFile(item.file);
                    if (item.newSha256 && hash !== item.newSha256) {
                        throw new Error(`${item.file.path}: replacement readback hash mismatch`);
                    }
                    continue;
                }

                if (item.file.records.length !== 1) {
                    throw new Error(`${item.file.path}: a size change on a multi-extent file is not supported.`);
                }
                const recordBackups = item.file.records.map((record) => ({
                    offset: record.offset,
                    bytes: this.disc.read(record.offset, record.length),
                }));
                const pvdOffset = this.disc.sectorDataOffset(16) + 80;
                const pvdBackup = this.disc.read(pvdOffset, 8);
                journal.actions.push({
                    kind: 'relocate',
                    file: item.file,
                    originalSize: this.disc.size,
                    recordBackups,
                    pvdOffset,
                    pvdBackup,
                });
                const sectors = Math.ceil(item.newBytes.length / global.PsxDisc.SECTOR_DATA);
                const newLba = this.disc.appendSectors(sectors);
                this.iso.writeFileAtLba(item.file, newLba, item.newBytes);
                this.iso.updateFileRecord(item.file, newLba, item.newBytes.length);
                this.iso.setVolumeSpaceSectors(this.disc.totalSectors);
                const hash = await this.iso.hashFile(item.file);
                if (item.newSha256 && hash !== item.newSha256) {
                    throw new Error(`${item.file.path}: relocated readback hash mismatch`);
                }
                item.newLba = newLba;
                item.newSectors = sectors;
            }
        }

        _restore(journal) {
            for (let i = journal.actions.length - 1; i >= 0; i--) {
                const action = journal.actions[i];
                if (action.kind === 'edit') {
                    this.iso.writeFileRange(action.file, action.offset, action.oldBytes);
                } else if (action.kind === 'file') {
                    this.iso.writeFileRange(action.file, 0, action.oldBytes);
                } else if (action.kind === 'relocate') {
                    for (const backup of action.recordBackups) {
                        this.disc.write(backup.offset, backup.bytes);
                    }
                    this.disc.write(action.pvdOffset, action.pvdBackup);
                }
            }
            const originalSize = journal.originalSize;
            if (typeof originalSize === 'number' && this.disc.size !== originalSize) {
                this.disc.truncate(originalSize);
            }
            if (this.state) this.state.imageSize = this.disc.size;
            this.iso = null;
        }

        async _run(ids, apply) {
            const report = { ok: true, lines: [], applied: [], rebooted: false, error: '' };
            const wanted = normalizeIds(ids);
            try {
                if (!wanted.length) throw new Error('No patches are selected.');
                const tas = global.TASEngine;
                if (apply && tas && (tas.isPlaying || tas.isRecording || tas.isLiveRecording)) {
                    throw new Error('Stop TAS playback or recording before applying a disc patch.');
                }
                if (apply && this.journal) {
                    const revertReport = await this.revert();
                    if (!revertReport.ok) {
                        throw new Error(`Could not revert the previous patch: ${revertReport.error}`);
                    }
                }
                const defs = await this._loadPatchDefs(wanted);
                this._ensureDisc();
                const prepared = await this._prepare(defs, report);
                if (apply) {
                    const journal = { originalSize: this.disc.size, actions: [] };
                    try {
                        await this._applyPrepared(prepared, journal);
                        if (this.state) this.state.imageSize = this.disc.size;
                        this.journal = journal;
                        this.appliedIds = wanted.slice();
                        report.applied = wanted.slice();
                        for (const item of prepared.files) {
                            if (item.newLba) {
                                report.lines.push({
                                    level: 'ok',
                                    text: `${item.file.path}: relocated to LBA ${item.newLba} (${item.newSectors} sectors)`,
                                });
                            }
                        }
                    } catch (error) {
                        try {
                            this._restore(journal);
                        } catch (restoreError) {
                            report.lines.push({ level: 'error', text: `Revert failed: ${restoreError.message}` });
                        }
                        this.journal = null;
                        this.appliedIds = [];
                        this.disc = null;
                        this.iso = null;
                        throw error;
                    }
                }
            } catch (error) {
                report.ok = false;
                report.error = error.message;
                report.lines.push({ level: 'error', text: error.message });
            }
            this.lastReport = report;
            void this.refreshPanel();
            return report;
        }

        check(ids) {
            return this._run(ids, false);
        }

        apply(ids) {
            return this._run(ids, true);
        }

        async revert() {
            const report = { ok: true, lines: [], applied: [] };
            if (!this.journal) {
                report.lines.push({ level: 'info', text: 'No in-browser patch is applied.' });
                return report;
            }
            try {
                this._ensureDisc();
                this._restore(this.journal);
                this.journal = null;
                this.appliedIds = [];
                report.lines.push({ level: 'ok', text: 'The disc image is back to retail bytes.' });
            } catch (error) {
                report.ok = false;
                report.error = error.message;
                report.lines.push({ level: 'error', text: error.message });
            }
            this.lastReport = report;
            void this.refreshPanel();
            return report;
        }

        async revertAndReboot() {
            const wasPaused = !!global.isPaused;
            if (!wasPaused && typeof global.setEmulatorPaused === 'function') {
                global.setEmulatorPaused(true);
            }
            try {
                const report = await this.revert();
                if (!report.ok) return report;
                if (typeof global.psxRebootDisc === 'function') {
                    const ok = await global.psxRebootDisc();
                    report.rebooted = !!ok;
                    if (!ok) {
                        report.ok = false;
                        report.error = 'The core rejected the disc after reboot.';
                        report.lines.push({ level: 'error', text: report.error });
                    }
                }
                return report;
            } finally {
                if (!wasPaused && typeof global.setEmulatorPaused === 'function') {
                    global.setEmulatorPaused(false);
                }
            }
        }

        async applyAndReboot(ids) {
            const wasPaused = !!global.isPaused;
            if (!wasPaused && typeof global.setEmulatorPaused === 'function') {
                global.setEmulatorPaused(true);
            }
            try {
                const report = await this.apply(ids);
                if (!report.ok) return report;
                if (typeof global.psxRebootDisc === 'function') {
                    const ok = await global.psxRebootDisc();
                    report.rebooted = !!ok;
                    if (!ok) {
                        report.ok = false;
                        report.error = 'The core rejected the disc after reboot.';
                        report.lines.push({ level: 'error', text: report.error });
                    }
                }
                return report;
            } finally {
                if (!wasPaused && typeof global.setEmulatorPaused === 'function') {
                    global.setEmulatorPaused(false);
                }
            }
        }

        async autoApplyForBoot(state) {
            this.onDiscLoaded(state);
            if (!state || !state.supported) {
                void this.refreshPanel();
                return null;
            }
            try {
                const enabled = await this.getEnabledIds();
                if (!enabled.length) {
                    void this.refreshPanel();
                    return null;
                }
                const catalog = await this.catalogForDisc();
                const known = new Set(catalog.map((entry) => entry.id));
                const usable = enabled.filter((id) => known.has(id));
                if (!usable.length) {
                    void this.refreshPanel();
                    return null;
                }
                const report = await this.apply(usable);
                if (!report.ok) console.warn('[PsxPatcher] Auto-apply failed:', report.error);
                return report;
            } catch (error) {
                console.warn('[PsxPatcher] Auto-apply failed:', error.message);
                void this.refreshPanel();
                return { ok: false, error: error.message, lines: [] };
            }
        }

        async importLocalPatch(fileList) {
            const files = Array.from(fileList || []);
            if (!files.length) throw new Error('No patch files were selected.');
            const byPath = new Map();
            let manifestFile = null;
            let metadataFile = null;
            for (const file of files) {
                const relative = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
                byPath.set(relative, file);
                const lower = relative.toLowerCase();
                if (lower.endsWith('/patches.txt') || lower === 'patches.txt') manifestFile = file;
                if (lower.endsWith('/patch.json') || lower === 'patch.json') metadataFile = file;
            }
            if (!manifestFile) throw new Error('Select the patch folder that contains patches.txt.');
            const manifestText = await manifestFile.text();
            let metadata = null;
            if (metadataFile) {
                try {
                    metadata = JSON.parse(await metadataFile.text());
                } catch (error) {
                    throw new Error(`patch.json is not valid JSON: ${error.message}`);
                }
            }
            const manifest = parseManifest(manifestText, 'local');
            const root = manifestFile.webkitRelativePath
                ? manifestFile.webkitRelativePath.slice(0, -'patches.txt'.length).replace(/\/+$/, '')
                : '';
            const sources = {};
            const opSources = new Set((metadata && Array.isArray(metadata.files) ? metadata.files : []).map((op) => op.source));
            for (const replacement of manifest.replacements) opSources.add(replacement.source);
            for (const source of opSources) {
                if (!source) continue;
                const relative = root ? `${root}/${source}` : source;
                const file = byPath.get(relative) || byPath.get(source) || byPath.get(source.split('/').pop());
                if (!file) throw new Error(`The selected folder has no ${source}.`);
                sources[source] = new Uint8Array(await file.arrayBuffer());
            }
            const name = (metadata && metadata.name) || manifestFile.webkitRelativePath.split('/').slice(-2, -1)[0] || 'Local patch';
            const id = `local/${patchGameKey(name) || 'patch'}-${Date.now().toString(36)}`;
            const entry = {
                id,
                name,
                volume: (metadata && metadata.volume) || '',
                discs: (metadata && metadata.discs) || [],
                order: (metadata && metadata.order) || 0,
                requiresReboot: metadata ? metadata.requiresReboot !== false : true,
                manifestText,
                patchJson: metadata,
                local: true,
                sources,
                files: (metadata && metadata.files) || [],
            };
            const setter = setStored();
            if (!setter) throw new Error('IndexedDB is not available.');
            this._ensureGameKey();
            const key = `patches_local_${this.gameKey}`;
            const getter = getStored();
            const existing = getter ? await getter(key, STORE, SYSTEM_ID) : [];
            const list = Array.isArray(existing) ? existing : [];
            list.push(entry);
            await setter(key, list, STORE, SYSTEM_ID);
            this.localPatches = list;
            this.catalog = null;
            this.catalogPromise = null;
            return entry;
        }
    }

    global.PsxPatcher = new PsxPatcher();
    global.PsxPatchUtils = {
        patchGameKey,
        parseManifest,
        patchLibraryUrl,
        patchFileUrl,
    };

    /**
     * Console helper for the human test plan. Re-parses the current image and
     * reports the volume, layout, and file extents requested by the caller.
     */
    global.psxDiscReport = async function (fileNames = []) {
        const state = global.PsxDiscState;
        if (!state) return { error: 'No PlayStation disc is loaded.' };
        if (!state.supported) return { ...state };
        try {
            const disc = new global.PsxDiscIO(global.gameModule, state.imagePath);
            const iso = new global.PsxIso(disc);
            const files = {};
            for (const name of fileNames) {
                try {
                    const file = iso.lookup(name);
                    files[name] = { lba: file.lba, size: file.size };
                } catch (error) {
                    files[name] = null;
                }
            }
            return { ...state, volumeSpaceSectors: iso.volumeSpaceSectors, files };
        } catch (error) {
            return { ...state, error: error.message };
        }
    };

    /** Read a range from a file in the loaded disc image (console helper). */
    global.psxReadFile = function (path, offset, length) {
        const state = global.PsxDiscState;
        if (!state || !state.supported) throw new Error('No supported PlayStation disc is loaded.');
        const disc = new global.PsxDiscIO(global.gameModule, state.imagePath);
        const iso = new global.PsxIso(disc);
        const file = iso.lookup(path);
        return iso.readFileRange(file, offset, length);
    };
})(window);

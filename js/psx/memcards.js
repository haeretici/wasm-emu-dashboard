/**
 * Per-game PlayStation memory cards.
 *
 * The core keeps slot 1 in RAM and does not write it anywhere that survives
 * a reload. Slot 2 starts disabled. This page copies both images into
 * IndexedDB, puts them back when that game boots, and creates a blank slot 1
 * the first time a game has none.
 *
 * Discs of one game share a card. "Wild Arms 2 (USA) (Disc 1).cue" and
 * "(Disc 2)" use the same IndexedDB key. A card saved under the old
 * per-file name is reused and copied onto that shared key.
 */
const PSX_MCD_SIZE = 128 * 1024;
const PSX_MCD_GME_HEADER = 3904;
const PSX_MCD_VGS_HEADER = 64;
const PSX_MEMCARD_STORE = 'memcards';
const PSX_MEMCARD_FLUSH_MS = 1500;

function normalizePsxMemcardBytes(input) {
    if (input == null) return null;
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length === PSX_MCD_SIZE) return bytes;
    if (bytes.length === PSX_MCD_SIZE + PSX_MCD_GME_HEADER) {
        return bytes.subarray(PSX_MCD_GME_HEADER);
    }
    if (bytes.length === PSX_MCD_SIZE + PSX_MCD_VGS_HEADER) {
        return bytes.subarray(PSX_MCD_VGS_HEADER);
    }
    return null;
}

function hashPsxMemcard(bytes) {
    let hash = 2166136261;
    for (let i = 0; i < bytes.length; i += 1) {
        hash ^= bytes[i];
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function emptyMemcardSlot() {
    return { present: false, status: 'No card', error: false };
}

/**
 * Drop the disc number so multi-disc games share one card.
 * "Wild Arms 2 (USA) (Disc 1).cue" and "(Disc 2)" become the same name.
 */
function memcardGroupName(romName) {
    const name = String(romName || '');
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot) : '';
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const stripped = stem
        .replace(/\s*[([{\[]\s*(?:disc|cd|disk)\s*\d+(?:\s*of\s*\d+)?\s*[\])}\]]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return `${stripped || stem}${ext}`;
}

function parseMemcardKey(key) {
    if (typeof key !== 'string' || !key.startsWith('memcard:')) return null;
    const rest = key.slice('memcard:'.length);
    const split = rest.lastIndexOf(':');
    if (split <= 0) return null;
    const slot = Number(rest.slice(split + 1));
    if (slot !== 1 && slot !== 2) return null;
    return { rom: rest.slice(0, split), slot };
}

/** A directory frame of 0x51, 0x52, or 0x53 means the card holds a save. */
function memcardLooksUsed(bytes) {
    if (!bytes || bytes.length < 128 + 15 * 128) return false;
    for (let frame = 0; frame < 15; frame += 1) {
        const flag = bytes[128 + frame * 128];
        if (flag === 0x51 || flag === 0x52 || flag === 0x53) return true;
    }
    return false;
}

/**
 * Prefer a card that actually has saves. A blank card created the first time
 * another disc booted must not hide the card the player already filled.
 */
function chooseSharedMemcard(romName, candidates) {
    const group = memcardGroupName(romName);
    const matching = (candidates || []).filter((candidate) =>
        candidate
        && candidate.bytes
        && candidate.bytes.length === PSX_MCD_SIZE
        && memcardGroupName(candidate.rom) === group
    );
    const used = matching.filter((candidate) => memcardLooksUsed(candidate.bytes));
    const pool = used.length > 0 ? used : matching;
    return pool.find((candidate) => candidate.rom === romName) || pool[0] || null;
}

const PsxMemcards = {
    MCD_SIZE: PSX_MCD_SIZE,
    normalize: normalizePsxMemcardBytes,

    boundRom: null,
    slots: { 1: emptyMemcardSlot(), 2: emptyMemcardSlot() },
    _hash: { 1: null, 2: null },
    // Bumped when a slot is removed so a save already in the queue cannot recreate it.
    _slotGen: { 1: 0, 2: 0 },
    _pending: null,
    _queue: Promise.resolve(),
    _flushTimer: 0,
    _mounted: false,

    key(romName, slot) {
        return `memcard:${memcardGroupName(romName)}:${slot}`;
    },

    mount() {
        if (this._mounted) return;
        const panel = document.getElementById('memcardPanel');
        if (!panel) return;
        this._mounted = true;

        panel.addEventListener('click', (event) => {
            const slotRoot = event.target.closest('[data-memcard-slot]');
            if (!slotRoot) return;
            const slot = Number(slotRoot.getAttribute('data-memcard-slot'));
            if (event.target.closest('[data-memcard-drop]')) this.pick(slot);
            else if (event.target.closest('[data-memcard-create]')) void this.create(slot);
            else if (event.target.closest('[data-memcard-download]')) this.download(slot);
            else if (event.target.closest('[data-memcard-remove]')) void this.remove(slot);
        });

        panel.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            const drop = event.target.closest('[data-memcard-drop]');
            if (!drop) return;
            event.preventDefault();
            const slotRoot = drop.closest('[data-memcard-slot]');
            this.pick(Number(slotRoot.getAttribute('data-memcard-slot')));
        });

        panel.querySelectorAll('[data-memcard-file]').forEach((input) => {
            input.addEventListener('change', () => {
                const file = input.files && input.files[0];
                input.value = '';
                if (!file) return;
                const slot = Number(input.getAttribute('data-memcard-file'));
                void this.importFile(slot, file);
            });
        });

        panel.querySelectorAll('[data-memcard-drop]').forEach((zone) => {
            this._bindDropZone(zone);
        });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') this.captureRunningGame();
        });
        window.addEventListener('pagehide', () => this.captureRunningGame());

        this._flushTimer = window.setInterval(() => {
            this.captureRunningGame();
        }, PSX_MEMCARD_FLUSH_MS);

        this.render();
    },

    _bindDropZone(zone) {
        const allow = (event) => {
            if (!event.dataTransfer?.types?.includes('Files')) return false;
            event.preventDefault();
            event.stopPropagation();
            return true;
        };

        zone.addEventListener('dragenter', (event) => {
            if (!allow(event) || zone.classList.contains('is-disabled')) return;
            zone.classList.add('is-dragover');
        });
        zone.addEventListener('dragover', (event) => {
            if (!allow(event) || zone.classList.contains('is-disabled')) return;
            zone.classList.add('is-dragover');
            event.dataTransfer.dropEffect = 'copy';
        });
        zone.addEventListener('dragleave', (event) => {
            if (zone.contains(event.relatedTarget)) return;
            zone.classList.remove('is-dragover');
        });
        zone.addEventListener('drop', (event) => {
            if (!allow(event)) return;
            zone.classList.remove('is-dragover');
            if (zone.classList.contains('is-disabled')) return;
            const file = event.dataTransfer?.files?.[0];
            if (!file) return;
            const slot = Number(zone.closest('[data-memcard-slot]').getAttribute('data-memcard-slot'));
            void this.importFile(slot, file);
        });
    },

    async prepareForRom(romName) {
        const slot1 = await this._readSlot(romName, 1);
        const slot2 = await this._readSlot(romName, 2);
        this._pending = { romName, slot1, slot2 };
    },

    /**
     * Copy the running game's cards out before load_disc replaces them.
     * Call this synchronously, with no await between it and load_disc.
     * Returns the images so a reload of the same game does not restore
     * the older IndexedDB copy read in prepareForRom.
     */
    captureRunningGame() {
        const rom = this.boundRom;
        const mod = this._module();
        if (!rom || !mod) return null;

        const slots = { 1: null, 2: null };
        for (const slot of [1, 2]) {
            if (mod._memcard_is_enabled(slot) !== 1) continue;
            const bytes = this._readLive(slot);
            if (!bytes) continue;
            slots[slot] = bytes;
            const hash = hashPsxMemcard(bytes);
            if (hash === this._hash[slot]) continue;
            this._persistSlot(rom, slot, bytes, hash);
        }
        return { rom, slots };
    },

    useCaptured(snapshot) {
        if (!snapshot || !this._pending) return;
        const sameCard = snapshot.rom === this._pending.romName
            || memcardGroupName(snapshot.rom) === memcardGroupName(this._pending.romName);
        if (!sameCard) return;
        if (snapshot.slots[1]) this._pending.slot1 = snapshot.slots[1];
        // Null means the slot is disabled. Do not revive a card whose delete
        // is still waiting in the IndexedDB queue.
        this._pending.slot2 = snapshot.slots[2];
    },

    attachAfterLoad(romName) {
        const pending = this._pending && this._pending.romName === romName
            ? this._pending
            : { romName, slot1: null, slot2: null };
        this._pending = null;
        this._apply(romName, pending);
    },

    _apply(romName, stored) {
        const mod = this._module();
        if (!mod) return;

        this.boundRom = romName;
        this._hash[1] = null;
        this._hash[2] = null;

        if (stored.slot1 && this._writeLive(1, stored.slot1)) {
            this._hash[1] = hashPsxMemcard(stored.slot1);
            this.slots[1] = { present: true, status: 'Saved for this game', error: false };
        } else {
            mod._format_memcard(1);
            const bytes = this._readLive(1);
            this.slots[1] = { present: true, status: 'New card', error: false };
            if (bytes) {
                const hash = hashPsxMemcard(bytes);
                void this._persistSlot(romName, 1, bytes, hash).then(() => {
                    if (this.boundRom === romName && this.slots[1].status === 'New card') {
                        this.slots[1].status = 'Saved for this game';
                        this.render();
                    }
                }).catch(() => {
                    if (this.boundRom === romName) {
                        this._setStatus(1, 'New card, but saving it failed', true);
                    }
                });
            }
        }

        if (stored.slot2 && this._writeLive(2, stored.slot2)) {
            this._hash[2] = hashPsxMemcard(stored.slot2);
            this.slots[2] = { present: true, status: 'Saved for this game', error: false };
        } else {
            mod._disable_memcard(2);
            this._hash[2] = null;
            this.slots[2] = emptyMemcardSlot();
        }

        this.render();
    },

    pick(slot) {
        if (!this.boundRom) return;
        const input = document.querySelector(`[data-memcard-file="${slot}"]`);
        if (input) input.click();
    },

    async importFile(slot, file) {
        const rom = this.boundRom;
        if (!rom) return;
        let raw;
        try {
            raw = new Uint8Array(await file.arrayBuffer());
        } catch (err) {
            console.error('Memory card read failed.', err);
            this._setStatus(slot, 'Could not read that file', true);
            return;
        }

        if (this.boundRom !== rom) return;

        const normalized = normalizePsxMemcardBytes(raw);
        if (!normalized) {
            this._setStatus(slot, 'Use a 128 KiB card (.mcr, .mcd, .gme, .mem)', true);
            return;
        }

        const copy = new Uint8Array(normalized);
        if (!this._writeLive(slot, copy)) {
            this._setStatus(slot, 'The core rejected that card', true);
            return;
        }

        this.slots[slot] = { present: true, status: 'Imported', error: false };
        this.render();
        try {
            await this._persistSlot(rom, slot, copy, hashPsxMemcard(copy));
        } catch (err) {
            console.error('Memory card import failed.', err);
            this._setStatus(slot, 'Imported, but saving it failed', true);
            return;
        }
        if (this.slots[slot].status === 'Imported') {
            this.slots[slot].status = 'Saved for this game';
            this.render();
        }
    },

    async create(slot) {
        if (!this.boundRom || this.slots[slot].present) return;
        const mod = this._module();
        if (!mod || mod._format_memcard(slot) !== 1) {
            this._setStatus(slot, 'Could not create a card', true);
            return;
        }
        const bytes = this._readLive(slot);
        if (!bytes) {
            this._setStatus(slot, 'Could not read the new card', true);
            return;
        }
        this.slots[slot] = { present: true, status: 'New card', error: false };
        this.render();
        try {
            await this._persistSlot(this.boundRom, slot, bytes, hashPsxMemcard(bytes));
        } catch (err) {
            console.error('Memory card create failed.', err);
            this._setStatus(slot, 'Created, but saving it failed', true);
            return;
        }
        if (this.boundRom && this.slots[slot].status === 'New card') {
            this.slots[slot].status = 'Saved for this game';
            this.render();
        }
    },

    async remove(slot) {
        if (slot !== 2 || !this.boundRom || !this.slots[2].present) return;
        const mod = this._module();
        const rom = this.boundRom;
        if (!mod || mod._disable_memcard(2) !== 1) return;
        this._slotGen[2] += 1;
        this._hash[2] = null;
        this.slots[2] = emptyMemcardSlot();
        this.render();
        await this._deleteSlotKeys(rom, 2);
    },

    download(slot) {
        if (!this.boundRom || !this.slots[slot].present) return;
        const bytes = this._readLive(slot);
        if (!bytes) return;
        const blob = new Blob([bytes], { type: 'application/octet-stream' });
        const link = document.createElement('a');
        const base = String(this.boundRom).replace(/\.[^.]+$/, '') || 'memcard';
        link.href = URL.createObjectURL(blob);
        link.download = `${base}.slot${slot}.mcr`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },

    render() {
        const label = document.getElementById('memcardGameLabel');
        if (label) {
            label.textContent = this.boundRom
                ? `Game: ${this.boundRom}`
                : 'Load a game to use memory cards';
        }

        for (const slot of [1, 2]) {
            const root = document.querySelector(`[data-memcard-slot="${slot}"]`);
            if (!root) continue;
            const state = this.slots[slot];
            const status = root.querySelector('[data-memcard-status]');
            if (status) {
                status.textContent = state.status;
                status.classList.toggle('text-danger', !!state.error);
                status.classList.toggle('text-muted', !state.error);
            }
            const drop = root.querySelector('[data-memcard-drop]');
            if (drop) {
                drop.classList.toggle('is-disabled', !this.boundRom);
                drop.setAttribute('aria-disabled', this.boundRom ? 'false' : 'true');
            }
            const create = root.querySelector('[data-memcard-create]');
            if (create) create.classList.toggle('d-none', !this.boundRom || state.present);
            const download = root.querySelector('[data-memcard-download]');
            if (download) download.classList.toggle('d-none', !state.present);
            const remove = root.querySelector('[data-memcard-remove]');
            if (remove) remove.classList.toggle('d-none', !(slot === 2 && state.present));
        }
    },

    _setStatus(slot, status, error) {
        this.slots[slot].status = status;
        this.slots[slot].error = !!error;
        this.render();
    },

    _module() {
        const mod = typeof gameModule !== 'undefined' ? gameModule : null;
        if (!mod || typeof mod._get_memcard_ptr !== 'function') return null;
        return mod;
    },

    _readLive(slot) {
        const mod = this._module();
        if (!mod) return null;
        const ptr = mod._get_memcard_ptr(slot) >>> 0;
        const size = mod._get_memcard_size() >>> 0;
        if (!ptr || size !== PSX_MCD_SIZE || !mod.HEAPU8) return null;
        return new Uint8Array(mod.HEAPU8.subarray(ptr, ptr + size));
    },

    _writeLive(slot, bytes) {
        const mod = this._module();
        if (!mod || !bytes || bytes.length !== PSX_MCD_SIZE) return false;
        const ptr = mod._my_malloc(bytes.length);
        if (!ptr) return false;
        try {
            mod.HEAPU8.set(bytes, ptr);
            return mod._load_memcard(slot, ptr, bytes.length) === 1;
        } finally {
            mod._my_free(ptr);
        }
    },

    async _readSlot(romName, slot) {
        if (!romName || typeof idbGet !== 'function') return null;
        const candidates = [];
        const push = async (rom, value) => {
            const bytes = await this._storedBytes(value);
            if (!bytes || bytes.length !== PSX_MCD_SIZE) return;
            candidates.push({ rom, bytes });
        };

        await push(memcardGroupName(romName), await idbGet(this.key(romName, slot), PSX_MEMCARD_STORE, 'psx'));
        if (memcardGroupName(romName) !== romName) {
            await push(romName, await idbGet(`memcard:${romName}:${slot}`, PSX_MEMCARD_STORE, 'psx'));
        }
        if (typeof idbGetAllEntries === 'function') {
            const entries = await idbGetAllEntries(PSX_MEMCARD_STORE, 'psx');
            for (const [storedKey, value] of Object.entries(entries)) {
                const parsed = parseMemcardKey(storedKey);
                if (!parsed || parsed.slot !== slot) continue;
                if (memcardGroupName(parsed.rom) !== memcardGroupName(romName)) continue;
                await push(parsed.rom, value);
            }
        }

        const chosen = chooseSharedMemcard(romName, candidates);
        if (!chosen) return null;
        if (chosen.rom !== memcardGroupName(romName)) {
            await this._copyToGroup(romName, slot, chosen.bytes);
        }
        return chosen.bytes;
    },

    _copyToGroup(romName, slot, bytes) {
        return this._enqueue(async () => {
            if (typeof idbSet !== 'function') return;
            await idbSet(this.key(romName, slot), bytes, PSX_MEMCARD_STORE, 'psx');
        });
    },

    async _deleteSlotKeys(rom, slot) {
        await this._enqueue(async () => {
            if (typeof idbDelete !== 'function') return;
            const group = memcardGroupName(rom);
            await idbDelete(this.key(rom, slot), PSX_MEMCARD_STORE, 'psx');
            if (typeof idbGetAllEntries !== 'function') {
                await idbDelete(`memcard:${rom}:${slot}`, PSX_MEMCARD_STORE, 'psx');
                return;
            }
            const entries = await idbGetAllEntries(PSX_MEMCARD_STORE, 'psx');
            for (const storedKey of Object.keys(entries)) {
                const parsed = parseMemcardKey(storedKey);
                if (!parsed || parsed.slot !== slot) continue;
                if (memcardGroupName(parsed.rom) !== group) continue;
                await idbDelete(storedKey, PSX_MEMCARD_STORE, 'psx');
            }
        });
    },

    async _storedBytes(value) {
        if (!value) return null;
        if (value instanceof Uint8Array) return value;
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (typeof Blob !== 'undefined' && value instanceof Blob) {
            return new Uint8Array(await value.arrayBuffer());
        }
        return null;
    },

    _persistSlot(rom, slot, bytes, hash) {
        const previous = this._hash[slot];
        const gen = this._slotGen[slot];
        this._hash[slot] = hash;
        return this._enqueue(async () => {
            if (this._slotGen[slot] !== gen) return;
            if (typeof idbSet !== 'function') {
                throw new Error('IndexedDB is not available');
            }
            await idbSet(this.key(rom, slot), bytes, PSX_MEMCARD_STORE, 'psx');
        }).catch((err) => {
            console.error('Memory card save failed.', err);
            if (this.boundRom === rom && this._hash[slot] === hash) {
                this._hash[slot] = previous;
            }
            throw err;
        });
    },

    _enqueue(task) {
        const run = this._queue.then(task, task);
        this._queue = run.then(() => undefined, () => undefined);
        return run;
    },
};

PsxMemcards.groupName = memcardGroupName;
PsxMemcards.chooseShared = chooseSharedMemcard;

const psxMemcardGlobal = typeof window !== 'undefined' ? window : globalThis;
psxMemcardGlobal.PsxMemcards = PsxMemcards;

if (typeof module !== 'undefined' && module.exports) {
    module.exports = PsxMemcards;
}

if (typeof document !== 'undefined') {
    const bootPsxMemcardUi = () => {
        if (typeof getPageSystemId === 'function' && getPageSystemId() !== 'psx') return;
        PsxMemcards.mount();
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootPsxMemcardUi);
    } else {
        bootPsxMemcardUi();
    }
}

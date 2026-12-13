// Database Configuration
const STORE_NAME = "savestates";
const PICTURE_STORE_NAME = "pictures";
const MAX_SLOTS = 10;
const AUTO_INCREMENT_STORAGE_KEY = 'romdashboard.saveStateAutoIncrement';

async function gzipCompress(data) {
    const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gzipDecompress(data) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

function captureCanvasPicture() {
    const canvas = typeof getGameCanvas === 'function'
        ? getGameCanvas()
        : document.getElementById('gameCanvas');
    if (!canvas) return Promise.resolve(null);

    return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
}

function isSaveStateAutoIncrementEnabled() {
    return localStorage.getItem(AUTO_INCREMENT_STORAGE_KEY) !== 'false';
}

function setSaveStateAutoIncrementEnabled(enabled) {
    localStorage.setItem(AUTO_INCREMENT_STORAGE_KEY, enabled ? 'true' : 'false');
}

function savestateMetaKey(romName) {
    return `meta_${romName}`;
}

function savestateSlotKey(romName, slot) {
    return `state_${romName}_slot_${slot}`;
}

function getCurrentRomName() {
    if (typeof currentRomName !== 'undefined' && currentRomName) {
        return currentRomName;
    }
    return null;
}

function normalizeSavestateMeta(meta) {
    const normalized = (meta && typeof meta === 'object')
        ? { ...meta }
        : { currentSlot: -1, hasSaves: false };

    if (typeof normalized.currentSlot !== 'number' || !Number.isFinite(normalized.currentSlot)) {
        normalized.currentSlot = -1;
    }
    if (normalized.currentSlot < -1 || normalized.currentSlot >= MAX_SLOTS) {
        normalized.currentSlot = -1;
    }

    normalized.hasSaves = !!normalized.hasSaves;

    if (!normalized.slots || typeof normalized.slots !== 'object' || Array.isArray(normalized.slots)) {
        normalized.slots = {};
    } else {
        normalized.slots = { ...normalized.slots };
    }

    return normalized;
}

async function getSavestateMeta(romName) {
    return normalizeSavestateMeta(await idbGet(savestateMetaKey(romName)));
}

function nextAutoIncrementSlot(currentSlot) {
    const next = currentSlot + 1;
    return next >= MAX_SLOTS ? 0 : next;
}

function resolveSaveSlot(meta, autoIncrement) {
    // currentSlot -1 means no slot has been chosen yet. The dropdown shows slot 0
    // without persisting, so the first auto-increment save still lands on slot 0.
    if (autoIncrement) {
        return nextAutoIncrementSlot(meta.currentSlot);
    }
    return meta.currentSlot >= 0 ? meta.currentSlot : 0;
}

async function listOccupiedSlots(romName) {
    const results = await Promise.all(
        Array.from({ length: MAX_SLOTS }, (_, slot) =>
            idbGet(savestateSlotKey(romName, slot)).then((data) => (data instanceof Blob ? slot : null))
        )
    );
    return new Set(results.filter((slot) => slot !== null));
}

function slotOptionLabel(slot, { occupied, isCurrent, willOverwrite }) {
    let label = `Slot ${slot}`;
    label += occupied ? ' ●' : ' (empty)';
    if (isCurrent) label += ' (current)';
    if (willOverwrite) label += ' (will overwrite)';
    return label;
}

function populateSlotSelect(select, occupiedSlots, currentSlot, willOverwriteSlot) {
    const displaySlot = currentSlot >= 0 ? currentSlot : 0;

    select.innerHTML = '';
    for (let slot = 0; slot < MAX_SLOTS; slot++) {
        const option = document.createElement('option');
        option.value = String(slot);
        option.textContent = slotOptionLabel(slot, {
            occupied: occupiedSlots.has(slot),
            isCurrent: currentSlot >= 0 && slot === currentSlot,
            willOverwrite: willOverwriteSlot === slot
        });
        select.appendChild(option);
    }

    select.value = String(displaySlot);
}

async function refreshSaveStateSlotUi() {
    const select = document.getElementById('saveStateSlotSelect');
    const loadBtn = document.getElementById('btnLoad');
    const romName = getCurrentRomName();
    const occupiedSlots = new Set();
    let currentSlot = -1;
    let canUseSlots = false;

    if (romName) {
        try {
            const meta = await getSavestateMeta(romName);
            const occupied = await listOccupiedSlots(romName);
            occupied.forEach((slot) => occupiedSlots.add(slot));
            currentSlot = meta.currentSlot;
            canUseSlots = true;
        } catch (e) {
            console.error('Error verifying save states during boot', e);
        }
    }

    const autoIncrement = isSaveStateAutoIncrementEnabled();
    const nextWriteSlot = resolveSaveSlot({ currentSlot }, autoIncrement);
    const willOverwriteSlot = (autoIncrement && occupiedSlots.has(nextWriteSlot))
        ? nextWriteSlot
        : -1;

    if (select) {
        populateSlotSelect(select, occupiedSlots, currentSlot, willOverwriteSlot);
        select.disabled = !canUseSlots;
    }

    if (loadBtn) {
        const selectedSlot = select ? Number(select.value) : currentSlot;
        loadBtn.disabled = !occupiedSlots.has(selectedSlot);
    }
}

async function persistActiveSlot(slot) {
    const romName = getCurrentRomName();
    if (!romName) return;

    const meta = await getSavestateMeta(romName);
    meta.currentSlot = slot;
    await idbSet(savestateMetaKey(romName), meta);
}

async function onSaveStateSlotChange(event) {
    const slot = Number(event.target.value);
    if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_SLOTS) return;

    try {
        await persistActiveSlot(slot);
        await refreshSaveStateSlotUi();
    } catch (e) {
        console.error('Failed to update the active save slot.', e);
    }
}

function initSaveStateControls() {
    const autoIncrementToggle = document.getElementById('settingSaveStateAutoIncrement');
    if (autoIncrementToggle) {
        autoIncrementToggle.checked = isSaveStateAutoIncrementEnabled();
        autoIncrementToggle.addEventListener('change', () => {
            setSaveStateAutoIncrementEnabled(autoIncrementToggle.checked);
            refreshSaveStateSlotUi();
        });
    }

    const select = document.getElementById('saveStateSlotSelect');
    if (select) {
        select.addEventListener('change', onSaveStateSlotChange);
    }

    refreshSaveStateSlotUi();
}

function downloadState() {
    if (!isLoaded || !gameModule) {
        alert("No emulator state available.");
        return;
    }

    const instancePtr = gameModule._save_state();
    const structSize = gameModule._get_save_state_size();

    if (instancePtr === 0) {
        alert("Emulator core reference address invalid.");
        return;
    }

    const memorySnapshot = new Uint8Array(gameModule.HEAPU8.buffer, instancePtr, structSize);
    const stateData = new Uint8Array(memorySnapshot);

    const blob = new Blob([stateData], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;

    let filename = 'emulator.state';
    if (typeof currentRomName !== 'undefined' && currentRomName) {
        const dotIndex = currentRomName.lastIndexOf('.');
        const baseName = dotIndex === -1 ? currentRomName : currentRomName.substring(0, dotIndex);
        filename = `${baseName}.state`;
    }

    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

async function applyLoadedState(savedStateBlob) {
    const savedStateBuffer = await gzipDecompress(await savedStateBlob.arrayBuffer());
    const expectedSize = gameModule._get_save_state_size();

    if (savedStateBuffer.length !== expectedSize) {
        console.error(`Save state size mismatch! Expected ${expectedSize} bytes, got ${savedStateBuffer.length}.`);
        return false;
    }

    const tempBufferPtr = gameModule._my_malloc(expectedSize);
    if (!tempBufferPtr) {
        console.error("Failed to allocate temporary buffer in WebAssembly memory heap.");
        return false;
    }

    try {
        gameModule.HEAPU8.set(savedStateBuffer, tempBufferPtr);
        const success = gameModule._load_state(tempBufferPtr, expectedSize);
        return !!success;
    } catch (error) {
        console.error("An error occurred while loading state:", error);
        return false;
    } finally {
        gameModule._my_free(tempBufferPtr);
    }
}

function readSelectedSlot() {
    const select = document.getElementById('saveStateSlotSelect');
    if (select && !select.disabled && select.value !== '') {
        const fromSelect = Number(select.value);
        if (Number.isInteger(fromSelect) && fromSelect >= 0 && fromSelect < MAX_SLOTS) {
            return fromSelect;
        }
    }
    return null;
}

async function saveState() {
    if (!isLoaded || !gameModule || !currentRomName) return;

    const instancePtr = gameModule._save_state();
    const structSize = gameModule._get_save_state_size();

    if (instancePtr === 0) {
        console.error("Emulator core reference address invalid.");
        return;
    }

    const memorySnapshot = new Uint8Array(gameModule.HEAPU8.buffer, instancePtr, structSize);

    const compressedData = await gzipCompress(new Uint8Array(memorySnapshot));
    const dataToSave = new Blob([compressedData], { type: 'application/gzip' });

    try {
        const metaKey = savestateMetaKey(currentRomName);
        const meta = await getSavestateMeta(currentRomName);
        const slot = resolveSaveSlot(meta, isSaveStateAutoIncrementEnabled());

        meta.currentSlot = slot;
        meta.hasSaves = true;
        meta.slots[slot] = { savedAt: Date.now() };

        const stateKey = savestateSlotKey(currentRomName, slot);
        await idbSet(stateKey, dataToSave);
        await idbSet(metaKey, meta);

        const pictureBlob = await captureCanvasPicture();
        if (pictureBlob) {
            await idbSet(currentRomName, pictureBlob, PICTURE_STORE_NAME);
        }

        console.log(`Saved state to IndexedDB Slot ${slot} for [${currentRomName}]!`);
        await refreshSaveStateSlotUi();
    } catch (e) {
        console.error("Failed to write to IndexedDB.", e);
    }
}

async function loadState() {
    if (!isLoaded || !gameModule || !currentRomName) return;

    try {
        const meta = await getSavestateMeta(currentRomName);
        const selectedSlot = readSelectedSlot();
        const slotToLoad = selectedSlot !== null ? selectedSlot : meta.currentSlot;

        if (slotToLoad < 0) {
            console.warn(`No save states exist for [${currentRomName}]`);
            return;
        }

        const savedStateBlob = await idbGet(savestateSlotKey(currentRomName, slotToLoad));

        if (!(savedStateBlob instanceof Blob)) {
            console.error(`Slot ${slotToLoad} missing or corrupted!`);
            return;
        }

        const success = await applyLoadedState(savedStateBlob);
        if (success) {
            if (meta.currentSlot !== slotToLoad) {
                meta.currentSlot = slotToLoad;
                await idbSet(savestateMetaKey(currentRomName), meta);
                await refreshSaveStateSlotUi();
            }
            console.log(`Loaded state from IndexedDB Slot ${slotToLoad} for [${currentRomName}]!`);
        }

        return success;
    } catch (e) {
        console.error("Failed to read from IndexedDB.", e);
    }
}

async function eraseCurrentGameSaveStates() {
    const romName = getCurrentRomName();
    if (!romName) {
        alert("Load a game before erasing its save states.");
        return;
    }

    if (!confirm(`Erase every save state for [${romName}]?`)) return;

    try {
        for (let slot = 0; slot < MAX_SLOTS; slot++) {
            await idbDelete(savestateSlotKey(romName, slot));
        }
        await idbDelete(savestateMetaKey(romName));
        console.log(`Erased save states for [${romName}].`);
        await refreshSaveStateSlotUi();
    } catch (e) {
        console.error("Failed to erase save states.", e);
        alert("Failed to erase save states.");
    }
}

async function updateLoadButtonState() {
    if (getCurrentRomName() && typeof updateInputProfile === 'function') {
        await updateInputProfile(currentRomName);
    }

    await refreshSaveStateSlotUi();
}

document.addEventListener('DOMContentLoaded', initSaveStateControls);

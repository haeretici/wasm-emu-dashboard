/**
 * PlayStation runtime. Disc bytes are written into the core MEMFS because
 * cue sheets name their bin tracks, which a single heap pointer cannot.
 * The core refuses to boot unless the bundled OpenBIOS image loaded.
 */
const PSX_SAMPLE_RATE = 44100;

// core.data is the OpenBIOS package. Emscripten fetches it from the page
// directory unless locateFile points at this script's directory.
const PSX_ASSET_BASE = new URL(
    './',
    (document.currentScript && document.currentScript.src) || new URL('js/psx/app.js', window.location.href).href
);

function createPsxPageModule() {
    return createPsxModule({
        locateFile(file) {
            return new URL(file, PSX_ASSET_BASE).href;
        },
    });
}

function psxDiscPath(name) {
    const safe = String(name || 'game.bin').replace(/[/\\]/g, '_');
    return '/disc/' + safe;
}

async function loadPsxBuffer(romBuffer) {
    const FS = gameModule.FS;
    const romName = currentRomName || 'game.bin';
    const path = psxDiscPath(romName);

    if (window.PsxMemcards) {
        await window.PsxMemcards.prepareForRom(romName);
    }

    try { FS.mkdir('/disc'); } catch (e) { /* already present */ }
    try { FS.unlink(path); } catch (e) { /* first write */ }
    FS.writeFile(path, new Uint8Array(romBuffer));

    // Snapshot after every await. The running game can still save during
    // the IndexedDB read above, and load_disc keeps the previous card image.
    if (window.PsxMemcards) {
        const captured = window.PsxMemcards.captureRunningGame();
        window.PsxMemcards.useCaptured(captured);
    }

    const ok = gameModule.ccall('load_disc', 'number', ['string'], [path]);
    if (!ok) {
        console.error('PlayStation core rejected the disc. OpenBIOS is required.');
        return false;
    }
    if (window.PsxMemcards) {
        window.PsxMemcards.attachAfterLoad(romName);
    }
    const label = gameModule.ccall('get_bios_label', 'string', [], []);
    console.log('PlayStation BIOS:', label);
    return true;
}

/**
 * Write every selected track, then boot the cue (or the single image).
 * Companion bins stay in MEMFS for this session only.
 */
async function importPsxDiscFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length || !gameModule || !gameModule.FS) return false;

    const rank = ['.cue', '.m3u', '.ccd', '.pbp', '.chd', '.img', '.iso', '.exe', '.bin'];
    const FS = gameModule.FS;
    let boot = null;

    try { FS.mkdir('/disc'); } catch (e) { /* already present */ }

    for (const file of files) {
        const safe = file.name.replace(/[/\\]/g, '_');
        const data = new Uint8Array(await readFileToArrayBuffer(file));
        const path = '/disc/' + safe;
        try { FS.unlink(path); } catch (e) { /* first write */ }
        FS.writeFile(path, data);

        const score = rank.indexOf(getRomFileExtension(safe));
        if (score !== -1 && (!boot || score < boot.score)) {
            boot = { name: safe, score, data };
        }
    }

    if (!boot) {
        alert('No PlayStation disc image in that selection.');
        return false;
    }

    currentRomName = boot.name;
    const copy = boot.data.buffer.slice(boot.data.byteOffset, boot.data.byteOffset + boot.data.byteLength);
    await loadRomBuffer(copy);
    return true;
}

window.importPsxDiscFiles = importPsxDiscFiles;

EmulatorRuntime.configure({
    factory: createPsxPageModule,
    sampleRate: PSX_SAMPLE_RATE,
    keepRomPtr: false,
    loadContent: loadPsxBuffer,
});

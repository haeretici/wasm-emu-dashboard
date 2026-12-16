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

/** First FILE line of a cue sheet, reduced to the MEMFS basename. */
function psxCueImageName(cueText) {
    for (const line of String(cueText || '').split(/\r?\n/)) {
        const match = line.trim().match(/^FILE\s+(?:"([^"]+)"|(\S+))/i);
        if (match) {
            const name = match[1] || match[2] || '';
            return name.split(/[/\\]/).pop();
        }
    }
    return '';
}

/**
 * Resolve the data image inside /disc and describe it for the patcher.
 * A cue names its bin; a raw .bin/.iso is the image itself. Cooked ISO and
 * raw Mode 2 are supported; .chd/.pbp stay on the offline rebuild path.
 */
function resolvePsxDiscState(bootPath, romName) {
    const state = {
        bootPath,
        romName,
        imagePath: '',
        layout: '',
        imageSize: 0,
        volumeLabel: '',
        supported: false,
        reason: '',
    };
    const FS = gameModule && gameModule.FS;
    if (!FS) {
        state.reason = 'The PlayStation core is not loaded.';
        return state;
    }

    const extension = (String(romName).match(/\.[^.]+$/) || [''])[0].toLowerCase();
    if (extension === '.cue') {
        let text = '';
        try {
            text = new TextDecoder().decode(FS.readFile(bootPath));
        } catch (error) {
            state.reason = 'Could not read the cue sheet from MEMFS.';
            return state;
        }
        const imageName = psxCueImageName(text);
        if (!imageName) {
            state.reason = 'The cue sheet has no FILE line.';
            return state;
        }
        state.imagePath = psxDiscPath(imageName);
    } else if (extension === '.bin' || extension === '.iso' || extension === '.img') {
        state.imagePath = bootPath;
    } else {
        state.reason = 'Disc patches need a raw .cue/.bin or a .iso image.';
        return state;
    }

    try {
        const disc = new PsxDiscIO(gameModule, state.imagePath);
        state.layout = disc.layout;
        state.imageSize = disc.size;
        state.volumeLabel = disc.volumeLabel();
        state.supported = true;
    } catch (error) {
        state.reason = error.message;
    }
    return state;
}

/**
 * Reboot the loaded disc in place. The bin must not be rewritten here: the
 * patcher has already changed it in MEMFS and load_disc() reopens that file.
 */
async function psxRebootDisc() {
    const state = window.PsxDiscState;
    if (!state || !state.bootPath || !state.imagePath) return false;

    if (window.PsxMemcards) {
        await window.PsxMemcards.prepareForRom(state.romName);
    }
    if (window.PsxMemcards) {
        const captured = window.PsxMemcards.captureRunningGame();
        window.PsxMemcards.useCaptured(captured);
    }

    const ok = gameModule.ccall('load_disc', 'number', ['string'], [state.bootPath]);
    if (!ok) {
        console.error('PlayStation core rejected the disc during reboot.');
        return false;
    }
    if (window.PsxMemcards) {
        window.PsxMemcards.attachAfterLoad(state.romName);
    }
    return true;
}

window.psxRebootDisc = psxRebootDisc;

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

    const previousDisc = window.PsxDiscState;
    const discState = resolvePsxDiscState(path, romName);
    window.PsxDiscState = discState;

    if (window.PsxPatcher) {
        // A cue reload keeps the patched bin in MEMFS. A raw image write or a
        // new companion path means the pristine bytes are present again.
        const imageWasRewritten = !previousDisc
            || previousDisc.imagePath !== discState.imagePath
            || discState.imagePath === path;
        if (!imageWasRewritten && window.PsxPatcher.hasAppliedPatches()) {
            window.PsxPatcher.keepAppliedForBoot(discState);
        } else {
            await window.PsxPatcher.autoApplyForBoot(discState);
        }
    }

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

    if (window.PsxPatcher) window.PsxPatcher.resetForNewDisc();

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

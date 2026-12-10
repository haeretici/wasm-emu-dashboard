/**
 * Emulation speed presets, matching DuckStation's percent list.
 * Normal speed drives the frame clock. Fast forward and turbo replace it
 * while their hotkeys are held; turbo wins when both are held.
 */
const SPEED_PRESETS = [0, 10, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];

const SPEED_DEFAULTS = {
    emulation: 100,
    fastForward: 300,
    turbo: 450
};

const SPEED_STORAGE_KEYS = {
    emulation: 'romdashboard.emulationSpeed',
    fastForward: 'romdashboard.fastForwardSpeed',
    turbo: 'romdashboard.turboSpeed'
};

const SPEED_SELECT_IDS = {
    emulation: 'settingEmulationSpeed',
    fastForward: 'settingFastForwardSpeed',
    turbo: 'settingTurboSpeed'
};

/** 0 is Unlimited. A missing value keeps the fallback. Any other number must be one of SPEED_PRESETS. */
function normalizeSpeedPercent(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    const rounded = Math.round(n);
    if (SPEED_PRESETS.indexOf(rounded) === -1) return fallback;
    return rounded;
}

function speedOptionLabel(percent) {
    if (percent === 0) return 'Unlimited';
    if (percent === 100) return '100% (Normal Speed)';
    return percent + '%';
}

function readStoredSpeed(kind) {
    try {
        return normalizeSpeedPercent(localStorage.getItem(SPEED_STORAGE_KEYS[kind]), SPEED_DEFAULTS[kind]);
    } catch (e) {
        return SPEED_DEFAULTS[kind];
    }
}

function writeStoredSpeed(kind, percent) {
    try {
        localStorage.setItem(SPEED_STORAGE_KEYS[kind], String(percent));
    } catch (e) {
        /* private mode and disabled storage still keep the in-memory value */
    }
}

const SpeedSettings = {
    emulation: SPEED_DEFAULTS.emulation,
    fastForward: SPEED_DEFAULTS.fastForward,
    turbo: SPEED_DEFAULTS.turbo,

    getEmulationPercent() {
        return this.emulation;
    },

    getFastForwardPercent() {
        return this.fastForward;
    },

    getTurboPercent() {
        return this.turbo;
    }
};

/**
 * Steps the core from JS when normal speed is not 100%.
 * At 100% the core's own requestAnimationFrame loop stays in charge,
 * so the default path is unchanged.
 */
const SpeedDriver = {
    active: false,
    _raf: 0,
    _acc: 0,
    _percent: 100,

    stop() {
        this.active = false;
        if (this._raf) cancelAnimationFrame(this._raf);
        this._raf = 0;
        this._acc = 0;
    },

    start(percent) {
        this.stop();
        this.active = true;
        this._percent = percent;
        const loop = () => {
            if (!this.active) return;
            this._raf = requestAnimationFrame(loop);
            this._step();
        };
        this._raf = requestAnimationFrame(loop);
    },

    _step() {
        const mod = window.gameModule;
        if (!window.isLoaded || window.isPaused || !mod || typeof mod._run_frame !== 'function') return;

        const runOne = () => {
            if (window.GlobalConfiguration?.systemId === 'psx' && typeof window.applyActivePsxCheats === 'function') {
                window.applyActivePsxCheats();
            }
            mod._run_frame();
        };

        if (this._percent === 0) {
            const deadline = performance.now() + 8;
            let n = 0;
            while (n < 16 && performance.now() < deadline) {
                runOne();
                n++;
            }
            if (n === 0) runOne();
            return;
        }

        this._acc += this._percent / 100;
        let n = 0;
        while (this._acc >= 1 && n < 16) {
            runOne();
            this._acc -= 1;
            n++;
        }
    }
};

function tasOwnsClock() {
    const tas = window.TASEngine;
    return !!(tas && (tas.isPlaying || tas.isLiveRecording || tas.isRecording));
}

function heldSpeedPercent() {
    if (window.GlobalHotkeys && typeof window.GlobalHotkeys.heldSpeedPercent === 'function') {
        return window.GlobalHotkeys.heldSpeedPercent();
    }
    return null;
}

/** 100% returns the clock to the core loop. Any other percent steps from JS. */
function applyClockPercent(percent) {
    const mod = window.gameModule;
    if (percent === 100) {
        SpeedDriver.stop();
        if (typeof mod._resume_emulator === 'function') mod._resume_emulator();
        return;
    }
    if (typeof mod._pause_emulator === 'function') mod._pause_emulator();
    if (SpeedDriver.active && SpeedDriver._percent === percent) return;
    SpeedDriver.start(percent);
}

function syncEmulationClock() {
    const mod = window.gameModule;
    if (!window.isLoaded || !mod) return;

    if (window.isPaused || tasOwnsClock()) {
        SpeedDriver.stop();
        if (typeof mod._pause_emulator === 'function') mod._pause_emulator();
        return;
    }

    const held = heldSpeedPercent();
    applyClockPercent(held === null ? SpeedSettings.emulation : held);
}

function fillSpeedSelect(select, selected) {
    select.innerHTML = '';
    SPEED_PRESETS.forEach((percent) => {
        const option = document.createElement('option');
        option.value = String(percent);
        option.textContent = speedOptionLabel(percent);
        if (percent === selected) option.selected = true;
        select.appendChild(option);
    });
}

function bindSpeedSelects() {
    SpeedSettings.emulation = readStoredSpeed('emulation');
    SpeedSettings.fastForward = readStoredSpeed('fastForward');
    SpeedSettings.turbo = readStoredSpeed('turbo');

    Object.keys(SPEED_SELECT_IDS).forEach((kind) => {
        const select = document.getElementById(SPEED_SELECT_IDS[kind]);
        if (!select) return;
        fillSpeedSelect(select, SpeedSettings[kind]);
        select.addEventListener('change', () => {
            const percent = normalizeSpeedPercent(select.value, SPEED_DEFAULTS[kind]);
            SpeedSettings[kind] = percent;
            writeStoredSpeed(kind, percent);
            // A held fast-forward or turbo key is already driving the clock.
            if (kind === 'emulation' || heldSpeedPercent() !== null) syncEmulationClock();
        });
    });
}

window.SpeedSettings = SpeedSettings;
window.SpeedDriver = SpeedDriver;
window.syncEmulationClock = syncEmulationClock;
window.normalizeSpeedPercent = normalizeSpeedPercent;

if (typeof document !== 'undefined') bindSpeedSelects();

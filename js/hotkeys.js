/**
 * Global hotkeys shared by every console page.
 * TAS defaults match the previous fixed keys. Emulator actions start unbound.
 * Fast forward and turbo are holds; turbo wins when both are held.
 */
const HOTKEY_STORAGE_KEY = 'romdashboard.globalHotkeys';
const HOTKEY_STORAGE_VERSION = 1;
const GAMEPAD_PROFILE_KEY = 'gamepad_profiles_v1';
const GAMEPAD_PROFILE_STORE = 'gamepad_config';
const GAMEPAD_PROFILE_VERSION = 1;

const HOTKEY_ACTIONS = [
    { id: 'pause', label: 'Pause / Resume', group: 'Emulator', hold: false, defaultCode: null },
    { id: 'reset', label: 'Reset', group: 'Emulator', hold: false, defaultCode: null },
    { id: 'saveState', label: 'Save State', group: 'Emulator', hold: false, defaultCode: null },
    { id: 'loadState', label: 'Load State', group: 'Emulator', hold: false, defaultCode: null },
    { id: 'fastForward', label: 'Fast Forward', group: 'Emulator', hold: true, defaultCode: null },
    { id: 'turbo', label: 'Turbo', group: 'Emulator', hold: true, defaultCode: null },
    { id: 'tasPlay', label: 'Play / Pause', group: 'TAS', hold: false, defaultCode: 'Space' },
    { id: 'tasPlayStart', label: 'Play from Start', group: 'TAS', hold: false, defaultCode: 'Home' },
    { id: 'tasRecord', label: 'Record', group: 'TAS', hold: false, defaultCode: 'KeyR' },
    { id: 'tasStep', label: 'Frame Step', group: 'TAS', hold: false, defaultCode: 'KeyF' },
    { id: 'tasPrevCp', label: 'Previous Checkpoint', group: 'TAS', hold: false, defaultCode: 'BracketLeft' },
    { id: 'tasNextCp', label: 'Next Checkpoint', group: 'TAS', hold: false, defaultCode: 'BracketRight' }
];

const HOTKEY_ACTION_BY_ID = Object.create(null);
HOTKEY_ACTIONS.forEach((action) => {
    HOTKEY_ACTION_BY_ID[action.id] = action;
});

function normalizeHotkeyCode(code) {
    if (typeof code !== 'string') return null;
    if (!/^[A-Za-z0-9]{1,32}$/.test(code)) return null;
    if (code === 'Unidentified') return null;
    return code;
}

function formatHotkeyCode(code) {
    if (!code) return '';
    const special = {
        ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
        Enter: 'Enter', Escape: 'Esc', Space: 'Space', Tab: 'Tab',
        Backspace: 'Backspace', Delete: 'Delete', Home: 'Home', End: 'End',
        PageUp: 'Page Up', PageDown: 'Page Down',
        ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift',
        ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl',
        AltLeft: 'L-Alt', AltRight: 'R-Alt',
        BracketLeft: '[', BracketRight: ']',
        Comma: ',', Period: '.',
        NumpadEnter: 'Num Enter', Numpad0: 'Num 0', Numpad1: 'Num 1',
        Numpad2: 'Num 2', Numpad3: 'Num 3', Numpad4: 'Num 4',
        Numpad5: 'Num 5', Numpad6: 'Num 6', Numpad7: 'Num 7',
        Numpad8: 'Num 8', Numpad9: 'Num 9'
    };
    if (special[code]) return special[code];
    if (code.startsWith('Key')) return code.slice(3);
    if (code.startsWith('Digit')) return code.slice(5);
    if (code.startsWith('F') && /^F\d{1,2}$/.test(code)) return code;
    return code;
}

function readStoredHotkeys() {
    try {
        const raw = localStorage.getItem(HOTKEY_STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || data.version !== HOTKEY_STORAGE_VERSION || !data.bindings) return null;
        return data.bindings;
    } catch (e) {
        return null;
    }
}

function bindingsFromStored(stored) {
    const next = Object.create(null);
    HOTKEY_ACTIONS.forEach((action) => {
        if (stored && Object.prototype.hasOwnProperty.call(stored, action.id)) {
            next[action.id] = normalizeHotkeyCode(stored[action.id]);
        } else {
            next[action.id] = action.defaultCode;
        }
    });
    return next;
}

const GlobalHotkeys = {
    actions: HOTKEY_ACTIONS,
    bindings: bindingsFromStored(null),
    ffHeld: false,
    turboHeld: false,
    _byCode: Object.create(null),

    reload(applyClock) {
        this.ffHeld = false;
        this.turboHeld = false;
        this.bindings = bindingsFromStored(readStoredHotkeys());
        this._rebuild();
        if (applyClock && typeof syncEmulationClock === 'function') syncEmulationClock();
    },

    get(id) {
        return this.bindings[id] || null;
    },

    label(id) {
        const action = HOTKEY_ACTION_BY_ID[id];
        return action ? action.label : id;
    },

    formatCode(code) {
        return formatHotkeyCode(code);
    },

    set(id, code) {
        if (!HOTKEY_ACTION_BY_ID[id]) return false;
        this.bindings[id] = normalizeHotkeyCode(code);
        this._rebuild();
        this._persist();
        return true;
    },

    /** Clear every other global action in clearIds, then store code on id. One write. */
    replace(id, code, clearIds) {
        const next = normalizeHotkeyCode(code);
        if (!next || !HOTKEY_ACTION_BY_ID[id]) return false;
        (clearIds || []).forEach((other) => {
            if (HOTKEY_ACTION_BY_ID[other]) this.bindings[other] = null;
        });
        this.bindings[id] = next;
        this._rebuild();
        this._persist();
        return true;
    },

    resetDefaults() {
        this.bindings = bindingsFromStored(null);
        HOTKEY_ACTIONS.forEach((action) => {
            this.bindings[action.id] = action.defaultCode;
        });
        this._rebuild();
        this._persist();
        return true;
    },

    globalConflicts(code, exceptId) {
        const normalized = normalizeHotkeyCode(code);
        if (!normalized) return [];
        const hits = [];
        HOTKEY_ACTIONS.forEach((action) => {
            if (action.id === exceptId) return;
            if (this.bindings[action.id] === normalized) {
                hits.push({ id: action.id, label: action.label, group: action.group });
            }
        });
        return hits;
    },

    async controllerConflicts(code) {
        const normalized = normalizeHotkeyCode(code);
        if (!normalized) return { hits: [], error: false };
        return scanControllerHotkey(normalized);
    },

    async describeConflicts(code, exceptId) {
        const globalHits = this.globalConflicts(code, exceptId);
        const scanned = await this.controllerConflicts(code);
        return {
            globalHits,
            controllers: scanned.hits,
            controllerError: scanned.error
        };
    },

    /** Null when neither speed hotkey is held. Turbo wins over fast forward. */
    heldSpeedPercent() {
        if (!this.turboHeld && !this.ffHeld) return null;
        const settings = window.SpeedSettings;
        if (this.turboHeld) {
            return settings ? settings.getTurboPercent() : 450;
        }
        return settings ? settings.getFastForwardPercent() : 300;
    },

    releaseHolds() {
        const wasHeld = this.ffHeld || this.turboHeld;
        this.ffHeld = false;
        this.turboHeld = false;
        if (wasHeld && typeof syncEmulationClock === 'function') syncEmulationClock();
    },

    handleKeyDown(event) {
        if (!event) return;
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        if (typeof tasIsTypingTarget === 'function' && tasIsTypingTarget(document.activeElement)) return;

        const id = this._byCode[event.code];
        if (!id) return;
        const action = HOTKEY_ACTION_BY_ID[id];
        if (!this._actionMayRun(action)) return;

        // Repeat still belongs to this hotkey, so the page must not scroll or type it.
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (event.repeat) return;
        if (action.hold) {
            if (id === 'turbo') this.turboHeld = true;
            else this.ffHeld = true;
            if (typeof syncEmulationClock === 'function') syncEmulationClock();
            return;
        }
        this._runTap(id);
    },

    handleKeyUp(event) {
        if (!event) return;
        const id = this._byCode[event.code];
        if (!id) return;
        const action = HOTKEY_ACTION_BY_ID[id];
        if (!action.hold) return;
        if (id === 'turbo') this.turboHeld = false;
        else this.ffHeld = false;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof syncEmulationClock === 'function') syncEmulationClock();
    },

    _actionMayRun(action) {
        if (!window.isLoaded) return false;
        if (action.group !== 'TAS') return true;
        return !!(window.TASEngineUI && window.TASEngineUI.isControllerEnabled());
    },

    _runTap(id) {
        const ui = window.TASEngineUI;
        if (id === 'tasPlay' && ui) ui.togglePlay();
        else if (id === 'tasPlayStart' && ui) ui.playFromStart();
        else if (id === 'tasRecord' && ui) ui.toggleRecord();
        else if (id === 'tasStep' && ui) ui.stepFrame();
        else if (id === 'tasPrevCp' && ui) ui.prevCheckpoint();
        else if (id === 'tasNextCp' && ui) ui.nextCheckpoint();
        else if (id === 'pause' && typeof togglePause === 'function') togglePause();
        else if (id === 'reset' && window.gameModule && typeof resetEmulator === 'function') resetEmulator();
        else if (id === 'saveState' && typeof saveState === 'function') saveState();
        else if (id === 'loadState' && typeof loadState === 'function') loadState();
    },

    _rebuild() {
        const byCode = Object.create(null);
        HOTKEY_ACTIONS.forEach((action) => {
            const code = this.bindings[action.id];
            if (code) byCode[code] = action.id;
        });
        this._byCode = byCode;
    },

    _persist() {
        const bindings = {};
        HOTKEY_ACTIONS.forEach((action) => {
            bindings[action.id] = this.bindings[action.id];
        });
        try {
            localStorage.setItem(HOTKEY_STORAGE_KEY, JSON.stringify({
                version: HOTKEY_STORAGE_VERSION,
                bindings
            }));
        } catch (e) {
            /* private mode keeps the in-memory map */
        }
    }
};

async function scanControllerHotkey(code) {
    const maps = window.SystemButtonMaps || {};
    const names = window.EmuHardwareMap || {};
    const hits = [];
    let error = false;
    const systemIds = Object.keys(maps);

    for (let s = 0; s < systemIds.length; s++) {
        const systemId = systemIds[s];
        const map = maps[systemId];
        if (!map) continue;

        let profiles = null;
        let failed = false;
        if (typeof idbGet === 'function') {
            try {
                const data = await idbGet(GAMEPAD_PROFILE_KEY, GAMEPAD_PROFILE_STORE, systemId);
                if (data && data.version === GAMEPAD_PROFILE_VERSION && Array.isArray(data.profiles)) {
                    profiles = data.profiles;
                }
            } catch (e) {
                failed = true;
                error = true;
            }
        }
        if (failed) continue;
        if (!profiles) profiles = map.defaultProfiles || [];

        const labelById = Object.create(null);
        (map.buttons || []).forEach((button) => {
            labelById[button.id] = button.label || button.id;
        });
        const systemName = names[systemId]?.name || systemId;

        profiles.forEach((profile) => {
            const profileBindings = profile && profile.bindings;
            if (!profileBindings) return;
            Object.keys(profileBindings).forEach((buttonId) => {
                const binding = profileBindings[buttonId];
                if (!binding || binding.type !== 'keyboard' || binding.code !== code) return;
                hits.push({
                    systemId,
                    systemName,
                    profileName: profile.name || 'Profile',
                    port: profile.port,
                    buttonLabel: labelById[buttonId] || buttonId
                });
            });
        });
    }

    return { hits, error };
}

function openGlobalHotkeys() {
    const child = window.open(
        'widgets/hotkeys/',
        'romdashboard-hotkeys',
        'popup=yes,width=760,height=720,location=no'
    );
    if (!child) {
        console.error('Popup blocked. Allow popups for this site to edit hotkeys.');
    }
}

window.GlobalHotkeys = GlobalHotkeys;
window.openGlobalHotkeys = openGlobalHotkeys;
window.formatHotkeyCode = formatHotkeyCode;

GlobalHotkeys.reload(false);

if (typeof document !== 'undefined' && document.getElementById('gameCanvas')) {
    window.addEventListener('keydown', (event) => GlobalHotkeys.handleKeyDown(event));
    window.addEventListener('keyup', (event) => GlobalHotkeys.handleKeyUp(event));
    window.addEventListener('blur', () => GlobalHotkeys.releaseHolds());
    window.addEventListener('storage', (event) => {
        if (event.key === HOTKEY_STORAGE_KEY) GlobalHotkeys.reload(true);
    });
}

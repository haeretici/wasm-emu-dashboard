/**
 * Shared cheat decode + apply helpers used by the main window and the cheats widget.
 * Game Genie decoding is system-specific; hex patches use ADDR:VAL[:COMPARE].
 */

const CHEATS_STORE_NAME = 'cheats_config';

function padBinCheat(num, size) {
    const s = '0000000000000000' + num.toString(2);
    return s.substring(s.length - size);
}

/** NES Game Genie (tuxnes algorithm). */
function decodeNESGameGenieCode(code) {
    const letters = 'APZLGITYEOXUKSVN';
    code = String(code).replace(/[^A-Z]/gi, '').toUpperCase();
    if (code.length !== 6 && code.length !== 8) return null;

    const n = [];
    for (let i = 0; i < code.length; i++) {
        const idx = letters.indexOf(code[i]);
        if (idx === -1) return null;
        n[i] = idx;
    }

    const address = 0x8000 | (
        ((n[3] & 7) << 12) |
        ((n[5] & 7) << 8) |
        ((n[4] & 8) << 8) |
        ((n[2] & 7) << 4) |
        ((n[1] & 8) << 4) |
        (n[4] & 7) |
        (n[3] & 8)
    );

    if (code.length === 6) {
        const value = (
            ((n[1] & 7) << 4) |
            ((n[0] & 8) << 4) |
            (n[0] & 7) |
            (n[5] & 8)
        );
        return { address, value, hasCompare: false, compare: 0 };
    }

    const value = (
        ((n[1] & 7) << 4) |
        ((n[0] & 8) << 4) |
        (n[0] & 7) |
        (n[7] & 8)
    );
    const compare = (
        ((n[7] & 7) << 4) |
        ((n[6] & 8) << 4) |
        (n[6] & 7) |
        (n[5] & 8)
    );
    return { address, value, hasCompare: true, compare };
}

/** SNES Game Genie (matches snes9x S9xGameGenieToRaw). */
function decodeSNESGameGenieCode(code) {
    const CHARS = 'DF4709156BC8A23E';
    code = String(code).replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (code.length !== 8) return null;

    let bits = '';
    for (let i = 0; i < 8; i++) {
        const j = CHARS.indexOf(code[i]);
        if (j === -1) return null;
        bits += padBinCheat(j, 4);
    }

    const nibs = [
        bits.substr(18, 4),
        bits.substr(26, 4),
        bits.substr(8, 4),
        bits.substr(30, 2) + bits.substr(16, 2),
        bits.substr(12, 4),
        bits.substr(22, 4),
        bits.substr(0, 4),
        bits.substr(4, 4)
    ];

    let hexStr = '';
    for (let i = 0; i < 8; i++) {
        hexStr += parseInt(nibs[i], 2).toString(16);
    }

    return {
        address: parseInt(hexStr.substr(0, 6), 16),
        value: parseInt(hexStr.substr(6, 2), 16),
        hasCompare: false,
        compare: 0
    };
}

/** Mega Drive / Genesis Game Genie (8 letters, 16-bit patch value). */
function decodeMDGameGenieCode(code) {
    const CHARS = 'ABCDEFGHJKLMNPRSTVWXYZ0123456789';
    code = String(code).replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (code.length !== 8) return null;

    let bits = '';
    for (let i = 0; i < 8; i++) {
        const n = CHARS.indexOf(code[i]);
        if (n === -1) return null;
        bits += padBinCheat(n, 5);
    }

    const nibs = [
        bits.substr(16, 4),
        bits.substr(20, 4),
        bits.substr(8, 4),
        bits.substr(12, 4),
        bits.substr(32, 4),
        bits.substr(36, 4),
        bits.substr(29, 3) + bits.substr(24, 1),
        bits.substr(25, 4),
        bits.substr(0, 4),
        bits.substr(4, 4)
    ];

    let hexStr = '';
    for (let i = 0; i < 10; i++) {
        hexStr += parseInt(nibs[i], 2).toString(16);
    }

    return {
        address: parseInt(hexStr.substr(0, 6), 16),
        value: parseInt(hexStr.substr(6, 4), 16),
        hasCompare: false,
        compare: 0
    };
}

function cheatLines(code) {
    return String(code || '')
        .split(/\r?\n/)
        .map((line) => line.replace(/[;#].*$/, '').trim())
        .filter((line) => line.length > 0);
}

function parseHexPatchLine(raw) {
    const parts = raw.split(':');
    if (parts.length < 2 || parts.length > 3) return null;
    if (!/^[0-9a-fA-F]+$/.test(parts[0]) || !/^[0-9a-fA-F]+$/.test(parts[1])) return null;
    if (parts.length === 3 && !/^[0-9a-fA-F]+$/.test(parts[2])) return null;

    const address = parseInt(parts[0], 16);
    const value = parseInt(parts[1], 16);
    if (!Number.isFinite(address) || !Number.isFinite(value)) return null;
    const hasCompare = parts.length === 3;
    const compare = hasCompare ? parseInt(parts[2], 16) : 0;
    return {
        op: 'patch',
        address: address >>> 0,
        value: value >>> 0,
        hasCompare,
        compare: compare >>> 0
    };
}

function parseCartridgeCheatLine(line, systemId) {
    const raw = String(line || '').trim();
    if (!raw) return null;
    if (raw.includes(':')) return parseHexPatchLine(raw);

    let decoded = null;
    if (systemId === 'snes') decoded = decodeSNESGameGenieCode(raw);
    else if (systemId === 'md') decoded = decodeMDGameGenieCode(raw);
    else decoded = decodeNESGameGenieCode(raw);
    if (!decoded) return null;

    return {
        op: 'patch',
        address: decoded.address >>> 0,
        value: decoded.value >>> 0,
        hasCompare: !!decoded.hasCompare,
        compare: (decoded.compare || 0) >>> 0
    };
}

/** 8-bit and 16-bit GameShark types use a 4-digit value. 32-bit types use 8. */
const PSX_OP8 = {
    0x20: 'add',
    0x21: 'sub',
    0x30: 'write',
    0x31: 'or',
    0x32: 'clear',
    0xE0: 'eq',
    0xE1: 'ne',
    0xE2: 'lt',
    0xE3: 'gt',
    0xC3: 'lt',
    0xC4: 'gt'
};

const PSX_OP16 = {
    0x10: 'add',
    0x11: 'sub',
    0x80: 'write',
    0x81: 'or',
    0x82: 'clear',
    0xD0: 'eq',
    0xD1: 'ne',
    0xD2: 'lt',
    0xD3: 'gt',
    0xC0: 'eq',
    0xC5: 'lt',
    0xC6: 'gt'
};

const PSX_OP32 = {
    0x60: 'add',
    0x61: 'sub',
    0x90: 'write',
    0x91: 'or',
    0x92: 'clear',
    0xA0: 'eq',
    0xA1: 'ne',
    0xA2: 'lt',
    0xA3: 'gt',
    0xA4: 'eq'
};

const PSX_NEXT = new Set([0xD0, 0xD1, 0xD2, 0xD3, 0xE0, 0xE1, 0xE2, 0xE3, 0xA0, 0xA1, 0xA2, 0xA3]);
const PSX_MASTER = new Set([0xC0, 0xC3, 0xC4, 0xC5, 0xC6, 0xA4]);

function parsePsxWords(line) {
    const parts = String(line || '').trim().toUpperCase().split(/[\s:]+/).filter(Boolean);
    if (parts.length !== 2) return null;
    if (!/^[0-9A-F]{8}$/.test(parts[0])) return null;
    if (!/^[0-9A-F]{4}$/.test(parts[1]) && !/^[0-9A-F]{8}$/.test(parts[1])) return null;
    const head = parseInt(parts[0], 16) >>> 0;
    return {
        head,
        value: parseInt(parts[1], 16) >>> 0,
        valueHex: parts[1],
        opcode: (head >>> 24) & 0xff,
        addr: (0x80000000 | (head & 0xffffff)) >>> 0
    };
}

function decodePsxOpcode(word) {
    if (word.head === 0 && (word.value === 0 || word.value === 0xffff)) {
        return { op: word.value === 0xffff ? 'blockEnd' : 'nop' };
    }

    let width = 0;
    let kind = null;
    if (Object.prototype.hasOwnProperty.call(PSX_OP8, word.opcode)) {
        width = 8;
        kind = PSX_OP8[word.opcode];
    } else if (Object.prototype.hasOwnProperty.call(PSX_OP16, word.opcode)) {
        width = 16;
        kind = PSX_OP16[word.opcode];
    } else if (Object.prototype.hasOwnProperty.call(PSX_OP32, word.opcode)) {
        width = 32;
        kind = PSX_OP32[word.opcode];
    } else {
        return null;
    }

    if (width === 32 && word.valueHex.length !== 8) return null;
    if (width !== 32 && word.valueHex.length !== 4 && word.valueHex.length !== 8) return null;

    const value = width === 8 ? (word.value & 0xff) : width === 16 ? (word.value & 0xffff) : (word.value >>> 0);
    const base = { width, address: word.addr, value };

    if (PSX_MASTER.has(word.opcode)) return { op: 'master', kind, ...base };
    if (PSX_NEXT.has(word.opcode)) return { op: 'ifNext', kind, ...base };
    return { op: 'mem', kind, ...base };
}

function decodePsxSlide(header, body) {
    if (header.opcode !== 0x50) return null;
    if (body.opcode !== 0x30 && body.opcode !== 0x80 && body.opcode !== 0x90) return null;
    if (body.opcode === 0x90 && body.valueHex.length !== 8) return null;
    const width = body.opcode === 0x30 ? 8 : body.opcode === 0x80 ? 16 : 32;
    let value = body.value >>> 0;
    if (width !== 32) value &= 0xffff;
    return {
        op: 'slide',
        width,
        address: body.addr >>> 0,
        value,
        count: (header.head >>> 8) & 0xff,
        addrStep: header.head & 0xff,
        valueStep: header.value & 0xffff
    };
}

function parsePsxCheatLines(lines) {
    const instructions = [];
    for (let i = 0; i < lines.length; i++) {
        const word = parsePsxWords(lines[i]);
        if (!word) return null;
        if (word.opcode === 0x50) {
            if (i + 1 >= lines.length) return null;
            const next = parsePsxWords(lines[++i]);
            if (!next) return null;
            const slide = decodePsxSlide(word, next);
            if (!slide) return null;
            instructions.push(slide);
            continue;
        }
        const decoded = decodePsxOpcode(word);
        if (!decoded) return null;
        instructions.push(decoded);
    }
    if (instructions.length === 0) return null;
    return { systemId: 'psx', instructions };
}

/**
 * Validate every non-empty line for the active console.
 * Returns { systemId, instructions } or null when any line is rejected.
 */
function parseCheatCodeForSystem(code, systemId) {
    const lines = cheatLines(code);
    if (lines.length === 0) return null;
    if (systemId === 'psx') return parsePsxCheatLines(lines);

    const instructions = [];
    for (let i = 0; i < lines.length; i++) {
        const decoded = parseCartridgeCheatLine(lines[i], systemId);
        if (!decoded) return null;
        instructions.push(decoded);
    }
    return { systemId: systemId || 'nes', instructions };
}

function cheatFormatHint(systemId) {
    if (systemId === 'psx') {
        return 'Invalid PlayStation GameShark code. Put one code per line, such as 8011A692 0167 or 9011AEEC 0098967F.';
    }
    if (systemId === 'snes') {
        return 'Invalid SNES code. Use an 8-character Game Genie code or ADDR:VAL hex, one code per line.';
    }
    if (systemId === 'md') {
        return 'Invalid Genesis code. Use an 8-character Game Genie code or ADDR:VAL hex, one code per line.';
    }
    return 'Invalid NES code. Use a 6- or 8-letter Game Genie code or ADDR:VAL[:COMPARE] hex, one code per line.';
}

function psxMask(width) {
    if (width === 8) return 0xff;
    if (width === 16) return 0xffff;
    return 0xffffffff;
}

function psxRead(width, addr) {
    if (!window.PsxRam) return 0;
    if (width === 8) return window.PsxRam.readU8(addr) & 0xff;
    if (width === 16) return window.PsxRam.readU16(addr) & 0xffff;
    return window.PsxRam.readU32(addr) >>> 0;
}

function psxWrite(width, addr, value) {
    if (!window.PsxRam) return;
    if (width === 8) window.PsxRam.writeU8(addr, value);
    else if (width === 16) window.PsxRam.writeU16(addr, value);
    else window.PsxRam.writeU32(addr, value);
}

function psxCompare(kind, width, addr, value) {
    const cur = psxRead(width, addr);
    const expect = value & psxMask(width);
    if (kind === 'eq') return cur === expect;
    if (kind === 'ne') return cur !== expect;
    if (kind === 'lt') return cur < expect;
    if (kind === 'gt') return cur > expect;
    return false;
}

function applyPsxMem(ins) {
    const mask = psxMask(ins.width);
    const current = psxRead(ins.width, ins.address);
    let next = ins.value & mask;
    if (ins.kind === 'or') next = (current | next) & mask;
    else if (ins.kind === 'clear') next = (current & (~ins.value)) & mask;
    else if (ins.kind === 'add') next = (current + (ins.value & mask)) & mask;
    else if (ins.kind === 'sub') next = (current - (ins.value & mask)) & mask;
    psxWrite(ins.width, ins.address, next);
}

function applyPsxSlide(ins) {
    let addr = ins.address >>> 0;
    let value = ins.value >>> 0;
    const count = Math.min(ins.count >>> 0, 255);
    const wrap = ins.width === 32 ? 0xffffffff : 0xffff;
    for (let n = 0; n < count; n++) {
        psxWrite(ins.width, addr, ins.width === 8 ? (value & 0xff) : (value & wrap));
        addr = (addr + (ins.addrStep & 0xffff)) >>> 0;
        value = (value + (ins.valueStep & 0xffff)) & wrap;
    }
}

function runPsxInstructions(instructions) {
    if (!Array.isArray(instructions)) return;
    let skipping = false;
    for (let i = 0; i < instructions.length; i++) {
        const ins = instructions[i];
        if (!ins) continue;
        if (ins.op === 'blockEnd') {
            skipping = false;
            continue;
        }
        if (skipping || ins.op === 'nop') continue;
        if (ins.op === 'master') {
            if (!psxCompare(ins.kind, ins.width, ins.address, ins.value)) skipping = true;
            continue;
        }
        if (ins.op === 'ifNext') {
            if (!psxCompare(ins.kind, ins.width, ins.address, ins.value)) i += 1;
            continue;
        }
        if (ins.op === 'slide') {
            applyPsxSlide(ins);
            continue;
        }
        if (ins.op === 'mem') applyPsxMem(ins);
    }
}

function applyActivePsxCheats() {
    const manual = window.__psxCheatGroups || [];
    const plugins = window.__pluginCheatGroups || [];
    if (manual.length === 0 && plugins.length === 0) return;
    if (!window.PsxRam || typeof window.PsxRam.pointer !== 'function' || !window.PsxRam.pointer()) return;
    const groups = manual.concat(plugins);
    for (let i = 0; i < groups.length; i++) runPsxInstructions(groups[i]);
}

function cheatHostWindow(gameModule) {
    if (window.opener && window.opener.gameModule === gameModule) return window.opener;
    return window;
}

/**
 * Plain copy of the active cheat list for TAS export. The movie must carry
 * the codes that shaped the recording; a replay without them can take a
 * different branch (e.g. a forced battle never being forced).
 */
function cheatExportList(list) {
    const source = Array.isArray(list) ? list : [];
    return source.map((cheat) => ({
        description: String(cheat && cheat.description ? cheat.description : ''),
        code: String(cheat && cheat.code ? cheat.code : ''),
        enabled: !!(cheat && cheat.enabled)
    }));
}

/**
 * Apply an array of cheat objects { code, enabled } to a WASM module.
 * @returns {{ applied: number, failed: number, unsupported: boolean }}
 */
function applyPsxCheatList(gameModule, list) {
    const host = cheatHostWindow(gameModule);
    const groups = [];
    let applied = 0;
    let failed = 0;

    for (const cheat of list) {
        if (!cheat || !cheat.enabled) continue;
        const decoded = parseCheatCodeForSystem(cheat.code, 'psx');
        if (!decoded) {
            failed++;
            continue;
        }
        groups.push(decoded.instructions);
        applied++;
    }

    host.__psxCheatGroups = groups;
    if (typeof host.applyActivePsxCheats === 'function') host.applyActivePsxCheats();
    return { applied, failed, unsupported: false };
}

/**
 * Feed plugin-generated GameShark lines to the PlayStation cheat pass.
 * Groups stay separate from the manual list so toggling a plugin does not
 * disable codes the user saved in the Cheats widget.
 */
function applyPluginCheatList(gameModule, codes) {
    const host = cheatHostWindow(gameModule);
    const groups = [];
    let applied = 0;
    let failed = 0;

    for (const code of Array.isArray(codes) ? codes : []) {
        const text = typeof code === 'string' ? code : (code && code.code);
        if (!text || !String(text).trim()) continue;
        const decoded = parseCheatCodeForSystem(text, 'psx');
        if (!decoded) {
            failed++;
            continue;
        }
        groups.push(decoded.instructions);
        applied++;
    }

    host.__pluginCheatGroups = groups;
    if (typeof host.applyActivePsxCheats === 'function') host.applyActivePsxCheats();
    return { applied, failed, unsupported: false };
}

function applyCheatListToModule(gameModule, cheats, systemId) {
    const list = Array.isArray(cheats) ? cheats : [];
    // Keep the source list for TAS export even when the core has no cheat API.
    if (gameModule) cheatHostWindow(gameModule).__activeCheatList = cheatExportList(list);
    if (systemId === 'psx') return applyPsxCheatList(gameModule, list);

    if (!gameModule) {
        return { applied: 0, failed: 0, unsupported: true };
    }
    if (typeof gameModule._clear_cheats !== 'function' || typeof gameModule._add_cheat !== 'function') {
        return { applied: 0, failed: 0, unsupported: true };
    }

    gameModule._clear_cheats();

    let applied = 0;
    let failed = 0;

    for (const cheat of list) {
        if (!cheat || !cheat.enabled) continue;
        const decoded = parseCheatCodeForSystem(cheat.code, systemId);
        if (!decoded) {
            failed++;
            continue;
        }
        for (let i = 0; i < decoded.instructions.length; i++) {
            const ins = decoded.instructions[i];
            gameModule._add_cheat(
                1,
                ins.address >>> 0,
                ins.value >>> 0,
                ins.hasCompare ? 1 : 0,
                (ins.compare || 0) >>> 0
            );
        }
        applied++;
    }

    return { applied, failed, unsupported: false };
}

/**
 * Load cheats for the current ROM from IndexedDB and apply them to the running core.
 * Safe to call after every successful ROM load.
 */
async function applyStoredCheatsForCurrentGame() {
    try {
        if (!window.gameModule || !window.currentRomName) return;
        if (!window.isLoaded) return;

        const systemId = (typeof GlobalConfiguration !== 'undefined' && GlobalConfiguration.systemId)
            ? GlobalConfiguration.systemId
            : 'nes';
        const key = `cheats_${systemId}_${window.currentRomName}`;
        const data = await idbGet(key, CHEATS_STORE_NAME, systemId);
        const cheats = Array.isArray(data) ? data : [];
        if (cheats.length === 0) {
            window.__activeCheatList = [];
            if (systemId === 'psx') window.__psxCheatGroups = [];
            else if (typeof window.gameModule._clear_cheats === 'function') window.gameModule._clear_cheats();
            return;
        }

        const result = applyCheatListToModule(window.gameModule, cheats, systemId);
        if (result.unsupported) {
            console.warn('Cheats stored for this game, but the core has no cheat API.');
            return;
        }
        console.log(`Cheats re-applied for ${window.currentRomName}: ${result.applied} active, ${result.failed} invalid`);
    } catch (e) {
        console.warn('Failed to re-apply stored cheats:', e);
    }
}

window.parseCheatCodeForSystem = parseCheatCodeForSystem;
window.cheatFormatHint = cheatFormatHint;
window.runPsxInstructions = runPsxInstructions;
window.applyActivePsxCheats = applyActivePsxCheats;
window.applyCheatListToModule = applyCheatListToModule;
window.applyPluginCheatList = applyPluginCheatList;
window.applyStoredCheatsForCurrentGame = applyStoredCheatsForCurrentGame;
window.decodeNESGameGenieCode = decodeNESGameGenieCode;
window.decodeSNESGameGenieCode = decodeSNESGameGenieCode;
window.decodeMDGameGenieCode = decodeMDGameGenieCode;

#!/usr/bin/env node
/**
 * Memory-card image sizes, plus the host exports that copy those images
 * into the PlayStation core. Does not boot a disc.
 */
'use strict';

const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MCD = 128 * 1024;
const memcards = require(path.join(ROOT, 'js/psx/memcards.js'));

function assert(cond, message) {
    if (!cond) throw new Error(message);
}

function testSharedDiscs() {
    const disc1 = 'Wild Arms 2 (USA) (Disc 1).cue';
    const disc2 = 'Wild Arms 2 (USA) (Disc 2).cue';
    const group = 'Wild Arms 2 (USA).cue';
    assert(memcards.groupName(disc1) === group, 'disc 1 groups with the game');
    assert(memcards.groupName(disc2) === group, 'disc 2 groups with the game');
    assert(memcards.groupName('Vandal Hearts.cue') === 'Vandal Hearts.cue', 'single disc stays itself');
    assert(memcards.key(disc1, 1) === memcards.key(disc2, 1), 'both discs use one slot 1 key');

    const used = new Uint8Array(MCD);
    used[128] = 0x51;
    const blank = new Uint8Array(MCD);
    blank[128] = 0xa0;
    const chosen = memcards.chooseShared(disc2, [
        { rom: disc2, bytes: blank },
        { rom: disc1, bytes: used },
    ]);
    assert(chosen && chosen.rom === disc1, 'disc 2 reuses the disc 1 card that has saves');

    const ownSave = new Uint8Array(MCD);
    ownSave[128] = 0x52;
    const keepOwn = memcards.chooseShared(disc2, [
        { rom: disc1, bytes: used },
        { rom: disc2, bytes: ownSave },
    ]);
    assert(keepOwn && keepOwn.rom === disc2, 'a disc that already has saves keeps them');
}

function testNormalize() {
    const raw = new Uint8Array(MCD);
    raw[0] = 0x4d;
    raw[1] = 0x43;
    raw[MCD - 1] = 0x7e;
    const same = memcards.normalize(raw);
    assert(same && same.length === MCD && same[0] === 0x4d && same[MCD - 1] === 0x7e, 'raw 128 KiB');

    const gme = new Uint8Array(MCD + 3904);
    gme[3904] = 0x11;
    gme[3904 + MCD - 1] = 0x22;
    const gmeCard = memcards.normalize(gme);
    assert(gmeCard && gmeCard.length === MCD && gmeCard[0] === 0x11 && gmeCard[MCD - 1] === 0x22, 'dexdrive header');

    const vgs = new Uint8Array(MCD + 64);
    vgs[64] = 0x33;
    const vgsCard = memcards.normalize(vgs);
    assert(vgsCard && vgsCard.length === MCD && vgsCard[0] === 0x33, 'vgs header');

    assert(memcards.normalize(new Uint8Array(100)) === null, 'reject short file');
    assert(memcards.normalize(null) === null, 'reject empty');
}

function readCard(module, slot) {
    const ptr = module._get_memcard_ptr(slot) >>> 0;
    const size = module._get_memcard_size() >>> 0;
    assert(ptr !== 0, `slot ${slot} pointer`);
    assert(size === MCD, `slot ${slot} size ${size}`);
    return new Uint8Array(module.HEAPU8.subarray(ptr, ptr + size));
}

async function testCore() {
    const factory = require(path.join(ROOT, 'js/psx/core.js'));
    const dir = path.join(ROOT, 'js/psx');
    const module = await factory({
        locateFile: (file) => path.join(dir, file),
        print: () => {},
        printErr: () => {},
    });

    assert(module._get_memcard_size() === MCD, 'get_memcard_size');
    assert(module._format_memcard(1) === 1, 'format slot 1');
    assert(module._format_memcard(0) === 0, 'reject slot 0');
    assert(module._disable_memcard(1) === 0, 'slot 1 cannot be removed');

    const formatted = readCard(module, 1);
    assert(formatted[0] === 0x4d && formatted[1] === 0x43, 'MC magic');
    assert(formatted[127] === 0x0e, 'directory terminator');
    assert(formatted[128] === 0xa0, 'first block marker');
    assert(formatted[MCD - 1] === 0x00, 'rest of a new card stays zero');
    assert(module._memcard_is_enabled(1) === 1, 'slot 1 enabled');

    const pattern = new Uint8Array(MCD);
    pattern.fill(0x5a);
    pattern[0] = 0x4d;
    pattern[1] = 0x43;
    const ptr = module._my_malloc(MCD);
    try {
        module.HEAPU8.set(pattern, ptr);
        assert(module._load_memcard(2, ptr, MCD) === 1, 'load slot 2');
        assert(module._load_memcard(2, ptr, MCD - 1) === 0, 'reject a short card');
    } finally {
        module._my_free(ptr);
    }

    const loaded = readCard(module, 2);
    assert(loaded[0] === 0x4d && loaded[1000] === 0x5a && loaded[MCD - 1] === 0x5a, 'loaded bytes');
    assert(module._memcard_is_enabled(2) === 1, 'slot 2 enabled by load');
    assert(module._disable_memcard(2) === 1, 'remove slot 2');
    assert(module._memcard_is_enabled(2) === 0, 'slot 2 disabled');
    assert(module._memcard_is_enabled(1) === 1, 'slot 1 still enabled');
}

async function main() {
    testSharedDiscs();
    testNormalize();
    await testCore();
    console.log('psx-memcard: ok');
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});

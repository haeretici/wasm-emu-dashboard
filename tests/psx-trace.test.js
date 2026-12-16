#!/usr/bin/env node
/**
 * PSX trace wrapper: heap-growth-safe reads and trace_bundle.json v1 export.
 * Uses a tiny mock of the WASM module; it does not boot the emulator.
 */
'use strict';

const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function assert(cond, message) {
    if (!cond) throw new Error(message);
}

const CDL = 0x200000;
const EDGES = 4096 * 12;
const EVENTS = 4096 * 32;
const REGS = 140;
const cdlOff = 0x1000;
const edgesOff = cdlOff + CDL;
const eventsOff = edgesOff + EDGES;
const regsOff = eventsOff + EVENTS;
const totalSize = regsOff + REGS;

function makeHeap(cdl, edges, events, regs) {
    const buf = new ArrayBuffer(totalSize);
    new Uint8Array(buf, cdlOff, CDL).set(cdl);
    new Uint8Array(buf, edgesOff, EDGES).set(new Uint8Array(edges.buffer));
    new Uint8Array(buf, eventsOff, EVENTS).set(events);
    new Uint8Array(buf, regsOff, REGS).set(new Uint8Array(regs.buffer));
    return buf;
}

function buildMock() {
    const cdl = new Uint8Array(CDL);
    cdl[0x100] = 0x01 | 0x04;
    cdl[0x104] = 0x01 | 0x08;
    const edges = new Uint32Array(4096 * 3);
    edges[0] = 0x80020000;
    edges[1] = 0x80145000;
    edges[2] = 0x80000003;
    edges[3] = 0x80030000;
    edges[4] = 0x80040000;
    edges[5] = 4;
    const events = new Uint8Array(EVENTS);
    const dv = new DataView(events.buffer);
    dv.setUint32(0, 42, true);
    dv.setUint32(4, 0x800757e0, true);
    dv.setUint32(8, 0x8002fa40, true);
    dv.setUint32(12, 0x8011a710, true);
    dv.setUint32(16, 0x12, true);
    dv.setUint32(20, 0x80145000, true);
    dv.setUint16(24, 4, true);
    dv.setUint16(26, 4, true);
    const regs = new Uint32Array(35);
    regs[0] = 0x80010000;
    regs[1] = 1;
    regs[2] = 2;
    regs[7] = 0x8011a710;

    let heapReads = 0;
    let currentBuffer = makeHeap(cdl, edges, events, regs);
    const mod = {
        get HEAPU8() {
            heapReads++;
            return { buffer: currentBuffer };
        },
        _psx_trace_set_flags() {},
        _psx_trace_get_flags() { return 15; },
        _psx_trace_reset() {},
        _psx_trace_get_frame() { return 253; },
        _psx_trace_get_overlay_epoch() { return 2; },
        _get_active_cdl_ptr() { return cdlOff; },
        _get_active_cdl_size() { return CDL; },
        _psx_trace_get_edges_ptr() { return edgesOff; },
        _psx_trace_get_edges_cap() { return 4096; },
        _psx_trace_get_events_ptr() { return eventsOff; },
        _psx_trace_get_events_write_idx() { return 1; },
        _psx_trace_get_regs_snapshot() { return regsOff; },
        _psx_trace_set_watch() { return 1; },
        _psx_trace_clear_watches() {},
    };
    return {
        mod,
        growHeap() {
            currentBuffer = makeHeap(cdl, edges, events, regs);
        },
        reads() { return heapReads; },
    };
}

function testAccessors() {
    const mock = buildMock();
    global.window = {
        currentRomName: 'test.cue',
        PsxDiscState: { volumeLabel: 'TESTVOL' },
        gameModule: mock.mod,
    };
    delete require.cache[require.resolve(path.join(ROOT, 'js/psx/trace.js'))];
    require(path.join(ROOT, 'js/psx/trace.js'));
    const trace = global.window.PsxTrace;

    assert(trace.available(), 'available');
    assert(trace.cdlSize() === CDL, 'cdlSize');
    assert(trace.cdlBytes()[0x100] === 0x05, 'cdlBytes');
    assert(trace.readCdl(0x104) === 0x09, 'readCdl');

    const readsBefore = mock.reads();
    mock.growHeap();
    assert(trace.readCdl(0x104) === 0x09, 'readCdl after heap move');
    assert(mock.reads() > readsBefore, 'accessors re-read HEAPU8.buffer');
    assert(trace.cdlBytes()[0x100] === 0x05, 'cdlBytes after heap move');

    const regs = trace.getRegsSnapshot();
    assert(regs.pc === 0x80010000, 'regs.pc');
    assert(regs.gpr[4] === 0x8011a710, 'regs.gpr[4]');
    assert(trace.getFrame() === 253, 'frame');
    assert(trace.getOverlayEpoch() === 2, 'overlay epoch');

    const edges = trace.edges();
    assert(edges.length === 2, 'edge count');
    assert(edges[0].from_pc === 0x80020000 && edges[0].to_pc === 0x80145000, 'edge addresses');
    assert(edges[0].kind === 'jalr' && edges[0].count === 3, 'jalr edge');
    assert(edges[1].kind === 'jr' && edges[1].count === 4, 'jr edge');

    const events = trace.events();
    assert(events.length === 1, 'event count');
    assert(events[0].kindName === 'WRITE' && events[0].width === 4, 'event kind');
    assert(events[0].value === 0x12, 'event value');

    const bundle = trace.exportTraceBundle({
        scenario: 'tas:test',
        images: [
            { name: 'wildarm2', start: '0x80000000', end: '0x800fffff' },
            { name: 'stgevt:049', start: 0x80145000, end: 0x8014ffff },
        ],
    });
    assert(bundle.schema_version === 1, 'schema_version');
    assert(bundle.source === 'romdashboard-pcsx-rearmed', 'source');
    assert(bundle.scenario === 'tas:test', 'scenario');
    assert(bundle.volume === 'TESTVOL', 'volume');
    assert(bundle.frames_traced === 253, 'frames_traced');
    assert(bundle.exec_ranges.wildarm2.length === 1, 'exec range count');
    assert(bundle.exec_ranges.wildarm2[0][0] === '0x80000100', 'exec range start');
    assert(bundle.exec_ranges.wildarm2[0][1] === '0x80000104', 'exec range end');
    assert(bundle.branches.wildarm2.length === 2, 'branch count');
    assert(bundle.branches.wildarm2[0].taken === true, 'taken branch');
    assert(bundle.branches.wildarm2[1].fallthrough === true, 'fallthrough branch');
    assert(bundle.indirect_edges[0].to_image === 'stgevt:049', 'to_image');
    assert(bundle.watch_hits[0].kind === 'WRITE', 'watch kind');
    assert(bundle.watch_hits[0].value === '0x00000012', 'watch value');
    assert(trace.stringifyTraceBundle({ scenario: 'x' }).includes('"schema_version": 1'), 'stringify');
}

testAccessors();
console.log('psx-trace: ok');

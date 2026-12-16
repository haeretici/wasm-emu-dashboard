/**
 * Telemetry accessors for the PCSX ReARMed WASM core.
 *
 * Every method builds its typed-array view from the live HEAPU8.buffer.
 * ALLOW_MEMORY_GROWTH=1 can move the heap, so never keep a returned view or
 * cache one across another core call.
 */
(function (global) {
    'use strict';

    const FLAGS = Object.freeze({
        CDL_EXEC: 0x01,
        CDL_DATA: 0x02,
        EDGES: 0x04,
        WATCH: 0x08,
        ALL: 0x0f,
    });

    const CDL = Object.freeze({
        EXEC: 0x01,
        ENTRY: 0x02,
        BR_TAKEN: 0x04,
        BR_FALL: 0x08,
        READ: 0x10,
        WRITE: 0x20,
        DMA: 0x40,
        OVERWRITTEN: 0x80,
    });

    const WATCH = Object.freeze({
        EXEC: 0x01,
        READ: 0x02,
        WRITE: 0x04,
        DMA: 0x08,
    });

    const CDL_SIZE = 0x200000;
    const EDGE_CAP = 4096;
    const EVENT_CAP = 4096;
    const EVENT_SIZE = 32;
    const EDGE_SIZE = 12;
    const REGS_SIZE = 140;

    function core() {
        const mod = global.gameModule;
        if (!mod || typeof mod._psx_trace_set_flags !== 'function') return null;
        return mod;
    }

    function has(mod, name) {
        return !!mod && typeof mod[name] === 'function';
    }

    function freshBytes(mod, ptr, size) {
        if (!mod || !mod.HEAPU8 || !ptr || !size) return null;
        return new Uint8Array(mod.HEAPU8.buffer, ptr >>> 0, size >>> 0);
    }

    function readU16(bytes, offset) {
        return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
    }

    function readU32(bytes, offset) {
        return (bytes[offset]
            | (bytes[offset + 1] << 8)
            | (bytes[offset + 2] << 16)
            | (bytes[offset + 3] << 24)) >>> 0;
    }

    function hex32(value) {
        return '0x' + (value >>> 0).toString(16).toUpperCase().padStart(8, '0');
    }

    function toAddress(value) {
        if (typeof value === 'number') return value >>> 0;
        if (typeof value === 'string') {
            const parsed = Number(value);
            return Number.isFinite(parsed) ? parsed >>> 0 : 0;
        }
        return 0;
    }

    function isRamAddress(addr) {
        return addr < 0x00800000
            || (addr >= 0x80000000 && addr < 0x80800000)
            || (addr >= 0xa0000000 && addr < 0xa0800000);
    }

    function canonicalAddress(addr) {
        const value = addr >>> 0;
        return isRamAddress(value) ? (0x80000000 | (value & 0x1fffff)) >>> 0 : value;
    }

    function normalizeImages(raw) {
        if (!Array.isArray(raw)) return [];
        const images = [];
        for (const item of raw) {
            if (!item || typeof item.name !== 'string' || !item.name) continue;
            const startRaw = item.start ?? item.base ?? item.lo ?? item.address;
            const sizeRaw = item.size ?? item.length;
            let endRaw = item.end ?? item.hi;
            if (startRaw === undefined) continue;
            const start = canonicalAddress(toAddress(startRaw));
            let end;
            if (endRaw !== undefined) {
                end = canonicalAddress(toAddress(endRaw));
            } else if (sizeRaw !== undefined) {
                end = (start + toAddress(sizeRaw) - 1) >>> 0;
            } else {
                continue;
            }
            if (end < start) continue;
            images.push({ name: item.name, start, end });
        }
        return images;
    }

    function normalizeResidentImages(raw) {
        if (typeof raw === 'string') return raw ? [raw] : [];
        if (!Array.isArray(raw)) return null;
        const names = [];
        for (const item of raw) {
            if (typeof item === 'string') names.push(item);
            else if (item && typeof item.name === 'string') names.push(item.name);
        }
        return uniqueNames(names);
    }

    function eventKindName(kind) {
        if (kind === WATCH.EXEC) return 'EXEC';
        if (kind === WATCH.READ) return 'READ';
        if (kind === WATCH.WRITE) return 'WRITE';
        if (kind === WATCH.DMA) return 'DMA';
        return String(kind);
    }

    function uniqueNames(names) {
        const seen = new Set();
        const out = [];
        for (const name of names) {
            if (typeof name !== 'string' || !name || seen.has(name)) continue;
            seen.add(name);
            out.push(name);
        }
        return out;
    }

    window.PsxTrace = {
        FLAGS,
        CDL,
        WATCH,
        CDL_SIZE,
        EDGE_CAP,
        EVENT_CAP,

        available() {
            const mod = core();
            return !!(mod
                && has(mod, '_get_active_cdl_ptr')
                && has(mod, '_get_active_cdl_size')
                && has(mod, '_psx_trace_get_edges_ptr')
                && has(mod, '_psx_trace_get_events_ptr')
                && has(mod, '_psx_trace_get_events_write_idx'));
        },

        setFlags(flags) {
            const mod = core();
            if (mod) mod._psx_trace_set_flags(flags >>> 0);
        },

        getFlags() {
            const mod = core();
            return mod && has(mod, '_psx_trace_get_flags')
                ? mod._psx_trace_get_flags() >>> 0
                : 0;
        },

        reset() {
            const mod = core();
            if (mod && has(mod, '_psx_trace_reset')) mod._psx_trace_reset();
        },

        getFrame() {
            const mod = core();
            return mod && has(mod, '_psx_trace_get_frame')
                ? mod._psx_trace_get_frame() >>> 0
                : 0;
        },

        getOverlayEpoch() {
            const mod = core();
            return mod && has(mod, '_psx_trace_get_overlay_epoch')
                ? mod._psx_trace_get_overlay_epoch() >>> 0
                : 0;
        },

        cdlPointer() {
            const mod = core();
            return mod && has(mod, '_get_active_cdl_ptr')
                ? mod._get_active_cdl_ptr() >>> 0
                : 0;
        },

        cdlSize() {
            const mod = core();
            return mod && has(mod, '_get_active_cdl_size')
                ? mod._get_active_cdl_size() >>> 0
                : 0;
        },

        cdlBytes() {
            const mod = core();
            if (!mod) return null;
            if (!has(mod, '_get_active_cdl_ptr') || !has(mod, '_get_active_cdl_size')) {
                return null;
            }
            const ptr = mod._get_active_cdl_ptr() >>> 0;
            const size = mod._get_active_cdl_size() >>> 0;
            return freshBytes(mod, ptr, size);
        },

        readCdl(offset) {
            const mod = core();
            if (!mod || !has(mod, '_get_active_cdl_ptr')
                || !has(mod, '_get_active_cdl_size')) {
                return 0;
            }
            const ptr = mod._get_active_cdl_ptr() >>> 0;
            const size = mod._get_active_cdl_size() >>> 0;
            if (!ptr || !size) return 0;
            const bytes = freshBytes(mod, ptr, size);
            if (!bytes) return 0;
            return bytes[(offset >>> 0) % size];
        },

        edgesCapacity() {
            const mod = core();
            return mod && has(mod, '_psx_trace_get_edges_cap')
                ? mod._psx_trace_get_edges_cap() >>> 0
                : EDGE_CAP;
        },

        edges() {
            const mod = core();
            if (!mod || !has(mod, '_psx_trace_get_edges_ptr')) return [];
            const ptr = mod._psx_trace_get_edges_ptr() >>> 0;
            const cap = mod && has(mod, '_psx_trace_get_edges_cap')
                ? mod._psx_trace_get_edges_cap() >>> 0
                : EDGE_CAP;
            if (!ptr || !cap) return [];
            const bytes = freshBytes(mod, ptr, cap * EDGE_SIZE);
            if (!bytes) return [];
            const out = [];
            for (let slot = 0; slot < cap; slot++) {
                const offset = slot * EDGE_SIZE;
                const from = readU32(bytes, offset);
                if (!from) continue;
                const to = readU32(bytes, offset + 4);
                const raw = readU32(bytes, offset + 8);
                out.push({
                    from_pc: from,
                    to_pc: to,
                    count: raw & 0x7fffffff,
                    kind: (raw >>> 31) ? 'jalr' : 'jr',
                });
            }
            return out;
        },

        getRegsSnapshot() {
            const mod = core();
            if (!mod || !has(mod, '_psx_trace_get_regs_snapshot')) return null;
            const ptr = mod._psx_trace_get_regs_snapshot() >>> 0;
            const bytes = freshBytes(mod, ptr, REGS_SIZE);
            if (!bytes) return null;
            const gpr = new Array(32);
            for (let i = 0; i < 32; i++) {
                gpr[i] = readU32(bytes, 12 + i * 4);
            }
            return {
                pc: readU32(bytes, 0),
                hi: readU32(bytes, 4),
                lo: readU32(bytes, 8),
                gpr,
            };
        },

        setWatch(slot, vaStart, vaEnd, kindMask) {
            const mod = core();
            if (!mod || !has(mod, '_psx_trace_set_watch')) return false;
            return !!mod._psx_trace_set_watch(
                slot | 0,
                vaStart >>> 0,
                vaEnd >>> 0,
                kindMask >>> 0
            );
        },

        clearWatches() {
            const mod = core();
            if (mod && has(mod, '_psx_trace_clear_watches')) {
                mod._psx_trace_clear_watches();
            }
        },

        events() {
            const mod = core();
            if (!mod || !has(mod, '_psx_trace_get_events_ptr')
                || !has(mod, '_psx_trace_get_events_write_idx')) {
                return [];
            }
            const ptr = mod._psx_trace_get_events_ptr() >>> 0;
            const total = mod._psx_trace_get_events_write_idx() >>> 0;
            if (!ptr || !total) return [];
            const count = Math.min(total, EVENT_CAP);
            const start = total > EVENT_CAP ? total % EVENT_CAP : 0;
            const bytes = freshBytes(mod, ptr, EVENT_CAP * EVENT_SIZE);
            if (!bytes) return [];
            const out = [];
            for (let n = 0; n < count; n++) {
                const slot = (start + n) % EVENT_CAP;
                const offset = slot * EVENT_SIZE;
                const kind = readU16(bytes, offset + 24);
                out.push({
                    frame: readU32(bytes, offset),
                    pc: readU32(bytes, offset + 4),
                    ra: readU32(bytes, offset + 8),
                    addr: readU32(bytes, offset + 12),
                    value: readU32(bytes, offset + 16),
                    a0: readU32(bytes, offset + 20),
                    kind,
                    kindName: eventKindName(kind),
                    width: readU16(bytes, offset + 26),
                });
            }
            return out;
        },

        /**
         * Build the v1 trace_bundle.json object. Returns null if the WASM core
         * does not expose the trace API. Pass images as
         * [{ name, start, end }] to split ranges and edge targets by image.
         */
        exportTraceBundle(options) {
            const mod = core();
            if (!mod) return null;
            const opts = options || {};
            const images = normalizeImages(
                opts.images ?? opts.imageRanges ?? opts.image_ranges
            );
            let residentImages = normalizeResidentImages(
                opts.residentImages ?? opts.resident_images
            );
            const fallbackImage = (residentImages && residentImages.length === 1
                && images.length === 0)
                ? residentImages[0]
                : 'ram';

            function imageFor(addr) {
                const canonical = canonicalAddress(addr);
                for (const image of images) {
                    if (canonical >= image.start && canonical <= image.end) {
                        return image.name;
                    }
                }
                return isRamAddress(canonical) ? fallbackImage : 'unknown';
            }

            const execRanges = {};
            const branches = {};
            let runStart = 0;
            let runLast = 0;
            let runImage = null;

            function closeRun() {
                if (runStart === 0) return;
                if (!execRanges[runImage]) execRanges[runImage] = [];
                execRanges[runImage].push([hex32(runStart), hex32(runLast)]);
                runStart = 0;
                runLast = 0;
                runImage = null;
            }

            if (has(mod, '_get_active_cdl_ptr') && has(mod, '_get_active_cdl_size')) {
                const cdlPtr = mod._get_active_cdl_ptr() >>> 0;
                const cdlSize = mod._get_active_cdl_size() >>> 0;
                const cdl = freshBytes(mod, cdlPtr, cdlSize);
                if (cdl) {
                    for (let offset = 0; offset + 4 <= cdlSize; offset += 4) {
                        const byte = cdl[offset];
                        const va = (0x80000000 | offset) >>> 0;
                        if (byte & CDL.EXEC) {
                            const image = imageFor(va);
                            if (runStart !== 0 && runImage === image
                                && va === ((runLast + 4) >>> 0)) {
                                runLast = va;
                            } else {
                                closeRun();
                                runStart = va;
                                runLast = va;
                                runImage = image;
                            }
                        } else {
                            closeRun();
                        }

                        const taken = !!(byte & CDL.BR_TAKEN);
                        const fallthrough = !!(byte & CDL.BR_FALL);
                        if (taken || fallthrough) {
                            const image = imageFor(va);
                            if (!branches[image]) branches[image] = [];
                            branches[image].push({
                                pc: hex32(va),
                                taken,
                                fallthrough,
                            });
                        }
                    }
                    closeRun();
                }
            }

            const indirectEdges = this.edges().map((edge) => ({
                from: hex32(edge.from_pc),
                to: hex32(edge.to_pc),
                kind: edge.kind,
                count: edge.count,
                to_image: imageFor(edge.to_pc),
            }));

            const watchHits = this.events().map((event) => ({
                frame: event.frame,
                kind: event.kindName,
                width: event.width,
                addr: hex32(event.addr),
                value: hex32(event.value),
                pc: hex32(event.pc),
                ra: hex32(event.ra),
                a0: hex32(event.a0),
            }));

            if (!residentImages) {
                if (images.length) {
                    residentImages = uniqueNames(images.map((image) => image.name));
                } else {
                    residentImages = uniqueNames(
                        Object.keys(execRanges).concat(Object.keys(branches))
                    );
                }
            }

            const frame = this.getFrame();
            const framesTraced = typeof opts.framesTraced === 'number'
                ? opts.framesTraced
                : (typeof opts.frames_traced === 'number' ? opts.frames_traced : frame);
            const scenario = opts.scenario
                ?? (global.currentRomName ? 'rom:' + global.currentRomName : 'manual');
            const volume = opts.volume
                ?? (global.PsxDiscState && global.PsxDiscState.volumeLabel)
                ?? '';

            return {
                schema_version: 1,
                source: 'romdashboard-pcsx-rearmed',
                scenario,
                volume,
                frames_traced: framesTraced,
                resident_images: uniqueNames(residentImages || []),
                exec_ranges: execRanges,
                branches,
                indirect_edges: indirectEdges,
                watch_hits: watchHits,
            };
        },

        stringifyTraceBundle(options) {
            const bundle = this.exportTraceBundle(options);
            return bundle ? JSON.stringify(bundle, null, 2) : '';
        },
    };
})(window);

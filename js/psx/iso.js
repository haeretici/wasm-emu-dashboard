/**
 * Minimal ISO9660 reader/writer for the loaded PlayStation disc.
 *
 * The patcher needs two things the emulator does not expose: a file path to
 * extent map, and the byte offset of each directory record so a grown file can
 * be relocated without rebuilding the image. Reads cross raw 2352-byte sector
 * headers through PsxDiscIO.
 */
(function (global) {
    'use strict';

    const BLOCK = 2048;
    const CD001 = [0x43, 0x44, 0x30, 0x30, 0x31];

    function u32le(bytes, offset) {
        return (bytes[offset]
            | (bytes[offset + 1] << 8)
            | (bytes[offset + 2] << 16)
            | (bytes[offset + 3] << 24)) >>> 0;
    }

    function u32be(bytes, offset) {
        return ((bytes[offset] << 24)
            | (bytes[offset + 1] << 16)
            | (bytes[offset + 2] << 8)
            | bytes[offset + 3]) >>> 0;
    }

    function putU32Both(bytes, offset, value) {
        bytes[offset] = value & 0xff;
        bytes[offset + 1] = (value >>> 8) & 0xff;
        bytes[offset + 2] = (value >>> 16) & 0xff;
        bytes[offset + 3] = (value >>> 24) & 0xff;
        bytes[offset + 4] = (value >>> 24) & 0xff;
        bytes[offset + 5] = (value >>> 16) & 0xff;
        bytes[offset + 6] = (value >>> 8) & 0xff;
        bytes[offset + 7] = value & 0xff;
    }

    function normalizeKey(path) {
        return String(path || '')
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '')
            .split(';')[0]
            .toUpperCase();
    }

    function decodeName(bytes) {
        let text = '';
        for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
        return text;
    }

    async function sha256Hex(bytes) {
        if (typeof global.__psxSha256 === 'function') return global.__psxSha256(bytes);
        if (!global.crypto || !global.crypto.subtle) {
            throw new Error('SHA-256 requires a secure context (https or localhost).');
        }
        const digest = await global.crypto.subtle.digest('SHA-256', bytes);
        const out = new Uint8Array(digest);
        let text = '';
        for (let i = 0; i < out.length; i++) text += out[i].toString(16).padStart(2, '0');
        return text;
    }

    class PsxIso {
        constructor(disc) {
            this.disc = disc;
            this.files = new Map();
            this.pvd = disc.readPvd();
            if (this.pvd[0] !== 1 || !this._hasCd001(this.pvd, 1)) {
                throw new Error('ISO9660 primary volume descriptor not found.');
            }
            this.volumeSpaceSectors = u32le(this.pvd, 80);
            const rootLba = u32le(this.pvd, 156 + 2);
            const rootSize = u32le(this.pvd, 156 + 10);
            this._scanDirectory({ lba: rootLba, length: rootSize }, '', new Set());
        }

        _hasCd001(bytes, offset) {
            for (let i = 0; i < CD001.length; i++) {
                if (bytes[offset + i] !== CD001[i]) return false;
            }
            return true;
        }

        _readExtentSector(extent, block) {
            const lba = extent.lba + block;
            const take = Math.min(BLOCK, extent.length - (block * BLOCK));
            return this.disc.readSectorData(lba, take);
        }

        _scanDirectory(extent, prefix, visited) {
            if (visited.has(extent.lba)) return;
            visited.add(extent.lba);
            const pending = new Map();
            const blocks = Math.ceil(extent.length / BLOCK);
            for (let block = 0; block < blocks; block++) {
                const blockLba = extent.lba + block;
                const data = this._readExtentSector(extent, block);
                const blockOffset = this.disc.sectorDataOffset(blockLba);
                let offset = 0;
                while (offset < data.length) {
                    const recordLength = data[offset];
                    if (!recordLength) break;
                    if (offset + recordLength > data.length) break;
                    const nameLength = data[offset + 32];
                    if (offset + 33 + nameLength > data.length) break;
                    const name = decodeName(data.subarray(offset + 33, offset + 33 + nameLength)).split(';')[0];
                    const lba = u32le(data, offset + 2);
                    const size = u32le(data, offset + 10);
                    const flags = data[offset + 25];
                    const recordOffset = blockOffset + offset;
                    offset += recordLength;
                    if (name === '\x00' || name === '\x01' || !name) continue;
                    const path = prefix ? `${prefix}/${name}` : name;
                    const key = normalizeKey(path);
                    if (flags & 0x02) {
                        this._scanDirectory({ lba, length: size }, key, visited);
                        continue;
                    }
                    const record = { offset: recordOffset, lba, size, flags, length: recordLength };
                    const extents = pending.get(key) || [];
                    extents.push({ extent: { lba, length: size }, record });
                    if (!(flags & 0x80)) {
                        const parts = extents.map((item) => item.extent);
                        this.files.set(key, {
                            path: key,
                            lba: parts[0].lba,
                            size: parts.reduce((sum, item) => sum + item.length, 0),
                            extents: parts,
                            records: extents.map((item) => item.record),
                        });
                        pending.delete(key);
                    } else {
                        pending.set(key, extents);
                    }
                }
            }
        }

        lookup(path) {
            const key = normalizeKey(path);
            const file = this.files.get(key);
            if (!file) throw new Error(`File not found in the ISO9660 tree: ${path}`);
            return file;
        }

        readFileRange(file, offset, length) {
            if (offset < 0 || length < 0 || offset + length > file.size) {
                throw new Error(`${file.path}: range 0x${offset.toString(16)}+0x${length.toString(16)} is outside the file (size 0x${file.size.toString(16)}).`);
            }
            const out = new Uint8Array(length);
            let written = 0;
            let position = offset;
            for (const extent of file.extents) {
                if (position >= extent.length) {
                    position -= extent.length;
                    continue;
                }
                while (written < length && position < extent.length) {
                    const sector = Math.floor(position / BLOCK);
                    const inner = position % BLOCK;
                    const take = Math.min(length - written, BLOCK - inner, extent.length - position);
                    const data = this.disc.readSectorData(extent.lba + sector, inner + take);
                    out.set(data.subarray(inner, inner + take), written);
                    written += take;
                    position += take;
                }
                if (written === length) break;
            }
            return out;
        }

        writeFileRange(file, offset, bytes) {
            if (offset < 0 || offset + bytes.length > file.size) {
                throw new Error(`${file.path}: write 0x${offset.toString(16)}+0x${bytes.length.toString(16)} is outside the file (size 0x${file.size.toString(16)}).`);
            }
            let written = 0;
            let position = offset;
            for (const extent of file.extents) {
                if (position >= extent.length) {
                    position -= extent.length;
                    continue;
                }
                while (written < bytes.length && position < extent.length) {
                    const sector = Math.floor(position / BLOCK);
                    const inner = position % BLOCK;
                    const take = Math.min(bytes.length - written, BLOCK - inner, extent.length - position);
                    this.disc.writeSectorData(extent.lba + sector, inner, bytes.subarray(written, written + take));
                    written += take;
                    position += take;
                }
                if (written === bytes.length) break;
            }
        }

        readFile(file) {
            return this.readFileRange(file, 0, file.size);
        }

        hashFile(file) {
            return sha256Hex(this.readFile(file));
        }

        /**
         * Move a single-extent file to a new LBA and size. Multi-extent files
         * are rejected because one patch would have to rewrite several
         * directory records with different sizes.
         */
        updateFileRecord(file, lba, size) {
            if (file.records.length !== 1) {
                throw new Error(`${file.path}: a size change on a multi-extent file is not supported.`);
            }
            const record = file.records[0];
            const both = new Uint8Array(8);
            putU32Both(both, 0, lba);
            this.disc.write(record.offset + 2, both);
            putU32Both(both, 0, size);
            this.disc.write(record.offset + 10, both);
            file.lba = lba;
            file.size = size;
            file.extents = [{ lba, length: size }];
        }

        writeFileAtLba(file, lba, bytes) {
            let written = 0;
            while (written < bytes.length) {
                const sector = Math.floor(written / BLOCK);
                const inner = written % BLOCK;
                const take = Math.min(BLOCK - inner, bytes.length - written);
                this.disc.writeSectorData(lba + sector, inner, bytes.subarray(written, written + take));
                written += take;
            }
        }

        setVolumeSpaceSectors(count) {
            const both = new Uint8Array(8);
            putU32Both(both, 0, count);
            this.disc.write(this.disc.sectorDataOffset(16) + 80, both);
            this.volumeSpaceSectors = count;
        }
    }

    global.PsxIso = PsxIso;
    global.PsxIsoUtil = {
        BLOCK,
        normalizeKey,
        sha256Hex,
        u32le,
        u32be,
        putU32Both,
    };
})(window);

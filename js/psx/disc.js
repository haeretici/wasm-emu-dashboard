/**
 * PlayStation disc image access on the core MEMFS.
 *
 * The dashboard keeps the whole disc in /disc. This module maps PSX sectors
 * to MEMFS offsets so the patcher can verify and rewrite the loaded image
 * without rebuilding a disc or touching the retail tree. Only the image in
 * MEMFS is modified; the core reopens it on the next load_disc().
 */
(function (global) {
    'use strict';

    const RAW_SECTOR = 2352;
    const COOKED_SECTOR = 2048;
    const SECTOR_DATA = 2048;
    const RAW_DATA_OFFSET_MODE2 = 24;
    const RAW_DATA_OFFSET_MODE1 = 16;
    const CD001 = [0x43, 0x44, 0x30, 0x30, 0x31];

    function hasCd001(bytes, offset) {
        if (!bytes || bytes.length < offset + CD001.length) return false;
        for (let i = 0; i < CD001.length; i++) {
            if (bytes[offset + i] !== CD001[i]) return false;
        }
        return true;
    }

    function readBytes(FS, path, offset, length) {
        const stream = FS.open(path, 'r');
        const out = new Uint8Array(length);
        let done = 0;
        try {
            while (done < length) {
                const got = FS.read(stream, out, done, length - done, offset + done);
                if (!got) break;
                done += got;
            }
        } finally {
            FS.close(stream);
        }
        return done === length ? out : out.subarray(0, done);
    }

    function writeBytes(FS, path, offset, bytes) {
        const stream = FS.open(path, 'r+');
        try {
            let done = 0;
            while (done < bytes.length) {
                const wrote = FS.write(stream, bytes, done, bytes.length - done, offset + done);
                if (!wrote) throw new Error(`Short write at image offset 0x${(offset + done).toString(16)}`);
                done += wrote;
            }
        } finally {
            FS.close(stream);
        }
    }

    function detectLayout(FS, path, size) {
        if (size >= 16) {
            const head = readBytes(FS, path, 0, 16);
            const sync = head[0] === 0x00
                && head[1] === 0xff && head[2] === 0xff && head[3] === 0xff
                && head[4] === 0xff && head[5] === 0xff && head[6] === 0xff
                && head[7] === 0xff && head[8] === 0xff && head[9] === 0xff
                && head[10] === 0xff && head[11] === 0x00;
            if (sync && size % RAW_SECTOR === 0) {
                if (head[15] === 2) return 'MODE2/2352';
                if (head[15] === 1) return 'MODE1/2352';
            }
        }
        if (size >= (16 * COOKED_SECTOR) + 6) {
            const pvd = readBytes(FS, path, 16 * COOKED_SECTOR, 6);
            if (pvd[0] === 1 && hasCd001(pvd, 1)) return '2048';
        }
        return null;
    }

    function bcd(value) {
        return ((Math.floor(value / 10) << 4) | (value % 10)) & 0xff;
    }

    /**
     * Raw sector header for an appended sector. EDC/ECC stay zero: the test
     * image is never distributed and the core does not validate them on read.
     */
    function makeRawHeader(lba, mode) {
        const length = mode === 2 ? RAW_DATA_OFFSET_MODE2 : RAW_DATA_OFFSET_MODE1;
        const header = new Uint8Array(length);
        for (let i = 1; i <= 10; i++) header[i] = 0xff;
        const frame = lba + 150;
        header[12] = bcd(Math.floor(frame / 4500));
        header[13] = bcd(Math.floor((frame % 4500) / 75));
        header[14] = bcd(frame % 75);
        header[15] = mode;
        if (mode === 2) {
            header[18] = 0x08;
            header[22] = 0x08;
        }
        return header;
    }

    class PsxDiscIO {
        constructor(module, path) {
            if (!module || !module.FS) throw new Error('The PlayStation core is not running.');
            this.module = module;
            this.FS = module.FS;
            this.path = path;
            const stat = this.FS.stat(path);
            if (!stat || typeof stat.size !== 'number') throw new Error(`Disc image not found: ${path}`);
            this.size = stat.size;
            this.layout = detectLayout(this.FS, path, this.size);
            if (!this.layout) {
                throw new Error('Unsupported disc image: expected a MODE2/2352 .bin, a MODE1/2352 image, or a 2048 .iso.');
            }
            this.sectorSize = this.layout === '2048' ? COOKED_SECTOR : RAW_SECTOR;
            this.dataOffset = this.layout === 'MODE2/2352'
                ? RAW_DATA_OFFSET_MODE2
                : this.layout === 'MODE1/2352' ? RAW_DATA_OFFSET_MODE1 : 0;
            this.totalSectors = Math.ceil(this.size / this.sectorSize);
        }

        read(offset, length) {
            return readBytes(this.FS, this.path, offset, length);
        }

        write(offset, bytes) {
            writeBytes(this.FS, this.path, offset, bytes);
        }

        truncate(size) {
            this.FS.truncate(this.path, size);
            this.size = size;
            this.totalSectors = Math.ceil(this.size / this.sectorSize);
        }

        _rawSector(lba) {
            const raw = this.read(lba * RAW_SECTOR, RAW_SECTOR);
            if (raw.length !== RAW_SECTOR) {
                throw new Error(`Short read from disc image at LBA ${lba}.`);
            }
            return raw;
        }

        readSectorData(lba, length = SECTOR_DATA) {
            if (length > SECTOR_DATA) throw new Error('A sector read cannot exceed 2048 bytes.');
            if (this.layout === '2048') {
                const data = this.read(lba * COOKED_SECTOR, length);
                if (data.length !== length) throw new Error(`Short read from disc image at LBA ${lba}.`);
                return data;
            }
            const raw = this._rawSector(lba);
            if (this.layout === 'MODE2/2352' && (raw[18] & 0x20)) {
                throw new Error(`LBA ${lba} is Mode 2 Form 2; only Form 1 files are supported.`);
            }
            return raw.slice(this.dataOffset, this.dataOffset + length);
        }

        sectorDataOffset(lba) {
            if (this.layout === '2048') return lba * COOKED_SECTOR;
            if (this.layout === 'MODE2/2352') {
                const raw = this._rawSector(lba);
                if (raw[18] & 0x20) {
                    throw new Error(`LBA ${lba} is Mode 2 Form 2; only Form 1 files are supported.`);
                }
            }
            return (lba * RAW_SECTOR) + this.dataOffset;
        }

        writeSectorData(lba, inner, bytes) {
            if (this.layout === '2048') {
                this.write((lba * COOKED_SECTOR) + inner, bytes);
                return;
            }
            const raw = this._rawSector(lba);
            if (this.layout === 'MODE2/2352' && (raw[18] & 0x20)) {
                throw new Error(`LBA ${lba} is Mode 2 Form 2; only Form 1 files are supported.`);
            }
            this.write((lba * RAW_SECTOR) + this.dataOffset + inner, bytes);
        }

        readPvd() {
            return this.readSectorData(16);
        }

        volumeLabel() {
            const pvd = this.readPvd();
            let label = '';
            for (let i = 40; i < 72; i++) label += String.fromCharCode(pvd[i]);
            return label.replace(/\s+$/, '');
        }

        /**
         * Reserve sector-aligned space at the end of the image. Returns the
         * first new LBA. Existing bytes are never shifted.
         */
        appendSectors(count) {
            const baseLba = Math.ceil(this.size / this.sectorSize);
            const aligned = baseLba * this.sectorSize;
            if (this.size < aligned) this.truncate(aligned);
            const total = count * this.sectorSize;
            this.truncate(aligned + total);
            if (this.layout !== '2048') {
                const mode = this.layout === 'MODE2/2352' ? 2 : 1;
                for (let i = 0; i < count; i++) {
                    this.write((baseLba + i) * this.sectorSize, makeRawHeader(baseLba + i, mode));
                }
            }
            this.size = aligned + total;
            this.totalSectors = baseLba + count;
            return baseLba;
        }
    }

    global.PsxDiscIO = PsxDiscIO;
    global.PsxDisc = {
        SECTOR_DATA,
        RAW_SECTOR,
        COOKED_SECTOR,
        readBytes,
        writeBytes,
        detectLayout,
    };
})(window);

/**
 * Live view of PlayStation main RAM (2MB at KUSEG/KSEG0/KSEG1).
 *
 * Call these helpers each read. Do not keep the Uint8Array: the WASM heap
 * moves when a disc image grows it, and a saved view would point at the old
 * buffer.
 *
 *   PsxRam.readU16(0x8011A692)  // KSEG0 address, masked to the 2MB block
 */
window.PsxRam = {
    SIZE: 0x200000,

    map(addr) {
        return (addr >>> 0) & 0x1fffff;
    },

    pointer() {
        const mod = window.gameModule;
        if (!mod || typeof mod._get_system_ram_ptr !== 'function') return 0;
        return mod._get_system_ram_ptr() >>> 0;
    },

    bytes() {
        const base = this.pointer();
        const mod = window.gameModule;
        if (!base || !mod || !mod.HEAPU8) return null;
        return new Uint8Array(mod.HEAPU8.buffer, base, this.SIZE);
    },

    readU8(addr) {
        const ram = this.bytes();
        if (!ram) return 0;
        return ram[this.map(addr)];
    },

    readU16(addr) {
        const ram = this.bytes();
        if (!ram) return 0;
        const o = this.map(addr);
        return ram[o] | (ram[(o + 1) & 0x1fffff] << 8);
    },

    readU32(addr) {
        const ram = this.bytes();
        if (!ram) return 0;
        const o = this.map(addr);
        return (ram[o]
            | (ram[(o + 1) & 0x1fffff] << 8)
            | (ram[(o + 2) & 0x1fffff] << 16)
            | (ram[(o + 3) & 0x1fffff] << 24)) >>> 0;
    },

    writeU8(addr, value) {
        const ram = this.bytes();
        if (!ram) return;
        ram[this.map(addr)] = value & 0xff;
    },

    writeU16(addr, value) {
        const ram = this.bytes();
        if (!ram) return;
        const o = this.map(addr);
        const v = value & 0xffff;
        ram[o] = v & 0xff;
        ram[(o + 1) & 0x1fffff] = (v >>> 8) & 0xff;
    },

    writeU32(addr, value) {
        const ram = this.bytes();
        if (!ram) return;
        const o = this.map(addr);
        const v = value >>> 0;
        ram[o] = v & 0xff;
        ram[(o + 1) & 0x1fffff] = (v >>> 8) & 0xff;
        ram[(o + 2) & 0x1fffff] = (v >>> 16) & 0xff;
        ram[(o + 3) & 0x1fffff] = (v >>> 24) & 0xff;
    },
};

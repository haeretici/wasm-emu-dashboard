# PlayStation core

Browser host for PCSX ReARMed. The bundled BIOS is OpenBIOS. The core does not fall back to HLE.

## Files

| Path | Role |
| :--- | :--- |
| `src/psx/pcsx_rearmed/` | Upstream core. Pinned in `src/psx/bios/SOURCE.txt`. |
| `src/psx/frontend/main.c` | Libretro host: video, audio, pad, save state, RAM pointer. |
| `src/psx/bios/openbios.bin` | 512 KiB OpenBIOS image, preloaded at `/bios/openbios.bin`. |
| `src/psx/Makefile.wasm` | `make -f Makefile.libretro platform=emscripten`, then link the host. |
| `js/psx/app.js` | Writes the disc into MEMFS and calls `load_disc`. `locateFile` loads `core.wasm` and `core.data` from `js/psx/`. |
| `js/psx/ram.js` | `PsxRam.readU8` / `readU16` / `readU32` over the live 2MB. |

Build with `./bin/compile.sh psx` after the Emscripten SDK from `INSTALL` is active.

## BIOS

| Rule | Detail |
| :--- | :--- |
| Image | `openbios.bin` only. Core option `pcsx_rearmed_bios` is that filename, not `HLE` and not `auto`. |
| Probe | `frontend/libretro.c` `bios_probe` accepts `openbios.bin` by name when the retail header tag is absent. |
| Failure | If `Config.HLE` is still set after `retro_load_game`, `load_disc` returns 0 and the frame loop does not start. |

## Disc load

| Input | Behavior |
| :--- | :--- |
| One file (`.cue`, `.chd`, `.pbp`, `.img`, `.iso`, `.exe`, or a `.bin` on this page) | Written to `/disc/<name>` and booted. |
| Several files | All written to `/disc/`. Boot file preference: cue, m3u, ccd, pbp, chd, img, iso, exe, bin. |
| `.bin` with PlayStation selected in the library | Stored in the PlayStation library. The dropdown stays on PlayStation. |
| `.bin` on other pages, or with another library selected | Still a Mega Drive ROM. |
| Pad profile | This page keeps the PlayStation button map, including for a `.bin`. Mega Drive button C is mask `0x20`, which this core reads as D-pad Down. |

A cue names its bins. Select the cue and the bins together. The library stores the boot file only; companion bins are not restored from IndexedDB.

## Main RAM

`PsxRam` reads `retro_get_memory_data(RETRO_MEMORY_SYSTEM_RAM)` (2MB, `psxM`).

A KUSEG, KSEG0, or KSEG1 address is masked with `0x1FFFFF`. Example: `0x8011A692` is byte `0x11A692`.

Read through `PsxRam.readU16(addr)` on each sample. Do not keep the `Uint8Array` from `PsxRam.bytes()` across a disc load. The WASM heap can move.

`PsxRam.writeU8` / `writeU16` / `writeU32` are the cheat writes. Same mask, little-endian. Do not keep the byte view.

## Speed

The Configuration column is shared with the other pages. Normal speed defaults to 100% and, at that value, leaves this core’s `emscripten_set_main_loop` clock alone. Any other percent pauses that loop and calls `_run_frame` from JavaScript. Fast forward defaults to 300% and turbo to 450%. Hold the global hotkeys to apply them. Turbo wins when both are held. Those keys start unbound. Pause, reset, save, and load use the same window.

## Cheats

GameShark text, one instruction per line, validated only on this page. A line that is not a known type rejects the whole cheat.

| Form | Meaning |
| :--- | :--- |
| `80XXXXXX YYYY` | 16-bit constant write of `YYYY` at `0x80XXXXXX`. |
| `30XXXXXX 00YY` | 8-bit constant write. |
| `90XXXXXX YYYYYYYY` | 32-bit constant write. |
| `D0` / `E0` / `A0` and their not-equal, less, and greater forms | The next line runs only when the compare matches. |
| `C0` / `C3`–`C6` / `A4` … `00000000 FFFF` | The following lines run only while the compare matches. |
| `50` plus one `30`, `80`, or `90` line | Slide write. |

Enabled cheats are applied from `js/cheats-engine.js` into main RAM. There is no `_add_cheat` on this core. Scratchpad, button jokers, and `A9` / `AA` / `AB` block writes are not accepted.

## Not in this slice

The TAS, Debugger / CDL, and Sprite Editor panels are hidden on this page. Sprite/palette widgets are not fed from PSX VRAM. The CPU is the interpreter (no dynarec). A retail BIOS is not accepted by the host.

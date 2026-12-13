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
| `js/psx/memcards.js` | Per-game memory cards in IndexedDB. Loads them before the frame loop and copies changes back. |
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

A cue names its bins. Select the cue and the bins together. A disc dropped into the browser stores the boot file only; companion bins are not restored from IndexedDB.

Discs in `games/psx` (one folder per disc, cue plus bin) are listed by `games/library.php` and loaded from disk. Those bytes are not written to IndexedDB. The library title is the ISO volume label when it is a name (`WILDARMS2`); a product code such as `SLUS_00447` is ignored and the filename is shown instead. Memory cards stay in IndexedDB. Disc 1 and disc 2 of the same game share one card: the disc number in the filename is ignored, and a card saved under the old per-disc name is reused.

## Memory cards

Each game keeps its own cards in the `memcards` store of `psxEmulatorDDB`. The right column is two drop targets, slot 1 and slot 2. `Wild Arms 2 (USA) (Disc 1).cue` and `(Disc 2)` share those entries. A blank card created by opening the other disc does not replace a card that already holds saves.

| Event | What happens |
| :--- | :--- |
| First boot of a game | Slot 1 is a new formatted card and is written to IndexedDB. Slot 2 stays empty. |
| Later boot | Stored cards are copied into the core before the frame loop runs. |
| Drop on a slot | Replaces that slot. Raw 128 KiB (`.mcr`, `.mcd`, `.srm`), DexDrive `.gme` (3904-byte header), and `.mem` / `.vgs` (64-byte header) are accepted. |
| Create on an empty slot | Formats a blank card, enables the slot, and stores it. Slot 2 starts empty, so this is how a second card is added. |
| While the game runs | The core keeps the image in RAM (`Mcd1Data` / `Mcd2Data`) and does not write a file. The page copies a changed image back about every 1.5s, and again when the tab hides or another game loads. |

Slot 1 is the libretro-managed card. Slot 2 stays `none` until a card is created or imported, which clears `McdDisable` for that slot. Removing slot 2 disables it and deletes its IndexedDB entry. Slot 1 is not removed.

Download writes the live 128 KiB image as `.mcr`.

## Main RAM

`PsxRam` reads `retro_get_memory_data(RETRO_MEMORY_SYSTEM_RAM)` (2MB, `psxM`).

A KUSEG, KSEG0, or KSEG1 address is masked with `0x1FFFFF`. Example: `0x8011A692` is byte `0x11A692`.

Read through `PsxRam.readU16(addr)` on each sample. Do not keep the `Uint8Array` from `PsxRam.bytes()` across a disc load. The WASM heap can move.

`PsxRam.writeU8` / `writeU16` / `writeU32` are the cheat writes. Same mask, little-endian. Do not keep the byte view.

## Speed

The Configuration column is shared with the other pages. Normal speed defaults to 100% and, at that value, leaves this core’s `emscripten_set_main_loop` clock alone. Any other percent pauses that loop and calls `_run_frame` from JavaScript. Fast forward defaults to 300% and turbo to 450%. Hold the global hotkeys to apply them. Turbo wins when both are held. Those keys start unbound. Pause, reset, save, and load use the same window.

## Audio

The SPU still renders at 44100 Hz of emulated time. The page copies that straight to the audio device at 100%. At any other percent, `js/shared/timeStretch.js` time-stretches the stream so the tempo matches the speed and the pitch stays put. NES, SNES, and Mega Drive use that same stretcher. Each grain is copied intact; only a few milliseconds at the join are crossfaded, so two moments are not mixed for the whole buffer. Unlimited keeps tempo at 1 and drops whatever the ring cannot hold. Slowing down clears the queue, so the backlog from the faster tempo is not played late.

The host answers the core options DuckStation’s defaults map onto: reverb on, Gaussian interpolation, XA and CD audio on, frameskip off. This GPU has no true-color path and no PGXP. Dithering is off so the 15-bit pattern is not drawn on top of the quantized color. RGB32 is on for FMVs and other 24-bit screens.

## Picture

The canvas is a 4:3 box with bilinear scaling, on the page and in fullscreen. Framebuffer width still changes with the game; the box does not, so a 256-wide mode is not drawn narrower than a 320-wide one. Horizontal overscan stays cropped. Interlace is `auto`: progressive unless the game needs the fields. Enhanced resolution stays off. That 2× path is a software scale, not DuckStation’s hardware renderer, and the default there is 1×.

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

## TAS playback

The TAS piano roll records and replays port 1 through `set_controller_state`. Each mask is a libretro joypad id (`on_input` in `src/psx/frontend/main.c`), matching `SystemButtonMaps.psx` in `js/shared/systemButtons.js`. The whole pad is replaced on every stepped frame because `load_state` does not restore `pad_bits`.

| Item | Value |
| :--- | :--- |
| Frame step | `_run_frame` (`retro_run`); the core main loop stays cancelled |
| Checkpoint | `_save_state` / `_load_state`, 0x440000 bytes per state (4.45 MB) |
| Default pool | `tasDefaults` in `js/page-system.js`: every 120 frames, 8 rotating, plus frame 0 |
| Export | `systemId`, `romName`, `anchor`, `cheats`, `inputs`, and the frame-0 `snapshots` entry as base64 |
| Actions-only export | Same schema with `anchor: "boot"` and no snapshots; import pins the freshly loaded core instead of resetting |
| Cheat timing | PSX cheats are written before each stepped frame; `paintScreen` skips its own pass while TAS owns the frame |

The exported `inputs` array has one object per frame. Keys are `u` `d` `l` `r` for the d-pad, `s` for Start, `t` for Select, `cross` `circle` `square` `triangle`, and `l1` `l2` `r1` `r2`. A tool that replays the movie must load the frame-0 state when `anchor` is `frame0`, or start from a freshly loaded core when it is `boot`, then for each frame set the pad bits and call `_run_frame`. When `cheats` is present, apply its enabled entries first; a replay without the forced-battle code tests a different battle.

Cheats are applied before each emulated frame, matching the free-run speed driver. Applying them only after a paint lets the field tick overwrite the live record (`0x8011A690`) before the encounter commit reads it, which can drop the forced species from the movie.

Use the actions-only export to test a disc patch: a frame-0 state was captured from the unpatched disc and already holds that disc's code in RAM, so replaying it would skip a pre-boot patch. Load the patched disc, import the actions file, and the log runs from that boot. Arm TAS before the disc boots (or press **Clear** after it loads) so the recorded log starts at frame 0 of a boot, and import right after loading the patched disc (reload the page if it has already been played). PSX does not use the reset import path because `retro_reset` only sets `reset_pending`, which the next `retro_run` consumes; a state captured right after the call is still the old timeline.

## Not in this slice

The Debugger / CDL and Sprite Editor panels are hidden on this page. Sprite/palette widgets are not fed from PSX VRAM. The CPU is the interpreter (no dynarec). A retail BIOS is not accepted by the host.

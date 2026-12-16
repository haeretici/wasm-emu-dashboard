# PlayStation core

Browser host for PCSX ReARMed. The bundled BIOS is OpenBIOS. The core does not fall back to HLE.

## Files

| Path | Role |
| :--- | :--- |
| `src/psx/pcsx_rearmed/` | Upstream core. Pinned in `src/psx/bios/SOURCE.txt`. |
| `src/psx/frontend/main.c` | Libretro host: video, audio, pad, save state, RAM pointer. |
| `src/psx/bios/openbios.bin` | 512 KiB OpenBIOS image, preloaded at `/bios/openbios.bin`. |
| `src/psx/Makefile.wasm` | `make -f Makefile.libretro platform=emscripten`, then link the host. |
| Corresponding source | Distributed `core.js`, `core.wasm`, and `core.data` must be rebuilt from the exact published `src/psx/` tree and build scripts, including the dated local trace modifications. |
| `js/psx/app.js` | Writes the disc into MEMFS and calls `load_disc`. `locateFile` loads `core.wasm` and `core.data` from `js/psx/`. |
| `js/psx/disc.js` | Disc image layout, sector mapping, MEMFS reads/writes, and appended-sector headers. |
| `js/psx/iso.js` | ISO9660 tree, file extents, directory-record writes, PVD volume size, SHA-256. |
| `js/psx/patch.js` | Patch catalog, `patches.txt`/`patch.json` verification, journal, apply, revert, reboot. |
| `patches/library.php` | Catalog and patch-file endpoint under the repository web root. |
| `widgets/patches/` | Disc patch manager popup. |
| `js/plugins.js` | Per-game plugin catalog, IndexedDB state, and plugin cheat groups. |
| `plugins/library.php` | Per-game plugin catalog endpoint. |
| `plugins/psx/wild-arms-2/` | Wild Arms 2 game match plus the `custom_encounter`, `teleport`, `discovery`, and `code_trace` plugins. |
| `widgets/plugins/` | Plugin manager popup. |
| `js/psx/memcards.js` | Per-game memory cards in IndexedDB. Loads them before the frame loop and copies changes back. |
| `js/psx/ram.js` | `PsxRam.readU8` / `readU16` / `readU32` over the live 2MB. |
| `js/psx/trace.js` | `PsxTrace` CDL, indirect-edge, watchpoint, register snapshot, and `exportTraceBundle()` helpers. |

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

## Disc patches

Patches can be applied to the loaded disc copy in MEMFS instead of rebuilding an image for every test. The offline `mkpsxiso`/`edcre`/`xdelta3` path in `WORKFLOW_PATCH.md` is only for an optional distribution image, built when explicitly requested.

| Item | Rule |
| :--- | :--- |
| Source | `projects/<game>/patches/<name>/patches.txt` and `patch.json`. |
| Catalog | `romdashboard/patches/library.php?action=catalog` scans `projects/*/patches/*/patches.txt` when that optional directory exists. |
| Availability | Without the directory, the catalog returns `available: false` and an empty list, and the **Disc Patches** panel stays hidden. Browser-imported patches remain available. |
| Files | `action=file` serves only `patches.txt`, `patch.json`, `README.md`, and `files/**`. |
| Input image | Raw `.cue` + `.bin`, raw `.bin`/`.img`, or a 2048 `.iso`. `.chd` and `.pbp` are rejected. |
| Verification | Every `old` byte, every file `oldSha256`/`oldSize`, and every replacement `newSha256` is checked before a write. |
| Apply | The patcher rewrites the image in MEMFS and calls `load_disc()` again. The page does not generate a new disc. |
| Revert | The journal restores edited bytes, relocates back to the original directory record, and truncates appended sectors. |
| Reboot | `prepareForRom` → `captureRunningGame` → `useCaptured` → `load_disc` → `attachAfterLoad`. Memory cards survive. |
| Savestates | A state captured before the patch holds the old EXE/RAM. Use a memory card or a TAS actions-only file. |
| EDC/ECC | Not regenerated in MEMFS. The in-browser image is a test image and must not be distributed. |
| Storage | Enabled patch ids live in `patches_config`, keyed by the game name with the disc number removed. |

`patches.txt` keeps the existing four-field edit form and the five-field `replace` form. `patch.json` adds metadata and whole-file operations. A grown file uses `mode: "relocate"`: the patcher appends a sector-aligned extent, copies the original file, writes the replacement range, updates the directory record and the PVD volume space size, and verifies the new hash.

```json
{
  "format": 1,
  "name": "Example patch",
  "volume": "EXAMPLE",
  "discs": [1],
  "requiresReboot": true,
  "order": 30,
  "files": [{
    "path": "DATA/EXAMPLE.BIN",
    "source": "files/EXAMPLE.BIN",
    "sourceOffset": 1048576,
    "sourceLength": 2048,
    "oldSize": 1048576,
    "newSize": 1050624,
    "oldSha256": "<pristine sha256>",
    "newSha256": "<replacement sha256>",
    "mode": "relocate"
  }]
}
```

A patch is applied against the pristine image. Enabling a second patch rewrites the journal from scratch; patches are not stacked on an already patched MEMFS file. When the same game is loaded again, enabled patches are applied after the image write and before the first `load_disc()` call. A cue-only reload keeps the patched bin and does not reapply.

SHA-256 uses `crypto.subtle`, so the page must be served from `localhost`, `127.0.0.1`, or HTTPS. A plain HTTP LAN address is not a secure context and the check fails before writing.

On the PlayStation page, **Disc Patches** appears when the optional catalog is available or browser-imported patches exist. **Manage Patches** opens `widgets/patches/`, which lists compatible patches, stores the enabled switches, and offers **Check**, **Apply & Reboot**, **Revert to pristine**, and local folder import. **Manage Plugins** opens the separate `widgets/plugins/` panel; see the next section.

## Plugins

Plugins are per system and per game, and they use a separate state store from disc patches. The catalog is static beside the dashboard:

| Path | Role |
| :--- | :--- |
| `plugins/{systemId}/{gameId}/game.json` | Game title, volume labels, and fallback ROM-name matches. |
| `plugins/{systemId}/{gameId}/{pluginId}/plugin.json` | Plugin name, description, order, and entry page. |
| `plugins/library.php?action=catalog` | Scans the folders and returns only the games that match the loaded disc. |
| `js/plugins.js` | Catalog cache, per-game state, panel summary, and plugin cheat groups. |
| `widgets/plugins/` | **Manage Plugins** list with one enable checkbox per plugin. |
| `plugins_config` | IndexedDB store for enabled ids, saved plugin data, and panel layout. |

The game id is the folder name. A plugin is matched through `game.json` `volumes` first (for example `WILDARMS2`, which is shared by both Wild Arms 2 discs) and through `names` against the ROM filename second. The plugin name in **Manage Plugins** opens the plugin entry page in its own window; the page walks the opener chain back to the emulator window that owns `GamePlugins`.

Plugin cheat lines are collected into `__pluginCheatGroups`, separate from the user's `__psxCheatGroups`. `applyActivePsxCheats()` runs both lists every frame, so enabling or disabling a plugin never drops codes saved in the Cheats widget.

| State key | Content |
| :--- | :--- |
| `plugins_{systemId}_{gameId}` | `{ enabled: [...], data: { "gameId/pluginId": {...} } }` |
| `panel_state_{systemId}` | `{ panelId: collapsed }` for the right-column panels. |

### Custom Encounter (Wild Arms 2)

`plugins/psx/wild-arms-2/custom_encounter/` forces species A/B and counts into the live encounter record. The species list comes from `projects/wa2/docs/data/monsters.csv` and the group list from `projects/wa2/docs/data/encounters.csv` through the plugin's `api.php`. The plugin is valid on both discs.

The **Encounter group** selector loads a whole 6-byte group: species A/B, both counts, and the extra group bytes. A text filter above the select narrows the list by group id or species name; the Species A and B selects have the same filter by name, id, or level. Manual species/count edits clear the group id but keep the flags; selecting `— custom —` clears both. The group id selects the battle flag bits through `0x8009E220` (table `0x8001E3D8`, flags at `0x800FB2BC`).

| Field | Cheat | RAM |
| :--- | :--- | :--- |
| Group id | `8011A690 xxxx` | `0x8011A690` (`live +0`) |
| Species A | `8011A692 xxxx` | `0x8011A692` (`live +2`) |
| Species B | `8011A694 xxxx` | `0x8011A694` (`live +4`) |
| Counts | `8011A696 yyyy` | low byte A at `+6`, high byte B at `+7` |
| Group byte 4 | `3011A69B 00xx` | `0x8011A69B` (`live +11`) |
| Group byte 5 high | `3011A69C 00xx` | `0x8011A69C` (`live +12`) |
| Group byte 3 low | `3011A69D 00xx` | `0x8011A69D` (`live +13`) |

The counts word is little-endian: A count `1` and B count `0` produce `8011A696 0001`. Count `0` leaves that seat empty, and the plugin writes species `0` for the empty seat. The legacy `80027542 4974` TOC-span code is not part of the live encounter record and is not generated.

The plugin also has an optional battle-arena override, off by default. It writes the live `+8` byte, the arena pack index `0..142`.

| Field | Cheat | RAM |
| :--- | :--- | :--- |
| Arena index | `3011A698 00xx` | `0x8011A698` (`live +8`), copied to `0x800FB2A4` |

The battle loader uses that byte as the arena pack index: texture TOC `2 * id + 3`, mesh TOC `2 * id + 4`. **Read current values** fills the index from live `+8` and shows the value currently at `0x800FB2A4`. The toggle and index are stored with the encounter data in IndexedDB.

The plugin also has an optional battle-camera override, off by default. It writes camera `2` at `0x800FB41C` in static mode. The toggle, the per-field override flags, and the six coordinates are stored with the encounter data in IndexedDB. **Read current values** fills the fields from the live camera `2` bytes without enabling the override. Up to `20` user presets, stored in `camera.presets`, capture the six coordinates and the Mode checkbox; selecting one applies it.

| Field | Cheat | RAM |
| :--- | :--- | :--- |
| Mode `0` | `300FB41D 0000` | `0x800FB41D` (`+1`) |
| Position X/Y/Z | `800FB43C`, `800FB43E`, `800FB440` | `+0x20` |
| Target X/Y/Z | `800FB444`, `800FB446`, `800FB448` | `+0x28` |

Coordinates are signed `int16`. Each field has its own override checkbox; only checked fields emit a code. Unchecking the mode field leaves the game camera mode alone. Enabling the override while the encounter is off still applies the camera codes, because the stored `active` flag is `encounterActive || camera.enabled`.

### Teleport (Wild Arms 2)

`plugins/psx/wild-arms-2/teleport/` lists the `1,133` exported canonical rooms with labels matching the model viewer (`<Area Name> (#XXXX)` or `Stage #XXXX`), plus the two direct world-map stages and `78` map city/area entrance targets from the world-map spots. The target list comes from `projects/wa2/docs/data/room_connections.json` through `api.php`. Selecting a list label only fills the form; **Go** writes the live Event VM opcode `0x0D` warp state through `PsxRam` and requires the plugin to be enabled.

| Field | Location |
| :--- | :--- |
| Stage id | `lh` at `0x8011A6F0 + 0x806` |
| Event image | `sh` at `0x8011A6F0 + 0x10 + stage_id * 2` |
| `STGMAP` TOC | `sh` at `0x8011A6F0 + 0x18 + stage_id * 2` |
| Spawn X/Y/Z | `sh` at `0x8011AF0C / 0E / 10`, and player struct `+0x28 / 2A / 2C` |
| Facing | player struct `+0x2E`, plus byte `+0x15` for explicit facing; `-1` copies the pointer at `field + 0x818` |
| Sound banks | `sh` at `field + 0x0A` (SFX TOC) and `field + 0x08` (BGM TOC) |
| Pending load | `0x800F5FA4 \|= 1`, `0x800F5F10 = 0xFFFF`, `0x800F5F5A = 0x0E` with banks or `0x06` without |

`22` room entries remain listed but disabled because no exported event image or nonzero spawn exists. Spawn preference is a world-map entrance, cross-area entrance, unconditional incoming edge, conditional incoming edge, or the room default spawn. A map entrance entry writes the room TOC/image/spawn from the world-map spot edge. The plugin is valid on both discs.

### Discovery Flags (Wild Arms 2)

`plugins/psx/wild-arms-2/discovery/` lists the `59` named world-map spots with exported discoverable/discovered story flag pairs from `projects/wa2/docs/data/discovery_findings.md` through `api.php`. Each row has a `Name` and radio buttons for **Non-Discoverable**, **Discoverable**, and **Discovered**. The current state is read from live RAM when the window opens or **Refresh status** is pressed; nothing is written until **Apply** is pressed. The plugin is valid on both discs.

| Meaning | Story flag location |
| :--- | :--- |
| Story flag `0..2047` byte | `0x800F65B0 + (flag >> 3)` |
| Story flag bit | `(byte >> (flag & 7)) & 1` |
| Non-Discoverable | Clear discoverable and discovered flags |
| Discoverable | Set discoverable flag, clear discovered flag |
| Discovered | Set discovered flag; keep discoverable flag as-is |

An existing discovered spot may have the discoverable bit already clear, so **Discovered** only sets the discovered flag. Direct-entry world-map spots without exported discovery flags are not listed. Live writes use `PsxRam.readU8` / `writeU8` and require the plugin to be enabled.

### Code Trace (Wild Arms 2)

`plugins/psx/wild-arms-2/code_trace/` is a read-only `kind: "inspector"` plugin driven by `PsxTrace`. It emits zero GameShark codes and never calls `PsxRam.write*`. `api.php` accepts only HTTP GET/HEAD and `action=summary`; it projects `projects/wa2/ana.json`, host `.syms`, battle symbols, and the static index (`build/psx_index/wa2/*.json`) into resident-image anchors, compact function spans, and merged symbol names.

| Panel / control | Behavior |
| :--- | :--- |
| Record / Pause / Reset | Sets `PsxTrace` flags to `0x0F`, then `0`, or calls `reset()`. |
| Resident images | Matches each image's three anchor words through `PsxRam.readU32`. Tracks `overlay_epoch` changes with frame and previous/current image tags. The two `SCUS_944.84`/`SCUS_944.98` bootstraps share anchors and are selected from the disc name. |
| Coverage summary | Scans the CDL for active-image functions; filters by module and status; shows branch sites and partial branches (`BR_TAKEN xor BR_FALL`). |
| Indirect calls | Lists `jalr`/`jr` edges from `PsxTrace.edges()` with symbol offsets and hit counts. |
| Watchpoints | Arms up to 16 VA ranges (`EXEC`, `READ`, `WRITE`, `DMA`, or combinations) via `setWatch`, lists the last 150 hits from `events()`, and shows a 64-byte live hex/word RAM peek. |
| Export | Downloads `trace_bundle.json` v1 for the current scenario label and resident images. |

To capture a TAS run: open the plugin, press **Record**, replay the `tas/*.json` movie, press **Pause**, then **Export trace_bundle.json**. Import offline with `python3 bin/psx_ana.py trace import <bundle.json>`, then inspect merged coverage with `slice`, `refs`, and `unreached`. The host runtime emits the same schema with `./build/wa2 --trace-out <bundle.json>`.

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

## Trace Telemetry

`PsxTrace` drives the opt-in core hooks in `src/psx/frontend/trace.{h,c}`. Flags stay zero during normal play. The 2 MB CDL bitmap is the `get_active_cdl_ptr()` / `get_active_cdl_size()` buffer; indirect edges use a 4096-entry table; watchpoint events use a 4096-record ring.

| Item | Value |
| :--- | :--- |
| Flags (`PsxTrace.FLAGS`) | `CDL_EXEC` `0x01`, `CDL_DATA` `0x02`, `EDGES` `0x04`, `WATCH` `0x08` |
| CDL bits (`PsxTrace.CDL`) | `EXEC` `0x01`, `ENTRY` `0x02`, `BR_TAKEN` `0x04`, `BR_FALL` `0x08`, `READ` `0x10`, `WRITE` `0x20`, `DMA` `0x40`, `OVERWRITTEN` `0x80` |
| Watch kinds (`PsxTrace.WATCH`) | `EXEC` `1`, `READ` `2`, `WRITE` `4`, `DMA` `8` |
| Methods | `setFlags` / `getFlags` / `reset`, `cdlBytes` / `readCdl`, `edges`, `setWatch` / `clearWatches`, `events`, `getRegsSnapshot`, `getFrame` / `getOverlayEpoch` |
| Export | `exportTraceBundle(options)` returns schema v1 (`trace_bundle.json`); `stringifyTraceBundle(options)` returns pretty JSON. `options.images` is `[{name, start, end}]` for image tags. |

Every accessor builds a view from the live `HEAPU8.buffer`. Do not keep a returned view or a raw pointer across a core call: `ALLOW_MEMORY_GROWTH=1` can move the heap.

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

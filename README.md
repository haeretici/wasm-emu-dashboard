# WASM Emu Dashboard

A web-based retro gaming suite running NES, SNES, Sega Genesis/Mega Drive, and PlayStation emulators inside your browser. High-performance C/C++ emulator cores are compiled to WebAssembly (Emscripten) and driven by a lightweight vanilla JavaScript frontend.

![WASM Emu Dashboard Interface](docs/emulator.png)
*Main emulator interface featuring canvas rendering, audio output, save states, and dashboard controls.*

---

## 🚀 Features

- **WebAssembly Power**: Emulation cores compiled to WASM for native-like performance directly in modern browsers.
- **Vanilla JavaScript Frontend**: Clean, bundler-less frontend implementation using responsive Bootstrap 5 styling.
- **Game library**: With PHP, ROMs in `games/nes`, `games/snes`, `games/sega`, and `games/psx` show up in the library and are not copied into IndexedDB. `games/library.php` keeps their titles in `games/manifest.json` and reads a header again only when a file is added, removed, or replaced. SNES, Genesis, and PlayStation titles come from the ROM when the header has a name (a PlayStation product code such as `SLUS_00447` is skipped). A ROM dropped into the browser is stored in IndexedDB only when that file is not already in `games/`. Save states, screenshots, and memory cards stay in IndexedDB after a ROM is removed.

  ![IndexedDB ROM Library](docs/game-library.png)
  *Local ROM library interface for uploading, organizing, and launching games.*

- **Save States**: Integrated state saving (up to 10 slots per game) using gzip-compressed WASM memory snapshots stored in IndexedDB. A slot dropdown picks which state to load or overwrite; auto-increment (on by default, stored in `localStorage`) advances to the next slot on each save. The IndexedDB management panel can erase every slot for the loaded game.
- **TAS Piano Roll** (Tool-Assisted Speedrun style tools for NES, SNES, Genesis, and PlayStation):
  - **Enable TAS** is off until checked. TAS hotkeys do nothing until then, so a stray key does not step the core or take savestates.
  - **Live REC** (~60 fps) captures held controller input while the movie advances.
  - **Frame step** for frame-perfect polish; pauses live capture while REC stays armed. Default key is `F`.
  - **Play / Play from start** replays the input log with TAS-driven single-frame steps (emulator free-run stays off).
  - **Timeline scrub** and **checkpoint navigation** (`« CP` / `» CP`) land on green-zone savestates (default every 60 frames; every 120 frames on PlayStation).
  - **Rerecord workflow**: scrub or step back while REC is on → transport stays **paused** so you can aim; later checkpoints remain until you **commit overwrite** (Play, live resume, or frame-step). Then the future branch is truncated.
  - **Clear** wipes the piano roll and all TAS checkpoints and re-pins the live core as frame 0.
  - **Import / Export** movie JSON (system id, ROM name, active cheats, frame list, and the frame-0 savestate so a replay starts from the exact same state). **Export actions only** writes the same input log without that savestate, so an import pins the freshly loaded core and boots a patched disc before replaying.
- **Emulation speed** (Configuration column): a DuckStation-style percent list. Normal speed defaults to **100% (Normal Speed)** and changes the frame clock immediately. **Fast forward** defaults to **300%** and **turbo** to **450%**. Hold their hotkeys to apply them. Turbo wins if both are held.
- **Global Hotkeys** (Configuration column): one window for pause, reset, save state, load state, fast forward, turbo, and the TAS transport keys. TAS defaults are Space, Home, R, F, `[`, and `]`. The emulator actions start unbound. Assigning a key that another global action already uses, or that any system's controller profile uses, asks first. Confirming clears the other global action. Controller bindings stay.
- **Cheats Manager** (per console):
  - Popup widget stores per-game codes in IndexedDB. The code field is a text area, one code per line.
  - **NES / SNES / Genesis:** Game Genie, or hex `ADDR:VAL` (`ADDR:VAL:COMPARE` on NES).
  - **PlayStation:** GameShark lines such as `8011A692 0167` and `9011AEEC 0098967F`. Applied to main RAM each frame.
  - Enabled cheats are **re-applied automatically** when the same ROM is loaded again.
  - See [Cheats](#-cheats) for formats and Pro Action Replay notes.
- **Disc Patches** (PlayStation):
  - The **Disc Patches** panel lists manifests from `projects/<game>/patches/` and applies them to the loaded disc copy in the core MEMFS.
  - **Check** verifies every old byte and hash without writing. **Apply & Reboot** rewrites the test image and calls `load_disc()` again.
  - A grown file uses `patch.json` `mode: "relocate"`. If the optional patch directory is absent, the panel stays hidden; patches imported from a local folder remain available.
  - Savestates and TAS frame-0 states from before the patch are invalid; memory cards are preserved.
- **Plugins** (PlayStation):
  - The **Plugins** panel lists per-game tools from `plugins/<system>/<game>/`; the first one, **Custom Encounter**, forces a Wild Arms 2 field fight by encounter group or custom species/counts and has optional battle-arena and battle-camera overrides with saved camera presets. Plugin settings and the panel layout are stored in IndexedDB.
- **Advanced Emulation Tools**:
  - **Sprite Editor** panel (NES, SNES, Genesis) opens the CHR ROM and CHR State windows. PlayStation does not show this panel.
  - **Debugger / CDL** panel on the same three systems. Code/Data Logger export captures executed game paths.
  - Custom gamepad profiling.

  ![Sprite Viewer and CDL Logger](docs/sprite-editor-and-cdl.png)
  *Graphics debugging with CHR/Sprite Viewer and Code/Data Logger (CDL).*

  ![Gamepad Configuration](docs/gamepad-config.png)
  *Gamepad configuration. Each console draws its own pad, with buttons in their hardware positions.*

---

## 🎮 TAS quick reference

![TAS Piano Roll Interface](docs/TAS.png)
*TAS Piano Roll tool showing frame timeline, checkpoint navigation, and rerecord controls.*

| Action | UI | Default key |
|--------|----|-------------|
| Arm the controller | **Enable TAS** | Off by default. Transport and TAS hotkeys stay inert until checked. |
| Toggle live record | **REC** | `R` |
| Pause / resume transport | **Play** | `Space`. With REC on: pauses or resumes overwrite from the cursor. |
| Frame advance | **Step** | `F`. One frame; if REC is on, overwrites that frame. |
| Play movie | **Play** (REC off) | Replays the log from the current frame. |
| Play from start | **Start** | `Home`. Seeks to movie frame 0, then plays. |
| Previous checkpoint | **« CP** | `[`. Stays paused; does not discard later checkpoints. |
| Next checkpoint | **» CP** | `]`. Jumps to the next cached green zone. |
| Clear roll + CPs | **Clear** | Confirms first; re-pins current emulator state as frame 0. |
| Import / Export | **Import** / **Export** | JSON movie file (input log + frame-0 state + active cheats). **Export actions only** leaves the state out (boot anchor). |

Change the keys from **Global Hotkeys** in the Configuration column. One key per action.

**Rerecord tip:** record a segment → `« CP` (or scrub) to an earlier green zone → aim while paused → Play (or Step) to overwrite from that point. Until you resume write, `» CP` still walks the old path.

---

## 🕹️ Cheats

![Cheats Manager Widget](docs/cheats.png)
*Cheats Manager widget displaying active Game Genie codes and memory patches.*

Open **Cheats** from the main menu while a game is running. Codes are stored per system + ROM name (`js/cheats-engine.js` + `widgets/cheats/`). NES, SNES, and Genesis go through each core’s `_add_cheat` / `_clear_cheats` exports. PlayStation is written from JavaScript into the live 2MB RAM mirror.

The code box is a text area. Blank lines are ignored. A cheat is saved only when every line is valid for the console that is open.

### Supported formats

| Input | Systems | Notes |
|-------|---------|--------|
| **Game Genie** (letters, optional hyphens) | NES, SNES, MD | Decoded by `systemId`. One code per line. |
| **Hex** `ADDR:VAL` | NES, SNES, MD | e.g. `00A4:FF`. One patch per line. |
| **Hex** `ADDR:VAL:COMPARE` | NES (compare) | Only replace when the original byte matches |
| **GameShark** `XXXXXXXX YYYY` or `XXXXXXXX YYYYYYYY` | PlayStation | One instruction per line. See below. |

**Game Genie examples**

| System | Length | Example |
|--------|--------|---------|
| NES | 6 or 8 letters | `SXIOPO`, `GOSSIP`, `ZEXPYGLA` |
| SNES | 8 chars (`XXXX-XXXX`) | `C28A-6D0F` |
| Genesis / Mega Drive | 8 chars (`XXXX-XXXX`) | `REVT-AA8W` |

Hyphens are ignored (`REVT-AA8W` ≡ `REVTAA8W`).

### PlayStation GameShark

The first byte is the type. The other three address bytes are the offset from `0x80000000` (so `8011A692` is main RAM `0x11A692`). Writes are little-endian.

| Example | Type | Effect |
|---------|------|--------|
| `8011A692 0167` | `80` | 16-bit constant write |
| `3011A692 00FF` | `30` | 8-bit constant write |
| `9011AEEC 0098967F` | `90` | 32-bit constant write |
| `D011A692 0001` then a write | `D0` | Run the next line only when the 16-bit value matches |
| `C011A692 0001` … `00000000 FFFF` | `C0` | Run the following lines only while the 16-bit value matches |

Also accepted: bit set/clear (`31` `32` `81` `82` `91` `92`), increment/decrement (`10` `11` `20` `21` `60` `61`), the other compare lines (`D1`–`D3`, `E0`–`E3`, `A0`–`A3`), master codes (`C3`–`C6`, `A4`), and a two-line `50` slide into an `30`, `80`, or `90` write.

Scratchpad codes, button jokers, copy/find-replace, and DuckStation block writes (`A9` / `AA` / `AB`) are rejected so they are not stored as if they worked. A multi-line cheat is rejected if any line is rejected.

Enabled codes are poked again each painted frame at 100% speed, and once per emulated frame at any other speed.

### How codes are applied

| System | Core behavior |
|--------|----------------|
| **NES** | Intercept CPU reads at the decoded address (classic Game Genie style, including 8-letter compare). Each line is one patch. |
| **SNES** | Write through Snes9x’s cheat list (`S9xAddCheat` / `S9xDeleteCheats`). Each line is one patch. |
| **MD** | Patch 16-bit words in cartridge ROM (Game Genie word patches). Each line is one patch. |
| **PlayStation** | No core cheat export. `PsxRam.writeU8` / `writeU16` / `writeU32` on the 2MB mirror. |

### Pro Action Replay

**Not auto-detected** as a separate format. Compact PAR strings (e.g. SNES `7E0A4A63`) are **not** decoded as Action Replay — they would be misread as Game Genie.

To use PAR-style RAM/ROM patches today, enter them as hex:

```text
7E0A4A:63
```

(Address and value separated by `:`.)

### Tips

1. Load the ROM first, then open the Cheats widget (or rely on auto-apply after a previous save).
2. Toggle **Enabled** or save a code to push the list into the emulator immediately.
3. Use a code for the **same ROM region/version** the game expects (USA vs Europe often differ).
4. Invalid codes are rejected on save; the status bar reports how many cheats were applied.

---

## 🛠️ Supported Systems

| System | Page | systemId | Core |
|--------|------|----------|------|
| **NES** | `index.html?system=nes` | `nes` | Custom / Nestopia-family WASM core |
| **SNES** | `index.html?system=snes` | `snes` | Snes9x (WASM) |
| **Genesis / Mega Drive** | `index.html?system=md` | `md` | Genesis Plus GX (WASM) |
| **PlayStation** | `index.html?system=psx` | `psx` | PCSX ReARMed (WASM) + OpenBIOS |

NES, SNES, and Genesis share the dashboard shell (library, save states, TAS piano roll, Debugger / CDL, and Sprite Editor). Debugger / CDL and Sprite Editor stay hidden on PlayStation. PlayStation uses the same shell for library, input, save states, TAS piano roll, live main-RAM reads, and per-game memory cards. See [docs/psx.md](docs/psx.md).

---

## 💻 How to Build & Run

### 1. Prerequisite: Emscripten SDK (OPTIONAL)
Install Emscripten to compile the C/C++ emulation cores into WebAssembly:

See the [INSTALL](INSTALL) 

### 2. Compile Emulator Cores (OPTIONAL)
Compile the source code of the emulators into WebAssembly binary files:

```bash
# Compile all cores
./bin/compile.sh

# PlayStation only (PCSX ReARMed + bundled OpenBIOS)
./bin/compile.sh psx
```

For a distributed PlayStation build, rebuild from the exact source tree being published and distribute equivalent access to that same tree, including the local trace modifications and build scripts. Keep the generated `core.js`, `core.wasm`, and `core.data` on the same revision as their corresponding source.

### 3. Run Dev Server
Serve the static dashboard with any static file server (examples):

```bash
# PHP lists ROMs placed in games/{nes,snes,sega,psx}
php -S localhost:8080

# A static server still runs the emulators. The library then uses IndexedDB only.
python3 -m http.server 8080
```

Access the dashboard pages in your browser:
* **NES**: `http://localhost:8080/index.html?system=nes` (default)
* **SNES**: `http://localhost:8080/index.html?system=snes`
* **Genesis**: `http://localhost:8080/index.html?system=md`

### 4. Compile Compact View Stylesheets (SASS) (OPTIONAL)
If you modify stylesheet files in the `scss/new` folder, recompile the stylesheet into the `build` directory:

```bash
node build-styles.mjs
```

---

## 📄 License & Attribution

This project is published under a **split licensing model**:

- **Original frontend and server-side code**: HTML, JavaScript, CSS, PHP endpoints, and templates are licensed under the **MIT License**. See [LICENSE](LICENSE).
- **Emulator cores (`src/`)**: Belong to their respective owners. The PlayStation core and linked browser host use GPL v2; OpenBIOS uses MIT. The **SNES (Snes9x)** and **Genesis (Genesis Plus GX)** cores retain their **non-commercial, personal-use restrictions**.
- **Source and notices**: The **Source** link in the application opens the corresponding public source repository. See [NOTICE](NOTICE) for component licenses, interoperability-data provenance, trademark status, and donation terms. Voluntary donations do not grant commercial rights or override third-party licenses.

This is an unofficial project, without affiliation or endorsement from the owners of the referenced game and platform names.

---

## 🌐 Connect with Me

Stay updated with my projects, coding sessions, and videos:

- **YouTube**: [tcviana](https://www.youtube.com/tcviana)
- **X (formerly Twitter)**: [@haeretici](https://x.com/haeretici)

---

## 💖 Support the Project (Crypto Donations)

If you find this project useful and would like to support its development, you can make a cryptocurrency donation to the following addresses:

* **BNB Chain / Ethereum / Polygon / OP / Linea / Base / Arbitrum (EVM)**:  
  `0xfE5Fc67Fe92234cB079B521EC7f9ad9c23da2AA8`

* **Solana (SOL)**:  
  `EjPqM1cX5nhkqdb7GK7z5aF9ayRswPUwPd5VnVP1PVVL`

* **Tron (TRX)**:  
  `TP3Ncy8RVYKJPkVBbrrMD8WsDmPkRCLArG`

* **Bitcoin (BTC)**:  
  `bc1qqk5s3rmvxe3mlhtzr07xnp44ap6yu95ksva703`

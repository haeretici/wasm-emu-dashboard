/**
 * Client-side page system config (replaces index.php system selection).
 * Resolves ?system= from the URL and applies UI + core script loading.
 */
(function (global) {
    const AVAILABLE_SYSTEMS = {
        nes: {
            name: 'NES',
            platform: 'NES',
            systemId: 'nes',
            canvasWidth: 256,
            canvasHeight: 240,
            romAccept: '.nes',
            // TAS piano roll, CDL export, and CHR viewer are implemented for this core.
            features: { tas: true, debugger: true, spriteEditor: true },
            scripts: [
                'js/nes/core.js',
                'js/shared/timeStretch.js',
                'js/shared/stretchPlayback.js',
                'js/nes/apu.js',
                'js/nes/app.js'
            ]
        },
        snes: {
            name: 'SNES',
            platform: 'SNES',
            systemId: 'snes',
            canvasWidth: 256,
            canvasHeight: 224,
            romAccept: '.sfc,.smc',
            features: { tas: true, debugger: true, spriteEditor: true },
            scripts: [
                'js/snes/core.js',
                'js/shared/timeStretch.js',
                'js/shared/stretchPlayback.js',
                'js/snes/apu.js',
                'js/snes/app.js'
            ]
        },
        md: {
            name: 'Sega',
            platform: 'Sega',
            systemId: 'md',
            canvasWidth: 256,
            canvasHeight: 224,
            romAccept: '.md,.bin,.gen,.smd',
            features: { tas: true, debugger: true, spriteEditor: true },
            scripts: [
                'js/md/genesis.js',
                'js/shared/timeStretch.js',
                'js/shared/stretchPlayback.js',
                'js/md/apu.js',
                'js/md/app.js'
            ]
        },
        psx: {
            name: 'PlayStation',
            platform: 'PlayStation',
            systemId: 'psx',
            canvasWidth: 320,
            canvasHeight: 240,
            romAccept: '.cue,.bin,.img,.iso,.chd,.pbp,.exe,.ccd,.mds,.m3u',
            multiple: true,
            // No CDL buffer, and the CHR viewer does not read PSX VRAM.
            // Memory cards, disc patches, and plugins live in the right column.
            features: { tas: true, debugger: false, spriteEditor: false, memcards: true, patches: true, plugins: true },
            // One PCSX ReARMed state is 0x440000 bytes. Keep the rotating pool
            // small (8 x 4.45 MB) and snapshot every 2 s at 60 fps.
            tasDefaults: { cacheInterval: 120, maxCacheEntries: 8 },
            scripts: [
                'js/psx/core.js',
                'js/shared/timeStretch.js',
                'js/shared/stretchPlayback.js',
                'js/psx/apu.js',
                'js/psx/ram.js',
                'js/psx/trace.js',
                'js/psx/memcards.js',
                'js/psx/disc.js',
                'js/psx/iso.js',
                'js/psx/patch.js',
                'js/psx/app.js'
            ]
        }
    };

    const VALID_SYSTEM_IDS = Object.keys(AVAILABLE_SYSTEMS);

    function resolveSystemId(defaultSystemId = 'nes') {
        const fromQuery = new URLSearchParams(global.location.search).get('system');
        if (fromQuery && VALID_SYSTEM_IDS.includes(fromQuery)) {
            return fromQuery;
        }
        return defaultSystemId;
    }

    function getConfig(systemId) {
        return AVAILABLE_SYSTEMS[systemId] || AVAILABLE_SYSTEMS.nes;
    }

    /**
     * Apply system-dependent labels, links, canvas size, and body id.
     * Call once before shared app scripts so getPageSystemId() works.
     */
    function applyPageSystem() {
        const systemId = resolveSystemId();
        const config = getConfig(systemId);

        global.PageSystemConfig = config;

        if (document.body) {
            document.body.id = `${config.systemId}-container`;
        }

        document.title = `${config.platform}: WebAssembly Suite`;

        const platformLabel = document.getElementById('platformMenuLabel');
        if (platformLabel) {
            platformLabel.textContent = `Platform: ${config.platform}`;
        }

        const platformActive = document.getElementById('canvasPlatformLabel');
        if (platformActive) {
            platformActive.textContent = config.platform;
        }

        const statusSystem = document.getElementById('statusSystemId');
        if (statusSystem) {
            statusSystem.textContent = config.systemId.toUpperCase();
        }

        const romInput = document.getElementById('romFileInput');
        if (romInput) {
            romInput.accept = config.romAccept;
            romInput.multiple = !!config.multiple;
        }

        const canvas = document.getElementById('gameCanvas');
        if (canvas) {
            canvas.width = config.canvasWidth;
            canvas.height = config.canvasHeight;
        }

        document.querySelectorAll('[data-platform-link]').forEach((link) => {
            const id = link.getAttribute('data-platform-link');
            link.href = `index.html?system=${id}`;
            link.classList.toggle('active', id === config.systemId);
        });

        document.querySelectorAll('[data-widget-system]').forEach((link) => {
            const base = link.getAttribute('data-widget-system');
            link.href = `${base}?systemId=${config.systemId}`;
        });

        const features = config.features || {};
        document.querySelectorAll('[data-feature]').forEach((element) => {
            element.classList.toggle('d-none', !features[element.getAttribute('data-feature')]);
        });
        const featurePanels = [
            ['tasPanel', !!features.tas],
            ['debuggerPanel', !!features.debugger],
            ['spritePanel', !!features.spriteEditor],
            ['memcardPanel', !!features.memcards],
            // PsxPatcher reveals this panel after probing the optional catalog.
            ['patchPanel', false],
            ['pluginsPanel', !!features.plugins]
        ];
        featurePanels.forEach(([id, visible]) => {
            const panel = document.getElementById(id);
            if (panel) panel.classList.toggle('d-none', !visible);
        });

        return config;
    }

    /**
     * Inject emulator core scripts synchronously while the document is still
     * parsing (via document.write). Preserves load order and window "load"
     * timing expected by EmulatorRuntime.scheduleBoot().
     */
    function writeCoreScripts() {
        const config = global.PageSystemConfig || getConfig(resolveSystemId());
        const scripts = config.scripts || [];

        for (const src of scripts) {
            // Safe while document is open; keeps the same blocking semantics as PHP.
            document.write(`<script src="${src}"><\/script>`);
        }
    }

    global.PageSystem = {
        AVAILABLE_SYSTEMS,
        VALID_SYSTEM_IDS,
        resolveSystemId,
        getConfig,
        applyPageSystem,
        writeCoreScripts
    };

    // Apply as soon as this script runs (placed after body content, before globals.js).
    if (document.body) {
        applyPageSystem();
    } else {
        document.addEventListener('DOMContentLoaded', applyPageSystem);
    }
})(window);

/**
 * Plays a core's sample queue through a ScriptProcessor.
 * At 100% the core's own pull is copied straight through.
 * Any other speed feeds js/shared/timeStretch.js so tempo follows
 * the emulator and pitch stays put. Unlimited (0%) stays at tempo 1
 * and lets the ring drop. Slowing down clears the queue, or the
 * backlog from the faster tempo would play late.
 */
var EmuStretchPlayback = (function () {
    var PULL = 2048;

    function playbackTempo() {
        var percent = 100;
        if (window.GlobalHotkeys && typeof window.GlobalHotkeys.heldSpeedPercent === 'function') {
            var held = window.GlobalHotkeys.heldSpeedPercent();
            if (held !== null && held !== undefined) percent = held;
            else if (window.SpeedSettings) percent = window.SpeedSettings.getEmulationPercent();
        } else if (window.SpeedSettings) {
            percent = window.SpeedSettings.getEmulationPercent();
        }
        if (!percent) return 1;
        return percent / 100;
    }

    /**
     * Copy up to maxFrames real frames out of a planar core buffer.
     * Layout is left[0..n), right[PULL..PULL+n). Silence is not invented:
     * the caller asks only for samples get_audio_queued reported.
     */
    function pullPlanar(maxFrames) {
        var queued = gameModule._get_audio_queued() | 0;
        var n = Math.min(maxFrames, queued);
        var left;
        var right;
        var got = 0;
        if (n < 0) n = 0;
        left = new Float32Array(n);
        right = new Float32Array(n);
        while (got < n) {
            var chunk = Math.min(PULL, n - got);
            var ptr = gameModule._fill_audio_buffer(chunk);
            var sound;
            if (!ptr) break;
            sound = new Float32Array(gameModule.HEAPF32.buffer, ptr, PULL * 2);
            left.set(sound.subarray(0, chunk), got);
            right.set(sound.subarray(PULL, PULL + chunk), got);
            got += chunk;
        }
        return { n: got, left: left, right: right };
    }

    function writePulled(outL, outR, frames, srcL, srcR, n) {
        var i;
        if (n <= 0) {
            outL.fill(0);
            if (outR) outR.fill(0);
            return;
        }
        for (i = 0; i < n && i < frames; i++) {
            outL[i] = srcL[i];
            if (outR) outR[i] = srcR[i];
        }
        if (n < frames) {
            var fade = Math.min(64, n);
            for (i = 0; i < fade; i++) {
                var gain = 1 - (i + 1) / fade;
                outL[n - fade + i] *= gain;
                if (outR) outR[n - fade + i] *= gain;
            }
            for (i = n; i < frames; i++) {
                outL[i] = 0;
                if (outR) outR[i] = 0;
            }
        }
    }

    /**
     * opts.active(): false writes silence and forgets the stretch state.
     * opts.canStretch(): false keeps the direct path (old core, no queue export).
     * opts.direct(outL, outR, frames) is the 100% copy.
     * opts.pull(maxFrames) returns {n, left, right} of real samples.
     * opts.clear() drops the core queue. Used when tempo falls.
     */
    function create(opts) {
        var stretch = PsxTimeStretch.create();
        var lastTempo = 1;
        var wasActive = false;

        function process(outL, outR) {
            var frames = outL.length;
            var tempo;
            var want;
            var pulled;
            var scratchL;
            var scratchR;
            var written;
            if (!opts.active()) {
                stretch.reset();
                lastTempo = 1;
                wasActive = false;
                outL.fill(0);
                if (outR) outR.fill(0);
                return;
            }
            /* Samples can pile up while the device is silent. Drop them or
               playback stays late after the context starts. */
            if (!wasActive) {
                stretch.reset();
                opts.clear();
                lastTempo = 1;
                wasActive = true;
            }
            tempo = playbackTempo();
            if (tempo < lastTempo) {
                stretch.reset();
                opts.clear();
            }
            lastTempo = tempo;
            if (tempo === 1 || !opts.canStretch()) {
                opts.direct(outL, outR, frames);
                return;
            }
            want = stretch.needed(frames, tempo);
            pulled = opts.pull(want);
            if (pulled && pulled.n > 0) stretch.push(pulled.left, pulled.right, pulled.n);
            scratchL = new Float32Array(frames);
            scratchR = new Float32Array(frames);
            written = stretch.read(scratchL, scratchR, frames, tempo);
            writePulled(outL, outR, frames, scratchL, scratchR, written);
        }

        return { process: process };
    }

    return {
        create: create,
        pullPlanar: pullPlanar
    };
})();

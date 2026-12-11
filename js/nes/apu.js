/**
 * NES is mono at about 44100 Hz. Speed changes go through EmuStretchPlayback.
 * The same samples are fed to both stretch channels; only the left result is played.
 */
var audioCtx = null;
var scriptProcessor = null;
var playback = null;

function nesPlayback() {
    if (playback) return playback;
    playback = EmuStretchPlayback.create({
        active: function () {
            return !!(isLoaded && gameModule && agnesInstancePtr
                && AudioContextManager.shouldOutputAudio());
        },
        canStretch: function () {
            return typeof gameModule._emu_get_audio_count === 'function';
        },
        clear: function () {
            if (typeof gameModule._emu_clear_audio === 'function') {
                gameModule._emu_clear_audio(agnesInstancePtr);
                return;
            }
            var queued = gameModule._emu_get_audio_count(agnesInstancePtr) | 0;
            if (queued > 0) gameModule._emu_consume_audio(agnesInstancePtr, queued);
        },
        pull: function (maxFrames) {
            var queued = gameModule._emu_get_audio_count(agnesInstancePtr) | 0;
            var n = Math.min(maxFrames, queued);
            var ptr;
            var index;
            var left;
            if (n <= 0) return { n: 0, left: new Float32Array(0), right: new Float32Array(0) };
            ptr = gameModule._emu_get_audio_buffer(agnesInstancePtr);
            index = ptr >> 2;
            left = new Float32Array(gameModule.HEAPF32.subarray(index, index + n));
            gameModule._emu_consume_audio(agnesInstancePtr, n);
            return { n: n, left: left, right: left };
        },
        direct: function (outL, outR, frames) {
            var available = gameModule._emu_get_audio_count(agnesInstancePtr);
            var ptr;
            var index;
            if (available >= frames) {
                ptr = gameModule._emu_get_audio_buffer(agnesInstancePtr);
                index = ptr >> 2;
                outL.set(gameModule.HEAPF32.subarray(index, index + frames));
                gameModule._emu_consume_audio(agnesInstancePtr, frames);
            } else {
                outL.fill(0);
            }
        }
    });
    return playback;
}

function initAudioEngine() {
    if (!AudioContextManager.isEnabled()) return;

    if (audioCtx) {
        AudioContextManager.registerContext(audioCtx);
        return;
    }

    audioCtx = AudioContextManager.getOrCreateContext(44100);
    if (!audioCtx) return;
    scriptProcessor = audioCtx.createScriptProcessor(2048, 0, 1);

    scriptProcessor.onaudioprocess = function (event) {
        nesPlayback().process(event.outputBuffer.getChannelData(0), null);
    };

    scriptProcessor.connect(audioCtx.destination);
    AudioContextManager.registerContext(audioCtx);
}

AudioContextManager.onNeedInit(() => {
    initAudioEngine();
});

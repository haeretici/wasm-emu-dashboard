/**
 * SNES playback is 36000 Hz stereo. At 100% a short queue repeats the last
 * block, which is what the core's get_audio_buffer_ptr already returns.
 * Any other speed time-stretches the ring.
 */
var ac = null;
var noSound = false;
var playback = null;

function snesPlayback() {
    if (playback) return playback;
    playback = EmuStretchPlayback.create({
        active: function () {
            return !!(isLoaded && gameModule && AudioContextManager.shouldOutputAudio()
                && typeof gameModule._get_audio_buffer_ptr === 'function');
        },
        canStretch: function () {
            return typeof gameModule._get_audio_queued === 'function';
        },
        clear: function () {
            if (typeof gameModule._clear_audio_queue === 'function') gameModule._clear_audio_queue();
        },
        pull: function (maxFrames) {
            return EmuStretchPlayback.pullPlanar(maxFrames);
        },
        direct: function (outL, outR, frames) {
            var soundBuffer = new Float32Array(gameModule.HEAPF32.buffer, gameModule._get_audio_buffer_ptr(), 2048 * 2);
            var n = Math.min(frames, 2048);
            var i;
            for (i = 0; i < n; i++) {
                outL[i] = soundBuffer[i];
                outR[i] = soundBuffer[i + 2048];
            }
            for (i = n; i < frames; i++) {
                outL[i] = 0;
                outR[i] = 0;
            }
        }
    });
    return playback;
}

function scriptNodeProcess(e) {
    var outputL = e.outputBuffer.getChannelData(0);
    var outputR = e.outputBuffer.getChannelData(1);
    snesPlayback().process(outputL, outputR);
}

function enableSound() {
    if (!AudioContextManager.isEnabled()) return;

    var AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) {
        noSound = true;
        return;
    }

    if (ac) {
        AudioContextManager.registerContext(ac);
        return;
    }

    ac = AudioContextManager.getOrCreateContext(SAMPLE_RATE);
    if (!ac) {
        noSound = true;
        return;
    }
    var scriptNode = null;
    if (ac.createScriptProcessor) {
        scriptNode = ac.createScriptProcessor(2048, 0, 2);
    } else if (ac.createJavaScriptNode) {
        scriptNode = ac.createJavaScriptNode(2048, 0, 2);
    } else {
        ac = null;
        noSound = true;
        return;
    }
    scriptNode.onaudioprocess = scriptNodeProcess;
    scriptNode.connect(ac.destination);
    AudioContextManager.registerContext(ac);
}

AudioContextManager.onNeedInit(() => {
    enableSound();
});

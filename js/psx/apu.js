/**
 * Pulls the core's 44100 Hz stereo ring into a ScriptProcessor.
 * The planar layout matches the other cores: left[0..n), right[n..2n).
 * Speed changes go through EmuStretchPlayback.
 */
var ac = null;
var noSound = false;
var playback = null;

function psxPlayback() {
    if (playback) return playback;
    playback = EmuStretchPlayback.create({
        active: function () {
            return !!(isLoaded && gameModule && AudioContextManager.shouldOutputAudio()
                && typeof gameModule._fill_audio_buffer === 'function');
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
            var ptr = gameModule._fill_audio_buffer(Math.min(frames, 2048));
            var sound;
            var n;
            var i;
            if (!ptr) {
                outL.fill(0);
                outR.fill(0);
                return;
            }
            sound = new Float32Array(gameModule.HEAPF32.buffer, ptr, 2048 * 2);
            n = Math.min(frames, 2048);
            for (i = 0; i < n; i++) {
                outL[i] = sound[i];
                outR[i] = sound[2048 + i];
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
    psxPlayback().process(outputL, outputR);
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

    ac = AudioContextManager.getOrCreateContext(44100);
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

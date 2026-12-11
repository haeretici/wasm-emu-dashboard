/**
 * Mega Drive playback is 48000 Hz stereo. The core no longer opens an SDL
 * device; this page pulls the ring. At 100% a short queue is silence, matching
 * the old SDL callback. Any other speed time-stretches.
 */
var ac = null;
var noSound = false;
var playback = null;

function mdPlayback() {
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
            var queued = gameModule._get_audio_queued() | 0;
            var pulled;
            if (queued < frames) {
                outL.fill(0);
                outR.fill(0);
                return;
            }
            pulled = EmuStretchPlayback.pullPlanar(frames);
            if (pulled.n < frames) {
                outL.fill(0);
                outR.fill(0);
            }
            outL.set(pulled.left);
            outR.set(pulled.right);
        }
    });
    return playback;
}

function scriptNodeProcess(e) {
    var outputL = e.outputBuffer.getChannelData(0);
    var outputR = e.outputBuffer.getChannelData(1);
    mdPlayback().process(outputL, outputR);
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

    ac = AudioContextManager.getOrCreateContext(48000);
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

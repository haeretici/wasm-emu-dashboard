/**
 * Pulls the core's 44100 Hz stereo ring into a ScriptProcessor.
 * The planar layout matches the SNES bridge: left[0..n), right[n..2n).
 */
var ac = null;
var noSound = false;

function scriptNodeProcess(e) {
    const outputL = e.outputBuffer.getChannelData(0);
    const outputR = e.outputBuffer.getChannelData(1);
    const frames = outputL.length;

    if (!isLoaded || !gameModule || !AudioContextManager.shouldOutputAudio()
        || typeof gameModule._fill_audio_buffer !== 'function') {
        outputL.fill(0);
        outputR.fill(0);
        return;
    }

    const ptr = gameModule._fill_audio_buffer(frames);
    if (!ptr) {
        outputL.fill(0);
        outputR.fill(0);
        return;
    }

    const sound = new Float32Array(gameModule.HEAPF32.buffer, ptr, 2048 * 2);
    const n = Math.min(frames, 2048);
    for (let i = 0; i < n; i++) {
        outputL[i] = sound[i];
        outputR[i] = sound[2048 + i];
    }
    for (let i = n; i < frames; i++) {
        outputL[i] = 0;
        outputR[i] = 0;
    }
}

function enableSound() {
    if (!AudioContextManager.isEnabled()) return;

    const AudioContext = window.AudioContext || window.webkitAudioContext;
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

    let scriptNode = null;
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

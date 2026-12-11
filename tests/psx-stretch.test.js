#!/usr/bin/env node
/**
 * Overlap-add stretch keeps level and pitch when the tempo changes.
 */
'use strict';

const path = require('path');

const stretch = require(path.join(__dirname, '..', 'js/shared/timeStretch.js'));

function assert(cond, message) {
    if (!cond) throw new Error(message);
}

function constant(n, value) {
    const samples = new Float32Array(n);
    samples.fill(value);
    return samples;
}

function sine(n, period) {
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        samples[i] = Math.sin((2 * Math.PI * i) / period);
    }
    return samples;
}

function pushMono(node, samples) {
    node.push(samples, samples, samples.length);
}

function readAll(node, frames, tempo) {
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const n = node.read(left, right, frames, tempo);
    return { n: n, left: left, right: right };
}

function mean(samples, start, end) {
    let acc = 0;
    for (let i = start; i < end; i++) acc += samples[i];
    return acc / (end - start);
}

function noise(n, seed) {
    let s = seed >>> 0;
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        samples[i] = (s / 4294967296) * 2 - 1;
    }
    return samples;
}

function rms(samples) {
    let acc = 0;
    for (let i = 0; i < samples.length; i++) acc += samples[i] * samples[i];
    return Math.sqrt(acc / samples.length);
}

/** Lag with the strongest autocorrelation. Pitch lives here, not in the hop size. */
function dominantLag(samples, minLag, maxLag) {
    let bestLag = minLag;
    let best = -Infinity;
    for (let lag = minLag; lag <= maxLag; lag++) {
        let acc = 0;
        const n = samples.length - lag;
        for (let i = 0; i < n; i += 2) acc += samples[i] * samples[i + lag];
        if (acc > best) {
            best = acc;
            bestLag = lag;
        }
    }
    return bestLag;
}

function testLevel() {
    const node = stretch.create();
    const frames = 2048;
    const tempo = 1;
    pushMono(node, constant(node.needed(frames, tempo) + 64, 0.5));
    const first = readAll(node, frames, tempo);
    assert(first.n === frames, 'tempo 1 fills the buffer, got ' + first.n);
    const level = mean(first.left, 512, frames);
    assert(Math.abs(level - 0.5) < 0.01, 'tempo 1 level ' + level);
    let peak = 0;
    for (let i = 512; i < frames; i++) peak = Math.max(peak, Math.abs(first.left[i] - first.right[i]));
    assert(peak === 0, 'stereo grains stay paired');
}

function testPitch(tempo) {
    const period = 100;
    const node = stretch.create();
    const frames = 2048;
    const input = sine(node.needed(frames, tempo) * 3 + 4096, period);
    pushMono(node, input);
    const out = [];
    for (let i = 0; i < 4; i++) {
        const block = readAll(node, frames, tempo);
        assert(block.n === frames, 'tempo ' + tempo + ' block ' + i + ' short ' + block.n);
        for (let s = 0; s < frames; s++) out.push(block.left[s]);
    }
    const body = Float32Array.from(out.slice(frames));
    const lag = dominantLag(body, 60, 220);
    const resampled = Math.round(period / tempo);
    assert(Math.abs(lag - period) <= 4, 'tempo ' + tempo + ' pitch lag ' + lag);
    if (Math.abs(tempo - 1) > 0.01) {
        assert(Math.abs(lag - period) + 1 < Math.abs(lag - resampled),
            'tempo ' + tempo + ' followed pitch ' + resampled + ' (lag ' + lag + ')');
    }
}

/** Uncorrelated audio used to sit under a second copy and lose level. */
function testNoiseLevel() {
    const node = stretch.create();
    const frames = 2048;
    const tempo = 1.5;
    const input = noise(node.needed(frames, tempo) * 4 + 4096, 1);
    const out = [];
    pushMono(node, input);
    for (let i = 0; i < 4; i++) {
        const block = readAll(node, frames, tempo);
        assert(block.n === frames, 'noise block ' + i + ' short ' + block.n);
        for (let s = 0; s < frames; s++) out.push(block.left[s]);
    }
    const ratio = rms(Float32Array.from(out.slice(frames))) / rms(input);
    assert(ratio > 0.9 && ratio < 1.1, 'tempo 1.5 noise level ratio ' + ratio);
}

function testHoldsUntilPrimed() {
    const node = stretch.create();
    const frames = 2048;
    const tempo = 1.5;
    const need = node.needed(frames, tempo);
    pushMono(node, constant(Math.floor(need / 2), 0.25));
    const early = readAll(node, frames, tempo);
    assert(early.n === 0, 'a short queue does not start mid-buffer');
    pushMono(node, constant(need, 0.25));
    const later = readAll(node, frames, tempo);
    assert(later.n === frames, 'the queue plays once it can fill a buffer');
    const level = mean(later.left, 512, frames);
    assert(Math.abs(level - 0.25) < 0.01, 'held queue level ' + level);
}

function testReset() {
    const node = stretch.create();
    pushMono(node, constant(8000, 1));
    node.reset();
    const out = readAll(node, 2048, 1.5);
    assert(out.n === 0, 'reset drops the queue');
}

/** A half-filled callback used to drive the cursor negative and throw on the next push. */
function testShortQueue() {
    const frames = 2048;
    const tempos = [1.5, 2, 10];
    for (const tempo of tempos) {
        const node = stretch.create();
        for (let i = 0; i < 12; i++) {
            const need = node.needed(frames, tempo);
            const n = (i % 3 === 0) ? Math.max(1, Math.floor(need / 2)) : need;
            pushMono(node, sine(n, 100));
            const block = readAll(node, frames, tempo);
            assert(block.n <= frames, 'tempo ' + tempo + ' wrote ' + block.n);
            assert(block.n % stretch.HOP === 0, 'tempo ' + tempo + ' partial hop ' + block.n);
        }
        const need = node.needed(frames, tempo);
        pushMono(node, constant(need, 0.4));
        const recovered = readAll(node, frames, tempo);
        assert(recovered.n === frames, 'tempo ' + tempo + ' did not recover, wrote ' + recovered.n);
    }
}

/** The core ring is larger than the stretch buffer. The newest samples are kept. */
function testPushLargerThanBuffer() {
    const node = stretch.create();
    const frames = 2048;
    const tempo = 1.5;
    pushMono(node, constant(70000, 0.35));
    const out = readAll(node, frames, tempo);
    assert(out.n === frames, 'oversized push wrote ' + out.n);
    const level = mean(out.left, 512, frames);
    assert(Math.abs(level - 0.35) < 0.02, 'oversized push level ' + level);
}

testLevel();
testPitch(1);
testPitch(1.5);
testPitch(0.5);
testPitch(2);
testNoiseLevel();
testHoldsUntilPrimed();
testReset();
testShortQueue();
testPushLargerThanBuffer();
console.log('psx-stretch: ok');

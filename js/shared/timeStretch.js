/**
 * Time stretch for the PSX SPU stream.
 * Output hop stays fixed, so pitch does not change. Input hop is that
 * length times the emulation tempo.
 * A half-overlapped Hann mixed two moments for the whole buffer. At 150%
 * that pair sits about 6 ms apart, which is a comb filter: a steady chorus
 * and a loss of level where the copies cancel. The window below is unity
 * through the grain and only crossfades for a few milliseconds at the join.
 * The tempo hop stays on the grid. A search offset must not accumulate,
 * or the speed would drift.
 */
var PsxTimeStretch = (function () {
    var HOP = 512;
    var FADE = 96;
    var WIN = HOP + FADE;
    var SEEK = 48;
    var CAP = 65536;
    var win = new Float32Array(WIN);
    var i;

    for (i = 0; i < FADE; i++) {
        var fadeIn = 0.5 * (1 - Math.cos((Math.PI * (i + 0.5)) / FADE));
        win[i] = fadeIn;
        win[HOP + i] = 1 - fadeIn;
    }
    for (i = FADE; i < HOP; i++) win[i] = 1;

    function create() {
        var inL = new Float32Array(CAP);
        var inR = new Float32Array(CAP);
        var mixL = new Float32Array(WIN);
        var mixR = new Float32Array(WIN);
        var count = 0;
        var pos = 0;
        var primed = false;

        function reset() {
            count = 0;
            pos = 0;
            primed = false;
            mixL.fill(0);
            mixR.fill(0);
        }

        function makeRoom(n) {
            var drop;
            if (count + n <= CAP) return;
            drop = count + n - CAP;
            if (drop >= count) {
                count = 0;
                pos = 0;
                return;
            }
            inL.copyWithin(0, drop, count);
            inR.copyWithin(0, drop, count);
            count -= drop;
            pos -= drop;
            if (pos < 0) pos = 0;
        }

        function push(left, right, n) {
            var take;
            var skip;
            if (!(n > 0) || !left || !right) return;
            take = n | 0;
            if (take > left.length) take = left.length;
            if (take > right.length) take = right.length;
            if (take <= 0) return;
            /* set() throws RangeError past the end of the buffer. That
               exception leaves the audio callback silent from then on. */
            if (take > CAP) {
                skip = take - CAP;
                left = left.subarray(skip, skip + CAP);
                right = right.subarray(skip, skip + CAP);
                take = CAP;
            }
            if (count < 0 || count > CAP) {
                count = 0;
                pos = 0;
            }
            makeRoom(take);
            inL.set(left.subarray(0, take), count);
            inR.set(right.subarray(0, take), count);
            count += take;
        }

        function sampleAt(buf, at) {
            var index = Math.floor(at);
            var frac = at - index;
            return buf[index] + (buf[index + 1] - buf[index]) * frac;
        }

        function haveGrain() {
            return pos + SEEK + WIN + 1 <= count;
        }

        /** Correlation of the samples that will actually be added on top of the tail. */
        function scoreAt(at) {
            var score = 0;
            var s;
            for (s = 0; s < FADE; s++) {
                var w = win[s];
                score += sampleAt(inL, at + s) * w * mixL[s];
                score += sampleAt(inR, at + s) * w * mixR[s];
            }
            return score;
        }

        /**
         * Stay on the grid unless another offset matches the tail clearly better.
         * A small gain is a flanger, not a better splice.
         */
        function bestOffset(base) {
            var best = 0;
            var zero = scoreAt(base);
            var bestScore = zero;
            var gate = zero + Math.abs(zero) * 0.15 + 1e-6;
            var lo = Math.max(-SEEK, -Math.floor(base));
            var d;
            for (d = lo; d <= SEEK; d++) {
                var at;
                var score;
                if (d === 0) continue;
                at = base + d;
                if (at + FADE + 1 > count) break;
                score = scoreAt(at);
                if (score > bestScore && score > gate) {
                    bestScore = score;
                    best = d;
                }
            }
            return best;
        }

        function addGrain(tempo, align) {
            var readAt = pos;
            var s;
            var drop;
            if (align) readAt += bestOffset(pos);
            for (s = 0; s < WIN; s++) {
                var w = win[s];
                mixL[s] += sampleAt(inL, readAt + s) * w;
                mixR[s] += sampleAt(inR, readAt + s) * w;
            }
            pos += HOP * tempo;
            // Keep a few samples behind the read head so the next search can slide backward.
            // A short queue can end before that hop. Dropping past count used to
            // leave a negative cursor, and the next push threw.
            drop = Math.floor(pos) - SEEK;
            if (drop > count) drop = count;
            if (drop > 0) {
                inL.copyWithin(0, drop, count);
                inR.copyWithin(0, drop, count);
                count -= drop;
                pos -= drop;
            }
        }

        function shiftMix() {
            mixL.copyWithin(0, HOP, WIN);
            mixR.copyWithin(0, HOP, WIN);
            mixL.fill(0, WIN - HOP);
            mixR.fill(0, WIN - HOP);
        }

        /** How many new input samples are required to fill `frames` completely. */
        function needed(frames, tempo) {
            var hops = Math.ceil(frames / HOP);
            var grains = hops + (primed ? 0 : 1);
            var end = pos + grains * HOP * tempo + SEEK + WIN + 1;
            return Math.max(0, Math.ceil(end - count));
        }

        /**
         * Write as many complete hops as the queued input allows.
         * Returns the number of output samples written. The caller
         * fills the rest; a short read means the queue ran dry.
         */
        function read(outL, outR, frames, tempo) {
            var rate = tempo > 0 ? tempo : 1;
            var written = 0;
            if (!primed) {
                if (needed(frames, rate) > 0) return 0;
                addGrain(rate, false);
                shiftMix();
                primed = true;
            }
            while (written + HOP <= frames) {
                if (!haveGrain()) break;
                addGrain(rate, true);
                outL.set(mixL.subarray(0, HOP), written);
                outR.set(mixR.subarray(0, HOP), written);
                written += HOP;
                shiftMix();
            }
            return written;
        }

        return {
            push: push,
            read: read,
            reset: reset,
            needed: needed
        };
    }

    return {
        create: create,
        WIN: WIN,
        HOP: HOP
    };
})();

if (typeof module !== 'undefined' && module.exports) {
    module.exports = PsxTimeStretch;
}

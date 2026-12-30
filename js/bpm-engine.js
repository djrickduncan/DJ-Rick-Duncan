/*
 * JUST:DJ — bpm-engine.js
 * Tempo detection with no dependencies and no browser APIs, so it can be
 * tested in Node (see tests/bpm-engine.test.js).
 *
 *   1. Short FFTs turn audio into an "onset envelope": how much new energy
 *      arrived in each ~5 ms slice, across bass, mids and highs.
 *   2. Autocorrelation finds how the envelope repeats over time.
 *   3. Each candidate BPM is scored on how well its beats line up with those
 *      repeats, then the winner is refined over many beats for precision.
 *   4. Once locked, a short window follows the tempo live, so moving the
 *      turntable's pitch shows within a few seconds.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BpmEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var FFT_SIZE = 1024;
  var BANDS = 24;
  var WINDOW_SECONDS = 24; // audio considered for the main estimate
  var RECENT_SECONDS = 9; // audio considered when checking for a new record
  var MIN_SECONDS = 5; // first provisional reading
  var LOCK_SECONDS = 10; // earliest a reading can be called final
  var MIN_CONFIDENCE = 0.12;
  var LIVE_SECONDS = 4.5; // newest audio, checked for a pitch change
  var LIVE_MAX_SECONDS = 10; // audio averaged while the speed holds steady
  var LIVE_REACH = 0.09; // furthest one pitch move can jump
  var GAP_SECONDS = 2.5; // quiet this long means the record has finished

  function makeFft(n) {
    var bits = Math.round(Math.log2(n));
    var rev = new Uint32Array(n);
    var cos = new Float64Array(n / 2);
    var sin = new Float64Array(n / 2);
    for (var i = 0; i < n; i++) {
      var r = 0;
      for (var b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      rev[i] = r;
    }
    for (var j = 0; j < n / 2; j++) {
      cos[j] = Math.cos((2 * Math.PI * j) / n);
      sin[j] = -Math.sin((2 * Math.PI * j) / n);
    }
    return function (re, im) {
      for (var i = 0; i < n; i++) {
        var r = rev[i];
        if (r > i) {
          var t = re[i];
          re[i] = re[r];
          re[r] = t;
        }
      }
      im.fill(0);
      for (var size = 2; size <= n; size *= 2) {
        var half = size / 2;
        var step = n / size;
        for (var s = 0; s < n; s += size) {
          for (var k = 0; k < half; k++) {
            var c = cos[k * step];
            var d = sin[k * step];
            var p = s + k;
            var q = p + half;
            var xr = re[q] * c - im[q] * d;
            var xi = re[q] * d + im[q] * c;
            re[q] = re[p] - xr;
            im[q] = im[p] - xi;
            re[p] += xr;
            im[p] += xi;
          }
        }
      }
    };
  }

  function at(arr, x) {
    var i = Math.floor(x);
    if (i + 1 >= arr.length) return 0;
    return arr[i] + (arr[i + 1] - arr[i]) * (x - i);
  }

  /* Remove slow swells and lightly smooth, so only the pulse remains. */
  function prepare(env, rate) {
    var n = env.length;
    var half = Math.round(rate * 0.4);
    var sum = new Float64Array(n + 1);
    for (var i = 0; i < n; i++) sum[i + 1] = sum[i] + env[i];
    var x = new Float64Array(n);
    for (var j = 0; j < n; j++) {
      var a = Math.max(0, j - half);
      var b = Math.min(n, j + half + 1);
      x[j] = env[j] - (sum[b] - sum[a]) / (b - a);
    }
    var y = new Float64Array(n);
    for (var k = 0; k < n; k++) {
      y[k] =
        0.4 * x[k] +
        0.2 * ((x[k - 1] || 0) + (x[k + 1] || 0)) +
        0.1 * ((x[k - 2] || 0) + (x[k + 2] || 0));
    }
    return y;
  }

  function autocorrelate(x, maxLag) {
    var n = x.length;
    var out = new Float64Array(maxLag + 1);
    for (var lag = 0; lag <= maxLag; lag++) {
      var s = 0;
      for (var i = lag; i < n; i++) s += x[i] * x[i - lag];
      out[lag] = s / (n - lag);
    }
    var zero = out[0] || 1;
    for (var l = 0; l <= maxLag; l++) out[l] /= zero;
    return out;
  }

  function estimate(env, rate, min, max) {
    var x = prepare(env, rate);
    var ac = autocorrelate(x, Math.floor(x.length * 0.65));
    var limit = ac.length - 2;
    var shortLimit = Math.min(limit, rate * 4.5);
    var centre = min >= 60 && max <= 200 && max / min > 2.2 ? 115 : 0;
    var best = null;
    var i, k, beat;

    for (var bpm = min; bpm <= max; bpm *= 1.002) {
      var period = (60 / bpm) * rate;
      var on = 0;
      var count = 0;
      for (k = 1; k * period <= shortLimit; k++) {
        on += at(ac, k * period);
        count++;
      }
      if (!count) continue;
      var score = Math.pow(Math.max(0, on / count), 2);
      /* With no style chosen, half and double time both fit; lean towards
         the tempo a DJ would count. */
      if (centre) {
        var d = Math.log2(bpm / centre) / 0.75;
        score *= Math.exp(-0.5 * d * d);
      }
      if (!best || score > best.score) best = { bpm: bpm, score: score };
    }
    if (!best) return null;

    /* Refine in stages. Each stage uses more beats and a narrower search so
       it cannot slip onto a neighbouring beat. */
    var refined = best.bpm;
    var spans = [4, 8, 16, 32];
    for (i = 0; i < spans.length; i++) {
      var beats = Math.min(spans[i], Math.floor(limit / ((60 / refined) * rate)));
      var width = 0.3 / spans[i] / 2;
      var top = -Infinity;
      var topBpm = refined;
      for (var s = -40; s <= 40; s++) {
        var cand = refined * (1 + (width * s) / 40);
        var p = (60 / cand) * rate;
        var total = 0;
        for (beat = 1; beat <= beats; beat++) total += beat * at(ac, beat * p);
        if (total > top) {
          top = total;
          topBpm = cand;
        }
      }
      refined = topBpm;
    }

    var per = (60 / refined) * rate;
    var conf = 0;
    var c = 0;
    for (k = 1; k * per <= shortLimit; k++) {
      conf += at(ac, k * per);
      c++;
    }
    return { bpm: refined, confidence: c ? conf / c : 0 };
  }

  /* How well a tempo explains the envelope, favouring distant beats because
     those separate close tempos best. */
  function fit(ac, rate, bpm) {
    var p = (60 / bpm) * rate;
    var total = 0;
    var weight = 0;
    for (var k = 1; k * p < ac.length - 2; k++) {
      total += k * at(ac, k * p);
      weight += k;
    }
    return weight ? total / weight : 0;
  }

  /* Best tempo near a known one. */
  function follow(env, rate, near) {
    var x = prepare(env, rate);
    var ac = autocorrelate(x, Math.floor(x.length * 0.6));
    var best = { bpm: near, confidence: -1 };
    for (var r = 1 - LIVE_REACH; r <= 1 + LIVE_REACH; r += 0.0004) {
      var score = fit(ac, rate, near * r);
      if (score > best.confidence) best = { bpm: near * r, confidence: score };
    }
    best.current = fit(ac, rate, near);
    return best;
  }

  function BpmEngine(sampleRate, options) {
    options = options || {};
    this.sampleRate = sampleRate;
    this.hop = Math.max(64, Math.round(sampleRate / 200));
    this.rate = sampleRate / this.hop;
    this.min = options.min || 60;
    this.max = options.max || 200;
    this.fft = makeFft(FFT_SIZE);
    this.window = new Float64Array(FFT_SIZE);
    for (var i = 0; i < FFT_SIZE; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);
    }
    this.edges = [];
    var top = Math.min(11000, sampleRate * 0.45);
    for (var b = 0; b <= BANDS; b++) {
      var hz = 35 * Math.pow(top / 35, b / BANDS);
      var bin = Math.round((hz * FFT_SIZE) / sampleRate);
      var prev = b ? this.edges[b - 1] : 0;
      this.edges.push(Math.max(prev + 1, bin));
    }
    this.re = new Float64Array(FFT_SIZE);
    this.im = new Float64Array(FFT_SIZE);
    this.ring = new Float64Array(FFT_SIZE);
    this.pos = 0;
    this.sinceHop = 0;
    this.level = 0; // current loudness
    this.peak = 0; // recent loudest level
    this.reset();
  }

  BpmEngine.prototype.reset = function () {
    this.env = [];
    this.prevBands = null;
    this.bandLevel = 0;
    this.quiet = 0;
    this.sinceEstimate = 0;
    this.history = [];
    this.disagree = 0;
    this.sinceTrack = 0;
    this.moving = 0;
    this.steadyFrames = 0;
    this.moved = false;
    this.result = { bpm: null, first: null, confidence: 0, locked: false, seconds: 0 };
  };

  BpmEngine.prototype.setRange = function (min, max) {
    this.min = min;
    this.max = max;
    this.history = [];
    this.disagree = 0;
    this.moved = false;
    this.result.locked = false;
    this.result.first = null;
    this._estimate();
  };

  /* Feed mono samples. Returns true when the record appears to have ended. */
  BpmEngine.prototype.push = function (samples) {
    var ended = false;
    for (var i = 0; i < samples.length; i++) {
      this.ring[this.pos] = samples[i];
      this.pos = (this.pos + 1) % FFT_SIZE;
      if (++this.sinceHop === this.hop) {
        this.sinceHop = 0;
        if (this._frame()) ended = true;
      }
    }
    return ended;
  };

  BpmEngine.prototype._frame = function () {
    var energy = 0;
    for (var i = 0; i < FFT_SIZE; i++) {
      var v = this.ring[(this.pos + i) % FFT_SIZE];
      energy += v * v;
      this.re[i] = v * this.window[i];
    }
    this.level = Math.sqrt(energy / FFT_SIZE);
    this.peak = Math.max(this.level, this.peak * Math.pow(0.5, 1 / (this.rate * 20)));

    var silent = this.level < 0.0002 || this.level < this.peak * 0.05;
    this.quiet = silent ? this.quiet + 1 : 0;
    if (this.quiet > GAP_SECONDS * this.rate) {
      var had = this.env.length > (GAP_SECONDS + 3) * this.rate;
      this.reset();
      return had;
    }

    this.fft(this.re, this.im);
    var bands = new Float64Array(BANDS);
    var mean = 0;
    for (var b = 0; b < BANDS; b++) {
      var sum = 0;
      for (var k = this.edges[b]; k < this.edges[b + 1]; k++) {
        sum += Math.sqrt(this.re[k] * this.re[k] + this.im[k] * this.im[k]);
      }
      bands[b] = sum / (this.edges[b + 1] - this.edges[b]);
      mean += bands[b] / BANDS;
    }
    /* Measuring against recent loudness makes a quiet phone mic and a loud
       one behave the same. */
    this.bandLevel = Math.max(mean, this.bandLevel * Math.pow(0.5, 1 / (this.rate * 4)), 1e-9);
    var flux = 0;
    for (var j = 0; j < BANDS; j++) {
      bands[j] = Math.log(1 + (20 * bands[j]) / this.bandLevel);
      if (this.prevBands) flux += Math.max(0, bands[j] - this.prevBands[j]);
    }
    this.prevBands = bands;

    this.env.push(flux);
    var cap = Math.round(WINDOW_SECONDS * this.rate);
    if (this.env.length > cap * 1.1) this.env = this.env.slice(-cap);
    this.steadyFrames++;
    if (this.result.locked && ++this.sinceTrack >= this.rate / 4) {
      this.sinceTrack = 0;
      this._track();
    }
    if (++this.sinceEstimate >= this.rate) {
      this.sinceEstimate = 0;
      this._estimate();
    }
    return false;
  };

  /* Runs four times a second once locked. The average covers only audio since
     the last speed change, so it is both quick to move and steady at rest. */
  BpmEngine.prototype._track = function () {
    var result = this.result;
    var shortFrames = Math.round(LIVE_SECONDS * this.rate);
    var recent = follow(this.env.slice(-shortFrames), this.rate, result.bpm);
    if (recent.confidence < 0.15) {
      this.moving = 0;
      return; // a breakdown: hold
    }
    var changed =
      Math.abs(recent.bpm / result.bpm - 1) > 0.004 &&
      recent.confidence > recent.current * 1.08;
    this.moving = changed ? this.moving + 1 : 0;
    if (this.moving >= 3) {
      this.moved = true;
      this.steadyFrames = shortFrames;
      result.bpm = recent.bpm;
      return;
    }
    if (this.moving) return;
    var frames = Math.min(this.steadyFrames, Math.round(LIVE_MAX_SECONDS * this.rate));
    if (frames > shortFrames * 1.2) {
      var steady = follow(this.env.slice(-frames), this.rate, result.bpm);
      if (Math.abs(steady.bpm / result.bpm - 1) < 0.01) result.bpm = steady.bpm;
    }
  };

  BpmEngine.prototype._estimate = function () {
    var seconds = this.env.length / this.rate;
    this.result.seconds = seconds;
    if (seconds < MIN_SECONDS) return;
    var est = estimate(this.env, this.rate, this.min, this.max);
    if (!est) return;

    /* Mixed straight into another tune with no gap? The last few seconds will
       keep disagreeing with the full window, so start again from there. */
    if (seconds > RECENT_SECONDS * 1.6) {
      var recentEnv = this.env.slice(-Math.round(RECENT_SECONDS * this.rate));
      var recent = estimate(recentEnv, this.rate, this.min, this.max);
      var reference = this.result.locked ? this.result.bpm : est.bpm;
      var ratio = recent.bpm / reference;
      var related = [0.5, 2 / 3, 0.75, 1, 4 / 3, 1.5, 2].some(function (r) {
        return Math.abs(ratio / r - 1) < 0.012;
      });
      this.disagree =
        !related && recent.confidence > MIN_CONFIDENCE * 1.7 ? this.disagree + 1 : 0;
      if (this.disagree >= 5) {
        this.env = recentEnv;
        this.moved = false;
        this.history = [];
        this.disagree = 0;
        this.result = {
          bpm: recent.bpm,
          first: null,
          confidence: recent.confidence,
          locked: false,
          seconds: RECENT_SECONDS
        };
        return;
      }
    }

    if (est.confidence < MIN_CONFIDENCE) {
      this.result.confidence = est.confidence;
      if (!this.result.locked) {
        this.history = [];
        this.result.bpm = null;
      }
      return; // a breakdown: hold the reading we already have
    }

    if (this.result.locked) {
      /* Keep sharpening the first reading until the pitch is touched. */
      if (!this.moved && Math.abs(est.bpm / this.result.first - 1) < 0.003) {
        this.result.first = est.bpm;
      }
      this.result.confidence = est.confidence;
      return;
    }

    this.history.push(est.bpm);
    if (this.history.length > 5) this.history.shift();
    var sorted = this.history.slice().sort(function (a, b) {
      return a - b;
    });
    var median = sorted[Math.floor(sorted.length / 2)];
    var steady =
      sorted.length === 5 && (sorted[4] - sorted[0]) / median < 0.006 && seconds >= LOCK_SECONDS;
    this.result.bpm = median;
    if (steady) {
      this.result.locked = true;
      this.result.first = median;
      this.moved = false;
      this.steadyFrames = 0;
    }
    this.result.confidence = est.confidence;
  };

  return BpmEngine;
});

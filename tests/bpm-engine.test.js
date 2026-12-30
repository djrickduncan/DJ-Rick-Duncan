/* Run with: node tests/bpm-engine.test.js
   or a share of it, to run several at once: node tests/bpm-engine.test.js 1/3
   Plays synthesised drum patterns, dirtied to resemble a phone in a room,
   through the engine and checks the BPM it reports. */
"use strict";
const assert = require("assert");
const BpmEngine = require("../js/bpm-engine.js");

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

// Steps are 16ths over one bar. k kick, s snare, h hat, b bass
const PATTERNS = {
  house: { k: [0, 4, 8, 12], s: [4, 12], h: [2, 6, 10, 14], b: [2, 3, 6, 10, 11, 14] },
  techno: { k: [0, 4, 8, 12], s: [], h: [0, 2, 4, 6, 8, 10, 12, 14], b: [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15] },
  disco: { k: [0, 4, 8, 12], s: [4, 12], h: [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14], b: [0, 2, 4, 6, 8, 10, 12, 14] },
  hiphop: { k: [0, 7, 10], s: [4, 12], h: [0, 2, 4, 6, 8, 10, 12, 14], b: [0, 7, 10], swing: 0.2 },
  garage: { k: [0, 10], s: [4, 12], h: [2, 3, 6, 10, 11, 14], b: [0, 3, 6, 10], swing: 0.25 },
  dnb: { k: [0, 10], s: [4, 12], h: [0, 2, 4, 6, 8, 10, 12, 14], b: [0, 10] }
};

function render(name, bpm, seconds, { sr = 44100, noise = 0.01, gain = 0.3, phone = true, wow = 0 } = {}) {
  const p = PATTERNS[name];
  const out = new Float32Array(sr * seconds);
  const step = (60 / bpm / 4) * sr;
  const hit = (start, len, fn) => {
    for (let i = 0; i < len && start + i < out.length; i++) if (start + i >= 0) out[start + i] += fn(i / sr);
  };
  for (let n = 0; n * step < out.length; n++) {
    const s = n % 16;
    const drift = wow * sr * Math.sin((2 * Math.PI * n * step) / sr / 1.8); // 33rpm wobble
    const t = Math.round((n + (s % 2 ? p.swing || 0 : 0)) * step + drift + rnd() * 0.002 * sr);
    if (p.k.includes(s)) hit(t, sr * 0.25, (x) => Math.sin(2 * Math.PI * (50 * x + 6 * (1 - Math.exp(-x * 30)))) * Math.exp(-x * 14));
    if (p.s.includes(s)) hit(t, sr * 0.18, (x) => (rnd() * 0.6 + 0.3 * Math.sin(2 * Math.PI * 190 * x)) * Math.exp(-x * 22));
    if (p.h.includes(s)) hit(t, sr * 0.05, (x) => rnd() * 0.25 * Math.exp(-x * 80));
    if (p.b.includes(s)) hit(t, step * 0.9, (x) => 0.35 * Math.tanh(2 * Math.sin(2 * Math.PI * 82 * x)) * Math.exp(-x * 5));
  }
  // chords + a melody that does not sit on the beat grid
  for (let i = 0; i < out.length; i++) {
    const x = i / sr;
    const f = [220, 262, 196, 247][Math.floor(x / 1.7) % 4];
    out[i] += 0.12 * Math.sin(2 * Math.PI * f * x) + 0.08 * Math.sin(2 * Math.PI * f * 1.5 * x);
  }
  if (phone) {
    let lp = 0; // phone mics lose the deep bass
    const a = 1 - Math.exp((-2 * Math.PI * 150) / sr);
    for (let i = 0; i < out.length; i++) {
      lp += a * (out[i] - lp);
      out[i] -= 0.9 * lp;
    }
    for (const [ms, g] of [[23, 0.4], [41, 0.3], [67, 0.25], [97, 0.2]]) { // room reflections
      const d = Math.round((ms / 1000) * sr);
      for (let i = d; i < out.length; i++) out[i] += g * 0.5 * out[i - d];
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = out[i] * gain + rnd() * noise;
  return out;
}

function feed(engine, audio) {
  let ended = false;
  let lockedAt = null;
  for (let i = 0; i < audio.length; i += 2048) {
    if (engine.push(audio.subarray(i, i + 2048))) ended = true;
    if (lockedAt === null && engine.result.locked) lockedAt = i / engine.sampleRate;
  }
  return { ended, lockedAt };
}

let failed = 0;
let number = 0;
const [part, parts] = (process.argv[2] || "1/1").split("/").map(Number);
function test(label, fn) {
  if (number++ % parts !== part - 1) return;
  try {
    console.log("ok   ", label, fn() || "");
  } catch (e) {
    failed++;
    console.log("FAIL ", label, "-", e.message);
  }
}
const near = (r, bpm, tol = 0.3) => {
  assert(r.bpm && Math.abs(r.bpm - bpm) <= tol, `wanted ${bpm}, got ${r.bpm && r.bpm.toFixed(2)} (conf ${r.confidence.toFixed(2)})`);
  assert(r.locked, "did not lock");
};

const cases = [
  ["house", 118.4], ["house", 124], ["house", 128.7], ["techno", 132], ["techno", 140.3],
  ["disco", 112], ["disco", 120.5], ["disco", 104], ["hiphop", 88], ["hiphop", 82], ["techno", 145], ["hiphop", 94.6], ["garage", 130.5], ["garage", 134],
  ["dnb", 174, { min: 150, max: 190 }], ["dnb", 168.5, { min: 150, max: 190 }], ["hiphop", 78, { min: 70, max: 115 }]
];
for (const [name, bpm, range] of cases) {
  test(`${name} ${bpm}${range ? " with style set" : ""}`, () => {
    const e = new BpmEngine(44100, range);
    const { lockedAt } = feed(e, render(name, bpm, 25));
    near(e.result, bpm);
    return `-> ${e.result.bpm.toFixed(2)} in ${lockedAt.toFixed(0)}s, conf ${e.result.confidence.toFixed(2)}`;
  });
}
for (const bpm of [96.2, 121.3, 126, 136.8]) {
  test(`48 kHz, quiet and noisy, with record wobble ${bpm}`, () => {
    const e = new BpmEngine(48000);
    feed(e, render("house", bpm, 25, { sr: 48000, gain: 0.02, noise: 0.004, wow: 0.002 }));
    near(e.result, bpm, 0.4);
    return `-> ${e.result.bpm.toFixed(2)}`;
  });
}
test("noise alone never locks", () => {
  const e = new BpmEngine(44100);
  feed(e, Float32Array.from({ length: 44100 * 30 }, () => rnd() * 0.05));
  assert(!e.result.locked && e.result.bpm === null, "reported " + e.result.bpm);
});
test("silence between records starts a fresh reading", () => {
  const e = new BpmEngine(44100);
  feed(e, render("house", 122, 20));
  const gap = feed(e, Float32Array.from({ length: 44100 * 4 }, () => rnd() * 0.001));
  assert(gap.ended, "gap not noticed");
  assert.strictEqual(e.result.bpm, null);
  feed(e, render("techno", 135, 20));
  near(e.result, 135);
});
test("tempo change with no gap is followed", () => {
  const e = new BpmEngine(44100);
  feed(e, render("house", 120, 25));
  feed(e, render("techno", 133, 35));
  near(e.result, 133);
});

// ---- Live pitch: resample the audio the way a turntable's fader does
function atSpeed(audio, speed) {
  const out = [];
  for (let p = 0; p < audio.length - 2; p += speed(out.length / 44100)) {
    const i = Math.floor(p);
    out.push(audio[i] + (audio[i + 1] - audio[i]) * (p - i));
  }
  return Float32Array.from(out);
}
for (const [name, bpm, change] of [["house", 124, 0.04], ["house", 121.7, -0.01], ["hiphop", 92, 0.06], ["garage", 132, -0.05], ["disco", 116, 0.08]]) {
  test(`pitch moved ${change * 100}% on ${name} ${bpm} shows live`, () => {
    const e = new BpmEngine(44100);
    const audio = atSpeed(render(name, bpm, 36), (t) => (t < 16 ? 1 : 1 + change));
    const target = bpm * (1 + change);
    let settled = null;
    for (let i = 0; i + 4410 < audio.length && i < 44100 * 31; i += 4410) {
      e.push(audio.subarray(i, i + 4410));
      const t = i / 44100;
      if (t < 16) continue;
      if (Math.abs(e.result.bpm - target) > 0.5) settled = null;
      else if (settled === null) settled = t - 16;
    }
    near(e.result, target);
    assert(settled !== null && settled < 5, "took " + settled + "s");
    assert(Math.abs(e.result.first - bpm) < 0.3, "first reading became " + e.result.first);
    return `-> ${e.result.bpm.toFixed(2)} after ${settled.toFixed(1)}s, first ${e.result.first.toFixed(2)}`;
  });
}
test("a steady but wobbly record does not look like a pitch change", () => {
  for (const [name, bpm] of [["house", 122], ["hiphop", 90], ["garage", 131], ["disco", 110]]) {
    const e = new BpmEngine(44100);
    const audio = render(name, bpm, 32, { wow: 0.002, noise: 0.03 });
    let worst = 0;
    for (let i = 0; i < audio.length; i += 4410) {
      e.push(audio.subarray(i, i + 4410));
      if (e.result.locked) worst = Math.max(worst, Math.abs(e.result.bpm - bpm));
    }
    assert(e.result.locked && !e.moved, name + " was seen as moved");
    assert(worst < 0.5, name + " strayed by " + worst.toFixed(2));
  }
});
process.exit(failed ? 1 : 0);

// Beat timing from the SmartSpectra relative arterial pressure waveform.
//
// The SDK gives a waveform shape (arbitrary units) sampled at roughly the camera
// frame rate. Each heartbeat is one upstroke and peak. We find those peaks, turn
// them into inter-beat intervals (IBIs) and throw away anything that does not
// look like a heartbeat, so a card only ever replays beats the camera saw.

/** Pulse range the SDK documents as valid for the waveform (model card). */
export const MIN_BPM = 40;
export const MAX_BPM = 110;
const MIN_IBI_MS = 60000 / 180; // allow some headroom above MAX_BPM for single beats
const MAX_IBI_MS = 60000 / 35;

/**
 * Sort samples by time and keep one value per timestamp (the last one wins,
 * because later packets may refine a sample).
 * @param {{t:number, v:number}[]} samples t in seconds
 */
export function cleanSamples(samples) {
  const byT = new Map();
  for (const s of samples) {
    if (!Number.isFinite(s?.t) || !Number.isFinite(s?.v)) continue;
    byT.set(Math.round(s.t * 1e6), s.v);
  }
  return [...byT.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, v]) => ({ t: t / 1e6, v }));
}

/** Subtract a centred moving average (window in seconds) to remove drift. */
export function detrend(samples, windowSec = 1.2) {
  const out = new Array(samples.length);
  let lo = 0;
  let hi = 0;
  let sum = 0;
  const half = windowSec / 2;
  for (let i = 0; i < samples.length; i++) {
    const t = samples[i].t;
    while (hi < samples.length && samples[hi].t <= t + half) sum += samples[hi++].v;
    while (samples[lo].t < t - half) sum -= samples[lo++].v;
    out[i] = { t, v: samples[i].v - sum / (hi - lo) };
  }
  return out;
}

/**
 * Peak times (seconds) in one continuous segment of waveform samples.
 * @param {{t:number, v:number}[]} raw
 * @param {{expectedBpm?: number}} [opts] SDK pulse rate, if known, tightens spacing
 */
export function findPeaks(raw, opts = {}) {
  const s = detrend(cleanSamples(raw));
  if (s.length < 5) return [];
  const expected = opts.expectedBpm && opts.expectedBpm >= MIN_BPM / 1.2 ? opts.expectedBpm : null;
  const minGap = expected ? (0.6 * 60) / expected : MIN_IBI_MS / 1000;

  // Amplitude gate: a peak must rise above 30% of the segment's typical swing.
  const absVals = s.map((p) => Math.abs(p.v)).sort((a, b) => a - b);
  const typical = absVals[Math.floor(absVals.length * 0.9)] || 0;
  if (typical === 0) return [];
  const gate = 0.3 * typical;

  const peaks = [];
  for (let i = 1; i < s.length - 1; i++) {
    const p = s[i];
    if (p.v < gate || p.v < s[i - 1].v || p.v < s[i + 1].v) continue;
    const t = refine(s[i - 1], p, s[i + 1]);
    const last = peaks[peaks.length - 1];
    if (last && t - last.t < minGap) {
      if (p.v > last.v) peaks[peaks.length - 1] = { t, v: p.v };
      continue;
    }
    peaks.push({ t, v: p.v });
  }
  return peaks.map((p) => p.t);
}

// Parabolic interpolation through three samples for sub-frame peak timing.
function refine(a, b, c) {
  const denom = a.v - 2 * b.v + c.v;
  if (denom === 0 || b.t - a.t <= 0 || c.t - b.t <= 0) return b.t;
  const dt = (c.t - a.t) / 2;
  const offset = (0.5 * (a.v - c.v)) / denom; // in samples, -0.5..0.5
  return b.t + Math.max(-0.5, Math.min(0.5, offset)) * dt;
}

function median(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Inter-beat intervals from several continuous segments. Intervals never span
 * two segments (a gap in good signal would make a fake long beat).
 *
 * @param {{t:number, v:number}[][]} segments
 * @param {{expectedBpm?: number}} [opts]
 * @returns {{ibis:number[], total:number, kept:number, medianBpm:number|null, ok:boolean, reason:string|null}}
 */
export function beatsFromSegments(segments, opts = {}) {
  const all = [];
  for (const seg of segments) {
    const peaks = findPeaks(seg, opts);
    for (let i = 1; i < peaks.length; i++) all.push((peaks[i] - peaks[i - 1]) * 1000);
  }
  const plausible = all.filter((ms) => ms >= MIN_IBI_MS && ms <= MAX_IBI_MS);
  const med = median(plausible);
  const ibis = Number.isFinite(med)
    ? plausible.filter((ms) => ms >= 0.72 * med && ms <= 1.28 * med)
    : [];
  const kept = ibis.length;
  const total = all.length;
  const medianBpm = kept ? 60000 / median(ibis) : null;

  let reason = null;
  if (kept < 8) reason = 'too-few-beats';
  else if (kept / Math.max(total, 1) < 0.75) reason = 'irregular-trace';
  else if (opts.expectedBpm && Math.abs(medianBpm - opts.expectedBpm) / opts.expectedBpm > 0.12)
    reason = 'disagrees-with-pulse-rate';

  return {
    ibis: ibis.map((ms) => Math.round(ms)),
    total,
    kept,
    medianBpm: medianBpm && Math.round(medianBpm * 10) / 10,
    ok: reason === null,
    reason,
  };
}

/**
 * Live beat detector for on-screen feedback. Feed it waveform samples as they
 * arrive; it returns peaks it has not reported before. Peaks are reported once
 * a few samples after them have arrived, so the flash lags the beat by ~0.2 s.
 */
export class LiveBeatDetector {
  constructor({ windowSec = 6 } = {}) {
    this.windowSec = windowSec;
    this.samples = [];
    this.lastPeak = -Infinity;
    this.expectedBpm = null;
  }

  setExpectedBpm(bpm) {
    this.expectedBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : null;
  }

  reset() {
    this.samples = [];
    this.lastPeak = -Infinity;
  }

  /** @param {{t:number, v:number}[]} newSamples @returns {number[]} new peak times */
  push(newSamples) {
    if (!newSamples.length) return [];
    this.samples.push(...newSamples);
    const end = this.samples[this.samples.length - 1].t;
    const start = end - this.windowSec;
    let cut = 0;
    while (cut < this.samples.length && this.samples[cut].t < start) cut++;
    if (cut) this.samples.splice(0, cut);

    const settle = 0.15; // only trust a peak once 150 ms of samples follow it
    const minGap = this.expectedBpm ? (0.6 * 60) / this.expectedBpm : MIN_IBI_MS / 1000;
    const fresh = [];
    for (const t of findPeaks(this.samples, { expectedBpm: this.expectedBpm ?? undefined })) {
      if (t > end - settle) continue;
      if (t - this.lastPeak < minGap) continue;
      fresh.push(t);
      this.lastPeak = t;
    }
    return fresh;
  }
}

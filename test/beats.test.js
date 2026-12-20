import test from 'node:test';
import assert from 'node:assert/strict';
import { findPeaks, beatsFromSegments, LiveBeatDetector, cleanSamples } from '../shared/beats.js';
import { pulseWave } from './helpers.js';

test('finds every beat in a clean waveform, to within a frame', () => {
  const { samples, beatTimes } = pulseWave({ bpm: 68 });
  const peaks = findPeaks(samples, { expectedBpm: 68 });
  const inside = beatTimes.filter((b) => b > samples[2].t && b < samples.at(-3).t);
  assert.equal(peaks.length, inside.length);
  for (let i = 0; i < peaks.length; i++) assert.ok(Math.abs(peaks[i] - inside[i]) < 1 / 30);
});

test('keeps natural beat-to-beat variation instead of flattening it', () => {
  const { samples, beatTimes } = pulseWave({ bpm: 75, jitter: 0.15, seed: 7 });
  const r = beatsFromSegments([samples], { expectedBpm: 75 });
  assert.ok(r.ok, r.reason);
  const truth = beatTimes.slice(1).map((b, i) => (b - beatTimes[i]) * 1000);
  const spread = (xs) => Math.max(...xs) - Math.min(...xs);
  assert.ok(spread(r.ibis) > 0.5 * spread(truth));
});

test('never joins two segments into one long fake beat', () => {
  const a = pulseWave({ bpm: 60, seconds: 10, t0: 0 }).samples;
  const b = pulseWave({ bpm: 60, seconds: 10, t0: 30 }).samples;
  const r = beatsFromSegments([a, b], { expectedBpm: 60 });
  assert.ok(r.ibis.every((ms) => ms < 1300));
});

test('rejects pure noise', () => {
  let s = 3;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const noise = Array.from({ length: 600 }, (_, i) => ({ t: i / 30, v: rnd() }));
  const r = beatsFromSegments([noise], { expectedBpm: 70 });
  assert.equal(r.ok, false);
});

test('flags beats that disagree with the SDK pulse rate', () => {
  const { samples } = pulseWave({ bpm: 90 });
  const r = beatsFromSegments([samples], { expectedBpm: 60 });
  assert.equal(r.ok, false);
});

test('dedupes repeated timestamps and sorts', () => {
  const c = cleanSamples([{ t: 2, v: 1 }, { t: 1, v: 0 }, { t: 2, v: 5 }, { t: NaN, v: 1 }]);
  assert.deepEqual(c, [{ t: 1, v: 0 }, { t: 2, v: 5 }]);
});

test('live detector reports each beat once, shortly after it happens', () => {
  const { samples, beatTimes } = pulseWave({ bpm: 70, seconds: 15 });
  const det = new LiveBeatDetector();
  det.setExpectedBpm(70);
  const seen = [];
  for (let i = 0; i < samples.length; i += 5) seen.push(...det.push(samples.slice(i, i + 5)));
  const expected = beatTimes.filter((b) => b > 0.8 + samples[0].t && b < samples.at(-1).t - 0.3);
  const matched = expected.filter((b) => seen.some((p) => Math.abs(p - b) < 0.05));
  assert.ok(matched.length >= expected.length - 1, `${matched.length}/${expected.length}`);
  assert.equal(new Set(seen.map((t) => t.toFixed(2))).size, seen.length);
});

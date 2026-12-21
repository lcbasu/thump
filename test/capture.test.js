import test from 'node:test';
import assert from 'node:assert/strict';
import { CaptureSession } from '../shared/capture.js';
import { pulseWave } from './helpers.js';

function feed(session, samples, pulse, fps = 30, chunk = 15) {
  for (let i = 0; i < samples.length; i += chunk) {
    const trace = samples.slice(i, i + chunk);
    if (session.push({ pulse: [pulse], trace, breath: trace })) return true;
  }
  return false;
}

test('does not record until framing is OK and pulse confidence is high', () => {
  const s = new CaptureSession({ goalSec: 5 });
  const { samples } = pulseWave({ bpm: 70, seconds: 3 });
  feed(s, samples, { value: 70, confidence: 95, stable: true });
  assert.equal(s.state, 'waiting');
  assert.equal(s.blocker(), 'framing');
  s.setValidation(true);
  feed(s, samples, { value: 70, confidence: 30, stable: true });
  assert.equal(s.blocker(), 'warming');
  assert.equal(s.goodSec, 0);
});

test('pauses on bad signal without throwing away good seconds, then finishes', () => {
  const s = new CaptureSession({ goalSec: 20 });
  s.setValidation(true);
  const good = { value: 72, confidence: 97, stable: true };
  feed(s, pulseWave({ bpm: 72, seconds: 12, t0: 0 }).samples, good);
  const before = s.goodSec;
  assert.ok(before > 11 && s.state === 'recording');
  s.setValidation(false); // face left the frame
  feed(s, pulseWave({ bpm: 72, seconds: 5, t0: 12 }).samples, good);
  assert.equal(s.goodSec, before);
  s.setValidation(true);
  const done = feed(s, pulseWave({ bpm: 72, seconds: 12, t0: 17 }).samples, good);
  assert.ok(done);
  assert.equal(s.state, 'done');
  const r = s.result();
  assert.equal(r.rate, 72);
  assert.ok(r.beats.length >= 18, `beats ${r.beats.length}`);
  assert.ok(r.beats.every((ms) => Math.abs(ms - 833) < 60));
  assert.ok(r.breath.length > 50);
});

test('falls back to an even tempo at the measured rate when beat timing is noisy', () => {
  // goalSec above the 13 s of noise so every sample is kept (the session now
  // stops exactly at the goal, and 10 s of this noise can pass by chance).
  const s = new CaptureSession({ goalSec: 30 });
  s.setValidation(true);
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const noise = Array.from({ length: 400 }, (_, i) => ({ t: i / 30, v: rnd() }));
  feed(s, noise, { value: 64, confidence: 90, stable: true });
  const r = s.result();
  assert.deepEqual(r.beats, []);
  assert.equal(r.tempo, 64);
});

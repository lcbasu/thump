// The live capture loop, fed synthetic SDK-like packets (test-only waveforms).
// Covers the two bugs seen in the 21 Dec demo recording: readouts and the seal
// froze while "recording" continued, and "Kept 27 of 20 s".
import test from 'node:test';
import assert from 'node:assert/strict';
import { CaptureSession } from '../shared/capture.js';
import { LiveBeatDetector } from '../shared/beats.js';
import { pulseWave } from './helpers.js';

const FPS = 30;
const breathAt = (t0, t1) => Array.from({ length: Math.round((t1 - t0) * 10) }, (_, i) => ({ t: t0 + i / 10, v: Math.sin(i / 8) }));

/** Packets every `step` s like the SDK: pulse reading + waveform + breathing. */
function* packets({ t0 = 0, seconds, bpm = 72, step = 0.5, cardio = true, seed = 1 }) {
  const { samples } = pulseWave({ bpm, seconds, t0, fps: FPS, seed });
  for (let a = t0; a < t0 + seconds - 1e-9; a += step) {
    const trace = samples.filter((s) => s.t >= a && s.t < a + step);
    yield {
      pulse: cardio ? [{ value: bpm, confidence: 95, stable: true, t: a + step }] : [],
      trace: cardio ? trace : [],
      breath: breathAt(a, a + step),
    };
  }
}

/** What the renderer does with each packet: flash on fresh beats while the pulse is trusted. */
function run(session, stream) {
  const detector = new LiveBeatDetector();
  const log = [];
  for (const p of stream) {
    if (session.state === 'done') break;
    const fresh = detector.push(p.trace);
    const finished = session.push(p);
    const t = session.clock;
    const flashes = session.blocker() === null || finished ? fresh.length : 0;
    log.push({ t, flashes, kept: session.goodSec, blocker: session.blocker(), readouts: session.readouts(), finished });
    if (finished) break;
  }
  return log;
}

const maxHole = (segments) => Math.max(0, ...segments.flatMap((seg) => seg.slice(1).map((s, i) => s.t - seg[i].t)));
const kept = (segments) => segments.reduce((a, seg) => a + (seg.at(-1).t - seg[0].t), 0);

test('flash and readouts keep updating for the whole capture, and it ends at exactly 20 s', () => {
  const s = new CaptureSession();
  s.setValidation(true);
  const log = run(s, packets({ seconds: 30 }));
  assert.equal(s.state, 'done');
  assert.equal(s.goodSec, 20);
  assert.ok(Math.abs(kept(s.segments) - 20) < 1 / FPS + 1e-9, `kept ${kept(s.segments)}`);
  const first = log.find((l) => l.flashes).t;
  const end = log.at(-1).t;
  for (let a = first; a < end - 2; a += 1) {
    const n = log.filter((l) => l.t > a && l.t <= a + 2).reduce((x, l) => x + l.flashes, 0);
    assert.ok(n >= 1, `no flash between ${a.toFixed(1)} and ${(a + 2).toFixed(1)} s`);
  }
  assert.ok(log.every((l) => l.readouts.pulse === '72 bpm' || l.t < 1));
  assert.ok(log.every((l) => Number(l.readouts.kept.split(' ')[0]) <= 20));
  assert.equal(log.at(-1).readouts.kept, '20 of 20 s');
});

test('a late burst of waveform cannot push the counter past 20 s', () => {
  const s = new CaptureSession();
  s.setValidation(true);
  run(s, packets({ seconds: 16 }));
  assert.ok(s.goodSec > 15 && s.goodSec < 16.1);
  const { samples } = pulseWave({ bpm: 72, seconds: 15, t0: 16, fps: FPS });
  const done = s.push({ pulse: [{ value: 72, confidence: 95, stable: true, t: 31 }], trace: samples, breath: [] });
  assert.equal(done, true);
  assert.equal(s.goodSec, 20);
  assert.equal(s.readouts().kept, '20 of 20 s');
  assert.ok(kept(s.segments) <= 20 + 1 / FPS);
  assert.equal(s.push({ pulse: [], trace: samples, breath: [] }), false); // done stays done
  assert.equal(s.goodSec, 20);
});

test('the demo stall: pulse and waveform stop while breathing continues', () => {
  const s = new CaptureSession();
  s.setValidation(true);
  // 6 s of good signal, then 22 s where the SDK sends only breathing, then it comes back.
  const stream = [...packets({ seconds: 6 }), ...packets({ t0: 6, seconds: 22, cardio: false }), ...packets({ t0: 28, seconds: 20, seed: 3 })];
  const log = run(s, stream);
  const stall = log.filter((l) => l.t > 8.5 && l.t <= 28);
  assert.ok(stall.length > 30);
  assert.ok(stall.every((l) => l.blocker === 'lost'), 'stale reading must not count as recording');
  assert.ok(stall.every((l) => l.readouts.pulse === '–' && l.readouts.confidence === '–'), 'no frozen numbers');
  assert.ok(stall.every((l) => l.flashes === 0));
  assert.ok(stall.every((l) => l.kept < 6.1), 'kept does not grow without a waveform');
  assert.equal(s.state, 'done');
  assert.equal(s.goodSec, 20);
  assert.ok(maxHole(s.segments) <= 0.5, `a segment spans a ${maxHole(s.segments).toFixed(1)} s hole`);
  assert.ok(Math.abs(kept(s.segments) - 20) < 1 / FPS + 1e-9);
  const after = log.filter((l) => l.t > 29.5);
  assert.ok(after.some((l) => l.flashes > 0) && after.every((l) => l.readouts.pulse === '72 bpm'));
});

test('a hole in the waveform is split out even while pulse readings keep coming', () => {
  const s = new CaptureSession();
  s.setValidation(true);
  const a = pulseWave({ bpm: 70, seconds: 5, t0: 0, fps: FPS }).samples;
  const b = pulseWave({ bpm: 70, seconds: 5, t0: 6.5, fps: FPS }).samples; // 1.5 s hole
  const p = (t) => [{ value: 70, confidence: 95, stable: true, t }];
  s.push({ pulse: p(5), trace: a, breath: [] });
  s.push({ pulse: p(6), trace: [], breath: breathAt(5, 6.4) });
  s.push({ pulse: p(11.5), trace: b, breath: [] });
  assert.ok(s.goodSec < 10, `hole counted: ${s.goodSec}`);
  assert.ok(maxHole([...s.segments, s.current]) <= 0.5);
});

test('the wall-clock watchdog drops a stale reading', () => {
  const s = new CaptureSession();
  s.setValidation(true);
  run(s, packets({ seconds: 5 }));
  assert.equal(s.blocker(), null);
  s.signalLost();
  assert.equal(s.blocker(), 'warming');
  assert.equal(s.readouts().pulse, '–');
  assert.equal(s.current, null);
});

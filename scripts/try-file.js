// Headless check of the whole pipeline on a recorded video (no camera, no UI):
//   SMARTSPECTRA_API_KEY=... npm run try:file -- path/to/face-video.mp4
// Prints the SDK's live pulse readings, then the card heartbeat Thump would seal.
// Output is from a recorded video, and the printed card says so (input: "recorded").
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { CaptureSession } from '../shared/capture.js';
import { LiveBeatDetector } from '../shared/beats.js';
import { encodeCard, CARD_VERSION } from '../shared/card.js';

const require = createRequire(import.meta.url);
const { SmartSpectraSDK, MetricType, breathingMetrics, ValidationCode, decodeMetrics } = require('@smartspectra/node-sdk');

const file = process.argv[2];
const apiKey = process.env.SMARTSPECTRA_API_KEY;
if (!file || !existsSync(file)) { console.error('usage: npm run try:file -- <video.mp4>'); process.exit(2); }
if (!apiKey) { console.error('Set SMARTSPECTRA_API_KEY first (from physiology.presagetech.com).'); process.exit(2); }

const tsSec = (ts) => (typeof ts === 'number' ? ts : Number(ts?.toNumber ? ts.toNumber() : ts)) / 1e6;
const session = new CaptureSession({ minConfidence: Number(process.env.THUMP_MIN_CONFIDENCE) || undefined });
const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [MetricType.PULSE_RATE, MetricType.ARTERIAL_PRESSURE_TRACE, ...breathingMetrics],
  enableTelemetry: false,
});

let lastPrint = 0;
let finished = false;
// Live-loop checks, the same rules the app's capture screen uses.
const detector = new LiveBeatDetector();
let lastFlashT = null;
let longestNoFlash = 0;
let maxKept = 0;
sdk.on('validationStatus', (code, _ts, hint) => {
  session.setValidation(code === ValidationCode.kOk);
  if (code !== ValidationCode.kOk) console.log(`validation ${code}: ${hint}`);
});
sdk.on('error', (code, msg) => { console.error(`SDK error ${code}: ${msg}`); process.exitCode = 1; });
sdk.on('metrics', (buf) => {
  const m = decodeMetrics(buf);
  const pulse = (m.cardio?.pulseRate || []).map((p) => ({ value: p.value, confidence: p.confidence, stable: p.stable, t: p.timestamp == null ? undefined : tsSec(p.timestamp) }));
  const trace = (m.cardio?.arterialPressureTrace || []).map((s) => ({ t: tsSec(s.timestamp), v: s.value }));
  const breath = (m.breathing?.upperTrace || []).map((s) => ({ t: tsSec(s.timestamp), v: s.value }));
  const p = pulse.at(-1);
  if (p && Date.now() - lastPrint > 1000) {
    lastPrint = Date.now();
    console.log(`pulse ${p.value.toFixed(1)} bpm  confidence ${p.confidence.toFixed(0)}  stable ${p.stable}  kept ${session.goodSec.toFixed(1)} s  [${session.blocker() ?? 'recording'}]`);
  }
  if (finished) return;
  const fresh = detector.push(trace);
  if (session.push({ pulse, trace, breath })) finished = true;
  maxKept = Math.max(maxKept, session.goodSec);
  if (session.state === 'recording' && session.isGood()) {
    for (const t of fresh) lastFlashT = t;
    if (lastFlashT != null) longestNoFlash = Math.max(longestNoFlash, session.clock - lastFlashT);
  } else {
    lastFlashT = null; // paused: the ring is not filling, so no flash is expected
  }
});

sdk.useFile(file, {});
await sdk.start();
await new Promise((resolve) => {
  const t = setInterval(() => {
    if (finished || sdk.processingStatus !== 3 /* kRunning */) { clearInterval(t); resolve(); }
  }, 250);
});
await sdk.stopAsync().catch(() => {});
await sdk.destroy();

if (!finished) {
  console.log(`\nNot enough good signal in this video: kept ${session.goodSec.toFixed(1)} of ${session.opts.goalSec} s.`);
  process.exit(1);
}
console.log(`live loop: kept peaked at ${maxKept.toFixed(2)} of ${session.opts.goalSec} s; longest stretch recording without a beat flash ${longestNoFlash.toFixed(1)} s`);
if (maxKept > session.opts.goalSec || longestNoFlash > 3) {
  console.error('FAIL: kept went past the goal, or the beat flash stalled while recording.');
  process.exitCode = 1;
}
const r = session.result();
console.log('\nbeat check:', JSON.stringify({ ...r.beatCheck, ibis: undefined }));
console.log(`beats kept: ${r.beats.length}, tempo ${r.tempo}, SDK rate ${r.rate}`);
const link = `https://thump-card.pages.dev/#c=${await encodeCard({
  v: CARD_VERSION, to: '', from: '', note: '', at: Date.now(),
  beats: r.beats, rate: null, tempo: r.tempo, breath: r.breath, input: 'recorded',
})}`;
console.log(`card (marked as recorded input): ${link}`);

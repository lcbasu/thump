// Thump desktop app: renderer. Bundled by esbuild into dist/renderer.js.
import {
  SmartSpectraSDK,
  ProcessingStatus,
  ValidationCode,
  MetricType,
  breathingMetrics,
} from '@smartspectra/node-sdk/renderer';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import QRCode from 'qrcode';
import { CaptureSession, DEFAULTS } from '../shared/capture.js';
import { LiveBeatDetector } from '../shared/beats.js';
import { encodeCard, CARD_VERSION } from '../shared/card.js';
import { sealSvg } from '../shared/seal.js';
import { HeartPlayer } from '../shared/player.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let config = null;

// ---------------------------------------------------------------- screens
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  $('error').hidden = true;
  document.body.dataset.screen = id;
}

// ---------------------------------------------------------------- copy
// Our own words for the SDK's framing checks; the SDK hint is the fallback.
const V = ValidationCode;
const FRAMING = {
  [V.kNoFaceFound]: "I can't see you yet. Sit where the camera can see your face.",
  [V.kMultipleFacesFound]: 'Just one face, please. This one is yours.',
  [V.kFaceNotCentered]: 'Shift a little so your face is in the middle.',
  [V.kFaceTooHigh]: 'Move down a touch, or tilt the screen up.',
  [V.kFaceTooLow]: 'Sit up a little, or tilt the screen down.',
  [V.kTooDark]: "It's a bit dark. Face a lamp or a window.",
  [V.kTooBright]: 'Too much light. Turn away from the window behind or beside you.',
  [V.kChestNotVisible]: 'Sit back a little so your shoulders are in view.',
  [V.kCameraTuning]: 'The camera is adjusting to the light…',
  [V.kFrameRateTooLow]: 'The camera is struggling. More light usually helps.',
  [V.kExcessiveMotion]: 'Stay still for a moment.',
  [V.kFaceTooClose]: 'A little further back.',
  [V.kFaceTooFar]: 'Come a little closer.',
  [V.kFaceNotForward]: 'Look toward the screen.',
};

const ERRORS = {
  2: ['Presage did not accept the key', 'Check that you pasted the whole key from your Presage developer portal.', true],
  4: ['Your Presage plan is out of credits', 'Your developer portal shows your plan and credits.', true],
  5: ['No connection to Presage', 'Thump needs the internet only to check your key with Presage. Video and vitals stay on this computer.', false],
  6: ['Presage had a problem', 'This is on their side. Try again in a minute.', false],
  7: ['The camera is not available', 'Another app may be using it. On macOS, check System Settings > Privacy & Security > Camera and allow Thump (or Electron).', false],
  13: ['This key cannot read pulse', 'Your Presage plan does not include the cardio metrics Thump needs.', true],
  14: ['The camera is too slow', 'More light usually fixes this. Closing other heavy apps helps too.', false],
};

// ---------------------------------------------------------------- hello
async function hello() {
  config = await window.thump.config();
  $('telemetry').checked = config.telemetry;
  if (config.recordedInput) {
    $('recorded-banner').hidden = false;
    $('recorded-name').textContent = config.recordedName;
    document.body.classList.add('has-banner');
  }
  show('hello');
}

$('telemetry').addEventListener('change', async (e) => {
  config.telemetry = await window.thump.setTelemetry(e.target.checked);
});
$('forget-key').addEventListener('click', async (e) => {
  e.preventDefault();
  await window.thump.forgetKey();
  config = await window.thump.config();
  e.target.textContent = config.hasKey ? 'Key comes from SMARTSPECTRA_API_KEY' : 'Key forgotten';
});
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-open]');
  if (a) { e.preventDefault(); window.thump.open(a.dataset.open); }
});

$('go').addEventListener('click', async () => {
  config = await window.thump.config();
  if (!config.hasKey) return show('key');
  startCapture();
});

$('key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('key-error').textContent = '';
  try {
    await window.thump.saveKey($('key-input').value);
    $('key-input').value = '';
    config = await window.thump.config();
    startCapture();
  } catch (err) {
    $('key-error').textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
});

// ---------------------------------------------------------------- capture
let sdk = null;
let session = null;
let detector = null;
let recordedVideo = null;
let lastCode = null;
let hintTimer = null;
let startedAt = 0;
let lastTraceWall = 0;  // performance.now() of the last waveform sample
let watchdog = null;
const STALL_MS = 2500;  // no waveform for this long (wall clock) = signal lost
const wave = []; // recent pulse waveform for the instrument strip
const breathWin = [];

const tsSec = (ts) => {
  if (ts == null) return 0;
  if (typeof ts === 'number') return ts / 1e6;
  if (typeof ts === 'bigint') return Number(ts) / 1e6;
  if (typeof ts.toNumber === 'function') return ts.toNumber() / 1e6;
  return Number(ts) / 1e6;
};
const series = (arr) => (arr || []).map((m) => ({ t: tsSec(m.timestamp), v: m.value }));

function mountSeal(el, seed) {
  el.innerHTML = sealSvg({ id: `${el.id}-svg`, seed });
}

function beatFlash(el) {
  const frames = reduceMotion
    ? [{ filter: 'brightness(1)' }, { filter: 'brightness(1.4)' }, { filter: 'brightness(1)' }]
    : [
        { transform: 'scale(1)', filter: 'brightness(1)' },
        { transform: 'scale(1.08)', filter: 'brightness(1.28)', offset: 0.18 },
        { transform: 'scale(1)', filter: 'brightness(1)' },
      ];
  el.animate(frames, { duration: 420, easing: 'ease-out' });
}

function setStatus(main, sub = '') {
  $('status').textContent = main;
  $('substatus').textContent = sub;
}

function renderProgress() {
  const p = session ? session.progress() : 0;
  $('ring').style.strokeDasharray = `${(p * 100).toFixed(2)} 100`;
  $('ring').style.opacity = p > 0 ? '1' : '0';
  $('r-kept').textContent = session ? session.readouts().kept : '0 of 20 s';
}

function renderStatus() {
  if (!session) return;
  const b = session.blocker();
  const left = Math.max(0, Math.ceil(session.opts.goalSec - session.goodSec));
  const seal = $('live-seal');
  seal.classList.toggle('asleep', !(session.pulse && !session.isStale() && session.pulse.confidence >= session.opts.holdConfidence));
  if (session.state === 'done') return setStatus('Got it.', 'Turning the camera off.');
  if (b === 'framing') {
    const waited = (performance.now() - startedAt) / 1000;
    return setStatus(FRAMING[lastCode] || 'Finding your face…', waited > 60 ? 'Even, soft light on your face works best. Sit still, shoulders in view.' : '');
  }
  if (b === 'warming') {
    const waited = (performance.now() - startedAt) / 1000;
    return setStatus(
      session.state === 'recording' ? 'Lost you for a second. Stay still…' : 'Listening for your pulse…',
      waited > 75 ? 'Still faint. Try facing a window or a lamp, and keep very still.' : 'This takes about fifteen seconds. Breathe normally.',
    );
  }
  if (b === 'lost') {
    return setStatus(
      session.state === 'recording' ? 'Lost your pulse for a moment. Stay still…' : 'Listening for your pulse…',
      session.state === 'recording' ? 'Nothing is lost; the ring carries on when it comes back.' : 'This takes about fifteen seconds. Breathe normally.',
    );
  }
  if (b === 'unstable') return setStatus('Hold still. The signal is flickering.', '');
  setStatus(left > 1 ? 'There it is. Stay just like this.' : 'Almost…', `${left} second${left === 1 ? '' : 's'} to go`);
}

function drawWave() {
  const c = $('wave');
  const g = c.getContext('2d');
  const w = c.width;
  const h = c.height;
  g.clearRect(0, 0, w, h);
  if (wave.length < 2) return;
  // Scroll with the SDK clock, not the last sample, so a stalled waveform
  // visibly runs out instead of freezing on screen.
  const end = Math.max(wave[wave.length - 1].t, session?.clock ?? -Infinity);
  const span = 6;
  const pts = wave.filter((p) => p.t >= end - span);
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
  const pad = (hi - lo) * 0.15 || 1;
  g.lineWidth = 2;
  g.lineJoin = 'round';
  g.strokeStyle = '#a5241c';
  g.beginPath();
  pts.forEach((p, i) => {
    const x = w - ((end - p.t) / span) * w;
    const y = h - ((p.v - lo + pad) / (hi - lo + 2 * pad)) * h;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  });
  g.stroke();
}

function onMetrics(m) {
  const pulse = (m.cardio?.pulseRate || []).map((p) => ({ value: p.value, confidence: p.confidence, stable: p.stable, t: p.timestamp == null ? undefined : tsSec(p.timestamp) }));
  const trace = series(m.cardio?.arterialPressureTrace);
  const breath = series(m.breathing?.upperTrace);
  const br = m.breathing?.rate?.at(-1);

  const latest = pulse.at(-1);
  if (latest) detector.setExpectedBpm(latest.confidence >= session.opts.holdConfidence ? latest.value : null);
  if (br) $('r-breath').textContent = br.confidence > 0 ? `${Math.round(br.value)} /min` : 'warming';

  let fresh = [];
  if (trace.length) {
    lastTraceWall = performance.now();
    wave.push(...trace);
    while (wave.length && wave[0].t < trace.at(-1).t - 8) wave.shift();
    fresh = detector.push(trace);
  }
  if (breath.length) {
    breathWin.push(...breath);
    while (breathWin.length && breathWin[0].t < breath.at(-1).t - 12) breathWin.shift();
    let lo = Infinity, hi = -Infinity;
    for (const p of breathWin) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
    const x = hi > lo ? (breath.at(-1).v - lo) / (hi - lo) : 0.5;
    document.querySelector('.glow').style.setProperty('--breath', x.toFixed(3));
  }

  const finished = session.push({ pulse, trace, breath });
  // Only flash for beats while the SDK's own pulse reading is current and confident.
  const p = session.pulse;
  if (p && !session.isStale() && p.stable && p.confidence >= session.opts.holdConfidence) {
    for (const _ of fresh) beatFlash($('live-seal'));
  }
  drawWave();
  renderReadouts();
  renderProgress();
  renderStatus();
  if (finished) finishCapture();
}

function renderReadouts() {
  if (!session) return;
  const r = session.readouts();
  $('r-pulse').textContent = r.pulse;
  $('r-conf').textContent = r.confidence;
}

// The SDK can keep sending breathing while pulse and waveform stop. Packets
// still arrive then, so also watch the wall clock: no waveform for a while
// means the last reading is stale, whatever the SDK clock says.
function startWatchdog() {
  clearInterval(watchdog);
  lastTraceWall = performance.now();
  watchdog = setInterval(() => {
    if (!session || session.state === 'done' || !session.pulse) return;
    if (performance.now() - lastTraceWall > STALL_MS) {
      session.signalLost();
      drawWave();
      renderReadouts();
      renderProgress();
      renderStatus();
    }
  }, 500);
}

function onValidation(code, _ts, hint) {
  session?.setValidation(code === V.kOk);
  if (code === lastCode) return;
  lastCode = code;
  // Debounce: a still subject can flicker between OK and a borderline code.
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    if (!FRAMING[code] && code !== V.kOk && hint) FRAMING[code] = hint;
    renderStatus();
    renderProgress();
  }, 350);
}

function showError(code, message) {
  const [title, body, keyIssue] = ERRORS[code] || ['Something went wrong', message || 'The SDK stopped unexpectedly.', false];
  $('error-title').textContent = title;
  $('error-body').textContent = body;
  $('error-code').textContent = `SmartSpectra error ${code}${message ? `: ${message}` : ''}`;
  $('error-key').hidden = !keyIssue;
  $('error').hidden = false;
}

async function startCapture() {
  show('capture');
  mountSeal($('live-seal'), 11);
  setStatus('Waking the camera…');
  session = new CaptureSession(config.minConfidence ? { minConfidence: config.minConfidence } : {});
  detector = new LiveBeatDetector();
  wave.length = 0;
  breathWin.length = 0;
  lastCode = null;
  startedAt = performance.now();
  startWatchdog();
  renderProgress();
  for (const id of ['r-pulse', 'r-conf', 'r-breath']) $(id).textContent = '–';

  const apiKey = await window.thump.apiKey();
  sdk = new SmartSpectraSDK({
    apiKey,
    // Pulse rate (to know the signal is real), the pulse waveform (to time each
    // beat) and breathing (for the card's slow glow). Nothing else.
    requestedMetrics: [MetricType.PULSE_RATE, MetricType.ARTERIAL_PRESSURE_TRACE, ...breathingMetrics],
    enableTelemetry: config.telemetry === true,
    enableAccumulatedOutput: false,
  });
  sdk.on('metrics', (buf) => {
    try { onMetrics(decodeMetrics(buf)); } catch (e) { console.error('[thump] metrics', e); }
  });
  sdk.on('validationStatus', onValidation);
  sdk.on('error', (code, message) => {
    console.error('[thump] sdk error', code, message);
    showError(code, message);
  });
  sdk.on('processingStatus', (s) => {
    if (s === ProcessingStatus.kRunning && !session.pulse) setStatus('Finding your face…');
  });
  sdk.on('streamAvailable', (stream) => {
    $('preview').srcObject = stream;
    $('preview').classList.add('mirrored');
  });

  try {
    if (config.recordedInput) {
      // Recorded video instead of the camera (clearly labelled everywhere).
      recordedVideo = document.createElement('video');
      recordedVideo.src = config.recordedInput;
      recordedVideo.muted = true;
      recordedVideo.playsInline = true;
      await recordedVideo.play();
      const stream = recordedVideo.captureStream();
      sdk.useMediaStream(stream);
      $('preview').srcObject = stream;
      $('preview').classList.remove('mirrored');
    }
    await sdk.start();
  } catch (err) {
    showError(err.code ?? 'JS', err.message);
  }
}

async function stopSdk() {
  clearInterval(watchdog);
  watchdog = null;
  const s = sdk;
  sdk = null;
  if (recordedVideo) { recordedVideo.pause(); recordedVideo.src = ''; recordedVideo = null; }
  $('preview').srcObject = null;
  if (!s) return;
  try { await s.stop(); } catch { /* already stopped */ }
  try { s.destroy(); } catch { /* already destroyed */ }
}

let measured = null;
async function finishCapture() {
  measured = session.result();
  measured.input = config.recordedInput ? 'recorded' : 'camera';
  await stopSdk(); // camera off as soon as we have what we need
  setTimeout(openWrite, reduceMotion ? 0 : 700);
}

$('cancel').addEventListener('click', async () => { await stopSdk(); show('hello'); });
$('error-retry').addEventListener('click', async () => { await stopSdk(); startCapture(); });
$('error-key').addEventListener('click', async () => { await stopSdk(); show('key'); });
$('error-home').addEventListener('click', async () => { await stopSdk(); show('hello'); });

// ---------------------------------------------------------------- write
let previewPlayer = null;
function openWrite() {
  show('write');
  mountSeal($('preview-seal'), 13);
  const m = measured;
  const tempo = m.tempo ? Math.round(m.tempo) : null;
  $('preview-caption').textContent = m.beats.length
    ? `${m.beats.length} of your heartbeats, in the order they happened.`
    : `Your heart, at your measured pace of ${tempo} a minute.`;
  $('f-rate-label').textContent = m.rate ? `Show my pulse rate on the card (${m.rate} a minute)` : 'Show my pulse rate on the card';
  $('f-rate').disabled = !m.rate;
  const notice = $('fallback-notice');
  notice.hidden = m.beats.length > 0;
  notice.textContent = 'Your pulse came through clearly, but the beat-by-beat timing was too faint to keep. The card will beat evenly at your measured rate, and it will say so. Record again in softer, even light for the real rhythm.';

  previewPlayer?.stop();
  previewPlayer = new HeartPlayer({ beats: m.beats, tempo: m.tempo, sound: false, haptics: false, onBeat: () => beatFlash($('preview-seal')) });
  previewPlayer.start();
  $('preview-sound').setAttribute('aria-pressed', 'false');
  $('preview-sound').textContent = 'Hear it';
  $('f-to').focus();
}

$('preview-sound').addEventListener('click', (e) => {
  const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', String(on));
  e.currentTarget.textContent = on ? 'Mute' : 'Hear it';
  previewPlayer?.setSound(on);
});
$('f-note').addEventListener('input', (e) => { $('note-count').textContent = `${[...e.target.value].length} / 280`; });
$('retake').addEventListener('click', () => { previewPlayer?.stop(); startCapture(); });

let cardUrl = '';
$('write-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const m = measured;
  const card = {
    v: CARD_VERSION,
    to: $('f-to').value,
    from: $('f-from').value,
    note: $('f-note').value,
    at: Date.now(),
    beats: m.beats,
    rate: $('f-rate').checked ? m.rate : null,
    tempo: m.tempo,
    breath: m.breath,
    input: m.input,
  };
  try {
    cardUrl = `${config.cardBase}#c=${await encodeCard(card)}`;
  } catch (err) {
    showError('card', `Could not seal the card: ${err.message}`);
    return;
  }
  previewPlayer?.stop();
  show('sealed');
  mountSeal($('sealed-seal'), 17);
  $('link').value = cardUrl;
  $('qr').innerHTML = await QRCode.toString(cardUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'L', color: { dark: '#2a211c', light: '#0000' } });
  $('copy').textContent = 'Copy link';
});

$('copy').addEventListener('click', async () => {
  await window.thump.copy(cardUrl);
  $('copy').textContent = 'Copied';
});
$('link').addEventListener('focus', (e) => e.target.select());
$('open-card').addEventListener('click', () => window.thump.open(cardUrl));
$('another').addEventListener('click', () => { measured = null; show('hello'); });

// README screenshots (THUMP_SHOT): jump to a static screen. Never shows vitals.
window.__thumpShow = (id) => { if (id === 'key' || id === 'hello') show(id); };

hello();
void DEFAULTS;

// Capture session: decides when the camera signal is good enough to record,
// collects only the good stretches, and turns them into a card's heartbeat.
// Pure logic with no DOM or SDK imports, so it is unit-tested directly.

import { beatsFromSegments } from './beats.js';
import { packBreath } from './card.js';

export const DEFAULTS = Object.freeze({
  goalSec: 20,        // seconds of good signal a card needs
  minConfidence: 80,  // SDK pulse confidence (0-100) to start recording
  holdConfidence: 65, // below this, recording pauses (hysteresis)
  staleSec: 2,        // no pulse reading or waveform for this long (SDK time) = signal lost
  maxGapSec: 0.5,     // a hole in the waveform longer than this splits the stretch
});

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null;
};

const span = (seg) => (seg.length > 1 ? seg[seg.length - 1].t - seg[0].t : 0);

export class CaptureSession {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.state = 'waiting'; // waiting -> recording -> done
    this.validationOk = false;
    this.pulse = null;      // latest { value, confidence, stable }
    this.segments = [];     // closed good stretches of waveform samples
    this.current = null;    // open stretch
    this.breath = [];
    this.rates = [];
    this.goodSec = 0;
    this.closedSec = 0;     // seconds in closed segments
    this.clock = -Infinity; // latest SDK time seen in any series
    this.lastPulseT = -Infinity;
    this.lastTraceT = -Infinity;
  }

  /** SDK validation status changed. ok = code is kOk. */
  setValidation(ok) {
    this.validationOk = !!ok;
    if (!this.isGood()) this.closeSegment();
  }

  /** Why we are not recording right now, or null if we are. */
  blocker() {
    if (this.state === 'done') return null;
    if (!this.validationOk) return 'framing';
    if (!this.pulse) return 'warming';
    if (this.isStale()) return 'lost';
    if (!this.pulse.stable) return 'unstable';
    const need = this.state === 'recording' ? this.opts.holdConfidence : this.opts.minConfidence;
    if (this.pulse.confidence < need) return 'warming';
    return null;
  }

  isGood() {
    return this.blocker() === null;
  }

  /**
   * True when the SDK has stopped sending pulse readings or waveform samples
   * while other data (breathing) keeps arriving. The last reading is then a
   * stale copy and must not keep the session "recording".
   */
  isStale() {
    if (!this.pulse) return false;
    const { staleSec } = this.opts;
    return this.clock - this.lastPulseT > staleSec || this.clock - this.lastTraceT > staleSec;
  }

  /** The host saw no waveform for a while (wall clock): drop the stale reading. */
  signalLost() {
    if (this.state === 'done') return;
    this.pulse = null;
    this.closeSegment();
  }

  /**
   * Feed one decoded metrics packet, already flattened:
   * { pulse: [{value, confidence, stable, t?}], trace: [{t, v}], breath: [{t, v}] }
   * Times are seconds (SDK clock). Returns true when the session just finished:
   * that happens exactly when 20 s of gap-free good waveform are kept, never later.
   */
  push({ pulse = [], trace = [], breath = [] }) {
    if (this.state === 'done') return false;
    const latest = pulse[pulse.length - 1];
    let packetT = -Infinity;
    for (const xs of [trace, breath]) if (xs.length) packetT = Math.max(packetT, xs[xs.length - 1].t);
    if (latest && Number.isFinite(latest.t)) packetT = Math.max(packetT, latest.t);
    if (packetT > this.clock) this.clock = packetT;
    if (latest) {
      this.pulse = latest;
      this.lastPulseT = Number.isFinite(latest.t) ? latest.t : this.clock;
    }
    if (trace.length) this.lastTraceT = trace[trace.length - 1].t;

    if (!this.isGood()) {
      this.closeSegment();
      return false;
    }
    if (this.state === 'waiting') this.state = 'recording';
    if (latest && latest.confidence >= this.opts.holdConfidence) this.rates.push(latest.value);
    for (const s of trace) {
      const last = this.current && this.current[this.current.length - 1];
      if (last && s.t <= last.t) continue;                       // duplicate or out of order
      if (last && s.t - last.t > this.opts.maxGapSec) this.closeSegment(); // never count a hole
      if (!this.current) this.current = [];
      this.current.push(s);
      this.goodSec = this.measure();
      if (this.goodSec >= this.opts.goalSec) break;              // stop exactly at the goal
    }
    this.breath.push(...breath);
    if (this.goodSec >= this.opts.goalSec) {
      this.closeSegment();
      this.goodSec = this.opts.goalSec;
      this.state = 'done';
      return true;
    }
    return false;
  }

  closeSegment() {
    if (this.current && this.current.length) {
      this.segments.push(this.current);
      this.closedSec += span(this.current);
    }
    this.current = null;
    this.goodSec = this.measure();
  }

  measure() {
    return Math.min(this.opts.goalSec, this.closedSec + (this.current ? span(this.current) : 0));
  }

  /** Text for the live readouts. A stale reading shows a dash, never a frozen number. */
  readouts() {
    const fresh = this.pulse && !this.isStale();
    const kept = Math.min(this.opts.goalSec, Math.floor(this.goodSec + 1e-6));
    return {
      pulse: fresh && this.pulse.confidence > 0 ? `${Math.round(this.pulse.value)} bpm` : '–',
      confidence: fresh ? `${Math.round(this.pulse.confidence)}%` : '–',
      kept: `${kept} of ${this.opts.goalSec} s`,
    };
  }

  progress() {
    return Math.min(1, this.goodSec / this.opts.goalSec);
  }

  /** The measured heartbeat, ready to put on a card. */
  result() {
    if (this.current) this.closeSegment();
    const rate = median(this.rates);
    const beats = beatsFromSegments(this.segments, { expectedBpm: rate ?? undefined });
    const breath = packBreath([...this.breath].sort((a, b) => a.t - b.t));
    return {
      rate: rate == null ? null : Math.round(rate),
      beats: beats.ok ? beats.ibis : [],
      tempo: beats.ok ? beats.medianBpm : rate,
      beatCheck: beats,
      breath,
    };
  }
}

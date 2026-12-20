// Capture session: decides when the camera signal is good enough to record,
// collects only the good stretches, and turns them into a card's heartbeat.
// Pure logic with no DOM or SDK imports, so it is unit-tested directly.

import { beatsFromSegments } from './beats.js';
import { packBreath } from './card.js';

export const DEFAULTS = Object.freeze({
  goalSec: 20,        // seconds of good signal a card needs
  minConfidence: 80,  // SDK pulse confidence (0-100) to start recording
  holdConfidence: 65, // below this, recording pauses (hysteresis)
});

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null;
};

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
    if (!this.pulse.stable) return 'unstable';
    const need = this.state === 'recording' ? this.opts.holdConfidence : this.opts.minConfidence;
    if (this.pulse.confidence < need) return 'warming';
    return null;
  }

  isGood() {
    return this.blocker() === null;
  }

  /**
   * Feed one decoded metrics packet, already flattened:
   * { pulse: [{value, confidence, stable}], trace: [{t, v}], breath: [{t, v}] }
   * Times are seconds. Returns true when the session just finished.
   */
  push({ pulse = [], trace = [], breath = [] }) {
    if (this.state === 'done') return false;
    const latest = pulse[pulse.length - 1];
    if (latest) this.pulse = latest;

    if (!this.isGood()) {
      this.closeSegment();
      return false;
    }
    if (this.state === 'waiting') this.state = 'recording';
    if (latest && latest.confidence >= this.opts.holdConfidence) this.rates.push(latest.value);
    if (!this.current) this.current = [];
    this.current.push(...trace);
    this.breath.push(...breath);
    this.goodSec = this.measure();
    if (this.goodSec >= this.opts.goalSec) {
      this.closeSegment();
      this.state = 'done';
      return true;
    }
    return false;
  }

  closeSegment() {
    if (this.current && this.current.length) this.segments.push(this.current);
    this.current = null;
    this.goodSec = this.measure();
  }

  measure() {
    const span = (seg) => (seg.length > 1 ? seg[seg.length - 1].t - seg[0].t : 0);
    return this.segments.reduce((a, s) => a + span(s), 0) + (this.current ? span(this.current) : 0);
  }

  progress() {
    return Math.min(1, this.goodSec / this.opts.goalSec);
  }

  /** The measured heartbeat, ready to put on a card. */
  result() {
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

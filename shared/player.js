// Replays a sealed heartbeat: the exact measured intervals, in order, on a loop.
// Sound is a soft synthesized "lub-dub"; phones that support it also get a tap.

export class HeartPlayer {
  /**
   * @param {{beats: number[], tempo: number, onBeat?: (i:number)=>void, sound?: boolean, haptics?: boolean}} o
   */
  constructor({ beats, tempo, onBeat = () => {}, sound = true, haptics = true }) {
    const even = tempo > 0 ? Math.round(60000 / tempo) : 1000;
    this.intervals = beats && beats.length ? beats : [even];
    this.onBeat = onBeat;
    this.sound = sound;
    this.haptics = haptics;
    this.i = 0;
    this.timer = null;
    this.ctx = null;
  }

  /** Must be called from a user gesture so audio is allowed to start. */
  start() {
    if (this.timer) return;
    if (this.sound && !this.ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    this.ctx?.resume?.();
    this.tick();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  setSound(on) {
    this.sound = on;
    if (on && !this.ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    this.ctx?.resume?.();
  }

  tick() {
    const idx = this.i % this.intervals.length;
    this.beat(idx);
    // After the last recorded beat, wait one typical interval before looping.
    const wait = this.intervals[idx];
    this.i++;
    this.timer = setTimeout(() => this.tick(), wait);
  }

  beat(idx) {
    this.onBeat(idx);
    if (this.sound && this.ctx) {
      const t = this.ctx.currentTime + 0.01;
      this.thud(t, 0.55, 58);
      this.thud(t + 0.13, 0.3, 66);
    }
    if (this.haptics && typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(18); } catch { /* not allowed here */ }
    }
  }

  thud(t, level, freq) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.6, t + 0.16);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(level, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    osc.connect(lp).connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.22);
  }
}

/** Loop a recorded breathing curve (forward, then back), calling back with a value in -1..1. */
export function breathLoop(breath, hz, onValue) {
  if (!breath || breath.length < 8) return () => {};
  const start = performance.now();
  let raf = 0;
  const frame = (now) => {
    // Play forward then backward so the loop never jumps.
    const span = breath.length - 1;
    let pos = (((now - start) / 1000) * hz) % (2 * span);
    if (pos > span) pos = 2 * span - pos;
    const i = Math.min(Math.floor(pos), span - 1);
    const f = pos - i;
    const a = breath[i];
    const b = breath[i + 1];
    onValue((a + (b - a) * f) / 100);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}

// Synthetic waveforms for unit tests only. The app never uses these.
export function pulseWave({ bpm = 72, seconds = 20, fps = 30, jitter = 0, noise = 0, t0 = 1000, seed = 1 } = {}) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const beatTimes = [];
  let t = t0 + 0.3;
  while (t < t0 + seconds) {
    beatTimes.push(t);
    t += (60 / bpm) * (1 + jitter * rnd());
  }
  const out = [];
  for (let i = 0; i < seconds * fps; i++) {
    const tt = t0 + i / fps;
    let v = 0.4 * Math.sin(2 * Math.PI * 0.1 * tt); // slow drift
    for (const b of beatTimes) {
      const d = tt - b;
      if (d > -0.15 && d < 0.6) v += Math.exp(-((d / 0.07) ** 2)) + 0.35 * Math.exp(-(((d - 0.3) / 0.08) ** 2));
    }
    out.push({ t: tt, v: v + noise * rnd() });
  }
  return { samples: out, beatTimes };
}

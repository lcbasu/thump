// The wax seal: one SVG used by the desktop app (live, while recording) and the
// card page (replaying the sealed beats). Drawn in code so every edge is a
// little uneven, like pressed wax.

function waxEdge(cx, cy, r, lobes, wobble, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pts = [];
  const n = lobes * 4;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const lobe = Math.sin(a * lobes) * wobble * 0.6;
    const rr = r + lobe + (rnd() - 0.5) * wobble;
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
  }
  // Smooth closed curve through the points (Catmull-Rom -> cubic Bezier).
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d + 'Z';
}

const HEART = 'M100 134c-3-3-34-25-34-48 0-12 9-21 20-21 7 0 11 4 14 9 3-5 7-9 14-9 11 0 20 9 20 21 0 23-31 45-34 48z';

/** @param {{id?: string, seed?: number}} [o] */
export function sealSvg({ id = 'seal', seed = 11 } = {}) {
  const outer = waxEdge(100, 100, 88, 9, 7, seed);
  const inner = waxEdge(100, 100, 66, 14, 1.6, seed + 3);
  return `
<svg class="seal" viewBox="0 0 200 200" role="img" aria-label="Wax seal with a heart" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="${id}-wax" cx="38%" cy="32%" r="75%">
      <stop offset="0" stop-color="#d9493c"/>
      <stop offset=".55" stop-color="#a5241c"/>
      <stop offset="1" stop-color="#6e1410"/>
    </radialGradient>
    <radialGradient id="${id}-press" cx="60%" cy="65%" r="70%">
      <stop offset="0" stop-color="#b52c22"/>
      <stop offset="1" stop-color="#7c1812"/>
    </radialGradient>
    <filter id="${id}-soft" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="1.2"/>
    </filter>
  </defs>
  <path class="seal-shadow" d="${outer}" fill="#3b0d0a" opacity=".28" transform="translate(3 6)" filter="url(#${id}-soft)"/>
  <path d="${outer}" fill="url(#${id}-wax)"/>
  <path d="${inner}" fill="url(#${id}-press)" stroke="#e0685a" stroke-opacity=".35" stroke-width="1.5"/>
  <path d="${inner}" fill="none" stroke="#4a0e0a" stroke-opacity=".35" stroke-width="1.5" transform="translate(1.2 1.6)"/>
  <path class="seal-heart" d="${HEART}" fill="#c63a2f" stroke="#f08a7b" stroke-opacity=".5" stroke-width="1.6"/>
  <path d="${HEART}" fill="none" stroke="#3d0b08" stroke-opacity=".45" stroke-width="1.6" transform="translate(1.4 2)"/>
  <ellipse cx="72" cy="58" rx="20" ry="9" fill="#fff" opacity=".13" transform="rotate(-28 72 58)"/>
</svg>`;
}

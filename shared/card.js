// A Thump card: everything the recipient needs, packed into the URL fragment.
//
// The fragment (after "#") is never sent to any server by browsers, so the card
// travels only inside the link itself. There is no database and no upload.

export const CARD_VERSION = 1;
export const LIMITS = Object.freeze({ name: 40, note: 280, beats: 90, breath: 160 });
export const BREATH_HZ = 4;

/**
 * @typedef {Object} Card
 * @property {number} v           format version
 * @property {string} to          recipient name ("" allowed)
 * @property {string} from        sender name ("" allowed)
 * @property {string} note        short message ("" allowed)
 * @property {number} at          when it was recorded, ms since epoch
 * @property {number[]} beats     measured inter-beat intervals in ms, in order
 * @property {number|null} rate   SDK pulse rate (12 s average), only if the sender chose to show it
 * @property {number} tempo       median beat tempo in BPM, used when beats is empty
 * @property {number[]} breath    breathing waveform, -100..100 at BREATH_HZ ("" if not measured)
 * @property {'camera'|'recorded'} input  live camera, or a recorded video fed to the SDK
 */

const clampStr = (s, n) =>
  typeof s === 'string' ? [...s.replace(/[\u0000-\u001f\u007f]/g, ' ')].slice(0, n).join('').trim() : '';

/** Validate and normalise anything that claims to be a card. Throws on junk. */
export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('not a card');
  if (raw.v !== CARD_VERSION) throw new Error(`unsupported card version ${raw.v}`);
  const beats = Array.isArray(raw.beats)
    ? raw.beats.slice(0, LIMITS.beats).map(Number).filter((ms) => ms >= 300 && ms <= 2000).map(Math.round)
    : [];
  const breath = Array.isArray(raw.breath)
    ? raw.breath.slice(0, LIMITS.breath).map(Number).filter(Number.isFinite).map((x) => Math.max(-100, Math.min(100, Math.round(x))))
    : [];
  const tempo = Number(raw.tempo);
  const rate = raw.rate == null ? null : Number(raw.rate);
  const card = {
    v: CARD_VERSION,
    to: clampStr(raw.to, LIMITS.name),
    from: clampStr(raw.from, LIMITS.name),
    note: clampStr(raw.note, LIMITS.note),
    at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : 0,
    beats,
    rate: Number.isFinite(rate) && rate >= 30 && rate <= 200 ? Math.round(rate) : null,
    tempo: Number.isFinite(tempo) && tempo >= 30 && tempo <= 200 ? Math.round(tempo * 10) / 10 : 0,
    breath,
    input: raw.input === 'recorded' ? 'recorded' : 'camera',
  };
  if (!card.beats.length && !card.tempo) throw new Error('card has no heartbeat');
  return card;
}

// Short keys keep links small enough for QR codes and chat apps.
const KEYS = { v: 'v', to: 't', from: 'f', note: 'n', at: 'a', beats: 'b', rate: 'r', tempo: 'p', breath: 'h', input: 'i' };
const UNKEYS = Object.fromEntries(Object.entries(KEYS).map(([k, s]) => [s, k]));

function toBase64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

/** Card -> URL-safe string (deflate-raw + base64url). */
export async function encodeCard(card) {
  const c = normalizeCard(card);
  const short = {};
  for (const [k, s] of Object.entries(KEYS)) {
    const val = c[k];
    if (val === null || val === '' || (Array.isArray(val) && !val.length)) continue;
    short[s] = val;
  }
  short.v = c.v;
  const json = new TextEncoder().encode(JSON.stringify(short));
  return toBase64Url(await pipe(json, new CompressionStream('deflate-raw')));
}

/** URL-safe string -> Card. Throws if the string is not a valid card. */
export async function decodeCard(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]{8,4000}$/.test(str)) throw new Error('not a card link');
  const bytes = await pipe(fromBase64Url(str), new DecompressionStream('deflate-raw'));
  if (bytes.length > 16000) throw new Error('card too large');
  const short = JSON.parse(new TextDecoder().decode(bytes));
  const raw = {};
  for (const [s, val] of Object.entries(short)) if (UNKEYS[s]) raw[UNKEYS[s]] = val;
  return normalizeCard(raw);
}

/** Read the card string from a location hash like "#c=...". */
export function cardFromHash(hash) {
  const m = /^#?c=([A-Za-z0-9_-]+)$/.exec(hash || '');
  return m ? m[1] : null;
}

/**
 * Normalise a breathing trace to -100..100 and resample to BREATH_HZ.
 * @param {{t:number, v:number}[]} samples t in seconds, already sorted
 */
export function packBreath(samples) {
  if (samples.length < 4) return [];
  const t0 = samples[0].t;
  const t1 = samples[samples.length - 1].t;
  const n = Math.min(LIMITS.breath, Math.floor((t1 - t0) * BREATH_HZ) + 1);
  const mean = samples.reduce((a, s) => a + s.v, 0) / samples.length;
  const out = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / BREATH_HZ;
    while (j < samples.length - 2 && samples[j + 1].t < t) j++;
    const a = samples[j];
    const b = samples[j + 1];
    const f = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0;
    out.push(a.v + f * (b.v - a.v) - mean);
  }
  const sorted = out.map(Math.abs).sort((a, b) => a - b);
  const scale = sorted[Math.floor(sorted.length * 0.98)] || 1;
  return out.map((x) => Math.max(-100, Math.min(100, Math.round((x / scale) * 100))));
}

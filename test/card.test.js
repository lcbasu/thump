import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeCard, decodeCard, normalizeCard, cardFromHash, packBreath, LIMITS } from '../shared/card.js';

const base = { v: 1, to: 'Riya', from: 'Lokesh', note: 'Merry Christmas', at: 1766563200000,
  beats: [820, 845, 810, 870, 900, 860, 830, 815], rate: null, tempo: 71.4, breath: [0, 40, 80, 40, 0, -40, -80], input: 'camera' };

test('round-trips a card through a link', async () => {
  const s = await encodeCard(base);
  assert.match(s, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(await decodeCard(s), normalizeCard(base));
});

test('a full 20 s card fits comfortably in a QR code', async () => {
  const beats = Array.from({ length: 28 }, (_, i) => 780 + ((i * 37) % 120));
  const breath = Array.from({ length: 80 }, (_, i) => Math.round(90 * Math.sin(i / 3)));
  const s = await encodeCard({ ...base, beats, breath, note: 'x'.repeat(LIMITS.note) });
  assert.ok(s.length < 1200, `length ${s.length}`);
});

test('pulse rate is left out unless the sender chose to show it', async () => {
  const s = await encodeCard(base);
  const json = await decodeCard(s);
  assert.equal(json.rate, null);
});

test('rejects junk and hostile input', async () => {
  await assert.rejects(decodeCard('not a card!'));
  await assert.rejects(decodeCard('AAAAAAAAAAAA'));
  assert.throws(() => normalizeCard({ v: 1, beats: [], tempo: 0 }));
  assert.throws(() => normalizeCard({ v: 2, tempo: 70 }));
  const c = normalizeCard({ v: 1, tempo: 70, note: '<img src=x onerror=alert(1)>\u0000' + 'y'.repeat(900), beats: [50, 900, 99999] });
  assert.equal(c.note.length, LIMITS.note);
  assert.deepEqual(c.beats, [900]);
});

test('reads the card from the hash only', () => {
  assert.equal(cardFromHash('#c=abc_DEF-123'), 'abc_DEF-123');
  assert.equal(cardFromHash('#x=abc'), null);
  assert.equal(cardFromHash(''), null);
});

test('breath is normalised and resampled to 4 Hz', () => {
  const s = Array.from({ length: 361 }, (_, i) => ({ t: i / 30, v: 5 + Math.sin((2 * Math.PI * i) / 30 / 4) }));
  const b = packBreath(s);
  assert.equal(b.length, Math.floor((360 / 30) * 4) + 1);
  assert.ok(Math.max(...b) >= 85 && Math.min(...b) <= -85 && b.every((x) => Math.abs(x) <= 100));
});

import { decodeCard, cardFromHash, BREATH_HZ } from './shared/card.js';
import { sealSvg } from './shared/seal.js';
import { HeartPlayer, breathLoop } from './shared/player.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function show(id) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
}

function mountSeals() {
  let seed = 11;
  for (const el of document.querySelectorAll('[data-seal]')) {
    el.innerHTML = sealSvg({ id: `s-${el.dataset.seal}`, seed: seed++ });
  }
}

function formatDate(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

function describe(card) {
  const who = card.from || 'They';
  const when = formatDate(card.at);
  const parts = [];
  if (card.beats.length) {
    parts.push(`${card.beats.length} heartbeats${when ? `, recorded ${when}` : ''}, replayed in the order they happened.`);
  } else {
    parts.push(`Beating at ${card.from ? `${card.from}'s` : 'their'} measured pace${when ? ` on ${when}` : ''}.`);
  }
  if (card.rate) parts.push(`${who} chose to share the number: ${card.rate} beats a minute.`);
  return parts.join(' ');
}

function honesty(card) {
  const source = card.input === 'recorded'
    ? 'Read from a recorded video, not a live camera,'
    : 'Read from a laptop camera';
  const how = card.beats.length
    ? 'each beat is timed from the pulse waveform the SDK measured.'
    : 'beat-by-beat timing was too faint to keep, so it beats evenly at the measured rate.';
  return `${source} with the Presage SmartSpectra SDK; ${how}`;
}

function pulse(el) {
  const frames = reduceMotion
    ? [{ filter: 'brightness(1)' }, { filter: 'brightness(1.35)' }, { filter: 'brightness(1)' }]
    : [
        { transform: 'scale(1)', filter: 'brightness(1)' },
        { transform: 'scale(1.075)', filter: 'brightness(1.25)', offset: 0.18 },
        { transform: 'scale(0.995)', filter: 'brightness(1.05)', offset: 0.45 },
        { transform: 'scale(1.03)', filter: 'brightness(1.12)', offset: 0.6 },
        { transform: 'scale(1)', filter: 'brightness(1)' },
      ];
  el.animate(frames, { duration: 520, easing: 'ease-out' });
}

async function main() {
  mountSeals();
  const raw = cardFromHash(location.hash);
  if (!raw) return show('landing');

  let card;
  try {
    card = await decodeCard(raw);
  } catch {
    return show('broken');
  }

  document.title = card.from ? `${card.from} sent you their heartbeat` : 'Someone sent you their heartbeat';
  $('env-to').textContent = card.to ? `For ${card.to}` : 'For you';
  $('note').textContent = card.note;
  $('note').hidden = !card.note;
  $('from').textContent = card.from ? `— ${card.from}` : '';
  $('meta').textContent = describe(card);
  $('honesty').textContent = honesty(card);
  show('envelope');

  const sealEl = document.querySelector('.card-seal');
  const breathEl = document.querySelector('.breath');
  const player = new HeartPlayer({
    beats: card.beats,
    tempo: card.tempo,
    onBeat: () => pulse(sealEl),
  });
  let stopBreath = () => {};

  $('open').addEventListener('click', () => {
    document.body.classList.add('opening');
    setTimeout(() => {
      show('card');
      document.body.classList.remove('opening');
      player.start();
      stopBreath = breathLoop(card.breath, BREATH_HZ, (x) => {
        breathEl.style.setProperty('--breath', ((x + 1) / 2).toFixed(3));
      });
    }, reduceMotion ? 0 : 650);
  }, { once: true });

  $('sound').addEventListener('click', (e) => {
    const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
    e.currentTarget.setAttribute('aria-pressed', String(on));
    e.currentTarget.textContent = on ? 'Sound on' : 'Sound off';
    player.setSound(on);
  });

  $('pause').addEventListener('click', (e) => {
    const paused = e.currentTarget.getAttribute('aria-pressed') !== 'true';
    e.currentTarget.setAttribute('aria-pressed', String(paused));
    e.currentTarget.textContent = paused ? 'Play' : 'Pause';
    if (paused) { player.stop(); stopBreath(); }
    else {
      player.start();
      stopBreath = breathLoop(card.breath, BREATH_HZ, (x) => breathEl.style.setProperty('--breath', ((x + 1) / 2).toFixed(3)));
    }
  });
}

addEventListener('hashchange', () => location.reload());
main();

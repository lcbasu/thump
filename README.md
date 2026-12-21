# Thump

**Send someone your heartbeat.** Sit with your laptop camera for about a minute. Thump finds your pulse with the [Presage SmartSpectra SDK](https://github.com/Presage-Security/SmartSpectra), keeps twenty seconds of real heartbeats, and seals them into a link with a note. Whoever opens the link hears and feels your heart beat, at the pace it actually beat.

Card page: **https://thump-card.pages.dev** · Built for the [DEV Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09).

![The Thump desktop app: what it does, and what happens to your data before the camera comes on](docs/screens/app-hello.jpg)

<p align="center"><img src="docs/media/thump-card.gif" width="300" alt="A real Thump card on a phone: the envelope opens and the wax seal beats with the recorded heartbeat"></p>

| Live signals | Add a note | Sealed |
| --- | --- | --- |
| ![The seal flashes on each beat; pulse waveform, pulse rate, confidence and the 20-second ring](docs/media/app-live-signals.jpg) | ![Adding a note before sealing](docs/media/app-note.jpg) | ![Sealed: the whole card is inside one link, with a QR code](docs/media/app-sealed.jpg) |

## How it works

| Step | What happens | Where |
| --- | --- | --- |
| 1. Sit | SmartSpectra reads pulse rate, the relative arterial pressure waveform and breathing from the camera. The wax seal stays grey until the SDK is confident there is a pulse (confidence 80 or more and `stable`), then flashes on every beat it sees. | Your computer |
| 2. Keep | Only good stretches count toward the 20 seconds. If you move or the light drops, the ring pauses and tells you why (using the SDK's validation codes); nothing is thrown away. | Your computer |
| 3. Time each beat | Peaks of the pulse waveform become inter-beat intervals. Intervals never span a gap, must fall in a heartbeat range, and must agree with the SDK's own pulse rate within 12%. If they don't, the card beats evenly at the measured rate and says so. | Your computer |
| 4. Seal | Intervals, a 4 Hz breathing curve and your note are compressed into the link's `#fragment`. Browsers never send the fragment to a server. | The link |
| 5. Open | The card page replays your beats in order on a loop with a soft synthesized lub-dub, a tap on phones that support vibration, and a glow that rises and falls with your recorded breathing. | Their browser |

The camera turns off the moment your twenty seconds are in.

## Run it

Needs Node 20+ and a Mac with Apple Silicon, Linux x64/arm64 (glibc 2.35+) or Windows x64 (the SDK's supported desktop platforms).

```sh
git clone https://github.com/lcbasu/thump && cd thump
npm install
npm start
```

On first run Thump asks for a SmartSpectra API key:

1. Create a free account at [physiology.presagetech.com](https://physiology.presagetech.com/auth/register).
2. Copy the API key from the developer portal.
3. Paste it into Thump. It is encrypted with your OS keychain (Electron `safeStorage`). Or set `SMARTSPECTRA_API_KEY` in your shell instead.

On macOS, allow camera access for Electron when asked.

### Other ways to run

| Command | What it does |
| --- | --- |
| `npm start -- --input=face.mp4` | Feeds a recorded video to the SDK instead of the camera. A banner says so on every screen, and the card says "Read from a recorded video, not a live camera". |
| `SMARTSPECTRA_API_KEY=… npm run try:file -- face.mp4` | Headless check of the whole pipeline on a video: prints live SDK pulse readings, the beat check, and the card link it would make. Exits non-zero if the kept counter passes 20 s or the beat flash stalls while recording. |
| `npm test` | Unit tests for beat timing, the capture rules and the card format (synthetic waveforms, test-only). |
| `npm run web` | Serves the card page locally at http://localhost:5178. |
| `npm run deploy:web` | Deploys the card page to Cloudflare Pages. |
| `THUMP_MIN_CONFIDENCE=70 npm start` | Lowers the confidence needed to start recording, for dim rooms. |

## Privacy and consent

- The camera starts only after you press **Open the camera** on a screen that explains everything below. It stops as soon as the recording is done, or when you press Cancel.
- Video frames go to the SmartSpectra SDK running locally. Thump never records, saves or uploads video.
- The SDK contacts Presage to validate the API key. **SDK telemetry is off** unless you tick the box on the first screen ([what it sends](https://smartspectra.presagetech.com/docs/telemetry-and-privacy)).
- The link is the card. There is no Thump server, database or account. Anyone with the link can read the note and, from the beat timings, work out your pulse during those twenty seconds. Showing the pulse number itself is opt-in. A link can't be revoked after you send it.
- Thump keeps no history. The only thing it stores is your API key (encrypted), which **Forget my key** deletes.
- The card page has no analytics, no third-party scripts and no external fonts; its CSP blocks all network requests (`connect-src 'none'`).
- Not a medical device. Cards are keepsakes; don't use them to make health decisions.

## Layout

```
app/       Electron main, preload, renderer (capture, write, seal)
shared/    beat timing, capture rules, card format, wax seal, beat player (used by app and card page)
web/       the card page (static, no bundler)
scripts/   build, headless video check
test/      node:test unit tests
```

## Licence

Thump is MIT licensed. The SmartSpectra SDK is proprietary to Presage Technologies and is installed from npm under [Presage's Terms of Service](https://physiology.presagetech.com/tos); it is not included in this repository. Fonts: Fraunces and Caveat, SIL Open Font License.

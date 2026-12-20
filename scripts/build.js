// Builds the card page (web-dist/) and the desktop app bundles (app/dist/).
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const r = (...p) => join(root, ...p);

const fonts = [
  ['@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2', 'fraunces-latin-full-normal.woff2'],
  ['@fontsource-variable/fraunces/files/fraunces-latin-full-italic.woff2', 'fraunces-latin-full-italic.woff2'],
  ['@fontsource/caveat/files/caveat-latin-500-normal.woff2', 'caveat-latin-500-normal.woff2'],
];
const copyFonts = (dest) => {
  mkdirSync(dest, { recursive: true });
  for (const [from, to] of fonts) cpSync(r('node_modules', from), join(dest, to));
};

// Card page: static files, no bundler, so what you read in web/ is what ships.
rmSync(r('web-dist'), { recursive: true, force: true });
cpSync(r('web'), r('web-dist'), { recursive: true });
mkdirSync(r('web-dist/shared'), { recursive: true });
for (const f of ['card.js', 'seal.js', 'player.js']) cpSync(r('shared', f), r('web-dist/shared', f));
copyFonts(r('web-dist/fonts'));
writeFileSync(r('web-dist/_headers'), `/*
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
`);

// Desktop app.
rmSync(r('app/dist'), { recursive: true, force: true });
await build({
  entryPoints: [r('app/renderer.js')],
  bundle: true,
  outfile: r('app/dist/renderer.js'),
  platform: 'browser',
  format: 'iife',
  target: 'chrome130',
  logLevel: 'warning',
});
await build({
  entryPoints: [r('app/preload.js')],
  bundle: true,
  outfile: r('app/dist/preload.cjs'),
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'warning',
});
copyFonts(r('app/dist/fonts'));
console.log('built web-dist/ and app/dist/');

// npm run size: what the library costs a page, measured. Each line is one
// minified ESM bundle of that entry point, gzipped at level 9; the IIFE line
// is the file a <script> tag loads (dist/tdcharts.js, built by `npm run build`).
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`;
async function bundle(entry) {
  const out = await build({ entryPoints: [entry], bundle: true, minify: true, format: 'esm', target: 'es2022', write: false });
  const code = out.outputFiles[0].contents;
  return { raw: code.length, gz: gzipSync(code, { level: 9 }).length };
}
if (!existsSync('dist/tdcharts.js')) throw new Error('dist/tdcharts.js is missing: run `npm run build` first');
const iife = readFileSync('dist/tdcharts.js');
const rows = [
  ['lib/core (no DOM: data, scales, scene)', await bundle('lib/core/chart.ts')],
  ['whole library (core + canvas + feed)', await bundle('scripts/size-entry.ts')],
  ['dist/tdcharts.js (IIFE, one <script>)', { raw: iife.length, gz: gzipSync(iife, { level: 9 }).length }],
];
for (const [name, s] of rows) console.log(`${name.padEnd(40)} ${kb(s.gz).padStart(8)} gzipped  (${kb(s.raw)} minified)`);
const imports = new Set();
const walk = async (dir) => {
  const { readdirSync, statSync } = await import('node:fs');
  for (const f of readdirSync(dir)) {
    const p = `${dir}/${f}`;
    if (statSync(p).isDirectory()) await walk(p);
    else for (const m of readFileSync(p, 'utf8').matchAll(/from '([^'.][^']*)'/g)) imports.add(m[1]);
  }
};
await walk('lib');
// Counted from the library's own import statements, not from package.json (whose dependencies are the demo server's).
console.log(`runtime dependencies: ${imports.size}${imports.size ? ` (${[...imports].join(', ')})` : ''}`);

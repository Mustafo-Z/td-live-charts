// Build: tsc emits the library as ES modules with .d.ts files (dist/lib);
// esbuild bundles it into one file for a plain <script> tag (dist/tdcharts.js)
// and bundles the demo page. No framework, no bundler config.
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
execFileSync('node_modules/.bin/tsc', ['-p', 'lib'], { stdio: 'inherit' });
const common = { bundle: true, minify: true, target: 'es2022', logLevel: 'warning' };
await build({ ...common, entryPoints: ['lib/iife.ts'], format: 'iife', globalName: 'TDCharts', outfile: 'dist/tdcharts.js' });
await build({ ...common, entryPoints: ['demo/main.ts'], format: 'esm', outfile: 'dist/demo.js' });
cpSync('demo/index.html', 'dist/index.html');
cpSync('demo/style.css', 'dist/style.css');
if (existsSync('examples')) cpSync('examples', 'dist/examples', { recursive: true });

// The CDN in front of production caches .js and .css for hours whatever the
// origin says, so every page asks for its assets by content hash.
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);
const stamp = (page, assets) => {
  let html = readFileSync(page, 'utf8');
  for (const [ref, file] of assets) html = html.replaceAll(`"${ref}"`, `"${ref}?v=${hash(file)}"`);
  writeFileSync(page, html);
};
stamp('dist/index.html', [['/demo.js', 'dist/demo.js'], ['/style.css', 'dist/style.css']]);
if (existsSync('dist/examples'))
  for (const f of readdirSync('dist/examples').filter((f) => f.endsWith('.html'))) stamp(`dist/examples/${f}`, [['../tdcharts.js', 'dist/tdcharts.js']]);

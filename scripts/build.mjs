// Build: tsc emits the library as ES modules with .d.ts files (dist/lib);
// esbuild bundles it into one file for a plain <script> tag (dist/tdcharts.js)
// and bundles the demo page. No framework, no bundler config.
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync, existsSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
execFileSync('node_modules/.bin/tsc', ['-p', 'lib'], { stdio: 'inherit' });
const common = { bundle: true, minify: true, target: 'es2022', logLevel: 'warning' };
await build({ ...common, entryPoints: ['lib/iife.ts'], format: 'iife', globalName: 'TDCharts', outfile: 'dist/tdcharts.js' });
await build({ ...common, entryPoints: ['demo/main.ts'], format: 'esm', outfile: 'dist/demo.js' });
cpSync('demo/index.html', 'dist/index.html');
cpSync('demo/style.css', 'dist/style.css');
if (existsSync('examples')) cpSync('examples', 'dist/examples', { recursive: true });

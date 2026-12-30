// בונה את pdf-editor/index.html: קובץ אחד עצמאי, בלי טעינה מהאינטרנט.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
const here = p => fileURLToPath(new URL(p, import.meta.url));
const r = await build({ entryPoints: [here('src/app.js')], bundle: true, minify: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', charset: 'utf8', legalComments: 'inline', define: { 'import.meta.url': 'document.baseURI' } });
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const pack = (id, f) => `<script type="text/plain" id="${id}">${gzipSync(readFileSync(here(f)), { level: 9 }).toString('base64')}</script>`;
const assets = [
  pack('wasm', 'node_modules/@embedpdf/pdfium/dist/pdfium.wasm'),
  pack('font-sans', 'fonts/LiberationSans-Regular.ttf'), pack('font-sansBold', 'fonts/LiberationSans-Bold.ttf'),
  pack('font-serif', 'fonts/LiberationSerif-Regular.ttf'), pack('font-serifBold', 'fonts/LiberationSerif-Bold.ttf'),
].join('\n');
const html = readFileSync(here('src/page.html'), 'utf8').replace('<!--ASSETS-->', () => assets).replace('/*APP*/', () => js);
mkdirSync(here('../../pdf-editor'), { recursive: true });
writeFileSync(here('../../pdf-editor/index.html'), html);
console.log(`pdf-editor/index.html ${(html.length / 1e6).toFixed(1)}MB`);

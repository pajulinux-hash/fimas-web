#!/usr/bin/env node
/* Sestavení adrparts.cz: src/index.src.html (JSX v <script type="text/babel">) → public/index.html + public/app.<hash>.js
   - JSX se předkompiluje esbuildem (prohlížeč už nestahuje Babel ~3 MB a nic nepřekládá),
   - aplikace i knihovny se načítají s "defer" (HTML se vykreslí hned, "Načítám…" do startu aplikace),
   - app.<hash>.js má v názvu otisk obsahu → lze ho cachovat dlouho.
   Použití: node tools/build_index.js [src] [publicDir]   (esbuild: npm i esbuild) */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const esbuild = require(process.env.ESBUILD_PATH || 'esbuild');
const ROOT = path.join(__dirname, '..');
const SRC = process.argv[2] || path.join(ROOT, 'src', 'index.src.html');
const PUB = process.argv[3] || path.join(ROOT, 'public');
let html = fs.readFileSync(SRC, 'utf8');

const OPEN = '<script type="text/babel">';
const a = html.indexOf(OPEN); if (a < 0) throw new Error('Chybí <script type="text/babel">');
const b = html.indexOf('</script>', a);
const jsx = html.slice(a + OPEN.length, b);
const out = esbuild.transformSync(jsx, {
  loader: 'jsx', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
  minify: true, target: 'es2019', legalComments: 'none', charset: 'utf8',
}).code;
const hash = crypto.createHash('sha256').update(out).digest('hex').slice(0, 10);
const appName = `app.${hash}.js`;
for (const f of fs.readdirSync(PUB)) if (/^app\.[0-9a-f]{10}\.js$/.test(f) && f !== appName) fs.unlinkSync(path.join(PUB, f));
fs.writeFileSync(path.join(PUB, appName), out);

html = html.slice(0, a) + `<script defer src="/${appName}"></script>` + html.slice(b + '</script>'.length);
html = html.replace(/\s*<script src="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/babel-standalone\/[^"]+"><\/script>/, '');
// knihovny v <head> → defer (pořadí se zachová: React, ReactDOM, Firebase, pak aplikace)
html = html.replace(/<script src="(https:\/\/(?:cdnjs\.cloudflare\.com\/ajax\/libs\/react|www\.gstatic\.com\/firebasejs)[^"]+)"><\/script>/g, '<script defer src="$1"></script>');
if (/type="text\/babel"/.test(html)) throw new Error('V HTML zůstal text/babel');
fs.writeFileSync(path.join(PUB, 'index.html'), html);
console.log(`index.html ${(Buffer.byteLength(html) / 1024).toFixed(0)} kB, ${appName} ${(out.length / 1024).toFixed(0)} kB (JSX ${(jsx.length / 1024).toFixed(0)} kB)`);

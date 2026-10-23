// Turns store/privacy-policy.md into store/privacy-policy.html: one self-contained page (no scripts, no
// external files) that can be uploaded to any web host or GitHub Pages, as both stores ask for a policy address.
//   node scripts/make-policy-html.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const md = readFileSync(join(root, 'store', 'privacy-policy.md'), 'utf8').replace(/\r\n/g, '\n');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

const out = [];
let list = false;
let title = 'Privacy policy';
for (const line of md.split('\n')) {
  if (/^- /.test(line)) {
    if (!list) { out.push('<ul>'); list = true; }
    out.push(`<li>${inline(line.slice(2))}</li>`);
    continue;
  }
  if (list) { out.push('</ul>'); list = false; }
  const h1 = line.match(/^# (.+)/);
  const h2 = line.match(/^## (.+)/);
  if (h1) { title = h1[1]; out.push(`<h1>${inline(h1[1])}</h1>`); }
  else if (h2) out.push(`<h2>${inline(h2[1])}</h2>`);
  else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
}
if (list) out.push('</ul>');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { font: 16px/1.6 system-ui, sans-serif; max-width: 42rem; margin: 2rem auto; padding: 0 1rem; color: #0f172a; background: #fff; }
  h1 { font-size: 1.8rem; } h2 { font-size: 1.2rem; margin-top: 2rem; }
  code { background: #f1f5f9; padding: 0 .25em; border-radius: 4px; }
  @media (prefers-color-scheme: dark) { body { background: #0f172a; color: #e2e8f0; } code { background: #1e293b; } }
</style>
</head>
<body>
${out.join('\n')}
</body>
</html>
`;
writeFileSync(join(root, 'store', 'privacy-policy.html'), html);
console.log('wrote store/privacy-policy.html');

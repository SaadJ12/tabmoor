// Builds dist/ and zips it into release/<name>-<version>.zip, ready to upload to the Chrome Web
// Store and Microsoft Edge Add-ons. Also runs a few store-policy sanity checks first.
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { zipSync } from 'fflate';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const release = join(root, 'release');

execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = walk(dist);
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
const problems = [];

// Manifest V3 forbids remotely hosted code: no script or import may point at an external address.
for (const file of files.filter((f) => /\.(js|html|css)$/.test(f))) {
  const text = readFileSync(file, 'utf8');
  const rel = relative(dist, file);
  if (/<script[^>]+src=["']https?:/i.test(text)) problems.push(`${rel}: loads a remote script`);
  if (/\bimport\s*\(?\s*["']https?:/.test(text) || /from\s+["']https?:/.test(text)) problems.push(`${rel}: imports remote code`);
  if (/\beval\s*\(|new Function\s*\(/.test(text)) problems.push(`${rel}: uses eval or new Function`);
  if (/<script(?![^>]*\bsrc=)[^>]*>[^<]/i.test(text)) problems.push(`${rel}: has an inline script`);
}
if (manifest.host_permissions?.length) problems.push('host_permissions is not empty');
if (manifest.permissions.includes('<all_urls>')) problems.push('requests <all_urls>');
if (manifest.manifest_version !== 3) problems.push('manifest_version is not 3');
if (problems.length) {
  console.error('Packaging stopped:\n  ' + problems.join('\n  '));
  process.exit(1);
}

const entries = {};
for (const file of files) entries[relative(dist, file).split(sep).join('/')] = new Uint8Array(readFileSync(file));
const zip = zipSync(entries, { level: 9 });

mkdirSync(release, { recursive: true });
const slug = manifest.short_name?.startsWith('__') ? 'tabanchor' : (manifest.short_name ?? 'extension').toLowerCase().replace(/[^a-z0-9]+/g, '-');
const out = join(release, `${slug}-${manifest.version}.zip`);
writeFileSync(out, zip);
console.log(`Wrote ${relative(root, out)} (${(zip.length / 1024).toFixed(1)} KB, ${files.length} files)`);
console.log(`Permissions: ${manifest.permissions.join(', ')}`);

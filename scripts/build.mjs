// Copies src/ into dist/ and stamps the version from package.json into the manifest.
// There is no bundler: Manifest V3 loads ES modules directly, and nothing is fetched remotely.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const dist = join(root, 'dist');

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
manifest.version = pkg.version;

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(src, dist, { recursive: true, filter: (p) => !p.endsWith('manifest.json') });
writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Store links: node scripts/build.mjs --coffee-url https://buymeacoffee.com/you (hidden when not given).
const args = process.argv.slice(2);
const coffee = args.includes('--coffee-url') ? args[args.indexOf('--coffee-url') + 1] : process.env.TABMOOR_COFFEE_URL || '';
if (coffee && !coffee.startsWith('https://')) throw new Error('--coffee-url must start with https://');
writeFileSync(join(dist, 'lib', 'links.js'), `// Written by scripts/build.mjs.\nexport const LINKS = ${JSON.stringify({ coffee: coffee || null })};\n`);

// Fail the build if a file the manifest points at is missing.
const required = [
  ...Object.values(manifest.icons ?? {}),
  manifest.action?.default_popup,
  manifest.background?.service_worker,
  manifest.options_page?.split('#')[0],
].filter(Boolean);
const missing = required.filter((f) => !existsSync(join(dist, f)));
if (missing.length) {
  console.error('Build failed. Missing files referenced by the manifest:\n  ' + missing.join('\n  '));
  process.exit(1);
}
console.log(`Built dist/ (version ${manifest.version})`);

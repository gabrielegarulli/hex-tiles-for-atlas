// Checks the repository the way Obsidian's community directory checks a
// submission.
//
//   node scripts/preflight.mjs                     # after npm run build
//   node scripts/preflight.mjs --release 1.2.3     # and the release's version
//
// The manifest's shape and its 250-character, no-"Obsidian" description,
// package.json, versions.json and CHANGELOG.md in step with it, the root files
// a submission needs, no image files, and a bundle with no eval, child_process,
// source map or local path.
// --release adds that the tag is exactly the manifest's version: x.y.z, no
// "v", which is how Obsidian and BRAT look a release up.
import fs from 'node:fs';
import path from 'node:path';

const ID = 'hex-tiles-for-atlas';
const MANIFEST_KEYS = ['id', 'name', 'version', 'minAppVersion', 'description', 'author', 'authorUrl', 'fundingUrl', 'isDesktopOnly', 'helpUrl'];
const SEMVER = /^\d+\.\d+\.\d+$/;

const args = process.argv.slice(2);
const at = args.indexOf('--release');
const release = at >= 0 ? (args[at + 1] ?? '') : undefined;
const dir = path.resolve('.');

const errors = [];
const warnings = [];
const exists = (f) => fs.existsSync(path.join(dir, f));
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const json = (f) => {
  try {
    return JSON.parse(read(f));
  } catch (e) {
    errors.push(`${f} is not valid JSON: ${e.message}`);
    return {};
  }
};

for (const f of ['README.md', 'LICENSE', 'manifest.json', 'versions.json', 'package.json', 'package-lock.json', 'styles.css', 'CHANGELOG.md']) {
  if (!exists(f)) errors.push(`${f} is missing`);
}

const manifest = exists('manifest.json') ? json('manifest.json') : {};
const pkg = exists('package.json') ? json('package.json') : {};

for (const key of ['id', 'name', 'version', 'minAppVersion', 'description', 'author', 'isDesktopOnly']) {
  if (manifest[key] === undefined || manifest[key] === '') errors.push(`manifest.${key} is missing or empty`);
}
for (const key of Object.keys(manifest)) if (!MANIFEST_KEYS.includes(key)) errors.push(`manifest.${key} is not a manifest field`);
if (manifest.id !== ID) errors.push(`manifest.id is ${manifest.id}, not ${ID}`);
if (/obsidian/i.test(manifest.id ?? '') || /plugin$/i.test(manifest.id ?? '')) errors.push('manifest.id must not contain "obsidian" or end with "plugin"');
if (/obsidian/i.test(manifest.name ?? '')) errors.push('manifest.name must not contain "Obsidian"');
if (!SEMVER.test(manifest.version ?? '')) errors.push('manifest.version must be x.y.z');
if (!SEMVER.test(manifest.minAppVersion ?? '')) errors.push('manifest.minAppVersion must be x.y.z');

const description = manifest.description ?? '';
if (description.length > 250) errors.push(`manifest.description is ${description.length} characters, over 250`);
if (manifest.name && description.toLowerCase().startsWith(manifest.name.toLowerCase())) errors.push("manifest.description starts with the plugin's name");
if (/obsidian/i.test(description)) errors.push('manifest.description says "Obsidian"');
if (!description.endsWith('.')) errors.push('manifest.description does not end with a period');
if (/\p{Extended_Pictographic}/u.test(description)) errors.push('manifest.description must not contain emoji');

if (pkg.version !== manifest.version) errors.push(`package.json version ${pkg.version} != manifest version ${manifest.version}`);
if (exists('versions.json')) {
  const versions = json('versions.json');
  if (versions[manifest.version] !== manifest.minAppVersion) errors.push('versions.json does not map the current version to minAppVersion');
}

// Atlas VTT's updates window shows a release's notes from its section here.
if (exists('CHANGELOG.md')) {
  const headings = read('CHANGELOG.md').split(/\r?\n/).filter((line) => line.startsWith('## '));
  for (const h of headings) if (!/^## \d+\.\d+\.\d+( - \d{4}-\d{2}-\d{2})?$/.test(h)) errors.push(`CHANGELOG.md heading "${h}" must be "## x.y.z" or "## x.y.z - YYYY-MM-DD"`);
  if (!headings.some((h) => h.split(' ')[1] === manifest.version)) errors.push(`CHANGELOG.md has no section for ${manifest.version}`);
}

// The directory wants the author's profile, not the plugin's own repository.
const repoUrl = String(pkg.repository?.url ?? pkg.repository ?? '').replace(/^git\+/, '').replace(/\.git$/, '');
const norm = (u) => String(u ?? '').toLowerCase().replace(/\/+$/, '');
if (manifest.authorUrl && repoUrl && norm(manifest.authorUrl) === norm(repoUrl)) {
  errors.push("manifest.authorUrl is the plugin's own repository; use the author's profile");
}

// GitHub recognises a licence only when LICENSE is the licence's text alone.
if (exists('LICENSE')) {
  const license = read('LICENSE').replace(/\r\n/g, '\n').trim();
  if (/^MIT License\b/.test(license) && !license.endsWith('SOFTWARE.')) errors.push('LICENSE has text after the MIT licence');
}

// The plugin ships no art: tiles and fog are the player's own images, read
// from their vault. An image committed here would be redistributed with every
// release.
const IMAGE_RE = /\.(png|jpe?g|webp|avif|gif|bmp|tiff?|psd)$/i;
const walk = (rel) => {
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git'].includes(entry.name)) continue;
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(child);
    else if (IMAGE_RE.test(entry.name)) errors.push(`${child} is an image; the repository carries no art`);
  }
};
walk('');

// The directory's CSS lint flags every !important: outrank Obsidian's
// selectors with specificity instead (styles.css explains how).
if (exists('styles.css')) {
  const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const count = (css.match(/!\s*important/gi) ?? []).length;
  if (count) errors.push(`styles.css has ${count} !important; raise the selector's specificity instead`);
}

if (release !== undefined) {
  if (!SEMVER.test(release)) errors.push(`release ${release} must be exactly x.y.z, with no "v"`);
  else if (release !== manifest.version) errors.push(`release ${release} != manifest version ${manifest.version}`);
}

if (!exists('dist/main.js')) {
  errors.push('dist/main.js is missing; run npm run build first');
} else {
  const bundle = read('dist/main.js');
  const blocking = {
    'shell execution (child_process)': /child_process/,
    'eval()': /[^.\w]eval\(/,
    'runtime script-element creation': /\.createElement\(\s*["']script["']/,
    'a source map': /sourceMappingURL=/,
    'an absolute local path': /\/Users\/|\/home\/runner\/|[A-Z]:\\\\Users\\\\|[A-Z]:[\\/]+DnD/,
  };
  for (const [label, re] of Object.entries(blocking)) if (re.test(bundle)) errors.push(`dist/main.js contains ${label}`);
  const scorecard = { 'new Function(': /new Function\(/, innerHTML: /\.innerHTML\s*=/, localStorage: /localStorage\./ };
  for (const [label, re] of Object.entries(scorecard)) if (re.test(bundle)) warnings.push(`dist/main.js contains ${label}`);
  if (Buffer.byteLength(bundle) > 5 * 1024 * 1024) errors.push('dist/main.js is larger than 5 MB');
  const hosts = [...new Set(bundle.match(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [])].filter((h) => !/w3\.org|github\.com|mozilla\.org/.test(h));
  const readme = exists('README.md') ? read('README.md') : '';
  const undisclosed = hosts.filter((h) => !readme.includes(h.replace(/^https?:\/\//, '')));
  if (undisclosed.length) warnings.push(`dist/main.js names hosts the README must disclose: ${undisclosed.join(', ')}`);
  for (const f of ['styles.css', 'manifest.json']) if (!exists(`dist/${f}`)) errors.push(`dist/${f} is missing`);
  if (exists('dist/manifest.json') && read('dist/manifest.json') !== read('manifest.json')) errors.push('dist/manifest.json differs from manifest.json');
}

for (const w of warnings) console.warn(`warning  ${w}`);
for (const e of errors) console.error(`error    ${e}`);
console.log(`[preflight] ${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);

// Check the files actually shipped by the website, without regenerating a ZIP or report.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readerArtifactNames, READER_PACKAGE_FILES } from '../lib/reader-artifact-names.js';

const path = file => fileURLToPath(new URL('../' + file, import.meta.url));
const read = file => readFileSync(path(file), 'utf8');
const manifest = JSON.parse(read('reader/manifest.json'));
const { archiveName } = readerArtifactNames(manifest);
const download = '/downloads/' + archiveName;
const { version, version_name: display } = manifest;

function checkVersions(worker, content, popup, readme) {
  assert.equal(worker.match(/^\s*const VERSION\s*=\s*['"]([^'"]+)['"]/m)?.[1], version, 'background.js version');
  assert.equal(content.match(/^\s*const READER_VERSION\s*=\s*['"]([^'"]+)['"]/m)?.[1], version, 'tai888-content.js version');
  assert.equal(popup.match(/<h1>Tai888 Reader<\/h1>\s*<span>([^<]+)<\/span>/)?.[1], 'v' + display, 'popup version');
  assert.equal(readme.split(/\r?\n/)[0], '# Tai888 Reader v' + display, 'README heading');
  assert.ok(readme.includes('確認擴充功能顯示 ' + display), 'README installation version');
}

const extension = ['background.js', 'tai888-content.js', 'popup.html', 'README.md'].map(file => read('reader/' + file));
checkVersions(...extension);
for (const file of [manifest.background.service_worker, manifest.action.default_popup,
  ...manifest.content_scripts.flatMap(script => script.js)]) {
  assert.ok(READER_PACKAGE_FILES.includes(file), 'manifest references unpackaged file ' + file);
}

// Resolve simple JSX constants so the actual href and its label are checked together.
// In particular, NBA has a second download link shown only on a read failure.
function checkLinks(file, source, count, href, expectedVersion, nhl = false) {
  const constants = new Map(Array.from(source.matchAll(/^\s*const (\w+)\s*=\s*['"]([^'"\n]+)['"]\s*;/gm),
    ([, key, value]) => [key, value]));
  if (constants.has('READER_VERSION')) {
    assert.equal(constants.get('READER_VERSION'), expectedVersion, file + ' upgrade version');
  }
  const links = Array.from(source.matchAll(/<a\b[^>]*?\shref=(?:["']([^"']+)["']|\{(\w+)\})[^>]*>([^<]*)<\/a>/g),
    ([, literal, variable, label]) => ({
      href: literal ?? constants.get(variable),
      label: label.replace(/\{(\w+)\}/g, (raw, key) => constants.get(key) ?? raw).trim(),
    })).filter(link => link.href?.includes('Tai888-Reader-') || link.label.includes('Reader'));
  assert.equal(links.length, count, file + ' Reader link count');
  for (const link of links) {
    assert.equal(link.href, href, file + ' download href');
    if (nhl && link.label === '下載 NHL Reader') continue;
    assert.equal(link.label.match(/下載 (?:NHL )?Reader v?(\S+)/)?.[1], expectedVersion, file + ' download label');
  }
  for (const [, value] of source.matchAll(/Reader v(\d+\.\d+\.\d+)/g)) {
    assert.equal(value, expectedVersion, file + ' Reader update notice');
  }
}

const pages = ['app/page.js', 'app/soccer/reader-panel.js', 'app/nba/reader-panel.js', 'app/nba/main-workspace.js'];
for (const file of pages) {
  const source = read(file);
  const check = input => checkLinks(file, input, file === 'app/nba/main-workspace.js' ? 2 : 1, download, version);
  check(source);
  assert.throws(() => check(source.replace(download, '/downloads/obsolete.zip')), /download href/);
  assert.throws(() => check(source.replace('下載 Reader ', '下載 Reader v0.0.0 ')), /download label/);
  if (file === 'app/nba/main-workspace.js') {
    const second = source.lastIndexOf(download);
    assert.throws(() => check(source.slice(0, second) + source.slice(second).replace(download, 'old.zip')), /download href/);
    assert.throws(() => check(source.replace('「下載 Reader v' + version, '「下載 Reader v0.0.0')), /update notice/);
  }
}

function checkChecksum(name, bytes, sidecar) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual(sidecar.trim().split(/\s+/), [digest, name], 'public ZIP or checksum mismatch ' + name);
}

function publicArchive(name) {
  const file = path('public/downloads/' + name);
  const bytes = readFileSync(file);
  const sidecar = readFileSync(file + '.sha256', 'utf8');
  checkChecksum(name, bytes, sidecar);
  const unzip = (...args) => execFileSync('unzip', args, { maxBuffer: 4 * 1024 * 1024 });
  unzip('-tq', file);
  return { bytes, sidecar, entries: unzip('-Z1', file).toString().trim().split('\n'),
    extract: entry => unzip('-p', file, 'Tai888-Reader/' + entry) };
}

const archive = publicArchive(archiveName);
const checkEntries = entries => assert.deepEqual(entries,
  READER_PACKAGE_FILES.map(file => 'Tai888-Reader/' + file), 'public ZIP entry list');
const checkFile = (file, data) => assert.ok(data.equals(readFileSync(path('reader/' + file))), 'public ZIP/source mismatch ' + file);
checkEntries(archive.entries);
for (const file of READER_PACKAGE_FILES) checkFile(file, archive.extract(file));

// NHL has its own release line. Check both links against its own packaged manifest.
const hockey = read('app/nhl/page.js');
const nhlName = hockey.match(/\/downloads\/(Tai888-Reader-v\d+\.\d+\.\d+-NHL-READ\.zip)/)?.[1];
assert.ok(nhlName, 'NHL Reader download missing');
const nhlManifest = JSON.parse(publicArchive(nhlName).extract('manifest.json'));
assert.equal(readerArtifactNames(nhlManifest).archiveName, nhlName, 'NHL archive version');
checkLinks('app/nhl/page.js', hockey, 2, '/downloads/' + nhlName, nhlManifest.version, true);

// In-memory counterexamples, never mutate a shipped file.
const [worker, content, popup, readme] = extension;
assert.throws(() => checkVersions(worker, content.replace(version, '0.0.0'), popup, readme), /tai888-content.js version/);
assert.throws(() => checkVersions(worker, content, popup.replace(display, 'old'), readme), /popup version/);
assert.throws(() => checkChecksum(archiveName, archive.bytes.subarray(1), archive.sidecar), /checksum mismatch/);
assert.throws(() => checkChecksum(archiveName, archive.bytes, archive.sidecar.replace(archiveName, 'old.zip')), /checksum mismatch/);
assert.throws(() => checkEntries(archive.entries.slice(1)), /entry list/);
assert.throws(() => checkFile('background.js', Buffer.from('stale but repackaged')), /ZIP\/source mismatch/);
console.log('Reader release guard PASS (offline)', display, READER_PACKAGE_FILES.length, 'files, 5 main + 2 NHL links');

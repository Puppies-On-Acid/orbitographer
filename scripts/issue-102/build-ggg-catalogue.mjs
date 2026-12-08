// Issue #102: build the offline confirmed-Green-Gas-Giant catalogue from a
// LOCAL copy of the EDGGG repository files at a pinned commit. Data only:
// no photographs, website artwork or source code are read or copied.
//
// Permission (2026-12-05; see THIRD-PARTY.md): the EDGGG maintainer allowed
// incorporating the catalogue data into Orbitographer (application and public
// source) with attribution to the site. This script is original Orbitographer
// code; the catalogue data it produces is EDGGG's and is not GPL-licensed.
//
// Fetch (network, maintainer QA only; files are untrusted text, never executed):
//   curl  https://raw.githubusercontent.com/ed-ggg/edggg/<commit>/resources/gggjson.json
//   curl  https://raw.githubusercontent.com/ed-ggg/edggg/<commit>/planets/gggN/index.html
// into <source>/gggjson.json and <source>/planets/gggN.html, then:
//   node scripts/issue-102/build-ggg-catalogue.mjs <source> <commit> <retrievedAtISO>
// Deterministic: the same inputs always produce byte-identical output.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [source, commit, retrievedAt] = process.argv.slice(2);
if (!source || !/^[0-9a-f]{40}$/.test(commit ?? '') || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(retrievedAt ?? ''))
  throw new Error('Usage: build-ggg-catalogue.mjs <source dir> <40-hex commit> <retrievedAt ISO UTC>');
const OUT = new URL('../../src/data/ggg/edggg-catalogue.v1.json', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const CLASS = { 'Class I': 'gas1', 'Class II': 'gas2', 'Class III': 'gas3', 'Class IV': 'gas4', 'Class V': 'gas5',
  'Water-Based Life': 'waterLife', 'Ammonia-Based Life': 'ammoniaLife', 'Water Giant': 'waterGiant',
  'Water Giant With Life': 'waterGiantLife', 'Helium': 'helium', 'Helium-Rich': 'heliumRich' };
const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const text = html => html.replace(/<[^>]*>/g, '\n').replace(/&[a-z#0-9]+;/gi, m => entities[m] ?? m);
// Positive finite value with an exact unit; absent fields are null, malformed ones throw.
const number = (value, unit, label) => {
  if (value === undefined) return null;
  const m = new RegExp('^([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*' + unit + '$', 'u').exec(String(value).trim());
  const parsed = m ? Number(m[1].replace(/,/g, '')) : NaN;
  if (!(Number.isFinite(parsed) && parsed > 0)) throw new Error('Malformed ' + label + ': ' + JSON.stringify(value));
  return parsed;
};
const text1 = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing ' + label);
  return value.trim().replace(/\s+/g, ' ');
};

const listBytes = readFileSync(join(source, 'gggjson.json'));
const markers = JSON.parse(listBytes.toString('utf8')).markers;
const pageFiles = readdirSync(join(source, 'planets')).filter(name => /^ggg\d+\.html$/.test(name)).sort();
const pageHashes = new Map();
const entries = [];
for (const marker of markers) {
  const id = /\/planets\/ggg(\d+)\/?$/.exec(marker.link)?.[1];
  if (!id || Number(id) <= 0) throw new Error('Unrecognised catalogue link ' + marker.link);
  if (pageHashes.has(Number(id))) throw new Error('Duplicate catalogue number ' + id);
  const bytes = readFileSync(join(source, 'planets', 'ggg' + id + '.html'));
  pageHashes.set(Number(id), sha256(bytes));
  const lines = text(bytes.toString('utf8')).split('\n').map(line => line.trim()).filter(Boolean);
  const start = lines.indexOf('Body Characteristics');
  if (start < 0) throw new Error('No characteristics for ggg' + id);
  const fields = {};
  for (let k = start + 1; k < lines.length - 1 && !lines[k].startsWith('Suggestions'); k++)
    if (lines[k].endsWith(':')) { fields[lines[k].slice(0, -1)] = lines[k + 1]; k++; }
  const planetClass = CLASS[fields.Type];
  if (!planetClass) throw new Error('Unknown class "' + fields.Type + '" for ggg' + id);
  const starPos = [marker.x, marker.y, marker.z];
  if (!starPos.every(v => typeof v === 'number' && Number.isFinite(v))) throw new Error('Invalid position for ggg' + id);
  entries.push({
    number: Number(id),
    system: text1(marker.system, 'system for ggg' + id),
    body: text1(marker.body, 'body for ggg' + id),
    planetClass,
    starPos,
    temperatureK: number(fields.Temperature, 'K', 'temperature of ggg' + id),
    massEM: number(fields.Mass, 'M\u{1F728}', 'mass of ggg' + id),
    radiusKm: number(fields.Radius, 'km', 'radius of ggg' + id),
    page: 'https://ed-ggg.github.io/edggg/planets/ggg' + id + '/'
  });
}
entries.sort((a, b) => a.number - b.number);
const names = new Set(entries.map(e => (e.system + ' ' + e.body).toLowerCase()));
if (names.size !== entries.length) throw new Error('Duplicate system/body designation');
const referenced = entries.map(e => 'ggg' + e.number + '.html').sort();
if (JSON.stringify(referenced) !== JSON.stringify(pageFiles)) throw new Error('Planet page files differ from the catalogue list');
const pageDigest = createHash('sha256');
for (const e of entries) pageDigest.update('ggg' + e.number + ':' + pageHashes.get(e.number) + '\n');
const catalogue = {
  schema: 'ggg-catalogue-1',
  attribution: 'Confirmed Green Gas Giant catalogue data: EDGGG (https://ed-ggg.github.io/edggg/)',
  permission: 'Used with the EDGGG maintainer\u2019s permission (2026-12-05); attribution to the site. Data only: no photographs, artwork or code.',
  source: {
    site: 'https://ed-ggg.github.io/edggg/', repository: 'https://github.com/ed-ggg/edggg', commit, retrievedAt,
    files: { 'resources/gggjson.json': sha256(listBytes), 'planets/*/index.html (per-page sha256 list)': pageDigest.digest('hex') },
    pages: pageFiles.length
  },
  note: 'Published values are as displayed by EDGGG (temperature K, mass Earth masses, radius km, rounded by the site). No SystemAddress or BodyID is published: Orbitographer resolves identities against the user\u2019s own journals by exact name, corroborated by recorded StarPos and planet class.',
  entries
};
writeFileSync(OUT, JSON.stringify(catalogue, null, 1) + '\n');
console.log('Wrote', entries.length, 'entries; content sha256', sha256(readFileSync(OUT)));

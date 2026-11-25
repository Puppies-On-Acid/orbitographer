import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTENTS_SECTIONS, LANDABLE_FACET, MAIN_SEQUENCE_CODES, TERRAFORMABLE_FACET,
  contentsCriterion, contentsQuery, contentsSummary, facetLabel, planetFacet, starFacet
} from '../src/domain/catalogContents.ts';
import { STELLAR_RENDERED_FAMILIES, WOLF_RAYET_FAMILIES, WHITE_DWARF_FAMILIES } from '../src/domain/materialCatalog.ts';
import { PLANET_CLASS_JOURNAL_NAMES } from '../src/domain/environment.ts';
import type { PlanetClassKey } from '../src/domain/environment.ts';

/** Mirrors `valid_facet` in src-tauri/src/catalog.rs. */
const RUST_FACET = /^[a-z]+:[A-Za-z0-9_]+$/;
const allCriteria = CONTENTS_SECTIONS.flatMap(section => [...(section.any ? [section.any] : []), ...section.criteria]);
const facetsOf = (id: string) => contentsCriterion(id)!.facets;

test('every rendered stellar family is selectable exactly once, from the app taxonomy', () => {
  const exact = CONTENTS_SECTIONS.filter(section => section.kind === 'stars')
    .flatMap(section => section.criteria.map(criterion => criterion.id.replace(/^star:/, '')));
  assert.deepEqual([...exact].sort(), [...STELLAR_RENDERED_FAMILIES].sort());
  assert.equal(new Set(exact).size, exact.length);
  // A newly rendered family must be deliberately placed, not silently lumped
  // into the ordinary O-M main-sequence group.
  assert.deepEqual(MAIN_SEQUENCE_CODES, ['O', 'B', 'A', 'F', 'G', 'K', 'M']);
});

test('every planet class key is selectable and uses the shared journal spellings', () => {
  const planets = CONTENTS_SECTIONS.find(section => section.kind === 'planets')!.criteria;
  assert.deepEqual(planets.map(entry => entry.id.replace('planet:', '')).sort(),
    (Object.keys(PLANET_CLASS_JOURNAL_NAMES) as PlanetClassKey[]).sort());
  assert.deepEqual([...facetsOf('planet:earth')].sort(), ['planet:earthlikebody', 'planet:earthlikeworld']);
  assert.deepEqual([...facetsOf('planet:water')], ['planet:waterworld']);
  assert.deepEqual([...facetsOf('planet:ammonia')], ['planet:ammoniaworld']);
  assert.deepEqual([...facetsOf('planet:hmc')].sort(), ['planet:highmetalcontentbody', 'planet:highmetalcontentworld']);
  assert.ok(facetsOf('planet:gas2').includes('planet:sudarskyclassiigasgiant'));
});

test('O and Wolf-Rayet criteria are exact whole-literal facets', () => {
  assert.deepEqual([...facetsOf('star:O')], ['star:O']);
  const wolfRayet = facetsOf('star-group:wolf-rayet');
  assert.deepEqual([...wolfRayet].sort(), ['star:W', 'star:WC', 'star:WN', 'star:WNC', 'star:WO']);
  assert.deepEqual([...wolfRayet].sort(), WOLF_RAYET_FAMILIES.map(starFacet).sort());
  // O never reaches WO, DO or DOV; white dwarfs never include ordinary O.
  for (const facet of ['star:WO', 'star:DO', 'star:DOV']) assert.ok(!facetsOf('star:O').includes(facet));
  const whiteDwarfs = facetsOf('star-group:white-dwarfs');
  assert.equal(whiteDwarfs.length, WHITE_DWARF_FAMILIES.length);
  assert.ok(!whiteDwarfs.includes('star:O') && whiteDwarfs.includes('star:DO') && whiteDwarfs.includes('star:DOV'));
  assert.ok(!facetsOf('star-group:carbon').includes('star:WC'), 'WC is Wolf-Rayet, not a carbon star');
  assert.ok(!facetsOf('star:M').includes('star:MS'), 'MS is S-type, not an M dwarf');
});

test('facet strings match the Rust catalog contract', () => {
  // Same literals asserted by facets_are_exact_recorded_values_and_never_guesses.
  assert.equal(starFacet('WO'), 'star:WO');
  assert.equal(starFacet(' o '), 'star:O');
  assert.equal(starFacet('A_BlueWhiteSuperGiant'), 'star:A_BLUEWHITESUPERGIANT');
  assert.equal(starFacet('CHd'), 'star:CHD');
  assert.equal(planetFacet('earthlikebody'), 'planet:earthlikebody');
  assert.equal(TERRAFORMABLE_FACET, 'terraform:terraformable');
  assert.equal(LANDABLE_FACET, 'landable:true');
  for (const criterion of allCriteria) {
    assert.ok(criterion.facets.length > 0, criterion.id);
    for (const facet of criterion.facets) assert.match(facet, RUST_FACET, criterion.id);
  }
  // The whole filter fits the Rust bounds (<=32 groups, <=96 values).
  assert.ok(Math.max(...allCriteria.map(criterion => criterion.facets.length)) <= 96);
});

test('selected criteria become AND/OR groups; unknown and duplicate ids are ignored', () => {
  assert.equal(contentsQuery([], 'all'), null);
  assert.equal(contentsQuery(['star:NOPE'], 'all'), null);
  const query = contentsQuery(['star-group:wolf-rayet', 'planet:earth', 'planet:earth', 'nope'], 'all')!;
  assert.equal(query.matchAll, true);
  assert.equal(query.groups.length, 2);
  assert.deepEqual(query.groups[1].sort(), ['planet:earthlikebody', 'planet:earthlikeworld']);
  assert.equal(contentsQuery(['star:O', 'trait:terraformable'], 'any')!.matchAll, false);
  assert.equal(contentsSummary(['star-group:wolf-rayet', 'planet:earth', 'trait:landable']),
    'Wolf-Rayet, Earth-like, Landable');
});

test('matched facets get readable labels for the result explanation', () => {
  assert.equal(facetLabel('star:WN'), 'WN Wolf-Rayet star');
  assert.equal(facetLabel('star:O'), 'O-class star');
  assert.equal(facetLabel('star:DAV'), 'DAV white dwarf (hydrogen-line pulsator class)');
  assert.equal(facetLabel('planet:earthlikebody'), 'Earth-like world');
  assert.equal(facetLabel('terraform:terraformable'), 'Terraformable');
  assert.equal(facetLabel('star:UNMAPPED'), 'star:UNMAPPED', 'unknown facets are shown verbatim, not guessed');
});

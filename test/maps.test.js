'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calloutLabel,
  nearestCallout,
  toCallout,
  mapPointToNormalized,
  MAX_CALLOUT_DISTANCE
} = require('../dist/data/valorantApi');
const { projectDeathsForTest } = require('../dist/map/renderer');
const { parseV4Match } = require('../dist/data/henrik');
const F = require('./helpers');

test('callout labels combine super-region and region', () => {
  assert.equal(calloutLabel({ superRegionName: 'A', regionName: 'Site' }), 'A Site');
  assert.equal(calloutLabel({ superRegionName: 'Mid', regionName: 'Window' }), 'Mid Window');
  assert.equal(calloutLabel({ superRegionName: 'C', regionName: 'Main' }), 'C Main');
  assert.equal(calloutLabel({ superRegionName: 'A', regionName: 'A Site' }), 'A Site');
  assert.equal(calloutLabel({ superRegionName: 'A', regionName: '' }), 'A');
  assert.equal(calloutLabel({ superRegionName: '', regionName: 'Site' }), 'Site');
  assert.equal(calloutLabel(null), '');
});

test('minimap projection uses the verified axis swap', () => {
  const map = { xMultiplier: 2, yMultiplier: 3, xScalarToAdd: 1, yScalarToAdd: 4 };
  assert.deepEqual(mapPointToNormalized(map, 10, 20), { u: 41, v: 34 });
});

test('every playable map callout projects inside the minimap', () => {
  const maps = F.loadFixture('valorant-maps.json').data.filter(
    (map) => map.xMultiplier !== 0 && map.yMultiplier !== 0 && Array.isArray(map.callouts) && map.callouts.length
  );
  assert.ok(maps.length >= 10, 'expected a real playable-map fixture');

  for (const map of maps) {
    const meta = F.mapMeta(map.displayName);
    for (const callout of meta.callouts) {
      const { u, v } = mapPointToNormalized(meta, callout.location.x, callout.location.y);
      assert.ok(u >= 0 && u <= 1, `${map.displayName}/${callout.regionName} u=${u}`);
      assert.ok(v >= 0 && v <= 1, `${map.displayName}/${callout.regionName} v=${v}`);
      const nearest = nearestCallout(meta, callout.location.x, callout.location.y);
      assert.ok(nearest);
      assert.equal(nearest.distance, 0);
      assert.equal(nearest.label, calloutLabel(nearest.callout));
    }
  }
});

test('nearest callout refuses points outside the distance budget', () => {
  const ascent = F.mapMeta('Ascent');
  const first = ascent.callouts[0];
  assert.equal(toCallout(ascent, first.location.x, first.location.y), calloutLabel(first));
  assert.equal(toCallout(ascent, 1_000_000, 1_000_000), null);
  assert.equal(toCallout(null, 0, 0), null);
  assert.equal(MAX_CALLOUT_DISTANCE, 4500);
});

test('demo deaths use real valorant-api callout names and positions', () => {
  const { generateDemoMatches } = require('../dist/data/demo');
  const matches = generateDemoMatches('DEMO#1234', 20);
  const metas = new Map();
  for (const match of matches) {
    if (!metas.has(match.map)) metas.set(match.map, F.mapMeta(match.map));
    const meta = metas.get(match.map);
    const names = new Set(meta.callouts.map((callout) => calloutLabel(callout)));
    for (const death of match.detail.deaths) {
      assert.ok(names.has(death.callout), `${match.map}: "${death.callout}" is not a real callout`);
      const nearest = nearestCallout(meta, death.x, death.y);
      assert.equal(nearest?.label, death.callout, `${match.map}: marker drifted away from ${death.callout}`);
    }
  }
});

test('parsed draw deaths project onto the minimap and keep combined labels', () => {
  const raw = F.matchFixture('v4-draw.json');
  const stored = F.storedFromV4(raw);
  const meta = F.mapMeta('Ascent');
  const detail = parseV4Match(raw, stored, F.WICK, meta);

  const points = projectDeathsForTest(meta, detail.deaths);
  assert.equal(points.length, 16);
  assert.ok(points.every((point) => !point.outOfBounds));
  assert.ok(points.every((point) => point.u >= 0 && point.u <= 1 && point.v >= 0 && point.v <= 1));

  const labels = new Set(detail.deaths.map((death) => death.callout).filter(Boolean));
  assert.ok(labels.has('B Main'));
  assert.ok(labels.has('Mid Link'));
  assert.ok(labels.has('A Window'));
  assert.ok(labels.has('A Garden'));
  for (const label of labels) {
    assert.ok(!['Site', 'Main', 'Window', 'Link', 'Garden'].includes(label), `generic label leaked: ${label}`);
  }
});

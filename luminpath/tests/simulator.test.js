import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileLayout, samplePath } from '../src/geometry.js';
import { exampleLayout, defaultSettings } from '../src/example.js';
import { Activity, renderFrame, controllerFrames } from '../src/engine.js';

const settings = { ...defaultSettings, hold: 15 };
const compiled = compileLayout(exampleLayout);
const render = (a, t, s = settings, c = compiled) => renderFrame(c, a.active(t, s), t, s);

function layout(boundary, sensors, strips, obstacles = []) {
  return {
    version: 1,
    name: 'Test hallway',
    boundary,
    obstacles,
    sensors: sensors.map(([id, position]) => ({ id, name: id, position })),
    strips: strips.map(([id, points, count = 30]) => ({
      id,
      name: id,
      points,
      count,
      controller: id,
      firstIndex: 0,
      reversed: false,
    })),
  };
}

test('S hallway maps every pixel and travels around the bends', () => {
  assert.equal(compiled.pixels.length, 2160);
  const source = exampleLayout.sensors[0];
  const target = compiled.pixels.reduce(
    (best, p, i) =>
      Math.hypot(p.position[0] - 2, p.position[1] - 3.3) <
      Math.hypot(compiled.pixels[best].position[0] - 2, compiled.pixels[best].position[1] - 3.3)
        ? i
        : best,
    0,
  );
  assert.ok(compiled.distances.get(source.id)[target] > 9, 'the wave must go around the long bend');
});

test('arbitrary orthogonal T junction reaches both branches and accounts for width', () => {
  const c = compileLayout(
    layout(
      [
        [0, 0],
        [6, 0],
        [6, 1],
        [4, 1],
        [4, 5],
        [2, 5],
        [2, 1],
        [0, 1],
      ],
      [['s', [3, 4.5]]],
      [
        [
          'left',
          [
            [0, 0],
            [2, 0],
          ],
        ],
        [
          'right',
          [
            [4, 0],
            [6, 0],
          ],
        ],
      ],
    ),
  );
  assert.ok(c.distances.get('s').every(Number.isFinite));
  assert.ok(c.distances.get('s')[0] > 5);
  const straight = compileLayout(
    layout(
      [
        [0, 0],
        [5, 0],
        [5, 2],
        [0, 2],
      ],
      [['s', [2.5, 0.1]]],
      [
        [
          'near',
          [
            [2, 0],
            [3, 0],
          ],
          1,
        ],
        [
          'far',
          [
            [2, 2],
            [3, 2],
          ],
          1,
        ],
      ],
    ),
  );
  assert.ok(straight.distances.get('s')[1] > straight.distances.get('s')[0] + 1.6);
});

test('interior obstacles block direct propagation', () => {
  const c = compileLayout(
    layout(
      [
        [0, 0],
        [6, 0],
        [6, 5],
        [0, 5],
      ],
      [['s', [1, 2.5]]],
      [
        [
          'target',
          [
            [5, 2],
            [5, 3],
          ],
          1,
        ],
      ],
      [
        [
          [2, 0.5],
          [4, 0.5],
          [4, 4.5],
          [2, 4.5],
        ],
      ],
    ),
  );
  assert.ok(c.distances.get('s')[0] > 6, 'must travel around the obstacle');
});

test('both effects start at the nearest reachable LED and preserve travel time between LEDs', () => {
  const c = compileLayout(
    layout(
      [[0, 0], [6, 0], [6, 2], [0, 2]],
      [['s', [1, 1]]],
      [['strip', [[2, 1], [5, 1]], 3]],
    ),
  );
  const distances = c.distances.get('s');
  distances[2] = Infinity;
  const activity = new Activity();
  activity.trigger('s', 0, settings);
  for (const effect of ['flood', 'ripple']) {
    const options = { ...settings, effect };
    const early = render(activity, 0.05, options, c);
    assert.ok(early.levels[0] > 0);
    assert.equal(early.levels[1], 0);
    assert.equal(early.levels[2], 0);
    const original = { ...options, startAtNearestLed: false };
    assert.equal(render(activity, 0.05, original, c).lit, 0);
    const offset = distances[0] / options.speed;
    assert.deepEqual(
      render(activity, 0.4, options, c).frame,
      render(activity, 0.4 + offset, original, c).frame,
    );
  }
});

test('two rapidly triggered waves preserve original start and never decrease a growing frame', () => {
  const a = new Activity();
  a.trigger('sensor-a', 0, settings);
  const before = render(a, 0.05).levels;
  a.trigger('sensor-b', 0.05, settings);
  const after = render(a, 0.05).levels;
  assert.deepEqual(after, before);
  assert.equal(a.sources.get('sensor-a').started, 0);
  const later = render(a, 1).levels;
  before.forEach((v, i) => assert.ok(later[i] >= v));
  assert.equal(a.active(1, settings).length, 2);
});

test('simultaneous sources combine by max, not additive intensity', () => {
  const a = new Activity(),
    b = new Activity(),
    combined = new Activity();
  a.trigger('sensor-a', 0, settings);
  b.trigger('sensor-b', 0, settings);
  combined.trigger('sensor-a', 0, settings);
  combined.trigger('sensor-b', 0, settings);
  const one = render(a, 1.3).levels,
    two = render(b, 1.3).levels,
    result = render(combined, 1.3).levels;
  result.forEach((v, i) => assert.equal(v, Math.max(one[i], two[i])));
});

test('retrigger during fade preserves current level and resumes the same wave', () => {
  const a = new Activity(),
    s = { ...settings, hold: 1, fade: 2 };
  a.trigger('sensor-a', 0, s);
  const before = render(a, 2.5, s).levels;
  a.trigger('sensor-a', 2.5, s);
  assert.deepEqual(render(a, 2.5, s).levels, before);
  assert.equal(a.sources.get('sensor-a').started, 0);
  assert.ok(render(a, 2.8, s).levels.some((v, i) => v > before[i]));
});

test('night mode uses a stable every-tenth-pixel pattern at 0.1%', () => {
  const a = new Activity(),
    night = { ...settings, brightness: 0.1, minimum: 1 };
  a.trigger('sensor-a', 0, night);
  const first = render(a, 1, night);
  a.trigger('sensor-c', 1, night);
  const after = render(a, 1, night);
  assert.deepEqual(first.frame, after.frame);
  const full = render(a, 8, night);
  assert.equal(full.sparse, 10);
  assert.equal(full.lit, 216);
  assert.ok(Math.abs(full.average - 0.001) < 0.000001);
});

test('sparse spacing widens below 0.5% and respects the maximum distance', () => {
  const night = { ...settings, minimum: 1, maxSpacing: 0.35 };
  for (const [brightness, positions] of [
    [0.5, [0, 2, 4, 6, 8]],
    [0.4, [0, 3, 5, 8]],
    [0.3, [0, 3, 7]],
    [0.2, [0, 5]],
    [0.1, [0]],
  ]) {
    const { frame, lit } = renderFrame(compiled, [], 0, { ...night, brightness }, 'manual');
    assert.equal(lit, 2160 * brightness);
    assert.deepEqual([...frame.slice(0, 10).keys()].filter((i) => frame[i]), positions);
  }
  const maxSpacing = compiled.pixels[0].spacing * 2.9;
  const capped = renderFrame(compiled, [], 0, { ...night, brightness: 0.1, maxSpacing }, 'manual');
  assert.equal(capped.sparse, 2);
  assert.equal(capped.lit, 1080);
});

test('night fades switch selected pixels on and off at the minimum level', () => {
  const night = { ...settings, brightness: 0.5, minimum: 1, fade: 2 };
  const activity = new Activity();
  activity.trigger('sensor-a', 0, night);
  const full = render(activity, 8, night);
  const halfway = render(activity, night.motionDuration + night.hold + 1, night);
  assert.equal(full.lit, 1080);
  assert.ok(halfway.lit > 0 && halfway.lit < full.lit);
  assert.ok(halfway.frame.every((value, i) => value === 0 || value === full.frame[i]));
  assert.equal(render(activity, 20, night).lit, 0);
});

test('reversed strips map to transport addresses independently of physical positions', () => {
  const c = compileLayout(exampleLayout);
  assert.equal(c.pixels[1080].address, 1079);
  const frame = new Float32Array(c.pixels.length);
  frame[1080] = 1;
  const bytes = controllerFrames(c, frame, '#ff8000').get('WLED B');
  assert.deepEqual([...bytes.slice(-3)], [255, 128, 0]);
  assert.deepEqual(
    samplePath(
      [
        [0, 0],
        [1, 0],
      ],
      1,
    ),
    [[0.5, 0]],
  );
});

test('self-intersecting geometry and overlapping address ranges are rejected', () => {
  const invalid = structuredClone(exampleLayout);
  invalid.boundary = [
    [0, 0],
    [4, 4],
    [0, 4],
    [4, 0],
  ];
  assert.throws(() => compileLayout(invalid));
  const duplicate = structuredClone(exampleLayout);
  duplicate.strips[1].controller = duplicate.strips[0].controller;
  assert.throws(() => compileLayout(duplicate), /Overlapping pixel/);
});

test('short hold during a retrigger recovery still enters release continuously', () => {
  const a = new Activity(),
    s = { ...settings, hold: 0, fade: 2, rise: 1 };
  a.trigger('sensor-a', 0, s, 0.1);
  a.trigger('sensor-a', 1, s, 0.1);
  const before = a.active(1.1 - 0.000001, s)[0].envelope;
  const after = a.active(1.1 + 0.000001, s)[0].envelope;
  assert.ok(Math.abs(before - after) < 0.00001);
});

test('wired chunks have consecutive addresses, no virtual pixels in a gap, and spatial arrival timing', () => {
  const plan = layout(
    [
      [0, 0],
      [7, 0],
      [7, 2],
      [0, 2],
    ],
    [['s', [0.2, 0.2]]],
    [
      [
        'wired',
        [
          [0.2, 0],
          [1.2, 0],
        ],
        10,
      ],
    ],
  );
  plan.strips[0].chunks = [
    {
      points: [
        [4.2, 0],
        [5.2, 0],
      ],
      count: 10,
    },
  ];
  const c = compileLayout(plan);
  assert.equal(c.pixels.length, 20);
  assert.deepEqual(
    c.pixels.map((p) => p.address),
    Array.from({ length: 20 }, (_, i) => i),
  );
  assert.ok(c.pixels.every((p) => p.position[0] < 1.2 || p.position[0] > 4.2));
  const field = c.distances.get('s');
  assert.ok(field[10] - field[9] > 2.9);
  const a = new Activity();
  a.trigger('s', 0, settings);
  const wave = render(a, 0.5, settings, c);
  assert.ok(wave.frame[9] > 0);
  assert.equal(wave.frame[10], 0);
  plan.strips[0].reversed = true;
  const reversed = compileLayout(plan);
  assert.deepEqual(
    reversed.pixels.map((p) => p.address),
    Array.from({ length: 20 }, (_, i) => 19 - i),
  );
  assert.deepEqual(reversed.distances.get('s'), field);
});

test('wired chunk address ranges participate in overlap validation', () => {
  const plan = layout(
    [
      [0, 0],
      [6, 0],
      [6, 2],
      [0, 2],
    ],
    [],
    [
      [
        'a',
        [
          [0, 0],
          [1, 0],
        ],
        10,
      ],
      [
        'b',
        [
          [0, 2],
          [1, 2],
        ],
        10,
      ],
    ],
  );
  plan.strips[0].chunks = [
    {
      points: [
        [2, 0],
        [3, 0],
      ],
      count: 10,
    },
  ];
  plan.strips[1].controller = 'a';
  plan.strips[1].firstIndex = 15;
  assert.throws(() => compileLayout(plan), /Overlapping pixel/);
});

test('the boost follows its sensor even before the wave arrives and after other triggers', () => {
  const night = { ...settings, brightness: 0.5, minimum: 1, speed: 0.5, rise: 0.1 };
  const boost = { sensorId: 'sensor-a', distance: 2, brightness: 8 };
  const distances = compiled.distances.get(boost.sensorId);
  const near = distances.findIndex((d) => d > 1 && d < 1.5);
  for (const otherStart of [0, 29.8]) {
    const activity = new Activity();
    activity.trigger('sensor-b', otherStart, night, 60);
    activity.trigger('sensor-a', 29.5, night);
    const frame = renderFrame(compiled, activity.active(30, night), 30, night, 'auto', boost);
    assert.ok(Math.abs(frame.frame[near] - 0.08) < 0.00001);
    const after = activity.active(50, night);
    assert.deepEqual(
      renderFrame(compiled, after, 50, night, 'auto', boost).frame,
      renderFrame(compiled, after, 50, night).frame,
    );
  }
});

test('clearing the boosted sensor fades to the active hallway level over the full release', () => {
  const options = { ...settings, brightness: 5, hold: 1, fade: 2 };
  const boost = { sensorId: 'sensor-a', distance: 2, brightness: 8 };
  const activity = new Activity();
  activity.setOccupied('sensor-b', 0, true, options);
  activity.setOccupied('sensor-a', 25, true, options);
  activity.setOccupied('sensor-a', 30, false, options);
  const near = compiled.distances.get('sensor-a').findIndex((d) => d < 1.5);
  for (const [time, expected] of [[31, 0.08], [32, 0.065], [33, 0.05]]) {
    const sources = activity.active(time, options);
    const { frame } = renderFrame(compiled, sources, time, options, 'auto', boost);
    assert.ok(Math.abs(frame[near] - expected) < 0.00001);
  }
});

test('only the entrance sensor boosts its area, independently of other motion', () => {
  const night = { ...settings, brightness: 0.5, minimum: 1 };
  const boost = { sensorId: 'sensor-a', distance: 2, brightness: 8 };
  const source = (id) => ({ id, started: 0, envelope: 1 });
  const door = source('sensor-a'),
    other = source('sensor-b');
  const run = (sources, mode = 'auto') =>
    renderFrame(compiled, sources, 30, night, mode, boost).frame;
  const baseline = run([other]);
  const both = run([door, other]);
  const distances = compiled.distances.get(door.id);
  const near = distances.findIndex((d) => d < 1.5);
  assert.ok(near >= 0);
  assert.ok(baseline[near] <= 0.01);
  assert.ok(Math.abs(both[near] - 0.08) < 0.00001);
  for (const [i, d] of distances.entries()) {
    if (d >= 2) assert.equal(both[i], baseline[i]);
  }
  assert.deepEqual(run([other]), baseline);
  assert.ok(run([door], 'off').every((v) => v === 0));
  assert.ok(run([door], 'manual').every((v) => v <= 0.01));
});

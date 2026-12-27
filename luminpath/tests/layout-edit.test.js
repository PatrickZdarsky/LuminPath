import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resizeEdge,
  splitEdge,
  addStep,
  removeCorner,
  removeStep,
  remapWallPoint,
} from '../src/layout-edit.js';
import { distance, polygonArea, compileLayout, stripChunks } from '../src/geometry.js';
import { exampleLayout } from '../src/example.js';

const rectangle = [
  [1, 1],
  [7, 1],
  [7, 5],
  [1, 5],
];
const orthogonal = (points) =>
  points.every((p, i) => {
    const q = points[(i + 1) % points.length];
    return p[0] === q[0] || p[1] === q[1];
  });

test('exact wall measurement preserves right angles and attached strip positions', () => {
  const resized = resizeEdge(rectangle, 0, 8.35, true);
  assert.equal(orthogonal(resized), true);
  assert.ok(Math.abs(distance(resized[0], resized[1]) - 8.35) < 1e-8);
  assert.deepEqual(resized[2], [9.35, 5]);
  assert.deepEqual(remapWallPoint([4, 1], rectangle, resized), [5.175, 1]);
});
test('split and remove a wall corner preserve shape', () => {
  const split = splitEdge(rectangle, 0);
  assert.equal(split.length, 5);
  assert.equal(polygonArea(split), polygonArea(rectangle));
  assert.deepEqual(removeCorner(split, 1, true), rectangle);
});
test('orthogonal wall extension and recess add four corners and can be removed', () => {
  for (const outward of [true, false]) {
    const stepped = addStep(rectangle, 0, outward);
    assert.equal(orthogonal(stepped), true);
    assert.equal(stepped.length, 8);
    assert.equal(polygonArea(stepped) > polygonArea(rectangle), outward);
    for (let i = 1; i <= 4; i++) assert.deepEqual(removeStep(stepped, i), rectangle);
  }
});
test('resizing an existing S hallway wall keeps strips on the floor', () => {
  const changed = structuredClone(exampleLayout);
  const before = changed.boundary;
  changed.boundary = resizeEdge(before, 0, 7, true);
  for (const strip of changed.strips)
    for (const chunk of stripChunks(strip))
      chunk.points = chunk.points.map((p) => remapWallPoint(p, before, changed.boundary));
  assert.equal(compileLayout(changed).pixels.length, 2160);
});
test('orthogonal removal prevents accidentally creating a diagonal', () => {
  assert.throws(() => removeCorner([...rectangle, [1, 3]], 1, true), /disable 90° snap/);
  assert.equal(removeCorner([...rectangle, [1, 3]], 1, true, false).length, 4);
});

test('removing a right-angle bend from an L-shaped floor keeps the remaining walls orthogonal', () => {
  const floor = [
    [0, 0],
    [6, 0],
    [6, 2],
    [2, 2],
    [2, 6],
    [0, 6],
  ];
  const simplified = removeCorner(floor, 2, true);
  assert.equal(simplified.length, 4);
  assert.equal(orthogonal(simplified), true);
});

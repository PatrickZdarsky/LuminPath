import { distance, validatePolygon } from './geometry.js';

const EPS = 1e-8;
const rounded = (value) => Math.round(value * 1000000) / 1000000;
const axisOf = (a, b) => (Math.abs(a[1] - b[1]) < EPS ? 0 : Math.abs(a[0] - b[0]) < EPS ? 1 : null);

export function resizeEdge(points, index, length, closed, orthogonal = true) {
  const next = (index + 1) % points.length;
  const a = points[index],
    b = points[next];
  const oldLength = distance(a, b);
  if (!Number.isFinite(length) || length < 0.05 || oldLength < EPS)
    throw new Error('Enter a wall length of at least 0.05 m.');
  const result = points.map((p) => [...p]);
  const delta = b.map((value, i) => (value - a[i]) * (length / oldLength - 1));
  result[next] = b.map((value, i) => rounded(value + delta[i]));
  const axis = axisOf(a, b);
  const following = (next + 1) % points.length;
  if (
    orthogonal &&
    axis !== null &&
    (closed || next < points.length - 1) &&
    axisOf(b, points[following]) === 1 - axis
  ) {
    result[following][axis] = rounded(result[following][axis] + delta[axis]);
  }
  return result;
}

export function splitEdge(points, index) {
  const a = points[index],
    b = points[(index + 1) % points.length];
  if (distance(a, b) < 0.1) throw new Error('This edge is too short to split.');
  const result = points.map((p) => [...p]);
  result.splice(
    index + 1,
    0,
    a.map((value, i) => rounded((value + b[i]) / 2)),
  );
  return result;
}

export function addStep(points, index, outward = true) {
  const a = points[index],
    b = points[(index + 1) % points.length];
  const axis = axisOf(a, b),
    length = distance(a, b);
  if (axis === null || length < 0.3)
    throw new Error('Select a horizontal or vertical wall at least 0.30 m long.');
  const winding = Math.sign(
    points.reduce((sum, p, i) => {
      const q = points[(i + 1) % points.length];
      return sum + p[0] * q[1] - p[1] * q[0];
    }, 0),
  );
  const direction = Math.sign(b[axis] - a[axis]);
  const offset =
    (axis === 0 ? -direction : direction) *
    winding *
    (outward ? 1 : -1) *
    Math.min(0.5, length / 3);
  const p = a.map((value, i) => rounded(value + (b[i] - value) / 3));
  const q = a.map((value, i) => rounded(value + ((b[i] - value) * 2) / 3));
  const p2 = [...p],
    q2 = [...q];
  p2[1 - axis] = rounded(p2[1 - axis] + offset);
  q2[1 - axis] = rounded(q2[1 - axis] + offset);
  const result = points.map((point) => [...point]);
  result.splice(index + 1, 0, p, p2, q2, q);
  return result;
}

export function removeCorner(points, index, closed, orthogonal = true) {
  const minimum = closed ? 3 : 2;
  if (points.length <= minimum) throw new Error(`Keep at least ${minimum} corners.`);
  const prev = points[(index - 1 + points.length) % points.length];
  const next = points[(index + 1) % points.length];
  if (
    orthogonal &&
    (closed || (index > 0 && index < points.length - 1)) &&
    axisOf(prev, next) === null
  ) {
    if (closed && points.length >= 6) {
      // Remove two adjacent turns and bring the surrounding perpendicular walls together.
      const n = points.length;
      for (const start of [index, (index - 1 + n) % n]) {
        const before = (start - 1 + n) % n,
          incoming = (start - 2 + n) % n;
        const end = (start + 1) % n,
          after = (start + 2) % n;
        const firstAxis = axisOf(points[incoming], points[before]);
        const lastAxis = axisOf(points[end], points[after]);
        if (firstAxis === null || lastAxis === null || firstAxis === lastAxis) continue;
        const result = points.map((p) => [...p]);
        result[before][firstAxis] = result[after][firstAxis];
        const reduced = result.filter((_, i) => i !== start && i !== end);
        try {
          validatePolygon(reduced);
          return reduced;
        } catch {
          /* Try the other neighboring bend. */
        }
      }
    }
    throw new Error(
      'This bend cannot be removed while keeping square walls. Use Remove step, or disable 90° snap to remove just this corner.',
    );
  }
  return points.filter((_, i) => i !== index);
}

// A rectangular step consists of four corners between two collinear wall sections.
export function removeStep(points, index) {
  const n = points.length;
  if (n < 8) throw new Error('Select a corner of a rectangular step.');
  for (let shift = 0; shift < 4; shift++) {
    const start = (index - shift + n) % n;
    const ids = Array.from({ length: 4 }, (_, i) => (start + i) % n);
    const [a, b, c, d] = ids.map((i) => points[i]);
    const before = points[(start - 1 + n) % n],
      after = points[(start + 4) % n];
    const axis = axisOf(a, d);
    if (
      axis === null ||
      axisOf(a, b) !== 1 - axis ||
      axisOf(b, c) !== axis ||
      axisOf(c, d) !== 1 - axis ||
      axisOf(before, a) !== axis ||
      axisOf(d, after) !== axis ||
      Math.abs(b[1 - axis] - c[1 - axis]) > EPS
    )
      continue;
    return points.filter((_, i) => !ids.includes(i));
  }
  throw new Error('Select one of the four corners of a rectangular step.');
}

// Keep ceiling strip points attached to corresponding wall segments during resizing.
export function remapWallPoint(point, before, after) {
  for (let i = 0; i < before.length; i++) {
    const j = (i + 1) % before.length;
    const a = before[i],
      b = before[j];
    const length = distance(a, b);
    if (length < EPS || Math.abs(distance(a, point) + distance(point, b) - length) > EPS) continue;
    const t = distance(a, point) / length;
    return after[i].map((value, k) => rounded(value + (after[j][k] - value) * t));
  }
  return [...point];
}

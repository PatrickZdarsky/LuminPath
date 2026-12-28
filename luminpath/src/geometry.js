export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const pathLength = (points) =>
  points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);
// The first chunk keeps the original points/count fields for existing layout files.
export const stripChunks = (strip) => [strip, ...(strip.chunks || [])];
export const stripPixelCount = (strip) =>
  stripChunks(strip).reduce((sum, chunk) => sum + chunk.count, 0);
export const chunkStart = (strip, index) => {
  const chunks = stripChunks(strip);
  const offset = chunks.slice(0, index).reduce((sum, chunk) => sum + chunk.count, 0);
  return chunks[index].addressStart ?? strip.firstIndex +
    (strip.reversed ? stripPixelCount(strip) - offset - chunks[index].count : offset);
};
export const stripLength = (strip) =>
  stripChunks(strip).reduce((sum, chunk) => sum + pathLength(chunk.points), 0);
const EPS = 1e-8;

function onSegment(p, a, b) {
  const ab = distance(a, b);
  return Math.abs(distance(a, p) + distance(p, b) - ab) < EPS;
}

function onBoundary(point, polygon) {
  return polygon.some((a, i) => onSegment(point, a, polygon[(i + 1) % polygon.length]));
}

export function contains(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i],
      b = polygon[j];
    if (onSegment(point, a, b)) return true;
    if (
      a[1] > point[1] !== b[1] > point[1] &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      inside = !inside;
  }
  return inside;
}

function orientation(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function intersects(a, b, c, d) {
  const u = orientation(a, b, c),
    v = orientation(a, b, d),
    w = orientation(c, d, a),
    x = orientation(c, d, b);
  if (
    ((u > EPS && v < -EPS) || (u < -EPS && v > EPS)) &&
    ((w > EPS && x < -EPS) || (w < -EPS && x > EPS))
  )
    return true;
  return (
    (Math.abs(u) < EPS && onSegment(c, a, b)) ||
    (Math.abs(v) < EPS && onSegment(d, a, b)) ||
    (Math.abs(w) < EPS && onSegment(a, c, d)) ||
    (Math.abs(x) < EPS && onSegment(b, c, d))
  );
}

export function polygonArea(points) {
  return (
    Math.abs(
      points.reduce((sum, p, i) => {
        const q = points[(i + 1) % points.length];
        return sum + p[0] * q[1] - p[1] * q[0];
      }, 0),
    ) / 2
  );
}

function validPoint(p) {
  return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
}

export function validatePolygon(points, name = 'Polygon') {
  if (
    !Array.isArray(points) ||
    points.length < 3 ||
    !points.every(validPoint) ||
    polygonArea(points) < 0.01
  )
    throw new Error(`${name} must be a non-empty polygon.`);
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    if (distance(a, b) < EPS) throw new Error(`${name} has a duplicate corner.`);
    const c = points[(i + 2) % points.length];
    if (onSegment(c, a, b) || onSegment(a, b, c))
      throw new Error(`${name} doubles back on an edge.`);
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      if (intersects(a, b, points[j], points[(j + 1) % points.length]))
        throw new Error(`${name} crosses itself.`);
    }
  }
}

export function validateLayout(layout) {
  if (
    !layout ||
    layout.version !== 1 ||
    typeof layout.name !== 'string' ||
    !Array.isArray(layout.strips) ||
    !Array.isArray(layout.sensors) ||
    !Array.isArray(layout.obstacles)
  )
    throw new Error('Invalid version 1 layout.');
  validatePolygon(layout.boundary, 'Floor');
  function boundariesIntersect(a, b) {
    return a.some((p, i) =>
      b.some((q, j) => intersects(p, a[(i + 1) % a.length], q, b[(j + 1) % b.length])),
    );
  }
  layout.obstacles.forEach((polygon, i) => {
    validatePolygon(polygon, `Obstacle ${i + 1}`);
    if (
      !polygon.every((p) => contains(p, layout.boundary)) ||
      boundariesIntersect(polygon, layout.boundary)
    )
      throw new Error(`Obstacle ${i + 1} must be fully inside the floor.`);
    for (const other of layout.obstacles.slice(0, i)) {
      if (
        boundariesIntersect(polygon, other) ||
        contains(polygon[0], other) ||
        contains(other[0], polygon)
      )
        throw new Error('Obstacles must not overlap.');
    }
  });
  const ids = new Set(),
    addresses = new Map();
  let total = 0;
  for (const strip of layout.strips) {
    if (
      !strip ||
      typeof strip.id !== 'string' ||
      ids.has(strip.id) ||
      typeof strip.name !== 'string' ||
      typeof strip.controller !== 'string' ||
      !strip.controller.trim() ||
      !Number.isInteger(strip.firstIndex) ||
      strip.firstIndex < 0 ||
      (strip.chunks !== undefined && !Array.isArray(strip.chunks))
    )
      throw new Error('Invalid strip configuration.');
    for (const chunk of stripChunks(strip)) {
      if (
        !chunk ||
        !Number.isInteger(chunk.count) ||
        chunk.count < 1 ||
        chunk.count > 10000 ||
        (chunk.addressStart !== undefined && (!Number.isInteger(chunk.addressStart) || chunk.addressStart < 0)) ||
        !Array.isArray(chunk.points) ||
        chunk.points.length < 2 ||
        !chunk.points.every(validPoint) ||
        pathLength(chunk.points) < EPS
      )
        throw new Error(`Invalid chunk in ${strip.name}.`);
    }
    const count = stripPixelCount(strip);
    ids.add(strip.id);
    total += count;
    if (total > 20000) throw new Error('LuminPath supports up to 20,000 pixels.');
    const ranges = addresses.get(strip.controller) || [];
    for (const [index, chunk] of stripChunks(strip).entries()) {
      const start = chunkStart(strip, index), end = start + chunk.count;
      if (end > 20000) throw new Error('Strip addresses exceed the 20,000 pixel limit.');
      if (ranges.some(([a, b]) => start < b && end > a))
        throw new Error(`Overlapping pixel addresses on ${strip.controller}.`);
      ranges.push([start, end]);
    }
    addresses.set(strip.controller, ranges);
  }
  for (const sensor of layout.sensors) {
    if (
      !sensor ||
      typeof sensor.id !== 'string' ||
      ids.has(sensor.id) ||
      typeof sensor.name !== 'string' ||
      !validPoint(sensor.position) ||
      !contains(sensor.position, layout.boundary) ||
      layout.obstacles.some((p) => contains(sensor.position, p))
    )
      throw new Error(
        `${sensor?.name || 'Sensor'} must be uniquely identified and inside the floor.`,
      );
    ids.add(sensor.id);
  }
  return layout;
}

export function samplePath(points, count) {
  const lengths = points.slice(1).map((p, i) => distance(p, points[i]));
  const total = lengths.reduce((a, b) => a + b, 0);
  let segment = 0,
    start = 0;
  return Array.from({ length: count }, (_, i) => {
    const along = ((i + 0.5) * total) / count;
    while (segment < lengths.length - 1 && along > start + lengths[segment])
      start += lengths[segment++];
    const fraction = lengths[segment] ? (along - start) / lengths[segment] : 0;
    const a = points[segment],
      b = points[segment + 1];
    return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
  });
}

class MinHeap {
  items = [];
  push(item) {
    const a = this.items;
    let i = a.length;
    a.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= item[0]) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = item;
  }
  pop() {
    const a = this.items,
      first = a[0],
      last = a.pop();
    if (a.length) {
      let i = 0;
      while (i * 2 + 1 < a.length) {
        let child = i * 2 + 1;
        if (child + 1 < a.length && a[child + 1][0] < a[child][0]) child++;
        if (last[0] <= a[child][0]) break;
        a[i] = a[child];
        i = child;
      }
      a[i] = last;
    }
    return first;
  }
}

function gridFor(layout, step) {
  const xs = layout.boundary.map((p) => p[0]),
    ys = layout.boundary.map((p) => p[1]);
  const left = Math.floor(Math.min(...xs) / step) * step - step;
  const top = Math.floor(Math.min(...ys) / step) * step - step;
  const width = Math.ceil((Math.max(...xs) - left) / step) + 1;
  const height = Math.ceil((Math.max(...ys) - top) / step) + 1;
  if (width * height > 400000)
    throw new Error('Floor plan is too large for the 5 cm distance grid.');
  const cells = new Uint8Array(width * height);
  const point = (i) => [
    left + ((i % width) + 0.5) * step,
    top + (Math.floor(i / width) + 0.5) * step,
  ];
  const walkable = (p) =>
    contains(p, layout.boundary) && !layout.obstacles.some((poly) => contains(p, poly));
  for (let i = 0; i < cells.length; i++) cells[i] = Number(walkable(point(i)));
  if (!cells.some(Boolean)) throw new Error('Floor plan has no walkable cells.');
  function nearest(p) {
    if (!walkable(p) && !contains(p, layout.boundary)) return -1;
    const x = Math.floor((p[0] - left) / step),
      y = Math.floor((p[1] - top) / step);
    let best = -1,
      bestDistance = step * 2.5;
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx,
          ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const i = ny * width + nx;
        if (cells[i]) {
          const d = distance(p, point(i));
          if (d < bestDistance) {
            best = i;
            bestDistance = d;
          }
        }
      }
    return best;
  }
  return { cells, width, height, point, nearest, step, left, top };
}

function distanceField(grid, source) {
  const { cells, width, height, step } = grid;
  const result = new Float64Array(cells.length).fill(Infinity);
  const heap = new MinHeap();
  result[source] = 0;
  heap.push([0, source]);
  while (heap.items.length) {
    const [cost, i] = heap.pop();
    if (cost !== result[i]) continue;
    const x = i % width,
      y = Math.floor(i / width);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height)
          continue;
        const next = i + dy * width + dx;
        if (!cells[next] || (dx && dy && (!cells[i + dx] || !cells[i + dy * width]))) continue;
        const value = cost + step * (dx && dy ? Math.SQRT2 : 1);
        if (value < result[next]) {
          result[next] = value;
          heap.push([value, next]);
        }
      }
  }
  return result;
}

export function compileLayout(layout, step = 0.05) {
  validateLayout(layout);
  const grid = gridFor(layout, step);
  const pixels = [];
  for (const strip of layout.strips) {
    const count = stripPixelCount(strip);
    let index = 0;
    for (const [chunkIndex, chunk] of stripChunks(strip).entries()) {
      const length = pathLength(chunk.points);
      const samples = samplePath(chunk.points, Math.max(2, Math.ceil(length / (step / 2))));
      if (
        samples.some(
          (p) =>
            !contains(p, layout.boundary) ||
            layout.obstacles.some((poly) => contains(p, poly) && !onBoundary(p, poly)),
        )
      )
        throw new Error(
          `${strip.name} chunk ${chunkIndex + 1} must follow the walkable floor or its boundary.`,
        );
      let chunkPixel = 0;
      for (const position of samplePath(chunk.points, chunk.count)) {
        const cell = grid.nearest(position);
        if (cell < 0) throw new Error(`${strip.name} has an unmapped pixel.`);
        pixels.push({
          position,
          cell,
          stripId: strip.id,
          chunkIndex,
          stripIndex: index,
          stripCount: count,
          spacing: length / chunk.count,
          controller: strip.controller,
          address: chunkStart(strip, chunkIndex) + (strip.reversed ? chunk.count - 1 - chunkPixel : chunkPixel),
        });
        index++;
        chunkPixel++;
      }
    }
  }
  const fields = new Map();
  const distances = new Map();
  const nearestLedDistances = new Map();
  for (const sensor of layout.sensors) {
    const cell = grid.nearest(sensor.position);
    if (cell < 0) throw new Error(`${sensor.name} cannot be mapped to the floor.`);
    const field = distanceField(grid, cell);
    fields.set(sensor.id, field);
    const pixelDistances = Float64Array.from(pixels, (p) => field[p.cell]);
    distances.set(sensor.id, pixelDistances);
    const nearest = pixelDistances.reduce((min, value) => Math.min(min, value), Infinity);
    nearestLedDistances.set(sensor.id, Number.isFinite(nearest) ? nearest : 0);
  }
  const area = grid.cells.reduce((sum, value) => sum + value, 0) * step ** 2;
  return { grid, pixels, fields, distances, nearestLedDistances, area };
}

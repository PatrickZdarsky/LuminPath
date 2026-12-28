import { exampleLayout, defaultSettings } from './example.js';
import {
  compileLayout,
  pathLength,
  polygonArea,
  distance,
  stripChunks,
  chunkStart,
  stripPixelCount,
  stripLength,
} from './geometry.js';
import { HardwareClient, api, assignedControllers } from './hardware.js';
import { HAUI } from './ha-ui.js';
import { defaultProfiles, profileFor } from './profiles.js';
import { colorPicker, profileOptions, setupProfiles } from './profile-ui.js';
import {
  resizeEdge,
  splitEdge,
  addStep,
  removeCorner,
  removeStep,
  remapWallPoint,
} from './layout-edit.js';

const $ = (id) => document.getElementById(id);
const svg = $('plan');
const NS = 'http://www.w3.org/2000/svg';
const STORAGE = 'luminpath-v1';
const clone = (value) => structuredClone(value);
const round = (value) => Math.round(value * 100) / 100;
const eventClock = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
  hourCycle: 'h23',
});
const uid = (prefix) => `${prefix}-${crypto.randomUUID?.() || Math.random().toString(36).slice(2)}`;
const svgNode = (tag, attrs = {}) => {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};
const pointString = (points) => points.map((p) => p.join(',')).join(' ');
const pathString = (points, close = false) =>
  points.length ? `M ${points.map((p) => p.join(' ')).join(' L ')}${close ? ' Z' : ''}` : '';

function validatedSettings(candidate) {
  const result = { ...defaultSettings };
  for (const [key, fallback] of Object.entries(defaultSettings)) {
    const value = candidate?.[key];
    if (typeof value !== typeof fallback) continue;
    if (typeof value === 'number') {
      const input = $(key);
      if (
        !Number.isFinite(value) ||
        (input && (value < Number(input.min) || value > Number(input.max)))
      )
        continue;
      if (key === 'motionDuration' && (value < 0 || value > 60)) continue;
    }
    if (key === 'color' && !/^#[0-9a-f]{6}$/i.test(value)) continue;
    if (key === 'effect' && !['flood', 'ripple'].includes(value)) continue;
    result[key] = value;
  }
  return result;
}

let layout = clone(exampleLayout),
  settings = { ...defaultSettings };
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE) || 'null');
  if (saved?.layout) {
    compileLayout(saved.layout);
    layout = saved.layout;
  }
  if (saved?.settings) settings = validatedSettings(saved.settings);
} catch {
  /* Start from the known example when storage is corrupt or unavailable. */
}
let serverDraft = false;
try {
  const saved = await api('/api/layout/get', {});
  serverDraft = saved.serverSide;
  if (saved.draft) {
    compileLayout(saved.draft.layout);
    layout = saved.draft.layout;
    settings = validatedSettings(saved.draft.settings);
  }
} catch {
  /* The standalone editor can still use its browser storage. */
}
let compiled = compileLayout(layout),
  valid = true;
let mode = 'live',
  tool = 'select',
  selection = null,
  selectedEdge = null,
  selectedVertex = null,
  selectedChunk = 0,
  chunkTarget = null,
  draft = [],
  draftLength = null,
  hover = null,
  drag = null;
let showMap = false,
  mapSource = layout.sensors[0]?.id;
let view = { x: 0, y: 0, w: 10, h: 10 },
  fittedWidth = 10;
let editingPlan = null,
  eventLog = [],
  profiles = defaultProfiles,
  selectedProfile = profileFor(profiles, settings);
const lightColor = colorPicker($('light-color'), (color) => {
  settings.color = color;
  selectedProfile = 'custom';
  syncSettings();
});
const pixelLayer = $('pixel-layer');
const pixelPaths = [];
function pixelPath(index) {
  if (!pixelPaths[index]) {
    const path = svgNode('path', {
      fill: 'none',
      'stroke-width': '.045',
      'stroke-linecap': 'round',
      class: 'pixel-glow',
    });
    pixelPaths.push(path);
    pixelLayer.append(path);
  }
  return pixelPaths[index];
}

function message(text, isError = true) {
  const el = $('canvas-message');
  el.textContent = text;
  el.hidden = !text;
  el.style.borderColor = isError ? '#a87b53' : '#63886e';
  el.style.background = isError ? '#402d20' : '#213b2e';
}
function showNote() {
  const notes = {
    select: 'Select a wall or corner • click a dimension to set its length • Shift + drag to pan',
    boundary: 'Click floor corners • Finish to close the polygon',
    obstacle: 'Click obstacle corners • Finish to close the polygon',
    strip: 'Click along the ceiling path • Finish to add the strip',
    chunk: 'Draw from the new chunk’s data input to its output • Finish to connect it by wire',
    sensor: 'Click inside the floor to place a motion sensor',
  };
  $('canvas-note').hidden = mode === 'edit' && tool === 'select';
  const liveNote = hardware.active
    ? 'Live controller output'
    : 'Start automation in Home Assistant';
  $('canvas-note').innerHTML =
    `<span class="status-dot"></span> ${mode === 'live' ? liveNote : notes[tool]}`;
}
function setView() {
  svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
  $('zoom-label').textContent = `${Math.round((fittedWidth / view.w) * 100)}%`;
  const scale = Math.min(svg.clientWidth / view.w, svg.clientHeight / view.h);
  $('scale').style.width = `${scale}px`;
}
function fit() {
  const points = [
    ...layout.boundary,
    ...layout.strips.flatMap((s) => stripChunks(s).flatMap((chunk) => chunk.points)),
    ...layout.sensors.map((s) => s.position),
  ];
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x = Math.min(...xs),
    y = Math.min(...ys),
    w = Math.max(...xs) - x,
    h = Math.max(...ys) - y;
  const aspect = svg.clientWidth / Math.max(1, svg.clientHeight);
  const height = Math.max(h + 1.4, (w + 1.4) / aspect, 2);
  const width = height * aspect;
  view = { x: x + w / 2 - width / 2, y: y + h / 2 - height / 2, w: width, h: height };
  fittedWidth = width;
  setView();
}
function zoom(factor, point = [view.x + view.w / 2, view.y + view.h / 2]) {
  const w = Math.max(fittedWidth / 10, Math.min(fittedWidth * 6, view.w * factor));
  factor = w / view.w;
  view = {
    x: point[0] - (point[0] - view.x) * factor,
    y: point[1] - (point[1] - view.y) * factor,
    w,
    h: view.h * factor,
  };
  setView();
}
function world(event) {
  const p = svg.createSVGPoint();
  p.x = event.clientX;
  p.y = event.clientY;
  const result = p.matrixTransform(svg.getScreenCTM().inverse());
  return [result.x, result.y];
}
function snap(p) {
  return p.map((value) => Math.round(value * 10) / 10);
}
function drawPoint(p) {
  const point = snap(p),
    last = draft.at(-1);
  if (!last) return point;
  if ($('orthogonal').checked) {
    if (Math.abs(point[0] - last[0]) > Math.abs(point[1] - last[1])) point[1] = last[1];
    else point[0] = last[0];
  }
  const length = distance(last, point);
  if (draftLength !== null && length > 0.001)
    return point.map(
      (value, i) =>
        Math.round((last[i] + ((value - last[i]) * draftLength) / length) * 1000000) / 1000000,
    );
  return point;
}
function chosen(type, id) {
  return selection?.type === type && selection.id === id;
}
function setSelection(type, id, chunk = 0) {
  selection = { type, id };
  selectedChunk = chunk;
  selectedEdge = null;
  selectedVertex = null;
  if (type === 'sensor') {
    mapSource = id;
    if (showMap) drawHeat();
  }
  drawObjects();
  renderLists();
  renderInspector();
}
function objectRow(type, id, name, subtitle, icon) {
  const button = document.createElement('button');
  button.className = `object${chosen(type, id) ? ' selected' : ''}`;
  button.dataset.object = id;
  const symbol = document.createElement('span');
  symbol.className = 'object-icon';
  symbol.textContent = icon;
  const info = document.createElement('span');
  info.className = 'object-info';
  const title = document.createElement('strong');
  title.textContent = name;
  const sub = document.createElement('small');
  sub.textContent = subtitle;
  info.append(title, sub);
  button.append(symbol, info);
  if (type === 'sensor') {
    const dot = document.createElement('span');
    dot.className = 'activity-dot';
    dot.dataset.activity = id;
    button.append(dot);
  }
  button.addEventListener('click', () => {
    if (mode === 'live' && type === 'sensor') {
      mapSource = id;
      if (showMap) drawHeat();
    } else {
      if (mode !== 'edit' && !setMode('edit')) return;
      if (tool !== 'select') setTool('select');
      setSelection(type, id);
    }
  });
  return button;
}
function renderLists() {
  $('geometry-list').replaceChildren(
    objectRow('boundary', 'floor', 'Walkable floor', `${layout.boundary.length} corners`, '▱'),
    ...layout.obstacles.map((p, i) =>
      objectRow('obstacle', i, `Obstacle ${i + 1}`, `${p.length} corners`, '▧'),
    ),
  );
  $('controller-list').replaceChildren(
    ...assignedControllers(layout).map((controller) => {
      const count = layout.strips.filter((s) => s.controller === controller.id).length;
      const protocol = { virtual: 'Virtual', ddp: 'WLED', esphome: 'ESPHome' }[controller.type];
      return objectRow(
        'controller',
        controller.id,
        controller.id,
        `${protocol} · ${count} strip${count === 1 ? '' : 's'}`,
        '▣',
      );
    }),
  );
  $('strip-list').replaceChildren(
    ...layout.strips.map((s) =>
      objectRow(
        'strip',
        s.id,
        s.name,
        `${s.controller} · ${stripPixelCount(s).toLocaleString()} pixels · ${stripLength(s).toFixed(1)} m${s.chunks?.length ? ` · ${stripChunks(s).length} chunks` : ''}`,
        '━',
      ),
    ),
  );
  $('sensor-list').replaceChildren(
    ...layout.sensors.map((s) =>
      objectRow('sensor', s.id, s.name, s.entity || 'Motion input', '⊙'),
    ),
  );
  $('project-name').textContent = layout.name;
  $('area').textContent =
    `${(polygonArea(layout.boundary) - layout.obstacles.reduce((a, p) => a + polygonArea(p), 0)).toFixed(1)} m²`;
  $('pixel-count').textContent = layout.strips
    .reduce((a, s) => a + stripPixelCount(s), 0)
    .toLocaleString();
  $('shape-count').textContent = `${1 + layout.obstacles.length}`;
}
function drawObjects() {
  const floorLayer = $('floor-layer');
  floorLayer.replaceChildren();
  const floor = svgNode('polygon', {
    points: pointString(layout.boundary),
    class: `floor-shape${chosen('boundary', 'floor') ? ' selected' : ''}`,
    'data-type': 'boundary',
    'data-id': 'floor',
  });
  floorLayer.append(floor);
  for (const [i, points] of layout.obstacles.entries())
    floorLayer.append(
      svgNode('polygon', {
        points: pointString(points),
        class: 'obstacle-shape',
        'data-type': 'obstacle',
        'data-id': i,
      }),
    );
  const strips = $('strip-layer');
  strips.replaceChildren();
  for (const s of layout.strips) {
    const chunks = stripChunks(s);
    for (const [index, chunk] of chunks.entries()) {
      const d = pathString(chunk.points),
        selected = chosen('strip', s.id) || chosen('controller', s.controller);
      if (index > 0) {
        const a = chunks[index - 1].points.at(-1),
          b = chunk.points[0];
        strips.append(
          svgNode('path', { d: pathString([a, b]), class: 'wire-gap', 'pointer-events': 'none' }),
        );
        if (mode === 'edit') {
          const label = svgNode('text', {
            x: (a[0] + b[0]) / 2,
            y: (a[1] + b[1]) / 2 - 0.1,
            class: 'wire-label',
            'text-anchor': 'middle',
          });
          label.textContent = `Gap ${distance(a, b).toFixed(2)} m`;
          strips.append(label);
        }
      }
      strips.append(
        svgNode('path', {
          d,
          class: `strip-path${selected ? ' selected' : ''}`,
          'pointer-events': 'none',
        }),
      );
      strips.append(
        svgNode('path', {
          d,
          class: 'strip-hit',
          'data-type': 'strip',
          'data-id': s.id,
          'data-chunk': index,
        }),
      );
      if (mode === 'edit') {
        for (let i = 0; i < chunk.points.length - 1; i++) {
          const a = chunk.points[i],
            b = chunk.points[i + 1],
            length = distance(a, b);
          if (length < 0.2) continue;
          const mid = a.map((v, k) => (v + b[k]) / 2);
          const direction =
            (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI + (s.reversed ? 180 : 0);
          strips.append(
            svgNode('path', {
              d: 'M-.07 -.055 L.055 0 -.07 .055',
              transform: `translate(${mid.join(' ')}) rotate(${direction})`,
              class: 'data-arrow',
              'pointer-events': 'none',
            }),
          );
        }
      }
    }
    if (mode === 'edit') {
      const first = s.reversed ? chunks.at(-1).points.at(-1) : chunks[0].points[0];
      strips.append(
        svgNode('circle', {
          cx: first[0],
          cy: first[1],
          r: '.065',
          fill: '#b2e8c1',
          'pointer-events': 'none',
        }),
      );
      const label = svgNode('text', {
        x: first[0] + 0.09,
        y: first[1] - 0.13,
        class: 'wire-label',
      });
      label.textContent = `IN #${s.firstIndex}`;
      strips.append(label);
    }
  }
  const sensors = $('sensor-layer');
  sensors.replaceChildren();
  for (const [i, sensor] of layout.sensors.entries()) {
    const [x, y] = sensor.position;
    const g = svgNode('g', {
      transform: `translate(${x} ${y})`,
      class: `sensor-marker${chosen('sensor', sensor.id) ? ' selected' : ''}`,
      'data-sensor-marker': sensor.id,
    });
    g.append(svgNode('circle', { r: '.32', class: 'sensor-ring' }));
    g.append(svgNode('circle', { r: '.15', class: 'sensor-body' }));
    g.append(svgNode('circle', { r: '.052', class: 'sensor-core' }));
    const label = svgNode('text', { x: '.21', y: '.045', class: 'sensor-label' });
    label.textContent = `${i + 1}  ${sensor.name}`;
    g.append(label);
    g.append(
      svgNode('circle', {
        r: '.23',
        fill: 'transparent',
        class: 'sensor-hit',
        'data-type': 'sensor',
        'data-id': sensor.id,
        tabindex: '0',
        role: 'button',
        'aria-label': `Select ${sensor.name}`,
      }),
    );
    sensors.append(g);
  }
  drawHandles();
}
function selectedPoints() {
  if (selection?.type === 'boundary') return layout.boundary;
  if (selection?.type === 'obstacle') return layout.obstacles[selection.id];
  if (selection?.type === 'strip') {
    const strip = layout.strips.find((s) => s.id === selection.id);
    return strip && stripChunks(strip)[selectedChunk]?.points;
  }
  return null;
}
function replaceSelectedPoints(points, followWalls = false) {
  const previous = selectedPoints();
  if (selection.type === 'boundary') {
    if (followWalls)
      for (const strip of layout.strips) {
        for (const chunk of stripChunks(strip))
          chunk.points = chunk.points.map((point) => remapWallPoint(point, previous, points));
      }
    layout.boundary = points;
  } else if (selection.type === 'obstacle') layout.obstacles[selection.id] = points;
  else
    stripChunks(layout.strips.find((strip) => strip.id === selection.id))[selectedChunk].points =
      points;
}
function changeCorners(operation) {
  try {
    const points = selectedPoints();
    if (!points) throw new Error('Select a floor, obstacle or strip first.');
    const closed = selection.type !== 'strip';
    if (operation === 'split' || operation === 'step' || operation === 'recess') {
      if (selectedEdge === null) throw new Error('Select an edge or click its dimension first.');
      const index = selectedEdge;
      const next =
        operation === 'split'
          ? splitEdge(points, index)
          : addStep(points, index, operation === 'step');
      replaceSelectedPoints(next);
      selectedVertex = index + 1;
      selectedEdge = null;
    } else {
      if (selectedVertex === null) throw new Error('Select a corner first.');
      replaceSelectedPoints(
        operation === 'remove-step'
          ? removeStep(points, selectedVertex)
          : removeCorner(points, selectedVertex, closed, $('orthogonal').checked),
      );
      selectedVertex = null;
      selectedEdge = null;
    }
    compileCurrent();
  } catch (error) {
    message(error.message);
  }
}
function selectEdge(index, focus = false) {
  selectedEdge = index;
  selectedVertex = null;
  drawHandles();
  renderInspector();
  if (focus) {
    const input = $('edge-length');
    input?.focus();
    input?.select();
  }
}
function drawDimensions(layer, points, closed) {
  if (!$('dimensions').checked) return;
  const winding = closed
    ? Math.sign(
        points.reduce((sum, p, i) => {
          const q = points[(i + 1) % points.length];
          return sum + p[0] * q[1] - p[1] * q[0];
        }, 0),
      )
    : 1;
  for (let i = 0; i < (closed ? points.length : points.length - 1); i++) {
    const a = points[i],
      b = points[(i + 1) % points.length],
      length = distance(a, b);
    if (length < 0.001) continue;
    const offset = [
      ((b[1] - a[1]) / length) * 0.25 * winding,
      (-(b[0] - a[0]) / length) * 0.25 * winding,
    ];
    const p = a.map((v, k) => v + offset[k]),
      q = b.map((v, k) => v + offset[k]);
    const mid = p.map((v, k) => (v + q[k]) / 2);
    const group = svgNode('g', {
      class: `dimension${i === selectedEdge ? ' selected' : ''}`,
      'data-dimension': i,
      role: 'button',
      tabindex: '0',
      'aria-label': `Set edge ${i + 1} length, ${length.toFixed(2)} meters`,
    });
    group.append(
      svgNode('path', {
        d: `M${a.join(' ')}L${p.join(' ')}L${q.join(' ')}L${b.join(' ')}`,
        class: 'dimension-line',
      }),
    );
    const label = svgNode('text', {
      x: mid[0],
      y: mid[1],
      class: 'dimension-label',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
    });
    label.textContent = `${length.toFixed(2)} m`;
    group.append(label);
    layer.append(group);
  }
}
function drawHandles() {
  const layer = $('edit-layer');
  layer.replaceChildren();
  $('add-corner').disabled = true;
  $('remove-corner').disabled = true;
  if (mode !== 'edit') return;
  if (tool !== 'select') {
    const points = hover && draft.length ? [...draft, hover] : draft;
    layer.append(svgNode('path', { d: pathString(points), class: 'draw-line' }));
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      if (distance(a, b) < 0.01) continue;
      const label = svgNode('text', {
        x: (a[0] + b[0]) / 2,
        y: (a[1] + b[1]) / 2 - 0.11,
        class: 'dimension-label',
        'text-anchor': 'middle',
        'pointer-events': 'none',
      });
      label.textContent = `${distance(a, b).toFixed(2)} m`;
      layer.append(label);
    }
    for (const p of draft)
      layer.append(svgNode('circle', { cx: p[0], cy: p[1], r: '.065', class: 'draft-point' }));
    return;
  }
  const points = selectedPoints();
  $('add-corner').disabled = !points || selectedEdge === null;
  $('remove-corner').disabled = !points || selectedVertex === null;
  if (!points) return;
  const closed = selection.type !== 'strip';
  drawDimensions(layer, points, closed);
  for (let i = 0; i < (closed ? points.length : points.length - 1); i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    layer.append(
      svgNode('path', {
        d: pathString([a, b]),
        class: `edge-handle${selectedEdge === i ? ' selected' : ''}`,
        'data-edge': i,
      }),
    );
  }
  points.forEach((p, i) =>
    layer.append(
      svgNode('rect', {
        x: p[0] - 0.058,
        y: p[1] - 0.058,
        width: '.116',
        height: '.116',
        rx: '.015',
        class: `edit-handle${selectedVertex === i ? ' selected' : ''}`,
        'data-vertex': i,
      }),
    ),
  );
}
function drawHeat() {
  const layer = $('heat-layer');
  layer.replaceChildren();
  $('heat-legend').hidden = !showMap || !valid;
  if (!showMap || !valid) return;
  const values = compiled.fields.get(mapSource);
  if (!values) return;
  let max = 0;
  for (const value of values) if (Number.isFinite(value)) max = Math.max(max, value);
  const colors = [
    '#82e3b2',
    '#67cda9',
    '#4bb4a2',
    '#379b9a',
    '#318491',
    '#386f8c',
    '#405d83',
    '#4b4c7b',
  ];
  const buckets = colors.map(() => []),
    { width, step, left, top } = compiled.grid;
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) continue;
    const bin = Math.min(
      colors.length - 1,
      Math.floor((values[i] / Math.max(max, 1)) * colors.length),
    );
    buckets[bin].push(
      `M${(left + (i % width) * step).toFixed(3)} ${(top + Math.floor(i / width) * step).toFixed(3)}h${step}v${step}h-${step}z`,
    );
  }
  buckets.forEach((bucket, i) =>
    layer.append(
      svgNode('path', {
        d: bucket.join(''),
        fill: colors[i],
        opacity: '.42',
        'pointer-events': 'none',
      }),
    ),
  );
}
function compileCurrent(reset = true) {
  try {
    compiled = compileLayout(layout);
    valid = true;
    if (!compiled.fields.has(mapSource)) mapSource = layout.sensors[0]?.id;
    message('');
    if (reset && !hardware.active) clearLive();
  } catch (error) {
    valid = false;
    message(error.message);
    clearPixels();
  }
  renderLists();
  drawObjects();
  drawHeat();
  renderInspector();
  return valid;
}
function clearPixels() {
  pixelPaths.forEach((p) => p.setAttribute('d', ''));
}
function setMode(next) {
  if (next === mode) return true;
  if (next === 'edit' && hardware.active) hardware.endLocal();
  if (next === 'live' && !compileCurrent(false)) return false;
  mode = next;
  $('live-tab').classList.toggle('active', mode === 'live');
  $('edit-tab').classList.toggle('active', mode === 'edit');
  $('edit-tools').hidden = mode !== 'edit';
  $('effect-settings').hidden = mode === 'edit';
  $('edit-inspector').hidden = mode !== 'edit';
  if (mode === 'edit') {
    clearLive();
    setTool('select');
    if (!selectedPoints()) selection = { type: 'boundary', id: 'floor' };
  } else {
    selection = null;
    selectedEdge = null;
    selectedVertex = null;
    setTool('select');
  }
  drawObjects();
  renderLists();
  renderInspector();
  showNote();
  if (mode === 'live') void haUI.refresh();
  return true;
}
function setTool(next) {
  tool = next;
  draft = [];
  draftLength = null;
  hover = null;
  for (const button of document.querySelectorAll('#edit-tools [data-tool]'))
    button.classList.toggle('active', button.dataset.tool === tool);
  $('finish-draw').hidden = !['boundary', 'obstacle', 'strip', 'chunk'].includes(tool);
  $('cancel-draw').hidden = tool === 'select';
  svg.classList.toggle('plan-edit', tool !== 'select');
  if (tool !== 'select') {
    selection = null;
    selectedEdge = null;
    selectedVertex = null;
  }
  drawObjects();
  renderLists();
  renderInspector();
  showNote();
}
function nextControllerName() {
  const names = new Set(assignedControllers(layout).map((c) => c.id));
  let index = 1;
  while (names.has(`Virtual ${index}`)) index++;
  return `Virtual ${index}`;
}
$('add-controller').onclick = () => {
  if (mode !== 'edit') setMode('edit');
  if (tool !== 'select') setTool('select');
  const id = nextControllerName();
  (layout.controllers ||= []).push({ id, type: 'virtual' });
  setSelection('controller', id);
  const name = $('controller-name');
  name.focus();
  name.select();
};
function finishDraw() {
  if (!['boundary', 'obstacle', 'strip', 'chunk'].includes(tool)) return;
  const points = clone(draft),
    closed = tool !== 'strip' && tool !== 'chunk';
  if (closed && $('orthogonal').checked && points.length >= 3) {
    const first = points[0],
      last = points.at(-1);
    if (first[0] !== last[0] && first[1] !== last[1]) points.push([first[0], last[1]]);
  }
  if (closed && points.length > 1 && distance(points[0], points.at(-1)) < 0.001) points.pop();
  if (points.length < (closed ? 3 : 2)) {
    message('Add more corners before finishing.');
    return;
  }
  if (tool === 'boundary') {
    layout.boundary = points;
    selection = { type: 'boundary', id: 'floor' };
  }
  if (tool === 'obstacle') {
    layout.obstacles.push(points);
    selection = { type: 'obstacle', id: layout.obstacles.length - 1 };
  }
  if (tool === 'strip') {
    const id = uid('strip'),
      count = Math.max(1, Math.round(pathLength(points) * 60));
    layout.strips.push({
      id,
      name: `Strip ${layout.strips.length + 1}`,
      controller: nextControllerName(),
      firstIndex: 0,
      count,
      reversed: false,
      points,
    });
    selection = { type: 'strip', id };
    selectedChunk = 0;
  }
  if (tool === 'chunk') {
    const strip = layout.strips.find((s) => s.id === chunkTarget);
    if (!strip) return;
    strip.chunks ||= [];
    const count = Math.max(1, Math.round(pathLength(points) * 60));
    if (strip.reversed) {
      strip.chunks.unshift({ points: strip.points, count: strip.count, ...(strip.addressStart !== undefined ? { addressStart: strip.addressStart } : {}) });
      delete strip.addressStart;
      strip.points = points.reverse();
      strip.count = count;
      selectedChunk = 0;
    } else {
      strip.chunks.push({ points, count });
      selectedChunk = strip.chunks.length;
    }
    selection = { type: 'strip', id: strip.id };
  }
  setTool('select');
  compileCurrent();
}
function deleteSelected() {
  if (selection?.type === 'strip')
    layout.strips = layout.strips.filter((s) => s.id !== selection.id);
  if (selection?.type === 'sensor')
    layout.sensors = layout.sensors.filter((s) => s.id !== selection.id);
  if (selection?.type === 'obstacle') layout.obstacles.splice(selection.id, 1);
  selection = null;
  compileCurrent();
}
function field(label, value, onChange, options = {}) {
  const wrapper = document.createElement('label');
  wrapper.className = 'field';
  const title = document.createElement('span');
  title.textContent = label;
  const input = document.createElement(options.multiline ? 'textarea' : 'input');
  if (options.multiline) {
    input.rows = 6;
    input.className = 'coordinates';
  } else input.type = options.type || 'text';
  input.value = value;
  if (options.min !== undefined) input.min = options.min;
  if (options.step !== undefined) input.step = options.step;
  input.addEventListener('change', () => {
    try {
      onChange(input.type === 'number' ? input.valueAsNumber : input.value);
      compileCurrent();
    } catch (error) {
      message(error.message);
    }
  });
  wrapper.append(title, input);
  return wrapper;
}
function info(text) {
  const p = document.createElement('p');
  p.className = 'inspector-help';
  p.textContent = text;
  return p;
}
function action(text, fn, className = '') {
  const button = document.createElement('button');
  button.textContent = text;
  button.className = className;
  button.addEventListener('click', fn);
  return button;
}
function coordinates(points, change) {
  return field(
    'Corner coordinates (x, y in meters)',
    points.map((p) => p.join(', ')).join('\n'),
    (value) => {
      const coords = value
        .trim()
        .split('\n')
        .map((line) => line.split(',').map((part) => Number(part.trim())));
      if (!coords.every((p) => p.length === 2 && p.every(Number.isFinite)))
        throw new Error('Enter one x, y coordinate pair per line.');
      change(coords);
    },
    { multiline: true },
  );
}
function renderInspector() {
  $('inspector-eyebrow').textContent = mode === 'edit' ? 'LAYOUT EDITOR' : 'LIVE OUTPUT';
  $('inspector-title').textContent = mode === 'edit' ? 'Inspector' : 'Effect settings';
  const panel = $('edit-inspector');
  panel.replaceChildren();
  if (mode !== 'edit') return;
  if (tool !== 'select') {
    panel.append(
      info(
        'Click points on the grid. The 90° snap keeps new segments horizontal or vertical. Turn it off for free-angle shapes. Use Finish or Enter to complete the path.',
      ),
    );
    if (tool !== 'sensor') {
      const label = document.createElement('label');
      label.className = 'field';
      const title = document.createElement('span');
      title.textContent = 'Next segment length (m)';
      const input = document.createElement('input');
      input.type = 'number';
      input.id = 'draft-length';
      input.min = 0.05;
      input.step = 0.001;
      input.placeholder = 'Optional exact length';
      if (draftLength !== null) input.value = draftLength;
      input.addEventListener('input', () => {
        draftLength =
          input.valueAsNumber >= 0.05 && Number.isFinite(input.valueAsNumber)
            ? input.valueAsNumber
            : null;
      });
      label.append(title, input);
      panel.append(
        label,
        info(
          'Set a length, then click in the desired direction from the last corner. Leave blank to draw freely. The value resets after each segment.',
        ),
      );
    }
    return;
  }
  const buttons = document.createElement('div');
  buttons.className = 'inspector-buttons';
  const points = selectedPoints();
  if (points && selectedEdge !== null && selectedEdge < points.length) {
    const closed = selection.type !== 'strip';
    const length = distance(points[selectedEdge], points[(selectedEdge + 1) % points.length]);
    const lengthField = field(
      `Edge ${selectedEdge + 1} length (m)`,
      length.toFixed(3),
      (value) => {
        replaceSelectedPoints(
          resizeEdge(points, selectedEdge, value, closed, $('orthogonal').checked),
          true,
        );
      },
      { type: 'number', min: 0.05, step: 0.001 },
    );
    lengthField.querySelector('input').id = 'edge-length';
    const edgeActions = document.createElement('div');
    edgeActions.className = 'inspector-buttons';
    edgeActions.append(action('Add corner', () => changeCorners('split')));
    if (closed)
      edgeActions.append(
        action('Add extension', () => changeCorners('step')),
        action('Add recess', () => changeCorners('recess')),
      );
    panel.append(
      lengthField,
      info(
        'The first endpoint stays fixed. With 90° snap, the adjoining perpendicular edge moves to preserve its angle.',
      ),
      edgeActions,
    );
  } else if (points && selectedVertex !== null) {
    const cornerActions = document.createElement('div');
    cornerActions.className = 'inspector-buttons';
    cornerActions.append(action('Remove corner', () => changeCorners('remove'), 'danger'));
    if (selection.type !== 'strip')
      cornerActions.append(action('Remove step', () => changeCorners('remove-step')));
    panel.append(
      info(
        `Corner ${selectedVertex + 1} · ${points[selectedVertex].map((v) => v.toFixed(2)).join(', ')} m. With 90° snap, removing a bend may also remove its adjacent bend.`,
      ),
      cornerActions,
    );
  }
  if (!selection || selection.type === 'boundary') {
    panel.append(
      field('Layout name', layout.name, (value) => (layout.name = value)),
      info(
        'Move an edge to adjust a straight wall, or drag individual corners. Draw a new floor polygon to create any hallway shape.',
      ),
      coordinates(layout.boundary, (value) => (layout.boundary = value)),
    );
    buttons.append(
      action('Draw new floor', () => setTool('boundary')),
      action('New empty plan', () => {
        if (!confirm('Replace the current draft with an empty rectangular plan?')) return;
        layout = {
          version: 1,
          name: 'New floor plan',
          boundary: [
            [1, 1],
            [7, 1],
            [7, 5],
            [1, 5],
          ],
          obstacles: [],
          strips: [],
          sensors: [],
        };
        selection = { type: 'boundary', id: 'floor' };
        selectedEdge = null;
        selectedVertex = null;
        compileCurrent();
        fit();
      }),
    );
  } else if (selection.type === 'controller') {
    const controller = assignedControllers(layout).find((c) => c.id === selection.id);
    if (!controller) return;
    $('inspector-title').textContent = controller.id;
    const list = document.createElement('div');
    list.className = 'object-list';
    for (const strip of layout.strips.filter((s) => s.controller === controller.id)) {
      list.append(
        objectRow(
          'strip',
          strip.id,
          strip.name,
          `${stripPixelCount(strip)} pixels · ${stripLength(strip).toFixed(1)} m`,
          '━',
        ),
      );
    }
    const card = hardware.controllerCard(controller, true);
    const name = document.createElement('input');
    name.id = 'controller-name';
    name.value = controller.id;
    const label = document.createElement('label');
    label.className = 'field';
    label.append('Controller name', name);
    const save = () => {
      try {
        const id = name.value.trim();
        if (!id || assignedControllers(layout).some((c) => c.id !== controller.id && c.id === id))
          throw new Error('Enter a unique controller name.');
        const config = hardware.read(card);
        config.id = id;
        const configs = (layout.controllers ||= []);
        const index = configs.findIndex((c) => c.id === controller.id);
        if (index < 0) configs.push(config);
        else configs[index] = config;
        for (const strip of layout.strips)
          if (strip.controller === controller.id) strip.controller = id;
        selection.id = id;
        compileCurrent();
      } catch (error) {
        message(error.message);
      }
    };
    name.onkeydown = (event) => {
      if (event.key === 'Enter') save();
    };
    panel.append(label, card.card, action('Apply controller', save), list);
    if (!list.children.length) {
      buttons.append(
        action(
          'Remove controller',
          () => {
            layout.controllers = layout.controllers.filter((c) => c.id !== controller.id);
            selection = null;
            compileCurrent();
          },
          'danger',
        ),
      );
    }
  } else if (selection.type === 'strip') {
    const s = layout.strips.find((s) => s.id === selection.id);
    if (!s) return;
    const chunks = stripChunks(s),
      chunk = chunks[selectedChunk] || chunks[0];
    const choose = document.createElement('label');
    choose.className = 'field';
    const heading = document.createElement('span');
    heading.textContent = 'Illuminated chunk';
    const picker = document.createElement('select');
    picker.id = 'chunk-select';
    chunks.forEach((part, index) => {
      const option = document.createElement('option');
      option.value = index;
      option.textContent = `Chunk ${index + 1} · ${part.count} pixels`;
      picker.append(option);
    });
    picker.value = selectedChunk;
    picker.onchange = () => setSelection('strip', s.id, Number(picker.value));
    choose.append(heading, picker);
    const total = stripPixelCount(s);
    const first = chunkStart(s, selectedChunk);
    const controllerField = document.createElement('label');
    controllerField.className = 'field';
    const controllerSelect = document.createElement('select');
    controllerSelect.id = 'strip-controller';
    for (const c of assignedControllers(layout)) controllerSelect.add(new Option(c.id, c.id));
    controllerSelect.value = s.controller;
    controllerSelect.onchange = () => {
      s.controller = controllerSelect.value;
      compileCurrent();
    };
    controllerField.append('Controller', controllerSelect);
    panel.append(
      field('Strip name', s.name, (v) => (s.name = v)),
      controllerField,
      field('First LED index', s.firstIndex, (v) => (s.firstIndex = v), {
        type: 'number',
        min: 0,
        step: 1,
      }),
      info(
        `Data direction: ${s.reversed ? 'reversed' : 'forward'} · ${total} pixels across ${chunks.length} chunk${chunks.length === 1 ? '' : 's'}. Arrows show DIN → DOUT.`,
      ),
      action(s.reversed ? 'Use forward data direction' : 'Reverse data direction', () => {
        s.reversed = !s.reversed;
        compileCurrent();
      }),
      choose,
      field('Chunk pixels', chunk.count, (v) => (chunk.count = v), {
        type: 'number',
        min: 1,
        step: 1,
      }),
      field('Chunk first LED index (blank = automatic)', chunk.addressStart ?? '', (v) => {
        if (Number.isNaN(v)) delete chunk.addressStart;
        else chunk.addressStart = v;
      }, { type: 'number', min: 0, step: 1 }),
      info(
        `${pathLength(chunk.points).toFixed(2)} m illuminated · LED indexes ${first}–${first + chunk.count - 1}`,
      ),
      coordinates(chunk.points, (v) => (chunk.points = v)),
    );
    buttons.append(
      action('Add wired chunk', () => {
        chunkTarget = s.id;
        setTool('chunk');
      }),
      action('Flip chunk direction', () => {
        chunk.points.reverse();
        compileCurrent();
      }),
    );
    if (chunks.length > 1)
      buttons.append(
        action(
          'Delete chunk',
          () => {
            if (selectedChunk === 0) {
              const replacement = s.chunks.shift();
              s.points = replacement.points;
              s.count = replacement.count;
              if (replacement.addressStart !== undefined) s.addressStart = replacement.addressStart;
              else delete s.addressStart;
            } else s.chunks.splice(selectedChunk - 1, 1);
            selectedChunk = Math.min(selectedChunk, stripChunks(s).length - 1);
            selectedEdge = null;
            selectedVertex = null;
            compileCurrent();
          },
          'danger',
        ),
      );
    buttons.append(action('Delete strip', deleteSelected, 'danger'));
  } else if (selection.type === 'sensor') {
    const s = layout.sensors.find((s) => s.id === selection.id);
    if (!s) return;
    panel.append(
      field('Sensor name', s.name, (v) => (s.name = v)),
      haUI.entityPicker(s, (id) => {
        s.entity = id;
        s.triggerMode = id.startsWith('event.') ? 'event' : 'state';
        s.activeState = 'on';
        compileCurrent();
      }),
      field('Entity ID (manual override)', s.entity || '', (v) => {
        s.entity = v.trim();
        s.triggerMode = v.startsWith('event.') ? 'event' : 'state';
      }),
      field('X position (m)', s.position[0], (v) => (s.position[0] = v), {
        type: 'number',
        step: 0.1,
      }),
      field('Y position (m)', s.position[1], (v) => (s.position[1] = v), {
        type: 'number',
        step: 0.1,
      }),
      info(
        'Choose the original detector here. After applying the layout, MQTT exposes this marker under LuminPath in HA. Drag the marker to move the wave origin.',
      ),
    );
    const triggerLabel = document.createElement('label');
    triggerLabel.className = 'field';
    triggerLabel.textContent = 'Trigger type';
    const triggerSelect = document.createElement('select');
    triggerSelect.setAttribute('aria-label', 'Sensor trigger type');
    for (const [value, name] of [
      ['state', 'Active state (occupancy)'],
      ['event', 'State change (event)'],
    ]) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = name;
      triggerSelect.append(opt);
    }
    triggerSelect.value = s.triggerMode || 'state';
    triggerSelect.onchange = () => {
      s.triggerMode = triggerSelect.value;
      compileCurrent();
    };
    triggerLabel.append(triggerSelect);
    panel.append(triggerLabel);
    if ((s.triggerMode || 'state') === 'state')
      panel.append(field('Active HA state', s.activeState || 'on', (v) => (s.activeState = v)));
    buttons.append(action('Delete sensor', deleteSelected, 'danger'));
  } else if (selection.type === 'obstacle') {
    const i = selection.id;
    panel.append(
      info('The flood travels around this blocked area.'),
      coordinates(layout.obstacles[i], (v) => (layout.obstacles[i] = v)),
    );
    buttons.append(action('Delete obstacle', deleteSelected, 'danger'));
  }
  panel.append(buttons);
}
function clearLive() {
  eventLog = [];
  $('fps').textContent = '—';
  updateEvents();
  clearPixels();
  $('active-count').textContent = '0';
  $('lit-count').textContent = '0';
  $('average').textContent = '0%';
  document
    .querySelectorAll('.sensor-marker.active,.activity-dot.active')
    .forEach((el) => el.classList.remove('active'));
}
function ddpTimingText(ddp) {
  if (ddp.status === 'sent') {
    const local = `${ddp.localMs} ms local`;
    const elapsed = ddp.totalMs == null ? local : `${ddp.totalMs} ms (${local})`;
    return `DDP · ${ddp.controller} · ${elapsed}`;
  }
  return {
    pending: 'DDP · waiting for light',
    'already-lit': 'DDP · already lit',
    overlap: 'DDP · overlapping motion',
    cancelled: 'DDP · cancelled',
    'no-light': 'DDP · no lit frame sent',
  }[ddp.status];
}

function updateEvents() {
  const panel = $('events');
  panel.replaceChildren();
  $('event-count').textContent = `${eventLog.length} event${eventLog.length !== 1 ? 's' : ''}`;
  if (!eventLog.length) {
    const p = document.createElement('p');
    p.textContent = 'No motion events yet.';
    panel.append(p);
    return;
  }
  for (const event of eventLog.slice(-50).reverse()) {
    const row = document.createElement('div');
    row.className = 'event-row';
    const stamp = document.createElement('time');
    const date = new Date(event.timestamp);
    stamp.dateTime = date.toISOString();
    stamp.textContent = eventClock.format(date);
    stamp.title = date.toString();
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    const label = document.createElement('b');
    label.textContent = event.name;
    const type = document.createElement('span');
    type.textContent = event.retrigger ? 'Motion · renewed' : 'Motion · new wave';
    row.append(stamp, dot, label, type);
    if (event.ddp) {
      const timing = document.createElement('span');
      timing.className = 'event-timing';
      timing.textContent = ddpTimingText(event.ddp);
      timing.title = 'Home Assistant event to first non-black DDP send. Local time starts at LuminPath receipt.';
      row.append(timing);
    }
    panel.append(row);
  }
}
function syncSettings(propagate = true) {
  $('wave-start').value = settings.startAtNearestLed ? 'nearest' : 'sensor';
  for (const id of [
    'speed',
    'rise',
    'hold',
    'fade',
    'brightness',
    'minimum',
    'maxSpacing',
    'effect',
  ])
    $(id).value = settings[id];
  $('brightness-slider').value =
    settings.brightness <= 0
      ? 0
      : (Math.log10(settings.brightness * 10 + 1) / Math.log10(1001)) * 2;
  $('speed-value').textContent = `${settings.speed.toFixed(1)} m/s`;
  $('rise-value').textContent = `${settings.rise.toFixed(2)} s`;
  $('hold-value').textContent = `${settings.hold.toFixed(1)} s`;
  $('fade-value').textContent = `${settings.fade.toFixed(1)} s`;
  $('effect-description').textContent =
    settings.effect === 'flood'
      ? 'Light follows the floor plan from each triggered sensor. Overlapping waves merge naturally.'
      : 'A soft pulse travels out from each sensor and fades behind its moving front.';
  lightColor.set(settings.color);
  profileOptions($('profile'), profiles, selectedProfile);
  const sparse = settings.brightness > 0 && settings.brightness < settings.minimum;
  $('sparse-info').querySelector('strong').textContent =
    settings.brightness === 0 ? 'Output off' : sparse ? 'Sparse output' : 'Continuous output';
  $('sparse-info').querySelector('small').textContent = sparse
    ? 'Selected LEDs light up at the minimum level. Fades change how many are on.'
    : 'The live view brightens dim pixels for visibility.';
  if (hardware.active && propagate !== false) hardware.settingsChanged();
}
function paintFrame(live) {
  const sources = live.sources;
  const bytes = atob(live.rgb);
  const buckets = new Map();
  let lit = 0,
    total = 0;
  for (let i = 0; i < compiled.pixels.length; i++) {
    const r = bytes.charCodeAt(i * 3),
      g = bytes.charCodeAt(i * 3 + 1),
      b = bytes.charCodeAt(i * 3 + 2);
    const value = Math.max(r, g, b);
    if (!value) continue;
    lit++;
    total += value;
    const key = (r << 16) | (g << 8) | b;
    if (!buckets.has(key)) {
      // Lift dim colors for visibility while preserving the transmitted hue.
      const gain = Math.pow(255 / value, 0.65);
      buckets.set(key, { color: `rgb(${r * gain},${g * gain},${b * gain})`, points: [] });
    }
    const [x, y] = compiled.pixels[i].position;
    buckets.get(key).points.push(`M${x.toFixed(3)} ${y.toFixed(3)}h.001`);
  }
  let index = 0;
  for (const { color, points } of buckets.values()) {
    const path = pixelPath(index++);
    path.setAttribute('d', points.join(''));
    path.setAttribute('stroke', color);
  }
  for (; index < pixelPaths.length; index++) pixelPaths[index].setAttribute('d', '');
  $('fps').textContent = `${live.targetFps ?? live.fps} FPS`;
  const activeIds = new Set(sources.map((s) => s.id));
  document
    .querySelectorAll('[data-sensor-marker]')
    .forEach((el) => el.classList.toggle('active', activeIds.has(el.dataset.sensorMarker)));
  document
    .querySelectorAll('[data-activity]')
    .forEach((el) => el.classList.toggle('active', activeIds.has(el.dataset.activity)));
  $('active-count').textContent = sources.length;
  $('lit-count').textContent =
    `${lit.toLocaleString()} / ${compiled.pixels.length.toLocaleString()}`;
  $('average').textContent = `${((total * 100) / (255 * compiled.pixels.length || 1)).toFixed(2)}%`;
}
function objectId(type, value) {
  return type === 'obstacle' ? Number(value) : value;
}
function getObject(target) {
  const item = target.closest('[data-type]');
  return item
    ? {
        type: item.dataset.type,
        id: objectId(item.dataset.type, item.dataset.id),
        chunk: Number(item.dataset.chunk || 0),
      }
    : null;
}
svg.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 && event.button !== 1) return;
  const p = world(event),
    target = event.target;
  if (event.shiftKey || event.button === 1) {
    drag = { type: 'pan', clientX: event.clientX, clientY: event.clientY, view: { ...view } };
    svg.classList.add('plan-pan');
    svg.setPointerCapture(event.pointerId);
    return;
  }
  if (mode === 'live') {
    const object = getObject(target);
    if (object?.type === 'sensor') {
      mapSource = object.id;
      if (showMap) drawHeat();
    }
    return;
  }
  if (tool !== 'select') {
    if (tool === 'sensor') {
      const id = uid('sensor');
      layout.sensors.push({
        id,
        name: `Sensor ${layout.sensors.length + 1}`,
        position: snap(p),
        entity: '',
      });
      selection = { type: 'sensor', id };
      setTool('select');
      compileCurrent();
    } else {
      if (
        draft.length >= 3 &&
        tool !== 'strip' &&
        tool !== 'chunk' &&
        distance(p, draft[0]) < 0.16
      ) {
        finishDraw();
        return;
      }
      const point = drawPoint(p);
      if (!draft.length || distance(point, draft.at(-1)) > 0.001) {
        const hadStart = draft.length > 0;
        draft.push(point);
        if (hadStart) {
          draftLength = null;
          const input = $('draft-length');
          if (input) input.value = '';
        }
      }
      hover = point;
      drawHandles();
    }
    return;
  }
  const dimension = target.closest('[data-dimension]');
  if (dimension && selectedPoints()) {
    event.preventDefault();
    selectEdge(Number(dimension.dataset.dimension), true);
    return;
  }
  if (target.hasAttribute('data-vertex') && selectedPoints()) {
    selectedVertex = Number(target.dataset.vertex);
    selectedEdge = null;
    drag = { type: 'vertex', index: selectedVertex };
    drawHandles();
    renderInspector();
    svg.setPointerCapture(event.pointerId);
    return;
  }
  if (target.hasAttribute('data-edge') && selectedPoints()) {
    const i = Number(target.dataset.edge),
      points = selectedPoints(),
      j = (i + 1) % points.length;
    selectEdge(i);
    if (points[i][0] !== points[j][0] && points[i][1] !== points[j][1]) return;
    drag = {
      type: 'edge',
      i,
      j,
      axis: points[i][0] === points[j][0] ? 0 : 1,
      start: p,
      original: clone(points),
      strips: clone(layout.strips),
    };
    svg.setPointerCapture(event.pointerId);
    return;
  }
  const object = getObject(target);
  if (object) {
    setSelection(object.type, object.id, object.chunk);
    if (object.type === 'sensor') {
      drag = { type: 'sensor', id: object.id };
      svg.setPointerCapture(event.pointerId);
    }
  } else {
    selection = null;
    selectedEdge = null;
    selectedVertex = null;
    drawObjects();
    renderLists();
    renderInspector();
  }
});
svg.addEventListener('pointermove', (event) => {
  if (drag?.type === 'pan') {
    const scale = Math.min(svg.clientWidth / drag.view.w, svg.clientHeight / drag.view.h);
    view.x = drag.view.x - (event.clientX - drag.clientX) / scale;
    view.y = drag.view.y - (event.clientY - drag.clientY) / scale;
    setView();
    return;
  }
  const p = world(event);
  if (drag?.type === 'vertex') {
    selectedPoints()[drag.index] = snap(p);
    drawObjects();
    return;
  }
  if (drag?.type === 'sensor') {
    const s = layout.sensors.find((s) => s.id === drag.id);
    s.position = snap(p);
    drawObjects();
    return;
  }
  if (drag?.type === 'edge') {
    const points = selectedPoints(),
      { i, j, axis, original } = drag;
    const delta = Math.round((p[axis] - drag.start[axis]) * 10) / 10;
    points[i] = [...original[i]];
    points[j] = [...original[j]];
    points[i][axis] = round(points[i][axis] + delta);
    points[j][axis] = round(points[j][axis] + delta);
    // Attached strip corners on a moved floor edge follow that edge.
    if (selection.type === 'boundary') {
      const other = 1 - axis,
        low = Math.min(original[i][other], original[j][other]),
        high = Math.max(original[i][other], original[j][other]);
      layout.strips.forEach((strip, index) =>
        stripChunks(strip).forEach((chunk, chunkIndex) => {
          chunk.points = stripChunks(drag.strips[index])[chunkIndex].points.map((point) => {
            const result = [...point];
            if (
              Math.abs(point[axis] - original[i][axis]) < 1e-8 &&
              point[other] >= low - 1e-8 &&
              point[other] <= high + 1e-8
            )
              result[axis] = round(point[axis] + delta);
            return result;
          });
        }),
      );
    }
    drawObjects();
    return;
  }
  if (mode === 'edit' && tool !== 'select' && draft.length) {
    hover = drawPoint(p);
    drawHandles();
  }
});
function endDrag() {
  if (!drag) return;
  const wasPan = drag.type === 'pan';
  drag = null;
  svg.classList.remove('plan-pan');
  if (!wasPan) compileCurrent();
}
svg.addEventListener('pointerup', endDrag);
svg.addEventListener('pointercancel', endDrag);
svg.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    zoom(event.deltaY > 0 ? 1.15 : 1 / 1.15, world(event));
  },
  { passive: false },
);
svg.addEventListener('keydown', (event) => {
  const dimension = event.target.closest('[data-dimension]');
  if (mode === 'edit' && dimension && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    selectEdge(Number(dimension.dataset.dimension), true);
    return;
  }
  const object = getObject(event.target);
  if (mode === 'live' && object?.type === 'sensor' && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    mapSource = object.id;
    if (showMap) drawHeat();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.target.matches('input,textarea,select')) return;
  if (event.key === 'Escape' && mode === 'edit') setTool('select');
  if (
    (event.key === 'Delete' || event.key === 'Backspace') &&
    mode === 'edit' &&
    selectedVertex !== null
  ) {
    event.preventDefault();
    changeCorners('remove');
  }
  if (event.key === 'Enter' && mode === 'edit' && tool !== 'select') {
    event.preventDefault();
    finishDraw();
  }
});
$('live-tab').onclick = () => setMode('live');
$('edit-tab').onclick = () => setMode('edit');
for (const button of document.querySelectorAll('[data-tool]'))
  button.onclick = () => {
    if (mode !== 'edit' && !setMode('edit')) return;
    setTool(button.dataset.tool);
  };
$('finish-draw').onclick = finishDraw;
$('add-corner').onclick = () => changeCorners('split');
$('remove-corner').onclick = () => changeCorners('remove');
$('dimensions').onchange = drawHandles;
$('cancel-draw').onclick = () => setTool('select');
$('fit').onclick = fit;
$('zoom-in').onclick = () => zoom(0.8);
$('zoom-out').onclick = () => zoom(1.25);
$('map-toggle').onclick = () => {
  showMap = !showMap;
  $('map-toggle').classList.toggle('selected', showMap);
  drawHeat();
};
for (const id of ['speed', 'rise', 'hold', 'fade', 'brightness', 'minimum', 'maxSpacing']) {
  $(id).addEventListener($(id).type === 'range' ? 'input' : 'change', () => {
    const input = $(id),
      value = input.valueAsNumber;
    if (!Number.isFinite(value) || value < Number(input.min) || value > Number(input.max)) return;
    settings[id] = value;
    if (id === 'brightness') selectedProfile = 'custom';
    syncSettings();
  });
  $(id).addEventListener('change', syncSettings);
}
$('effect').onchange = () => {
  settings.effect = $('effect').value;
  syncSettings();
};
$('wave-start').onchange = () => {
  settings.startAtNearestLed = $('wave-start').value === 'nearest';
  syncSettings();
};
$('brightness-slider').oninput = () => {
  const value = Number($('brightness-slider').value);
  settings.brightness = value === 0 ? 0 : Math.round((Math.pow(1001, value / 2) - 1) * 10) / 100;
  selectedProfile = 'custom';
  syncSettings();
};
$('profile').onchange = async () => {
  const name = $('profile').value;
  if (hardware.active) {
    try {
      await api('/api/ha/control', { key: 'profile', value: name });
    } catch (error) {
      message(error.message);
      profileOptions($('profile'), profiles, selectedProfile);
    }
    return;
  }
  const profile = profiles.find((item) => item.name === name);
  if (profile) {
    settings.brightness = profile.brightness;
    settings.color = profile.color;
  }
  selectedProfile = name;
  syncSettings(false);
};
function updateProfiles(next) {
  if (JSON.stringify(profiles) === JSON.stringify(next)) return;
  profiles = next;
  if (!hardware.active) {
    const current = profiles.find((item) => item.name === selectedProfile);
    if (current) {
      settings.brightness = current.brightness;
      settings.color = current.color;
    } else selectedProfile = 'custom';
    syncSettings(false);
  }
  profileOptions($('profile'), profiles, selectedProfile);
}
setupProfiles(
  () => profiles,
  () => settings,
  () => layout.sensors,
  (status) => {
    haUI.status = status;
    haUI.update();
    updateProfiles(status.automation.profiles);
  },
);
$('save').onclick = async () => {
  if (!compileCurrent(false)) return;
  try {
    if (serverDraft) {
      await api('/api/layout/save', { layout, settings });
      message('Layout and settings saved in Home Assistant app storage.', false);
    } else {
      localStorage.setItem(STORAGE, JSON.stringify({ layout, settings }));
      message('Layout and settings saved to this browser.', false);
    }
  } catch {
    message('Unable to save the layout. Use Export to save the plan.');
  }
};
$('export').onclick = () => {
  if (!compileCurrent(false)) return;
  const blob = new Blob([JSON.stringify({ layout, settings }, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = 'luminpath-layout.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('import').onclick = () => {
  if (!hardware.active) $('file').click();
};
$('file').onchange = async () => {
  const file = $('file').files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text()),
      candidate = parsed.layout || parsed;
    compileLayout(candidate);
    layout = candidate;
    settings = validatedSettings(parsed.settings);
    selection = null;
    selectedEdge = null;
    selectedVertex = null;
    mapSource = layout.sensors[0]?.id;
    selectedProfile = 'custom';
    compileCurrent();
    fit();
    syncSettings();
  } catch (error) {
    message(`Import failed: ${error.message}`);
  }
  $('file').value = '';
};
$('reset-layout').onclick = () => {
  if (hardware.active) {
    message('Stop live output before replacing the floor plan.');
    return;
  }
  if (!confirm('Restore the original S-shaped hallway? Unsaved layout changes will be replaced.'))
    return;
  layout = clone(exampleLayout);
  settings = { ...defaultSettings };
  selection = null;
  selectedEdge = null;
  selectedVertex = null;
  mapSource = layout.sensors[0].id;
  selectedProfile = 'day';
  setTool('select');
  compileCurrent();
  fit();
  syncSettings();
};
let liveEventVersion = -1;
function updateLiveSnapshot(snapshot) {
  paintFrame(snapshot);
  if (
    Date.now() > hardware.settingsPendingUntil &&
    (selectedProfile !== snapshot.profile ||
      JSON.stringify(settings) !== JSON.stringify(snapshot.settings))
  ) {
    settings = { ...snapshot.settings };
    selectedProfile = snapshot.profile;
    syncSettings(false);
  }
  if (liveEventVersion !== snapshot.eventVersion) {
    liveEventVersion = snapshot.eventVersion;
    eventLog = snapshot.events;
    updateEvents();
  }
}
const hardware = new HardwareClient({
  getLayout: () => layout,
  getSettings: () => settings,
  onSnapshot: updateLiveSnapshot,
  onApply: renderLists,
  onStop: () => {
    liveEventVersion = -1;
    if (editingPlan) {
      ({ layout, settings } = editingPlan);
      editingPlan = null;
      compileCurrent();
      fit();
      syncSettings(false);
    }
    showNote();
  },
  notify: message,
});
function showActive(result) {
  if (!editingPlan) editingPlan = { layout, settings };
  liveEventVersion = -1;
  layout = clone(result.layout);
  settings = validatedSettings(result.settings);
  selectedProfile = result.profile;
  if (mode === 'edit') setMode('live');
  else compileCurrent();
  fit();
  syncSettings(false);
  hardware.attachAutomation(result);
  showNote();
}
const haUI = new HAUI({
  getLayout: () => layout,
  getSettings: () => settings,
  getProfile: () => selectedProfile,
  prepareStart: () => compileCurrent(false),
  onMonitor: (result) => {
    editingPlan = { layout: clone(result.layout), settings: validatedSettings(result.settings) };
    showActive(result);
  },
  onStatus: async (running) => {
    updateProfiles(haUI.status.automation.profiles);
    if (!running && hardware.active) hardware.endLocal();
    if (!running || mode !== 'live' || hardware.active) return;
    const result = await api('/api/ha/monitor', {});
    if (mode === 'live' && !hardware.active && !haUI.busy) showActive(result);
  },
  onStop: () => {
    if (hardware.active) hardware.endLocal();
  },
  notify: message,
});
const eventPanel = document.querySelector('.event-panel');
const handle = $('event-resize');
let dragStart;
function resizeEvents(height) {
  const minimum = 90;
  const maximum = Math.max(minimum, eventPanel.offsetHeight + $('canvas-wrap').offsetHeight - 200);
  const size = Math.min(maximum, Math.max(minimum, Math.round(height)));
  eventPanel.style.height = size + 'px';
  handle.setAttribute('aria-valuemax', maximum);
  handle.setAttribute('aria-valuenow', size);
}
handle.onpointerdown = event => {
  if (event.button !== 0) return;
  handle.setPointerCapture(event.pointerId);
  dragStart = eventPanel.offsetHeight + event.clientY;
};
handle.onpointermove = event => {
  if (handle.hasPointerCapture(event.pointerId)) resizeEvents(dragStart - event.clientY);
};
handle.onkeydown = event => {
  const sizes = {
    ArrowUp: eventPanel.offsetHeight + 20,
    ArrowDown: eventPanel.offsetHeight - 20,
    Home: 0,
    End: Infinity,
  };
  if (event.key in sizes) {
    event.preventDefault();
    resizeEvents(sizes[event.key]);
  }
};
new ResizeObserver(() => resizeEvents(eventPanel.offsetHeight)).observe(eventPanel.parentElement);
new ResizeObserver(() => fit()).observe($('canvas-wrap'));
renderLists();
drawObjects();
renderInspector();
syncSettings();
fit();
showNote();

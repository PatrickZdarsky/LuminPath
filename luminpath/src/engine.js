export const smoothstep = (value) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

function releaseLevel(source, time, settings) {
  const release = source.until + settings.hold;
  const recovery = (at) =>
    source.recoveryLevel +
    (1 - source.recoveryLevel) * smoothstep((at - source.recoveryAt) / settings.rise);
  if (!source.occupied && time >= release)
    return recovery(release) * (1 - smoothstep((time - release) / settings.fade));
  return recovery(time);
}

export class Activity {
  sources = new Map();
  trigger(id, time, settings, duration = settings.motionDuration) {
    const old = this.sources.get(id);
    if (old && (old.occupied || time < old.until + settings.hold + settings.fade)) {
      const level = releaseLevel(old, time, settings);
      old.until = Math.max(old.until, time + duration);
      old.recoveryAt = time;
      old.recoveryLevel = level;
    } else {
      this.sources.set(id, {
        id,
        started: time,
        until: time + duration,
        recoveryLevel: 1,
        recoveryAt: time,
      });
    }
  }
  setOccupied(id, time, occupied, settings) {
    const source = this.sources.get(id);
    if (occupied) {
      if (source?.occupied) return false;
      this.trigger(id, time, settings, 0);
      this.sources.get(id).occupied = true;
      return true;
    }
    if (!source?.occupied) return false;
    source.occupied = false;
    source.until = time;
    return true;
  }
  active(time, settings) {
    return [...this.sources.values()]
      .filter((source) => source.occupied || time < source.until + settings.hold + settings.fade)
      .map((source) => ({ ...source, envelope: releaseLevel(source, time, settings) }));
  }
  clear() {
    this.sources.clear();
  }
}

// Shift only the front's arrival time. Boosts still use the physical sensor distance.
function waveOrigin(compiled, source, settings) {
  return settings.startAtNearestLed === false ? 0 : compiled.nearestLedDistances.get(source.id);
}

function flood({ compiled, sources, time, settings }, target) {
  for (const source of sources) {
    const distances = compiled.distances.get(source.id);
    if (!distances) continue;
    const origin = waveOrigin(compiled, source, settings);
    for (let i = 0; i < target.length; i++) {
      const age = time - source.started - (distances[i] - origin) / settings.speed;
      target[i] = Math.max(target[i], smoothstep(age / settings.rise) * source.envelope);
    }
  }
}

function ripple({ compiled, sources, time, settings }, target) {
  for (const source of sources) {
    const distances = compiled.distances.get(source.id);
    if (!distances) continue;
    const origin = waveOrigin(compiled, source, settings);
    for (let i = 0; i < target.length; i++) {
      const age = time - source.started - (distances[i] - origin) / settings.speed;
      const pulse =
        Number.isFinite(age) && age > 0
          ? smoothstep(age / settings.rise) * (1 - smoothstep((age - settings.rise) / 1.2))
          : 0;
      target[i] = Math.max(target[i], pulse * source.envelope);
    }
  }
}

export const effects = { flood, ripple };

// The profile fixes the sparse mask. Below the usable minimum, fade by changing
// how many selected LEDs are on. Golden-ratio spacing spreads the switch points
// along the strip and keeps them stable across frames and overlapping waves.
function sparseFade(pixel, intensity, minimum) {
  const threshold = (0.5 + pixel.stripIndex * 0.618033988749895) % 1;
  return intensity >= minimum * threshold ? minimum : 0;
}

export function renderFrame(compiled, sources, time, settings, mode = 'auto', boost) {
  const levels = new Float32Array(compiled.pixels.length);
  if (mode === 'manual') levels.fill(1);
  else if (mode !== 'off')
    (effects[settings.effect] || effects.flood)({ compiled, sources, time, settings }, levels);
  const source = mode === 'auto' && boost && sources.find((s) => s.id === boost.sensorId);
  const distances = source && compiled.distances.get(source.id);
  // The local light follows the sensor's hold and release, independently of
  // the travelling front and any waves that already reached this area.
  const local = distances && boost.brightness > settings.brightness && source.envelope;
  const brightness = settings.brightness / 100;
  const minimum = settings.minimum / 100;
  const frame = new Float32Array(levels.length);
  if (!local && brightness <= 0) return { frame, levels, lit: 0, average: 0, sparse: 1 };
  let lit = 0,
    sum = 0,
    sparse = 1;
  function mask(pixel, level) {
    if (level === 0 || level >= minimum) return level;
    const maximum = Math.max(1, Math.floor(settings.maxSpacing / pixel.spacing));
    const interval = Math.min(minimum / level, maximum);
    sparse = Math.max(sparse, interval);
    // Round each lit position independently so fractional intervals alternate
    // between adjacent gap sizes instead of rounding the entire strip's density.
    const position = Math.round(pixel.stripIndex / interval) * interval;
    return pixel.stripIndex === Math.round(position) ? minimum : 0;
  }
  for (let i = 0; i < levels.length; i++) {
    const pixel = compiled.pixels[i];
    const output = mask(pixel, brightness);
    frame[i] = output * levels[i];
    if (local && distances[i] < boost.distance) {
      // Fade inside the configured boundary. Other sources only contribute the baseline.
      const edge = smoothstep((boost.distance - distances[i]) / Math.min(0.5, boost.distance / 2));
      const peak = mask(pixel, boost.brightness / 100);
      const boosted = output + (peak - output) * edge;
      // Fade only the extra light so an overlapping wave stays visible
      // throughout the release, even when the boost is close to the baseline.
      frame[i] += (boosted - frame[i]) * local;
    }
    if (brightness < minimum && frame[i] > 0 && frame[i] < minimum)
      frame[i] = sparseFade(pixel, frame[i], minimum);
    if (frame[i] > 0.00001) lit++;
    sum += frame[i];
  }
  return { frame, levels, lit, average: frame.length ? sum / frame.length : 0, sparse };
}

export function controllerFrames(compiled, frame, color, minimum = 0) {
  const buffers = new Map();
  for (const pixel of compiled.pixels) {
    const length = (pixel.address + 1) * 3;
    if ((buffers.get(pixel.controller) || 0) < length) buffers.set(pixel.controller, length);
  }
  for (const [id, length] of buffers) buffers.set(id, new Uint8Array(length));
  const rgb = color
    .slice(1)
    .match(/.{2}/g)
    .map((value) => parseInt(value, 16));
  // Round the strongest channel up to the first usable RGB8 step, scaling
  // the other channels with it to preserve the tint as closely as possible.
  const peak = Math.max(...rgb);
  const floor = Math.ceil(255 * minimum);
  compiled.pixels.forEach((p, i) => {
    if (!frame[i] || !peak) return;
    const buffer = buffers.get(p.controller);
    const scale = Math.max(frame[i], floor / peak);
    rgb.forEach(
      (value, channel) => (buffer[p.address * 3 + channel] = Math.round(value * scale)),
    );
  });
  return buffers;
}

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { compileLayout } from '../src/geometry.js';
import { Activity, renderFrame, controllerFrames, effects } from '../src/engine.js';
import { defaultSettings } from '../src/example.js';
import { adapters, OutputSlot, prepareControllers, padFrame } from './output-dispatch.js';
import { validateTarget } from './udp.js';

// Keep the runtime independent of the browser and the network output protocol.
const limits = {
  speed: [0.5, 10],
  rise: [0.05, 1],
  hold: [0, 30],
  fade: [0.1, 8],
  brightness: [0, 100],
  minimum: [0.1, 100],
  maxSpacing: [0.02, 5],
  motionDuration: [0, 60],
  walkInterval: [0, 10],
};
export function validateSettings(input = {}) {
  const result = { ...defaultSettings };
  for (const [key, [min, max]] of Object.entries(limits)) {
    if (input[key] === undefined) continue;
    if (!Number.isFinite(input[key]) || input[key] < min || input[key] > max)
      throw new Error(`Invalid ${key} setting.`);
    result[key] = input[key];
  }
  if (input.color !== undefined) {
    if (typeof input.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(input.color))
      throw new Error('Invalid RGB color.');
    result.color = input.color;
  }
  if (input.effect !== undefined) {
    if (!Object.hasOwn(effects, input.effect)) throw new Error('Unknown effect.');
    result.effect = input.effect;
  }
  if (input.startAtNearestLed !== undefined) {
    if (typeof input.startAtNearestLed !== 'boolean') throw new Error('Invalid wave start setting.');
    result.startAtNearestLed = input.startAtNearestLed;
  }
  return result;
}

// Use the same clock for incoming motion and rendering, including between frames.
export function sessionTime(session, now = performance.now()) {
  if (!session.playing) return session.time;
  return session.time + ((now - session.lastTick) / 1000) * session.playback;
}

export class LiveRuntime {
  constructor({ leaseMs = 10000 } = {}) {
    this.leaseMs = leaseMs;
    this.session = null;
    this.identifying = null;
  }
  start({ layout, settings, controllers, fps = 30 }, { unattended = false, mode = 'auto' } = {}) {
    if (this.session || this.identifying)
      throw new Error('Another hardware session is active. Stop it first.');
    if (!Number.isInteger(fps) || fps < 5 || fps > 60)
      throw new Error('Choose a frame rate from 5 to 60 FPS.');
    const compiled = compileLayout(layout);
    const configs = prepareControllers(compiled, controllers);
    if (!unattended && !configs.some((c) => c.type !== 'virtual'))
      throw new Error('Configure at least one hardware output before starting live mode.');
    const checkedSettings = validateSettings(settings);
    const outputs = new Map();
    try {
      for (const config of configs)
        outputs.set(config.id, { config, slot: new OutputSlot(new adapters[config.type](config)) });
    } catch (error) {
      for (const { slot } of outputs.values()) slot.close();
      throw error;
    }
    const session = {
      token: randomUUID(),
      unattended,
      mode,
      lit: 0,
      compiled,
      sensors: layout.sensors,
      settings: checkedSettings,
      outputs,
      fps,
      activity: new Activity(),
      time: 0,
      playing: true,
      playback: 1,
      pending: [],
      timeline: [],
      events: [],
      eventVersion: 0,
      lastTick: performance.now(),
      heartbeat: Date.now(),
      frames: 0,
    };
    this.session = session;
    session.timer = setInterval(() => this.tick(session), 1000 / fps);
    this.tick(session);
    return { token: session.token, ...this.snapshot(session) };
  }
  require(token) {
    if (!this.session || this.session.token !== token)
      throw new Error('Hardware session has ended or belongs to another tab.');
    this.session.heartbeat = Date.now();
    return this.session;
  }
  snapshot(session) {
    // Pack the last successful send from each controller in floor-plan order.
    const rgb = Buffer.alloc(session.compiled.pixels.length * 3);
    session.compiled.pixels.forEach(({ controller, address }, index) => {
      const frame = session.outputs.get(controller).slot.lastFrame;
      if (frame) rgb.set(frame.subarray(address * 3, address * 3 + 3), index * 3);
    });
    return {
      rgb: rgb.toString('base64'),
      active: true,
      unattended: session.unattended,
      mode: session.mode,
      lit: session.lit,
      time: session.time,
      playing: session.playing,
      playback: session.playback,
      settings: session.settings,
      sources: session.activity.active(session.time, session.settings),
      events: session.events,
      eventVersion: session.eventVersion,
      fps: session.fps,
      rendered: session.frames,
      outputs: [...session.outputs.values()].map(({ config, slot }) => ({
        id: config.id,
        type: config.type,
        pixelCount: config.pixelCount,
        ...slot.stats,
      })),
    };
  }
  status(token) {
    return this.snapshot(this.require(token));
  }
  recordEvent(session, sensor, at, retrigger) {
    session.events.push({ time: at, name: sensor.name, retrigger });
    if (session.events.length > 100) session.events.shift();
    session.eventVersion++;
    session.timeline.push({ at, id: sensor.id });
    if (session.timeline.length > 1000) session.timeline.shift();
  }
  setOccupancy(id, occupied, at) {
    const session = this.session;
    if (!session?.unattended || session.mode !== 'auto') return;
    const sensor = session.sensors.find((s) => s.id === id);
    if (!sensor) return;
    at ??= sessionTime(session);
    const retrigger = session.activity
      .active(at, session.settings)
      .some((source) => source.id === id);
    if (session.activity.setOccupied(id, at, occupied, session.settings) && occupied)
      this.recordEvent(session, sensor, at, retrigger);
  }
  setMode(mode) {
    const session = this.session;
    if (!session?.unattended || !['auto', 'manual', 'off'].includes(mode))
      throw new Error('Invalid automation mode.');
    if (session.mode !== mode) {
      session.mode = mode;
      session.activity.clear();
      session.pending = [];
      session.playing = true;
      session.playback = 1;
    }
  }
  trigger(session, id, at = sessionTime(session)) {
    const sensor = session.sensors.find((s) => s.id === id);
    if (!sensor) throw new Error('Unknown motion sensor.');
    const retrigger = session.activity
      .active(at, session.settings)
      .some((source) => source.id === id);
    session.activity.trigger(id, at, session.settings);
    this.recordEvent(session, sensor, at, retrigger);
  }
  reset(session) {
    session.time = 0;
    session.activity.clear();
    session.pending = [];
    session.timeline = [];
    session.events = [];
    session.eventVersion++;
    session.lastTick = performance.now();
  }
  command(token, { action, id, playing, playback, settings }) {
    const session = this.require(token);
    if (settings) session.settings = validateSettings(settings);
    switch (action) {
      case 'trigger':
        this.trigger(session, id);
        break;
      case 'all': {
        const at = sessionTime(session);
        for (const sensor of session.sensors) this.trigger(session, sensor.id, at);
        break;
      }
      case 'walk':
        this.reset(session);
        session.playing = true;
        session.pending = session.sensors.map((sensor, i) => ({
          id: sensor.id,
          at: i * session.settings.walkInterval,
        }));
        break;
      case 'reset':
        this.reset(session);
        break;
      case 'play':
        if (typeof playing !== 'boolean') throw new Error('Invalid playback state.');
        session.playing = playing;
        session.lastTick = performance.now();
        break;
      case 'playback':
        if (![0.25, 0.5, 1, 2, 4].includes(playback)) throw new Error('Invalid playback speed.');
        session.playback = playback;
        break;
      case 'clear-events':
        session.events = [];
        session.timeline = [];
        session.eventVersion++;
        break;
      case 'replay':
        if (session.timeline.length) {
          const sequence = session.timeline.map((event) => ({
            ...event,
            at: event.at - session.timeline[0].at,
          }));
          this.reset(session);
          session.pending = sequence;
          session.playing = true;
        }
        break;
      case 'settings':
        break;
      default:
        throw new Error('Unknown hardware command.');
    }
    return this.snapshot(session);
  }
  tick(session) {
    if (this.session !== session) return;
    if (!session.unattended && Date.now() - session.heartbeat > this.leaseMs) {
      this.stop();
      return;
    }
    const now = performance.now();
    session.time = sessionTime(session, now);
    session.lastTick = now;
    if (session.playing) {
      while (session.pending.length && session.pending[0].at <= session.time) {
        const event = session.pending.shift();
        this.trigger(session, event.id, event.at);
      }
    }
    const sources = session.activity.active(session.time, session.settings);
    const result = renderFrame(
      session.compiled,
      sources,
      session.time,
      session.settings,
      session.mode,
      session.boost,
    );
    session.lit = result.lit;
    const frames = controllerFrames(session.compiled, result.frame, session.settings.color);
    for (const [id, { config, slot }] of session.outputs) {
      slot.offer(padFrame(frames.get(id), config.pixelCount));
    }
    session.frames++;
  }
  stop(token) {
    if (token) this.require(token);
    const session = this.session;
    if (session) {
      this.session = null;
      clearInterval(session.timer);
      for (const { slot } of session.outputs.values()) slot.close();
    }
    return { active: false };
  }
  async identify(config, index) {
    if (this.session || this.identifying)
      throw new Error('Stop the current hardware output before identifying pixels.');
    const target = validateTarget(config);
    if (!Number.isInteger(index) || index < 0 || index >= target.pixelCount)
      throw new Error('LED index is outside the controller.');
    const type = config.type ?? 'ddp';
    if (!Object.hasOwn(adapters, type) || type === 'virtual')
      throw new Error('Choose a hardware output to identify a pixel.');
    const output = new adapters[type](target);
    this.identifying = output;
    const frame = new Uint8Array(target.pixelCount * 3);
    frame.set([25, 25, 25], index * 3);
    try {
      const end = performance.now() + 2000;
      let frames = 0,
        packets = 0;
      while (performance.now() < end && !output.closed) {
        packets += await output.sendFrame(frame);
        frames++;
        await delay(50);
      }
      return { frames, packets, index };
    } finally {
      output.close();
      if (this.identifying === output) this.identifying = null;
    }
  }
  close() {
    this.stop();
    this.identifying?.close();
    this.identifying = null;
  }
}

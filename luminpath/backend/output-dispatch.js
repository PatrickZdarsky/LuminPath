import { VirtualOutput } from '../src/outputs.js';
import { DDPOutput, inspectWled } from './ddp.js';
import { ESPHomeOutput } from './esphome.js';
import { validateTarget } from './udp.js';

export const adapters = { virtual: VirtualOutput, ddp: DDPOutput, esphome: ESPHomeOutput };

// Every controller has at most one frame in flight and one queued, replaceable frame.
export class OutputSlot {
  constructor(adapter, onSent) {
    this.adapter = adapter;
    this.onSent = onSent;
    this.busy = false;
    this.closed = false;
    this.pending = null;
    this.retryAt = 0;
    this.stats = { frames: 0, packets: 0, dropped: 0, error: null, lastSent: null };
  }
  watchWled(config) {
    this.watchdog = new AbortController();
    this.misses = 0;
    this.nextReset = 0;
    this.stats.watchdog = { status: 'checking', resets: 0 };
    this.watchTimer = setInterval(() => this.checkWled(config), 10000);
  }
  async checkWled(config) {
    if (this.closed || this.checking || !this.stats.frames) return;
    this.checking = true;
    const status = this.stats.watchdog;
    try {
      const info = await inspectWled(config, this.watchdog.signal);
      if (this.closed) return;
      if (info.live === null) throw new Error('Missing realtime status');
      status.status = info.live ? 'realtime' : 'normal';
      this.misses = info.live ? 0 : this.misses + 1;
      if (this.misses >= 2 && performance.now() >= this.nextReset) {
        this.resetConfig = config;
        this.misses = 0;
      }
    } catch {
      if (!this.closed) {
        this.misses = 0;
        status.status = 'unreachable';
      }
    } finally {
      this.checking = false;
    }
  }
  offer(frame) {
    if (this.closed) return;
    if (Date.now() < this.retryAt) {
      this.stats.dropped++;
      return;
    }
    if (this.pending) this.stats.dropped++;
    this.pending = frame;
    if (!this.busy) void this.drain();
  }
  async drain() {
    this.busy = true;
    while (this.pending && !this.closed) {
      const frame = this.pending;
      this.pending = null;
      this.sending = frame;
      try {
        // Switch only between frames, keeping the queue, counters and timing callbacks.
        if (this.resetConfig) {
          const replacement = new DDPOutput(this.resetConfig);
          this.adapter.close();
          this.adapter = replacement;
          this.resetConfig = null;
          this.nextReset = performance.now() + 60000;
          this.stats.watchdog.status = 'checking';
          this.stats.watchdog.resets++;
          this.stats.watchdog.lastReset = Date.now();
          console.warn(
            `WLED ${this.adapter.config.host} left realtime mode. Recreated DDP socket.`,
          );
        }
        const packets = await this.adapter.sendFrame(frame);
        if (this.closed) break;
        this.lastFrame = frame;
        this.stats.frames++;
        this.stats.packets += packets || 0;
        this.stats.lastSent = Date.now();
        this.stats.error = null;
        this.onSent?.(frame, packets);
      } catch (error) {
        this.stats.error = error.message;
        this.retryAt = Date.now() + 1000;
        if (this.pending) {
          this.pending = null;
          this.stats.dropped++;
        }
        break;
      } finally {
        this.sending = null;
      }
    }
    this.busy = false;
  }
  close() {
    this.closed = true;
    clearInterval(this.watchTimer);
    this.watchdog?.abort();
    this.pending = null;
    try {
      this.adapter.close();
    } catch (error) {
      this.stats.error = error.message;
    }
  }
}

export function prepareControllers(compiled, configs = []) {
  if (!Array.isArray(configs)) throw new Error('Invalid controller configurations.');
  const lengths = new Map();
  for (const pixel of compiled.pixels)
    lengths.set(pixel.controller, Math.max(lengths.get(pixel.controller) || 0, pixel.address + 1));
  const destinations = new Set(),
    ids = new Set();
  for (const config of configs) {
    if (!config || typeof config.id !== 'string' || ids.has(config.id))
      throw new Error('Duplicate or invalid controller ID.');
    ids.add(config.id);
  }
  return [...lengths].map(([id, minimum]) => {
    const config = configs.find((c) => c.id === id) || { id, type: 'virtual' };
    if (!Object.hasOwn(adapters, config.type)) throw new Error(`Unknown output type for ${id}.`);
    if (config.type === 'virtual') return { id, type: 'virtual', pixelCount: minimum };
    const target = validateTarget(config);
    if (target.pixelCount < minimum)
      throw new Error(`${id} needs at least ${minimum} addressable pixels.`);
    const key = `${target.host.toLowerCase()}:${target.port}`;
    if (destinations.has(key))
      throw new Error(
        'Two logical controllers cannot send to the same UDP target. Assign their strips to one controller.',
      );
    destinations.add(key);
    return { id, type: config.type, ...target };
  });
}

export function padFrame(frame, pixelCount) {
  if (frame.length > pixelCount * 3)
    throw new Error('Mapped pixels exceed the configured controller length.');
  if (frame.length === pixelCount * 3) return frame;
  const padded = new Uint8Array(pixelCount * 3);
  padded.set(frame);
  return padded;
}

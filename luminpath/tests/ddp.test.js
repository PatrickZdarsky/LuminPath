import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { ddpPackets, DDPOutput, inspectWled } from '../backend/ddp.js';
import { OutputSlot, prepareControllers, padFrame } from '../backend/output-dispatch.js';
import { ESPHomeOutput } from '../backend/esphome.js';
import { LiveRuntime } from '../backend/live.js';
import { compileLayout } from '../src/geometry.js';
import { exampleLayout, defaultSettings } from '../src/example.js';
import { whiteColor } from '../src/profiles.js';

async function receiver() {
  const socket = createSocket('udp4'),
    packets = [];
  socket.on('message', (data) => packets.push(data));
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  return { socket, packets, port: socket.address().port };
}
async function until(fn, timeout = 2500) {
  const end = Date.now() + timeout;
  while (!fn()) {
    if (Date.now() > end) throw new Error('Timed out waiting for output.');
    await delay(15);
  }
}

test('DDP headers use big-endian byte offsets, RGB8, increasing sequence and final push', () => {
  const pixels = Uint8Array.from({ length: 3240 }, (_, i) => i % 256);
  const { packets, nextSequence } = ddpPackets(pixels, 14);
  assert.deepEqual(
    packets.map((p) => p.length),
    [1450, 1450, 370],
  );
  assert.deepEqual(
    packets.map((p) => p[0]),
    [0x40, 0x40, 0x41],
  );
  assert.deepEqual(
    packets.map((p) => p[1]),
    [14, 15, 1],
  );
  assert.deepEqual(
    packets.map((p) => p[2]),
    [11, 11, 11],
  );
  assert.deepEqual(
    packets.map((p) => p[3]),
    [1, 1, 1],
  );
  assert.deepEqual(
    packets.map((p) => p.readUInt32BE(4)),
    [0, 1440, 2880],
  );
  assert.deepEqual(
    packets.map((p) => p.readUInt16BE(8)),
    [1440, 1440, 360],
  );
  assert.deepEqual(Buffer.concat(packets.map((p) => p.subarray(10))), Buffer.from(pixels));
  assert.equal(nextSequence, 2);
});
test('single packet and exact 480-pixel boundary get the push bit', () => {
  for (const count of [1, 480, 481]) {
    const { packets } = ddpPackets(new Uint8Array(count * 3));
    assert.equal(packets.at(-1)[0], 0x41);
    assert.equal(packets.length, Math.ceil(count / 480));
  }
});
test('DDP adapter transmits real datagrams and advances the sequence across frames', async () => {
  const rx = await receiver();
  const output = new DDPOutput({ host: '127.0.0.1', port: rx.port, pixelCount: 481 });
  try {
    const frame = new Uint8Array(481 * 3).fill(17);
    assert.equal(await output.sendFrame(frame), 2);
    assert.equal(await output.sendFrame(frame), 2);
    await until(() => rx.packets.length === 4);
    assert.deepEqual(
      rx.packets.map((p) => p[1]),
      [1, 2, 3, 4],
    );
    assert.deepEqual(
      Buffer.concat(rx.packets.slice(0, 2).map((p) => p.subarray(10))),
      Buffer.from(frame),
    );
  } finally {
    output.close();
    rx.socket.close();
  }
});
test('bounded dispatch sends the latest queued frame and isolates a slow output', async () => {
  let release;
  const sent = [];
  const first = new Promise((resolve) => (release = resolve));
  const slow = new OutputSlot({
    async sendFrame(frame) {
      sent.push(frame[0]);
      if (sent.length === 1) await first;
      return 1;
    },
    close() {},
  });
  const fast = new OutputSlot({
    sendFrame() {
      return 1;
    },
    close() {},
  });
  slow.offer(Uint8Array.of(1));
  slow.offer(Uint8Array.of(2));
  slow.offer(Uint8Array.of(3));
  fast.offer(Uint8Array.of(4));
  await until(() => fast.stats.frames === 1);
  assert.deepEqual(sent, [1]);
  assert.equal(slow.stats.dropped, 1);
  release();
  await until(() => slow.stats.frames === 2);
  assert.deepEqual(sent, [1, 3]);
  slow.close();
  fast.close();
});
test('output validation rejects too few pixels and duplicate targets; pads unused addresses with black', () => {
  const compiled = compileLayout(exampleLayout);
  const target = { type: 'ddp', host: '127.0.0.1', port: 4048, pixelCount: 1080 };
  assert.throws(
    () => prepareControllers(compiled, [{ id: 'WLED A', ...target, pixelCount: 100 }]),
    /at least 1080/,
  );
  assert.throws(
    () =>
      prepareControllers(compiled, [
        { id: 'WLED A', ...target },
        { id: 'WLED B', ...target },
      ]),
    /same UDP target/,
  );
  assert.deepEqual([...padFrame(Uint8Array.of(1, 2, 3), 2)], [1, 2, 3, 0, 0, 0]);
});
test('read-only WLED inspection reports real device metadata and count mismatch', async () => {
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/json/info');
    res.end(
      JSON.stringify({
        name: 'Test WLED',
        ver: '0.15.0',
        leds: { count: 100, fps: 30, rgbw: true, maxpwr: 1000 },
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const info = await inspectWled({
      host: '127.0.0.1',
      httpPort: server.address().port,
      pixelCount: 1080,
    });
    assert.equal(info.pixels, 100);
    assert.equal(info.rgbw, true);
    assert.equal(info.matches, false);
  } finally {
    server.close();
  }
});
test('0.5% night profile sends alternating 1% warm pixels and black over DDP', async () => {
  const rx = await receiver();
  const runtime = new LiveRuntime();
  try {
    runtime.start(
      {
        layout: exampleLayout,
        settings: { brightness: 0.5, minimum: 1, maxSpacing: 0.35, color: whiteColor(2000) },
        controllers: [
          { id: 'WLED A', type: 'ddp', host: '127.0.0.1', port: rx.port, pixelCount: 1080 },
        ],
      },
      { mode: 'manual' },
    );
    await until(() => rx.packets.length >= 3);
    const pixels = Buffer.concat(rx.packets.slice(0, 3).map((packet) => packet.subarray(10)));
    assert.equal(pixels.length, 1080 * 3);
    for (let i = 0; i < pixels.length; i += 6)
      assert.deepEqual([...pixels.subarray(i, i + 6)], [3, 2, 0, 0, 0, 0]);
  } finally {
    runtime.stop();
    rx.socket.close();
  }
});

test('motion timing waits for a successful DDP send and ignores dropped and failed frames', async () => {
  const rx = await receiver();
  const runtime = new LiveRuntime();
  try {
    runtime.start(
      {
        layout: exampleLayout,
        controllers: [
          { id: 'WLED A', type: 'ddp', host: '127.0.0.1', port: rx.port, pixelCount: 1080 },
        ],
      },
      { unattended: true },
    );
    const session = runtime.session;
    const slot = session.outputs.get('WLED A').slot;
    await until(() => !slot.busy);
    const timing = { receivedAt: performance.now(), haDelayMs: 10 };
    runtime.setOccupancy('sensor-a', true, session.time, timing);
    clearTimeout(session.timer);
    const event = session.events[0];
    const lit = new Uint8Array(1080 * 3).fill(1);
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    slot.adapter.sendFrame = async () => {
      await gate;
      throw new Error('Send failed');
    };
    slot.offer(lit);
    slot.offer(lit);
    assert.equal(event.ddp.status, 'pending');
    release();
    await until(() => !slot.busy);
    assert.equal(slot.stats.dropped, 1);
    assert.equal(event.ddp.status, 'pending');
    slot.retryAt = 0;
    slot.adapter.sendFrame = async () => 3;
    slot.offer(lit);
    await until(() => !slot.busy);
    assert.equal(event.ddp.status, 'sent');
    assert.equal(event.ddp.totalMs, event.ddp.localMs + 10);
  } finally {
    runtime.close();
    rx.socket.close();
  }
});

test('server renderer streams physical frames independently of preview, merges motion, and releases on stop', async () => {
  const rx = await receiver();
  const runtime = new LiveRuntime();
  try {
    const { token } = runtime.start({
      layout: exampleLayout,
      settings: defaultSettings,
      controllers: [
        { id: 'WLED A', type: 'ddp', host: '127.0.0.1', port: rx.port, pixelCount: 1085 },
      ],
      fps: 30,
    });
    runtime.command(token, { action: 'trigger', id: 'sensor-a' });
    runtime.command(token, { action: 'trigger', id: 'sensor-b' });
    await until(() => rx.packets.some((p) => p.subarray(10).some(Boolean)));
    const status = runtime.status(token);
    assert.equal(status.sources.length, 2);
    assert.equal(status.events.length, 2);
    assert.equal(status.outputs.find((o) => o.id === 'WLED B').type, 'virtual');
    assert.ok(status.outputs.every((o) => o.frames > 0));
    assert.throws(() => runtime.status('foreign-token'), /ended/);
    runtime.stop(token);
    await delay(60);
    const count = rx.packets.length;
    await delay(100);
    assert.equal(rx.packets.length, count);
  } finally {
    runtime.close();
    rx.socket.close();
  }
});
test('expired commissioning lease stops frames even if the browser disappears', async () => {
  const rx = await receiver();
  const runtime = new LiveRuntime({ leaseMs: 150 });
  try {
    runtime.start({
      layout: exampleLayout,
      settings: defaultSettings,
      controllers: [
        { id: 'WLED A', type: 'ddp', host: '127.0.0.1', port: rx.port, pixelCount: 1080 },
      ],
      fps: 30,
    });
    await until(() => rx.packets.length > 0);
    await until(() => runtime.session === null);
    await delay(50);
    const count = rx.packets.length;
    await delay(100);
    assert.equal(rx.packets.length, count);
  } finally {
    runtime.close();
    rx.socket.close();
  }
});

test('index identification sends only the selected RGB address and then releases the socket', async () => {
  const rx = await receiver();
  const runtime = new LiveRuntime();
  try {
    const result = await runtime.identify({ host: '127.0.0.1', port: rx.port, pixelCount: 5 }, 3);
    assert.ok(result.frames > 0);
    await until(() => rx.packets.length > 0);
    for (const packet of rx.packets) {
      assert.deepEqual([...packet.subarray(10)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 25, 25, 25, 0, 0, 0]);
    }
    const count = rx.packets.length;
    await delay(100);
    assert.equal(rx.packets.length, count);
  } finally {
    runtime.close();
    rx.socket.close();
  }
});

test('ESPHome DNRGB uses pixel offsets and preserves RGB across datagrams', async () => {
  const rx = await receiver();
  const output = new ESPHomeOutput({ host: '127.0.0.1', port: rx.port, pixelCount: 1080 });
  try {
    const frame = Buffer.from(Array.from({ length: 3240 }, (_, i) => i % 251));
    await output.sendFrame(frame);
    await until(() => rx.packets.length === 3);
    assert.deepEqual(
      rx.packets.map((p) => [...p.subarray(0, 4)]),
      [
        [4, 1, 0, 0],
        [4, 1, 1, 224],
        [4, 1, 3, 192],
      ],
    );
    assert.deepEqual(Buffer.concat(rx.packets.map((p) => p.subarray(4))), frame);
  } finally {
    output.close();
    rx.socket.close();
  }
});

test('ESPHome works as the sole physical output and can share a plan with DDP', async () => {
  const rx = await receiver();
  const runtime = new LiveRuntime();
  const esp = { id: 'WLED A', type: 'esphome', host: '127.0.0.1', pixelCount: 1080 };
  try {
    const compiled = compileLayout(exampleLayout);
    const configs = prepareControllers(compiled, [esp, { ...esp, id: 'WLED B', type: 'ddp' }]);
    assert.deepEqual(
      configs.map((c) => c.port),
      [21324, 4048],
    );
    const { token } = runtime.start({
      layout: exampleLayout,
      controllers: [{ ...esp, port: rx.port }],
    });
    runtime.command(token, { action: 'trigger', id: 'sensor-a' });
    await until(() => rx.packets.some((p) => p[0] === 4 && p.subarray(4).some(Boolean)));
    runtime.stop(token);
  } finally {
    runtime.close();
    rx.socket.close();
  }
});

test('unattended WLED watchdog renews only the failed stream and preserves counters', async () => {
  const rx = await receiver();
  let live = true;
  const server = createServer((req, res) => {
    assert.equal(req.url, '/json/info');
    if (live === null) res.writeHead(503);
    res.end(JSON.stringify({ ver: '16.0.1', leds: { count: 1080 }, live }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const runtime = new LiveRuntime();
  try {
    runtime.start(
      {
        layout: exampleLayout,
        controllers: [
          {
            id: 'WLED A',
            type: 'ddp',
            host: '127.0.0.1',
            port: rx.port,
            httpPort: server.address().port,
            pixelCount: 1080,
          },
        ],
      },
      { unattended: true },
    );
    const { slot, config } = runtime.session.outputs.get('WLED A');
    const original = slot.adapter;
    const check = () => slot.checkWled(config);
    await until(() => slot.stats.frames > 0);
    await check();
    assert.equal(slot.stats.watchdog.status, 'realtime');
    live = false;
    await check();
    live = null;
    await check();
    assert.equal(slot.stats.watchdog.status, 'unreachable');
    live = false;
    await check();
    assert.equal(slot.adapter, original);
    const frames = slot.stats.frames;
    await check();
    await until(() => slot.stats.watchdog.resets === 1 && slot.stats.frames > frames);
    assert.ok(original.closed);
    assert.notEqual(slot.adapter.socket, original.socket);
    await until(() => rx.packets.slice(frames * 3).some((packet) => packet[1] === 1));
    await check();
    await check();
    assert.equal(slot.stats.watchdog.resets, 1);
    live = true;
    await check();
    assert.equal(slot.stats.watchdog.status, 'realtime');
    assert.equal(runtime.session.outputs.get('WLED B').slot.stats.watchdog, undefined);
    runtime.stop();
    assert.ok(slot.watchdog.signal.aborted);
    assert.ok(slot.adapter.closed);
  } finally {
    runtime.close();
    rx.socket.close();
    server.close();
  }
});

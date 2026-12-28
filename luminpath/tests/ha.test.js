import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createSocket } from 'node:dgram';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { HAClient } from '../backend/ha-client.js';
import { ConfigStore } from '../backend/config-store.js';
import { LiveRuntime, validateSettings } from '../backend/live.js';
import { Automation } from '../backend/automation.js';
import { Activity } from '../src/engine.js';
import { defaultSettings, exampleLayout } from '../src/example.js';
import { discoveryEntries } from '../backend/mqtt-ha.js';
import { defaultProfiles, validateProfiles, whiteColor, whiteSteps } from '../src/profiles.js';

async function until(test, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!test()) {
    if (Date.now() > end) throw new Error('Timed out waiting for Home Assistant integration.');
    await delay(15);
  }
}
let counter = 0;
function makeState(id, state, name = id) {
  const stamp = new Date(Date.now() + counter++).toISOString();
  return {
    entity_id: id,
    state,
    attributes: {
      friendly_name: name,
      device_class: id.startsWith('binary_sensor') ? 'motion' : '',
    },
    last_updated: stamp,
    last_changed: stamp,
  };
}
async function fakeHA() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const states = new Map([
    ['binary_sensor.entrance', makeState('binary_sensor.entrance', 'on', 'Entrance PIR')],
    ['binary_sensor.bend', makeState('binary_sensor.bend', 'off', 'Bend PIR')],
    ['event.door', makeState('event.door', '2026-01-01T00:00:00Z', 'Door event')],
  ]);
  const clients = new Map();
  server.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.12.0' }));
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'auth') {
        if (message.access_token === 'test-token')
          socket.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.12.0' }));
        else {
          socket.send(JSON.stringify({ type: 'auth_invalid', message: 'bad token' }));
          socket.close();
        }
      } else if (message.type === 'subscribe_events') {
        clients.set(socket, message.id);
        socket.send(
          JSON.stringify({ id: message.id, type: 'result', success: true, result: null }),
        );
      } else if (message.type === 'get_states')
        socket.send(
          JSON.stringify({
            id: message.id,
            type: 'result',
            success: true,
            result: [...states.values()],
          }),
        );
    });
    socket.on('close', () => clients.delete(socket));
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    states,
    change(id, value, firedAt) {
      const old = states.get(id),
        next = makeState(id, value, old?.attributes.friendly_name);
      states.set(id, next);
      for (const [socket, subscription] of clients)
        socket.send(
          JSON.stringify({
            id: subscription,
            type: 'event',
            event: {
              event_type: 'state_changed',
              time_fired: firedAt,
              data: { entity_id: id, old_state: old, new_state: next },
            },
          }),
        );
    },
    disconnect() {
      for (const socket of server.clients) socket.close();
    },
    close() {
      for (const socket of server.clients) socket.terminate();
      server.close();
    },
  };
}
async function fakeBroker() {
  const broker = await Aedes.createBroker();
  const server = createServer(broker.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `mqtt://127.0.0.1:${server.address().port}`,
    close: async () => {
      await new Promise((r) => broker.close(r));
      server.close();
    },
  };
}

test('HA motion timing ends on the first non-black DDP send, not a black frame or retrigger', async () => {
  const fake = await fakeHA();
  const directory = mkdtempSync(join(tmpdir(), 'luminpath-timing-'));
  const runtime = new LiveRuntime();
  const automation = new Automation(runtime, new ConfigStore(directory));
  const receiver = createSocket('udp4');
  const packets = [];
  receiver.on('message', (packet) => packets.push(packet));
  try {
    receiver.bind(0, '127.0.0.1');
    await once(receiver, 'listening');
    automation.configureHA({ url: fake.url, token: 'test-token' });
    await until(() => automation.ha.status === 'connected');
    const layout = structuredClone(exampleLayout);
    layout.sensors[0].entity = 'binary_sensor.bend';
    layout.sensors[1].entity = 'event.door';
    layout.sensors[1].triggerMode = 'event';
    automation.start({
      layout,
      settings: { ...defaultSettings, hold: 0, fade: 0.1 },
      controllers: [
        {
          id: 'WLED A',
          type: 'ddp',
          host: '127.0.0.1',
          port: receiver.address().port,
          pixelCount: 1080,
        },
      ],
    });
    await until(() => packets.length >= 3);
    assert.ok(packets.every((packet) => !packet.subarray(10).some(Boolean)));
    assert.equal(automation.monitor().targetFps, 5);
    const firedAt = Date.now() - 50;
    fake.change('binary_sensor.bend', 'on', new Date(firedAt).toISOString());
    await until(() => runtime.session.events[0]?.ddp?.status === 'sent');
    const { ddp, timestamp } = automation.monitor().events[0];
    assert.equal(timestamp, firedAt);
    assert.equal(automation.monitor().targetFps, 30);
    assert.equal(ddp.controller, 'WLED A');
    assert.ok(ddp.localMs >= 0);
    assert.ok(ddp.totalMs >= 50 + ddp.localMs);
    await until(() => packets.some((packet) => packet.subarray(10).some(Boolean)));
    fake.change('event.door', '2026-01-01T00:00:01Z');
    await until(() => runtime.session.events.length === 2);
    assert.equal(automation.monitor().events[1].ddp.status, 'already-lit');
    assert.deepEqual(automation.monitor().events[0].ddp, ddp);
    fake.change('binary_sensor.bend', 'off');
    await until(() => !runtime.session.activity.sources.get('sensor-a').occupied);
    await until(() => !runtime.session.outputs.get('WLED A').slot.lastFrame.some(Boolean));
    assert.equal(automation.monitor().targetFps, 5);
    fake.change('event.door', '2026-01-01T00:00:02Z');
    await until(() => runtime.session.events[2]?.ddp?.status === 'sent');
    assert.equal(automation.monitor().events[2].ddp.totalMs, null);
  } finally {
    automation.close();
    runtime.close();
    receiver.close();
    fake.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('idle automation wakes asynchronously on motion and keeps the active rate through the fade', async () => {
  const runtime = new LiveRuntime();
  try {
    const { token } = runtime.start(
      { layout: exampleLayout, settings: { ...defaultSettings, hold: 0, fade: 0.3 }, fps: 30 },
      { unattended: true },
    );
    const session = runtime.session;
    assert.equal(runtime.status(token).targetFps, 5);
    const idleTimer = session.timer;
    const frames = session.frames;
    runtime.setOccupancy('sensor-a', true);
    assert.notEqual(session.timer, idleTimer);
    const wakeTimer = session.timer;
    runtime.trigger(session, 'sensor-b');
    assert.equal(session.timer, wakeTimer);
    assert.equal(session.frames, frames);
    await until(() => session.frames > frames);
    assert.equal(runtime.status(token).targetFps, 30);
    await until(() => session.lit > 0);
    runtime.setOccupancy('sensor-a', false);
    await until(() => session.time > session.activity.sources.get('sensor-b').until);
    assert.equal(runtime.status(token).targetFps, 30);
    await until(() => session.idle);
    assert.equal(session.lit, 0);
    assert.equal(runtime.status(token).targetFps, 5);
    runtime.trigger(session, 'sensor-c');
    const stoppedAt = session.frames;
    runtime.stop();
    await delay(50);
    assert.equal(session.frames, stoppedAt);
  } finally {
    runtime.close();
  }
});

test('motion between render ticks uses the arrival time for occupancy and event sensors', () => {
  const runtime = new LiveRuntime();
  try {
    runtime.start({ layout: exampleLayout, fps: 30 }, { unattended: true });
    const session = runtime.session;
    session.lastTick = performance.now() - 15;
    runtime.setOccupancy('sensor-a', true);
    runtime.trigger(session, 'sensor-b');
    clearTimeout(session.timer);
    for (const id of ['sensor-a', 'sensor-b']) {
      assert.ok(session.activity.sources.get(id).started >= session.time + 0.015);
    }
    runtime.tick(session);
    assert.ok(session.events.every((event) => event.time <= session.time));
    assert.ok(session.events.every((event) => Math.abs(Date.now() - event.timestamp) < 1000));
    assert.equal(validateSettings({}).startAtNearestLed, true);
    assert.equal(validateSettings({ startAtNearestLed: false }).startAtNearestLed, false);
    assert.throws(() => validateSettings({ startAtNearestLed: 'false' }), /wave start/);
  } finally {
    runtime.close();
  }
});

test('real HA occupancy holds a wave until the sensor clears, including repeated on states', () => {
  const a = new Activity(),
    s = { ...defaultSettings, hold: 1, fade: 1 };
  assert.equal(a.setOccupied('a', 0, true, s), true);
  assert.equal(a.setOccupied('a', 20, true, s), false);
  assert.equal(a.active(20, s)[0].started, 0);
  assert.equal(a.setOccupied('a', 20, false, s), true);
  assert.equal(a.active(20.5, s).length, 1);
  assert.equal(a.active(22.1, s).length, 0);
});
test('HA WebSocket authenticates, subscribes, reads initial entities, and reconnects', async () => {
  const fake = await fakeHA();
  const events = [];
  let snapshots = 0;
  const ha = new HAClient({
    onReady: () => snapshots++,
    onState: (id, state) => events.push([id, state?.state]),
  });
  try {
    ha.configure({ url: fake.url, token: 'test-token' });
    await until(() => ha.status === 'connected');
    assert.equal(ha.entities().length, 3);
    assert.equal(ha.states.get('binary_sensor.entrance').state, 'on');
    fake.change('binary_sensor.bend', 'on');
    await until(() => events.length === 1);
    assert.deepEqual(events[0], ['binary_sensor.bend', 'on']);
    fake.disconnect();
    await until(() => ha.status === 'reconnecting');
    await until(() => snapshots === 2);
    assert.equal(ha.states.get('binary_sensor.bend').state, 'on');
    ha.configure({ url: fake.url, token: 'invalid' });
    await until(() => ha.status === 'auth_error');
    assert.equal(ha.states.size, 0);
  } finally {
    ha.close();
    fake.close();
  }
});
test('profile names and levels are validated and white slider settings round-trip', () => {
  const profile = { name: 'Late walk', brightness: 0.2, color: whiteColor(2700) };
  assert.equal(whiteSteps.get(profile.color), 2700);
  assert.equal(whiteSteps.get(whiteColor(6500)), 6500);
  assert.deepEqual(validateProfiles([profile]), [profile]);
  for (const invalid of [
    { name: 'CUSTOM' },
    { name: '  ' },
    { brightness: 101 },
    { color: 'blue' },
  ])
    assert.throws(() => validateProfiles([{ ...profile, ...invalid }]));
  assert.throws(() => validateProfiles([profile, { ...profile, name: ' late WALK ' }]));
});

test('MQTT discovery exposes light, mode, profile, precision brightness, effect and timings', () => {
  const entries = discoveryEntries('test');
  assert.ok(
    entries.some(
      (e) =>
        e.topic === 'homeassistant/light/luminpath_test/light/config' &&
        e.payload.schema === 'json',
    ),
  );
  const controls = entries.filter((e) => e.payload.command_topic);
  assert.equal(controls.length, 13);
  const override = entries.find((e) => e.topic.endsWith('/override/config'));
  assert.deepEqual(override.payload.options, ['OFF', 'ON', 'Automatic']);
  for (const control of controls) {
    assert.equal(
      control.payload.command_topic,
      control.payload.state_topic.replace('/state', '/set'),
    );
    assert.equal(control.payload.retain, false);
  }
  const precise = entries.find((e) => e.topic.includes('/brightness/config'));
  assert.equal(precise.payload.step, 0.1);
  assert.equal(precise.payload.min, 0);
  assert.ok(
    entries.every(
      (e) =>
        e.payload.device.identifiers[0] === 'luminpath_test' &&
        e.payload.availability_topic === 'luminpath/test/availability',
    ),
  );
});
test('HA motion, rapid succession, MQTT controls and persisted unattended restart work end to end', async () => {
  const fake = await fakeHA(),
    broker = await fakeBroker(),
    directory = mkdtempSync(join(tmpdir(), 'luminpath-ha-'));
  let runtime = new LiveRuntime({ leaseMs: 100 }),
    store = new ConfigStore(directory),
    automation = new Automation(runtime, store),
    observer;
  const messages = new Map();
  try {
    automation.configureHA({ url: fake.url, token: 'test-token' });
    automation.configureMQTT({ url: broker.url });
    await until(
      () => automation.ha.status === 'connected' && automation.mqtt.status === 'connected',
    );
    observer = mqtt.connect(broker.url);
    await once(observer, 'connect');
    observer.on('message', (topic, payload) => messages.set(topic, payload.toString()));
    await observer.subscribeAsync(['homeassistant/#', `luminpath/${store.data.id}/#`]);
    const base = `luminpath/${store.data.id}`;
    await until(() => messages.has(`homeassistant/light/luminpath_${store.data.id}/light/config`));
    const layout = structuredClone(exampleLayout);
    layout.sensors[0].entity = 'binary_sensor.entrance';
    layout.sensors[1].entity = 'binary_sensor.bend';
    layout.sensors[2].entity = 'event.door';
    layout.sensors[2].triggerMode = 'event';
    automation.start({
      layout,
      settings: { ...defaultSettings, hold: 0, fade: 0.1 },
      controllers: [],
      fps: 30,
    });
    await until(() => messages.get(`${base}/availability`) === 'online');
    assert.equal(
      runtime.session.activity.active(runtime.session.time, runtime.session.settings).length,
      1,
    );
    await until(() => runtime.session.outputs.get('WLED A').slot.lastFrame?.some(Boolean));
    const rgb = Buffer.from(automation.monitor().rgb, 'base64');
    const { pixels } = runtime.session.compiled;
    assert.equal(rgb.length, pixels.length * 3);
    for (const [index, pixel] of pixels.entries()) {
      const sent = runtime.session.outputs.get(pixel.controller).slot.adapter.frame;
      assert.deepEqual(
        rgb.subarray(index * 3, index * 3 + 3),
        Buffer.from(sent.subarray(pixel.address * 3, pixel.address * 3 + 3)),
      );
    }
    const entries = discoveryEntries(store.data.id, layout.sensors);
    const [entrance, bend, door, unlinked] = layout.sensors.map((sensor) =>
      entries.find((entry) => entry.payload.name === sensor.name),
    );
    assert.ok(entrance.topic.includes('/binary_sensor/'));
    assert.ok(door.topic.includes('/event/'));
    assert.equal(entrance.payload.command_topic, undefined);
    const availability = (entry) => entry.payload.availability[1].topic;
    await until(
      () =>
        messages.get(entrance.payload.state_topic) === 'ON' &&
        messages.get(bend.payload.state_topic) === 'OFF' &&
        messages.get(availability(unlinked)) === 'offline',
    );
    const first = runtime.session.activity.sources.get('sensor-a').started;
    fake.change('binary_sensor.bend', 'on');
    fake.change('binary_sensor.entrance', 'on');
    await until(() => runtime.session.activity.sources.get('sensor-b')?.occupied);
    assert.equal(runtime.session.activity.sources.get('sensor-a').started, first);
    assert.equal(runtime.session.events.length, 2);
    fake.change('event.door', '2026-01-01T00:00:01Z');
    await until(() => runtime.session.activity.sources.has('sensor-c'));
    await until(() => messages.get(door.payload.state_topic) === '{"event_type":"motion"}');
    await until(() => messages.get(bend.payload.state_topic) === 'ON');
    fake.change('binary_sensor.entrance', 'off');
    await until(() => !runtime.session.activity.sources.get('sensor-a').occupied);
    await until(() => messages.get(entrance.payload.state_topic) === 'OFF');
    await delay(150);
    assert.ok(
      runtime.session.activity
        .active(runtime.session.time, runtime.session.settings)
        .some((s) => s.id === 'sensor-b'),
    );
    for (const [key, value] of Object.entries({
      rise: 0.4,
      minimum: 2,
      maxSpacing: 0.5,
      motionDuration: 1.2,
      speed: 3,
      hold: 2,
      fade: 0.5,
      effect: 'ripple',
    })) {
      await observer.publishAsync(`${base}/${key}/set`, String(value));
      await until(
        () =>
          runtime.session.settings[key] === value &&
          messages.get(`${base}/${key}/state`) === String(value),
      );
    }
    await observer.publishAsync(`${base}/profile/set`, 'night');
    await until(() => runtime.session.settings.brightness === 0.1);
    await until(() => messages.get(`${base}/brightness/state`) === '0.1');
    assert.equal(messages.get(`${base}/profile/state`), 'night');
    assert.equal(runtime.session.mode, 'auto');
    await observer.publishAsync(`${base}/brightness/set`, '0.2');
    await until(() => runtime.session.settings.brightness === 0.2);
    assert.equal(automation.installation.profile, 'custom');
    for (const [value, mode] of [['ON', 'manual'], ['OFF', 'off'], ['Automatic', 'auto']]) {
      await observer.publishAsync(`${base}/override/set`, value);
      await until(() => messages.get(`${base}/override/state`) === value);
      assert.equal(runtime.session.mode, mode);
      assert.equal(runtime.session.settings.brightness, 0.2);
      if (mode !== 'auto') await until(() => (runtime.session.lit > 0) === (mode === 'manual'));
    }
    assert.ok(runtime.session.activity.sources.get('sensor-b')?.occupied);
    await observer.publishAsync(
      `${base}/light/set`,
      JSON.stringify({ state: 'ON', brightness: 128, color: { r: 255, g: 128, b: 64 } }),
    );
    await until(() => runtime.session.mode === 'manual');
    await until(() => messages.get(`${base}/override/state`) === 'ON');
    assert.equal(runtime.session.settings.color, '#ff8040');
    await observer.publishAsync(`${base}/light/set`, JSON.stringify({ state: 'OFF' }));
    await until(() => runtime.session.mode === 'off');
    await until(() => runtime.session.lit === 0);
    fake.change('binary_sensor.entrance', 'on');
    await until(() => messages.get(entrance.payload.state_topic) === 'ON');
    assert.equal(runtime.session.lit, 0);
    fake.change('binary_sensor.entrance', 'unavailable');
    await until(() => messages.get(availability(entrance)) === 'offline');
    await observer.publishAsync(`${base}/mode/set`, 'auto');
    await until(() => runtime.session.mode === 'auto');
    assert.ok(runtime.session.activity.sources.get('sensor-b')?.occupied);
    const profileTopic = `homeassistant/select/luminpath_${store.data.id}/profile/config`;
    const late = { name: 'Late walk', brightness: 0.2, color: whiteColor(2700) };
    automation.saveProfiles({ profiles: [...defaultProfiles, late] });
    await until(() => JSON.parse(messages.get(profileTopic)).options.includes('Late walk'));
    await observer.publishAsync(`${base}/profile/set`, 'Late walk');
    await until(() => messages.get(`${base}/profile/state`) === 'Late walk');
    assert.equal(runtime.session.settings.color, late.color);
    assert.equal(runtime.session.settings.brightness, 0.2);
    const edited = {
      ...late,
      brightness: 3.5,
      color: whiteColor(6500),
      boost: { sensorId: 'sensor-a', distance: 2, brightness: 8 },
    };
    automation.saveProfiles({ profiles: [...defaultProfiles, edited] });
    await until(() => messages.get(`${base}/brightness/state`) === '3.5');
    assert.equal(runtime.session.settings.color, edited.color);
    assert.equal(runtime.session.mode, 'auto');
    assert.equal(JSON.stringify(automation.status()).includes('test-token'), false);
    assert.equal(statSync(store.path).mode & 0o777, 0o600);
    assert.ok(readFileSync(store.path, 'utf8').includes('test-token'));
    await delay(250);
    assert.equal(automation.running, true); // no browser heartbeat
    automation.close();
    runtime.close();
    await delay(100);
    store = new ConfigStore(directory);
    runtime = new LiveRuntime({ leaseMs: 100 });
    automation = new Automation(runtime, store);
    await until(() => automation.ha.status === 'connected' && automation.running);
    assert.equal(runtime.session.mode, 'auto');
    assert.equal(runtime.session.settings.color, edited.color);
    assert.equal(automation.installation.profile, 'Late walk');
    assert.deepEqual(runtime.session.boost, edited.boost);
    assert.deepEqual(automation.status().automation.profiles.at(-1), edited);
    automation.control('brightness', 0.5);
    assert.equal(automation.installation.profile, 'custom');
    assert.deepEqual(runtime.session.boost, edited.boost);
    fake.change('binary_sensor.entrance', 'on');
    const near = runtime.session.compiled.distances.get('sensor-a').findIndex((d) => d < 1.5);
    await until(() => Buffer.from(automation.monitor().rgb, 'base64')[near * 3] === 20);
    automation.control('profile', 'custom');
    assert.equal(runtime.session.boost, undefined);
    automation.control('profile', 'Late walk');
    automation.saveProfiles({ profiles: defaultProfiles });
    await until(() => !JSON.parse(messages.get(profileTopic)).options.includes('Late walk'));
    assert.equal(automation.installation.profile, 'custom');
    assert.equal(runtime.session.settings.color, edited.color);
    assert.equal(runtime.session.boost, undefined);
    assert.ok(runtime.session.activity.sources.get('sensor-b')?.occupied);
    const revised = structuredClone(layout);
    revised.sensors[0].name = 'Renamed detector';
    revised.sensors.pop();
    await observer.publishAsync(`${base}/profile/set`, 'night');
    await until(() => automation.installation.profile === 'night');
    automation.start({
      layout: revised,
      settings: defaultSettings,
      controllers: [],
      keepControls: true,
    });
    assert.equal(automation.installation.profile, 'night');
    assert.equal(runtime.session.settings.brightness, 0.1);
    await until(
      () =>
        messages.get(unlinked.topic) === '' &&
        JSON.parse(messages.get(entrance.topic)).name === 'Renamed detector',
    );
    automation.stop();
    assert.equal(store.data.installation.enabled, false);
    await until(() => messages.get(`${base}/availability`) === 'offline');
  } finally {
    automation.close();
    runtime.close();
    if (observer) await observer.endAsync(true);
    await broker.close();
    fake.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a silent Home Assistant connection expires and clears stale entity states', async () => {
  const fake = await fakeHA();
  let lost = 0;
  const client = new HAClient({ heartbeatMs: 30, onDisconnect: () => lost++ });
  try {
    client.configure({ url: fake.url, token: 'test-token' });
    await until(() => client.status === 'connected');
    const previous = lost;
    await until(() => client.status === 'reconnecting');
    assert.ok(lost > previous);
    assert.equal(client.states.size, 0);
    assert.match(client.error, /heartbeat/);
  } finally {
    client.close();
    fake.close();
  }
});

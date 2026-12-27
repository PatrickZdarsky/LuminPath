import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { supervisorConnection, isSupervisorPeer } from '../backend/supervisor.js';
import { websocketUrl } from '../backend/ha-client.js';
import { Automation } from '../backend/automation.js';
import { ConfigStore } from '../backend/config-store.js';
import { LiveRuntime } from '../backend/live.js';
import { exampleLayout, defaultSettings } from '../src/example.js';

test('add-on mode uses Supervisor WebSocket and authenticated MQTT service lookup', async () => {
  const calls = [];
  const env = { LUMINPATH_HA_ADDON: '1', SUPERVISOR_TOKEN: 'test-token' };
  const supervisor = supervisorConnection(env, async (url, options) => {
    calls.push({ url, options });
    return new Response(
      JSON.stringify({
        result: 'ok',
        data: {
          host: 'core-mosquitto',
          port: 1883,
          username: 'addons',
          password: 'broker-secret',
          ssl: false,
        },
      }),
    );
  });
  assert.equal(websocketUrl(supervisor.ha.url), 'ws://supervisor/core/websocket');
  assert.equal(
    websocketUrl('http://homeassistant.local:8123'),
    'ws://homeassistant.local:8123/api/websocket',
  );
  assert.deepEqual(await supervisor.mqttService(), {
    url: 'mqtt://core-mosquitto:1883',
    username: 'addons',
    password: 'broker-secret',
    protocolVersion: 4,
  });
  assert.equal(calls[0].url, 'http://supervisor/services/mqtt');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-token');
  assert.equal(supervisorConnection({}), null);
  assert.throws(() => supervisorConnection({ LUMINPATH_HA_ADDON: '1' }), /token is missing/);
});
test('lack of a registered broker is optional and ingress trusts only the Supervisor network peer', async () => {
  const supervisor = supervisorConnection(
    { LUMINPATH_HA_ADDON: '1', SUPERVISOR_TOKEN: 'test' },
    async () => new Response(null, { status: 404 }),
  );
  assert.equal(await supervisor.mqttService(), null);
  assert.equal(isSupervisorPeer('172.30.32.2'), true);
  assert.equal(isSupervisorPeer('::ffff:172.30.32.2'), true);
  assert.equal(isSupervisorPeer('172.30.32.3'), false);
  assert.equal(isSupervisorPeer('127.0.0.1'), false);
});
test('Supervisor-managed connection and broker credentials remain runtime-only; draft and applied installation persist', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'luminpath-supervisor-'));
  const store = new ConfigStore(directory);
  const runtime = new LiveRuntime();
  let service = null;
  const managed = {
    ha: { url: 'ws://127.0.0.1:1/core/websocket', token: 'supervisor-test-secret' },
    mqttService: async () => service,
  };
  const automation = new Automation(runtime, store, managed);
  try {
    assert.equal(automation.status().ha.managed, true);
    assert.throws(
      () => automation.configureHA({ url: 'http://other-ha', token: 'manual' }),
      /managed automatically/,
    );
    await delay(10);
    service = {
      url: 'mqtt://127.0.0.1:1',
      username: 'addons',
      password: 'broker-test-secret',
      protocolVersion: 4,
    };
    await automation.refreshSupervisorMQTT();
    assert.equal(automation.status().mqtt.managed, true);
    const layout = structuredClone(exampleLayout);
    layout.sensors[0].entity = 'binary_sensor.entrance';
    automation.start({ layout, settings: defaultSettings, controllers: [], fps: 30 });
    const persisted = readFileSync(store.path, 'utf8');
    assert.ok(
      !persisted.includes('supervisor-test-secret') && !persisted.includes('broker-test-secret'),
    );
    assert.equal(store.data.draft.layout.name, layout.name);
    assert.equal(store.data.installation.enabled, true);
    automation.configureMQTT({ disconnect: true });
    assert.equal(automation.mqttConfig, null);
    await automation.refreshSupervisorMQTT();
    assert.equal(automation.mqttConfig, null);
    automation.configureMQTT({ useSupervisor: true });
    assert.equal(automation.mqttConfig.password, 'broker-test-secret');
    automation.stop();
    assert.equal(store.data.installation.enabled, false);
  } finally {
    automation.close();
    runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

import { createHash } from 'node:crypto';
import mqtt from 'mqtt';

import { defaultProfiles } from '../src/profiles.js';

export const overrideStates = { off: 'OFF', manual: 'ON', auto: 'Automatic' };

export const numberControls = {
  brightness: { name: 'Brightness percentage', min: 0, max: 100, step: 0.1, unit: '%' },
  speed: { name: 'Wave speed', min: 0.5, max: 10, step: 0.5, unit: 'm/s' },
  hold: { name: 'Hold time', min: 0, max: 30, step: 0.5, unit: 's' },
  rise: { name: 'Front fade', min: 0.05, max: 1, step: 0.01, unit: 's' },
  minimum: { name: 'Minimum LED level', min: 0.1, max: 100, step: 0.1, unit: '%' },
  maxSpacing: { name: 'Maximum LED spacing', min: 0.02, max: 5, step: 0.01, unit: 'm' },
  motionDuration: { name: 'Event duration', min: 0, max: 60, step: 0.1, unit: 's' },
  fade: { name: 'Release fade', min: 0.1, max: 8, step: 0.1, unit: 's' },
};

const sensorKeys = new WeakMap();
function sensorKey(sensor) {
  if (sensorKeys.has(sensor)) return sensorKeys.get(sensor);
  // IDs from imported plans can contain MQTT separators or wildcards.
  const key = 'motion_' + createHash('sha256').update(sensor.id).digest('hex').slice(0, 20);
  sensorKeys.set(sensor, key);
  return key;
}

export function discoveryEntries(id, sensors = [], profiles = defaultProfiles) {
  const base = `luminpath/${id}`,
    device = {
      identifiers: [`luminpath_${id}`],
      name: 'LuminPath',
      manufacturer: 'LuminPath',
      model: 'Spatial lighting controller',
    };
  const common = {
    device,
    availability_topic: `${base}/availability`,
    payload_available: 'online',
    payload_not_available: 'offline',
  };
  const entity = (component, key, props, command = true) => ({
    topic: `homeassistant/${component}/luminpath_${id}/${key}/config`,
    payload: {
      ...common,
      unique_id: `luminpath_${id}_${key}`,
      state_topic: `${base}/${key}/state`,
      ...(command ? { command_topic: `${base}/${key}/set`, retain: false } : {}),
      ...props,
    },
  });
  return [
    entity('light', 'light', {
      name: null,
      schema: 'json',
      brightness: true,
      brightness_scale: 255,
      supported_color_modes: ['rgb'],
      flash: false,
      transition: false,
      icon: 'mdi:led-strip-variant',
    }),
    entity('select', 'mode', {
      name: 'Lighting mode',
      options: ['auto', 'manual', 'off'],
      icon: 'mdi:motion-sensor',
    }),
    entity('select', 'override', {
      name: 'Override',
      options: Object.values(overrideStates),
      icon: 'mdi:light-switch',
    }),
    entity('select', 'profile', {
      name: 'Brightness profile',
      options: [...profiles.map((profile) => profile.name), 'custom'],
      icon: 'mdi:theme-light-dark',
    }),
    entity('select', 'effect', {
      name: 'Spatial effect',
      options: ['flood', 'ripple'],
      icon: 'mdi:animation-play',
    }),
    ...Object.entries(numberControls).map(([key, c]) =>
      entity('number', key, {
        name: c.name,
        min: c.min,
        max: c.max,
        step: c.step,
        unit_of_measurement: c.unit,
        mode: 'box',
        ...(key === 'brightness' ? {} : { entity_category: 'config' }),
      }),
    ),
    ...sensors.map((sensor) => {
      const key = sensorKey(sensor);
      const event = sensor.triggerMode === 'event';
      const entry = entity(
        event ? 'event' : 'binary_sensor',
        key,
        {
          name: sensor.name || 'Motion',
          icon: 'mdi:motion-sensor',
          ...(event ? { event_types: ['motion'] } : { device_class: 'motion' }),
        },
        false,
      );
      const { payload } = entry;
      delete payload.availability_topic;
      payload.availability = [
        { topic: common.availability_topic },
        { topic: `${base}/${key}/availability` },
      ];
      payload.availability_mode = 'all';
      return entry;
    }),
    entity(
      'binary_sensor',
      'ha_connection',
      {
        name: 'Home Assistant connection',
        device_class: 'connectivity',
        entity_category: 'diagnostic',
        payload_on: 'ON',
        payload_off: 'OFF',
      },
      false,
    ),
    entity(
      'sensor',
      'active_sensors',
      { name: 'Active motion sources', entity_category: 'diagnostic', icon: 'mdi:motion-sensor' },
      false,
    ),
    entity(
      'sensor',
      'output_errors',
      { name: 'Output errors', entity_category: 'diagnostic', icon: 'mdi:alert-circle-outline' },
      false,
    ),
  ];
}

export function mqttUrl(value) {
  const url = new URL(value);
  if (
    !['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Use an MQTT broker URL, such as mqtt://homeassistant.local:1883.');
  return url.href;
}

export class MqttHA {
  constructor(id, { onCommand, getState, store }) {
    this.id = id;
    this.base = `luminpath/${id}`;
    this.onCommand = onCommand;
    this.getState = getState;
    this.store = store;
    this.sensors = null;
    this.client = null;
    this.status = 'disconnected';
    this.error = null;
    this.published = new Map();
  }
  configure(config) {
    this.close();
    if (!config?.url) return;
    const url = mqttUrl(config.url);
    this.status = 'connecting';
    this.error = null;
    const client = mqtt.connect(url, {
      clientId: `luminpath_${this.id}`,
      username: config.username || undefined,
      password: config.password || undefined,
      clean: true,
      protocolVersion: config.protocolVersion === 3 ? 3 : 4,
      reconnectPeriod: 2000,
      connectTimeout: 5000,
      will: { topic: `${this.base}/availability`, payload: 'offline', qos: 1, retain: true },
    });
    this.client = client;
    client.on('connect', () => {
      if (this.client !== client) return;
      this.status = 'connected';
      this.error = null;
      client.subscribe([`${this.base}/+/set`, 'homeassistant/status'], { qos: 1 });
      this.discover();
    });
    client.on('reconnect', () => {
      if (this.client === client) this.status = 'reconnecting';
    });
    client.on('offline', () => {
      if (this.client === client) this.status = 'reconnecting';
    });
    client.on('error', (error) => {
      if (this.client === client) this.error = error.message;
    });
    client.on('message', (topic, payload, packet) => {
      if (this.client !== client) return;
      if (topic === 'homeassistant/status') {
        if (payload.toString() === 'online') this.discover();
        return;
      }
      if (packet.retain) return;
      const key = topic.slice(this.base.length + 1, -4);
      if (!['light', 'mode', 'override', 'profile', 'effect', ...Object.keys(numberControls)].includes(key))
        return;
      try {
        this.onCommand(key, payload.toString());
        this.error = null;
      } catch (error) {
        this.error = error.message;
      }
      this.publishState();
    });
  }
  publish(topic, payload, force = false) {
    if (!this.client?.connected) return;
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    if (!force && this.published.get(topic) === text) return;
    if (text) this.published.set(topic, text);
    else this.published.delete(topic);
    this.client.publish(topic, text, { qos: 1, retain: true });
  }
  discover() {
    this.published.clear();
    this.sensors = null;
    this.publishState(true);
  }
  syncDiscovery(sensors) {
    const profiles = this.store.data.profiles;
    if (this.sensors === sensors && this.profiles === profiles) return;
    const entries = discoveryEntries(this.id, sensors, profiles);
    const topics = entries.map(({ topic }) => topic);
    const previous = this.store.data.mqttDiscovery || [];
    const current = new Set(topics);
    for (const topic of previous) {
      if (current.has(topic)) continue;
      // Remove retained discovery and state when a marker is deleted or changes type.
      const key = topic.split('/').at(-2);
      this.publish(topic, '', true);
      this.publish(`${this.base}/${key}/state`, '', true);
      this.publish(`${this.base}/${key}/availability`, '', true);
    }
    for (const { topic, payload } of entries) this.publish(topic, payload);
    if (JSON.stringify(previous) !== JSON.stringify(topics)) {
      this.store.data.mqttDiscovery = topics;
      try {
        this.store.save();
      } catch (error) {
        this.store.data.mqttDiscovery = previous;
        this.error = error.message;
        return;
      }
    }
    this.sensors = sensors;
    this.profiles = profiles;
  }
  motionEvent(sensor) {
    if (!this.client?.connected) return;
    this.client.publish(
      `${this.base}/${sensorKey(sensor)}/state`,
      JSON.stringify({ event_type: 'motion' }),
      { qos: 1, retain: false },
    );
  }
  publishState(force = false) {
    if (!this.client?.connected) return;
    const state = this.getState();
    this.syncDiscovery(state.sensors);
    this.publish(`${this.base}/availability`, state.active ? 'online' : 'offline', force);
    if (!state.active) return;
    const { settings, mode, profile, lit, haConnected, activeSensors, outputErrors } = state;
    for (const sensor of state.sensors) {
      const topic = `${this.base}/${sensorKey(sensor)}`;
      const input = state.input(sensor);
      if (input !== null && sensor.triggerMode !== 'event')
        this.publish(`${topic}/state`, input ? 'ON' : 'OFF', force);
      this.publish(`${topic}/availability`, input === null ? 'offline' : 'online', force);
    }
    const [r, g, b] = settings.color
      .slice(1)
      .match(/.{2}/g)
      .map((v) => parseInt(v, 16));
    const values = {
      light: {
        state: lit > 0 ? 'ON' : 'OFF',
        brightness:
          settings.brightness > 0 ? Math.max(1, Math.round((settings.brightness * 255) / 100)) : 0,
        color_mode: 'rgb',
        color: { r, g, b },
      },
      mode,
      override: overrideStates[mode],
      profile,
      effect: settings.effect,
      ...Object.fromEntries(Object.keys(numberControls).map((key) => [key, String(settings[key])])),
      ha_connection: haConnected ? 'ON' : 'OFF',
      active_sensors: String(activeSensors),
      output_errors: String(outputErrors),
    };
    for (const [key, value] of Object.entries(values))
      this.publish(`${this.base}/${key}/state`, value, force);
  }
  close() {
    const client = this.client;
    this.client = null;
    this.status = 'disconnected';
    this.error = null;
    this.published.clear();
    if (client) {
      if (client.connected) {
        client.publish(`${this.base}/availability`, 'offline', { qos: 1, retain: true });
        client.end(false);
      } else client.end(true);
    }
  }
}

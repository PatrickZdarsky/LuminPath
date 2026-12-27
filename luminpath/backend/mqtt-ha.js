import mqtt from 'mqtt';

export const profiles = {
  day: { brightness: 45, color: '#ffc58c' },
  evening: { brightness: 10, color: '#ffb273' },
  night: { brightness: 0.1, color: '#ffb47c' },
};
export const numberControls = {
  brightness: { name: 'Brightness percentage', min: 0, max: 100, step: 0.1, unit: '%' },
  speed: { name: 'Wave speed', min: 0.5, max: 10, step: 0.5, unit: 'm/s' },
  hold: { name: 'Hold time', min: 0, max: 30, step: 0.5, unit: 's' },
  fade: { name: 'Release fade', min: 0.1, max: 8, step: 0.1, unit: 's' },
};

export function discoveryEntries(id) {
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
    entity('select', 'profile', {
      name: 'Brightness profile',
      options: ['day', 'evening', 'night', 'custom'],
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
  constructor(id, { onCommand, getState }) {
    this.id = id;
    this.base = `luminpath/${id}`;
    this.onCommand = onCommand;
    this.getState = getState;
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
      if (!['light', 'mode', 'profile', 'effect', ...Object.keys(numberControls)].includes(key))
        return;
      try {
        this.onCommand(key, payload.toString());
        this.error = null;
      } catch (error) {
        this.error = error.message;
      }
      this.publishState(true);
    });
  }
  publish(topic, payload, force = false) {
    if (!this.client?.connected) return;
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    if (!force && this.published.get(topic) === text) return;
    this.published.set(topic, text);
    this.client.publish(topic, text, { qos: 1, retain: true });
  }
  discover() {
    this.published.clear();
    for (const { topic, payload } of discoveryEntries(this.id)) this.publish(topic, payload, true);
    this.publishState(true);
  }
  publishState(force = false) {
    const state = this.getState();
    this.publish(`${this.base}/availability`, state.active ? 'online' : 'offline', force);
    if (!state.active) return;
    const { settings, mode, profile, lit, haConnected, activeSensors, outputErrors } = state;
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
      profile,
      effect: settings.effect,
      brightness: String(settings.brightness),
      speed: String(settings.speed),
      hold: String(settings.hold),
      fade: String(settings.fade),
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

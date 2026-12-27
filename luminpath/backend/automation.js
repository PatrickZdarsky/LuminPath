import { compileLayout } from '../src/geometry.js';
import { prepareControllers } from './output-dispatch.js';
import { validateSettings } from './live.js';
import { HAClient, websocketUrl } from './ha-client.js';
import { MqttHA, mqttUrl, numberControls, profiles } from './mqtt-ha.js';

const usable = (state) => state && !['unknown', 'unavailable'].includes(state.state);
const modeValues = ['auto', 'manual', 'off'];
function profileFor(settings) {
  return (
    Object.entries(profiles).find(
      ([, profile]) =>
        profile.brightness === settings.brightness && profile.color === settings.color,
    )?.[0] || 'custom'
  );
}

export class Automation {
  constructor(runtime, store, supervisor = null) {
    this.runtime = runtime;
    this.store = store;
    this.error = null;
    this.supervisor = supervisor;
    this.managedMQTT = null;
    this.mqttLookupError = null;
    this.closed = false;
    this.ha = new HAClient({
      onReady: () => this.reconcile(),
      onState: (id, state, previous) => this.entityChanged(id, state, previous),
      onDisconnect: () => this.releaseSensors(),
    });
    this.mqtt = new MqttHA(store.data.id, {
      onCommand: (key, payload) => this.control(key, payload),
      getState: () => this.mqttState(),
    });
    if (this.haConfig) this.ha.configure(this.haConfig);
    if (store.data.mqtt) this.mqtt.configure(store.data.mqtt);
    if (supervisor) {
      void this.refreshSupervisorMQTT();
      this.supervisorTimer = setInterval(() => void this.refreshSupervisorMQTT(), 30000);
    }
    if (store.data.installation?.enabled) {
      try {
        this.startSession(store.data.installation);
      } catch (error) {
        this.error = error.message;
      }
    }
    this.timer = setInterval(() => this.mqtt.publishState(), 300);
  }
  get haConfig() {
    return this.supervisor?.ha || this.store.data.ha;
  }
  get mqttConfig() {
    return this.store.data.mqtt || (!this.store.data.mqttAutoDisabled ? this.managedMQTT : null);
  }
  async refreshSupervisorMQTT() {
    if (!this.supervisor || this.mqttLookupPending || this.closed) return;
    this.mqttLookupPending = true;
    try {
      const discovered = await this.supervisor.mqttService();
      if (this.closed) return;
      const previous = this.mqttConfig;
      this.managedMQTT = discovered;
      this.mqttLookupError = null;
      if (JSON.stringify(previous) !== JSON.stringify(this.mqttConfig))
        this.mqtt.configure(this.mqttConfig);
    } catch (error) {
      this.mqttLookupError = error.message;
    } finally {
      this.mqttLookupPending = false;
    }
  }
  get running() {
    return Boolean(this.runtime.session?.unattended);
  }
  get installation() {
    return this.store.data.installation;
  }
  status() {
    const { installation } = this.store.data;
    const ha = this.haConfig,
      mqtt = this.mqttConfig;
    return {
      ha: {
        url: ha?.url || '',
        configured: Boolean(ha),
        managed: Boolean(this.supervisor),
        status: this.ha.status,
        error: this.ha.error,
        entities: this.ha.states.size,
      },
      mqtt: {
        url: mqtt?.url || '',
        username: mqtt?.username || '',
        configured: Boolean(mqtt),
        managed: Boolean(
          this.supervisor &&
          !this.store.data.mqtt &&
          !this.store.data.mqttAutoDisabled &&
          this.managedMQTT,
        ),
        supervisorAvailable: Boolean(this.supervisor),
        autoEnabled: Boolean(
          this.supervisor && !this.store.data.mqttAutoDisabled && !this.store.data.mqtt,
        ),
        serviceAvailable: Boolean(this.managedMQTT),
        passwordConfigured: Boolean(mqtt?.password),
        status: this.mqtt.status,
        error:
          this.mqtt.error ||
          (!this.store.data.mqtt && !this.store.data.mqttAutoDisabled
            ? this.mqttLookupError
            : null),
      },
      automation: {
        running: this.running,
        enabled: Boolean(installation?.enabled),
        name: installation?.layout?.name || '',
        mode: installation?.mode || 'auto',
        profile: installation?.profile || 'custom',
        activeSensors: this.running
          ? this.runtime.session.activity.active(
              this.runtime.session.time,
              this.runtime.session.settings,
            ).length
          : 0,
        error: this.error,
      },
    };
  }
  configureHA({ url, token, disconnect = false }) {
    if (this.supervisor)
      throw new Error('Home Assistant connection is managed automatically by the Supervisor.');
    const old = this.store.data.ha;
    let next = null;
    if (!disconnect) {
      url = String(url || '').trim();
      websocketUrl(url);
      token = String(token || '').trim() || (old?.url === url ? old.token : '');
      if (!token) throw new Error('Enter a long-lived Home Assistant access token.');
      next = { url, token };
    }
    this.store.data.ha = next;
    try {
      this.store.save();
    } catch (error) {
      this.store.data.ha = old;
      throw error;
    }
    this.ha.configure(next);
    return this.status();
  }
  configureMQTT({ url, username = '', password = '', disconnect = false, useSupervisor = false }) {
    const old = this.store.data.mqtt,
      oldDisabled = this.store.data.mqttAutoDisabled;
    let next = null;
    if (
      this.supervisor &&
      !disconnect &&
      !password &&
      this.managedMQTT?.url === String(url || '').trim() &&
      this.managedMQTT.username === String(username)
    )
      useSupervisor = true;
    if (useSupervisor) {
      if (!this.supervisor)
        throw new Error('Supervisor MQTT discovery is only available in the Home Assistant app.');
    } else if (!disconnect) {
      url = String(url || '').trim();
      mqttUrl(url);
      username = String(username);
      password =
        String(password) || (old?.url === url && old.username === username ? old.password : '');
      next = { url, username, password };
    }
    this.store.data.mqtt = next;
    this.store.data.mqttAutoDisabled = Boolean(disconnect);
    try {
      this.store.save();
    } catch (error) {
      this.store.data.mqtt = old;
      this.store.data.mqttAutoDisabled = oldDisabled;
      throw error;
    }
    this.mqtt.configure(this.mqttConfig);
    if (useSupervisor) void this.refreshSupervisorMQTT();
    return this.status();
  }
  entities() {
    return { status: this.ha.status, entities: this.ha.entities() };
  }
  releaseSensors() {
    if (this.running)
      for (const sensor of this.runtime.session.sensors)
        this.runtime.setOccupancy(sensor.id, false);
  }
  reconcile() {
    if (!this.running || this.runtime.session.mode !== 'auto') return;
    for (const sensor of this.runtime.session.sensors) {
      if (sensor.triggerMode === 'event') continue;
      const state = this.ha.states.get(sensor.entity);
      this.runtime.setOccupancy(
        sensor.id,
        Boolean(usable(state) && state.state === (sensor.activeState || 'on')),
      );
    }
  }
  entityChanged(entity, state, previous) {
    if (!this.running || this.runtime.session.mode !== 'auto') return;
    for (const sensor of this.runtime.session.sensors) {
      if (sensor.entity !== entity) continue;
      if (sensor.triggerMode === 'event') {
        if (usable(state) && previous && state.state !== previous.state)
          this.runtime.trigger(this.runtime.session, sensor.id);
      } else
        this.runtime.setOccupancy(
          sensor.id,
          Boolean(usable(state) && state.state === (sensor.activeState || 'on')),
        );
    }
  }
  startSession(installation) {
    const { layout, settings, controllers, fps, mode } = installation;
    const result = this.runtime.start(
      { layout, settings, controllers, fps },
      { unattended: true, mode },
    );
    this.error = null;
    this.reconcile();
    this.mqtt.publishState(true);
    return result;
  }
  start({ layout, settings, controllers, fps = 30 }) {
    if (!this.haConfig) throw new Error('Configure Home Assistant first.');
    if ((this.runtime.session && !this.running) || this.runtime.identifying)
      throw new Error('Stop hardware commissioning before starting automation.');
    const compiled = compileLayout(layout);
    prepareControllers(compiled, controllers);
    settings = validateSettings(settings);
    if (!Number.isInteger(fps) || fps < 5 || fps > 60)
      throw new Error('Choose a frame rate from 5 to 60 FPS.');
    if (!layout.sensors.some((s) => typeof s.entity === 'string' && s.entity.trim()))
      throw new Error('Link at least one motion sensor to a Home Assistant entity.');
    for (const sensor of layout.sensors) {
      if (sensor.triggerMode && !['state', 'event'].includes(sensor.triggerMode))
        throw new Error('Invalid sensor trigger mode.');
      if (sensor.activeState !== undefined && typeof sensor.activeState !== 'string')
        throw new Error('Invalid sensor active state.');
    }
    const previous = this.installation,
      previousDraft = this.store.data.draft,
      wasRunning = this.running;
    const next = {
      enabled: true,
      layout,
      settings,
      controllers,
      fps,
      mode: 'auto',
      profile: profileFor(settings),
    };
    if (wasRunning) this.runtime.stop();
    this.store.data.installation = next;
    if (this.supervisor) this.store.data.draft = { layout, settings };
    try {
      this.startSession(next);
      this.store.save();
    } catch (error) {
      if (this.running) this.runtime.stop();
      this.store.data.installation = previous;
      this.store.data.draft = previousDraft;
      if (wasRunning && previous) {
        try {
          this.startSession(previous);
        } catch (restoreError) {
          this.error = restoreError.message;
        }
      }
      throw error;
    }
    return this.monitor();
  }
  monitor() {
    if (!this.running) throw new Error('No unattended automation is running.');
    const session = this.runtime.session;
    return {
      layout: this.installation.layout,
      token: session.token,
      ...this.runtime.snapshot(session),
    };
  }
  stop() {
    if (this.running) this.runtime.stop();
    if (this.installation) {
      this.installation.enabled = false;
      this.store.save();
    }
    this.mqtt.publishState(true);
    return this.status();
  }
  liveCommand(data) {
    if (!this.running) throw new Error('Automation is not running.');
    this.runtime.require(data.token);
    if (['play', 'playback', 'walk', 'replay'].includes(data.action))
      throw new Error(
        'Unattended automation runs at real time. Stop automation to use playback controls.',
      );
    const before = this.runtime.session.settings;
    const result = this.runtime.command(data.token, data);
    if (data.action === 'reset') this.reconcile();
    if (data.settings && JSON.stringify(before) !== JSON.stringify(result.settings)) {
      this.installation.settings = result.settings;
      this.installation.profile = profileFor(result.settings);
      this.store.save();
    }
    this.mqtt.publishState(true);
    return result;
  }
  control(key, payload) {
    if (!this.running) throw new Error('Start LuminPath automation first.');
    const session = this.runtime.session,
      installation = this.installation;
    let mode = session.mode,
      settings = { ...session.settings },
      profile = installation.profile;
    if (key === 'mode') {
      if (!modeValues.includes(payload)) throw new Error('Unknown lighting mode.');
      mode = payload;
    } else if (key === 'profile') {
      if (payload === 'custom') profile = 'custom';
      else {
        if (!Object.hasOwn(profiles, payload)) throw new Error('Unknown brightness profile.');
        settings = { ...settings, ...profiles[payload] };
        profile = payload;
      }
    } else if (key === 'effect') settings.effect = payload;
    else if (Object.hasOwn(numberControls, key)) {
      if (String(payload).trim() === '') throw new Error('Enter a numeric value.');
      settings[key] = Number(payload);
      if (key === 'brightness') profile = profileFor(settings);
    } else if (key === 'light') {
      const command = typeof payload === 'string' ? JSON.parse(payload) : payload;
      if (!command || typeof command !== 'object') throw new Error('Invalid light command.');
      if (command.state === 'OFF') mode = 'off';
      else if (command.state === 'ON') mode = 'manual';
      if (command.brightness !== undefined) {
        if (
          !Number.isFinite(command.brightness) ||
          command.brightness < 0 ||
          command.brightness > 255
        )
          throw new Error('Invalid light brightness.');
        settings.brightness = Math.round((command.brightness * 1000) / 255) / 10;
      }
      if (command.color) {
        const rgb = ['r', 'g', 'b'].map((c) => command.color[c]);
        if (!rgb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))
          throw new Error('Invalid RGB color.');
        settings.color = '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
      }
      if (command.brightness !== undefined || command.color) profile = profileFor(settings);
    } else throw new Error('Unknown automation control.');
    settings = validateSettings(settings);
    session.settings = settings;
    installation.settings = settings;
    installation.mode = mode;
    installation.profile = profile;
    this.runtime.setMode(mode);
    if (mode === 'auto') this.reconcile();
    this.store.save();
    this.mqtt.publishState(true);
    return this.status();
  }
  mqttState() {
    if (!this.running) return { active: false };
    const session = this.runtime.session;
    return {
      active: true,
      settings: session.settings,
      mode: session.mode,
      profile: this.installation.profile,
      lit: session.lit,
      haConnected: this.ha.status === 'connected',
      activeSensors: session.activity.active(session.time, session.settings).length,
      outputErrors: [...session.outputs.values()].filter((o) => o.slot.stats.error).length,
    };
  }
  close() {
    this.closed = true;
    clearInterval(this.supervisorTimer);
    clearInterval(this.timer);
    this.ha.close();
    this.mqtt.close();
  }
}

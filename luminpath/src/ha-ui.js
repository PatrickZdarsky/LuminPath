import { api } from './hardware.js';
import { profileOptions } from './profile-ui.js';

const $ = (id) => document.getElementById(id);
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export class HAUI {
  constructor({
    getLayout,
    getSettings,
    getProfile,
    prepareStart,
    onMonitor,
    onStatus,
    onStop,
    notify,
  }) {
    Object.assign(this, {
      getLayout,
      getSettings,
      getProfile,
      prepareStart,
      onMonitor,
      onStatus,
      onStop,
      notify,
    });
    this.status = null;
    this.busy = false;
    this.entityCache = null;
    $('ha-open').onclick = () => void this.open();
    $('ha-close').onclick = () => $('ha-dialog').close();
    $('ha-connect').onclick = () =>
      void this.perform(
        '/api/ha/connect',
        { url: $('ha-url').value, token: $('ha-token').value },
        'Home Assistant configuration saved. Hardware output is unchanged.',
      );
    $('ha-disconnect').onclick = () =>
      void this.perform('/api/ha/connect', { disconnect: true }, 'Home Assistant disconnected.');
    $('mqtt-connect').onclick = () =>
      void this.perform(
        '/api/ha/mqtt',
        {
          url: $('mqtt-url').value,
          username: $('mqtt-user').value,
          password: $('mqtt-password').value,
        },
        'MQTT configuration saved.',
      );
    $('mqtt-auto').onclick = () =>
      void this.perform(
        '/api/ha/mqtt',
        { useSupervisor: true },
        'Using the Supervisor MQTT service when available.',
      );
    $('mqtt-disconnect').onclick = () =>
      void this.perform('/api/ha/mqtt', { disconnect: true }, 'MQTT controls disconnected.');
    $('ha-start').onclick = () => void this.start();
    $('ha-stop').onclick = () => void this.stop();

    $('ha-mode').onchange = () =>
      void this.perform('/api/ha/control', { key: 'mode', value: $('ha-mode').value });
    $('ha-profile').onchange = () =>
      void this.perform('/api/ha/control', { key: 'profile', value: $('ha-profile').value });
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), 1500);
  }
  async refresh() {
    if (this.busy) return;
    if (this.pendingStatus) return this.pendingStatus;
    this.pendingStatus = (async () => {
      try {
        this.status = await api('/api/ha/status', {});
        await this.onStatus(this.status.automation.running);
        this.update();
      } catch (error) {
        if ($('ha-dialog').open) this.show(error.message, true);
      } finally {
        this.pendingStatus = null;
      }
    })();
    return this.pendingStatus;
  }
  async open() {
    await this.refresh();
    const s = this.status;
    $('ha-url').value = s?.ha.url || '';
    $('ha-token').value = '';
    $('ha-token').placeholder = s?.ha.managed
      ? 'Supplied by the Supervisor'
      : s?.ha.configured
        ? 'Saved token (leave blank to keep)'
        : 'Long-lived access token';
    $('mqtt-url').value = s?.mqtt.url || '';
    $('mqtt-user').value = s?.mqtt.username || '';
    $('mqtt-password').value = '';
    $('mqtt-password').placeholder = s?.mqtt.managed
      ? 'Supplied by Supervisor'
      : s?.mqtt.passwordConfigured
        ? 'Saved password (leave blank to keep)'
        : 'Optional password';
    this.update();
    $('ha-dialog').showModal();
  }
  show(text, error = false) {
    $('ha-message').textContent = text;
    $('ha-message').classList.toggle('error', error);
  }
  update() {
    if (!this.status) return;
    const { ha, mqtt, automation } = this.status;
    $('ha-open').classList.toggle('live-indicator', ha.status === 'connected');
    $('ha-open').textContent = automation.running ? 'HA · running' : 'Home Assistant';
    $('ha-connection-status').textContent =
      `${ha.managed ? 'Supervisor · ' : ''}${ha.status.replaceAll('_', ' ')}${ha.status === 'connected' ? ` · ${ha.entities} entities` : ''}${ha.error ? ` · ${ha.error}` : ''}`;
    $('mqtt-connection-status').textContent =
      `${mqtt.managed ? 'Supervisor · ' : mqtt.autoEnabled && !mqtt.serviceAvailable ? 'Waiting for Supervisor MQTT · ' : ''}${mqtt.status}${mqtt.error ? ` · ${mqtt.error}` : ''}`;
    $('ha-automation-status').textContent = automation.running
      ? `${automation.name} · ${automation.mode} · ${automation.activeSensors} active sources`
      : automation.enabled
        ? 'Automation configured but not running'
        : 'Automation stopped';
    if (automation.error) $('ha-automation-status').textContent += ` · ${automation.error}`;
    $('ha-mode').value = automation.mode;
    profileOptions($('ha-profile'), automation.profiles, automation.profile);
    for (const id of ['ha-stop', 'ha-mode', 'ha-profile'])
      $(id).disabled = this.busy || !automation.running;
    $('ha-start').disabled = this.busy || !ha.configured;
    $('ha-start').textContent = automation.running
      ? 'Apply current layout & restart'
      : 'Apply layout & start';
    for (const id of ['ha-connect', 'ha-disconnect', 'ha-url', 'ha-token'])
      $(id).disabled = this.busy || ha.managed;
    for (const id of ['mqtt-connect', 'mqtt-disconnect', 'mqtt-auto']) $(id).disabled = this.busy;
    $('mqtt-auto').hidden = !mqtt.supervisorAvailable;
    if (ha.managed)
      $('ha-connection-note').textContent =
        'The Supervisor supplies the Home Assistant connection automatically. Select the original detector in each sensor inspector.';
    if (mqtt.supervisorAvailable)
      $('mqtt-connection-note').textContent =
        'The Supervisor automatically supplies its MQTT broker when available. Choose an external broker here if needed. Find the LuminPath device in Home Assistant under Settings → Devices & services → MQTT. Controls become available when automation starts.';
    if (mqtt.managed && !$('mqtt-url').value) {
      $('mqtt-url').value = mqtt.url;
      $('mqtt-user').value = mqtt.username;
    }
  }
  async perform(path, data, message) {
    if (this.busy) return;
    this.busy = true;
    this.update();
    try {
      this.status = await api(path, data);
      this.entityCache = null;
      $('ha-token').value = '';
      $('mqtt-password').value = '';
      if (message) this.show(message);
    } catch (error) {
      this.show(error.message, true);
    } finally {
      this.busy = false;
      this.update();
    }
  }
  async start() {
    if (this.busy) return;
    if (!this.prepareStart()) {
      this.show('Resolve layout errors before starting automation.', true);
      return;
    }
    this.busy = true;
    this.update();
    try {
      const layout = this.getLayout();
      const result = await api('/api/ha/start', {
        layout,
        settings: this.getSettings(),
        profile: this.getProfile(),
        keepControls: this.status?.automation.running,
        controllers: layout.controllers || [],
        fps: layout.outputFps || 30,
      });
      this.onMonitor(result);
      $('ha-dialog').close();
      this.notify(
        'Home Assistant automation running unattended. Closing the editor leaves it active.',
        false,
      );
    } catch (error) {
      this.show(error.message, true);
    } finally {
      this.busy = false;
      await this.refresh();
    }
  }
  async stop() {
    if (this.busy) return;
    this.busy = true;
    this.update();
    try {
      this.status = await api('/api/ha/stop', {});
      this.onStop();
      this.show(
        'Automation stopped. ESPHome blanks after one second and WLED resumes after its configured timeout.',
      );
    } catch (error) {
      this.show(error.message, true);
    } finally {
      this.busy = false;
      this.update();
    }
  }
  entityPicker(sensor, select) {
    const wrapper = element('div', undefined, 'ha-entity-picker');
    const search = element('input');
    search.type = 'search';
    search.placeholder = 'Search HA entity name or ID';
    search.setAttribute('aria-label', 'Search Home Assistant entities');
    const list = element('select');
    list.setAttribute('aria-label', 'Home Assistant entity picker');
    const hint = element('small', 'Loading Home Assistant entities…', 'controller-note');
    wrapper.append(element('label', 'Source entity in Home Assistant'), search, list, hint);
    let entities = [];
    function populate() {
      const query = search.value.toLowerCase();
      list.replaceChildren();
      const blank = element('option', 'No source selected');
      blank.value = '';
      list.append(blank);
      for (const e of entities.filter((e) =>
        `${e.id} ${e.name} ${e.deviceClass}`.toLowerCase().includes(query),
      )) {
        const option = element('option', `${e.name} · ${e.id} [${e.state}]`);
        option.value = e.id;
        list.append(option);
      }
      if (sensor.entity && ![...list.options].some((o) => o.value === sensor.entity)) {
        const current = element('option', sensor.entity);
        current.value = sensor.entity;
        list.append(current);
      }
      list.value = sensor.entity || '';
    }
    const load = async () => {
      try {
        const data =
          this.entityCache && Date.now() - this.entityCache.at < 3000
            ? this.entityCache.value
            : await api('/api/ha/entities', {});
        this.entityCache = { at: Date.now(), value: data };
        const rank = (e) =>
          ['motion', 'occupancy', 'presence'].includes(e.deviceClass)
            ? 0
            : e.id.startsWith('binary_sensor.')
              ? 1
              : e.id.startsWith('event.')
                ? 2
                : 3;
        entities = data.entities.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
        populate();
        hint.textContent = entities.length
          ? `${entities.length} available entities · motion and presence first`
          : `${data.status}. Connect Home Assistant in the top bar to browse entities.`;
      } catch (error) {
        hint.textContent = error.message;
      }
    };
    search.oninput = populate;
    list.onchange = () => {
      select(list.value);
    };
    void load();
    return wrapper;
  }
}

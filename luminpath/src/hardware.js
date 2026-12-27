import { udpPorts } from './outputs.js';
import { stripPixelCount } from './geometry.js';

const $ = (id) => document.getElementById(id);
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
export function apiUrl(path) {
  return new URL(`../${path.replace(/^\//, '')}`, import.meta.url);
}
export async function api(path, data) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(8000),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('Hardware API unavailable. Restart the LuminPath server.');
  }
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}
function field(label, input) {
  const wrap = element('label', undefined, 'field');
  wrap.append(element('span', label), input);
  return wrap;
}
function input(type, value, options = {}) {
  const control = element('input');
  control.type = type;
  control.value = value;
  Object.assign(control, options);
  return control;
}

export class HardwareClient {
  constructor({ getLayout, getSettings, prepareStart, onStart, onSnapshot, onStop, notify }) {
    Object.assign(this, {
      getLayout,
      getSettings,
      prepareStart,
      onStart,
      onSnapshot,
      onStop,
      notify,
    });
    this.token = null;
    this.persistent = false;
    this.settingsPendingUntil = 0;
    this.snapshot = null;
    this.cards = [];
    this.chain = Promise.resolve();
    this.pollTimer = null;
    this.pollGeneration = 0;
    this.settingsTimer = null;
    this.busy = false;
    $('hardware').onclick = () => this.open();
    $('hardware-close').onclick = () => {
      $('hardware-dialog').close();
    };
    $('hardware-apply').onclick = () => this.apply();
    $('hardware-start').onclick = () => void this.start();
    $('hardware-stop').onclick = () => void this.stop();
    $('stop-output').onclick = () => void this.stop();
    window.addEventListener('pagehide', () => {
      if (this.token && !this.persistent)
        navigator.sendBeacon(
          apiUrl('/api/live/stop'),
          new Blob([JSON.stringify({ token: this.token })], { type: 'application/json' }),
        );
    });
  }
  get active() {
    return Boolean(this.token);
  }
  assignedControllers() {
    const layout = this.getLayout(),
      ids = new Map();
    for (const strip of layout.strips)
      ids.set(
        strip.controller,
        Math.max(ids.get(strip.controller) || 0, strip.firstIndex + stripPixelCount(strip)),
      );
    const existing = Array.isArray(layout.controllers) ? layout.controllers : [];
    return [...ids].map(([id, minimum]) => ({
      ...(existing.find((c) => c.id === id) || {
        type: 'virtual',
        host: '',
        pixelCount: minimum,
        port: 4048,
        httpPort: 80,
      }),
      id,
      minimum,
    }));
  }
  open() {
    this.render();
    $('hardware-dialog').showModal();
  }
  render() {
    const list = $('hardware-controllers');
    list.replaceChildren();
    this.cards = [];
    for (const config of this.assignedControllers()) {
      const card = element('section', undefined, 'controller-card');
      const title = element('div', undefined, 'controller-heading');
      title.append(
        element('strong', config.id),
        element('span', `${config.minimum} mapped addresses required`),
      );
      card.append(title);
      const select = element('select');
      select.setAttribute('aria-label', `${config.id} output protocol`);
      for (const [type, label] of [
        ['virtual', 'Virtual preview'],
        ['ddp', 'WLED / DDP'],
        ['esphome', 'ESPHome / DNRGB'],
      ]) {
        const option = element('option', label);
        option.value = type;
        select.append(option);
      }
      select.value = Object.hasOwn(udpPorts, config.type) ? config.type : 'virtual';
      card.append(field('Output adapter', select));
      const detail = element('div', undefined, 'controller-detail');
      const host = input('text', config.host || '', { placeholder: '192.168.1.50 or wled.local' });
      const count = input('number', config.pixelCount || config.minimum, {
        min: config.minimum,
        max: 20000,
        step: 1,
      });
      const port = input('number', config.port || udpPorts[select.value] || udpPorts.ddp, {
        min: 1,
        max: 65535,
        step: 1,
      });
      const httpPort = input('number', config.httpPort || 80, { min: 1, max: 65535, step: 1 });
      const index = input('number', 0, {
        min: 0,
        max: Math.max(0, (config.pixelCount || config.minimum) - 1),
        step: 1,
      });
      detail.append(field('WLED host / IP', host));
      const pair = element('div', undefined, 'controller-fields');
      pair.append(
        field('Physical pixel count', count),
        field('DDP UDP port', port),
        field('WLED HTTP port', httpPort),
        field('Identify LED index', index),
      );
      detail.append(pair);
      const actions = element('div', undefined, 'controller-actions');
      const probe = element('button', 'Read device info');
      const identify = element('button', 'Identify LED');
      actions.append(probe, identify);
      detail.append(actions);
      const note = element(
        'p',
        'Read device info to compare the configured LED count with the controller. Identify briefly lights a single address.',
        'controller-note',
      );
      detail.append(note);
      card.append(detail);
      list.append(card);
      const item = {
        id: config.id,
        minimum: config.minimum,
        select,
        host,
        count,
        port,
        httpPort,
        index,
        probe,
        identify,
        note,
        detail,
      };
      this.cards.push(item);
      const showAdapter = () => {
        const esp = select.value === 'esphome';
        detail.hidden = select.value === 'virtual';
        probe.hidden = httpPort.parentElement.hidden = esp;
        host.previousElementSibling.textContent = esp ? 'ESPHome host / IP' : 'WLED host / IP';
        port.previousElementSibling.textContent = esp ? 'DNRGB UDP port' : 'DDP UDP port';
        note.textContent = esp
          ? 'Turn on the ESPHome light and select its WLED effect. Match the LED count and UDP port. The strip blanks after one second without packets.'
          : 'Read device info to compare the configured LED count with the controller. Identify briefly lights a single address.';
      };
      select.onchange = () => {
        if (select.value !== 'virtual') port.value = udpPorts[select.value];
        showAdapter();
      };
      showAdapter();
      count.oninput = () => {
        index.max = String(Math.max(0, count.valueAsNumber - 1));
      };
      probe.onclick = () => void this.probe(item);
      identify.onclick = () => void this.identify(item);
      for (const control of [select, host, count, port, httpPort, index, identify])
        control.disabled = this.active;
    }
    if (!this.cards.length)
      list.append(
        element('p', 'Draw an LED strip and assign it to a controller first.', 'controller-note'),
      );
    $('hardware-fps').value = this.getLayout().outputFps || 30;
    $('hardware-fps').disabled = this.active;
    this.updateControls();
    this.updateStatus();
  }
  read(card) {
    const config = {
      id: card.id,
      type: card.select.value,
      host: card.host.value.trim(),
      pixelCount: card.count.valueAsNumber,
      port: card.port.valueAsNumber,
      httpPort: card.httpPort.valueAsNumber,
    };
    if (config.type !== 'virtual') {
      if (
        !config.host ||
        !card.host.validity.valid ||
        !card.count.validity.valid ||
        !card.port.validity.valid ||
        (config.type === 'ddp' && !card.httpPort.validity.valid) ||
        !Number.isInteger(config.pixelCount) ||
        config.pixelCount < card.minimum
      )
        throw new Error(`Fill in a valid target and pixel count for ${config.id}.`);
    }
    return config;
  }
  configure() {
    const controllers = this.cards.map((card) => this.read(card));
    const fps = $('hardware-fps').valueAsNumber;
    if (!Number.isInteger(fps) || fps < 5 || fps > 60)
      throw new Error('Choose a frame rate from 5 to 60 FPS.');
    this.getLayout().controllers = controllers;
    this.getLayout().outputFps = fps;
    return { controllers, fps };
  }
  apply() {
    try {
      this.configure();
      this.notify('Hardware settings applied. Save layout to persist them.', false);
      $('hardware-dialog').close();
    } catch (error) {
      this.showError(error);
    }
  }
  showError(error) {
    $('hardware-message').textContent = error.message;
    $('hardware-message').classList.add('error');
  }
  updateControls() {
    $('hardware-start').disabled = this.active || this.busy;
    $('hardware-apply').disabled = this.active || this.busy;
    $('hardware-stop').disabled = !this.active || this.busy;
    $('stop-output').hidden = !this.active;
    $('hardware').textContent = this.active
      ? this.persistent
        ? 'Hardware · HA'
        : 'Hardware · live'
      : 'Hardware';
    $('hardware').classList.toggle('live-indicator', this.active);
    $('hardware-output-title').textContent = this.active
      ? this.persistent
        ? 'HA automation'
        : 'Live output'
      : 'Virtual output';
    $('hardware-output-subtitle').textContent = this.active
      ? 'UDP streaming enabled'
      : 'Hardware disconnected';
  }
  updateStatus() {
    const status = $('hardware-status');
    status.replaceChildren();
    if (!this.active || !this.snapshot) {
      status.hidden = true;
      return;
    }
    status.hidden = false;
    status.append(
      element(
        'p',
        'Local transmission counters. UDP does not acknowledge receipt.',
        'controller-note',
      ),
    );
    for (const out of this.snapshot.outputs) {
      const row = element('div', undefined, 'hardware-status-row');
      row.append(
        element('strong', out.id),
        element(
          'span',
          out.type === 'virtual'
            ? `${out.frames} virtual frames`
            : out.error
              ? `Send error: ${out.error}`
              : `${out.frames} frames · ${out.packets} UDP packets${out.dropped ? ` · ${out.dropped} skipped` : ''}`,
        ),
      );
      status.append(row);
    }
  }
  async probe(card) {
    card.probe.disabled = true;
    card.note.textContent = 'Reading WLED device info…';
    try {
      const info = await api('/api/wled/probe', this.read(card));
      card.note.textContent = `${info.name} · WLED ${info.version} · ${info.pixels} pixels${info.fps !== null ? ` · ${info.fps} FPS` : ''}${info.rgbw ? ' · RGBW hardware' : ''}${info.matches ? ' · count matches' : ' · configured count differs'} · ${info.live ? 'realtime input active' : 'normal mode'}`;
      if (!info.matches && !this.active) {
        const use = element('button', 'Use detected count');
        use.onclick = () => {
          card.count.value = info.pixels;
          card.index.max = info.pixels - 1;
          use.remove();
        };
        card.note.append(' ', use);
      }
    } catch (error) {
      card.note.textContent = error.message;
    } finally {
      card.probe.disabled = false;
    }
  }
  async identify(card) {
    if (this.active || this.busy) return;
    this.busy = true;
    this.updateControls();
    card.identify.disabled = true;
    card.note.textContent = 'Sending a 2-second, 10% white identify pattern…';
    try {
      const result = await api('/api/output/identify', {
        controller: this.read(card),
        index: card.index.valueAsNumber,
      });
      card.note.textContent = `Sent ${result.frames} frames for LED ${result.index}. Confirm the physical pixel on the strip. ${card.select.value === 'esphome' ? 'ESPHome blanks after one second.' : 'WLED resumes after its realtime timeout.'}`;
    } catch (error) {
      card.note.textContent = error.message;
    } finally {
      this.busy = false;
      card.identify.disabled = false;
      this.updateControls();
    }
  }
  async start() {
    if (this.active || this.busy) return;
    this.busy = true;
    this.updateControls();
    $('hardware-message').textContent = 'Starting output…';
    $('hardware-message').classList.remove('error');
    try {
      const { controllers, fps } = this.configure();
      if (!this.prepareStart())
        throw new Error('Resolve the layout errors before starting hardware.');
      const result = await api('/api/live/start', {
        layout: this.getLayout(),
        settings: this.getSettings(),
        controllers,
        fps,
      });
      this.persistent = false;
      this.pollGeneration++;
      this.token = result.token;
      this.snapshot = result;
      this.chain = Promise.resolve();
      this.onStart(result);
      this.render();
      $('hardware-message').textContent =
        'Live output started. Trigger sensors in the simulator to send the effect.';
      $('hardware-dialog').close();
      this.poll();
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy = false;
      this.updateControls();
    }
  }
  attachAutomation(result) {
    clearTimeout(this.pollTimer);
    clearTimeout(this.settingsTimer);
    this.persistent = true;
    this.pollGeneration++;
    this.token = result.token;
    this.snapshot = result;
    this.chain = Promise.resolve();
    this.settingsPendingUntil = 0;
    this.onStart(result);
    this.render();
    this.poll();
  }
  async poll() {
    if (!this.token) return;
    const token = this.token,
      generation = this.pollGeneration;
    try {
      const snapshot = await api('/api/live/status', { token });
      if (this.token !== token || generation !== this.pollGeneration) return;
      this.snapshot = snapshot;
      this.onSnapshot(snapshot);
      const physical = snapshot.outputs.filter((output) => output.type !== 'virtual');
      const failed = physical.filter((output) => output.error).length;
      $('hardware-output-subtitle').textContent = failed
        ? `${failed} of ${physical.length} output${physical.length === 1 ? '' : 's'} reporting errors`
        : physical.length
          ? `Sending to ${physical.length} controller${physical.length === 1 ? '' : 's'}`
          : 'Virtual outputs only';
      if ($('hardware-dialog').open) this.updateStatus();
    } catch (error) {
      if (this.token === token && generation === this.pollGeneration) {
        if (!this.persistent) void api('/api/live/stop', { token }).catch(() => {});
        this.endLocal(
          `Hardware connection lost: ${error.message}.${this.persistent ? ' Automation continues independently on the service.' : ' Output will expire automatically.'}`,
        );
      }
      return;
    }
    if (this.token === token && generation === this.pollGeneration)
      this.pollTimer = setTimeout(() => void this.poll(), 60);
  }
  command(action, data = {}) {
    if (!this.token) return;
    const token = this.token,
      settings = { ...this.getSettings() };
    this.chain = this.chain.then(async () => {
      if (this.token !== token) return;
      try {
        await api('/api/live/command', {
          token,
          action,
          ...(!this.persistent || action === 'settings' ? { settings } : {}),
          ...data,
        });
      } catch (error) {
        if (this.token === token) this.notify(error.message);
      }
    });
  }
  settingsChanged() {
    if (!this.active) return;
    this.settingsPendingUntil = Date.now() + 500;
    clearTimeout(this.settingsTimer);
    this.settingsTimer = setTimeout(() => this.command('settings'), 100);
  }
  async stop() {
    if (!this.token || this.busy) return;
    const token = this.token;
    this.busy = true;
    this.updateControls();
    clearTimeout(this.pollTimer);
    clearTimeout(this.settingsTimer);
    try {
      await api('/api/live/stop', { token });
      this.endLocal(
        'Output released. ESPHome blanks after one second and WLED resumes after its configured timeout.',
      );
    } catch (error) {
      this.endLocal(
        `Output connection lost: ${error.message}.${this.persistent ? ' Automation may still be running; reconnect to stop it.' : ' Streaming will expire automatically.'}`,
      );
    } finally {
      this.busy = false;
      this.updateControls();
    }
  }
  endLocal(message) {
    this.token = null;
    this.pollGeneration++;
    this.persistent = false;
    this.snapshot = null;
    clearTimeout(this.pollTimer);
    clearTimeout(this.settingsTimer);
    this.onStop();
    this.render();
    this.notify(message, false);
  }
}

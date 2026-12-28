// A small server-side HA WebSocket client. Authentication and state history never leave the service.
export function websocketUrl(value) {
  const url = new URL(value);
  if (
    !['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Enter a Home Assistant base URL, such as http://homeassistant.local:8123.');
  url.protocol = ['https:', 'wss:'].includes(url.protocol) ? 'wss:' : 'ws:';
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname =
    path.endsWith('/api/websocket') || path === '/core/websocket' ? path : `${path}/api/websocket`;
  return url.href;
}

export class HAClient {
  constructor({
    onState = () => {},
    onReady = () => {},
    onDisconnect = () => {},
    heartbeatMs = 15000,
  } = {}) {
    Object.assign(this, { onState, onReady, onDisconnect, heartbeatMs });
    this.states = new Map();
    this.status = 'disconnected';
    this.error = null;
    this.config = null;
    this.socket = null;
    this.generation = 0;
    this.retry = 1000;
    this.timer = null;
    this.handshake = null;
    this.heartbeat = null;
  }
  configure(config) {
    if (config?.url) {
      websocketUrl(config.url);
      if (typeof config.token !== 'string' || !config.token.trim())
        throw new Error('A Home Assistant access token is required.');
    }
    this.close();
    this.config = config?.url ? { url: config.url, token: config.token } : null;
    this.retry = 1000;
    if (this.config) this.connect();
  }
  connect() {
    const config = this.config;
    if (!config) return;
    const generation = ++this.generation;
    this.status = 'connecting';
    this.error = null;
    let socket;
    try {
      socket = new WebSocket(websocketUrl(config.url));
    } catch (error) {
      this.error = error.message;
      this.schedule();
      return;
    }
    this.socket = socket;
    let ready = false,
      buffered = [],
      nextId = 1,
      subscription = null,
      snapshot = null,
      ping = null;
    const current = () => this.generation === generation && this.socket === socket;
    const send = (data) => {
      if (current() && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
    };
    const fail = (message) => {
      if (!current()) return;
      this.error = message;
      this.socket = null;
      clearTimeout(this.handshake);
      clearInterval(this.heartbeat);
      try {
        socket.close();
      } catch {}
      this.states.clear();
      this.onDisconnect();
      this.schedule();
    };
    const apply = (data, timing) => {
      if (!data || typeof data.entity_id !== 'string') return;
      const previous = this.states.get(data.entity_id),
        state = data.new_state;
      if (
        state &&
        previous?.last_updated &&
        state.last_updated &&
        Date.parse(state.last_updated) < Date.parse(previous.last_updated)
      )
        return;
      if (state) this.states.set(data.entity_id, state);
      else this.states.delete(data.entity_id);
      if (timing) this.onState(data.entity_id, state, previous, timing);
    };
    this.handshake = setTimeout(
      () => fail('Home Assistant connection or authentication timed out.'),
      10000,
    );
    socket.addEventListener('message', (event) => {
      const receivedAt = performance.now();
      const receivedWallTime = Date.now();
      if (!current()) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'auth_required') send({ type: 'auth', access_token: config.token });
      else if (msg.type === 'auth_invalid') {
        this.error = 'Home Assistant rejected the access token.';
        this.status = 'auth_error';
        clearTimeout(this.handshake);
        socket.close();
      } else if (msg.type === 'auth_ok') {
        subscription = nextId++;
        send({ id: subscription, type: 'subscribe_events', event_type: 'state_changed' });
      } else if (msg.type === 'result' && msg.id === subscription) {
        if (!msg.success) {
          fail('Unable to subscribe to Home Assistant state events.');
          return;
        }
        snapshot = nextId++;
        send({ id: snapshot, type: 'get_states' });
      } else if (msg.type === 'result' && msg.id === snapshot) {
        if (!msg.success || !Array.isArray(msg.result)) {
          fail('Unable to read Home Assistant entities.');
          return;
        }
        this.states = new Map(
          msg.result.filter((s) => typeof s.entity_id === 'string').map((s) => [s.entity_id, s]),
        );
        for (const data of buffered) apply(data);
        buffered = [];
        ready = true;
        this.status = 'connected';
        this.error = null;
        this.retry = 1000;
        clearTimeout(this.handshake);
        this.onReady(this.states);
        this.heartbeat = setInterval(() => {
          if (!current()) return;
          if (ping !== null) {
            fail('Home Assistant heartbeat timed out.');
            return;
          }
          ping = nextId++;
          send({ id: ping, type: 'ping' });
        }, this.heartbeatMs);
      } else if (msg.type === 'pong' && msg.id === ping) {
        ping = null;
      } else if (
        msg.type === 'event' &&
        msg.id === subscription &&
        msg.event?.event_type === 'state_changed'
      ) {
        const data = msg.event.data;
        if (ready) {
          const firedAt = Date.parse(msg.event.time_fired);
          const delay = receivedWallTime - firedAt;
          apply(data, {
            receivedAt,
            timestamp: Number.isFinite(firedAt) ? firedAt : receivedWallTime,
            haDelayMs: delay >= 0 ? delay : null,
          });
        } else buffered.push(data);
      }
    });
    socket.addEventListener('error', () => {
      if (current()) this.error = 'Unable to connect to Home Assistant.';
    });
    socket.addEventListener('close', () => {
      if (!current()) return;
      clearTimeout(this.handshake);
      clearInterval(this.heartbeat);
      this.socket = null;
      this.states.clear();
      this.onDisconnect();
      if (this.status !== 'auth_error') this.schedule();
    });
  }
  schedule() {
    if (!this.config) return;
    this.status = 'reconnecting';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), this.retry);
    this.retry = Math.min(30000, this.retry * 2);
  }
  close() {
    this.generation++;
    clearTimeout(this.timer);
    clearTimeout(this.handshake);
    clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {}
    }
    this.states.clear();
    this.status = 'disconnected';
    this.error = null;
    this.config = null;
    this.onDisconnect();
  }
  entities() {
    return [...this.states.values()].map((s) => ({
      id: s.entity_id,
      name: String(s.attributes?.friendly_name || s.entity_id),
      state: s.state,
      deviceClass: s.attributes?.device_class || '',
    }));
  }
}

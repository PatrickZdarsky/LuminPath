// Supervisor credentials are provided at runtime and must never be written to /data.
export function supervisorConnection(env = process.env, request = fetch) {
  if (env.LUMINPATH_HA_ADDON !== '1') return null;
  const token = env.SUPERVISOR_TOKEN;
  if (!token) throw new Error('Home Assistant Supervisor token is missing.');
  return {
    ha: { url: 'ws://supervisor/core/websocket', token },
    async mqttService() {
      const response = await request('http://supervisor/services/mqtt', {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if ([400, 404].includes(response.status)) return null;
      if (!response.ok)
        throw new Error(`Supervisor MQTT service lookup returned HTTP ${response.status}.`);
      const { result, data } = await response.json();
      if (result !== 'ok' || !data?.host || !data?.port) return null;
      const host = data.host.includes(':') ? `[${data.host}]` : data.host;
      return {
        url: `${data.ssl ? 'mqtts' : 'mqtt'}://${host}:${data.port}`,
        username: data.username || '',
        password: data.password || '',
        protocolVersion: data.protocol === '3.1' ? 3 : 4,
      };
    },
  };
}

// Only the Supervisor's real network connection grants ingress access.
export function isSupervisorPeer(address) {
  return address === '172.30.32.2' || address === '::ffff:172.30.32.2';
}

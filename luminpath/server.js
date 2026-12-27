import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveRuntime } from './backend/live.js';
import { inspectWled } from './backend/ddp.js';
import { ConfigStore } from './backend/config-store.js';
import { Automation } from './backend/automation.js';
import { supervisorConnection, isSupervisorPeer } from './backend/supervisor.js';
import { compileLayout } from './src/geometry.js';
import { validateSettings } from './backend/live.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const types = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
};
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '127.0.0.1';

const supervisor = supervisorConnection();
const runtime = new LiveRuntime();
const store = new ConfigStore(process.env.LUMINPATH_DATA_DIR || resolve(root, '.data'));
if (supervisor && store.isNew) store.save();
const automation = new Automation(runtime, store, supervisor);
function json(res, status, value) {
  res
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(value));
}
async function readJson(req) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw new Error('Expected JSON request.');
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 2_000_000) throw new Error('Request too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function api(req, res, path) {
  // The hardware API is same-origin and the development server binds to loopback by default.
  const origin = req.headers.origin;
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host || '');
  if (
    req.method !== 'POST' ||
    (supervisor
      ? req.headers['sec-fetch-site'] === 'cross-site'
      : (origin && origin !== `http://${req.headers.host}`) || (host === '127.0.0.1' && !localHost))
  ) {
    json(res, 403, { error: 'Use the local editor to control hardware.' });
    return;
  }
  try {
    const data = await readJson(req);
    let result;
    switch (path) {
      case '/api/layout/get':
        result = {
          serverSide: Boolean(supervisor),
          draft: supervisor
            ? store.data.draft ||
              (store.data.installation
                ? {
                    layout: store.data.installation.layout,
                    settings: store.data.installation.settings,
                  }
                : null)
            : null,
        };
        break;
      case '/api/layout/save': {
        if (!supervisor)
          throw new Error('Server draft storage is enabled in the Home Assistant app.');
        compileLayout(data.layout);
        const previous = store.data.draft;
        store.data.draft = { layout: data.layout, settings: validateSettings(data.settings) };
        try {
          store.save();
        } catch (error) {
          store.data.draft = previous;
          throw error;
        }
        result = { saved: true };
        break;
      }
      case '/api/live/start':
        result = runtime.start(data);
        break;
      case '/api/live/status':
        result = runtime.status(data.token);
        if (automation.running) result.profile = automation.installation.profile;
        break;
      case '/api/live/command':
        result = runtime.session?.unattended
          ? automation.liveCommand(data)
          : runtime.command(data.token, data);
        break;
      case '/api/live/stop':
        if (!data.token) throw new Error('Session token required.');
        if (runtime.session?.unattended) {
          runtime.require(data.token);
          result = automation.stop();
        } else result = runtime.stop(data.token);
        break;
      case '/api/ha/status':
        result = automation.status();
        break;
      case '/api/ha/entities':
        result = automation.entities();
        break;
      case '/api/ha/connect':
        result = automation.configureHA(data);
        break;
      case '/api/ha/mqtt':
        result = automation.configureMQTT(data);
        break;
      case '/api/ha/start':
        result = automation.start(data);
        break;
      case '/api/ha/monitor':
        result = automation.monitor();
        break;
      case '/api/ha/stop':
        result = automation.stop();
        break;
      case '/api/ha/profiles':
        result = automation.saveProfiles(data);
        break;
      case '/api/ha/control':
        result = automation.control(data.key, data.value);
        break;
      case '/api/wled/probe':
        result = await inspectWled(data);
        break;
      case '/api/output/identify':
      case '/api/wled/identify':
        result = await runtime.identify(data.controller, data.index);
        break;
      default:
        json(res, 404, { error: 'Unknown API route.' });
        return;
    }
    json(res, 200, result);
  } catch (error) {
    json(res, 400, { error: error.message });
  }
}

const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (supervisor && !isSupervisorPeer(req.socket.remoteAddress)) {
      json(res, 403, { error: 'Only Home Assistant ingress can access this service.' });
      return;
    }
    if (pathname === '/health' && req.method === 'GET') {
      json(res, 200, { status: 'ok' });
      return;
    }
    if (pathname.startsWith('/api/')) {
      await api(req, res, pathname);
      return;
    }
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = resolve(root, relative);
    const allowed =
      relative === 'index.html' ||
      relative === 'style.css' ||
      file.startsWith(resolve(root, 'src') + sep);
    if (!allowed || !file.startsWith(root) || !types[extname(file)]) {
      res.writeHead(404).end('Not found');
      return;
    }
    const body = await readFile(file);
    res
      .writeHead(200, {
        'Content-Type': `${types[extname(file)]}; charset=utf-8`,
        'Cache-Control': 'no-store',
      })
      .end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, host, () => console.log(`LuminPath: http://${host}:${port}`));

for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    automation.close();
    runtime.close();
    server.close(() => process.exit(0));
  });

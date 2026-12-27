// HTTP API for the lamp and the TV. No dependency: Node's own http server.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';

const read = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const digest = (s) => crypto.createHash('sha256').update(s).digest();

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Fixed one-minute window per caller.
function limiter(max) {
  const hits = new Map();
  return {
    full: (who) => {
      const h = hits.get(who);
      return Boolean(h && h.until > Date.now() && h.n >= max);
    },
    add: (who) => {
      const now = Date.now();
      if (hits.size > 5000) for (const [k, h] of hits) if (h.until <= now) hits.delete(k);
      const h = hits.get(who);
      if (h && h.until > now) h.n += 1;
      else hits.set(who, { n: 1, until: now + 60000 });
    },
  };
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 4096) throw new HttpError(413, 'too_large', 'Body is limited to 4 KB');
    chunks.push(c);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad_json', 'Send a JSON body, for example {"action": "on"}');
  }
  if (!body || typeof body !== 'object' || typeof body.action !== 'string') {
    throw new HttpError(400, 'bad_request', '"action" is required and must be text');
  }
  return body;
}

const VALUE_ACTIONS = ['volume', 'input', 'launch_app', 'picture_mode', 'sound_mode', 'remote'];

export function createApp({ apiKey, publicUrl, lamp, tv, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log }) {
  if (!apiKey || apiKey.length < 32) throw new Error('API_KEY is missing or too short (32 characters at least)');
  const wanted = digest(apiKey);
  const failures = limiter(10);
  const calls = limiter(60);
  const fill = (s) => s.replaceAll('{{BASE_URL}}', publicUrl);
  const openapi = fill(read('openapi.json'));
  const docs = fill(read('docs.html'));
  const tvActions = [...Object.keys(tv.SIMPLE), ...VALUE_ACTIONS];

  function authorize(req, ip) {
    if (failures.full(ip)) throw new HttpError(429, 'rate_limited', 'Too many wrong keys, wait one minute');
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
    const given = bearer || req.headers['x-api-key'] || '';
    if (!given || !crypto.timingSafeEqual(digest(given), wanted)) {
      failures.add(ip);
      throw new HttpError(401, 'unauthorized', 'Missing or wrong API key. Send "Authorization: Bearer <key>"');
    }
    if (calls.full('key')) throw new HttpError(429, 'rate_limited', 'Limit is 60 calls per minute');
    calls.add('key');
  }

  async function lampState() {
    const d = lamp.resolveTargets('lamp', await lamp.listDevices())[0];
    return { power: d.power_state, online: d.online, power_w: d.power_w, voltage_v: d.voltage_v, current_a: d.current_a };
  }

  async function lampAction({ action }) {
    if (!lamp.LAMP_ACTIONS.includes(action)) {
      throw new HttpError(400, 'unknown_action', `Lamp actions: ${lamp.LAMP_ACTIONS.join(', ')}`);
    }
    if (!(await lampState()).online) throw new HttpError(409, 'offline', 'The plug is offline');
    await lamp.control(action, 'lamp');
    await sleep(800);
    return { ok: true, action, state: await lampState() };
  }

  async function wakeTv() {
    if ((await tv.status()).power === 'on') return false;
    await tv.send(tv.build('on', ''));
    for (let i = 0; i < 12; i += 1) {
      await sleep(2000);
      if ((await tv.status()).power === 'on') {
        await sleep(3000);
        return true;
      }
    }
    throw new HttpError(504, 'tv_not_responding', 'The TV did not turn on in time');
  }

  async function tvAction({ action, value }) {
    if (!tvActions.includes(action)) throw new HttpError(400, 'unknown_action', `TV actions: ${tvActions.join(', ')}`);
    if (value !== undefined && !['string', 'number'].includes(typeof value)) {
      throw new HttpError(400, 'bad_value', '"value" must be text or a number');
    }
    const text = String(value ?? '');
    // Quotes, brackets and control characters could change the command sent to the CLI.
    if (text.length > 40 || !/^[\p{L}\p{N} .+_-]*$/u.test(text)) throw new HttpError(400, 'bad_value', '"value" is not valid');
    let command;
    try {
      command = tv.build(action, text);
    } catch (e) {
      throw new HttpError(400, 'bad_value', e.message);
    }
    let turnedOn = false;
    if (['input', 'launch_app'].includes(action)) turnedOn = await wakeTv();
    else if (!['on', 'off'].includes(action) && (await tv.status()).power !== 'on') {
      throw new HttpError(409, 'tv_off', 'The TV is off. Send {"action": "on"} first');
    }
    await tv.send(command);
    return { ok: true, action, ...(text && { value: text }), turned_on: turnedOn };
  }

  const routes = {
    '/v1/status': {
      GET: async () => {
        const [l, t] = await Promise.allSettled([lampState(), tv.status()]);
        const one = (r) => (r.status === 'fulfilled' ? r.value : { error: 'unavailable' });
        return { lamp: one(l), tv: one(t) };
      },
    },
    '/v1/lamp': { GET: lampState, POST: lampAction },
    '/v1/tv': { GET: () => tv.status(), POST: tvAction },
  };

  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const started = Date.now();
    const path = (req.url || '/').split('?')[0].replace(/(.)\/$/, '$1');
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress || '';
    const reply = (status, body, type = 'application/json; charset=utf-8', extra = {}) => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        ...extra,
      });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
      if (path !== '/health') log(`${req.method} ${JSON.stringify(path.slice(0, 80))} ${status} ${Date.now() - started}ms`);
    };
    try {
      if (req.method === 'GET') {
        if (path === '/health') return reply(200, { ok: true });
        if (path === '/' || path === '/docs') return reply(200, docs, 'text/html; charset=utf-8');
        if (path === '/openapi.json') return reply(200, openapi);
      }
      authorize(req, ip);
      const route = Object.hasOwn(routes, path) ? routes[path] : null;
      if (!route) throw new HttpError(404, 'not_found', `See ${publicUrl}/docs`);
      const handler = Object.hasOwn(route, req.method) ? route[req.method] : null;
      if (!handler) throw new HttpError(405, 'method_not_allowed', `Use ${Object.keys(route).join(' or ')}`);
      return reply(200, await handler(req.method === 'POST' ? await readJson(req) : undefined));
    } catch (e) {
      if (e instanceof HttpError) return reply(e.status, { error: e.code, message: e.message });
      // A failed CLI call puts its whole command line, TV id included, in e.message.
      const why = e.killed ? 'timed out' : e.cmd ? e.stderr || 'CLI failed' : e.message;
      const text = String(why).trim().split('\n')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<id>');
      log(`upstream error on ${path}: ${text.slice(0, 160)}`);
      return reply(502, { error: 'device_service_error', message: 'eWeLink or SmartThings did not answer correctly' });
    }
  });
}

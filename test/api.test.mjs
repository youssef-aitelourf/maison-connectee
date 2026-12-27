import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createApp } from '../api/app.mjs';
import { LAMP_ACTIONS } from '../ewelink.mjs';
import { SIMPLE, build } from '../tv.mjs';

const KEY = 'k'.repeat(40);
let server, base, sent, logs, tvPower, lampOnline, broken;

beforeEach(async () => {
  server?.close();
  sent = []; logs = []; tvPower = 'on'; lampOnline = true; broken = false;
  let power = 'off';
  server = createApp({
    apiKey: KEY, publicUrl: 'https://example.test/maison', sleep: async () => {}, log: (l) => logs.push(l),
    lamp: {
      LAMP_ACTIONS,
      listDevices: async () => { if (broken) throw new Error('secret detail'); return [{ id: 'hidden-id', power_state: power, online: lampOnline }]; },
      resolveTargets: (_, d) => d,
      control: async (a) => { sent.push(a); power = a; },
    },
    tv: { SIMPLE, build, status: async () => ({ power: tvPower }), send: async (c) => { sent.push(c); if (c === 'switch:on()') tvPower = 'on'; } },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const call = (path, { key = KEY, body, headers = {}, method } = {}) =>
  fetch(base + path, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { ...(key && { authorization: `Bearer ${key}` }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

test('docs are public and carry the right address, never the key', async () => {
  for (const p of ['/docs', '/openapi.json']) {
    const r = await call(p, { key: '' });
    const t = await r.text();
    assert.equal(r.status, 200);
    assert.ok(t.includes('https://example.test/maison') && !t.includes('{{') && !t.includes(KEY));
  }
  const spec = await (await call('/openapi.json', { key: '' })).json();
  const listed = spec.paths['/v1/tv'].post.requestBody.content['application/json'].schema.properties.action.enum;
  for (const a of Object.keys(SIMPLE)) assert.ok(listed.includes(a), a);
});

test('missing or wrong key is refused and nothing is sent', async () => {
  assert.equal((await call('/v1/lamp', { key: '', body: { action: 'on' } })).status, 401);
  assert.equal((await call('/v1/tv', { key: `${KEY}x`, body: { action: 'on' } })).status, 401);
  assert.equal((await call(`/v1/status?key=${KEY}`, { key: '' })).status, 401);
  assert.deepEqual(sent, []);
  assert.equal((await call('/v1/lamp', { key: '', headers: { 'x-api-key': KEY } })).status, 200);
});

test('ten wrong keys block that caller only', async () => {
  const bad = (ip) => call('/v1/lamp', { key: 'bad', headers: { 'x-real-ip': ip } });
  for (let i = 0; i < 10; i += 1) assert.equal((await bad('1.1.1.1')).status, 401);
  assert.equal((await bad('1.1.1.1')).status, 429);
  assert.equal((await call('/v1/lamp', { headers: { 'x-real-ip': '2.2.2.2' } })).status, 200);
});

test('lamp turns on and the new state comes back without the device id', async () => {
  const j = await (await call('/v1/lamp', { body: { action: 'on' } })).json();
  assert.equal(j.state.power, 'on');
  assert.ok(!JSON.stringify(j).includes('hidden-id'));
  lampOnline = false;
  assert.equal((await call('/v1/lamp', { body: { action: 'on' } })).status, 409);
});

test('ps5 wakes the TV first; volume on a TV that is off is refused', async () => {
  tvPower = 'off';
  assert.equal((await call('/v1/tv', { body: { action: 'volume', value: 20 } })).status, 409);
  const j = await (await call('/v1/tv', { body: { action: 'input', value: 'ps5' } })).json();
  assert.equal(j.turned_on, true);
  assert.deepEqual(sent, ['switch:on()', 'samsungvd.mediaInputSource:setInputSource("HDMI1")']);
});

test('bad input is refused', async () => {
  const bad = [{ action: 'explode' }, { action: 'constructor' }, { action: 'volume' }, { action: 'volume', value: -5 }, { action: 'input', value: 'x");y("' },
    { action: 'launch_app', value: 'a\nb' }, { action: 'remote', value: 'nope' }, { action: 'volume', value: { a: 1 } }, {}, [], 'not json'];
  for (const body of bad) assert.equal((await call('/v1/tv', { body })).status, 400, JSON.stringify(body));
  assert.equal((await call('/v1/tv', { body: { action: 'on', pad: 'x'.repeat(5000) } })).status, 413);
  assert.equal((await call('/v1/lamp', { method: 'DELETE' })).status, 405);
  assert.equal((await call('/v1/constructor')).status, 404);
  assert.deepEqual(sent, []);
});

test('service errors stay vague and the key is never logged', async () => {
  broken = true;
  const r = await call('/v1/lamp');
  assert.equal(r.status, 502);
  assert.ok(!(await r.text()).includes('secret detail'));
  const j = await (await call('/v1/status')).json();
  assert.deepEqual(j.lamp, { error: 'unavailable' });
  assert.equal(j.tv.power, 'on');
  assert.ok(!logs.join('\n').includes(KEY));
});

test('a weak key stops the server from starting', () => {
  assert.throws(() => createApp({ apiKey: 'short', publicUrl: '', lamp: {}, tv: { SIMPLE } }));
});

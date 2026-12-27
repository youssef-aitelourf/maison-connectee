#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';

import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('.env', import.meta.url));
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const TOKEN_PATH = process.env.EWELINK_TOKEN_FILE || fileURLToPath(new URL('data/ewelink_token.json', import.meta.url));
const DRY_RUN = process.env.DRY_RUN === '1';
const REGION = (process.env.EWELINK_REGION || 'eu').trim().toLowerCase();
const APP_ID = (process.env.EWELINK_APP_ID || '').trim();
const APP_SECRET = (process.env.EWELINK_APP_SECRET || '').trim();
const BASE = `https://${REGION}-apia.coolkit.cc`;

function loadToken() {
  return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
}

function saveToken(tok) {
  const tmp = `${TOKEN_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(tok, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, TOKEN_PATH);
}

function signHmac(bodyStr) {
  return crypto.createHmac('sha256', APP_SECRET).update(bodyStr).digest('base64');
}

async function refreshToken(tok) {
  const body = JSON.stringify({ rt: tok.refreshToken });
  const r = await fetch(`${BASE}/v2/user/refresh`, {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: {
      'Content-Type': 'application/json',
      'X-CK-Appid': APP_ID,
      'X-CK-Nonce': crypto.randomBytes(4).toString('hex'),
      Authorization: `Sign ${signHmac(body)}`,
    },
    body,
  });
  const j = await r.json();
  if (j.error !== 0 || !j.data?.at) throw new Error(`eWeLink refresh failed (error ${j.error}). Run auth_ewelink.py again.`);
  const next = {
    ...tok,
    accessToken: j.data.at,
    refreshToken: j.data.rt || tok.refreshToken,
    atExpiredTime: Date.now() + 25 * 86400 * 1000,
  };
  saveToken(next);
  return next;
}

async function api(method, path, body = null, retry = true) {
  let tok = loadToken();
  if (!tok.accessToken || (tok.atExpiredTime && Date.now() > tok.atExpiredTime - 3600000)) {
    tok = await refreshToken(tok);
  }
  const headers = {
    Authorization: `Bearer ${tok.accessToken}`,
    'X-CK-Appid': APP_ID,
    'X-CK-Nonce': crypto.randomBytes(4).toString('hex'),
  };
  const opts = { method, headers, signal: AbortSignal.timeout(12000) };
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(`${BASE}${path}`, opts);
  const j = await r.json();
  if (retry && (j.error === 401 || j.error === 402)) {
    await refreshToken(tok);
    return api(method, path, body, false);
  }
  if (j.error !== 0) throw new Error(`eWeLink API error ${j.error}: ${j.msg || JSON.stringify(j)}`);
  return j.data || {};
}

export async function listDevices() {
  const fam = await api('GET', '/v2/family');
  const familyId = fam.familyList?.[0]?.id;
  if (!familyId) return [];
  const things = await api('GET', `/v2/device/thing?familyid=${encodeURIComponent(familyId)}&num=50`);
  return (things.thingList || []).map((t) => {
    const d = t.itemData || {};
    const p = d.params || {};
    const outlets = {};
    if (Array.isArray(p.switches)) {
      for (const s of p.switches) outlets[s.outlet] = s.switch;
    }
    const power_state = p.switch || outlets[0] || 'unknown';
    return {
      id: d.deviceid,
      name: d.name || d.deviceid,
      online: Boolean(d.online),
      uiid: d.extra?.uiid,
      multi: Array.isArray(p.switches),
      power_state,
      outlets,
      power_w: p.power != null ? Number(p.power) : null,
      voltage_v: p.voltage != null ? Number(p.voltage) : null,
      current_a: p.current != null ? Number(p.current) : null,
    };
  });
}

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function resolveTargets(query, devices) {
  const q = norm(query);
  if (!q || ['all', 'tous', 'toutes', 'lights', 'lumieres'].includes(q)) return devices;
  const exact = devices.filter((d) => norm(d.name) === q || norm(d.id) === q);
  if (exact.length) return exact;
  const partial = devices.filter((d) => norm(d.name).includes(q));
  if (partial.length) return partial;
  if (['lamp', 'lampe', 'light', 'lumiere', 'prise', 'plug'].includes(q) && devices.length === 1) return devices;
  throw new Error(`Device not found: ${query}. Available: ${devices.map((d) => d.name).join(', ')}`);
}

export const LAMP_ACTIONS = ['on', 'off', 'toggle', 'led_on', 'led_off'];

export async function control(cmd, target = 'lamp', outlet = 0) {
  if (!LAMP_ACTIONS.includes(cmd)) throw new Error(`Unknown command: ${cmd}. Use: ${LAMP_ACTIONS.join(' | ')}`);
  const done = [];
  for (const d of resolveTargets(target, await listDevices())) {
    if (!d.online) throw new Error(`${d.name} is offline`);
    let params;
    if (cmd === 'led_on' || cmd === 'led_off') {
      params = { sledOnline: cmd === 'led_on' ? 'on' : 'off' };
    } else {
      const cur = d.outlets[outlet] ?? d.power_state;
      const next = cmd === 'toggle' ? (cur === 'on' ? 'off' : 'on') : cmd;
      params = d.multi ? { switches: [{ switch: next, outlet }] } : { switch: next };
    }
    if (!DRY_RUN) await api('POST', '/v2/device/thing/status', { type: 1, id: d.id, params });
    done.push({ name: d.name, params });
  }
  return done;
}

async function main() {
  const [cmd = 'list', target = 'lamp', outlet = '0'] = process.argv.slice(2);
  if (cmd === 'list' || cmd === 'state') {
    const devices = await listDevices();
    console.log(JSON.stringify(cmd === 'state' ? resolveTargets(target, devices) : devices, null, 2));
    return;
  }
  for (const d of await control(cmd, target, Math.max(0, parseInt(outlet, 10) || 0))) {
    console.log(DRY_RUN ? `DRY RUN: ${d.name} -> ${JSON.stringify(d.params)}` : `OK: ${d.name} -> ${cmd}`);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  });
}

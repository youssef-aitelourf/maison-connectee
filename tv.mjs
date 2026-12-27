#!/usr/bin/env node
// Samsung TV (and the console on HDMI1) through the official SmartThings CLI v3.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const envFile = fileURLToPath(new URL('.env', import.meta.url));
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const BIN = process.env.SMARTTHINGS_CLI || 'smartthings';
const TV_ID = (process.env.TV_ID || '').trim();
const DRY_RUN = process.env.DRY_RUN === '1';
const run = promisify(execFile);

export const APPS = {
  spotify: '3201606009684',
  youtube: '111299001912',
  netflix: '3201907018807',
  prime: '3201910019365',
  disney: '3201901017640',
};
export const SIMPLE = {
  on: 'switch:on',
  off: 'switch:off',
  mute: 'audioMute:mute',
  unmute: 'audioMute:unmute',
  volume_up: 'audioVolume:volumeUp',
  volume_down: 'audioVolume:volumeDown',
  channel_up: 'tvChannel:channelUp',
  channel_down: 'tvChannel:channelDown',
  play: 'mediaPlayback:play',
  pause: 'mediaPlayback:pause',
  stop: 'mediaPlayback:stop',
  fast_forward: 'mediaPlayback:fastForward',
  rewind: 'mediaPlayback:rewind',
};
export const KEYS = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'OK', 'BACK', 'EXIT', 'MENU', 'HOME', 'SOURCE', 'PLAY', 'PAUSE', 'STOP', 'REWIND', 'FF'];

// One CLI call at a time: two parallel calls could both renew the login and break it.
let queue = Promise.resolve();
function st(args) {
  if (!TV_ID) throw new Error('TV_ID is missing. Run "smartthings devices" to find it, then put it in .env');
  const next = queue.then(async () => (await run(BIN, args, { encoding: 'utf8', timeout: 20000 })).stdout.trim());
  queue = next.catch(() => {});
  return next;
}

export async function status() {
  const m = JSON.parse(await st(['devices:status', TV_ID, '-j'])).components?.main || {};
  return {
    power: m.switch?.switch?.value || 'unknown',
    volume: m.audioVolume?.volume?.value ?? null,
    muted: m.audioMute?.mute?.value || 'unknown',
    input: m['samsungvd.mediaInputSource']?.inputSource?.value || null,
    inputs: m['samsungvd.mediaInputSource']?.supportedInputSourcesMap?.value || [],
    picture_mode: m['custom.picturemode']?.pictureMode?.value || null,
    picture_modes: m['custom.picturemode']?.supportedPictureModes?.value || [],
    sound_mode: m['custom.soundmode']?.soundMode?.value || null,
    sound_modes: m['custom.soundmode']?.supportedSoundModes?.value || [],
  };
}

export async function send(command) {
  if (DRY_RUN) return `DRY RUN: main:${command}`;
  return st(['devices:commands', TV_ID, `main:${command}`]);
}

const call = (capability, name, arg) => `${capability}:${name}(${JSON.stringify(arg)})`;

export function build(cmd, val) {
  if (SIMPLE[cmd]) return `${SIMPLE[cmd]}()`;
  const v = val.trim();
  if (!v) throw new Error(`"${cmd}" is unknown or needs a value`);
  const low = v.toLowerCase();
  switch (cmd) {
    case 'volume':
      if (!/^\d+$/.test(v)) throw new Error('volume must be 0-100');
      return call('audioVolume', 'setVolume', Math.min(100, Number(v)));
    case 'input': {
      const id = ['ps5', 'playstation', 'hdmi1'].includes(low) ? 'HDMI1' : ['tv', 'dtv'].includes(low) ? 'dtv' : v;
      return call('samsungvd.mediaInputSource', 'setInputSource', id);
    }
    case 'launch_app':
      return call('custom.launchapp', 'launchApp', APPS[low] || v);
    case 'picture_mode':
      return call('custom.picturemode', 'setPictureMode', v);
    case 'sound_mode':
      return call('custom.soundmode', 'setSoundMode', v);
    case 'remote': {
      const key = v.toUpperCase();
      if (!KEYS.includes(key)) throw new Error(`remote key must be one of: ${KEYS.join(', ')}`);
      return call('samsungvd.remoteControl', 'send', key);
    }
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

async function main() {
  const [cmd = 'status', ...rest] = process.argv.slice(2);
  if (cmd === 'status') console.log(JSON.stringify(await status(), null, 2));
  else console.log(await send(build(cmd, rest.join(' '))));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  });
}

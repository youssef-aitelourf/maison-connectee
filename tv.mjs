#!/usr/bin/env node
// Samsung TV (and the console on HDMI1) through the official SmartThings CLI v3.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('.env', import.meta.url));
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const BIN = process.env.SMARTTHINGS_CLI || 'smartthings';
const TV_ID = (process.env.TV_ID || '').trim();
const DRY_RUN = process.env.DRY_RUN === '1';
if (!TV_ID) {
  console.error('TV_ID is missing. Run "smartthings devices" to find it, then put it in .env');
  process.exit(1);
}

const APPS = {
  spotify: '3201606009684',
  youtube: '111299001912',
  netflix: '3201907018807',
  prime: '3201910019365',
  disney: '3201901017640',
};
const SIMPLE = {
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
const KEYS = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'OK', 'BACK', 'EXIT', 'MENU', 'HOME', 'SOURCE', 'PLAY', 'PAUSE', 'STOP', 'REWIND', 'FF'];

function st(args) {
  return execFileSync(BIN, args, { encoding: 'utf8', timeout: 20000 }).trim();
}

function status() {
  const m = JSON.parse(st(['devices:status', TV_ID, '-j'])).components?.main || {};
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

function send(command) {
  if (DRY_RUN) console.log(`DRY RUN: main:${command}`);
  else console.log(st(['devices:commands', TV_ID, `main:${command}`]));
}

const call = (capability, name, arg) => `${capability}:${name}(${JSON.stringify(arg)})`;

function build(cmd, val) {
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

const [cmd = 'status', ...rest] = process.argv.slice(2);
try {
  if (cmd === 'status') console.log(JSON.stringify(status(), null, 2));
  else send(build(cmd, rest.join(' ')));
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}

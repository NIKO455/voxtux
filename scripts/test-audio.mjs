import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import core from '../src/core.cjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const profile = mkdtempSync(path.join(os.tmpdir(), 'voxtux-audio-test-'));
const target = `voxtux_test_${process.pid}`;
let moduleId, service, player;
try {
  // A private null sink routes the test fixture straight into capture; no room
  // microphone is opened and nothing is played through the user's speakers.
  moduleId = execFileSync('pactl', ['load-module', 'module-null-sink', `sink_name=${target}`, 'rate=16000', 'channels=1'], { encoding: 'utf8' }).trim();
  const speechModel = process.env.VOXTUX_MODEL || 'whisper-base';
  const backend = process.env.VOXTUX_BACKEND || 'docker';
  const store = new core.Store(profile); store.settings({ speechModel, language: speechModel === 'parakeet-v3' ? 'auto' : 'en', backend });
  service = new core.Dictation({ store, engine: process.env.WHISPER_ENGINE || path.join(root, '.runtime/whisper.cpp/build/bin/whisper-cli'), model: process.env.WHISPER_MODEL || path.join(root, '.runtime/models/ggml-base.bin'), embeddedParakeet: process.env.VOXTUX_CONTAINER === '1' ? { python: '/opt/voxtux/bin/python', script: path.join(root, 'src/parakeet.py'), models: '/models/parakeet-v3' } : null, spawnProcess: (command, args, options) => {
    if (command === 'pw-record') args = [...args.slice(0, -1), '--target', target, '-P', '{"stream.capture.sink":true}', '-'];
    return spawn(command, args, options);
  } });
  service.dockerReady = true;
  service.parakeetReady = true;
  let peak = 0;
  service.on('change', state => { peak = Math.max(peak, state.level); });
  await service.start();
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => { service.off('change', listener); reject(new Error('PipeWire capture did not start')); }, 10000);
    const listener = state => {
      if (state.phase === 'recording') { clearTimeout(deadline); service.off('change', listener); resolve(); }
      else if (state.phase === 'error') { clearTimeout(deadline); service.off('change', listener); reject(new Error(state.message)); }
    };
    service.on('change', listener);
  });
  player = spawn('pw-play', ['--target', target, (process.env.WHISPER_SAMPLE || path.join(root, '.runtime/whisper.cpp/samples/jfk.wav'))]);
  const [exitCode] = await once(player, 'close'); assert.equal(exitCode, 0);
  await service.stop();
  assert.equal(service.state.phase, 'idle', service.state.message);
  assert.ok(peak > 0.05, `Live meter should react to speech (peak ${peak})`);
  assert.match(store.value.entries[0].text, /ask not what your country can do for you/i);
  await service.start(); service.cancel();
  assert.equal(store.value.entries.length, 1);
  console.log(JSON.stringify({ result: 'PASS', model: store.value.entries[0].model, pipeline: `pw-play → private PipeWire sink → pw-record → ${backend} → saved history`, duration: store.value.entries[0].duration, peak, text: store.value.entries[0].text }));
} finally {
  service?.dispose(); player?.kill();
  if (moduleId) execFileSync('pactl', ['unload-module', moduleId]);
  rmSync(profile, { recursive: true, force: true });
}

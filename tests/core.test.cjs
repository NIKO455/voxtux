const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { Store, Dictation, encodeWav, inspectWav, rms } = require('../src/core.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voxtux-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new Store(directory);
  const model = path.join(directory, 'model'); fs.writeFileSync(model, 'model');
  const child = () => {
    const process = new EventEmitter();
    process.stdout = new PassThrough(); process.stderr = new PassThrough(); process.stdin = new PassThrough();
    process.kill = signal => { process.signal = signal; setImmediate(() => process.emit('close', null, signal)); };
    return process;
  };
  const captures = [], engines = [];
  const spawnProcess = (command, args) => {
    const process = child(); process.command = command; process.args = args;
    (command === 'pw-record' ? captures : engines).push(process);
    return process;
  };
  const service = new Dictation({ store, engine: model, model, spawnProcess });
  t.after(() => service.dispose());
  return { directory, store, captures, engines, service };
}
function speech(seconds = 1) {
  const buffer = Buffer.alloc(32000 * seconds);
  for (let i = 0; i < buffer.length / 2; i++) buffer.writeInt16LE(Math.sin(i / 10) * 8000, i * 2);
  return buffer;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('history and settings survive reopening; deletion is scoped to one entry', t => {
  const { store, directory } = fixture(t);
  store.add({ id: 'first', text: 'Keep this' }); store.add({ id: 'second', text: 'Delete this' });
  store.settings({ language: 'ne', copyOnComplete: false, backend: 'docker' }); store.remove('second');
  const restored = new Store(directory);
  assert.deepEqual(restored.value.entries, [{ id: 'first', text: 'Keep this' }]);
  assert.deepEqual(restored.value.settings, { language: 'ne', copyOnComplete: false, autoPaste: true, backend: 'docker', speechModel: 'whisper-base', shortcut: { mode: 'double-alt' }, finishOnLeft: false });
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
});
test('reject invalid settings and preserve corrupted history instead of overwriting it', t => {
  const { store, directory } = fixture(t);
  assert.throws(() => store.settings({ language: '../bad' }), /Unsupported/);
  assert.throws(() => store.settings({ backend: 'shell command' }), /Unsupported/);
  assert.throws(() => store.settings({ copyOnComplete: 'false' }), /Invalid/);
  assert.throws(() => store.settings({ autoPaste: 'false' }), /Invalid/);
  fs.writeFileSync(store.file, 'broken');
  assert.throws(() => new Store(directory));
  assert.equal(fs.readFileSync(store.file, 'utf8'), 'broken');
});
test('WAV conversion preserves samples; reject truncated, stereo and too-long files', () => {
  const pcm = speech();
  const wav = encodeWav(pcm);
  assert.deepEqual(inspectWav(wav).pcm, pcm);
  assert.equal(inspectWav(wav).duration, 1);
  assert.ok(rms(pcm) > 0.1);
  assert.throws(() => inspectWav(wav.subarray(0, 48)), /Incomplete/);
  wav.writeUInt16LE(2, 22);
  assert.throws(() => inspectWav(wav), /mono/);
  assert.throws(() => inspectWav(encodeWav(Buffer.alloc(32000 * 901))), /15 minutes/);
});
test('record, stop, transcribe and persist exactly once; duplicate stops are ignored', async t => {
  const { service, captures, engines, store } = fixture(t);
  await service.start();
  await assert.rejects(() => service.start(), /already in progress/);
  captures[0].stdout.write(speech());
  assert.equal(service.state.phase, 'recording');
  const stopped = service.stop();
  await service.stop(); await tick(); await tick();
  assert.equal(service.state.phase, 'transcribing');
  assert.equal(engines.length, 1);
  assert.equal(engines[0].stdin.read().toString('ascii', 0, 4), 'RIFF');
  engines[0].stdout.write(' Hello\n world. '); engines[0].emit('close', 0);
  await stopped;
  assert.equal(service.state.phase, 'idle');
  assert.equal(store.value.entries.length, 1);
  assert.equal(store.value.entries[0].text, 'Hello world.');
});
test('cancel recording stops capture and never persists or transcribes', async t => {
  const { service, captures, engines, store } = fixture(t);
  await service.start(); captures[0].stdout.write(speech()); service.cancel(); await tick();
  assert.equal(captures[0].signal, 'SIGKILL');
  assert.equal(service.state.phase, 'idle');
  assert.equal(engines.length, 0); assert.equal(store.value.entries.length, 0);
});
test('cancel transcription prevents a late result from entering history', async t => {
  const { service, captures, engines, store } = fixture(t);
  await service.start(); captures[0].stdout.write(speech()); const stopped = service.stop(); await tick(); await tick();
  service.cancel(); engines[0].stdout.write('Cancelled text'); engines[0].emit('close', 0); await stopped;
  assert.equal(store.value.entries.length, 0); assert.equal(service.state.phase, 'idle');
});
test('silent recordings never invoke the speech engine', async t => {
  const { service, captures, engines } = fixture(t);
  await service.start(); captures[0].stdout.write(Buffer.alloc(32000)); await service.stop();
  assert.equal(service.state.phase, 'error'); assert.match(service.state.message, /silent/); assert.equal(engines.length, 0);
});
test('capture failure and inference failure are recoverable', async t => {
  const { service, captures, engines } = fixture(t);
  await service.start(); captures[0].emit('error', new Error('ENOENT')); await tick();
  assert.equal(service.state.phase, 'error');
  await service.start(); captures[1].stdout.write(speech()); const stopped = service.stop(); await tick(); await tick();
  engines[0].stderr.write('model unavailable'); engines[0].emit('close', 1); await stopped;
  assert.equal(service.state.phase, 'error'); assert.match(service.state.message, /model unavailable/);
  assert.equal(service.job, null);
});
test('Docker backend passes audio via stdin without host mounts or network', async t => {
  const { service, store, captures, engines } = fixture(t);
  store.settings({ backend: 'docker' }); service.dockerReady = true;
  await service.start(); captures[0].stdout.write(speech()); const stopped = service.stop(); await tick(); await tick();
  assert.equal(engines[0].command, 'docker');
  assert.ok(engines[0].args.includes('--network=none'));
  assert.ok(!engines[0].args.some(arg => arg.includes('--mount')));
  engines[0].stdout.write('Container transcript'); engines[0].emit('close', 0); await stopped;
  assert.equal(store.value.entries[0].backend, 'docker');
  assert.deepEqual(engines[1].args.slice(0, 2), ['rm', '--force']);
});

test('multibyte transcript characters survive split stdout chunks', async t => {
  const { service, captures, engines, store } = fixture(t);
  await service.start(); captures[0].stdout.write(speech()); const stopped = service.stop(); await tick(); await tick();
  const text = 'नमस्ते नेपाल';
  for (const byte of Buffer.from(text)) engines[0].stdout.write(Buffer.from([byte]));
  engines[0].emit('close', 0); await stopped;
  assert.equal(store.value.entries[0].text, text);
});

test('live previews leave capture running, never save/paste, and decode only the recent window', async t => {
  const { service, captures, engines, store } = fixture(t);
  let transcripts = 0; service.on('transcript', () => transcripts++);
  await service.start(); captures[0].stdout.write(speech(25));
  const job = service.job;
  const preview = service.preview(job);
  await service.preview(job);
  assert.equal(engines.length, 1, 'Only one preview can run at a time');
  assert.equal(inspectWav(engines[0].stdin.read()).duration, 20);
  assert.equal(job.child, captures[0], 'Preview must not replace the recorder process');
  engines[0].stdout.write('These are provisional words.'); engines[0].emit('close', 0);
  await preview;
  assert.equal(service.state.phase, 'recording');
  assert.equal(service.state.partialText, 'These are provisional words.');
  assert.equal(store.value.entries.length, 0); assert.equal(transcripts, 0);
  await service.preview(job);
  assert.equal(engines.length, 1, 'Do not decode unchanged audio again');
  const stopped = service.stop(); await tick(); await tick();
  assert.equal(inspectWav(engines[1].stdin.read()).duration, 25, 'Final inference uses the full recording');
  engines[1].stdout.write('Final complete transcript.'); engines[1].emit('close', 0);
  await stopped;
  assert.equal(store.value.entries[0].text, 'Final complete transcript.');
  assert.equal(transcripts, 1);
});

test('stop and cancel discard late preview results and terminate their Docker containers', async t => {
  for (const action of ['stop', 'cancel']) {
    const { service, captures, engines, store } = fixture(t);
    store.settings({ backend: 'docker' }); service.dockerReady = true;
    await service.start(); captures[0].stdout.write(speech(3));
    const preview = service.preview(service.job);
    const previewName = engines[0].args[engines[0].args.indexOf('--name') + 1];
    const finished = service[action]();
    engines[0].stdout.write('Stale preview'); engines[0].emit('close', 0);
    await preview; await tick(); await tick();
    assert.equal(engines[0].signal, 'SIGKILL');
    assert.ok(engines.some(child => child.args[0] === 'rm' && child.args.includes(previewName)));
    assert.equal(service.state.partialText, '');
    assert.equal(store.value.entries.length, 0);
    if (action === 'stop') {
      const final = engines.filter(child => child.args[0] === 'run').at(-1);
      final.stdout.write('Final only'); final.emit('close', 0); await finished;
      assert.equal(store.value.entries[0].text, 'Final only');
    }
  }
});

test('silent audio skips previews; preview failure does not interrupt dictation and can recover', async t => {
  const { service, captures, engines } = fixture(t);
  await service.start(); captures[0].stdout.write(Buffer.alloc(3 * 32000));
  await service.preview(service.job); assert.equal(engines.length, 0);
  captures[0].stdout.write(speech(3));
  const failed = service.preview(service.job);
  engines[0].emit('close', 1); await failed;
  assert.equal(service.state.phase, 'recording'); assert.equal(service.state.previewUnavailable, true);
  assert.equal(captures[0].signal, undefined);
  captures[0].stdout.write(speech(3));
  const recovered = service.preview(service.job);
  engines[1].stdout.write('A recovered preview'); engines[1].emit('close', 0); await recovered;
  assert.equal(service.state.partialText, 'A recovered preview'); assert.equal(service.state.previewUnavailable, false);
  service.cancel();
  assert.equal(service.state.partialText, '');
});

test('model settings preserve legacy history and reject incompatible Parakeet options atomically', t => {
  const { store, directory, service } = fixture(t);
  store.add({ id: 'old', text: 'Keep my original history' });
  const legacy = { ...store.value, settings: { language: 'en', backend: 'local' } };
  fs.writeFileSync(store.file, JSON.stringify(legacy));
  const migrated = new Store(directory);
  assert.equal(migrated.value.settings.speechModel, 'whisper-base');
  assert.equal(migrated.value.entries[0].text, 'Keep my original history');
  assert.throws(() => store.settings({ speechModel: '../model' }), /Unsupported speech model/);
  assert.throws(() => store.settings({ speechModel: 'parakeet-v3' }), /Docker/);
  store.settings({ speechModel: 'parakeet-v3', backend: 'docker', language: 'auto' });
  assert.throws(() => store.settings({ language: 'ne' }), /automatically/);
  assert.throws(() => store.settings({ backend: 'local' }), /Docker/);
  assert.equal(store.value.settings.backend, 'docker');
  assert.equal(store.value.settings.language, 'auto');
  service.dockerReady = true;
  assert.equal(service.status().ready, false, 'Whisper image does not imply Parakeet is installed');
  assert.throws(() => service.assertReady(), /Parakeet V3/);
  service.parakeetReady = true;
  assert.equal(service.status().ready, true);
  store.settings({ speechModel: 'whisper-base', backend: 'local', language: 'ne' });
  assert.equal(store.value.settings.language, 'ne');
});

test('bundled Parakeet requires its complete model and does not depend on Docker readiness', t => {
  const { store, service, directory } = fixture(t);
  store.settings({ speechModel: 'parakeet-v3', backend: 'bundled', language: 'auto' });
  assert.equal(service.status().ready, false);
  assert.throws(() => service.assertReady(), /Rebuild the app/);
  service.embeddedParakeet = { models: directory };
  for (const file of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) fs.writeFileSync(path.join(directory, file), 'fixture');
  assert.equal(service.status().ready, true);
  assert.equal(service.status().engineError, '');
  fs.unlinkSync(path.join(directory, 'tokens.txt'));
  assert.equal(service.status().ready, false);
});

test('Parakeet uses the correct offline container for preview and final, with accurate history metadata', async t => {
  const { store, service, captures, engines } = fixture(t);
  store.settings({ speechModel: 'parakeet-v3', backend: 'docker', language: 'auto' });
  service.parakeetReady = true;
  await service.start(); captures[0].stdout.write(speech(3));
  const preview = service.preview(service.job);
  assert.ok(engines[0].args.includes('voxtux-parakeet:0.2.0'));
  assert.ok(engines[0].args.includes('--memory=2g'));
  assert.ok(engines[0].args.includes('--network=none'));
  assert.ok(!engines[0].args.includes('-m'));
  engines[0].stdout.write('{"ready":true,"protocol":1}\n'); await tick();
  const request = JSON.parse(engines[0].stdin.read().toString().split('\n')[0]);
  engines[0].stdout.write(JSON.stringify({ id: request.id, text: 'Live Parakeet words' }) + '\n'); await preview;
  assert.equal(store.value.entries.length, 0);
  const stopped = service.stop(); await tick(); await tick();
  const final = engines.filter(child => child.args[0] === 'run').at(-1);
  assert.equal(final, engines[0], 'One loaded model serves preview and final');
  const finish = JSON.parse(final.stdin.read().toString().split('\n')[0]);
  final.stdout.write(JSON.stringify({ id: finish.id, text: 'Final Parakeet words.' }) + '\n'); await stopped;
  assert.equal(store.value.entries[0].model, 'Parakeet V3');
  assert.equal(store.value.entries[0].speechModel, 'parakeet-v3');
  assert.equal(store.value.entries[0].language, 'auto');
});

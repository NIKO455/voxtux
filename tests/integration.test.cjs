const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store, Dictation } = require('../src/core.cjs');

test('selected real speech model transcribes the bundled JFK sample and persists it', { timeout: 120000 }, async t => {
  const root = path.resolve(__dirname, '..');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voxtux-integration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const speechModel = process.env.VOXTUX_MODEL || 'whisper-base';
  const store = new Store(directory); store.settings({ speechModel, language: speechModel === 'parakeet-v3' ? 'auto' : 'en', backend: process.env.VOXTUX_BACKEND || (speechModel === 'parakeet-v3' ? 'docker' : 'local') });
  const service = new Dictation({ store, engine: process.env.WHISPER_ENGINE || path.join(root, '.runtime/whisper.cpp/build/bin/whisper-cli'), model: process.env.WHISPER_MODEL || path.join(root, '.runtime/models/ggml-base.bin') });
  t.after(() => service.dispose());
  if (process.env.VOXTUX_BACKEND === 'docker') service.dockerReady = true;
  if (speechModel === 'parakeet-v3') service.parakeetReady = true;
  await service.importFile(process.env.WHISPER_SAMPLE || path.join(root, '.runtime/whisper.cpp/samples/jfk.wav'));
  assert.equal(service.state.phase, 'idle', service.state.message);
  assert.equal(store.value.entries.length, 1);
  assert.equal(store.value.entries[0].speechModel, speechModel);
  assert.match(store.value.entries[0].text, /ask not what your country can do for you/i);
  assert.match(store.value.entries[0].text, /ask what you can do for your country/i);
  assert.equal(new Store(directory).value.entries[0].text, store.value.entries[0].text);
  console.log(JSON.stringify({ model: store.value.entries[0].model, backend: store.value.settings.backend, transcript: store.value.entries[0].text, seconds: store.value.entries[0].processingSeconds }));
});

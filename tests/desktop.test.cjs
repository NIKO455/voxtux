const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { deliverTranscript, typeText } = require('../src/desktop.cjs');
const { NativePanel } = require('../src/native-panel.cjs');

function nativeFixture(t, options = {}) {
  const child = new EventEmitter();
  let killed = false;
  Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => { killed = true; } });
  const panel = new NativePanel({ ...options, spawnProcess: () => child });
  t.after(() => panel.stop());
  return { panel, child, killed: () => killed };
}
test('native recorder forwards only Finish/Cancel and keeps status text on its pipe', async t => {
  const { panel, child } = nativeFixture(t);
  const actions = [];
  panel.on('finish', () => actions.push('finish'));
  panel.on('cancel', () => actions.push('cancel'));
  const started = panel.start(); child.stdout.write('{"ready":true}\n');
  assert.equal(await started, true);
  panel.send({ state: { phase: 'recording', partialText: 'नमस्ते' } });
  assert.equal(JSON.parse(child.stdin.read().toString()).state.partialText, 'नमस्ते');
  child.stdout.write('{"action":"finish"}\n{"action":"show-main"}\n{"action":"cancel"}\n');
  assert.deepEqual(actions, ['finish', 'cancel']);
  child.emit('close', 1);
  assert.equal(panel.ready, false);
});
test('native recorder startup failure and timeout release the child', async t => {
  const first = nativeFixture(t);
  const started = first.panel.start(); first.child.emit('error', new Error('missing Python'));
  assert.equal(await started, false);
  const second = nativeFixture(t, { startupTimeout: 5 });
  assert.equal(await second.panel.start(), false);
  assert.equal(second.killed(), true);
});

function fixture(overrides = {}) {
  const copied = [], typed = [];
  return { copied, typed, options: { settings: { autoPaste: true, copyOnComplete: false }, clipboard: { writeText: text => copied.push(text) }, type: async text => typed.push(text), ...overrides } };
}
const entry = { text: 'A thought, in words.', source: 'Microphone', kind: 'microphone' };
test('microphone inserts once; file imports and disabled auto-paste never type', async () => {
  const { copied, typed, options } = fixture();
  assert.equal(await deliverTranscript(entry, options), 'Inserted at your cursor');
  await deliverTranscript({ ...entry, kind: 'file' }, options); // even a file named Microphone
  options.settings.autoPaste = false;
  await deliverTranscript(entry, options);
  assert.deepEqual(typed, [entry.text]);
  assert.deepEqual(copied, []);
});
test('focus and failed insertion fall back to clipboard, even if copying was disabled', async () => {
  for (const overrides of [{ canType: () => false }, { type: async () => { throw Error('wtype unavailable'); } }]) {
    const { copied, options } = fixture(overrides);
    assert.match(await deliverTranscript(entry, options), /Saved and copied/);
    assert.deepEqual(copied, [entry.text]);
  }
});
test('waits for modifiers to release and respects cancellation', async () => {
  let held = true;
  const { typed, options } = fixture({ modifiers: () => held });
  setTimeout(() => { held = false; }, 80);
  await deliverTranscript(entry, options);
  assert.deepEqual(typed, [entry.text]);
  await deliverTranscript(entry, { ...options, cancelled: () => true });
  assert.equal(typed.length, 1);
});
test('typeText sends Unicode on stdin and never sends Return or shell control characters', async () => {
  const process = new EventEmitter(); process.stdin = new PassThrough(); process.stderr = new PassThrough();
  let input = '';
  process.stdin.setEncoding('utf8'); process.stdin.on('data', text => { input += text; });
  process.stdin.on('finish', () => process.emit('close', 0));
  await typeText('नमस्ते $(`text`)\n\t\x1b world', (command, args) => {
    assert.equal(command, 'wtype'); assert.deepEqual(args, ['-']); return process;
  });
  assert.equal(input, 'नमस्ते $(`text`)    world');
});

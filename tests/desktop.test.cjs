const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { deliverTranscript, typeText } = require('../src/desktop.cjs');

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

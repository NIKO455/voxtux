const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { ParakeetWorker } = require('../src/parakeet-worker.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t) {
  const children = [];
  const worker = new ParakeetWorker({ spawnProcess: (command, args) => {
    const child = new EventEmitter();
    Object.assign(child, { command, args, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => {} });
    children.push(child); return child;
  } });
  t.after(() => worker.close());
  return { worker, children };
}
const reply = (child, value) => child.stdout.write(JSON.stringify(value) + '\n');
const request = child => JSON.parse(child.stdin.read().toString().split('\n')[0]);
test('warm engine is reused; cancelled preview cannot consume or overwrite the final result', async t => {
  const { worker, children } = fixture(t);
  const controller = new AbortController();
  const preview = worker.recognize(Buffer.alloc(44), { signal: controller.signal, preview: true });
  const rejected = assert.rejects(preview, /Cancelled/);
  const child = children[0]; reply(child, { ready: true, protocol: 1 }); await tick();
  const first = request(child);
  const final = worker.recognize(Buffer.alloc(50)); await tick();
  assert.equal(child.stdin.read(), null, 'No parallel inference');
  controller.abort(); await rejected;
  assert.equal(request(child).cancel, first.id);
  reply(child, { id: first.id, text: 'stale preview' }); await tick();
  const second = request(child); assert.equal(second.bytes, 50);
  reply(child, { id: first.id, text: 'duplicate stale response' });
  reply(child, { id: second.id, text: '  Final   words. ' });
  assert.equal(await final, 'Final words.');
  assert.equal(children.filter(child => child.args[0] === 'run').length, 1);
  worker.close(); assert.equal(children.at(-1).args[0], 'rm');
});
test('worker crash rejects outstanding work and next request starts a new engine', async t => {
  const { worker, children } = fixture(t);
  const first = worker.recognize(Buffer.alloc(44));
  const rejected = assert.rejects(first, /Parakeet stopped/);
  reply(children[0], { ready: true, protocol: 1 }); await tick();
  children[0].emit('close', 1); await rejected;
  const next = worker.recognize(Buffer.alloc(44));
  const child = children.at(-1); reply(child, { ready: true, protocol: 1 }); await tick();
  reply(child, { id: request(child).id, text: 'Recovered' });
  assert.equal(await next, 'Recovered');
});
test('startup and request timeouts clean up only the owned container', async t => {
  const { worker, children } = fixture(t);
  const warm = worker.warm();
  const rejected = assert.rejects(warm, /unavailable/);
  children[0].emit('error', new Error('Docker unavailable')); await rejected;
  const result = worker.recognize(Buffer.alloc(44), { timeoutMs: 20 });
  const timedOut = assert.rejects(result, /timed out/);
  reply(children.at(-1), { ready: true, protocol: 1 }); await timedOut;
  assert.match(children.at(-1).args[2], /^voxtux-warm-/);
});
test('cancelling a hung preview retains its worker deadline', async t => {
  const { worker, children } = fixture(t);
  const controller = new AbortController();
  const result = worker.recognize(Buffer.alloc(44), { signal: controller.signal, preview: true, timeoutMs: 20 });
  const cancelled = assert.rejects(result, /Cancelled/);
  reply(children[0], { ready: true, protocol: 1 }); await tick();
  controller.abort(); await cancelled;
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(worker.child, null);
  assert.equal(children.at(-1).args[0], 'rm');
});

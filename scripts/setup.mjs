import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, createReadStream, createWriteStream, renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const root = fileURLToPath(new URL('../.runtime/', import.meta.url));
const source = path.join(root, 'whisper.cpp');
const model = path.join(root, 'models/ggml-base.bin');
const expectedHash = '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe';
const expectedRevision = '2eeeba56e9edd762b4b38467bab96c2517163158';
const container = process.argv.includes('--container');
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error || result.status !== 0) throw result.error || new Error(`${command} failed (${result.status})`);
}
async function hash(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}
mkdirSync(path.dirname(model), { recursive: true });
const electronInstall = fileURLToPath(new URL('../node_modules/electron/install.js', import.meta.url));
if (!container && !existsSync(fileURLToPath(new URL('../node_modules/electron/dist/electron', import.meta.url))) && existsSync(electronInstall)) run(process.execPath, [electronInstall]);
// Pin the engine instead of building an unreviewed moving branch.
if (!existsSync(source)) run('git', ['clone', '--depth', '1', '--branch', 'v1.8.3', 'https://github.com/ggml-org/whisper.cpp.git', source]);
const revision = spawnSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
if (revision.status !== 0 || revision.stdout.trim() !== expectedRevision) throw new Error('The existing whisper.cpp checkout is not the pinned revision. Move .runtime/whisper.cpp aside and run setup again.');
if (!container) {
  run('cmake', ['-S', source, '-B', path.join(source, 'build'), '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF', '-DGGML_NATIVE=OFF', '-DWHISPER_BUILD_TESTS=OFF']);
  run('cmake', ['--build', path.join(source, 'build'), '--config', 'Release', '--target', 'whisper-cli', '-j', '2']);
}
if (!existsSync(model) || await hash(model) !== expectedHash) {
  console.log('Downloading multilingual Whisper Base (148 MB). This is a one-time download.');
  const partial = `${model}.partial`;
  try {
    const response = await fetch('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin', { signal: AbortSignal.timeout(600000) });
    if (!response.ok || !response.body) throw new Error(`Model download failed: HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial, { mode: 0o600 }));
    if (await hash(partial) !== expectedHash) throw new Error('Model checksum mismatch. Please retry setup.');
    renameSync(partial, model);
  } finally {
    rmSync(partial, { force: true });
  }
}
console.log(container ? 'Verified Whisper source and model are ready for ./voxtux-container --build.' : 'Legacy offline engine and verified model are ready. Run VOXTUX_LEGACY_ELECTRON=1 ./voxtux to open Electron.');

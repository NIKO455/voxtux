import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const directory = fileURLToPath(new URL('../.runtime/models/parakeet-v3/', import.meta.url));
const repository = 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';
const revision = 'ed5d745623472f97cfc2e6c2916ee248798fc5a8';
const files = [
  ['encoder.int8.onnx', 652282294, '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479'],
  ['decoder.int8.onnx', 11845274, '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5'],
  ['joiner.int8.onnx', 6355277, 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98'],
  ['tokens.txt', 93939, 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d'],
  ['README.md', 4905, '701a3375e3fe77308d280c673d34146162d2f1602b44f97d99086e3f537a1119'],
  ['test_wavs/en.wav', 184608, '148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6'],
  ['test_wavs/de.wav', 121388, '36d3c4845b9808a1656a2a2e92d884590e2db94389e6fe559643291ae0cd3710'],
  ['test_wavs/es.wav', 235052, '49fd2cfa4b62db7068143c582b35de9d31ec2733495ece3611105131d21de06c'],
  ['test_wavs/fr.wav', 219180, 'b59be4349b92d344fb903677165eaf4694025d1ab119c608726ecbcb3164b528'],
];
async function hash(filename) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(filename)) digest.update(chunk);
  return digest.digest('hex');
}
for (const [name, size, checksum] of files) {
  const destination = path.join(directory, name);
  mkdirSync(path.dirname(destination), { recursive: true });
  if (existsSync(destination) && statSync(destination).size === size && await hash(destination) === checksum) {
    console.log(`Verified ${name}`); continue;
  }
  const partial = destination + '.partial';
  console.log(`Downloading ${name} (${(size / 1000000).toFixed(1)} MB)`);
  try {
    const response = await fetch(`https://huggingface.co/${repository}/resolve/${revision}/${name}`, { signal: AbortSignal.timeout(900000) });
    if (!response.ok || !response.body) throw new Error(`Download failed: ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
    if (statSync(partial).size !== size || await hash(partial) !== checksum) throw new Error(`Checksum mismatch: ${name}`);
    renameSync(partial, destination);
  } finally { rmSync(partial, { force: true }); }
}
console.log('Parakeet V3 verified. Build the app with: ./voxtux-container --build');
